const express = require('express');
const { query } = require('../db');
const auth = require('../middleware/auth');
const { obtenerCotizacionOficial } = require('../utils/cotizacion');
const { tarifaSQL, costoSQL, monotributoSQL, joinLiqSQL, liquidadaSQL } = require('../utils/costoHoras');

const router = express.Router();
router.use(auth.verificar, auth.soloAdmin);
// IVA de ingresos: columnas y vista ingresos_netos (los reportes cuentan el neto de IVA)
router.use((req, res, next) => require('../utils/ivaIngresos').asegurarEsquemaIva().then(() => next()).catch(next));

// Período opcional (?desde=AAAA-MM-DD&hasta=AAAA-MM-DD) para los reportes de un proyecto.
// Va como parámetros $2 y $3 de cada consulta; vacío = todo el proyecto.
function periodo(req) {
  const fecha = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const desde = fecha(req.query.desde), hasta = fecha(req.query.hasta);
  return {
    desde, hasta,
    params: (id) => [id, desde, hasta],
    sql: (a) => `AND ($2::date IS NULL OR ${a}.fecha >= $2::date) AND ($3::date IS NULL OR ${a}.fecha <= $3::date)`,
  };
}

// Horas de dibujo estimadas por m² cuando el proyecto no tiene un valor propio
const HORAS_POR_M2_DEFECTO = 1.75;

