// Honorarios por proyecto: contratos (superficie × valor por m², repartido en fases con su %)
// y certificados de avance. Cada certificado carga el % ACTUAL de cada fase; lo anterior,
// lo acumulado, los montos y el saldo se calculan solos (como la planilla de Torre 1).
// Solo administradores.
const express = require('express');
const PDFDocument = require('pdfkit');
const { query, pool } = require('../db');
const auth = require('../middleware/auth');

const router = express.Router();
router.use(auth.verificar, auth.soloAdmin);

const envolver = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const ESTADOS = ['contratado', 'a_aprobar', 'finalizado'];
// Fases por defecto de un contrato nuevo (las de la planilla del estudio)
const FASES_DEFECTO = [
  ['Fase I - Master Plan / Croquis Preliminar', 10],
  ['Fase II - Anteproyecto', 20],
  ['Fase III - Proyecto', 37],
  ['Fase IV - Trámites administrativos', 3],
  ['Fase V - Proyecto con detalles', 30],
];

// ── Tablas: se crean solas la primera vez ───────────────────────────────────────
let esquemaListo = null;
function asegurarEsquema() {
  if (!esquemaListo) {
    esquemaListo = (async () => {
      const { rows } = await query(
        `SELECT data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'proyectos' AND column_name = 'id'`
      );
      const P = rows[0]?.data_type === 'uuid' ? 'UUID' : 'INTEGER';
      await query(`
        CREATE EXTENSION IF NOT EXISTS pgcrypto;
        CREATE TABLE IF NOT EXISTS hon_contratos (
          id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          proyecto_id ${P} NOT NULL REFERENCES proyectos(id) ON DELETE CASCADE,
          nombre      TEXT NOT NULL,
          estado      TEXT NOT NULL DEFAULT 'contratado',
          superficie  NUMERIC(14,2) NOT NULL DEFAULT 0,
          valor_m2    NUMERIC(14,2) NOT NULL DEFAULT 0,
          moneda      TEXT NOT NULL DEFAULT 'USD',
          notas       TEXT,
          orden       INTEGER NOT NULL DEFAULT 0,
          created_at  TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS hon_fases (
          id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          contrato_id UUID NOT NULL REFERENCES hon_contratos(id) ON DELETE CASCADE,
          nombre      TEXT NOT NULL,
          porcentaje  NUMERIC(7,4) NOT NULL DEFAULT 0,
          orden       INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS hon_certificados (
          id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          contrato_id UUID NOT NULL REFERENCES hon_contratos(id) ON DELETE CASCADE,
          numero      INTEGER NOT NULL,
          fecha       DATE NOT NULL DEFAULT CURRENT_DATE,
          notas       TEXT,
          created_at  TIMESTAMPTZ DEFAULT NOW(),
          UNIQUE (contrato_id, numero)
        );
        CREATE TABLE IF NOT EXISTS hon_avances (
          certificado_id UUID NOT NULL REFERENCES hon_certificados(id) ON DELETE CASCADE,
          fase_id        UUID NOT NULL REFERENCES hon_fases(id) ON DELETE CASCADE,
          porcentaje     NUMERIC(7,4) NOT NULL DEFAULT 0,
          PRIMARY KEY (certificado_id, fase_id)
        );
      `);
    })().catch(err => { esquemaListo = null; throw err; });
  }
  return esquemaListo;
}
router.use(async (req, res, next) => {
  try { await asegurarEsquema(); next(); }
  catch (err) {
    console.error('Error creando tablas de honorarios:', err);
    res.status(500).json({ error: 'No se pudieron preparar las tablas de honorarios' });
  }
});

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

