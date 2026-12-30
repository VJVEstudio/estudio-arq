// Facturas emitidas por los socios (Gestión → Facturas). Es el registro central:
// cada factura se sube una sola vez (con OCR), queda pagada o impaga, y se puede vincular
// a ingresos (pagos que entraron, también los importados del banco) y al renglón de una
// rendición de honorarios (que la muestra con el link al PDF).
// Además resume, por socio, la facturación de los últimos 12 meses para el monotributo
// y el IVA facturado por mes de quien es responsable inscripto.
const express = require('express');
const multer = require('multer');
const { query, pool } = require('../db');
const auth = require('../middleware/auth');
const { subirArchivo } = require('../utils/supabaseStorage');
const { leerComprobante } = require('../utils/ocrComprobante');

const router = express.Router();
router.use(auth.verificar, auth.soloAdmin);
// Al cambiar facturas, cobros o vínculos se recalcula el IVA de los ingresos vinculados
router.use(require('../utils/ivaIngresos').recalcularDespues);

const envolver = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const TIPOS_ARCHIVO = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const soloDigitos = (t) => String(t || '').replace(/\D/g, '');
const normalizar = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// Topes de ingresos brutos anuales del monotributo vigentes desde el 1/08/2026 (ARCA).
// Se actualizan cada semestre (enero y julio): se editan desde la pantalla.
const TOPES_AGOSTO_2026 = [
  ['A', 12009410.45], ['B', 17595182.74], ['C', 24670494.31], ['D', 30628651.43],
  ['E', 36028231.33], ['F', 45151659.41], ['G', 53995798.87], ['H', 81924660.37],
  ['I', 91699761.90], ['J', 105012519.20], ['K', 126610838.75],
];

// ── Tablas: se crean solas la primera vez ───────────────────────────────────────
let esquemaListo = null;
function asegurarEsquema() {
  if (!esquemaListo) {
    esquemaListo = (async () => {
      const { rows } = await query(
        `SELECT table_name, data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND column_name = 'id'
           AND table_name IN ('socios', 'clientes', 'proyectos', 'ingresos', 'rendicion_honorarios_socios')`
      );
      const tipo = (t) => (rows.find(r => r.table_name === t)?.data_type === 'uuid' ? 'UUID' : 'INTEGER');
      const hay = (t) => rows.some(r => r.table_name === t);
      await query(`
        CREATE EXTENSION IF NOT EXISTS pgcrypto;
        ALTER TABLE socios ADD COLUMN IF NOT EXISTS condicion_fiscal TEXT;
        ALTER TABLE socios ADD COLUMN IF NOT EXISTS cuit TEXT;
        ALTER TABLE socios ADD COLUMN IF NOT EXISTS categoria_monotributo TEXT;
        CREATE TABLE IF NOT EXISTS facturas (
          id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          socio_id         ${tipo('socios')} NOT NULL REFERENCES socios(id),
          tipo_comprobante TEXT NOT NULL DEFAULT 'C',
          punto_venta      INTEGER,
          numero           INTEGER,
          fecha            DATE NOT NULL,
          cliente_id       ${tipo('clientes')} REFERENCES clientes(id) ON DELETE SET NULL,
          cliente_nombre   TEXT,
          cliente_cuit     TEXT,
          proyecto_id      ${tipo('proyectos')} REFERENCES proyectos(id) ON DELETE SET NULL,
          descripcion      TEXT,
          moneda           TEXT NOT NULL DEFAULT 'ARS',
          neto             NUMERIC(14,2) NOT NULL DEFAULT 0,
          iva              NUMERIC(14,2) NOT NULL DEFAULT 0,
          total            NUMERIC(14,2) NOT NULL DEFAULT 0,
          archivo_url      TEXT,
          linea_id         ${tipo('rendicion_honorarios_socios')} UNIQUE${hay('rendicion_honorarios_socios') ? ' REFERENCES rendicion_honorarios_socios(id) ON DELETE SET NULL' : ''},
          pagada_manual    BOOLEAN NOT NULL DEFAULT FALSE,
          fecha_pago       DATE,
          notas            TEXT,
          created_at       TIMESTAMPTZ DEFAULT NOW()
        );
        ALTER TABLE facturas ADD COLUMN IF NOT EXISTS cotizacion NUMERIC(14,4);
        -- Clase de comprobante: factura, nota de crédito (resta) o nota de débito (suma).
        -- Las notas pueden indicar la factura que ajustan.
        ALTER TABLE facturas ADD COLUMN IF NOT EXISTS clase TEXT NOT NULL DEFAULT 'factura';
        ALTER TABLE facturas ADD COLUMN IF NOT EXISTS factura_ajustada_id UUID REFERENCES facturas(id) ON DELETE SET NULL;
        -- La numeración de las notas es independiente de la de las facturas
        DROP INDEX IF EXISTS facturas_unica;
        CREATE UNIQUE INDEX IF NOT EXISTS facturas_unica_clase
          ON facturas (socio_id, clase, tipo_comprobante, punto_venta, numero) WHERE numero IS NOT NULL;
        CREATE TABLE IF NOT EXISTS facturas_ingresos (
          factura_id UUID NOT NULL REFERENCES facturas(id) ON DELETE CASCADE,
          ingreso_id ${tipo('ingresos')} NOT NULL${hay('ingresos') ? ' REFERENCES ingresos(id) ON DELETE CASCADE' : ''},
          PRIMARY KEY (factura_id, ingreso_id)
        );
        CREATE TABLE IF NOT EXISTS mono_topes (
          categoria     TEXT PRIMARY KEY,
          tope          NUMERIC(16,2) NOT NULL,
          vigente_desde DATE
        );
      `);
      // Datos iniciales: Santiago Viale es responsable inscripto; el resto, monotributistas
      await query(`UPDATE socios SET condicion_fiscal = CASE WHEN nombre ILIKE '%santiago%' THEN 'responsable_inscripto' ELSE 'monotributo' END
                   WHERE condicion_fiscal IS NULL`);
      const { rows: [{ n }] } = await query(`SELECT COUNT(*)::int AS n FROM mono_topes`);
      if (!n) {
        for (const [c, t] of TOPES_AGOSTO_2026) {
          await query(`INSERT INTO mono_topes (categoria, tope, vigente_desde) VALUES ($1, $2, '2026-08-01')`, [c, t]);
        }
      }
    })().catch(err => { esquemaListo = null; throw err; });
  }
  return esquemaListo;
}
router.use(async (req, res, next) => {
  try { await asegurarEsquema(); next(); }
  catch (err) {
    console.error('Error creando tablas de facturas:', err);
    res.status(500).json({ error: 'No se pudieron preparar las tablas de facturas' });
  }
});