router.get('/proyecto/:id', async (req, res) => {
  const { id } = req.params;
  const per = periodo(req);
  const { rows: [proyecto] } = await query(
    `SELECT p.*, c.nombre_razon_social AS cliente_nombre, c.cuit, c.email AS cliente_email
     FROM proyectos p JOIN clientes c ON c.id = p.cliente_id WHERE p.id = $1`, [id]
  );
  if (!proyecto) return res.status(404).json({ error: 'Proyecto no encontrado' });

  const { rows: ingresos } = await query(
    `SELECT i.fecha, i.monto, i.moneda, i.tipo, i.comprobante, i.descripcion,
            i.es_del_estudio, i.cotizacion_dolar, s.nombre AS socio_nombre,
            COALESCE(json_agg(json_build_object('socio', sc.nombre, 'monto', isc.monto_asignado))
              FILTER (WHERE isc.id IS NOT NULL), '[]') AS distribucion
     FROM ingresos_netos i
     LEFT JOIN socios s ON s.id = i.socio_id
     LEFT JOIN ingreso_socios isc ON isc.ingreso_id = i.id
     LEFT JOIN socios sc ON sc.id = isc.socio_id
     WHERE i.proyecto_id = $1 ${per.sql('i')} GROUP BY i.id, i.fecha, i.monto, i.moneda, i.tipo, i.comprobante, i.descripcion, i.es_del_estudio, i.cotizacion_dolar, s.nombre ORDER BY i.fecha ASC`, per.params(id)
  );

  // Egresos directos: excluye 'dibujantes' (doble conteo con horas) y las extracciones de socios (no son gasto)
  const { rows: egresos } = await query(
    `SELECT e.fecha, e.monto, e.moneda, e.categoria, e.comprobante, e.descripcion,
            e.pagado_por_estudio, e.cotizacion_dolar, d.nombre AS destinatario_nombre, s.nombre AS socio_nombre
     FROM egresos e
     JOIN destinatarios d ON d.id = e.destinatario_id
     LEFT JOIN socios s ON s.id = e.socio_id
     WHERE e.proyecto_id = $1 AND e.categoria NOT IN ('dibujantes', 'extraccion_socio') ${per.sql('e')} ORDER BY e.fecha ASC`, per.params(id)
  );

  // Horas: liquidadas a la tarifa de su liquidación; sin liquidar, a la tarifa actual
  const { rows: horas } = await query(
    `SELECT h.fecha, h.horas, h.descripcion_tarea,
            d.nombre AS dibujante_nombre, d.tarifa_hora_base AS tarifa_actual,
            ${tarifaSQL()} AS tarifa_valuada, ${monotributoSQL()} AS monotributo_valuado,
            ${costoSQL()} AS costo_valuado, ${liquidadaSQL()} AS liquidada
     FROM horas_dibujantes h JOIN dibujantes d ON d.id = h.dibujante_id ${joinLiqSQL()}
     WHERE h.proyecto_id = $1 ${per.sql('h')} ORDER BY h.fecha ASC`, per.params(id)
  );

  const totales = { ARS: { ingresos: 0, egresos: 0 }, USD: { ingresos: 0, egresos: 0 } };
  ingresos.forEach(i => { totales[i.moneda].ingresos += Number(i.monto); });
  egresos.forEach(e => { totales[e.moneda].egresos += Number(e.monto); });

  const costoHoras = horas.reduce((s, h) => s + Number(h.costo_valuado), 0);
  const costoPendiente = horas.filter(h => !h.liquidada).reduce((s, h) => s + Number(h.costo_valuado), 0);
  const horasPendientes = horas.filter(h => !h.liquidada).reduce((s, h) => s + Number(h.horas), 0);
  const monotributoHoras = horas.reduce((s, h) => s + Number(h.monotributo_valuado), 0);
  const horasTotales = horas.reduce((s, h) => s + Number(h.horas), 0);

  const porDibujante = {};
  horas.forEach(h => {
    if (!porDibujante[h.dibujante_nombre]) porDibujante[h.dibujante_nombre] = { horas: 0, costo: 0 };
    porDibujante[h.dibujante_nombre].horas += Number(h.horas);
    porDibujante[h.dibujante_nombre].costo += Number(h.costo_valuado);
  });

  const timeline = [
    ...ingresos.map(i => ({ ...i, fecha: i.fecha, tipo: 'ingreso' })),
    ...egresos.map(e => ({ ...e, fecha: e.fecha, tipo: 'egreso' })),
    ...horas.map(h => ({ ...h, fecha: h.fecha, tipo: 'horas' })),
  ].sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

  const cotizacionActual = await obtenerCotizacionOficial();
  let resultadoTotalConvertido = totales.ARS.ingresos - totales.ARS.egresos - costoHoras;
  ingresos.filter(i => i.moneda === 'USD').forEach(i => {
    resultadoTotalConvertido += Number(i.monto) * Number(i.cotizacion_dolar || cotizacionActual);
  });
  egresos.filter(e => e.moneda === 'USD').forEach(e => {
    resultadoTotalConvertido -= Number(e.monto) * Number(e.cotizacion_dolar || cotizacionActual);
  });

  // Estimación de horas: superficie × horas por m² (1,75 por defecto), contra todas las horas
  // cargadas en el proyecto (sin importar el período elegido)
  const { rows: [{ total: horasProyecto }] } = await query(
    `SELECT COALESCE(SUM(horas), 0)::float AS total FROM horas_dibujantes WHERE proyecto_id = $1`, [id]);
  const superficie = proyecto.superficie == null ? null : Number(proyecto.superficie);
  const horasPorM2 = proyecto.horas_por_m2 == null ? HORAS_POR_M2_DEFECTO : Number(proyecto.horas_por_m2);
  const horasEstimadas = superficie ? superficie * horasPorM2 : null;

  res.json({
    proyecto, ingresos, egresos, horas,
    periodo: { desde: per.desde, hasta: per.hasta },
    estimacion: {
      superficie, horas_por_m2: horasPorM2, horas_estimadas: horasEstimadas,
      horas_cargadas: horasProyecto,
      horas_restantes: horasEstimadas == null ? null : horasEstimadas - horasProyecto,
    },
    totales: {
      ARS: { ingresos: totales.ARS.ingresos, egresos: totales.ARS.egresos, resultado: totales.ARS.ingresos - totales.ARS.egresos },
      USD: { ingresos: totales.USD.ingresos, egresos: totales.USD.egresos, resultado: totales.USD.ingresos - totales.USD.egresos },
    },
    resultado_total_convertido: resultadoTotalConvertido,
    cotizacion_oficial: cotizacionActual,
    horas_resumen: { total_horas: horasTotales, costo_total: costoHoras, por_dibujante: porDibujante,
                     horas_pendientes: horasPendientes, costo_pendiente: costoPendiente, monotributo: monotributoHoras },
    timeline,
  });
});

