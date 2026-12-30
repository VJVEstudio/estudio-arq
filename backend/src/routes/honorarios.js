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
// Al cambiar facturas, cobros o vínculos se recalcula el IVA de los ingresos vinculados
router.use(require('../utils/ivaIngresos').recalcularDespues);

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
        `SELECT table_name, data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND column_name = 'id'
           AND table_name IN ('proyectos', 'rendiciones', 'rendicion_honorarios_socios', 'ingresos')`
      );
      const tipo = (t) => (rows.find(r => r.table_name === t)?.data_type === 'uuid' ? 'UUID' : 'INTEGER');
      const P = tipo('proyectos');
      const R = tipo('rendiciones');
      const L = tipo('rendicion_honorarios_socios');
      const I = tipo('ingresos');
      const hayIngresos = rows.some(r => r.table_name === 'ingresos');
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

        -- Rendiciones de honorarios armadas desde certificados (cada certificado va en una sola)
        ALTER TABLE rendiciones ADD COLUMN IF NOT EXISTS moneda_facturacion TEXT;
        ALTER TABLE rendiciones ADD COLUMN IF NOT EXISTS cotizacion NUMERIC(14,4);
        CREATE TABLE IF NOT EXISTS hon_rendicion_certificados (
          rendicion_id   ${R} NOT NULL REFERENCES rendiciones(id) ON DELETE CASCADE,
          certificado_id UUID NOT NULL UNIQUE REFERENCES hon_certificados(id) ON DELETE RESTRICT,
          PRIMARY KEY (rendicion_id, certificado_id)
        );
        -- Cada renglón del reparto es una factura (o un monto sin factura) de un socio
        ALTER TABLE rendicion_honorarios_socios ADD COLUMN IF NOT EXISTS numero_factura TEXT;
        ALTER TABLE rendicion_honorarios_socios ADD COLUMN IF NOT EXISTS fecha_factura DATE;
        ALTER TABLE rendicion_honorarios_socios ADD COLUMN IF NOT EXISTS sin_factura BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE rendicion_honorarios_socios ADD COLUMN IF NOT EXISTS cobro_completo BOOLEAN NOT NULL DEFAULT FALSE;
        -- Pagos recibidos por cada factura (pueden ser varios); opcionalmente vinculados a un ingreso
        CREATE TABLE IF NOT EXISTS hon_cobros (
          id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          linea_id   ${L} NOT NULL REFERENCES rendicion_honorarios_socios(id) ON DELETE CASCADE,
          ingreso_id ${I}${hayIngresos ? ' REFERENCES ingresos(id) ON DELETE SET NULL' : ''},
          fecha      DATE NOT NULL DEFAULT CURRENT_DATE,
          monto      NUMERIC(14,2) NOT NULL,
          notas      TEXT,
          created_at TIMESTAMPTZ DEFAULT NOW()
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
  const { rows: enRend } = await query(
    `SELECT hrc.certificado_id, r.id, r.tipo, r.numero FROM hon_rendicion_certificados hrc
     JOIN rendiciones r ON r.id = hrc.rendicion_id
     JOIN hon_certificados c ON c.id = hrc.certificado_id WHERE c.contrato_id = ANY($1::uuid[])`, [ids]);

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
        rendicion: (({ id, tipo, numero }) => (id ? { id, tipo, numero } : null))(enRend.find(e => e.certificado_id === x.id) || {}),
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
  const { rows: [proyecto] } = await query(
    `SELECT p.id, p.nombre, c.nombre_razon_social AS cliente_nombre
     FROM proyectos p LEFT JOIN clientes c ON c.id = p.cliente_id WHERE p.id::text = $1`, [String(req.query.proyecto_id)]);
  if (!proyecto) return res.status(404).json({ error: 'Proyecto no encontrado' });
  res.json({ proyecto, contratos: await cargarContratos([req.query.proyecto_id]), fases_defecto: FASES_DEFECTO });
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
  const { rows: [enR] } = await query(
    `SELECT r.tipo, r.numero FROM hon_rendicion_certificados h JOIN rendiciones r ON r.id = h.rendicion_id WHERE h.certificado_id = $1`, [cert.id]);
  if (enR) return res.status(400).json({ error: `El certificado está en la rendición ${enR.tipo}${enR.numero}: quitalo de ahí primero` });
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

// ══ Rendiciones de honorarios desde certificados ══════════════════════════════
// La rendición toma como base el monto de uno o varios certificados (sin IVA), pasado a
// la moneda en que se factura. Ese monto se reparte entre los socios (por defecto en
// partes iguales); a quien es responsable inscripto se le suma el IVA por fuera.
// Cada renglón es una factura (o un monto sin factura) y puede recibir varios pagos;
// lo que falta al dar el cobro por completo son las retenciones.

const { obtenerCotizacionOficial } = require('../utils/cotizacion');
const IVA = 0.21;

// Monto (sin IVA, en la moneda del contrato) de cada certificado
const MONTO_CERT = `(SELECT COALESCE(SUM(a.porcentaje / 100 * f.porcentaje / 100 * ct.superficie * ct.valor_m2), 0)
   FROM hon_avances a JOIN hon_fases f ON f.id = a.fase_id WHERE a.certificado_id = hc.id)`;

async function certificadosDeRendicion(db, rendicionId) {
  const { rows } = await db.query(
    `SELECT hc.id, hc.numero, to_char(hc.fecha, 'YYYY-MM-DD') AS fecha, ct.id AS contrato_id, ct.nombre AS contrato, ct.moneda,
            ROUND(${MONTO_CERT}::numeric, 2) AS monto
     FROM hon_rendicion_certificados hrc
     JOIN hon_certificados hc ON hc.id = hrc.certificado_id
     JOIN hon_contratos ct ON ct.id = hc.contrato_id
     WHERE hrc.rendicion_id = $1 ORDER BY ct.orden, hc.numero`, [rendicionId]);
  return rows.map(r => ({ ...r, monto: Number(r.monto) }));
}

// Pasa un monto de la moneda del contrato a la moneda de facturación
const convertir = (monto, de, a, cotizacion) => {
  if (de === a) return monto;
  const c = Number(cotizacion || 0);
  if (!c) return 0;
  return de === 'USD' ? monto * c : monto / c;
};

// Recalcula la base de la rendición y el monto de cada renglón del reparto
async function recalcular(db, rendicionId) {
  const { rows: [r] } = await db.query(`SELECT moneda_facturacion, cotizacion FROM rendiciones WHERE id = $1`, [rendicionId]);
  const certs = await certificadosDeRendicion(db, rendicionId);
  const moneda = r.moneda_facturacion || 'ARS';
  const base = r2(certs.reduce((s, c) => s + convertir(c.monto, c.moneda, moneda, r.cotizacion), 0));
  await db.query(`UPDATE rendiciones SET total_base = $1, porcentaje_honorarios = 100 WHERE id = $2`, [base, rendicionId]);
  const { rows: lineas } = await db.query(`SELECT id, porcentaje, aplica_iva FROM rendicion_honorarios_socios WHERE rendicion_id = $1 ORDER BY orden`, [rendicionId]);
  // Los netos se redondean y el último renglón absorbe la diferencia, para que sumen exacto la base
  let asignado = 0;
  const sumaPct = lineas.reduce((s, l) => s + Number(l.porcentaje), 0);
  for (const [i, l] of lineas.entries()) {
    const ultimo = i === lineas.length - 1 && Math.abs(sumaPct - 100) < 0.001;
    const neto = ultimo ? r2(base - asignado) : r2(base * Number(l.porcentaje) / 100);
    asignado = r2(asignado + neto);
    const iva = l.aplica_iva ? r2(neto * IVA) : 0;
    await db.query(`UPDATE rendicion_honorarios_socios SET monto_neto = $1, monto_iva = $2, monto_total = $3 WHERE id = $4`, [neto, iva, r2(neto + iva), l.id]);
  }
  return base;
}

// GET /api/honorarios/cotizacion?fecha= → dólar oficial de esa fecha (sugerencia)
router.get('/cotizacion', envolver(async (req, res) => {
  const fecha = req.query.fecha || new Date().toISOString().slice(0, 10);
  let cotizacion = null;
  try { cotizacion = await obtenerCotizacionOficial(fecha); } catch { /* sin conexión */ }
  res.json({ fecha, cotizacion });
}));

// POST /api/honorarios/rendiciones { certificado_ids, fecha, moneda_facturacion, cotizacion }
router.post('/rendiciones', envolver(async (req, res) => {
  const ids = Array.isArray(req.body.certificado_ids) ? req.body.certificado_ids : [];
  if (!ids.length) return res.status(400).json({ error: 'Elegí al menos un certificado' });
  const moneda = req.body.moneda_facturacion === 'USD' ? 'USD' : 'ARS';
  const fecha = req.body.fecha || new Date().toISOString().slice(0, 10);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: certs } = await client.query(
      `SELECT hc.id, ct.proyecto_id, ct.moneda, h.rendicion_id
       FROM hon_certificados hc JOIN hon_contratos ct ON ct.id = hc.contrato_id
       LEFT JOIN hon_rendicion_certificados h ON h.certificado_id = hc.id
       WHERE hc.id = ANY($1::uuid[]) FOR UPDATE OF hc`, [ids]);
    if (certs.length !== ids.length) throw Object.assign(new Error('Algún certificado no existe'), { status: 400 });
    if (new Set(certs.map(c => String(c.proyecto_id))).size > 1) throw Object.assign(new Error('Los certificados tienen que ser del mismo proyecto'), { status: 400 });
    if (certs.some(c => c.rendicion_id)) throw Object.assign(new Error('Algún certificado ya está en otra rendición'), { status: 400 });
    const necesitaCotizacion = certs.some(c => c.moneda !== moneda);
    const cotizacion = Number(req.body.cotizacion) || null;
    if (necesitaCotizacion && !cotizacion) throw Object.assign(new Error('Falta la cotización del dólar para pasar el certificado a la moneda de la factura'), { status: 400 });
    const proyectoId = certs[0].proyecto_id;

    // Tipo RHP con el mismo prefijo que usan las rendiciones del proyecto (por ejemplo T-RHP)
    const { rows: previas } = await client.query(
      `SELECT tipo FROM rendiciones WHERE proyecto_id = $1 AND tipo LIKE '%-%' ORDER BY created_at DESC LIMIT 1`, [proyectoId]);
    const prefijo = previas[0] ? previas[0].tipo.slice(0, previas[0].tipo.lastIndexOf('-') + 1) : '';
    const tipo = `${prefijo}RHP`;
    await client.query(`SELECT id FROM rendiciones WHERE proyecto_id = $1 AND tipo = $2 FOR UPDATE`, [proyectoId, tipo]);
    const { rows: [{ siguiente }] } = await client.query(
      `SELECT COALESCE(MAX(numero), 0) + 1 AS siguiente FROM rendiciones WHERE proyecto_id = $1 AND tipo = $2`, [proyectoId, tipo]);
    const { rows: [rend] } = await client.query(
      `INSERT INTO rendiciones (proyecto_id, tipo, numero, fecha, notas, es_honorarios, porcentaje_honorarios, moneda_facturacion, cotizacion)
       VALUES ($1, $2, $3, $4, $5, TRUE, 100, $6, $7) RETURNING id, tipo, numero`,
      [proyectoId, tipo, siguiente, fecha, req.body.notas || null, moneda, cotizacion]);
    for (const id of ids) {
      await client.query(`INSERT INTO hon_rendicion_certificados (rendicion_id, certificado_id) VALUES ($1, $2)`, [rend.id, id]);
    }
    // Reparto por defecto: partes iguales entre los socios activos. El IVA va solo a quien
    // es responsable inscripto (hoy Santiago Viale); se puede cambiar en cada renglón.
    const { rows: socios } = await client.query(`SELECT nombre FROM socios WHERE activo = TRUE ORDER BY id`);
    const n = socios.length || 1;
    const parte = Math.floor(10000 / n) / 100;
    for (const [i, s] of socios.entries()) {
      const pct = i === n - 1 ? r2(100 - parte * (n - 1)) : parte;
      await client.query(
        `INSERT INTO rendicion_honorarios_socios (rendicion_id, nombre, porcentaje, aplica_iva, monto_neto, monto_iva, monto_total, orden)
         VALUES ($1, $2, $3, $4, 0, 0, 0, $5)`,
        [rend.id, s.nombre, pct, /santiago/i.test(s.nombre), i + 1]);
    }
    await recalcular(client, rend.id);
    await client.query('COMMIT');
    res.status(201).json(rend);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.status) return res.status(err.status).json({ error: err.message });
    throw err;
  } finally { client.release(); }
}));

