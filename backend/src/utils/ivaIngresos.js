// IVA de los ingresos.
// Las facturas de Santiago Viale (responsable inscripto) llevan IVA. Ese IVA es un impuesto
// que después se paga: no es ganancia del estudio ni de ningún socio. Cada ingreso guarda en
// `iva` la parte del depósito que es IVA; lo que se reparte entre socios, el Balance y los
// reportes usan el neto (monto − iva).
//
// Cálculo (criterio de Salvador, 30/12/2026):
//  - Solo para ingresos vinculados a una factura subida en Facturas (sin factura, no se calcula).
//  - Se toma el IVA entero de la factura, repartido entre sus pagos según el monto de cada uno.
//    Las retenciones nunca vienen informadas: son la diferencia entre la factura y lo cobrado
//    (se guarda en `retencion`) y salen del neto.
//  - Sin factura, el IVA lo carga Salvador a mano en el ingreso.
// Con `iva_manual` el IVA lo cargó Salvador a mano y no se recalcula.
const { query } = require('../db');

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const hayTabla = async (q, t) => (await q(`SELECT to_regclass($1) IS NOT NULL AS hay`, [`public.${t}`])).rows[0].hay;

let esquemaListo = null;
function asegurarEsquemaIva() {
  if (!esquemaListo) {
    esquemaListo = (async () => {
      await query(`
        ALTER TABLE ingresos ADD COLUMN IF NOT EXISTS iva NUMERIC(14,2) NOT NULL DEFAULT 0;
        ALTER TABLE ingresos ADD COLUMN IF NOT EXISTS iva_manual BOOLEAN NOT NULL DEFAULT FALSE;
        -- Con factura vinculada: diferencia entre la factura y lo cobrado (retenciones) y marca de origen
        ALTER TABLE ingresos ADD COLUMN IF NOT EXISTS retencion NUMERIC(14,2) NOT NULL DEFAULT 0;
        ALTER TABLE ingresos ADD COLUMN IF NOT EXISTS iva_con_factura BOOLEAN NOT NULL DEFAULT FALSE;
      `);
      // Vista con el monto neto de IVA, para los reportes: mismas columnas que ingresos,
      // pero `monto` es el neto y `monto_cobrado` lo depositado.
      const { rows: cols } = await query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'ingresos' ORDER BY ordinal_position`);
      const lista = cols.map(c => (c.column_name === 'monto' ? '(monto - COALESCE(iva, 0)) AS monto' : `"${c.column_name}"`));
      await query(`DROP VIEW IF EXISTS ingresos_netos; CREATE VIEW ingresos_netos AS SELECT ${lista.join(', ')}, monto AS monto_cobrado FROM ingresos`);
      // Lo ya cargado: se separa el IVA de los ingresos vinculados a una factura con IVA (una sola vez)
      const { rows: [hecho] } = await query(`SELECT 1 FROM information_schema.tables WHERE table_name = 'ingresos_iva_inicial'`);
      if (!hecho) {
        await recalcularIvaIngresos(null);
        await query(`CREATE TABLE IF NOT EXISTS ingresos_iva_inicial (hecho_en TIMESTAMPTZ DEFAULT now())`);
        await query(`INSERT INTO ingresos_iva_inicial DEFAULT VALUES`);
      }
    })().catch(err => { esquemaListo = null; throw err; });
  }
  return esquemaListo;
}

// Facturas con IVA (subidas en Facturas) vinculadas a los ingresos, directamente o por un pago de honorarios.
// Devuelve una lista de { clave, ingreso_id, iva, total, moneda, cotizacion, completa }
async function vinculosConIva(q, ingresoIds) {
  const filtro = ingresoIds ? `AND x.ingreso_id::text = ANY($1::text[])` : '';
  const params = ingresoIds ? [ingresoIds.map(String)] : [];
  const vinculos = [];
  const facturas = await hayTabla(q, 'facturas');
  const cobros = await hayTabla(q, 'hon_cobros');
  if (facturas && await hayTabla(q, 'facturas_ingresos')) {
    // Factura vinculada a un ingreso desde Facturas: se toma como cobrada
    const { rows } = await q(
      `SELECT 'f' || f.id AS clave, x.ingreso_id, f.iva::float AS iva, f.total::float AS total, f.moneda, f.cotizacion::float AS cotizacion, TRUE AS completa
       FROM facturas_ingresos x JOIN facturas f ON f.id = x.factura_id
       WHERE f.iva > 0 AND f.total > 0 AND COALESCE(f.clase, 'factura') <> 'nota_credito' ${filtro}`, params);
    vinculos.push(...rows);
  }
  if (cobros && facturas) {
    // Pago de honorarios vinculado a un ingreso: solo si el renglón tiene su factura subida
    // (sin la factura no se calcula, para no inventar el IVA; criterio de Salvador)
    const { rows } = await q(
      `SELECT 'f' || f.id AS clave, x.ingreso_id, f.iva::float AS iva, f.total::float AS total, f.moneda, f.cotizacion::float AS cotizacion,
              (COALESCE(l.cobro_completo, FALSE) OR COALESCE(f.pagada_manual, FALSE)) AS completa
       FROM hon_cobros x
       JOIN rendicion_honorarios_socios l ON l.id = x.linea_id
       JOIN facturas f ON f.linea_id = l.id
       WHERE x.ingreso_id IS NOT NULL AND f.iva > 0 AND f.total > 0
         AND COALESCE(f.clase, 'factura') <> 'nota_credito' ${filtro}`, params);
    // Si el mismo ingreso está vinculado a la misma factura por los dos caminos, cuenta una vez
    for (const v of rows) {
      const i = vinculos.findIndex(o => o.clave === v.clave && String(o.ingreso_id) === String(v.ingreso_id));
      if (i < 0) vinculos.push(v);
      else vinculos[i].completa = vinculos[i].completa || v.completa;
    }
  }
  return vinculos;
}

// Recalcula el IVA de los ingresos indicados (null = todos los vinculados a facturas con IVA)
// y vuelve a repartirlos entre socios sobre el neto.
async function recalcularIvaIngresos(ingresoIds, q = query) {
  if (ingresoIds && !ingresoIds.filter(Boolean).length) return;
  const ids = ingresoIds ? ingresoIds.filter(Boolean).map(String) : null;
  // Todos los pagos de las facturas que tocan a estos ingresos (para repartir el IVA entre ellos)
  const directos = await vinculosConIva(q, ids);
  const claves = new Set(directos.map(v => v.clave));
  const todos = ids ? (await vinculosConIva(q, null)).filter(v => claves.has(v.clave)) : directos;
  let idsIngresos = [...new Set([...(ids || []), ...todos.map(v => String(v.ingreso_id))])];
  if (!ids) {
    // Recalculando todo: también vuelven a 0 los que tenían IVA automático y ya no están vinculados
    const { rows } = await q(`SELECT id FROM ingresos WHERE iva <> 0 AND NOT iva_manual`);
    idsIngresos = [...new Set([...idsIngresos, ...rows.map(r => String(r.id))])];
  }
  if (!idsIngresos.length) return;
  const { rows: ingresos } = await q(
    `SELECT id, monto::float AS monto, moneda, iva::float AS iva, iva_manual, retencion::float AS retencion, iva_con_factura
     FROM ingresos WHERE id::text = ANY($1::text[])`, [idsIngresos]);
  const porId = new Map(ingresos.map(i => [String(i.id), i]));

  const ivaNuevo = new Map(ingresos.filter(i => !i.iva_manual).map(i => [String(i.id), 0]));
  const retNueva = new Map(ingresos.map(i => [String(i.id), 0]));
  const conFactura = new Set();
  const porFactura = new Map();
  for (const v of todos) {
    if (!porFactura.has(v.clave)) porFactura.set(v.clave, { ...v, pagos: [] });
    const ing = porId.get(String(v.ingreso_id));
    if (ing) porFactura.get(v.clave).pagos.push(ing);
  }
  for (const f of porFactura.values()) {
    const cobrado = f.pagos.reduce((s, p) => s + p.monto, 0);
    for (const p of f.pagos) {
      if (!ivaNuevo.has(String(p.id))) continue;
      // IVA e importe de la factura en la moneda del pago
      const factor = f.moneda === p.moneda ? 1 : (f.moneda === 'USD' && p.moneda === 'ARS' && f.cotizacion ? f.cotizacion : null);
      // Por defecto se toma el IVA entero de la factura (criterio de Salvador), repartido entre
      // sus pagos según el monto de cada uno. Se puede corregir a mano en el ingreso.
      // (si la factura está en otra moneda sin tipo de cambio, se usa la proporción IVA/total)
      const iva = factor == null ? p.monto * f.iva / f.total : (cobrado > 0 ? f.iva * factor * p.monto / cobrado : 0);
      ivaNuevo.set(String(p.id), ivaNuevo.get(String(p.id)) + iva);
      // Retenciones: lo que falta para llegar al total de la factura, repartido entre sus pagos
      if (factor != null && cobrado > 0) {
        const dif = f.total * factor - cobrado;
        if (dif > 0.5) retNueva.set(String(p.id), retNueva.get(String(p.id)) + dif * p.monto / cobrado);
      }
      conFactura.add(String(p.id));
    }
  }
  for (const ing of ingresos) {
    const id = String(ing.id);
    const ret = r2(retNueva.get(id) || 0);
    const conF = conFactura.has(id);
    if (Math.abs(ret - Number(ing.retencion || 0)) >= 0.005 || conF !== ing.iva_con_factura) {
      await q(`UPDATE ingresos SET retencion = $1, iva_con_factura = $2 WHERE id::text = $3`, [ret, conF, id]);
    }
    if (!ivaNuevo.has(id)) continue;
    const valor = r2(Math.min(ivaNuevo.get(id), ing.monto));
    if (Math.abs(valor - Number(ing.iva || 0)) < 0.005) continue;
    await q(`UPDATE ingresos SET iva = $1 WHERE id::text = $2`, [valor, id]);
    await repartirSobreNeto(id, q);
  }
}

// Reparte el ingreso entre socios (función de la base) y ajusta lo asignado al neto de IVA.
async function repartirSobreNeto(ingresoId, q = query) {
  await q(`DELETE FROM ingreso_socios WHERE ingreso_id::text = $1`, [String(ingresoId)]);
  await q(`SELECT distribuir_ingreso($1)`, [ingresoId]);
  const { rows: [i] } = await q(`SELECT monto::float AS monto, iva::float AS iva FROM ingresos WHERE id::text = $1`, [String(ingresoId)]);
  if (i && i.iva > 0 && i.monto > 0) {
    await q(`UPDATE ingreso_socios SET monto_asignado = ROUND(monto_asignado * $1::numeric, 2) WHERE ingreso_id::text = $2`,
      [(i.monto - i.iva) / i.monto, String(ingresoId)]);
  }
}

// Envoltorio para llamarlo después de cambiar vínculos sin cortar la respuesta si falla
async function recalcularSinFallar(ids) {
  try { await asegurarEsquemaIva(); await recalcularIvaIngresos(ids); }
  catch (err) { console.error('No se pudo recalcular el IVA de ingresos:', err.message); }
}

// Middleware para rutas que cambian facturas, cobros o vínculos: al terminar bien una
// modificación, recalcula el IVA de todos los ingresos vinculados.
let pendiente = null;
function recalcularDespues(req, res, next) {
  if (req.method !== 'GET') {
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      // Si llegan varias juntas, se agrupan en un solo recálculo
      clearTimeout(pendiente);
      pendiente = setTimeout(() => recalcularSinFallar(null), 300);
    });
  }
  next();
}

module.exports = { asegurarEsquemaIva, recalcularIvaIngresos, repartirSobreNeto, recalcularSinFallar, recalcularDespues };