router.get('/proyecto/:id/csv', async (req, res) => {
  const { id } = req.params;
  const per = periodo(req);
  const { rows: [proyecto] } = await query(
    `SELECT p.nombre, c.nombre_razon_social AS cliente FROM proyectos p JOIN clientes c ON c.id=p.cliente_id WHERE p.id=$1`, [id]
  );
  if (!proyecto) return res.status(404).json({ error: 'Proyecto no encontrado' });
  const { rows: ingresos } = await query(
    `SELECT i.fecha, 'Ingreso' AS tipo, d.nombre_razon_social AS contraparte,
            i.moneda, i.monto, i.tipo AS subtipo, i.comprobante, i.descripcion
     FROM ingresos_netos i JOIN clientes d ON d.id=i.cliente_id WHERE i.proyecto_id=$1 ${per.sql('i')}`, per.params(id)
  );
  const { rows: egresos } = await query(
    `SELECT e.fecha, 'Egreso' AS tipo, d.nombre AS contraparte,
            e.moneda, e.monto, e.categoria AS subtipo, e.comprobante, e.descripcion
     FROM egresos e JOIN destinatarios d ON d.id=e.destinatario_id
     WHERE e.proyecto_id=$1 AND e.categoria NOT IN ('dibujantes', 'extraccion_socio') ${per.sql('e')}`, per.params(id)
  );
  const { rows: horas } = await query(
    `SELECT h.fecha, 'Horas' AS tipo, d.nombre AS contraparte,
            'ARS' AS moneda, ${costoSQL()} AS monto,
            CONCAT(h.horas, ' hs', CASE WHEN ${liquidadaSQL()} THEN '' ELSE ' (sin liquidar, tarifa actual)' END) AS subtipo,
            '' AS comprobante, h.descripcion_tarea AS descripcion
     FROM horas_dibujantes h JOIN dibujantes d ON d.id=h.dibujante_id ${joinLiqSQL()} WHERE h.proyecto_id=$1 ${per.sql('h')}`, per.params(id)
  );
  const filas = [...ingresos, ...egresos, ...horas].sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
  const enc = ['Fecha', 'Tipo', 'Contraparte', 'Moneda', 'Monto', 'Subtipo', 'Comprobante', 'Descripción'];
  const csv = [
    enc.join(','),
    ...filas.map(f =>
      [f.fecha, f.tipo, `"${f.contraparte||''}"`, f.moneda,
       Number(f.monto).toFixed(2), `"${f.subtipo||''}"`,
       `"${f.comprobante||''}"`, `"${(f.descripcion||'').replace(/"/g,'""')}"`].join(',')
    ),
  ];
  const nombreArchivo = `reporte_${proyecto.nombre.replace(/\s+/g,'_')}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${nombreArchivo}"`);
  res.send('\uFEFF' + csv.join('\n'));
});