// GET /api/honorarios/rendiciones/:id → certificados base, moneda, reparto con facturas y cobros
router.get('/rendiciones/:id', envolver(async (req, res) => {
  const { rows: [r] } = await query(
    `SELECT r.id, r.tipo, r.numero, r.proyecto_id, r.moneda_facturacion, r.cotizacion, r.total_base
     FROM rendiciones r WHERE r.id = $1`, [req.params.id]);
  if (!r) return res.status(404).json({ error: 'Rendición no encontrada' });
  const certificados = await certificadosDeRendicion({ query }, r.id);
  const { rows: lineas } = await query(
    `SELECT l.*, to_char(l.fecha_factura, 'YYYY-MM-DD') AS fecha_factura FROM rendicion_honorarios_socios l WHERE l.rendicion_id = $1 ORDER BY l.orden`, [r.id]);
  // Factura vinculada a cada renglón (módulo Facturas), con el link al PDF
  const { rows: [{ hayFacturas }] } = await query(`SELECT to_regclass('public.facturas') IS NOT NULL AS "hayFacturas"`);
  const { rows: facturas } = hayFacturas && lineas.length ? await query(
    `SELECT id, linea_id, tipo_comprobante, punto_venta, numero, to_char(fecha, 'YYYY-MM-DD') AS fecha, total::float AS total, archivo_url
     FROM facturas WHERE linea_id::text = ANY($1::text[])`, [lineas.map(l => String(l.id))]) : { rows: [] };
  const { rows: cobros } = lineas.length ? await query(
    `SELECT c.*, to_char(c.fecha, 'YYYY-MM-DD') AS fecha FROM hon_cobros c WHERE c.linea_id::text = ANY($1::text[]) ORDER BY c.fecha, c.created_at`,
    [lineas.map(l => String(l.id))]) : { rows: [] };
  // Certificados del proyecto que todavía no están en ninguna rendición (para sumar)
  const { rows: disponibles } = await query(
    `SELECT hc.id, hc.numero, to_char(hc.fecha, 'YYYY-MM-DD') AS fecha, ct.nombre AS contrato, ct.moneda, ROUND(${MONTO_CERT}::numeric, 2) AS monto
     FROM hon_certificados hc JOIN hon_contratos ct ON ct.id = hc.contrato_id
     WHERE ct.proyecto_id = $1 AND NOT EXISTS (SELECT 1 FROM hon_rendicion_certificados h WHERE h.certificado_id = hc.id)
     ORDER BY ct.orden, hc.numero`, [r.proyecto_id]);
  res.json({
    ...r, cotizacion: r.cotizacion == null ? null : Number(r.cotizacion), total_base: Number(r.total_base || 0),
    certificados,
    disponibles: disponibles.map(d => ({ ...d, monto: Number(d.monto) })),
    lineas: lineas.map(l => {
      const cs = cobros.filter(c => String(c.linea_id) === String(l.id)).map(c => ({ ...c, monto: Number(c.monto) }));
      const cobrado = r2(cs.reduce((s, c) => s + c.monto, 0));
      const total = Number(l.monto_total);
      return {
        id: l.id, nombre: l.nombre, porcentaje: Number(l.porcentaje), aplica_iva: l.aplica_iva,
        factura: (f => (f ? { ...f, numero_texto: f.numero ? `${f.tipo_comprobante || ''} ${String(f.punto_venta || 0).padStart(4, '0')}-${String(f.numero).padStart(8, '0')}`.trim() : 'sin número' } : null))(
          facturas.find(f => String(f.linea_id) === String(l.id))),
        monto_neto: Number(l.monto_neto), monto_iva: Number(l.monto_iva), monto_total: total,
        numero_factura: l.numero_factura, fecha_factura: l.fecha_factura, sin_factura: l.sin_factura, cobro_completo: l.cobro_completo,
        cobros: cs, cobrado,
        // Con el cobro completo, lo que falta son retenciones; si no, es lo que queda por cobrar
        retenciones: l.cobro_completo ? r2(total - cobrado) : 0,
        pendiente: l.cobro_completo ? 0 : r2(total - cobrado),
      };
    }),
  });
}));

