import { Fragment, useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { get, post, put, del, descargarGet, enviarForm } from '../../lib/api';
import { Boton, AlertaError, Input, Select } from '../../components/ui';
import { fmtMon } from '../seguimiento/HonorariosProyecto';

// Rendición de honorarios armada desde certificados (sección Honorarios): certificados base,
// moneda de la factura, reparto entre socios (IVA por fuera) y cobros de cada factura.

const AZUL = '#1a2744';
const caja = { background: '#fff', border: '1px solid #e0e0e0', borderRadius: 12, padding: 16, marginBottom: 16 };
const th = { textAlign: 'left', fontWeight: 500, fontSize: 11, color: '#6b6b6b', textTransform: 'uppercase', padding: '6px 6px', borderBottom: '1px solid #ececec', whiteSpace: 'nowrap' };
const td = { padding: '5px 6px', fontSize: 13, borderBottom: '1px solid #f1f1f1', whiteSpace: 'nowrap', verticalAlign: 'middle' };
const der = { textAlign: 'right' };
const chico = { padding: '4px 6px', fontSize: 12 };
const fmtF = (f) => (f ? String(f).slice(0, 10).split('-').reverse().join('/') : '—');
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Cordoba' });

// Factura del módulo Facturas vinculada al renglón (con link al PDF). Si no tiene, se sube ahí
// mismo (se lee con OCR y queda guardada en Facturas, vinculada) o se elige una ya subida.
const nombreNorm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const textoNum = (d) => (d.numero ? `${d.tipo_comprobante || ''} ${String(d.punto_venta || 0).padStart(4, '0')}-${String(d.numero).padStart(8, '0')}`.trim() : 'sin número');
export function FacturaVinculada({ linea, proyectoId, compacta = false, onCambio, onError }) {
  const navigate = useNavigate();
  const [disponibles, setDisponibles] = useState(null);
  const [socioId, setSocioId] = useState(null);
  const [leyendo, setLeyendo] = useState(false);
  const [leida, setLeida] = useState(null); // { datos, archivo_url, duplicada }
  const [guardando, setGuardando] = useState(false);
  const archivoRef = useRef(null);
  useEffect(() => {
    if (linea.factura) return;
    get('/facturas/config').then(c => {
      const socio = c.socios.find(s => nombreNorm(s.nombre) === nombreNorm(linea.nombre))
        || c.socios.find(s => nombreNorm(linea.nombre) && nombreNorm(s.nombre).includes(nombreNorm(linea.nombre)));
      setSocioId(socio?.id || null);
      return socio ? get(`/facturas?socio_id=${socio.id}`) : [];
    }).then(l => setDisponibles((l || []).filter(f => !f.linea && f.clase === 'factura'))).catch(() => setDisponibles([]));
  }, [linea.factura, linea.nombre]);
  const vincular = async (id, lineaId) => { try { await put(`/facturas/${id}/linea`, { linea_id: lineaId }); setLeida(null); onCambio(); } catch (err) { onError(err.message); } };
  const leer = async (e) => {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    setLeyendo(true);
    try {
      const fd = new FormData();
      fd.append('archivo', archivo);
      const r = await enviarForm('/facturas/ocr', fd);
      setLeida({ ...r, datos: { ...r.datos, total: r.datos.total || linea.monto_total || '', fecha: r.datos.fecha || hoy() } });
    } catch (err) { onError(err.message); }
    finally { setLeyendo(false); }
  };
  const guardar = async () => {
    setGuardando(true);
    try {
      const d = leida.datos;
      await post('/facturas', { ...d, socio_id: socioId || d.socio_id, linea_id: linea.id, proyecto_id: proyectoId || d.proyecto_id || null, archivo_url: leida.archivo_url });
      setLeida(null); onCambio();
    } catch (err) { onError(err.message); }
    finally { setGuardando(false); }
  };
  const setD = (k) => (e) => setLeida(p => ({ ...p, datos: { ...p.datos, [k]: e.target.value } }));
  const btn = { border: 'none', background: 'none', cursor: 'pointer', fontSize: 12, padding: 0 };

  if (linea.factura) {
    return (
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: compacta ? 0 : 10, flexWrap: 'wrap' }}>
        {!compacta && <strong style={{ fontSize: 12, color: '#555', width: 60 }}>Factura</strong>}
        {linea.factura.archivo_url
          ? <a href={linea.factura.archivo_url} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>📄 {linea.factura.numero_texto}</a>
          : <strong>{linea.factura.numero_texto}</strong>}
        {!compacta && <span style={{ color: '#666' }}>{fmtF(linea.factura.fecha)} · total {fmtMon(linea.factura.total, 'ARS')}</span>}
        <button type="button" onClick={() => vincular(linea.factura.id, null)} title="Desvincular la factura" style={{ ...btn, color: '#b71c1c' }}>{compacta ? '✕' : 'desvincular'}</button>
      </div>
    );
  }
  return (
    <div style={{ marginBottom: compacta ? 0 : 10 }}>
      <input ref={archivoRef} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={leer} style={{ display: 'none' }} />
      {!leida && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {!compacta && <strong style={{ fontSize: 12, color: '#555', width: 60 }}>Factura</strong>}
          <Boton type="button" variante="secundario" disabled={leyendo} onClick={() => archivoRef.current?.click()} style={{ padding: '4px 10px', fontSize: 12 }}>
            {leyendo ? 'Leyendo…' : '📎 Subir factura'}
          </Boton>
          {(disponibles || []).length > 0 && (
            <Select value="" onChange={e => e.target.value && vincular(e.target.value, linea.id)} style={{ ...chico, width: compacta ? 170 : 300 }}>
              <option value="">o elegir una ya subida…</option>
              {disponibles.map(f => <option key={f.id} value={f.id}>{f.numero_texto} · {fmtF(f.fecha)} · {fmtMon(f.total, f.moneda)}</option>)}
            </Select>
          )}
          {!compacta && disponibles !== null && !disponibles.length && <span style={{ fontSize: 12, color: '#999' }}>No hay facturas sueltas de este socio en Facturas</span>}
        </div>
      )}
      {leida && (
        <div style={{ background: '#fff', border: '1px solid #c7d2fe', borderRadius: 8, padding: '8px 10px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
          {leida.duplicada ? <>
            <span>Esta factura ya está en Facturas: <strong>{textoNum(leida.datos)}</strong></span>
            <Boton type="button" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => vincular(leida.duplicada, linea.id)}>Vincular esa</Boton>
          </> : <>
            <a href={leida.archivo_url} target="_blank" rel="noreferrer">📄</a>
            <Input value={leida.datos.tipo_comprobante || ''} onChange={setD('tipo_comprobante')} style={{ ...chico, width: 34 }} title="Tipo" />
            <Input type="number" value={leida.datos.punto_venta ?? ''} onChange={setD('punto_venta')} style={{ ...chico, width: 58 }} placeholder="PV" title="Punto de venta" />
            <Input type="number" value={leida.datos.numero ?? ''} onChange={setD('numero')} style={{ ...chico, width: 90 }} placeholder="Número" title="Número" />
            <Input type="date" value={leida.datos.fecha || ''} onChange={setD('fecha')} style={{ ...chico, width: 130 }} />
            <Select value={leida.datos.moneda} onChange={setD('moneda')} style={{ ...chico, width: 64 }}><option>ARS</option><option>USD</option></Select>
            <Input type="number" step="0.01" value={leida.datos.total} onChange={setD('total')} style={{ ...chico, width: 120 }} placeholder="Total" title="Total" />
            {leida.datos.moneda === 'USD' && <Input type="number" step="0.01" value={leida.datos.cotizacion ?? ''} onChange={setD('cotizacion')} style={{ ...chico, width: 80 }} placeholder="TC" title="Tipo de cambio de la factura" />}
            {!socioId && !leida.datos.socio_id && <span style={{ color: '#b71c1c' }}>No reconozco al socio: cargala en Facturas</span>}
            <Boton type="button" style={{ padding: '4px 10px', fontSize: 12 }} disabled={guardando || (!socioId && !leida.datos.socio_id)} onClick={guardar}>{guardando ? 'Guardando…' : 'Guardar'}</Boton>
          </>}
          <button type="button" onClick={() => setLeida(null)} style={{ ...btn, color: '#666' }}>cancelar</button>
        </div>
      )}
      {!compacta && !leida && <button type="button" onClick={() => navigate('/admin/facturas')} style={{ ...btn, color: '#1565c0', marginLeft: 68, marginTop: 4 }}>ver Facturas</button>}
    </div>
  );
}