router.get('/general', async (req, res) => {
  const { desde, hasta } = req.query;
  const cotizacionActual = await obtenerCotizacionOficial();
  const whereI = [];
  const whereE = [];
  const whereH = [];
  if (desde) {
    whereI.push(`fecha >= '${desde}'`);
    whereE.push(`fecha >= '${desde}'`);
    whereH.push(`fecha >= '${desde}'`);
  }
  if (hasta) {
    whereI.push(`fecha <= '${hasta}'`);
    whereE.push(`fecha <= '${hasta}'`);
    whereH.push(`fecha <= '${hasta}'`);
  }
  const condI = whereI.length ? 'AND ' + whereI.join(' AND ') : '';
  const condE = whereE.length ? 'AND ' + whereE.join(' AND ') : '';
  const condH = whereH.length ? 'AND ' + whereH.join(' AND ') : '';

  const { rows: ingresosResumen } = await query(
    `SELECT moneda, tipo, COUNT(*) AS cantidad, SUM(monto) AS total
     FROM ingresos_netos WHERE TRUE ${condI}
     GROUP BY moneda, tipo ORDER BY moneda, tipo`
  );

  const { rows: egresosResumen } = await query(
    `SELECT moneda, categoria, COUNT(*) AS cantidad, SUM(monto) AS total
     FROM egresos WHERE TRUE AND categoria NOT IN ('dibujantes', 'extraccion_socio') ${condE}
     GROUP BY moneda, categoria ORDER BY moneda, total DESC`
  );

  const { rows: porProyecto } = await query(
    `SELECT p.id, p.nombre AS proyecto, c.nombre_razon_social AS cliente, p.estado,
            COALESCE((SELECT SUM(i2.monto) FROM ingresos_netos i2 WHERE i2.proyecto_id = p.id AND i2.moneda = 'ARS' ${condI}), 0) AS ingresos_ars,
            COALESCE((SELECT SUM(i2.monto) FROM ingresos_netos i2 WHERE i2.proyecto_id = p.id AND i2.moneda = 'USD' ${condI}), 0) AS ingresos_usd,
            COALESCE((SELECT SUM(e2.monto) FROM egresos e2 WHERE e2.proyecto_id = p.id AND e2.moneda = 'ARS' AND e2.categoria NOT IN ('dibujantes', 'extraccion_socio') ${condE}), 0) AS egresos_ars,
            COALESCE((SELECT SUM(e2.monto) FROM egresos e2 WHERE e2.proyecto_id = p.id AND e2.moneda = 'USD' AND e2.categoria NOT IN ('dibujantes', 'extraccion_socio') ${condE}), 0) AS egresos_usd,
            COALESCE((SELECT SUM(${costoSQL('h2', 'd2', 'l2')}) FROM horas_dibujantes h2 JOIN dibujantes d2 ON d2.id = h2.dibujante_id ${joinLiqSQL('h2', 'l2')} WHERE h2.proyecto_id = p.id ${condH}), 0) AS costo_horas,
            COALESCE((SELECT SUM(h2.horas) FROM horas_dibujantes h2 WHERE h2.proyecto_id = p.id ${condH}), 0) AS horas_totales,
            COALESCE((
              SELECT SUM(i3.monto * COALESCE(i3.cotizacion_dolar, ${cotizacionActual}))
              FROM ingresos_netos i3 WHERE i3.proyecto_id = p.id AND i3.moneda = 'USD' ${condI}
            ), 0) AS ingresos_usd_convertido,
            COALESCE((
              SELECT SUM(e3.monto * COALESCE(e3.cotizacion_dolar, ${cotizacionActual}))
              FROM egresos e3 WHERE e3.proyecto_id = p.id AND e3.moneda = 'USD' AND e3.categoria NOT IN ('dibujantes', 'extraccion_socio') ${condE}
            ), 0) AS egresos_usd_convertido
     FROM proyectos p
     JOIN clientes c ON c.id = p.cliente_id
     GROUP BY p.id, p.nombre, c.nombre_razon_social, p.estado
     ORDER BY ingresos_ars DESC`
  );

  const { rows: porCliente } = await query(
    `SELECT c.nombre_razon_social AS cliente,
            SUM(i.monto) FILTER (WHERE i.moneda='ARS') AS total_ars,
            SUM(i.monto) FILTER (WHERE i.moneda='USD') AS total_usd,
            COUNT(DISTINCT i.proyecto_id) AS proyectos
     FROM ingresos_netos i JOIN clientes c ON c.id = i.cliente_id
     WHERE TRUE ${condI}
     GROUP BY c.id, c.nombre_razon_social ORDER BY total_ars DESC NULLS LAST`
  );

  const { rows: porDibujante } = await query(
    `SELECT d.nombre AS dibujante,
            SUM(h.horas) AS horas_totales,
            SUM(${costoSQL()}) AS costo_total,
            SUM(CASE WHEN ${liquidadaSQL()} THEN ${costoSQL()} ELSE 0 END) AS costo_liquidado,
            SUM(CASE WHEN NOT ${liquidadaSQL()} THEN ${costoSQL()} ELSE 0 END) AS costo_pendiente,
            COUNT(DISTINCT h.proyecto_id) AS proyectos
     FROM horas_dibujantes h JOIN dibujantes d ON d.id = h.dibujante_id ${joinLiqSQL()}
     WHERE TRUE ${condH}
     GROUP BY d.id, d.nombre ORDER BY horas_totales DESC`
  );

  const { rows: balanceSocios } = await query(`SELECT * FROM v_balance_socios`);

  res.json({
    periodo: { desde: desde || null, hasta: hasta || null },
    cotizacion_oficial: cotizacionActual,
    ingresos: ingresosResumen,
    egresos: egresosResumen,
    por_proyecto: porProyecto,
    por_cliente: porCliente,
    por_dibujante: porDibujante,
    balance_socios: balanceSocios,
  });
});