// Arma los contratos de uno o varios proyectos con sus fases, certificados y cálculos.
// Cada certificado trae, por fase: % anterior, % actual, % acumulado y sus montos.
async function cargarContratos(proyectoIds) {
  if (!proyectoIds.length) return [];
  const { rows: contratos } = await query(
    `SELECT * FROM hon_contratos WHERE proyecto_id::text = ANY($1::text[]) ORDER BY orden, created_at`,
    [proyectoIds.map(String)]
  );
  if (!contratos.length) return [];
  const ids = contratos.map(c => c.id);
  const [{ rows: fases }, { rows: certs }, { rows: avances }] = await Promise.all([
    query(`SELECT * FROM hon_fases WHERE contrato_id = ANY($1::uuid[]) ORDER BY orden`, [ids]),
    query(`SELECT *, to_char(fecha, 'YYYY-MM-DD') AS fecha FROM hon_certificados WHERE contrato_id = ANY($1::uuid[]) ORDER BY numero`, [ids]),
    query(`SELECT a.* FROM hon_avances a JOIN hon_certificados c ON c.id = a.certificado_id WHERE c.contrato_id = ANY($1::uuid[])`, [ids]),
  ]);

  return contratos.map(c => {
    const total = r2(Number(c.superficie) * Number(c.valor_m2));
    const fs = fases.filter(f => f.contrato_id === c.id).map(f => ({
      id: f.id, nombre: f.nombre, porcentaje: Number(f.porcentaje), orden: f.orden,
      monto: r2(total * Number(f.porcentaje) / 100),
    }));
    const acumulado = Object.fromEntries(fs.map(f => [f.id, 0]));
    let certAcum = 0;
    const certificados = certs.filter(x => x.contrato_id === c.id).map(x => {
      const filas = fs.map(f => {
        const actual = Number(avances.find(a => a.certificado_id === x.id && a.fase_id === f.id)?.porcentaje || 0);
        const anterior = acumulado[f.id];
        acumulado[f.id] = anterior + actual;
        return {
          fase_id: f.id, fase: f.nombre,
          pct_anterior: anterior, pct_actual: actual, pct_acumulado: anterior + actual,
          monto_anterior: r2(f.monto * anterior / 100), monto_actual: r2(f.monto * actual / 100),
          monto_acumulado: r2(f.monto * (anterior + actual) / 100),
          saldo: r2(f.monto - f.monto * (anterior + actual) / 100),
        };
      });
      const montoActual = r2(filas.reduce((s, f) => s + f.monto_actual, 0));
      const anteriorTotal = certAcum;
      certAcum = r2(certAcum + montoActual);
      return {
        id: x.id, numero: x.numero, fecha: x.fecha, notas: x.notas, filas,
        monto: montoActual, monto_anterior: anteriorTotal, monto_acumulado: certAcum,
        avance: total ? certAcum / total * 100 : 0,
      };
    });
    fs.forEach(f => {
      f.pct_certificado = acumulado[f.id];
      f.certificado = r2(f.monto * acumulado[f.id] / 100);
      f.saldo = r2(f.monto - f.certificado);
    });
    return {
      id: c.id, proyecto_id: c.proyecto_id, nombre: c.nombre, estado: c.estado, moneda: c.moneda, notas: c.notas,
      superficie: Number(c.superficie), valor_m2: Number(c.valor_m2), total,
      suma_porcentajes: fs.reduce((s, f) => s + f.porcentaje, 0),
      fases: fs, certificados,
      certificado: certAcum, saldo: r2(total - certAcum),
      avance: total ? certAcum / total * 100 : 0,
    };
  });
}

// GET /api/honorarios?proyecto_id=… → contratos del proyecto
router.get('/', envolver(async (req, res) => {
  if (!req.query.proyecto_id) return res.status(400).json({ error: 'Falta el proyecto' });
  res.json({ contratos: await cargarContratos([req.query.proyecto_id]), fases_defecto: FASES_DEFECTO });
}));

// GET /api/honorarios/resumen → todos los proyectos con contratos (para el listado general)
router.get('/resumen', envolver(async (req, res) => {
  const { rows: proyectos } = await query(
    `SELECT DISTINCT p.id, p.nombre, c.nombre_razon_social AS cliente_nombre
     FROM hon_contratos hc JOIN proyectos p ON p.id = hc.proyecto_id
     LEFT JOIN clientes c ON c.id = p.cliente_id`
  );
  const contratos = await cargarContratos(proyectos.map(p => p.id));
  res.json(proyectos.map(p => {
    const cs = contratos.filter(c => String(c.proyecto_id) === String(p.id));
    const ultimo = cs.flatMap(c => c.certificados.map(x => ({ ...x, contrato: c.nombre })))
      .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)) || b.numero - a.numero)[0] || null;
    return {
      proyecto_id: p.id, proyecto_nombre: p.nombre, cliente_nombre: p.cliente_nombre,
      contratos: cs.map(c => ({ id: c.id, nombre: c.nombre, estado: c.estado, moneda: c.moneda, total: c.total, certificado: c.certificado, saldo: c.saldo, avance: c.avance, certificados: c.certificados.length })),
      ultimo_certificado: ultimo && { numero: ultimo.numero, fecha: ultimo.fecha, contrato: ultimo.contrato, monto: ultimo.monto },
    };
  }).sort((a, b) => String(a.cliente_nombre || '').localeCompare(String(b.cliente_nombre || ''), 'es')
    || String(a.proyecto_nombre).localeCompare(String(b.proyecto_nombre), 'es')));
}));