// ── Número de comprobante: "C 0001-00000123", "A0002-00000456", "FC C 1-123" ──
function separarNumero(texto) {
  const t = String(texto || '').toUpperCase();
  const tipo = (t.match(/\b([ABCEM])\s*[-]?\s*\d/) || t.match(/^\s*(?:FC|FACTURA)?\s*([ABCEM])\b/) || [])[1] || null;
  const m = t.match(/(\d{1,5})\s*-\s*(\d{1,8})/);
  if (m) return { tipo_comprobante: tipo, punto_venta: Number(m[1]), numero: Number(m[2]) };
  const solo = t.match(/(\d{1,8})\s*$/);
  return { tipo_comprobante: tipo, punto_venta: null, numero: solo ? Number(solo[1]) : null };
}
const CLASES = { factura: 'Factura', nota_credito: 'Nota de crédito', nota_debito: 'Nota de débito' };
const SIGNO = `(CASE WHEN clase = 'nota_credito' THEN -1 ELSE 1 END)`;
const textoNumero = (f) => (f.numero
  ? `${f.tipo_comprobante || ''} ${String(f.punto_venta || 0).padStart(4, '0')}-${String(f.numero).padStart(8, '0')}`.trim()
  : 'sin número');

// ── Consulta de facturas con su estado de pago ─────────────────────────────────
// Pagada: marcada a mano, con algún ingreso vinculado, o con el renglón de honorarios
// cobrado por completo. Parcial: el renglón tiene pagos pero no está completo.
async function listarFacturas(filtros = {}) {
  const cond = ['TRUE'];
  const params = [];
  const p = (v) => { params.push(v); return `$${params.length}`; };
  if (filtros.id) cond.push(`f.id = ${p(filtros.id)}`);
  if (filtros.socio_id) cond.push(`f.socio_id::text = ${p(String(filtros.socio_id))}`);
  if (filtros.desde) cond.push(`f.fecha >= ${p(filtros.desde)}`);
  if (filtros.hasta) cond.push(`f.fecha <= ${p(filtros.hasta)}`);
  const { rows: [{ hayCobros }] } = await query(`SELECT to_regclass('public.hon_cobros') IS NOT NULL AS "hayCobros"`);
  const cobrosLinea = hayCobros ? `(SELECT COALESCE(SUM(c.monto), 0) FROM hon_cobros c WHERE c.linea_id = l.id)` : '0';
  const { rows } = await query(
    `SELECT f.*, to_char(f.fecha, 'YYYY-MM-DD') AS fecha, to_char(f.fecha_pago, 'YYYY-MM-DD') AS fecha_pago,
            s.nombre AS socio_nombre, s.condicion_fiscal,
            cl.nombre_razon_social AS cliente_razon, pr.nombre AS proyecto_nombre,
            l.id AS l_id, l.nombre AS l_nombre, l.monto_total AS l_total, l.cobro_completo AS l_completo,
            r.id AS rendicion_id, r.tipo AS rendicion_tipo, r.numero AS rendicion_numero,
            ${cobrosLinea} AS l_cobrado,
            COALESCE((SELECT json_agg(json_build_object('id', i.id, 'fecha', to_char(i.fecha, 'YYYY-MM-DD'), 'monto', i.monto,
                       'moneda', i.moneda, 'descripcion', i.descripcion) ORDER BY i.fecha)
                      FROM facturas_ingresos fi JOIN ingresos i ON i.id = fi.ingreso_id WHERE fi.factura_id = f.id), '[]') AS ingresos
     FROM facturas f
     JOIN socios s ON s.id = f.socio_id
     LEFT JOIN clientes cl ON cl.id = f.cliente_id
     LEFT JOIN proyectos pr ON pr.id = f.proyecto_id
     LEFT JOIN rendicion_honorarios_socios l ON l.id = f.linea_id
     LEFT JOIN LATERAL (SELECT tipo_comprobante AS aj_tipo, punto_venta AS aj_pv, numero AS aj_num FROM facturas x WHERE x.id = f.factura_ajustada_id) aj ON TRUE
     LEFT JOIN rendiciones r ON r.id = l.rendicion_id
     WHERE ${cond.join(' AND ')}
     ORDER BY f.fecha DESC, f.numero DESC NULLS LAST`, params);
  return rows.map(f => {
    const ingresos = (f.ingresos || []).map(i => ({ ...i, monto: Number(i.monto) }));
    const cobradoIngresos = ingresos.reduce((s, i) => s + i.monto, 0);
    const cobradoLinea = Number(f.l_cobrado || 0);
    const total = Number(f.total);
    const signo = f.clase === 'nota_credito' ? -1 : 1;
    let estado = 'impaga';
    if (f.clase === 'nota_credito') estado = 'nota_credito';
    else if (f.pagada_manual || ingresos.length || (f.l_id && (f.l_completo || cobradoLinea >= total - 0.5))) estado = 'pagada';
    else if (cobradoLinea > 0) estado = 'parcial';
    const fechaPago = f.fecha_pago || ingresos.at(-1)?.fecha || null;
    return {
      id: f.id, socio_id: f.socio_id, socio_nombre: f.socio_nombre, condicion_fiscal: f.condicion_fiscal,
      tipo_comprobante: f.tipo_comprobante, punto_venta: f.punto_venta, numero: f.numero, numero_texto: textoNumero(f),
      fecha: f.fecha, cliente_id: f.cliente_id, cliente_nombre: f.cliente_razon || f.cliente_nombre, cliente_cuit: f.cliente_cuit,
      proyecto_id: f.proyecto_id, proyecto_nombre: f.proyecto_nombre, descripcion: f.descripcion,
      clase: f.clase, clase_texto: CLASES[f.clase] || 'Factura', signo,
      factura_ajustada_id: f.factura_ajustada_id, factura_ajustada: f.aj_tipo ? textoNumero({ tipo_comprobante: f.aj_tipo, punto_venta: f.aj_pv, numero: f.aj_num }) : null,
      moneda: f.moneda, neto: Number(f.neto), iva: Number(f.iva), total,
      // Las facturas en dólares traen el tipo de cambio: lo que cuenta en pesos es total × cotización
      cotizacion: f.cotizacion == null ? null : Number(f.cotizacion),
      // Con signo: las notas de crédito restan
      total_ars: signo * (f.moneda === 'USD' ? r2(total * Number(f.cotizacion || 0)) : total),
      iva_ars: signo * (f.moneda === 'USD' ? r2(Number(f.iva) * Number(f.cotizacion || 0)) : Number(f.iva)),
      archivo_url: f.archivo_url, notas: f.notas, pagada_manual: f.pagada_manual, fecha_pago: fechaPago,
      linea: f.l_id ? { id: f.l_id, rendicion_id: f.rendicion_id, rendicion: `${f.rendicion_tipo}${f.rendicion_numero}`, total: Number(f.l_total), cobrado: cobradoLinea, completo: f.l_completo } : null,
      ingresos, cobrado: r2(cobradoIngresos + cobradoLinea),
      estado,
    };
  });
}

