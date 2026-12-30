// IVA de los ingresos.
// Las facturas de Santiago Viale (responsable inscripto) llevan IVA. Ese IVA es un impuesto
// que después se paga: no es ganancia del estudio ni de ningún socio. Cada ingreso guarda en
// `iva` la parte del depósito que es IVA; lo que se reparte entre socios, el Balance y los
// reportes usan el neto (monto − iva).
//
// Cálculo (criterio de Salvador, 30/12/2026): las retenciones nunca vienen informadas; salen
// de la diferencia entre la factura y lo depositado.
//  - Factura cobrada completa: su IVA entero se descuenta de lo cobrado (repartido entre sus
//    pagos según el monto de cada uno). Lo que falta para llegar al total es retención y sale del neto.
//  - Factura con pagos parciales: cada pago lleva la proporción IVA/total de la factura.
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

// Facturas (o renglones de rendición de honorarios) con IVA vinculadas a los ingresos.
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
  if (cobros) {
    // Pago de honorarios vinculado a un ingreso: la factura del renglón (o el renglón mismo si no tiene factura subida)
    const { rows } = await q(
      `SELECT 'l' || l.id AS clave, x.ingreso_id,
              ${facturas ? `COALESCE(f.iva, l.monto_iva)` : 'l.monto_iva'}::float AS iva,
              ${facturas ? `COALESCE(f.total, l.monto_total)` : 'l.monto_total'}::float AS total,
              ${facturas ? `COALESCE(f.moneda, 'ARS')` : `'ARS'`} AS moneda,
              ${facturas ? 'f.cotizacion' : 'NULL'}::float AS cotizacion,
              (COALESCE(l.cobro_completo, FALSE) ${facturas ? 'OR COALESCE(f.pagada_manual, FALSE)' : ''}) AS completa
       FROM hon_cobros x
       JOIN rendicion_honorarios_socios l ON l.id = x.linea_id
       ${facturas ? 'LEFT JOIN facturas f ON f.linea_id = l.id' : ''}
       WHERE x.ingreso_id IS NOT NULL
         AND ${facturas ? 'COALESCE(f.iva, l.monto_iva)' : 'l.monto_iva'} > 0 ${filtro}`, params);
    // Si el mismo ingreso está vinculado a la misma factura por los dos caminos, cuenta una vez
    for (const v of rows) {
      const ya = vinculos.some(o => String(o.ingreso_id) === String(v.ingreso_id) && Math.abs(o.total - v.total) < 0.01 && Math.abs(o.iva - v.iva) < 0.01);
      if (!ya) vinculos.push(v);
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
    `SELECT id, monto::float AS monto, moneda, iva::float AS iva, iva_manual FROM ingresos WHERE id::text = ANY($1::text[])`, [idsIngresos]);
  const porId = new Map(ingresos.map(i => [String(i.id), i]));

  const ivaNuevo = new Map(ingresos.filter(i => !i.iva_manual).map(i => [String(i.id), 0]));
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
      let iva;
      if (factor != null && (f.completa || cobrado >= f.total * factor - 0.5) && cobrado > 0) {
        iva = f.iva * factor * p.monto / cobrado;   // cobrada: el IVA entero, repartido entre sus pagos
      } else {
        iva = p.monto * f.iva / f.total;            // parcial: proporción IVA/total
      }
      ivaNuevo.set(String(p.id), ivaNuevo.get(String(p.id)) + iva);
    }
  }
  for (const [id, iva] of ivaNuevo) {
    const ing = porId.get(id);
    const valor = r2(Math.min(iva, ing.monto));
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