// Pagos posibles de una factura: ingresos ya cargados y créditos del banco con un monto parecido
function PagosSugeridos({ linea, cantidadCobros, onCambio, onError }) {
  const [sug, setSug] = useState(null);
  useEffect(() => {
    if (linea.cobro_completo) return;
    get(`/cruces/linea/${linea.id}`).then(setSug).catch(() => setSug(null));
  }, [linea.id, linea.cobro_completo, cantidadCobros, linea.factura?.id]);
  if (!sug || (!sug.ingresos.length && !sug.banco.length)) return null;
  const usar = async (body, ruta) => { try { await post(ruta, body); onCambio(); } catch (err) { onError(err.message); } };
  const fila = { display: 'flex', gap: 10, alignItems: 'center', marginBottom: 4 };
  const dif = (r) => (Math.abs(r) < 0.5 ? <span style={{ color: '#1b5e20' }}>monto exacto</span>
    : <span style={{ color: '#8a5a00' }}>{fmtMon(r, 'ARS')} menos ({(r / sug.total * 100).toLocaleString('es-AR', { maximumFractionDigits: 1 })}% retenciones?)</span>);
  return (
    <div style={{ background: '#fff8e1', border: '1px solid #f3dfa6', borderRadius: 8, padding: '8px 10px', margin: '6px 0 8px' }}>
      <strong style={{ fontSize: 12, color: '#8a5a00', display: 'block', marginBottom: 6 }}>¿Ya se cobró? Posibles pagos de esta factura</strong>
      {sug.ingresos.map(i => (
        <div key={i.id} style={fila}>
          <span style={{ width: 80 }}>{fmtF(i.fecha)}</span>
          <strong style={{ width: 130, textAlign: 'right' }}>{fmtMon(i.monto, 'ARS')}</strong>
          <span style={{ flex: 1, minWidth: 0, color: '#555' }}>Ingreso: {i.descripcion || i.comprobante || 'sin descripción'}{i.en_banco ? ' · 🏦 conciliado' : ''} · {dif(i.retencion)}</span>
          <Boton type="button" style={{ padding: '3px 10px', fontSize: 12 }} onClick={() => usar({ ingreso_id: i.id }, `/honorarios/lineas/${linea.id}/cobros`)}>Es este</Boton>
        </div>
      ))}
      {sug.banco.map(m => (
        <div key={m.id} style={fila}>
          <span style={{ width: 80 }}>{fmtF(m.fecha)}</span>
          <strong style={{ width: 130, textAlign: 'right' }}>{fmtMon(m.importe, 'ARS')}</strong>
          <span style={{ flex: 1, minWidth: 0, color: '#555' }}>🏦 Crédito del banco: {m.descripcion}{m.motivos.length ? ` (${m.motivos.join(', ')})` : ''} · {dif(m.retencion)}</span>
          <Boton type="button" style={{ padding: '3px 10px', fontSize: 12 }} onClick={() => usar({ banco_movimiento_id: m.id }, `/cruces/linea/${linea.id}/cobro-banco`)}>Es este</Boton>
        </div>
      ))}
    </div>
  );
}