router.get('/', envolver(async (req, res) => {
  let lista = await listarFacturas(req.query);
  if (req.query.estado === 'impagas') lista = lista.filter(f => f.estado === 'impaga' || f.estado === 'parcial');
  if (req.query.estado === 'pagadas') lista = lista.filter(f => f.estado === 'pagada');
  res.json(lista);
}));

// ── Datos fiscales de los socios y topes del monotributo ───────────────────────
router.get('/config', envolver(async (req, res) => {
  const [{ rows: socios }, { rows: topes }] = await Promise.all([
    query(`SELECT id, nombre, condicion_fiscal, cuit, categoria_monotributo FROM socios WHERE activo = TRUE ORDER BY id`),
    query(`SELECT categoria, tope::float AS tope, to_char(vigente_desde, 'YYYY-MM-DD') AS vigente_desde FROM mono_topes ORDER BY tope`),
  ]);
  res.json({ socios, topes });
}));
router.put('/config', envolver(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const s of req.body.socios || []) {
      await client.query(`UPDATE socios SET condicion_fiscal = $1, cuit = $2, categoria_monotributo = $3 WHERE id::text = $4`,
        [s.condicion_fiscal === 'responsable_inscripto' ? 'responsable_inscripto' : 'monotributo', s.cuit || null,
         s.categoria_monotributo || null, String(s.id)]);
    }
    if (Array.isArray(req.body.topes) && req.body.topes.length) {
      await client.query(`DELETE FROM mono_topes`);
      for (const t of req.body.topes) {
        if (!t.categoria || !(Number(t.tope) > 0)) continue;
        await client.query(`INSERT INTO mono_topes (categoria, tope, vigente_desde) VALUES ($1, $2, $3)`,
          [String(t.categoria).toUpperCase().trim(), Number(t.tope), t.vigente_desde || null]);
      }
    }
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}));