// PUT /api/honorarios/rendiciones/:id { moneda_facturacion, cotizacion }
router.put('/rendiciones/:id', envolver(async (req, res) => {
  const moneda = req.body.moneda_facturacion === 'USD' ? 'USD' : 'ARS';
  const cotizacion = Number(req.body.cotizacion) || null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`UPDATE rendiciones SET moneda_facturacion = $1, cotizacion = $2 WHERE id = $3`, [moneda, cotizacion, req.params.id]);
    const base = await recalcular(client, req.params.id);
    await client.query('COMMIT');
    res.json({ total_base: base });
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));

// Sumar o quitar certificados de la rendición
router.post('/rendiciones/:id/certificados', envolver(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [ok] } = await client.query(
      `SELECT 1 FROM hon_certificados hc JOIN hon_contratos ct ON ct.id = hc.contrato_id JOIN rendiciones r ON r.id = $2
       WHERE hc.id = $1 AND ct.proyecto_id = r.proyecto_id
         AND NOT EXISTS (SELECT 1 FROM hon_rendicion_certificados h WHERE h.certificado_id = hc.id)`, [req.body.certificado_id, req.params.id]);
    if (!ok) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Ese certificado no se puede sumar (es de otro proyecto o ya está en una rendición)' }); }
    await client.query(`INSERT INTO hon_rendicion_certificados (rendicion_id, certificado_id) VALUES ($1, $2)`, [req.params.id, req.body.certificado_id]);
    await recalcular(client, req.params.id);
    await client.query('COMMIT');
    res.status(201).json({ ok: true });
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));
router.delete('/rendiciones/:id/certificados/:certificadoId', envolver(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM hon_rendicion_certificados WHERE rendicion_id = $1 AND certificado_id = $2`, [req.params.id, req.params.certificadoId]);
    await recalcular(client, req.params.id);
    await client.query('COMMIT');
    res.status(204).send();
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));

// Renglones del reparto: agregar, cambiar (% / IVA / factura / cobro completo) y quitar
router.post('/rendiciones/:id/lineas', envolver(async (req, res) => {
  const nombre = String(req.body.nombre || '').trim();
  if (!nombre) return res.status(400).json({ error: 'Poné el nombre de quien factura' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [{ orden }] } = await client.query(`SELECT COALESCE(MAX(orden), 0) + 1 AS orden FROM rendicion_honorarios_socios WHERE rendicion_id = $1`, [req.params.id]);
    await client.query(
      `INSERT INTO rendicion_honorarios_socios (rendicion_id, nombre, porcentaje, aplica_iva, monto_neto, monto_iva, monto_total, orden)
       VALUES ($1, $2, $3, $4, 0, 0, 0, $5)`, [req.params.id, nombre, Number(req.body.porcentaje) || 0, !!req.body.aplica_iva, orden]);
    await recalcular(client, req.params.id);
    await client.query('COMMIT');
    res.status(201).json({ ok: true });
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));
router.put('/lineas/:id', envolver(async (req, res) => {
  const { rows: [l] } = await query(`SELECT * FROM rendicion_honorarios_socios WHERE id::text = $1`, [String(req.params.id)]);
  if (!l) return res.status(404).json({ error: 'Renglón no encontrado' });
  const v = (k, actual) => (k in req.body ? req.body[k] : actual);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE rendicion_honorarios_socios SET nombre = $1, porcentaje = $2, aplica_iva = $3, numero_factura = $4,
         fecha_factura = $5, sin_factura = $6, cobro_completo = $7 WHERE id = $8`,
      [String(v('nombre', l.nombre)).trim() || l.nombre, Number(v('porcentaje', l.porcentaje)) || 0, !!v('aplica_iva', l.aplica_iva),
       v('numero_factura', l.numero_factura) || null, v('fecha_factura', l.fecha_factura) || null,
       !!v('sin_factura', l.sin_factura), !!v('cobro_completo', l.cobro_completo), l.id]);
    await recalcular(client, l.rendicion_id);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));