router.get('/general/csv', async (req, res) => {
  const { desde, hasta } = req.query;
  const condI = [];
  const condE = [];
  if (desde) { condI.push(`i.fecha >= '${desde}'`); condE.push(`e.fecha >= '${desde}'`); }
  if (hasta) { condI.push(`i.fecha <= '${hasta}'`); condE.push(`e.fecha <= '${hasta}'`); }
  const whereI = condI.length ? 'AND ' + condI.join(' AND ') : '';
  const whereE = condE.length ? 'AND ' + condE.join(' AND ') : '';
  const { rows: ingresos } = await query(
    `SELECT i.fecha, 'Ingreso' AS tipo, c.nombre_razon_social AS cliente,
            p.nombre AS proyecto, i.moneda, i.monto, i.tipo AS subtipo,
            i.comprobante, i.descripcion
     FROM ingresos_netos i JOIN clientes c ON c.id=i.cliente_id
     LEFT JOIN proyectos p ON p.id=i.proyecto_id
     WHERE TRUE ${whereI}`
  );
  const { rows: egresos } = await query(
    `SELECT e.fecha, 'Egreso' AS tipo, d.nombre AS cliente,
            p.nombre AS proyecto, e.moneda, e.monto, e.categoria AS subtipo,
            e.comprobante, e.descripcion
     FROM egresos e JOIN destinatarios d ON d.id=e.destinatario_id
     LEFT JOIN proyectos p ON p.id=e.proyecto_id
     WHERE TRUE AND e.categoria NOT IN ('dibujantes', 'extraccion_socio') ${whereE}`
  );
  const filas = [...ingresos, ...egresos].sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
  const enc = ['Fecha','Tipo','Cliente/Destinatario','Proyecto','Moneda','Monto','Subtipo','Comprobante','Descripción'];
  const csv = [
    enc.join(','),
    ...filas.map(f =>
      [f.fecha, f.tipo, `"${f.cliente||''}"`, `"${f.proyecto||''}"`,
       f.moneda, Number(f.monto).toFixed(2), `"${f.subtipo||''}"`,
       `"${f.comprobante||''}"`, `"${(f.descripcion||'').replace(/"/g,'""')}"`].join(',')
    ),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="reporte_general.csv"`);
  res.send('\uFEFF' + csv.join('\n'));
});
// GET /api/reportes/proyecto/:id/pdf
router.get('/proyecto/:id/pdf', async (req, res) => {
  const PDFDocument = require('pdfkit');
  const { id } = req.params;
  const per = periodo(req);

  const { rows: [proyecto] } = await query(
    `SELECT p.*, c.nombre_razon_social AS cliente_nombre
     FROM proyectos p JOIN clientes c ON c.id = p.cliente_id WHERE p.id = $1`, [id]
  );
  if (!proyecto) return res.status(404).json({ error: 'Proyecto no encontrado' });

  const { rows: ingresos } = await query(
    `SELECT i.fecha, i.monto, i.moneda, i.tipo, i.descripcion, i.comprobante,
            i.cotizacion_dolar, s.nombre AS socio_nombre, i.es_del_estudio
     FROM ingresos_netos i LEFT JOIN socios s ON s.id = i.socio_id
     WHERE i.proyecto_id = $1 ${per.sql('i')} ORDER BY i.fecha ASC`, per.params(id)
  );

  const { rows: egresos } = await query(
    `SELECT e.fecha, e.monto, e.moneda, e.categoria, e.descripcion, e.comprobante,
            e.cotizacion_dolar, d.nombre AS destinatario_nombre
     FROM egresos e JOIN destinatarios d ON d.id = e.destinatario_id
     WHERE e.proyecto_id = $1 AND e.categoria NOT IN ('dibujantes', 'extraccion_socio') ${per.sql('e')} ORDER BY e.fecha ASC`, per.params(id)
  );

  const { rows: horas } = await query(
    `SELECT h.fecha, h.horas, h.descripcion_tarea, d.nombre AS dibujante_nombre,
            ${tarifaSQL()} AS tarifa_hora_base, ${costoSQL()} AS costo_actual, ${liquidadaSQL()} AS liquidada
     FROM horas_dibujantes h JOIN dibujantes d ON d.id = h.dibujante_id ${joinLiqSQL()}
     WHERE h.proyecto_id = $1 ${per.sql('h')} ORDER BY h.fecha ASC`, per.params(id)
  );

  const cotizacionActual = await obtenerCotizacionOficial();

  const totalIngresosARS = ingresos.filter(i => i.moneda === 'ARS').reduce((s, i) => s + Number(i.monto), 0);
  const totalEgresosARS = egresos.filter(e => e.moneda === 'ARS').reduce((s, e) => s + Number(e.monto), 0);
  const costoHoras = horas.reduce((s, h) => s + Number(h.costo_actual), 0);
  const resultadoARS = totalIngresosARS - totalEgresosARS - costoHoras;
  // Resultado total en pesos: los dólares se convierten a la cotización del día en que
  // se registró cada movimiento (o a la de hoy si no la tiene), igual que en el reporte general.
  const enPesos = (x) => Number(x.monto) * Number(x.cotizacion_dolar || cotizacionActual || 0);
  const ingresosUSD = ingresos.filter(i => i.moneda === 'USD');
  const egresosUSD = egresos.filter(e => e.moneda === 'USD');
  const totalIngresosUSD = ingresosUSD.reduce((s, i) => s + Number(i.monto), 0);
  const totalEgresosUSD = egresosUSD.reduce((s, e) => s + Number(e.monto), 0);
  const resultadoTotal = resultadoARS + ingresosUSD.reduce((s, i) => s + enPesos(i), 0) - egresosUSD.reduce((s, e) => s + enPesos(e), 0);

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="reporte_${proyecto.nombre.replace(/\s+/g,'_')}.pdf"`);

  const doc = new PDFDocument({ margin: 40, size: 'A4' });
  doc.pipe(res);

  const fmtM = (n, moneda = 'ARS') => moneda === 'USD'
    ? `U$S ${Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : `$ ${Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtF = (f) => {
    if (!f) return '—';
    const d = new Date(String(f).slice(0, 10) + 'T00:00:00');
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('es-AR');
  };

  const margen = 40;
  const ancho = doc.page.width - 80;

  // Encabezado
  doc.fontSize(16).font('Helvetica-Bold').fillColor('#1a2744')
    .text(proyecto.nombre, margen, margen);
  doc.fontSize(11).font('Helvetica').fillColor('#666')
    .text(`${proyecto.cliente_nombre} · ${proyecto.estado}`, margen, margen + 22);
  doc.fontSize(9).fillColor('#999')
    .text(`Generado el ${new Date().toLocaleDateString('es-AR')} · Período: ${per.desde || per.hasta ? `${per.desde ? fmtF(per.desde) : 'inicio'} al ${per.hasta ? fmtF(per.hasta) : 'hoy'}` : 'todo el proyecto'}`, margen, margen + 38);
  doc.moveDown(3);

  // Resumen financiero
  const yRes = doc.y;
  const hayUSD = totalIngresosUSD || totalEgresosUSD;
  doc.rect(margen, yRes, ancho, hayUSD ? 112 : 96).fillAndStroke('#f8f9fa', '#e0e0e0');
  const colW = ancho / 3;
  [
    { label: 'Ingresos ARS', valor: fmtM(totalIngresosARS), color: '#1b5e20' },
    { label: 'Egresos directos', valor: fmtM(totalEgresosARS), color: '#b71c1c' },
    { label: 'Costo dibujantes', valor: fmtM(costoHoras), color: '#e65100' },
  ].forEach((item, i) => {
    const x = margen + i * colW + 16;
    doc.fillColor('#999').fontSize(9).font('Helvetica').text(item.label.toUpperCase(), x, yRes + 12, { width: colW - 32 });
    doc.fillColor(item.color).fontSize(13).font('Helvetica-Bold').text(item.valor, x, yRes + 26, { width: colW - 32 });
  });
  // Resultado neto
  doc.fillColor(resultadoARS >= 0 ? '#1b5e20' : '#b71c1c').fontSize(10).font('Helvetica-Bold')
    .text(`Resultado ARS: ${resultadoARS >= 0 ? '+' : ''}${fmtM(resultadoARS)}`, margen + 16, yRes + 52, { width: ancho - 32 });
  let yLinea = yRes + 66;
  if (hayUSD) {
    const resUSD = totalIngresosUSD - totalEgresosUSD;
    doc.fillColor(resUSD >= 0 ? '#1b5e20' : '#b71c1c').fontSize(10).font('Helvetica-Bold')
      .text(`Resultado USD: ${resUSD >= 0 ? '+' : ''}${fmtM(resUSD, 'USD')}`, margen + 16, yLinea, { width: ancho - 32 });
    yLinea += 14;
  }
  doc.fillColor(resultadoTotal >= 0 ? '#1b5e20' : '#b71c1c').fontSize(12).font('Helvetica-Bold')
    .text(`Resultado total ($): ${resultadoTotal >= 0 ? '+' : ''}${fmtM(resultadoTotal)}`, margen + 16, yLinea + 2, { width: ancho - 32 });
  doc.fillColor('#999').fontSize(8).font('Helvetica')
    .text('Dólares convertidos a la cotización del día de cada registro.', margen + 16, yLinea + 18, { width: ancho - 32 });
  doc.y = yRes + (hayUSD ? 122 : 106);
  doc.moveDown(0.5);

  // Horas de dibujo: cargadas en todo el proyecto contra las estimadas por superficie
  if (proyecto.superficie != null && Number(proyecto.superficie) > 0) {
    const { rows: [{ total: horasProyecto }] } = await query(
      `SELECT COALESCE(SUM(horas), 0)::float AS total FROM horas_dibujantes WHERE proyecto_id = $1`, [proyecto.id]);
    const porM2 = proyecto.horas_por_m2 == null ? HORAS_POR_M2_DEFECTO : Number(proyecto.horas_por_m2);
    const estimadas = Number(proyecto.superficie) * porM2;
    const resto = estimadas - horasProyecto;
    const h = (n) => `${Number(n).toLocaleString('es-AR', { maximumFractionDigits: 1 })} h`;
    doc.fontSize(10).font('Helvetica-Bold').fillColor('#1a2744')
      .text(`Horas de dibujo (todo el proyecto): ${h(horasProyecto)} cargadas de ${h(estimadas)} estimadas — `, margen, doc.y, { continued: true })
      .fillColor(resto < 0 ? '#b71c1c' : '#1b5e20').text(resto < 0 ? `excedidas en ${h(-resto)}` : `quedan ${h(resto)}`);
    doc.fontSize(8).font('Helvetica').fillColor('#999')
      .text(`${Number(proyecto.superficie).toLocaleString('es-AR')} m2 × ${porM2.toLocaleString('es-AR')} h/m2`, margen, doc.y);
    doc.moveDown(0.8);
  }

  // Sección helper
  const dibujarSeccion = (titulo, filas, columnas) => {
    if (!filas.length) return;
    if (doc.y > 680) doc.addPage();
    doc.fontSize(11).font('Helvetica-Bold').fillColor('#1a2744').text(titulo, margen, doc.y);
    doc.moveDown(0.4);
    const y = doc.y;
    const altoEnc = 16;
    doc.rect(margen, y, ancho, altoEnc).fillAndStroke('#1a2744', '#1a2744');
    let xCol = margen;
    columnas.forEach(c => {
      doc.fillColor('#fff').fontSize(8).font('Helvetica-Bold')
        .text(c.label, xCol + 4, y + 4, { width: c.w - 8, align: c.align || 'left' });
      xCol += c.w;
    });
    let yFila = y + altoEnc;
    filas.forEach((f, idx) => {
      const altoFila = 16;
      if (yFila + altoFila > 760) { doc.addPage(); yFila = 40; }
      doc.rect(margen, yFila, ancho, altoFila).fillAndStroke(idx % 2 === 0 ? '#f8f9fa' : '#fff', '#e0e0e0');
      xCol = margen;
      columnas.forEach(c => {
        const val = typeof c.valor === 'function' ? c.valor(f) : f[c.key] || '—';
        doc.fillColor('#333').fontSize(8).font('Helvetica')
          .text(String(val), xCol + 4, yFila + 4, { width: c.w - 8, align: c.align || 'left', ellipsis: true });
        xCol += c.w;
      });
      yFila += altoFila;
    });
    doc.y = yFila + 12;
  };

  dibujarSeccion('Ingresos', ingresos, [
    { label: 'Fecha', w: 70, valor: f => fmtF(f.fecha) },
    { label: 'Origen', w: 100, valor: f => f.es_del_estudio ? 'Estudio' : (f.socio_nombre || '—') },
    { label: 'Tipo', w: 80, key: 'tipo' },
    { label: 'Comprobante', w: 90, key: 'comprobante' },
    { label: 'Moneda', w: 45, key: 'moneda' },
    { label: 'Monto', w: ancho - 385, align: 'right', valor: f => fmtM(f.monto, f.moneda) },
  ]);

  dibujarSeccion('Egresos directos', egresos, [
    { label: 'Fecha', w: 70, valor: f => fmtF(f.fecha) },
    { label: 'Destinatario', w: 120, key: 'destinatario_nombre' },
    { label: 'Categoría', w: 80, key: 'categoria' },
    { label: 'Comprobante', w: 90, key: 'comprobante' },
    { label: 'Moneda', w: 45, key: 'moneda' },
    { label: 'Monto', w: ancho - 405, align: 'right', valor: f => fmtM(f.monto, f.moneda) },
  ]);

  dibujarSeccion('Horas trabajadas', horas, [
    { label: 'Fecha', w: 70, valor: f => fmtF(f.fecha) },
    { label: 'Dibujante', w: 120, key: 'dibujante_nombre' },
    { label: 'Horas', w: 50, align: 'right', valor: f => Number(f.horas).toFixed(1) },
    { label: 'Tarifa', w: 100, align: 'right', valor: f => fmtM(f.tarifa_hora_base) + (f.liquidada ? '' : ' *') },
    { label: 'Costo', w: ancho - 340, align: 'right', valor: f => fmtM(f.costo_actual) },
  ]);
  doc.moveDown(0.3).fillColor('#999').fontSize(8).font('Helvetica')
    .text('Costo = horas × tarifa de la liquidación + parte proporcional del monotributo de esa liquidación.', margen, doc.y, { width: ancho });
  if (horas.some(h => !h.liquidada)) {
    doc.moveDown(0.3).fillColor('#999').fontSize(8).font('Helvetica')
      .text('* Horas sin liquidar: valuadas a la tarifa actual del dibujante más su monotributo mensual actual (estimado). Las liquidadas, a la tarifa de su liquidación más su parte del monotributo.', margen, doc.y, { width: ancho });
  }

  doc.end();
});
module.exports = router;