// ── Resumen por socio: monotributo (12 meses) e IVA mensual (responsable inscripto) ──
const ymd = (d) => d.toISOString().slice(0, 10);
const primeroDeMes = (anio, mes0) => new Date(Date.UTC(anio, mes0, 1));
const ultimoDeMes = (anio, mes0) => new Date(Date.UTC(anio, mes0 + 1, 0));
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// Próxima recategorización: en enero se miran enero-diciembre del año anterior; en julio,
// julio del año anterior a junio. Vence a principios de febrero y de agosto.
function proximaRecategorizacion(hoy) {
  const anio = hoy.getUTCFullYear();
  const mes = hoy.getUTCMonth();
  if (mes === 0) return { mes: `enero ${anio}`, desde: primeroDeMes(anio - 1, 0), hasta: ultimoDeMes(anio - 1, 11), vence: `5 de febrero de ${anio}` };
  if (mes <= 6) return { mes: `julio ${anio}`, desde: primeroDeMes(anio - 1, 6), hasta: ultimoDeMes(anio, 5), vence: `5 de agosto de ${anio}` };
  return { mes: `enero ${anio + 1}`, desde: primeroDeMes(anio, 0), hasta: ultimoDeMes(anio, 11), vence: `5 de febrero de ${anio + 1}` };
}

// Vencimiento aproximado de la DJ mensual de IVA: desde el día 18 del mes siguiente, un día
// hábil por cada par de terminaciones de CUIT (0-1, 2-3, 4-5, 6-7, 8-9). No cuenta feriados.
function vencimientoIva(anio, mes0, cuit) {
  const digito = Number(soloDigitos(cuit).slice(-1));
  const grupo = Number.isFinite(digito) && soloDigitos(cuit) ? Math.floor(digito / 2) : null;
  let d = new Date(Date.UTC(anio, mes0 + 1, 18));
  const habil = () => { while ([0, 6].includes(d.getUTCDay())) d = new Date(d.getTime() + 86400000); };
  habil();
  if (grupo == null) return { primero: ymd(d), exacto: false };
  const primero = ymd(d);
  for (let i = 0; i < grupo; i++) { d = new Date(d.getTime() + 86400000); habil(); }
  return { fecha: ymd(d), primero, exacto: true };
}