router.delete('/lineas/:id', envolver(async (req, res) => {
  const { rows: [l] } = await query(`SELECT rendicion_id FROM rendicion_honorarios_socios WHERE id::text = $1`, [String(req.params.id)]);
  if (!l) return res.status(404).json({ error: 'Renglón no encontrado' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM rendicion_honorarios_socios WHERE id::text = $1`, [String(req.params.id)]);
    await recalcular(client, l.rendicion_id);
    await client.query('COMMIT');
    res.status(204).send();
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));

// Cobros de una factura: con un ingreso ya cargado (toma su monto y fecha) o a mano
router.post('/lineas/:id/cobros', envolver(async (req, res) => {
  let { monto, fecha } = req.body;
  const ingresoId = req.body.ingreso_id || null;
  if (ingresoId) {
    const { rows: [ing] } = await query(`SELECT monto, to_char(fecha, 'YYYY-MM-DD') AS fecha FROM ingresos WHERE id::text = $1`, [String(ingresoId)]);
    if (!ing) return res.status(400).json({ error: 'Ingreso no encontrado' });
    monto = monto || ing.monto; fecha = fecha || ing.fecha;
  }
  if (!(Number(monto) > 0)) return res.status(400).json({ error: 'Poné el monto depositado' });
  await query(`INSERT INTO hon_cobros (linea_id, ingreso_id, fecha, monto, notas) VALUES ($1, $2, $3, $4, $5)`,
    [req.params.id, ingresoId, fecha || new Date().toISOString().slice(0, 10), Number(monto), req.body.notas || null]);
  res.status(201).json({ ok: true });
}));
router.delete('/cobros/:id', envolver(async (req, res) => {
  await query(`DELETE FROM hon_cobros WHERE id = $1`, [req.params.id]);
  res.status(204).send();
}));

// GET /api/honorarios/ingresos?proyecto_id= → ingresos del proyecto (o de su cliente sin proyecto)
// que todavía no están vinculados a un cobro de honorarios
router.get('/ingresos', envolver(async (req, res) => {
  const { rows: existe } = await query(`SELECT to_regclass('public.ingresos') AS t`);
  if (!existe[0].t) return res.json([]);
  const { rows } = await query(
    `SELECT i.id, to_char(i.fecha, 'YYYY-MM-DD') AS fecha, i.monto, i.moneda, i.descripcion, i.comprobante, p.nombre AS proyecto_nombre
     FROM ingresos i LEFT JOIN proyectos p ON p.id = i.proyecto_id
     WHERE (i.proyecto_id::text = $1 OR (i.proyecto_id IS NULL AND i.cliente_id = (SELECT cliente_id FROM proyectos WHERE id::text = $1)))
       AND NOT EXISTS (SELECT 1 FROM hon_cobros c WHERE c.ingreso_id = i.id)
     ORDER BY i.fecha DESC LIMIT 100`, [String(req.query.proyecto_id)]);
  res.json(rows.map(r => ({ ...r, monto: Number(r.monto) })));
}));

// Resumen de facturación y cobros de las rendiciones de certificados de un proyecto
router.get('/facturacion', envolver(async (req, res) => {
  const { rows } = await query(
    `SELECT r.id, r.tipo, r.numero, to_char(r.fecha, 'YYYY-MM-DD') AS fecha, r.moneda_facturacion AS moneda,
            (SELECT string_agg(ct.nombre || ' N° ' || hc.numero, ', ' ORDER BY ct.orden, hc.numero)
               FROM hon_rendicion_certificados h JOIN hon_certificados hc ON hc.id = h.certificado_id
               JOIN hon_contratos ct ON ct.id = hc.contrato_id WHERE h.rendicion_id = r.id) AS certificados,
            COALESCE(SUM(l.monto_total), 0) AS facturado,
            COALESCE(SUM(l.monto_iva), 0) AS iva,
            COALESCE(SUM((SELECT COALESCE(SUM(c.monto), 0) FROM hon_cobros c WHERE c.linea_id = l.id)), 0) AS cobrado,
            COALESCE(SUM(CASE WHEN l.cobro_completo THEN l.monto_total - (SELECT COALESCE(SUM(c.monto), 0) FROM hon_cobros c WHERE c.linea_id = l.id) ELSE 0 END), 0) AS retenciones,
            COALESCE(SUM(CASE WHEN l.cobro_completo THEN 0 ELSE l.monto_total - (SELECT COALESCE(SUM(c.monto), 0) FROM hon_cobros c WHERE c.linea_id = l.id) END), 0) AS pendiente
     FROM rendiciones r LEFT JOIN rendicion_honorarios_socios l ON l.rendicion_id = r.id
     WHERE r.proyecto_id::text = $1 AND EXISTS (SELECT 1 FROM hon_rendicion_certificados h WHERE h.rendicion_id = r.id)
     GROUP BY r.id ORDER BY r.fecha, r.numero`, [String(req.query.proyecto_id)]);
  res.json(rows.map(r => ({ ...r, facturado: Number(r.facturado), iva: Number(r.iva), cobrado: Number(r.cobrado), retenciones: Number(r.retenciones), pendiente: Number(r.pendiente) })));
}));

module.exports = router;
module.exports.certificadosDeRendicion = certificadosDeRendicion;