// Valida y normaliza los datos de un contrato
function datosContrato(body) {
  const nombre = String(body.nombre || '').trim();
  if (!nombre) return { error: 'El contrato necesita un nombre (por ejemplo, "Contrato original")' };
  const estado = ESTADOS.includes(body.estado) ? body.estado : 'contratado';
  const moneda = body.moneda === 'ARS' ? 'ARS' : 'USD';
  const superficie = Number(body.superficie);
  const valor_m2 = Number(body.valor_m2);
  if (!(superficie >= 0) || !(valor_m2 >= 0)) return { error: 'Superficie y valor por m² tienen que ser números' };
  const fases = (Array.isArray(body.fases) ? body.fases : [])
    .map(f => ({ id: f.id || null, nombre: String(f.nombre || '').trim(), porcentaje: Number(f.porcentaje) }))
    .filter(f => f.nombre);
  if (!fases.length) return { error: 'El contrato necesita al menos una fase' };
  if (fases.some(f => !(f.porcentaje >= 0))) return { error: 'Revisá el % de cada fase' };
  return { nombre, estado, moneda, superficie, valor_m2, fases, notas: body.notas || null };
}

// POST /api/honorarios/contratos
router.post('/contratos', envolver(async (req, res) => {
  const d = datosContrato(req.body);
  if (d.error) return res.status(400).json({ error: d.error });
  if (!req.body.proyecto_id) return res.status(400).json({ error: 'Falta el proyecto' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [{ siguiente }] } = await client.query(
      `SELECT COALESCE(MAX(orden), 0) + 1 AS siguiente FROM hon_contratos WHERE proyecto_id::text = $1`, [String(req.body.proyecto_id)]);
    const { rows: [c] } = await client.query(
      `INSERT INTO hon_contratos (proyecto_id, nombre, estado, superficie, valor_m2, moneda, notas, orden)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [req.body.proyecto_id, d.nombre, d.estado, d.superficie, d.valor_m2, d.moneda, d.notas, siguiente]);
    for (const [i, f] of d.fases.entries()) {
      await client.query(`INSERT INTO hon_fases (contrato_id, nombre, porcentaje, orden) VALUES ($1,$2,$3,$4)`, [c.id, f.nombre, f.porcentaje, i + 1]);
    }
    await client.query('COMMIT');
    res.status(201).json({ id: c.id });
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));

// PUT /api/honorarios/contratos/:id — también actualiza las fases (agrega, cambia o quita)
router.put('/contratos/:id', envolver(async (req, res) => {
  const d = datosContrato(req.body);
  if (d.error) return res.status(400).json({ error: d.error });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rowCount } = await client.query(
      `UPDATE hon_contratos SET nombre=$1, estado=$2, superficie=$3, valor_m2=$4, moneda=$5, notas=$6 WHERE id=$7`,
      [d.nombre, d.estado, d.superficie, d.valor_m2, d.moneda, d.notas, req.params.id]);
    if (!rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Contrato no encontrado' }); }
    const { rows: actuales } = await client.query(`SELECT id FROM hon_fases WHERE contrato_id=$1`, [req.params.id]);
    const quedan = new Set(d.fases.filter(f => f.id).map(f => f.id));
    const quitar = actuales.filter(f => !quedan.has(f.id)).map(f => f.id);
    if (quitar.length) {
      const { rows: [{ n }] } = await client.query(
        `SELECT COUNT(*)::int AS n FROM hon_avances WHERE fase_id = ANY($1::uuid[]) AND porcentaje <> 0`, [quitar]);
      if (n) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'No se puede quitar una fase que ya tiene avance certificado' }); }
      await client.query(`DELETE FROM hon_fases WHERE id = ANY($1::uuid[])`, [quitar]);
    }
    for (const [i, f] of d.fases.entries()) {
      if (f.id) await client.query(`UPDATE hon_fases SET nombre=$1, porcentaje=$2, orden=$3 WHERE id=$4 AND contrato_id=$5`, [f.nombre, f.porcentaje, i + 1, f.id, req.params.id]);
      else await client.query(`INSERT INTO hon_fases (contrato_id, nombre, porcentaje, orden) VALUES ($1,$2,$3,$4)`, [req.params.id, f.nombre, f.porcentaje, i + 1]);
    }
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));

router.delete('/contratos/:id', envolver(async (req, res) => {
  const { rows: [{ n }] } = await query(`SELECT COUNT(*)::int AS n FROM hon_certificados WHERE contrato_id=$1`, [req.params.id]);
  if (n) return res.status(400).json({ error: 'El contrato tiene certificados: borralos primero' });
  await query(`DELETE FROM hon_contratos WHERE id=$1`, [req.params.id]);
  res.status(204).send();
}));

// Revisa que ninguna fase quede por encima del 100% sumando todos los certificados
async function controlarTope(client, contratoId, avances, certificadoId = null) {
  const { rows } = await client.query(
    `SELECT f.id, f.nombre, COALESCE(SUM(a.porcentaje) FILTER (WHERE a.certificado_id IS DISTINCT FROM $2), 0) AS otros
     FROM hon_fases f LEFT JOIN hon_avances a ON a.fase_id = f.id
     WHERE f.contrato_id = $1 GROUP BY f.id, f.nombre`, [contratoId, certificadoId]);
  for (const f of rows) {
    const total = Number(f.otros) + Number(avances[f.id] || 0);
    if (total > 100.0001) return `"${f.nombre}" quedaría certificada al ${total.toLocaleString('es-AR', { maximumFractionDigits: 2 })}% (más del 100%)`;
  }
  return null;
}

function leerAvances(body) {
  const avances = {};
  Object.entries(body.avances || {}).forEach(([faseId, v]) => {
    const n = Number(v);
    if (n) avances[faseId] = n;
  });
  return avances;
}

// POST /api/honorarios/contratos/:id/certificados { fecha, notas, avances: { fase_id: % actual } }
router.post('/contratos/:id/certificados', envolver(async (req, res) => {
  const avances = leerAvances(req.body);
  if (Object.values(avances).some(v => v < 0)) return res.status(400).json({ error: 'El % actual no puede ser negativo' });
  if (!Object.keys(avances).length) return res.status(400).json({ error: 'Cargá el % de avance de al menos una fase' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT id FROM hon_contratos WHERE id=$1 FOR UPDATE`, [req.params.id]);
    const tope = await controlarTope(client, req.params.id, avances);
    if (tope) { await client.query('ROLLBACK'); return res.status(400).json({ error: tope }); }
    const { rows: [{ siguiente }] } = await client.query(
      `SELECT COALESCE(MAX(numero), 0) + 1 AS siguiente FROM hon_certificados WHERE contrato_id=$1`, [req.params.id]);
    const { rows: [cert] } = await client.query(
      `INSERT INTO hon_certificados (contrato_id, numero, fecha, notas) VALUES ($1,$2,$3,$4) RETURNING id, numero`,
      [req.params.id, siguiente, req.body.fecha || new Date().toISOString().slice(0, 10), req.body.notas || null]);
    for (const [faseId, pct] of Object.entries(avances)) {
      await client.query(`INSERT INTO hon_avances (certificado_id, fase_id, porcentaje) VALUES ($1,$2,$3)`, [cert.id, faseId, pct]);
    }
    await client.query('COMMIT');
    res.status(201).json(cert);
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));

// PUT /api/honorarios/certificados/:id — corrige fecha, notas o avances
router.put('/certificados/:id', envolver(async (req, res) => {
  const avances = leerAvances(req.body);
  if (Object.values(avances).some(v => v < 0)) return res.status(400).json({ error: 'El % actual no puede ser negativo' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [cert] } = await client.query(`SELECT * FROM hon_certificados WHERE id=$1 FOR UPDATE`, [req.params.id]);
    if (!cert) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Certificado no encontrado' }); }
    const tope = await controlarTope(client, cert.contrato_id, avances, cert.id);
    if (tope) { await client.query('ROLLBACK'); return res.status(400).json({ error: tope }); }
    await client.query(`UPDATE hon_certificados SET fecha=$1, notas=$2 WHERE id=$3`, [req.body.fecha || cert.fecha, req.body.notas || null, cert.id]);
    await client.query(`DELETE FROM hon_avances WHERE certificado_id=$1`, [cert.id]);
    for (const [faseId, pct] of Object.entries(avances)) {
      await client.query(`INSERT INTO hon_avances (certificado_id, fase_id, porcentaje) VALUES ($1,$2,$3)`, [cert.id, faseId, pct]);
    }
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));

// Solo se borra el último certificado de cada contrato (para no dejar huecos en la numeración)
router.delete('/certificados/:id', envolver(async (req, res) => {
  const { rows: [cert] } = await query(
    `SELECT c.*, (SELECT MAX(numero) FROM hon_certificados x WHERE x.contrato_id = c.contrato_id) AS ultimo
     FROM hon_certificados c WHERE c.id=$1`, [req.params.id]);
  if (!cert) return res.status(404).json({ error: 'Certificado no encontrado' });
  if (cert.numero !== cert.ultimo) return res.status(400).json({ error: `Solo se puede borrar el último certificado (N° ${cert.ultimo})` });
  await query(`DELETE FROM hon_certificados WHERE id=$1`, [req.params.id]);
  res.status(204).send();
}));

// GET /api/honorarios/certificados/:id/pdf — el certificado para mandar al cliente
router.get('/certificados/:id/pdf', envolver(async (req, res) => {
  const { rows: [info] } = await query(
    `SELECT hc.contrato_id, ct.proyecto_id, p.nombre AS proyecto_nombre, cl.nombre_razon_social AS cliente_nombre
     FROM hon_certificados hc JOIN hon_contratos ct ON ct.id = hc.contrato_id
     JOIN proyectos p ON p.id = ct.proyecto_id LEFT JOIN clientes cl ON cl.id = p.cliente_id
     WHERE hc.id = $1`, [req.params.id]);
  if (!info) return res.status(404).json({ error: 'Certificado no encontrado' });
  const contrato = (await cargarContratos([info.proyecto_id])).find(c => c.id === info.contrato_id);
  const cert = contrato.certificados.find(x => x.id === req.params.id);

  // Las fuentes estándar del PDF no traen el "²": se escribe m2
  const txt = (t) => String(t ?? '').replace(/²/g, '2');
  const mon = (n) => `${contrato.moneda === 'USD' ? 'US$' : '$'} ${Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const pct = (n) => `${Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 2 })}%`;
  const fecha = (f) => (f ? String(f).slice(0, 10).split('-').reverse().join('/') : '—');

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="Certificado_${cert.numero}_${String(contrato.nombre).replace(/[^\w-]+/g, '_')}.pdf"`);
  const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' });
  doc.pipe(res);
  const X = 36;
  const ancho = doc.page.width - 72;

  doc.font('Helvetica-Bold').fontSize(13).fillColor('#000').text(String(info.cliente_nombre || '').toUpperCase(), X, 36);
  doc.font('Helvetica').fontSize(11).text(`OBRA: ${txt(info.proyecto_nombre)}`);
  doc.text(`CONTRATO: ${txt(contrato.nombre)}`);
  doc.font('Helvetica-Bold').fontSize(15).fillColor('#1a2744')
    .text(`CERTIFICADO DE HONORARIOS N° ${cert.numero}`, X, 36, { width: ancho, align: 'right' });
  doc.font('Helvetica').fontSize(10).fillColor('#333').text(`Fecha: ${fecha(cert.fecha)}`, X, 56, { width: ancho, align: 'right' });
  doc.text('Estudio de Arquitectura VJV', X, 70, { width: ancho, align: 'right' });

  // Honorarios del contrato
  let y = 104;
  doc.fontSize(9.5).fillColor('#333').text(
    `Honorarios: ${contrato.superficie.toLocaleString('es-AR')} m2 × ${mon(contrato.valor_m2)}/m2 = ${mon(contrato.total)}   ·   Montos sin IVA`,
    X, y);
  y += 22;

  // Tabla: fase, % y monto de la fase, avance (ANT / ACTUAL / ACUM), montos certificados y saldo
  const cols = [
    { t: 'Fase', w: 190, a: 'left' }, { t: '% hon.', w: 44 }, { t: 'Monto fase', w: 78 },
    { t: '% ant.', w: 44 }, { t: '% actual', w: 48 }, { t: '% acum.', w: 46 },
    { t: 'Anterior', w: 78 }, { t: 'Actual', w: 78 }, { t: 'Acumulado', w: 82 }, { t: 'Saldo', w: 0 },
  ];
  let x = X;
  cols.forEach(c => { c.x = x; if (!c.w) c.w = X + ancho - x; x += c.w; c.a = c.a || 'right'; });
  const fila = (vals, yy, { negrita = false, fondo = null, color = '#222' } = {}) => {
    if (fondo) doc.rect(X, yy, ancho, 18).fill(fondo);
    doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(color);
    vals.forEach((v, i) => doc.text(txt(v), cols[i].x + 4, yy + 5, { width: cols[i].w - 8, align: cols[i].a, lineBreak: false }));
  };
  // Encabezados agrupados
  doc.rect(X, y, ancho, 16).fill('#1a2744');
  doc.font('Helvetica-Bold').fontSize(8).fillColor('#fff');
  doc.text('HONORARIOS', cols[1].x, y + 4, { width: cols[1].w + cols[2].w, align: 'center' });
  doc.text('% DE AVANCE', cols[3].x, y + 4, { width: cols[3].w + cols[4].w + cols[5].w, align: 'center' });
  doc.text('MONTOS CERTIFICADOS', cols[6].x, y + 4, { width: cols[6].w + cols[7].w + cols[8].w, align: 'center' });
  y += 16;
  fila(cols.map(c => c.t), y, { negrita: true, fondo: '#e8ebf2' });
  y += 18;
  cert.filas.forEach((f, i) => {
    const fase = contrato.fases.find(z => z.id === f.fase_id);
    fila([f.fase, pct(fase.porcentaje), mon(fase.monto), pct(f.pct_anterior), pct(f.pct_actual), pct(f.pct_acumulado),
      mon(f.monto_anterior), mon(f.monto_actual), mon(f.monto_acumulado), mon(f.saldo)], y, { fondo: i % 2 ? '#f7f8fa' : null });
    y += 18;
  });
  const tot = (k) => cert.filas.reduce((s, f) => s + f[k], 0);
  const sobreTotal = (n) => (contrato.total ? n / contrato.total * 100 : 0);
  fila(['TOTAL', pct(contrato.suma_porcentajes), mon(contrato.total),
    pct(sobreTotal(tot('monto_anterior'))), pct(sobreTotal(tot('monto_actual'))), pct(sobreTotal(tot('monto_acumulado'))),
    mon(tot('monto_anterior')), mon(tot('monto_actual')), mon(tot('monto_acumulado')), mon(tot('saldo'))], y, { negrita: true, fondo: '#e8ebf2' });
  y += 32;

  doc.rect(X + ancho - 380, y, 380, 30).fill('#1a2744');
  doc.font('Helvetica-Bold').fontSize(11).fillColor('#fff');
  doc.text('A FACTURAR EN ESTE CERTIFICADO', X + ancho - 372, y + 10, { width: 230, lineBreak: false });
  doc.text(mon(cert.monto), X + ancho - 140, y + 10, { width: 132, align: 'right', lineBreak: false });
  doc.font('Helvetica').fontSize(8.5).fillColor('#666').text('Más IVA cuando corresponda.', X + ancho - 380, y + 36, { width: 380, align: 'right' });
  if (cert.notas) doc.fontSize(9).fillColor('#333').text(`Notas: ${cert.notas}`, X, y + 4, { width: ancho - 400 });
  doc.end();
}));

module.exports = router;