router.get('/resumen', envolver(async (req, res) => {
  const hoy = req.query.hoy ? new Date(`${req.query.hoy}T12:00:00Z`) : new Date();
  const [{ rows: socios }, { rows: topes }] = await Promise.all([
    query(`SELECT id, nombre, condicion_fiscal, cuit, categoria_monotributo FROM socios WHERE activo = TRUE ORDER BY id`),
    query(`SELECT categoria, tope::float AS tope FROM mono_topes ORDER BY tope`),
  ]);
  const desde12 = primeroDeMes(hoy.getUTCFullYear(), hoy.getUTCMonth() - 11);
  const recat = proximaRecategorizacion(hoy);
  const desdeTodo = new Date(Math.min(desde12.getTime(), recat.desde.getTime()));
  // Para el monotributo cuenta lo facturado (devengado), cobrado o no. Las facturas en
  // dólares se suman en pesos con el tipo de cambio que figura en la factura.
  const { rows: facturas } = await query(
    // Las notas de crédito restan (y su IVA también)
    `SELECT socio_id, to_char(fecha, 'YYYY-MM-DD') AS fecha, moneda, (moneda = 'USD' AND cotizacion IS NULL) AS sin_cotizacion,
            (neto * CASE WHEN moneda = 'USD' THEN COALESCE(cotizacion, 0) ELSE 1 END * ${SIGNO})::float AS neto,
            (iva * CASE WHEN moneda = 'USD' THEN COALESCE(cotizacion, 0) ELSE 1 END * ${SIGNO})::float AS iva,
            (total * CASE WHEN moneda = 'USD' THEN COALESCE(cotizacion, 0) ELSE 1 END * ${SIGNO})::float AS total
     FROM facturas WHERE fecha >= $1`, [ymd(desdeTodo)]);

  const categoriaPara = (monto) => topes.find(t => monto <= t.tope) || null;
  res.json({
    hoy: ymd(hoy),
    recategorizacion: { mes: recat.mes, desde: ymd(recat.desde), hasta: ymd(recat.hasta), vence: recat.vence },
    topes,
    socios: socios.map(s => {
      const propias = facturas.filter(f => String(f.socio_id) === String(s.id));
      const enDolares = propias.filter(f => f.sin_cotizacion && f.fecha >= ymd(desdeTodo)).length;
      const sumar = (desde, hasta) => r2(propias.filter(f => f.fecha >= desde && f.fecha <= hasta).reduce((a, f) => a + f.total, 0));
      const base = { id: s.id, nombre: s.nombre, condicion_fiscal: s.condicion_fiscal, cuit: s.cuit, facturas_en_dolares: enDolares };
      if (s.condicion_fiscal === 'responsable_inscripto') {
        // IVA facturado (débito fiscal) de los últimos 12 meses, mes por mes
        const meses = [];
        for (let i = 0; i < 12; i++) {
          const a = hoy.getUTCFullYear();
          const m = hoy.getUTCMonth() - i;
          const ini = primeroDeMes(a, m);
          const fin = ultimoDeMes(a, m);
          const del = propias.filter(f => f.fecha >= ymd(ini) && f.fecha <= ymd(fin));
          meses.push({
            periodo: `${MESES[ini.getUTCMonth()]} ${ini.getUTCFullYear()}`, desde: ymd(ini),
            facturas: del.length, neto: r2(del.reduce((x, f) => x + f.neto, 0)), iva: r2(del.reduce((x, f) => x + f.iva, 0)),
            vencimiento: vencimientoIva(ini.getUTCFullYear(), ini.getUTCMonth(), s.cuit),
          });
        }
        return { ...base, iva_meses: meses, total_12_meses: sumar(ymd(desde12), ymd(hoy)) };
      }
      const total12 = sumar(ymd(desde12), ymd(hoy));
      const totalRecat = sumar(ymd(recat.desde), ymd(recat.hasta));
      const cat = categoriaPara(totalRecat);
      const cat12 = categoriaPara(total12);
      return {
        ...base,
        categoria_actual: s.categoria_monotributo || null,
        total_12_meses: total12, desde_12_meses: ymd(desde12), categoria_12_meses: cat12?.categoria || null,
        total_recategorizacion: totalRecat,
        categoria_recategorizacion: cat?.categoria || null, tope_categoria: cat?.tope || null,
        margen: cat ? r2(cat.tope - totalRecat) : null,
        excede_maximo: !cat && totalRecat > 0,
      };
    }),
  });
}));

