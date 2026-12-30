// Cruce de las rendiciones con lo ya cargado en la app, para no cargar dos veces:
//  - Rendiciones de obra / viáticos: cada comprobante de proveedor se cruza con los egresos
//    ya cargados y con los débitos del banco (Banco Macro).
//  - Rendiciones de honorarios: la factura de cada socio se cruza con los ingresos (cobros)
//    y con los créditos del banco.
// La app sugiere y Salvador confirma con un clic: nada se vincula solo.
const express = require('express');
const { query } = require('../db');
const auth = require('../middleware/auth');

const router = express.Router();
router.use(auth.verificar, auth.soloAdmin);
// Al cambiar facturas, cobros o vínculos se recalcula el IVA de los ingresos vinculados
router.use(require('../utils/ivaIngresos').recalcularDespues);

const envolver = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const soloDigitos = (t) => String(t || '').replace(/\D/g, '');
const normalizar = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const dias = (a, b) => Math.round(Math.abs((new Date(a) - new Date(b)) / 86400000));
const ymd = (f) => (f instanceof Date ? f.toISOString().slice(0, 10) : String(f || '').slice(0, 10));

// Punto de venta y número de un comprobante ("A0003-00004197", "0003 4197", "4197")
function partesNumero(texto) {
  const t = String(texto || '');
  const m = t.match(/(\d{1,5})\s*[-–/ ]\s*(\d{1,8})/);
  if (m) return { pv: Number(m[1]), num: Number(m[2]) };
  const d = soloDigitos(t);
  return d ? { pv: null, num: Number(d.slice(-8)) } : null;
}
function mismoNumero(a, b) {
  const x = partesNumero(a), y = partesNumero(b);
  if (!x || !y || !x.num || !y.num) return false;
  if (x.num !== y.num) return false;
  return x.pv == null || y.pv == null || x.pv === y.pv;
}
// Montos iguales (tolerancia: $1 o 0,5%)
const montoIgual = (a, b) => Math.abs(Number(a) - Number(b)) <= Math.max(1, Math.abs(Number(b)) * 0.005);

// Columnas nuevas (se agregan solas). También la usa rendiciones.js al guardar comprobantes.
let esquemaListo = null;
function asegurarEsquemaCruces() {
  if (!esquemaListo) {
    esquemaListo = (async () => {
      const { rows } = await query(
        `SELECT table_name, data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND column_name = 'id' AND table_name IN ('egresos')`);
      const tipoEgreso = rows[0]?.data_type === 'uuid' ? 'UUID' : 'INTEGER';
      await query(`
        ALTER TABLE rendicion_comprobantes ADD COLUMN IF NOT EXISTS cuit_emisor TEXT;
        ALTER TABLE rendicion_comprobantes ADD COLUMN IF NOT EXISTS egreso_id ${tipoEgreso} REFERENCES egresos(id) ON DELETE SET NULL;
        ALTER TABLE rendicion_comprobantes ADD COLUMN IF NOT EXISTS banco_movimiento_id UUID;
      `);
      const { rows: [{ hay }] } = await query(`SELECT to_regclass('public.hon_cobros') IS NOT NULL AS hay`);
      if (hay) await query(`ALTER TABLE hon_cobros ADD COLUMN IF NOT EXISTS banco_movimiento_id UUID`);
      // Si la tabla de cobros todavía no existe, se vuelve a intentar la próxima vez
      else setTimeout(() => { esquemaListo = null; }, 0);
    })().catch(err => { esquemaListo = null; throw err; });
  }
  return esquemaListo;
}
router.use((req, res, next) => asegurarEsquemaCruces().then(() => next()).catch(next));

const hayTabla = async (t) => (await query(`SELECT to_regclass($1) IS NOT NULL AS hay`, [`public.${t}`])).rows[0].hay;

// ── Rendiciones de obra / viáticos ───────────────────────────────────────────