// Cobros de una factura: lista + alta (con un ingreso ya cargado o a mano)
function Cobros({ linea, moneda, proyectoId, onCambio, onError, cambiarLinea }) {
  const [ingresos, setIngresos] = useState(null);
  const [ingresoId, setIngresoId] = useState('');
  const [monto, setMonto] = useState('');
  const [fecha, setFecha] = useState(hoy());
  useEffect(() => { get(`/honorarios/ingresos?proyecto_id=${proyectoId}`).then(setIngresos).catch(() => setIngresos([])); }, [proyectoId, linea.cobros.length]);
  const agregar = async () => {
    try {
      await post(`/honorarios/lineas/${linea.id}/cobros`, ingresoId ? { ingreso_id: ingresoId } : { monto: Number(monto), fecha });
      setIngresoId(''); setMonto(''); onCambio();
    } catch (err) { onError(err.message); }
  };
  const quitar = async (id) => { try { await del(`/honorarios/cobros/${id}`); onCambio(); } catch (err) { onError(err.message); } };
  const cambiarCompleto = async (v) => { try { await put(`/honorarios/lineas/${linea.id}`, { cobro_completo: v }); onCambio(); } catch (err) { onError(err.message); } };
  return (
    <div style={{ background: '#f8f9fb', padding: '10px 12px 12px 36px', fontSize: 13, maxWidth: 1000, boxSizing: 'border-box' }}>
      <FacturaVinculada linea={linea} proyectoId={proyectoId} onCambio={onCambio} onError={onError} />
      {!linea.factura && <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 12, color: '#555', width: 60 }}>o a mano</strong>
        {!linea.sin_factura && <>
          <Input key={`n-${linea.numero_factura}`} placeholder="N° de factura" defaultValue={linea.numero_factura || ''}
            onBlur={e => e.target.value !== (linea.numero_factura || '') && cambiarLinea(linea, { numero_factura: e.target.value })} style={{ ...chico, width: 170 }} />
          <Input key={`f-${linea.fecha_factura}`} type="date" defaultValue={linea.fecha_factura || ''}
            onBlur={e => e.target.value !== (linea.fecha_factura || '') && cambiarLinea(linea, { fecha_factura: e.target.value })} style={{ ...chico, width: 140 }} />
        </>}
        <label style={{ fontSize: 12, color: '#666', display: 'flex', gap: 4, alignItems: 'center', cursor: 'pointer' }}>
          <input type="checkbox" checked={linea.sin_factura} onChange={e => cambiarLinea(linea, { sin_factura: e.target.checked })} /> No se factura
        </label>
      </div>}
      <strong style={{ fontSize: 12, color: '#555', display: 'block', marginBottom: 6 }}>Pagos recibidos</strong>
      <PagosSugeridos linea={linea} cantidadCobros={linea.cobros.length} onCambio={onCambio} onError={onError} />
      {linea.cobros.length === 0 && <p style={{ margin: '0 0 8px', color: '#888' }}>Todavía no hay pagos de esta factura.</p>}
      {linea.cobros.map(c => (
        <div key={c.id} style={{ display: 'flex', gap: 14, alignItems: 'center', marginBottom: 4 }}>
          <span style={{ width: 80 }}>{fmtF(c.fecha)}</span>
          <strong style={{ width: 140, textAlign: 'right' }}>{fmtMon(c.monto, moneda)}</strong>
          <span style={{ color: '#666' }}>{c.ingreso_id ? 'vinculado a un ingreso' : c.banco_movimiento_id ? '🏦 crédito del banco' : 'cargado a mano'}</span>
          <button type="button" onClick={() => quitar(c.id)} style={{ border: 'none', background: 'none', color: '#b71c1c', cursor: 'pointer' }}>✕</button>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
        <Select value={ingresoId} onChange={e => setIngresoId(e.target.value)} style={{ ...chico, width: 340 }}>
          <option value="">Pago cargado a mano…</option>
          {(ingresos || []).map(i => (
            <option key={i.id} value={i.id}>{fmtF(i.fecha)} · {fmtMon(i.monto, i.moneda)} · {i.descripcion || i.comprobante || 'Ingreso'}</option>
          ))}
        </Select>
        {!ingresoId && <>
          <Input type="number" min="0" step="0.01" placeholder="Monto depositado" value={monto} onChange={e => setMonto(e.target.value)} style={{ ...chico, width: 150 }} />
          <Input type="date" value={fecha} onChange={e => setFecha(e.target.value)} style={{ ...chico, width: 140 }} />
        </>}
        <Boton style={{ padding: '5px 10px', fontSize: 12 }} onClick={agregar} disabled={!ingresoId && !(Number(monto) > 0)}>+ Agregar pago</Boton>
        <label style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer', color: '#444' }}
          title="Marcalo cuando ya no van a llegar más pagos de esta factura: lo que falta se toma como retenciones">
          <input type="checkbox" checked={linea.cobro_completo} onChange={e => cambiarCompleto(e.target.checked)} />
          Cobro completo (lo que falta son retenciones)
        </label>
      </div>
    </div>
  );
}

export default function RendicionCertificados({ rendicion, id }) {
  const navigate = useNavigate();
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [moneda, setMoneda] = useState('ARS');
  const [cotizacion, setCotizacion] = useState('');
  const [abierta, setAbierta] = useState(null);

  const cargar = useCallback(async () => {
    try {
      const datos = await get(`/honorarios/rendiciones/${id}`);
      setD(datos);
      setMoneda(datos.moneda_facturacion || 'ARS');
      setCotizacion(datos.cotizacion ? String(datos.cotizacion) : '');
    } catch (err) { setError(err.message); }
  }, [id]);
  useEffect(() => { cargar(); }, [cargar]);

  if (!d) return <div style={{ padding: 32, color: '#666', fontSize: 14 }}>{error || 'Cargando…'}</div>;

  const m = (n) => fmtMon(n, d.moneda_facturacion || 'ARS');
  const necesitaCot = d.certificados.some(c => c.moneda !== moneda);
  const cambioMoneda = moneda !== (d.moneda_facturacion || 'ARS') || String(cotizacion || '') !== String(d.cotizacion ?? '');
  const enFactura = (c) => {
    const mf = d.moneda_facturacion || 'ARS';
    if (c.moneda === mf) return c.monto;
    const k = Number(d.cotizacion || 0);
    return k ? (c.moneda === 'USD' ? c.monto * k : c.monto / k) : 0;
  };
  const accion = async (fn) => { try { setError(''); await fn(); await cargar(); } catch (err) { setError(err.message); } };
  const guardarMoneda = () => accion(() => put(`/honorarios/rendiciones/${id}`, { moneda_facturacion: moneda, cotizacion: Number(cotizacion) || null }));
  const dolarDelDia = async () => {
    try {
      const r = await get(`/honorarios/cotizacion?fecha=${String(rendicion.fecha).slice(0, 10)}`);
      if (r.cotizacion) setCotizacion(String(r.cotizacion)); else setError('No se pudo traer la cotización: cargala a mano');
    } catch (err) { setError(err.message); }
  };
  const cambiarLinea = (l, campos) => accion(() => put(`/honorarios/lineas/${l.id}`, campos));
  const tot = (k) => d.lineas.reduce((s, l) => s + Number(l[k] || 0), 0);
  const sumaPct = tot('porcentaje');
  const pdf = () => descargarGet(`/rendiciones/${id}/pdf`, `${rendicion.tipo}${rendicion.numero}.pdf`).catch(err => setError(err.message));

  return (
    <div style={{ padding: '24px 28px', maxWidth: 1600 }}>
      <Boton variante="texto" onClick={() => navigate(-1)} style={{ marginBottom: 12, color: '#666', fontSize: 13 }}>← Volver</Boton>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, marginBottom: 20, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 24, fontWeight: 500 }}>{rendicion.tipo}{rendicion.numero} <span style={{ fontSize: 13, color: '#0d47a1', background: '#e3f2fd', borderRadius: 10, padding: '2px 8px', verticalAlign: 'middle' }}>Honorarios por certificados</span></h1>
          <p style={{ margin: '6px 0 0', fontSize: 14, color: '#666' }}>{rendicion.cliente_nombre} — {rendicion.proyecto_nombre}</p>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#999' }}>{fmtF(rendicion.fecha)}</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <Boton variante="secundario" onClick={() => navigate(`/admin/honorarios/${d.proyecto_id}`)}>Ver honorarios del proyecto</Boton>
          <Boton variante="secundario" onClick={pdf}>⬇ Exportar PDF</Boton>
        </div>
      </div>
      <AlertaError mensaje={error} onCerrar={() => setError('')} />

      {/* Certificados y moneda */}
      <div style={caja}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
          <strong style={{ fontSize: 15 }}>Certificados</strong>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, flexWrap: 'wrap' }}>
            Se factura en
            <Select value={moneda} onChange={e => setMoneda(e.target.value)} style={{ ...chico, width: 110 }}>
              <option value="ARS">Pesos</option><option value="USD">Dólares</option>
            </Select>
            {(necesitaCot || cotizacion) && <>
              dólar a $
              <Input type="number" min="0" step="0.01" value={cotizacion} onChange={e => setCotizacion(e.target.value)} style={{ ...chico, width: 110 }} />
              <Boton variante="texto" style={{ fontSize: 12 }} onClick={dolarDelDia}>usar el oficial del día</Boton>
            </>}
            {cambioMoneda && <Boton style={{ padding: '5px 10px', fontSize: 12 }} onClick={guardarMoneda} disabled={necesitaCot && !(Number(cotizacion) > 0)}>Aplicar</Boton>}
          </div>
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={th}>Contrato</th><th style={th}>Certificado</th><th style={th}>Fecha</th>
            <th style={{ ...th, ...der }}>Monto (sin IVA)</th>
            {d.certificados.some(c => c.moneda !== (d.moneda_facturacion || 'ARS')) && <th style={{ ...th, ...der }}>En {d.moneda_facturacion === 'USD' ? 'dólares' : 'pesos'}</th>}
            <th style={th} />
          </tr></thead>
          <tbody>
            {d.certificados.map(c => (
              <tr key={c.id}>
                <td style={td}>{c.contrato}</td><td style={{ ...td, fontWeight: 600 }}>N° {c.numero}</td><td style={td}>{fmtF(c.fecha)}</td>
                <td style={{ ...td, ...der }}>{fmtMon(c.monto, c.moneda)}</td>
                {d.certificados.some(x => x.moneda !== (d.moneda_facturacion || 'ARS')) && <td style={{ ...td, ...der }}>{m(enFactura(c))}</td>}
                <td style={{ ...td, ...der }}>
                  {d.certificados.length > 1 && (
                    <button type="button" title="Quitar de esta rendición" onClick={() => accion(() => del(`/honorarios/rendiciones/${id}/certificados/${c.id}`))}
                      style={{ border: 'none', background: 'none', color: '#b71c1c', cursor: 'pointer' }}>✕</button>
                  )}
                </td>
              </tr>
            ))}
            <tr style={{ background: '#f7f8fa', fontWeight: 700 }}>
              <td style={td} colSpan={3}>Total a repartir</td>
              {d.certificados.some(x => x.moneda !== (d.moneda_facturacion || 'ARS')) && <td style={td} />}
              <td style={{ ...td, ...der, color: AZUL }}>{m(d.total_base)}</td><td style={td} />
            </tr>
          </tbody>
        </table>
        {d.disponibles.length > 0 && (
          <Select value="" onChange={e => e.target.value && accion(() => post(`/honorarios/rendiciones/${id}/certificados`, { certificado_id: e.target.value }))}
            style={{ ...chico, width: 'auto', marginTop: 10 }}>
            <option value="">+ Sumar otro certificado…</option>
            {d.disponibles.map(c => <option key={c.id} value={c.id}>{c.contrato} — N° {c.numero} ({fmtF(c.fecha)}) · {fmtMon(c.monto, c.moneda)}</option>)}
          </Select>
        )}
      </div>

      {/* Reparto, facturas y cobros */}
      <div style={caja}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 10, flexWrap: 'wrap' }}>
          <div>
            <strong style={{ fontSize: 15 }}>Distribución, facturas y cobros</strong>
            <span style={{ marginLeft: 10, fontSize: 12, color: Math.abs(sumaPct - 100) < 0.001 ? '#666' : '#b71c1c' }}>
              {sumaPct.toLocaleString('es-AR', { maximumFractionDigits: 2 })}% asignado · el IVA va por fuera del reparto
            </span>
          </div>
          <Boton variante="secundario" style={{ padding: '5px 10px', fontSize: 12 }}
            onClick={() => { const nombre = window.prompt('¿Quién factura? (nombre)'); if (nombre) accion(() => post(`/honorarios/rendiciones/${id}/lineas`, { nombre, porcentaje: 0 })); }}>
            + Agregar renglón
          </Boton>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={th} /><th style={th}>Socio</th><th style={{ ...th, ...der }}>%</th><th style={th}>IVA</th>
              <th style={{ ...th, ...der }}>Neto</th><th style={{ ...th, ...der }}>IVA</th><th style={{ ...th, ...der }}>Total factura</th>
              <th style={th}>Factura</th>
              <th style={{ ...th, ...der }}>Cobrado</th><th style={{ ...th, ...der }}>Retenciones</th><th style={{ ...th, ...der }}>Falta cobrar</th><th style={th} />
            </tr></thead>
            <tbody>
              {d.lineas.map(l => (
                <Fragment key={l.id}>
                  <tr>
                    <td style={td}>
                      <button type="button" onClick={() => setAbierta(abierta === l.id ? null : l.id)} title="Factura y pagos"
                        style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#888', fontSize: 11, transform: abierta === l.id ? 'rotate(90deg)' : 'none' }}>▶</button>
                    </td>
                    <td style={{ ...td, fontWeight: 500 }}>{l.nombre}</td>
                    <td style={{ ...td, width: 66 }}>
                      <Input key={`${l.id}-${l.porcentaje}`} type="number" min="0" max="100" step="0.01" defaultValue={l.porcentaje}
                        onBlur={e => Number(e.target.value) !== l.porcentaje && cambiarLinea(l, { porcentaje: Number(e.target.value) })}
                        style={{ ...chico, textAlign: 'right', width: 62 }} />
                    </td>
                    <td style={td}><input type="checkbox" title="Suma IVA 21% (responsable inscripto)" checked={l.aplica_iva} onChange={e => cambiarLinea(l, { aplica_iva: e.target.checked })} /></td>
                    <td style={{ ...td, ...der }}>{m(l.monto_neto)}</td>
                    <td style={{ ...td, ...der, color: '#666' }}>{l.aplica_iva ? m(l.monto_iva) : '—'}</td>
                    <td style={{ ...td, ...der, fontWeight: 600 }}>{m(l.monto_total)}</td>
                    <td style={{ ...td, fontSize: 12, color: l.sin_factura ? '#8a6d00' : l.numero_factura ? '#333' : '#bbb' }}>
                      {l.factura?.archivo_url
                        ? <a href={l.factura.archivo_url} target="_blank" rel="noreferrer">📄 {l.factura.numero_texto}</a>
                        : l.sin_factura ? 'Sin factura' : l.numero_factura ? `${l.numero_factura}${l.fecha_factura ? ` · ${fmtF(l.fecha_factura)}` : ''}` : 'sin cargar'}
                    </td>
                    <td style={{ ...td, ...der }}>{l.cobrado ? m(l.cobrado) : '—'}</td>
                    <td style={{ ...td, ...der, color: l.retenciones < -0.005 ? '#b71c1c' : '#8a6d00' }} title={l.retenciones < -0.005 ? 'Se cargó más de lo facturado: revisá los pagos' : undefined}>
                      {!l.cobro_completo ? '—' : l.retenciones < -0.005 ? `⚠ ${m(-l.retenciones)} de más` : m(l.retenciones)}
                    </td>
                    <td style={{ ...td, ...der, color: l.pendiente > 0.005 ? '#b71c1c' : '#1b5e20', fontWeight: 500 }}>{l.cobro_completo ? '✓ cobrado' : l.pendiente < -0.005 ? `⚠ ${m(-l.pendiente)} de más` : m(l.pendiente)}</td>
                    <td style={{ ...td, ...der }}>
                      <button type="button" title="Quitar renglón" onClick={() => window.confirm(`¿Quitar a ${l.nombre} del reparto?`) && accion(() => del(`/honorarios/lineas/${l.id}`))}
                        style={{ border: 'none', background: 'none', color: '#b71c1c', cursor: 'pointer' }}>✕</button>
                    </td>
                  </tr>
                  {abierta === l.id && (
                    <tr><td colSpan={12} style={{ padding: 0, borderBottom: '1px solid #e6e6e6' }}>
                      <Cobros linea={l} moneda={d.moneda_facturacion || 'ARS'} proyectoId={d.proyecto_id} onCambio={cargar} onError={setError} cambiarLinea={cambiarLinea} />
                    </td></tr>
                  )}
                </Fragment>
              ))}
              <tr style={{ background: '#f7f8fa', fontWeight: 700 }}>
                <td style={td} /><td style={td}>Total</td><td style={{ ...td, ...der }}>{sumaPct.toLocaleString('es-AR', { maximumFractionDigits: 2 })}%</td><td style={td} />
                <td style={{ ...td, ...der }}>{m(tot('monto_neto'))}</td><td style={{ ...td, ...der }}>{m(tot('monto_iva'))}</td>
                <td style={{ ...td, ...der, color: AZUL }}>{m(tot('monto_total'))}</td><td style={td} />
                <td style={{ ...td, ...der }}>{m(tot('cobrado'))}</td><td style={{ ...td, ...der }}>{m(tot('retenciones'))}</td>
                <td style={{ ...td, ...der, color: tot('pendiente') > 0.005 ? '#b71c1c' : '#1b5e20' }}>{m(tot('pendiente'))}</td><td style={td} />
              </tr>
            </tbody>
          </table>
        </div>
        <p style={{ margin: '10px 0 0', fontSize: 12, color: '#777' }}>
          Tocá ▶ para cargar el número de factura y los pagos de cada una. Cuando no van a llegar más pagos, marcá «Cobro completo»: la diferencia con el total de la factura se toma como retenciones.
        </p>
      </div>
    </div>
  );
}