// ── Subir una factura con OCR: devuelve los datos leídos y sugerencias ──────────
// Interpreta lo leído por OCR como una factura de un socio: socio emisor, cliente, número
// y si ya está cargada. Lo usan esta ruta y la lectura de facturas al cargar un ingreso.
async function analizarLeido(leido) {
  await asegurarEsquema();
  const num = separarNumero(leido.numero_comprobante);
  // Socio por CUIT del emisor (o por nombre)
  const { rows: socios } = await query(`SELECT id, nombre, cuit FROM socios WHERE activo = TRUE`);
  const socio = socios.find(s => s.cuit && soloDigitos(s.cuit) === soloDigitos(leido.cuit_emisor))
    || socios.find(s => leido.proveedor && normalizar(leido.proveedor).includes(normalizar(s.nombre)));
  // Cliente por CUIT o nombre
  const { rows: clientes } = await query(`SELECT id, nombre_razon_social, cuit FROM clientes`);
  const cliente = clientes.find(c => c.cuit && soloDigitos(c.cuit) && soloDigitos(c.cuit) === soloDigitos(leido.cuit_receptor))
    || clientes.find(c => leido.receptor && normalizar(c.nombre_razon_social) === normalizar(leido.receptor));
  const clase = CLASES[leido.tipo_documento] ? leido.tipo_documento : 'factura';
  const tipo = num.tipo_comprobante || (Number(leido.iva) > 0 ? 'A' : 'C');
  // ¿Ya está cargado? (mismo socio, clase, tipo, punto de venta y número). Sin socio reconocido,
  // se busca por tipo, punto de venta y número en cualquier socio.
  let duplicada = null;
  if (num.numero) {
    const { rows: [dup] } = await query(
      `SELECT id FROM facturas WHERE ($1::int IS NULL OR socio_id = $1) AND clase = $2 AND tipo_comprobante = $3
         AND punto_venta IS NOT DISTINCT FROM $4 AND numero = $5 LIMIT 1`,
      [socio?.id || null, clase, tipo, num.punto_venta, num.numero]);
    duplicada = dup?.id || null;
  }
  return {
    duplicada,
    datos: {
      clase,
      socio_id: socio?.id || null,
      tipo_comprobante: tipo,
      punto_venta: num.punto_venta, numero: num.numero,
      fecha: leido.fecha || null,
      cliente_id: cliente?.id || null, cliente_nombre: leido.receptor || null, cliente_cuit: leido.cuit_receptor || null,
      descripcion: leido.descripcion || null,
      moneda: leido.moneda === 'USD' ? 'USD' : 'ARS',
      neto: Number(leido.monto_neto) || 0, iva: Number(leido.iva) || 0, total: Number(leido.monto_total) || 0,
      cotizacion: Number(leido.tipo_cambio) || null,
    },
    emisor_leido: leido.proveedor || null, cuit_emisor_leido: leido.cuit_emisor || null,
  };
}

router.post('/ocr', upload.single('archivo'), envolver(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No se recibió ningún archivo' });
  const { buffer, mimetype, originalname } = req.file;
  if (!TIPOS_ARCHIVO.includes(mimetype)) return res.status(400).json({ error: 'Formato no soportado (PDF, JPG, PNG o WEBP)' });
  const [archivo_url, leido] = await Promise.all([
    subirArchivo(buffer, originalname, mimetype, 'facturas'),
    leerComprobante(buffer, mimetype).catch(err => { console.error('OCR de factura:', err.message); return {}; }),
  ]);
  res.json({ archivo_url, ...(await analizarLeido(leido)) });
}));

// Sugerencias para vincular: renglones de rendiciones de honorarios del socio sin factura
// e ingresos sin factura con un monto parecido
router.get('/sugerencias', envolver(async (req, res) => {
  const { socio_id, total, fecha, factura_id } = req.query;
  let lineas = [];
  if (socio_id) {
    const { rows: [s] } = await query(`SELECT nombre FROM socios WHERE id::text = $1`, [String(socio_id)]);
    const { rows } = await query(
      `SELECT l.id, l.nombre, l.monto_total::float AS total, to_char(r.fecha, 'YYYY-MM-DD') AS fecha, r.id AS rendicion_id,
              r.tipo || r.numero AS rendicion, p.nombre AS proyecto_nombre, r.moneda_facturacion
       FROM rendicion_honorarios_socios l JOIN rendiciones r ON r.id = l.rendicion_id JOIN proyectos p ON p.id = r.proyecto_id
       WHERE NOT EXISTS (SELECT 1 FROM facturas f WHERE f.linea_id = l.id AND f.id::text IS DISTINCT FROM $1)
       ORDER BY r.fecha DESC LIMIT 200`, [factura_id || null]);
    lineas = rows.filter(l => s && normalizar(l.nombre) === normalizar(s.nombre))
      .map(l => ({ ...l, parecido: total ? Math.abs(l.total - Number(total)) < Math.max(1, Number(total) * 0.01) : false }))
      .sort((a, b) => Number(b.parecido) - Number(a.parecido));
  }
  const { rows: [{ hayIng }] } = await query(`SELECT to_regclass('public.ingresos') IS NOT NULL AS "hayIng"`);
  let ingresos = [];
  if (hayIng) {
    const { rows } = await query(
      `SELECT i.id, to_char(i.fecha, 'YYYY-MM-DD') AS fecha, i.monto::float AS monto, i.moneda, i.descripcion,
              c.nombre_razon_social AS cliente_nombre, p.nombre AS proyecto_nombre
       FROM ingresos i LEFT JOIN clientes c ON c.id = i.cliente_id LEFT JOIN proyectos p ON p.id = i.proyecto_id
       WHERE NOT EXISTS (SELECT 1 FROM facturas_ingresos fi WHERE fi.ingreso_id = i.id AND fi.factura_id::text IS DISTINCT FROM $1)
         AND ($2::date IS NULL OR i.fecha >= $2::date - 30)
       ORDER BY i.fecha DESC LIMIT 150`, [factura_id || null, fecha || null]);
    // El depósito suele ser menor que la factura por las retenciones: se ordena por cercanía
    ingresos = rows.map(i => ({ ...i, diferencia: total ? r2(Number(total) - i.monto) : null }))
      .sort((a, b) => (total ? Math.abs(a.diferencia) - Math.abs(b.diferencia) : 0));
  }
  res.json({ lineas, ingresos });
}));