// GET /api/cruces/rendicion/:id → por comprobante: vínculo actual y sugerencias
router.get('/rendicion/:id', envolver(async (req, res) => {
  const { rows: [rend] } = await query(`SELECT id, proyecto_id FROM rendiciones WHERE id = $1`, [req.params.id]);
  if (!rend) return res.status(404).json({ error: 'Rendición no encontrada' });
  const { rows: comps } = await query(
    `SELECT id, descripcion, proveedor, cuit_emisor, numero_comprobante, moneda, monto_total, to_char(fecha, 'YYYY-MM-DD') AS fecha,
            egreso_id, banco_movimiento_id
     FROM rendicion_comprobantes WHERE rendicion_id = $1`, [rend.id]);
  if (!comps.length) return res.json({ comprobantes: {} });
  const banco = await hayTabla('banco_movimientos');

  // Egresos candidatos: misma moneda, ±60 días de algún comprobante, no tomados por otro comprobante
  const fechas = comps.map(c => c.fecha).filter(Boolean).sort();
  const desde = fechas[0] || '1900-01-01', hasta = fechas[fechas.length - 1] || '2999-12-31';
  const { rows: egresos } = await query(
    `SELECT e.id, to_char(e.fecha, 'YYYY-MM-DD') AS fecha, e.monto::float AS monto, e.moneda, e.comprobante, e.descripcion,
            e.categoria, e.proyecto_id, p.nombre AS proyecto, d.nombre AS destinatario, d.cuit AS destinatario_cuit,
            ${banco ? `(SELECT bme.banco_movimiento_id FROM banco_movimiento_egresos bme WHERE bme.egreso_id = e.id)` : 'NULL::uuid'} AS banco_movimiento_id,
            (SELECT rc.rendicion_id FROM rendicion_comprobantes rc WHERE rc.egreso_id = e.id LIMIT 1) AS en_rendicion
     FROM egresos e
     LEFT JOIN proyectos p ON p.id = e.proyecto_id
     LEFT JOIN destinatarios d ON d.id = e.destinatario_id
     WHERE (e.fecha BETWEEN $1::date - 60 AND $2::date + 60
            OR e.id::text = ANY($3::text[]))`,
    [desde, hasta, comps.filter(c => c.egreso_id).map(c => String(c.egreso_id))]);

  const movs = banco ? (await query(
    `SELECT bm.id, to_char(bm.fecha, 'YYYY-MM-DD') AS fecha, bm.importe::float AS importe, bm.descripcion, bm.cuit, bm.detalle,
            (SELECT rc.rendicion_id FROM rendicion_comprobantes rc WHERE rc.banco_movimiento_id = bm.id LIMIT 1) AS en_rendicion
     FROM banco_movimientos bm
     WHERE (bm.importe < 0 AND bm.fecha BETWEEN $1::date - 10 AND $2::date + 60) OR bm.id::text = ANY($3::text[])`,
    [desde, hasta, comps.filter(c => c.banco_movimiento_id).map(c => String(c.banco_movimiento_id))])).rows : [];

  const tomadosEgreso = new Set(comps.filter(c => c.egreso_id).map(c => String(c.egreso_id)));
  const tomadosBanco = new Set(comps.filter(c => c.banco_movimiento_id).map(c => String(c.banco_movimiento_id)));
  const egresoPorId = new Map(egresos.map(e => [String(e.id), e]));
  const movPorId = new Map(movs.map(m => [String(m.id), m]));
  const verEgreso = (e) => e && ({
    id: e.id, fecha: e.fecha, monto: e.monto, moneda: e.moneda, comprobante: e.comprobante, descripcion: e.descripcion,
    destinatario: e.destinatario, proyecto: e.proyecto, categoria: e.categoria,
  });
  const verMov = (m) => m && ({ id: m.id, fecha: m.fecha, importe: m.importe, descripcion: m.descripcion, detalle: m.detalle });

  const salida = {};
  for (const c of comps) {
    const total = Number(c.monto_total);
    const cuit = soloDigitos(c.cuit_emisor);
    const prov = normalizar(c.proveedor).split(' ').filter(p => p.length > 3);
    const egreso = c.egreso_id ? egresoPorId.get(String(c.egreso_id)) || null : null;
    // El débito del banco puede venir del vínculo propio o del egreso (si ese egreso ya está conciliado en Banco)
    const movId = c.banco_movimiento_id || egreso?.banco_movimiento_id;
    const mov = movId ? movPorId.get(String(movId)) || (await query(
      `SELECT id, to_char(fecha, 'YYYY-MM-DD') AS fecha, importe::float AS importe, descripcion, detalle FROM banco_movimientos WHERE id = $1`, [movId])).rows[0] || null : null;

    let sugEgresos = [];
    if (!egreso) {
      sugEgresos = egresos
        .filter(e => !tomadosEgreso.has(String(e.id)) && !e.en_rendicion && e.moneda === c.moneda)
        .map(e => {
          const porNumero = c.numero_comprobante && (mismoNumero(c.numero_comprobante, e.comprobante));
          const porMonto = montoIgual(e.monto, total);
          if (!porNumero && !porMonto) return null;
          const d = c.fecha ? dias(e.fecha, c.fecha) : 0;
          if (!porNumero && d > 45) return null;
          let puntos = (porNumero ? 4 : 0) + (porMonto ? 3 : 0) - d / 15;
          const porCuit = cuit && soloDigitos(e.destinatario_cuit) === cuit;
          const porNombre = prov.some(p => normalizar(`${e.destinatario} ${e.descripcion}`).includes(p));
          if (porCuit) puntos += 2;
          else if (porNombre) puntos += 1;
          if (String(e.proyecto_id) === String(rend.proyecto_id)) puntos += 1;
          // Solo el monto, sin ningún otro indicio y lejos en fecha: demasiado dudoso
          if (!porNumero && !porCuit && !porNombre && d > 10) return null;
          const motivos = [porNumero && 'mismo número', porMonto && 'mismo monto', porCuit && 'mismo CUIT', !porCuit && porNombre && 'mismo proveedor'].filter(Boolean);
          return { ...verEgreso(e), dias: d, puntos, motivos };
        })
        .filter(Boolean).sort((a, b) => b.puntos - a.puntos).slice(0, 3);
    }

    let sugBanco = [];
    if (!mov && c.moneda === 'ARS') {
      sugBanco = movs
        .filter(m => m.importe < 0 && !tomadosBanco.has(String(m.id)) && !m.en_rendicion && montoIgual(-m.importe, total))
        .map(m => {
          const d = c.fecha ? Math.round((new Date(m.fecha) - new Date(c.fecha)) / 86400000) : 0;
          if (d < -10 || d > 60) return null;
          const porCuit = cuit && soloDigitos(m.cuit) === cuit;
          const porNombre = prov.some(p => normalizar(`${m.descripcion} ${m.detalle}`).includes(p));
          const puntos = 3 + (porCuit ? 3 : porNombre ? 1 : 0) - Math.abs(d) / 20;
          return { ...verMov(m), dias: d, puntos, motivos: ['mismo monto', porCuit && 'mismo CUIT', !porCuit && porNombre && 'mismo proveedor'].filter(Boolean) };
        })
        .filter(Boolean).sort((a, b) => b.puntos - a.puntos).slice(0, 3);
    }

    salida[c.id] = {
      egreso: verEgreso(egreso), banco: verMov(mov), banco_por_egreso: !!(mov && !c.banco_movimiento_id),
      sug_egresos: sugEgresos, sug_banco: sugBanco,
    };
  }
  res.json({ comprobantes: salida, hay_banco: banco });
}));

