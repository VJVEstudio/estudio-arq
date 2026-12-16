import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { get, post, put, del, enviarForm } from '../../lib/api';
import { EncabezadoSeccion, AlertaError, Boton, Modal, Campo, Input, Select } from '../../components/ui';

// Gestión → Facturas: registro central de las facturas que emiten los socios.
// Arriba, por socio: facturación de los últimos 12 meses y categoría del monotributo,
// o el IVA facturado por mes (responsable inscripto). Abajo, la lista con su estado de pago.

const AZUL = '#1a2744';
const fmt = (n, moneda = 'ARS') =>
  `${moneda === 'USD' ? 'US$' : '$'} ${Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmt0 = (n) => `$ ${Math.round(Number(n || 0)).toLocaleString('es-AR')}`;
const fmtF = (f) => (f ? String(f).slice(0, 10).split('-').reverse().join('/') : '—');
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Cordoba' });
const th = { textAlign: 'left', fontWeight: 500, fontSize: 11, color: '#6b6b6b', textTransform: 'uppercase', padding: '8px 10px', borderBottom: '1px solid #e0e0e0', whiteSpace: 'nowrap' };
const td = { padding: '7px 10px', fontSize: 13, borderBottom: '1px solid #f1f1f1', whiteSpace: 'nowrap' };
const der = { textAlign: 'right' };
const ESTADOS = {
  pagada: { label: 'Pagada', bg: '#e8f5e9', color: '#1b5e20' },
  parcial: { label: 'Pago parcial', bg: '#fff8e1', color: '#8a6d00' },
  impaga: { label: 'Impaga', bg: '#fdecea', color: '#b71c1c' },
  nota_credito: { label: 'Nota de crédito', bg: '#ede7f6', color: '#4527a0' },
};
const CLASES = [['factura', 'Factura'], ['nota_credito', 'Nota de crédito'], ['nota_debito', 'Nota de débito']];
const SIGLA = { factura: '', nota_credito: 'NC ', nota_debito: 'ND ' };

function Badge({ estado }) {
  const e = ESTADOS[estado] || ESTADOS.impaga;
  return <span style={{ background: e.bg, color: e.color, fontSize: 11, padding: '2px 8px', borderRadius: 10, fontWeight: 500 }}>{e.label}</span>;
}

// ── Tarjeta de cada socio ──────────────────────────────────────────────────────
function TarjetaSocio({ s, recat }) {
  const caja = { background: '#fff', border: '1px solid #e0e0e0', borderRadius: 12, padding: '14px 16px', flex: '1 1 300px', minWidth: 280 };
  if (s.condicion_fiscal === 'responsable_inscripto') {
    const [actual, anterior] = s.iva_meses;
    const venc = (m) => (m.vencimiento.exacto ? fmtF(m.vencimiento.fecha) : `desde el ${fmtF(m.vencimiento.primero)} (según CUIT)`);
    return (
      <div style={caja}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <strong>{s.nombre}</strong><span style={{ fontSize: 11, color: '#0d47a1', background: '#e3f2fd', borderRadius: 10, padding: '1px 8px' }}>Responsable inscripto</span>
        </div>
        <div style={{ fontSize: 13, marginTop: 8, display: 'grid', gridTemplateColumns: '1fr auto', gap: '4px 12px' }}>
          <span style={{ color: '#666' }}>IVA facturado {anterior.periodo}</span><strong style={{ whiteSpace: 'nowrap' }}>{fmt(anterior.iva)}</strong>
          <span style={{ color: '#666', fontSize: 12, gridColumn: '1 / 3', marginTop: -2 }}>Declaración jurada vence {venc(anterior)} (aprox., sin feriados)</span>
          <span style={{ color: '#666' }}>IVA facturado {actual.periodo} (en curso)</span><strong>{fmt(actual.iva)}</strong>
          <span style={{ color: '#666' }}>Facturado últimos 12 meses</span><span>{fmt0(s.total_12_meses)}</span>
        </div>
        <details style={{ marginTop: 8, fontSize: 12 }}>
          <summary style={{ cursor: 'pointer', color: '#1565c0' }}>IVA mes por mes</summary>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 4 }}>
            <tbody>
              {s.iva_meses.map(m => (
                <tr key={m.desde}><td style={{ padding: '2px 0', color: '#555' }}>{m.periodo}</td>
                  <td style={{ padding: '2px 0', ...der, color: '#888' }}>{m.facturas} fact.</td>
                  <td style={{ padding: '2px 0', ...der }}>{fmt(m.iva)}</td></tr>
              ))}
            </tbody>
          </table>
          <p style={{ margin: '4px 0 0', color: '#888' }}>Es el IVA de sus facturas (débito fiscal). Lo que se paga es eso menos el IVA de sus compras (crédito fiscal).</p>
        </details>
        {s.facturas_en_dolares > 0 && <p style={{ margin: '6px 0 0', fontSize: 11, color: '#b71c1c' }}>⚠ {s.facturas_en_dolares} factura(s) en dólares sin tipo de cambio: no se suman hasta cargarlo.</p>}
        {!s.cuit && <p style={{ margin: '6px 0 0', fontSize: 11, color: '#8a6d00' }}>Cargá su CUIT en «Datos fiscales» para ver la fecha exacta de vencimiento.</p>}
      </div>
    );
  }
  const pct = s.tope_categoria ? Math.min(100, s.total_recategorizacion / s.tope_categoria * 100) : 100;
  const cambia = s.categoria_actual && s.categoria_recategorizacion && s.categoria_actual !== s.categoria_recategorizacion;
  return (
    <div style={caja}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <strong>{s.nombre}</strong>
        <span style={{ fontSize: 11, color: '#555', background: '#f0f0f0', borderRadius: 10, padding: '1px 8px' }}>
          Monotributo{s.categoria_actual ? ` · cat. ${s.categoria_actual}` : ''}
        </span>
      </div>
      <div style={{ fontSize: 13, marginTop: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span style={{ color: '#666' }}>Facturado para la recategorización de {recat.mes}<br /><span style={{ fontSize: 11 }}>({fmtF(recat.desde)} al {fmtF(recat.hasta)})</span></span>
          <strong style={{ fontSize: 16, whiteSpace: 'nowrap' }}>{fmt0(s.total_recategorizacion)}</strong>
        </div>
        <div style={{ height: 6, background: '#eceff1', borderRadius: 3, margin: '8px 0 4px', overflow: 'hidden' }}>
          <div style={{ width: `${pct}%`, height: '100%', background: s.excede_maximo ? '#b71c1c' : pct > 85 ? '#f57f17' : AZUL }} />
        </div>
        {!s.total_recategorizacion ? (
          <p style={{ margin: 0, color: '#888' }}>Todavía no hay facturas cargadas de este período.</p>
        ) : s.excede_maximo ? (
          <p style={{ margin: 0, color: '#b71c1c', fontWeight: 500 }}>⚠ Supera el tope de la categoría más alta</p>
        ) : (
          <p style={{ margin: 0 }}>
            Corresponde categoría <strong>{s.categoria_recategorizacion || '—'}</strong> (tope {fmt0(s.tope_categoria)}) · le quedan <strong>{fmt0(s.margen)}</strong>
            {cambia && <span style={{ color: '#b71c1c' }}> · hoy está inscripto en {s.categoria_actual}</span>}
          </p>
        )}
        <p style={{ margin: '6px 0 0', fontSize: 12, color: '#777' }}>
          Últimos 12 meses (desde {fmtF(s.desde_12_meses)}): {fmt0(s.total_12_meses)} → cat. {s.categoria_12_meses || '—'}
        </p>
        {s.facturas_en_dolares > 0 && <p style={{ margin: '4px 0 0', fontSize: 11, color: '#b71c1c' }}>⚠ {s.facturas_en_dolares} factura(s) en dólares sin tipo de cambio: no se suman hasta cargarlo.</p>}
      </div>
    </div>
  );
}

// ── Alta / edición de una factura (con OCR) ────────────────────────────────────
function ModalFactura({ factura, socios, clientes, proyectos, onCerrar, onGuardado }) {
  const [d, setD] = useState(() => factura ? {
    ...factura, factura_ajustada_id: factura.factura_ajustada_id || '', cliente_id: factura.cliente_id || '', proyecto_id: factura.proyecto_id || '',
    punto_venta: factura.punto_venta ?? '', numero: factura.numero ?? '', linea_id: factura.linea?.id || '',
    cotizacion: factura.cotizacion ? String(factura.cotizacion) : '',
    ingreso_ids: factura.ingresos.map(i => String(i.id)), fecha_pago: factura.pagada_manual ? (factura.fecha_pago || '') : '',
  } : {
    clase: 'factura', factura_ajustada_id: '', socio_id: '', tipo_comprobante: 'C', punto_venta: '', numero: '', fecha: hoy(), cliente_id: '', cliente_nombre: '', cliente_cuit: '',
    proyecto_id: '', descripcion: '', moneda: 'ARS', cotizacion: '', neto: '', iva: '', total: '', archivo_url: '', notas: '',
    pagada_manual: false, fecha_pago: '', linea_id: '', ingreso_ids: [],
  });
  const [leyendo, setLeyendo] = useState(false);
  const [aviso, setAviso] = useState('');
  const [sug, setSug] = useState({ lineas: [], ingresos: [] });
  const [delSocio, setDelSocio] = useState([]);
  useEffect(() => {
    if (!d.socio_id || d.clase === 'factura') return;
    get(`/facturas?socio_id=${d.socio_id}`).then(l => setDelSocio(l.filter(f => f.clase === 'factura'))).catch(() => {});
  }, [d.socio_id, d.clase]);
  const esNota = d.clase !== 'factura';
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setD(x => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  useEffect(() => {
    if (!d.socio_id) return;
    const q = new URLSearchParams({ socio_id: d.socio_id, total: d.total || '', fecha: d.fecha || '', factura_id: factura?.id || '' });
    get(`/facturas/sugerencias?${q}`).then(setSug).catch(() => {});
  }, [d.socio_id, d.total, d.fecha, factura?.id]);

  const leer = async (archivo) => {
    if (!archivo) return;
    setLeyendo(true); setError(''); setAviso('');
    try {
      const fd = new FormData(); fd.append('archivo', archivo);
      const r = await enviarForm('/facturas/ocr', fd);
      const x = r.datos;
      setD(v => ({
        ...v, archivo_url: r.archivo_url, clase: x.clase || 'factura',
        socio_id: x.socio_id ? String(x.socio_id) : v.socio_id, tipo_comprobante: x.tipo_comprobante || v.tipo_comprobante,
        punto_venta: x.punto_venta ?? '', numero: x.numero ?? '', fecha: x.fecha || v.fecha,
        cliente_id: x.cliente_id ? String(x.cliente_id) : '', cliente_nombre: x.cliente_nombre || '', cliente_cuit: x.cliente_cuit || '',
        descripcion: x.descripcion || '', moneda: x.moneda, neto: String(x.neto || ''), iva: String(x.iva || ''), total: String(x.total || ''),
        cotizacion: x.cotizacion ? String(x.cotizacion) : '',
      }));
      setAviso(x.socio_id ? 'Leída. Revisá los datos antes de guardar.' : `Leída, pero no reconocí al emisor (${r.emisor_leido || '—'} ${r.cuit_emisor_leido || ''}): elegí el socio. Con su CUIT en «Datos fiscales» se reconoce solo.`);
    } catch (err) { setError(err.message); }
    finally { setLeyendo(false); }
  };

  const guardar = async () => {
    setGuardando(true); setError('');
    try {
      const body = { ...d, cliente_id: d.cliente_id || null, proyecto_id: d.proyecto_id || null,
        linea_id: d.clase === 'nota_credito' ? null : (d.linea_id || null), ingreso_ids: d.clase === 'nota_credito' ? [] : d.ingreso_ids,
        factura_ajustada_id: d.factura_ajustada_id || null };
      const f = factura ? await put(`/facturas/${factura.id}`, body) : await post('/facturas', body);
      onGuardado(f);
    } catch (err) { setError(err.message); setGuardando(false); }
  };

  const alternarIngreso = (id) => setD(x => ({ ...x, ingreso_ids: x.ingreso_ids.includes(id) ? x.ingreso_ids.filter(i => i !== id) : [...x.ingreso_ids, id] }));
  const pagada = d.pagada_manual || d.ingreso_ids.length > 0;
  const lineaElegida = sug.lineas.find(l => String(l.id) === String(d.linea_id)) || (factura?.linea && String(factura.linea.id) === String(d.linea_id) ? { ...factura.linea, rendicion: factura.linea.rendicion } : null);

  return (
    <Modal titulo={factura ? `${factura.clase_texto} ${factura.numero_texto}` : 'Nuevo comprobante'} onCerrar={onCerrar} ancho={880}>
      <AlertaError mensaje={error} onCerrar={() => setError('')} />
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
        <label style={{ display: 'inline-block', padding: '8px 14px', background: AZUL, color: '#fff', borderRadius: 8, cursor: 'pointer', fontSize: 13 }}>
          {leyendo ? 'Leyendo…' : d.archivo_url ? 'Reemplazar PDF / foto' : 'Subir PDF o foto (lee los datos solo)'}
          <input type="file" accept=".pdf,image/*" style={{ display: 'none' }} disabled={leyendo} onChange={e => leer(e.target.files?.[0])} />
        </label>
        {d.archivo_url && <a href={d.archivo_url} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>Ver archivo</a>}
        {aviso && <span style={{ fontSize: 12, color: aviso.startsWith('Leída.') ? '#1b5e20' : '#8a6d00' }}>{aviso}</span>}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: esNota ? '1fr 2fr' : '1fr 2fr', gap: 10 }}>
        <Campo label="Comprobante">
          <Select value={d.clase} onChange={set('clase')}>{CLASES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        </Campo>
        {esNota ? (
          <Campo label={d.clase === 'nota_credito' ? 'Factura que corrige (opcional) — resta en los totales' : 'Factura que ajusta (opcional) — suma en los totales'}>
            <Select value={d.factura_ajustada_id} onChange={set('factura_ajustada_id')}>
              <option value="">—</option>
              {delSocio.map(f => <option key={f.id} value={f.id}>{f.numero_texto} · {fmtF(f.fecha)} · {fmt(f.total, f.moneda)}</option>)}
            </Select>
          </Campo>
        ) : <div />}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 0.6fr 0.8fr 1fr 1fr', gap: 10 }}>
        <Campo label="Emitida por *">
          <Select value={d.socio_id} onChange={set('socio_id')}>
            <option value="">Elegí…</option>{socios.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
          </Select>
        </Campo>
        <Campo label="Tipo"><Select value={d.tipo_comprobante} onChange={set('tipo_comprobante')}>{['A', 'B', 'C', 'E', 'M'].map(t => <option key={t}>{t}</option>)}</Select></Campo>
        <Campo label="Punto de venta"><Input type="number" min="0" value={d.punto_venta} onChange={set('punto_venta')} /></Campo>
        <Campo label="Número"><Input type="number" min="0" value={d.numero} onChange={set('numero')} /></Campo>
        <Campo label="Fecha *"><Input type="date" value={d.fecha} onChange={set('fecha')} /></Campo>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1.2fr', gap: 10 }}>
        <Campo label="Cliente">
          <Select value={d.cliente_id} onChange={set('cliente_id')}>
            <option value="">{d.cliente_nombre ? `${d.cliente_nombre} (no está en Clientes)` : '—'}</option>
            {clientes.map(c => <option key={c.id} value={c.id}>{c.nombre_razon_social}</option>)}
          </Select>
        </Campo>
        <Campo label="Proyecto">
          <Select value={d.proyecto_id} onChange={set('proyecto_id')}>
            <option value="">—</option>
            {proyectos.filter(p => !d.cliente_id || String(p.cliente_id) === String(d.cliente_id)).map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
          </Select>
        </Campo>
        <Campo label="Concepto"><Input value={d.descripcion || ''} onChange={set('descripcion')} /></Campo>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: d.moneda === 'USD' ? '0.7fr 0.9fr 1fr 1fr 1fr' : '0.7fr 1fr 1fr 1fr', gap: 10 }}>
        <Campo label="Moneda"><Select value={d.moneda} onChange={set('moneda')}><option value="ARS">Pesos</option><option value="USD">Dólares</option></Select></Campo>
        {d.moneda === 'USD' && <Campo label="Tipo de cambio *"><Input type="number" min="0" step="0.01" value={d.cotizacion} onChange={set('cotizacion')} placeholder="el de la factura" /></Campo>}
        <Campo label="Neto"><Input type="number" min="0" step="0.01" value={d.neto} onChange={set('neto')} /></Campo>
        <Campo label="IVA"><Input type="number" min="0" step="0.01" value={d.iva} onChange={set('iva')} /></Campo>
        <Campo label="Total *"><Input type="number" min="0" step="0.01" value={d.total} onChange={set('total')} /></Campo>
      </div>

      {d.moneda === 'USD' && Number(d.total) > 0 && Number(d.cotizacion) > 0 && (
        <p style={{ margin: '-6px 0 12px', fontSize: 13, color: '#444' }}>
          En pesos: <strong>{fmt(Number(d.total) * Number(d.cotizacion))}</strong>{Number(d.iva) > 0 && <> (IVA {fmt(Number(d.iva) * Number(d.cotizacion))})</>} — es lo que suma para el monotributo y el IVA.
        </p>
      )}
      {/* Vínculos y pago (no aplica a notas de crédito) */}
      {d.clase !== 'nota_credito' && <div style={{ background: '#f8f9fb', border: '1px solid #e6e8ee', borderRadius: 10, padding: 12, marginBottom: 12 }}>
        <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 600 }}>Rendición de honorarios</p>
        {!d.socio_id ? <p style={{ margin: 0, fontSize: 12, color: '#888' }}>Elegí el socio para ver sus renglones de rendiciones.</p> : (
          <Select value={d.linea_id} onChange={set('linea_id')} style={{ fontSize: 13 }}>
            <option value="">No está en una rendición de honorarios</option>
            {lineaElegida && !sug.lineas.some(l => String(l.id) === String(d.linea_id)) && <option value={d.linea_id}>{lineaElegida.rendicion}</option>}
            {sug.lineas.map(l => (
              <option key={l.id} value={l.id}>{l.parecido ? '★ ' : ''}{l.rendicion} · {l.proyecto_nombre} · {fmtF(l.fecha)} · {fmt(l.total, l.moneda_facturacion === 'USD' ? 'USD' : 'ARS')}</option>
            ))}
          </Select>
        )}
        <p style={{ margin: '12px 0 6px', fontSize: 13, fontWeight: 600 }}>Pago</p>
        <p style={{ margin: '0 0 6px', fontSize: 12, color: '#777' }}>
          Elegí el o los depósitos que la pagaron (ingresos cargados o importados del banco). Si está en una rendición, también cuentan los pagos cargados ahí.
        </p>
        <div style={{ maxHeight: 150, overflowY: 'auto', background: '#fff', border: '1px solid #e0e0e0', borderRadius: 8 }}>
          {[...new Set([...d.ingreso_ids, ...sug.ingresos.map(i => String(i.id))])].length === 0 && <p style={{ margin: 0, padding: 8, fontSize: 12, color: '#999' }}>No hay ingresos sin factura para vincular.</p>}
          {(factura?.ingresos || []).filter(i => !sug.ingresos.some(s => String(s.id) === String(i.id))).concat(sug.ingresos).map(i => (
            <label key={i.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 8px', fontSize: 12, borderBottom: '1px solid #f3f3f3', cursor: 'pointer' }}>
              <input type="checkbox" checked={d.ingreso_ids.includes(String(i.id))} onChange={() => alternarIngreso(String(i.id))} />
              <span style={{ width: 70 }}>{fmtF(i.fecha)}</span>
              <strong style={{ width: 120, textAlign: 'right' }}>{fmt(i.monto, i.moneda)}</strong>
              <span style={{ color: '#666', overflow: 'hidden', textOverflow: 'ellipsis' }}>{[i.cliente_nombre, i.proyecto_nombre, i.descripcion].filter(Boolean).join(' · ')}</span>
              {i.diferencia != null && Math.abs(i.diferencia) > 0.5 && Number(d.total) > 0 && Math.abs(i.diferencia) < Number(d.total) * 0.2 && (
                <span style={{ marginLeft: 'auto', color: '#8a6d00' }}>dif. {fmt(i.diferencia)} (¿retenciones?)</span>
              )}
            </label>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 8, fontSize: 13, flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
            <input type="checkbox" checked={d.pagada_manual} onChange={set('pagada_manual')} /> Marcar pagada sin vincular un depósito
          </label>
          {d.pagada_manual && <Input type="date" value={d.fecha_pago || ''} onChange={set('fecha_pago')} style={{ width: 150, padding: '4px 8px', fontSize: 13 }} />}
          <span style={{ marginLeft: 'auto' }}>Queda: <Badge estado={pagada || d.linea_id ? (pagada ? 'pagada' : 'impaga') : 'impaga'} />{d.linea_id && !pagada && <span style={{ fontSize: 11, color: '#888' }}> (o según los pagos de la rendición)</span>}</span>
        </div>
      </div>}

      <Campo label="Notas"><Input value={d.notas || ''} onChange={set('notas')} /></Campo>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
        <Boton variante="secundario" onClick={onCerrar}>Cancelar</Boton>
        <Boton onClick={guardar} disabled={guardando || leyendo}>{guardando ? 'Guardando…' : `Guardar ${d.clase === 'factura' ? 'factura' : 'nota'}`}</Boton>
      </div>
    </Modal>
  );
}

// ── Subir varias facturas a la vez: se leen todas con OCR y se revisan en una tabla ──
const TIPOS_OK = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
function ModalVarias({ archivosIniciales, socios, clientes, onCerrar, onGuardado }) {
  const [filas, setFilas] = useState([]);
  const [arrastrando, setArrastrando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [resultado, setResultado] = useState(null);

  const cambiar = (i, campos) => setFilas(fs => fs.map((f, j) => (j === i ? { ...f, ...campos } : f)));
  const agregar = useCallback(async (lista) => {
    const archivos = [...lista].filter(a => TIPOS_OK.includes(a.type));
    if (!archivos.length) return;
    let base = 0;
    setFilas(fs => { base = fs.length; return [...fs, ...archivos.map(a => ({ nombre: a.name, estado: 'leyendo' }))]; });
    // De a dos por vez, para no saturar el OCR
    const cola = archivos.map((a, k) => [a, k]);
    const trabajar = async () => {
      while (cola.length) {
        const [archivo, k] = cola.shift();
        const i = base + k;
        try {
          const fd = new FormData(); fd.append('archivo', archivo);
          const r = await enviarForm('/facturas/ocr', fd);
          const x = r.datos;
          cambiar(i, {
            estado: r.duplicada ? 'duplicada' : 'lista', incluir: !r.duplicada, archivo_url: r.archivo_url,
            emisor_leido: r.emisor_leido,
            d: {
              clase: x.clase || 'factura',
              socio_id: x.socio_id ? String(x.socio_id) : '', tipo_comprobante: x.tipo_comprobante || 'C',
              punto_venta: x.punto_venta ?? '', numero: x.numero ?? '', fecha: x.fecha || '',
              cliente_id: x.cliente_id ? String(x.cliente_id) : '', cliente_nombre: x.cliente_nombre || '', cliente_cuit: x.cliente_cuit || '',
              descripcion: x.descripcion || '', moneda: x.moneda, cotizacion: x.cotizacion ? String(x.cotizacion) : '',
              neto: x.neto, iva: x.iva, total: x.total,
            },
          });
        } catch (err) { cambiar(i, { estado: 'error', error: err.message }); }
      }
    };
    await Promise.all([trabajar(), trabajar()]);
  }, []);
  useEffect(() => { if (archivosIniciales?.length) agregar(archivosIniciales); }, [archivosIniciales, agregar]);

  const setD = (i, k, v) => setFilas(fs => fs.map((f, j) => (j === i ? { ...f, d: { ...f.d, [k]: v } } : f)));
  const faltan = (f) => [
    !f.d.socio_id && 'socio', !f.d.fecha && 'fecha', !(Number(f.d.total) > 0) && 'total',
    f.d.moneda === 'USD' && !(Number(f.d.cotizacion) > 0) && 'tipo de cambio',
  ].filter(Boolean);
  const aGuardar = filas.filter(f => f.d && f.incluir && f.estado !== 'guardada');
  const leyendo = filas.some(f => f.estado === 'leyendo');
  const incompletas = aGuardar.filter(f => faltan(f).length);

  const guardarTodas = async () => {
    setGuardando(true);
    let ok = 0;
    for (const [i, f] of filas.entries()) {
      if (!f.d || !f.incluir || f.estado === 'guardada' || faltan(f).length) continue;
      try {
        await post('/facturas', { ...f.d, archivo_url: f.archivo_url, cliente_id: f.d.cliente_id || null });
        cambiar(i, { estado: 'guardada' }); ok++;
      } catch (err) { cambiar(i, { estado: 'error', error: err.message }); }
    }
    setGuardando(false);
    setResultado(ok);
    if (ok) onGuardado(false);
  };

  const soltar = (e) => { e.preventDefault(); setArrastrando(false); agregar(e.dataTransfer.files); };
  const chico = { padding: '4px 6px', fontSize: 12 };
  const ESTADO_FILA = {
    leyendo: ['Leyendo…', '#666'], lista: ['Lista', '#1b5e20'], duplicada: ['Ya estaba cargada', '#8a6d00'],
    error: ['Error', '#b71c1c'], guardada: ['✓ Guardada', '#1b5e20'],
  };
  return (
    <Modal titulo="Subir varias facturas" onCerrar={onCerrar} ancho={1240}>
      <div onDragOver={e => { e.preventDefault(); setArrastrando(true); }} onDragLeave={() => setArrastrando(false)} onDrop={soltar}
        style={{ border: `2px dashed ${arrastrando ? AZUL : '#c8ccd6'}`, background: arrastrando ? '#eef2ff' : '#fafbfc', borderRadius: 10, padding: 14, textAlign: 'center', marginBottom: 12, fontSize: 13, color: '#555' }}>
        Arrastrá acá los PDF o fotos de las facturas (todas juntas) o{' '}
        <label style={{ color: '#1565c0', cursor: 'pointer', textDecoration: 'underline' }}>
          elegilas<input type="file" multiple accept=".pdf,image/*" style={{ display: 'none' }} onChange={e => { agregar(e.target.files); e.target.value = ''; }} />
        </label>. Se leen solas; revisá y guardá.
      </div>
      {filas.length > 0 && (
        <div style={{ overflowX: 'auto', maxHeight: '55vh', overflowY: 'auto', border: '1px solid #e0e0e0', borderRadius: 8 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead style={{ position: 'sticky', top: 0, background: '#fafafa', zIndex: 1 }}><tr>
              <th style={th} /><th style={th}>Archivo</th><th style={th}>Emitida por</th><th style={th}>Número</th><th style={th}>Fecha</th>
              <th style={th}>Cliente</th><th style={th}>Moneda</th><th style={{ ...th, ...der }}>IVA</th><th style={{ ...th, ...der }}>Total</th><th style={th}>Estado</th>
            </tr></thead>
            <tbody>
              {filas.map((f, i) => {
                const [et, col] = ESTADO_FILA[f.estado] || ['', '#666'];
                const falta = f.d ? faltan(f) : [];
                return (
                  <tr key={i} style={{ opacity: f.d && !f.incluir ? 0.5 : 1, background: f.estado === 'guardada' ? '#f3faf3' : undefined }}>
                    <td style={td}>{f.d && f.estado !== 'guardada' && <input type="checkbox" checked={!!f.incluir} onChange={e => cambiar(i, { incluir: e.target.checked })} />}</td>
                    <td style={{ ...td, maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis' }} title={f.nombre}>
                      {f.archivo_url ? <a href={f.archivo_url} target="_blank" rel="noreferrer">{f.nombre}</a> : f.nombre}
                    </td>
                    {!f.d ? <td colSpan={7} style={{ ...td, color: '#999' }}>{f.estado === 'error' ? f.error : 'Leyendo con OCR…'}</td> : <>
                      <td style={td}>
                        <Select value={f.d.socio_id} onChange={e => setD(i, 'socio_id', e.target.value)} style={{ ...chico, width: 125, borderColor: f.d.socio_id ? undefined : '#b71c1c' }}>
                          <option value="">{f.emisor_leido ? `¿${f.emisor_leido}?` : 'Elegí…'}</option>
                          {socios.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                        </Select>
                      </td>
                      <td style={td}>
                        <span style={{ display: 'flex', gap: 3 }}>
                          <Select value={f.d.clase} onChange={e => setD(i, 'clase', e.target.value)} title="Factura / nota de crédito / nota de débito"
                            style={{ ...chico, width: 52, color: f.d.clase === 'nota_credito' ? '#4527a0' : undefined, fontWeight: f.d.clase !== 'factura' ? 600 : 400 }}>
                            <option value="factura">FC</option><option value="nota_credito">NC</option><option value="nota_debito">ND</option>
                          </Select>
                          <Select value={f.d.tipo_comprobante} onChange={e => setD(i, 'tipo_comprobante', e.target.value)} style={{ ...chico, width: 48 }}>{['A', 'B', 'C', 'E', 'M'].map(t => <option key={t}>{t}</option>)}</Select>
                          <Input type="number" value={f.d.punto_venta} onChange={e => setD(i, 'punto_venta', e.target.value)} style={{ ...chico, width: 52 }} />
                          <Input type="number" value={f.d.numero} onChange={e => setD(i, 'numero', e.target.value)} style={{ ...chico, width: 80 }} />
                        </span>
                      </td>
                      <td style={td}><Input type="date" value={f.d.fecha} onChange={e => setD(i, 'fecha', e.target.value)} style={{ ...chico, width: 128 }} /></td>
                      <td style={td}>
                        <Select value={f.d.cliente_id} onChange={e => setD(i, 'cliente_id', e.target.value)} style={{ ...chico, width: 115 }}>
                          <option value="">{f.d.cliente_nombre || '—'}</option>
                          {clientes.map(c => <option key={c.id} value={c.id}>{c.nombre_razon_social}</option>)}
                        </Select>
                      </td>
                      <td style={td}>
                        <span style={{ display: 'flex', gap: 3 }}>
                          <Select value={f.d.moneda} onChange={e => setD(i, 'moneda', e.target.value)} style={{ ...chico, width: 62 }}><option value="ARS">$</option><option value="USD">US$</option></Select>
                          {f.d.moneda === 'USD' && <Input type="number" placeholder="TC" value={f.d.cotizacion} onChange={e => setD(i, 'cotizacion', e.target.value)} style={{ ...chico, width: 70, borderColor: Number(f.d.cotizacion) > 0 ? undefined : '#b71c1c' }} />}
                        </span>
                      </td>
                      <td style={td}><Input type="number" value={f.d.iva} onChange={e => setD(i, 'iva', e.target.value)} style={{ ...chico, width: 78, textAlign: 'right' }} /></td>
                      <td style={td}><Input type="number" value={f.d.total} onChange={e => setD(i, 'total', e.target.value)} style={{ ...chico, width: 95, textAlign: 'right', fontWeight: 600 }} /></td>
                    </>}
                    <td style={{ ...td, color: col, fontSize: 12 }}>
                      {et}{f.estado === 'error' && f.d && <div style={{ whiteSpace: 'normal', maxWidth: 180 }}>{f.error}</div>}
                      {f.d && f.estado !== 'guardada' && falta.length > 0 && <div style={{ color: '#b71c1c' }}>falta {falta.join(', ')}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, color: '#555' }}>
          {resultado != null ? `Se guardaron ${resultado} factura${resultado !== 1 ? 's' : ''}. Quedan impagas: vinculá los pagos desde la lista.`
            : filas.length ? `${aGuardar.length} para guardar${incompletas.length ? ` · ${incompletas.length} con datos faltantes` : ''}. Se guardan impagas; los pagos se vinculan después.` : ''}
        </span>
        <span style={{ display: 'flex', gap: 10 }}>
          <Boton variante="secundario" onClick={onCerrar}>{resultado != null ? 'Cerrar' : 'Cancelar'}</Boton>
          <Boton onClick={guardarTodas} disabled={guardando || leyendo || !aGuardar.length || aGuardar.length === incompletas.length}>
            {guardando ? 'Guardando…' : leyendo ? 'Leyendo…' : `Guardar ${aGuardar.length - incompletas.length} factura${aGuardar.length - incompletas.length !== 1 ? 's' : ''}`}
          </Boton>
        </span>
      </div>
    </Modal>
  );
}

// ── Datos fiscales de los socios y topes del monotributo ───────────────────────
function ModalConfig({ onCerrar, onGuardado }) {
  const [c, setC] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { get('/facturas/config').then(setC).catch(err => setError(err.message)); }, []);
  const guardar = async () => {
    try { await put('/facturas/config', c); onGuardado(); } catch (err) { setError(err.message); }
  };
  if (!c) return <Modal titulo="Datos fiscales" onCerrar={onCerrar}><p>{error || 'Cargando…'}</p></Modal>;
  const setSocio = (i, k, v) => setC(x => ({ ...x, socios: x.socios.map((s, j) => (j === i ? { ...s, [k]: v } : s)) }));
  const setTope = (i, v) => setC(x => ({ ...x, topes: x.topes.map((t, j) => (j === i ? { ...t, tope: v } : t)) }));
  return (
    <Modal titulo="Datos fiscales" onCerrar={onCerrar} ancho={720}>
      <AlertaError mensaje={error} onCerrar={() => setError('')} />
      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 16 }}>
        <thead><tr><th style={th}>Socio</th><th style={th}>Condición</th><th style={th}>CUIT</th><th style={th}>Categoría actual</th></tr></thead>
        <tbody>
          {c.socios.map((s, i) => (
            <tr key={s.id}>
              <td style={td}>{s.nombre}</td>
              <td style={td}><Select value={s.condicion_fiscal || 'monotributo'} onChange={e => setSocio(i, 'condicion_fiscal', e.target.value)} style={{ padding: '4px 8px', fontSize: 13 }}>
                <option value="monotributo">Monotributo</option><option value="responsable_inscripto">Responsable inscripto</option></Select></td>
              <td style={td}><Input value={s.cuit || ''} placeholder="20-12345678-9" onChange={e => setSocio(i, 'cuit', e.target.value)} style={{ padding: '4px 8px', fontSize: 13, width: 140 }} /></td>
              <td style={td}>{s.condicion_fiscal !== 'responsable_inscripto' && (
                <Select value={s.categoria_monotributo || ''} onChange={e => setSocio(i, 'categoria_monotributo', e.target.value)} style={{ padding: '4px 8px', fontSize: 13, width: 80 }}>
                  <option value="">—</option>{c.topes.map(t => <option key={t.categoria}>{t.categoria}</option>)}</Select>)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 600 }}>Topes anuales del monotributo (ingresos brutos)</p>
      <p style={{ margin: '0 0 8px', fontSize: 12, color: '#777' }}>
        Vigentes desde {fmtF(c.topes[0]?.vigente_desde)}. ARCA los actualiza en enero y julio: cuando salgan los nuevos, cambialos acá.
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginBottom: 16 }}>
        {c.topes.map((t, i) => (
          <label key={t.categoria} style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
            <strong style={{ width: 14 }}>{t.categoria}</strong>
            <Input type="number" step="0.01" value={t.tope} onChange={e => setTope(i, e.target.value)} style={{ padding: '4px 6px', fontSize: 12 }} />
          </label>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
        <Boton variante="secundario" onClick={onCerrar}>Cancelar</Boton>
        <Boton onClick={guardar}>Guardar</Boton>
      </div>
    </Modal>
  );
}

// ── Pantalla ───────────────────────────────────────────────────────────────────
export default function Facturas() {
  const navigate = useNavigate();
  const [resumen, setResumen] = useState(null);
  const [facturas, setFacturas] = useState([]);
  const [socios, setSocios] = useState([]);
  const [clientes, setClientes] = useState([]);
  const [proyectos, setProyectos] = useState([]);
  const [filtro, setFiltro] = useState({ socio_id: '', estado: '', anio: '' });
  const [modal, setModal] = useState(null);
  const [error, setError] = useState('');
  const [arrastrando, setArrastrando] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const q = new URLSearchParams();
      if (filtro.socio_id) q.set('socio_id', filtro.socio_id);
      if (filtro.estado) q.set('estado', filtro.estado);
      if (filtro.anio) { q.set('desde', `${filtro.anio}-01-01`); q.set('hasta', `${filtro.anio}-12-31`); }
      const [r, f] = await Promise.all([get('/facturas/resumen'), get(`/facturas?${q}`)]);
      setResumen(r); setFacturas(f);
    } catch (err) { setError(err.message); }
  }, [filtro]);
  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => {
    Promise.all([get('/facturas/config'), get('/clientes'), get('/proyectos')])
      .then(([c, cl, p]) => { setSocios(c.socios); setClientes(cl); setProyectos(p); }).catch(err => setError(err.message));
  }, []);

  const borrar = async (f) => {
    if (!window.confirm(`¿Borrar ${f.clase_texto.toLowerCase()} ${f.numero_texto} de ${f.socio_nombre}?`)) return;
    try { await del(`/facturas/${f.id}`); cargar(); } catch (err) { setError(err.message); }
  };
  // Totales en pesos (las de dólares, a su tipo de cambio)
  const tot = (k, estado) => facturas.filter(f => !estado || f.estado === estado).reduce((s, f) => s + f[k], 0);
  const anios = [...new Set([new Date().getFullYear(), new Date().getFullYear() - 1, new Date().getFullYear() - 2])];

  return (
    <div style={{ padding: '32px', maxWidth: '1400px', position: 'relative' }}
      onDragOver={e => { if (!modal && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setArrastrando(true); } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setArrastrando(false); }}
      onDrop={e => { e.preventDefault(); setArrastrando(false); if (!modal && e.dataTransfer.files.length) setModal({ tipo: 'varias', archivos: [...e.dataTransfer.files] }); }}>
      {arrastrando && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(26,39,68,0.12)', border: `3px dashed ${AZUL}`, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
          <span style={{ background: '#fff', padding: '14px 22px', borderRadius: 12, fontSize: 16, fontWeight: 500, color: AZUL }}>Soltá las facturas para leerlas</span>
        </div>
      )}
      <EncabezadoSeccion titulo="Facturas" subtitulo="Facturas emitidas por los socios, su pago y lo que suman para el monotributo y el IVA"
        accion={<div style={{ display: 'flex', gap: 8 }}>
          <Boton variante="secundario" onClick={() => setModal({ tipo: 'config' })}>Datos fiscales</Boton>
          <Boton variante="secundario" onClick={() => setModal({ tipo: 'varias', archivos: [] })}>Subir varias</Boton>
          <Boton onClick={() => setModal({ tipo: 'factura' })}>+ Factura o nota</Boton>
        </div>} />
      <AlertaError mensaje={error} onCerrar={() => setError('')} />

      {resumen && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 18 }}>
          {resumen.socios.map(s => <TarjetaSocio key={s.id} s={s} recat={resumen.recategorizacion} />)}
        </div>
      )}
      {resumen && (
        <p style={{ margin: '-8px 0 16px', fontSize: 12, color: '#777' }}>
          Monotributo: la próxima recategorización es en {resumen.recategorizacion.mes} (vence el {resumen.recategorizacion.vence}) y toma lo facturado del {fmtF(resumen.recategorizacion.desde)} al {fmtF(resumen.recategorizacion.hasta)}, cobrado o no.
        </p>
      )}

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <Select value={filtro.socio_id} onChange={e => setFiltro(f => ({ ...f, socio_id: e.target.value }))} style={{ width: 200, padding: '6px 10px', fontSize: 13 }}>
          <option value="">Todos los socios</option>{socios.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
        </Select>
        <Select value={filtro.estado} onChange={e => setFiltro(f => ({ ...f, estado: e.target.value }))} style={{ width: 170, padding: '6px 10px', fontSize: 13 }}>
          <option value="">Pagadas e impagas</option><option value="impagas">Impagas</option><option value="pagadas">Pagadas</option>
        </Select>
        <Select value={filtro.anio} onChange={e => setFiltro(f => ({ ...f, anio: e.target.value }))} style={{ width: 140, padding: '6px 10px', fontSize: 13 }}>
          <option value="">Todas las fechas</option>{anios.map(a => <option key={a} value={a}>{a}</option>)}
        </Select>
        <span style={{ fontSize: 12, color: '#999' }}>Podés arrastrar varias facturas a esta pantalla</span>
        <span style={{ marginLeft: 'auto', fontSize: 13, display: 'flex', gap: 16 }}>
          <span>{facturas.length} comprobantes · neto de notas de crédito <strong>{fmt(tot('total_ars'))}</strong></span>
          <span style={{ color: '#b71c1c' }}>Impagas: <strong>{fmt(tot('total_ars', 'impaga') + tot('total_ars', 'parcial'))}</strong></span>
        </span>
      </div>

      <div style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: 12, overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={th}>Fecha</th><th style={th}>Socio</th><th style={th}>Factura</th><th style={th}>Cliente / proyecto</th>
            <th style={{ ...th, ...der }}>Neto</th><th style={{ ...th, ...der }}>IVA</th><th style={{ ...th, ...der }}>Total</th>
            <th style={th}>Estado</th><th style={th}>Vinculada a</th><th style={th} />
          </tr></thead>
          <tbody>
            {facturas.length === 0 && <tr><td colSpan={10} style={{ ...td, textAlign: 'center', color: '#999', padding: 28 }}>No hay comprobantes cargados{filtro.socio_id || filtro.estado || filtro.anio ? ' con esos filtros' : ''}.</td></tr>}
            {facturas.map(f => (
              <tr key={f.id} onClick={() => setModal({ tipo: 'factura', factura: f })} style={{ cursor: 'pointer' }}>
                <td style={td}>{fmtF(f.fecha)}</td><td style={td}>{f.socio_nombre}</td>
                <td style={td} onClick={e => e.stopPropagation()}>
                  {f.clase !== 'factura' && <span style={{ fontSize: 11, fontWeight: 600, color: '#4527a0', marginRight: 4 }}>{SIGLA[f.clase]}</span>}
                  {f.archivo_url ? <a href={f.archivo_url} target="_blank" rel="noreferrer">{f.numero_texto}</a> : f.numero_texto}
                  {f.factura_ajustada && <div style={{ fontSize: 11, color: '#888' }}>ajusta {f.factura_ajustada}</div>}
                </td>
                <td style={{ ...td, whiteSpace: 'normal', maxWidth: 260 }}>{f.cliente_nombre || '—'}{f.proyecto_nombre && <span style={{ color: '#888' }}> · {f.proyecto_nombre}</span>}</td>
                <td style={{ ...td, ...der, color: f.signo < 0 ? '#4527a0' : undefined }}>{f.signo < 0 ? '−' : ''}{fmt(f.neto, f.moneda)}</td>
                <td style={{ ...td, ...der, color: '#777' }}>{f.iva ? `${f.signo < 0 ? '−' : ''}${fmt(f.iva, f.moneda)}` : '—'}</td>
                <td style={{ ...td, ...der, fontWeight: 600, color: f.signo < 0 ? '#4527a0' : undefined }}>
                  {f.signo < 0 ? '−' : ''}{fmt(f.total, f.moneda)}
                  {f.moneda === 'USD' && <div style={{ fontSize: 11, fontWeight: 400, color: f.cotizacion ? '#777' : '#b71c1c' }}>{f.cotizacion ? `= ${fmt(f.total_ars)} (TC ${f.cotizacion.toLocaleString('es-AR')})` : 'falta el tipo de cambio'}</div>}
                </td>
                <td style={td}><Badge estado={f.estado} />{f.estado === 'pagada' && f.fecha_pago && <span style={{ fontSize: 11, color: '#888' }}> {fmtF(f.fecha_pago)}</span>}</td>
                <td style={{ ...td, fontSize: 12 }} onClick={e => e.stopPropagation()}>
                  {f.linea && <button type="button" onClick={() => navigate(`/admin/rendiciones/${f.linea.rendicion_id}`)} style={{ border: 'none', background: '#e3f2fd', color: '#0d47a1', borderRadius: 10, padding: '1px 8px', fontSize: 12, cursor: 'pointer', marginRight: 6 }}>{f.linea.rendicion}</button>}
                  {f.ingresos.length > 0 && <span style={{ color: '#555' }}>{f.ingresos.length} depósito{f.ingresos.length > 1 ? 's' : ''} · {fmt(f.ingresos.reduce((s, i) => s + i.monto, 0))}</span>}
                  {!f.linea && !f.ingresos.length && <span style={{ color: '#bbb' }}>—</span>}
                </td>
                <td style={{ ...td, ...der }} onClick={e => e.stopPropagation()}>
                  <button type="button" onClick={() => borrar(f)} title="Borrar" style={{ border: 'none', background: 'none', color: '#b71c1c', cursor: 'pointer' }}>✕</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {modal?.tipo === 'factura' && (
        <ModalFactura factura={modal.factura} socios={socios} clientes={clientes} proyectos={proyectos}
          onCerrar={() => setModal(null)} onGuardado={() => { setModal(null); cargar(); }} />
      )}
      {modal?.tipo === 'varias' && (
        <ModalVarias archivosIniciales={modal.archivos} socios={socios} clientes={clientes}
          onCerrar={() => { setModal(null); cargar(); }} onGuardado={() => cargar()} />
      )}
      {modal?.tipo === 'config' && (
        <ModalConfig onCerrar={() => setModal(null)} onGuardado={() => {
          setModal(null); cargar(); get('/facturas/config').then(c => setSocios(c.socios)).catch(() => {});
        }} />
      )}
    </div>
  );
}