// ── Alta, edición y baja ────────────────────────────────────────────────────────
function datosFactura(b) {
  if (!b.socio_id) return { error: 'Elegí qué socio emitió la factura' };
  if (!b.fecha) return { error: 'Falta la fecha' };
  const total = Number(b.total);
  if (!(total > 0)) return { error: 'Falta el total de la factura' };
  if (b.moneda === 'USD' && !(Number(b.cotizacion) > 0)) return { error: 'Las facturas en dólares necesitan el tipo de cambio que figura en la factura' };
  return {
    clase: CLASES[b.clase] ? b.clase : 'factura',
    factura_ajustada_id: b.clase && b.clase !== 'factura' ? (b.factura_ajustada_id || null) : null,
    socio_id: b.socio_id, tipo_comprobante: String(b.tipo_comprobante || 'C').toUpperCase().slice(0, 2),
    punto_venta: b.punto_venta === '' || b.punto_venta == null ? null : Number(b.punto_venta),
    numero: b.numero === '' || b.numero == null ? null : Number(b.numero),
    cotizacion: b.moneda === 'USD' ? (Number(b.cotizacion) || null) : null,
    fecha: b.fecha, cliente_id: b.cliente_id || null, cliente_nombre: b.cliente_nombre || null, cliente_cuit: b.cliente_cuit || null,
    proyecto_id: b.proyecto_id || null, descripcion: b.descripcion || null,
    moneda: b.moneda === 'USD' ? 'USD' : 'ARS',
    neto: Number(b.neto) || r2(total - (Number(b.iva) || 0)), iva: Number(b.iva) || 0, total,
    archivo_url: b.archivo_url || null, notas: b.notas || null,
    pagada_manual: !!b.pagada_manual, fecha_pago: b.pagada_manual ? (b.fecha_pago || null) : null,
    linea_id: b.linea_id || null,
  };
}
const COLS = ['socio_id', 'tipo_comprobante', 'punto_venta', 'numero', 'fecha', 'cliente_id', 'cliente_nombre', 'cliente_cuit',
  'proyecto_id', 'descripcion', 'moneda', 'neto', 'iva', 'total', 'archivo_url', 'notas', 'pagada_manual', 'fecha_pago', 'linea_id', 'cotizacion', 'clase', 'factura_ajustada_id'];