// PUT /api/cruces/comprobante/:id { egreso_id?, banco_movimiento_id? } (null desvincula)
router.put('/comprobante/:id', envolver(async (req, res) => {
  const sets = [], vals = [];
  for (const k of ['egreso_id', 'banco_movimiento_id']) {
    if (k in req.body) { vals.push(req.body[k] || null); sets.push(`${k} = $${vals.length}`); }
  }
  if (!sets.length) return res.status(400).json({ error: 'Nada para cambiar' });
  if (req.body.egreso_id) {
    const { rows: [otro] } = await query(
      `SELECT r.tipo, r.numero FROM rendicion_comprobantes rc JOIN rendiciones r ON r.id = rc.rendicion_id
       WHERE rc.egreso_id::text = $1 AND rc.id::text <> $2`, [String(req.body.egreso_id), String(req.params.id)]);
    if (otro) return res.status(409).json({ error: `Ese egreso ya está en la rendición ${otro.tipo}${otro.numero}` });
  }
  if (req.body.banco_movimiento_id) {
    const { rows: [otro] } = await query(
      `SELECT r.tipo, r.numero FROM rendicion_comprobantes rc JOIN rendiciones r ON r.id = rc.rendicion_id
       WHERE rc.banco_movimiento_id::text = $1 AND rc.id::text <> $2`, [String(req.body.banco_movimiento_id), String(req.params.id)]);
    if (otro) return res.status(409).json({ error: `Ese movimiento del banco ya está en la rendición ${otro.tipo}${otro.numero}` });
  }
  vals.push(req.params.id);
  const { rows: [c] } = await query(`UPDATE rendicion_comprobantes SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING id`, vals);
  if (!c) return res.status(404).json({ error: 'Comprobante no encontrado' });
  res.json({ ok: true });
}));