// Si la factura se vincula a un renglón de rendición, el renglón toma su número y fecha
async function copiarARenglon(client, d) {
  if (!d.linea_id) return;
  await client.query(
    `UPDATE rendicion_honorarios_socios SET numero_factura = $1, fecha_factura = $2, sin_factura = FALSE WHERE id::text = $3`,
    [textoNumero(d), d.fecha, String(d.linea_id)]).catch(() => {});
}
async function guardarIngresos(client, facturaId, ingresoIds) {
  if (!Array.isArray(ingresoIds)) return;
  await client.query(`DELETE FROM facturas_ingresos WHERE factura_id = $1`, [facturaId]);
  for (const id of ingresoIds.filter(Boolean)) {
    await client.query(`INSERT INTO facturas_ingresos (factura_id, ingreso_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [facturaId, id]);
  }
}
const errorDuplicada = (err) => err.code === '23505'
  ? (/facturas_unica/.test(err.constraint || err.message)
    ? 'Ese comprobante ya está cargado (mismo socio, clase, tipo y número)'
    : 'Ese renglón de rendición ya tiene otra factura vinculada')
  : null;

router.post('/', envolver(async (req, res) => {
  const d = datosFactura(req.body);
  if (d.error) return res.status(400).json({ error: d.error });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [f] } = await client.query(
      `INSERT INTO facturas (${COLS.join(', ')}) VALUES (${COLS.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      COLS.map(c => d[c]));
    await guardarIngresos(client, f.id, req.body.ingreso_ids);
    await copiarARenglon(client, d);
    await client.query('COMMIT');
    res.status(201).json((await listarFacturas({ id: f.id }))[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    const msg = errorDuplicada(err);
    if (msg) return res.status(400).json({ error: msg });
    throw err;
  } finally { client.release(); }
}));

router.put('/:id', envolver(async (req, res) => {
  const d = datosFactura(req.body);
  if (d.error) return res.status(400).json({ error: d.error });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rowCount } = await client.query(
      `UPDATE facturas SET ${COLS.map((c, i) => `${c} = $${i + 1}`).join(', ')} WHERE id = $${COLS.length + 1}`,
      [...COLS.map(c => d[c]), req.params.id]);
    if (!rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Factura no encontrada' }); }
    await guardarIngresos(client, req.params.id, req.body.ingreso_ids);
    await copiarARenglon(client, d);
    await client.query('COMMIT');
    res.json((await listarFacturas({ id: req.params.id }))[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    const msg = errorDuplicada(err);
    if (msg) return res.status(400).json({ error: msg });
    throw err;
  } finally { client.release(); }
}));

// Vincular o desvincular la factura de un renglón de rendición de honorarios
router.put('/:id/linea', envolver(async (req, res) => {
  const lineaId = req.body.linea_id || null;
  try {
    await query(`UPDATE facturas SET linea_id = $1 WHERE id = $2`, [lineaId, req.params.id]);
  } catch (err) {
    const msg = errorDuplicada(err);
    if (msg) return res.status(400).json({ error: msg });
    throw err;
  }
  const [f] = await listarFacturas({ id: req.params.id });
  if (lineaId && f) await copiarARenglon({ query }, { ...f, linea_id: lineaId });
  res.json(f);
}));

router.delete('/:id', envolver(async (req, res) => {
  await query(`DELETE FROM facturas WHERE id = $1`, [req.params.id]);
  res.status(204).send();
}));

// Al cargar un ingreso con su factura: vincula la factura ya cargada, o la crea en Facturas
// (con el archivo leído) y la vincula. Devuelve el id de la factura.
function prepararFactura(ingreso, f) {
  const b = { ...f.datos, archivo_url: f.archivo_url || ingreso.archivo_url || null };
  if (!b.proyecto_id) b.proyecto_id = ingreso.proyecto_id || null;
  if (!b.cliente_id) b.cliente_id = ingreso.cliente_id || null;
  if (!b.fecha) b.fecha = ingreso.fecha;
  // Factura en dólares sin tipo de cambio leído: el oficial del día del ingreso
  if (b.moneda === 'USD' && !(Number(b.cotizacion) > 0)) b.cotizacion = Number(ingreso.cotizacion_dolar) || null;
  return datosFactura(b);
}
// Antes de guardar el ingreso: ¿la factura a crear tiene lo necesario? (devuelve el error o null)
function validarFacturaDeIngreso(ingreso, f) {
  if (!f || f.id || !f.datos) return null;
  const d = prepararFactura({ ...ingreso, cotizacion_dolar: ingreso.cotizacion_dolar || 1 }, f);
  return d.error ? `Factura: ${d.error}` : null;
}
async function facturaDeIngreso(ingreso, f) {
  await asegurarEsquema();
  if (f.id) {
    await query(`INSERT INTO facturas_ingresos (factura_id, ingreso_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [f.id, ingreso.id]);
    return f.id;
  }
  const d = prepararFactura(ingreso, f);
  if (d.error) throw Object.assign(new Error(d.error), { status: 400 });
  try {
    const { rows: [nueva] } = await query(
      `INSERT INTO facturas (${COLS.join(', ')}) VALUES (${COLS.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      COLS.map(c => d[c]));
    await query(`INSERT INTO facturas_ingresos (factura_id, ingreso_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [nueva.id, ingreso.id]);
    return nueva.id;
  } catch (err) {
    const msg = errorDuplicada(err);
    if (msg) throw Object.assign(new Error(msg), { status: 400 });
    throw err;
  }
}

module.exports = router;
module.exports.asegurarEsquema = asegurarEsquema;
module.exports.analizarLeido = analizarLeido;
module.exports.facturaDeIngreso = facturaDeIngreso;
module.exports.validarFacturaDeIngreso = validarFacturaDeIngreso;