// ── Rendiciones de honorarios ────────────────────────────────────────────────

// GET /api/cruces/linea/:id → ingresos y créditos del banco que podrían ser el pago de la factura
router.get('/linea/:id', envolver(async (req, res) => {
  const { rows: [l] } = await query(
    `SELECT l.id, l.monto_total::float AS total, l.nombre, r.proyecto_id, p.cliente_id, c.cuit AS cliente_cuit, c.nombre_razon_social AS cliente,
            to_char(COALESCE(l.fecha_factura, r.fecha), 'YYYY-MM-DD') AS fecha
     FROM rendicion_honorarios_socios l
     JOIN rendiciones r ON r.id = l.rendicion_id
     JOIN proyectos p ON p.id = r.proyecto_id
     LEFT JOIN clientes c ON c.id = p.cliente_id
     WHERE l.id::text = $1`, [String(req.params.id)]);
  if (!l) return res.status(404).json({ error: 'Renglón no encontrado' });
  // Si hay factura vinculada, mandan su total y fecha
  if (await hayTabla('facturas')) {
    const { rows: [f] } = await query(
      `SELECT (total * CASE WHEN moneda = 'USD' THEN COALESCE(cotizacion, 0) ELSE 1 END)::float AS total, to_char(fecha, 'YYYY-MM-DD') AS fecha
       FROM facturas WHERE linea_id::text = $1`, [String(l.id)]);
    if (f && f.total > 0) { l.total = f.total; l.fecha = f.fecha; }
  }
  const hayCobros = await hayTabla('hon_cobros');
  const banco = await hayTabla('banco_movimientos');
  // Lo depositado suele ser el total menos retenciones: entre 70% y 100,5% del total
  const enRango = (m) => m >= l.total * 0.7 && m <= l.total * 1.005 + 1;
  const puntaje = (monto, d) => 3 - Math.abs(l.total - monto) / l.total * 10 - Math.abs(d) / 20;

  const { rows: ingresos } = await query(
    `SELECT i.id, to_char(i.fecha, 'YYYY-MM-DD') AS fecha, i.monto::float AS monto, i.moneda, i.descripcion, i.comprobante,
            ${banco ? `EXISTS (SELECT 1 FROM banco_movimientos b WHERE b.ingreso_id = i.id)` : 'FALSE'} AS en_banco
     FROM ingresos i
     WHERE i.moneda = 'ARS' AND (i.proyecto_id::text = $1 OR (i.proyecto_id IS NULL AND i.cliente_id = $2))
       AND i.fecha >= $3::date - 15
       ${hayCobros ? 'AND NOT EXISTS (SELECT 1 FROM hon_cobros hc WHERE hc.ingreso_id = i.id)' : ''}`,
    [String(l.proyecto_id), l.cliente_id, l.fecha]);
  const sugIngresos = ingresos.filter(i => enRango(i.monto)).map(i => {
    const d = dias(i.fecha, l.fecha);
    return { ...i, dias: d, retencion: r2(l.total - i.monto), puntos: puntaje(i.monto, d) };
  }).sort((a, b) => b.puntos - a.puntos).slice(0, 3);

  let sugBanco = [];
  if (banco) {
    const { rows: movs } = await query(
      `SELECT bm.id, to_char(bm.fecha, 'YYYY-MM-DD') AS fecha, bm.importe::float AS importe, bm.descripcion, bm.cuit, bm.detalle
       FROM banco_movimientos bm
       WHERE bm.importe > 0 AND bm.ingreso_id IS NULL AND bm.estado NOT IN ('inversion', 'ignorado')
         AND bm.fecha BETWEEN $1::date - 15 AND $1::date + 120
         ${hayCobros ? 'AND NOT EXISTS (SELECT 1 FROM hon_cobros hc WHERE hc.banco_movimiento_id = bm.id)' : ''}`, [l.fecha]);
    const cuit = soloDigitos(l.cliente_cuit);
    const cli = normalizar(l.cliente).split(' ').filter(p => p.length > 3);
    sugBanco = movs.filter(m => enRango(m.importe)).map(m => {
      const d = dias(m.fecha, l.fecha);
      const porCuit = cuit && soloDigitos(m.cuit) === cuit;
      const porNombre = cli.some(p => normalizar(`${m.descripcion} ${m.detalle}`).includes(p));
      return { ...m, dias: d, retencion: r2(l.total - m.importe), puntos: puntaje(m.importe, d) + (porCuit ? 3 : porNombre ? 1 : 0),
        motivos: [porCuit && 'CUIT del cliente', !porCuit && porNombre && 'nombre del cliente'].filter(Boolean) };
    })
      // Sin CUIT ni nombre del cliente, solo se sugiere si el monto es casi exacto
      .filter(m => m.motivos.length || Math.abs(m.retencion) <= Math.max(1, l.total * 0.005))
      .sort((a, b) => b.puntos - a.puntos).slice(0, 3);
  }
  res.json({ total: l.total, fecha: l.fecha, ingresos: sugIngresos, banco: sugBanco });
}));

// POST /api/cruces/linea/:id/cobro-banco { banco_movimiento_id } → registra el crédito del banco como pago de la factura
router.post('/linea/:id/cobro-banco', envolver(async (req, res) => {
  if (!(await hayTabla('hon_cobros'))) return res.status(400).json({ error: 'Abrí primero la sección Honorarios' });
  const { rows: [m] } = await query(
    `SELECT id, fecha, importe, descripcion FROM banco_movimientos WHERE id::text = $1 AND importe > 0`, [String(req.body.banco_movimiento_id || '')]);
  if (!m) return res.status(404).json({ error: 'Movimiento del banco no encontrado' });
  const { rows: [usado] } = await query(`SELECT 1 FROM hon_cobros WHERE banco_movimiento_id = $1`, [m.id]);
  if (usado) return res.status(409).json({ error: 'Ese crédito del banco ya está cargado como pago' });
  await query(
    `INSERT INTO hon_cobros (linea_id, fecha, monto, notas, banco_movimiento_id) VALUES ($1, $2, $3, $4, $5)`,
    [req.params.id, ymd(m.fecha), m.importe, `Crédito del banco: ${m.descripcion}`.slice(0, 200), m.id]);
  res.status(201).json({ ok: true });
}));

router.use((err, req, res, next) => {
  console.error('Error en cruces:', err);
  res.status(500).json({ error: err.message || 'Error al cruzar los datos' });
});

module.exports = router;
module.exports.asegurarEsquemaCruces = asegurarEsquemaCruces;
