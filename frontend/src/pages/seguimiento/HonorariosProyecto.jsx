import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { get, post, put, del, descargarGet } from '../../lib/api';
import { Modal, AlertaError, Boton, Campo, Input, Select } from '../../components/ui';
import { AZUL } from './comunes';

// Pestaña "Honorarios" de un proyecto (solo administradores): contratos de honorarios
// (superficie × valor por m², repartido en fases) y certificados de avance.

export const ESTADOS_CONTRATO = {
  contratado: { label: 'Contratado', bg: '#e8f5e9', color: '#1b5e20' },
  a_aprobar: { label: 'A aprobar', bg: '#fff8e1', color: '#8a6d00' },
  finalizado: { label: 'Finalizado', bg: '#eceff1', color: '#455a64' },
};
export const fmtMon = (n, moneda = 'USD') =>
  `${moneda === 'USD' ? 'US$' : '$'} ${Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtPct = (n) => `${Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 2 })}%`;
const fmtF = (f) => (f ? String(f).slice(0, 10).split('-').reverse().join('/') : '—');
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Cordoba' });

const caja = { background: '#fff', border: '1px solid #e0e0e0', borderRadius: 10 };
const th = { textAlign: 'left', fontWeight: 500, fontSize: 11, color: '#6b6b6b', textTransform: 'uppercase', padding: '6px 10px', borderBottom: '1px solid #ececec', whiteSpace: 'nowrap' };
const td = { padding: '6px 10px', fontSize: 13, borderBottom: '1px solid #f1f1f1', whiteSpace: 'nowrap' };
const der = { textAlign: 'right' };

export function BadgeContrato({ estado }) {
  const e = ESTADOS_CONTRATO[estado] || ESTADOS_CONTRATO.contratado;
  return <span style={{ background: e.bg, color: e.color, fontSize: 11, padding: '2px 8px', borderRadius: 10, fontWeight: 500 }}>{e.label}</span>;
}

export function BarraAvance({ pct, ancho = 80 }) {
  const v = Math.max(0, Math.min(100, Number(pct || 0)));
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span style={{ width: ancho, height: 6, background: '#eceff1', borderRadius: 3, overflow: 'hidden', display: 'inline-block' }}>
        <span style={{ width: `${v}%`, height: '100%', background: v >= 100 ? '#2e7d32' : AZUL, display: 'block' }} />
      </span>
      <span style={{ fontSize: 12, color: '#555' }}>{fmtPct(pct)}</span>
    </span>
  );
}

// ── Alta / edición de un contrato ──────────────────────────────────────────────
function ModalContrato({ proyecto, contrato, fasesDefecto, onCerrar, onGuardado }) {
  const [d, setD] = useState(() => contrato
    ? { nombre: contrato.nombre, estado: contrato.estado, moneda: contrato.moneda, superficie: String(contrato.superficie), valor_m2: String(contrato.valor_m2), notas: contrato.notas || '',
        fases: contrato.fases.map(f => ({ id: f.id, nombre: f.nombre, porcentaje: String(f.porcentaje) })) }
    : { nombre: '', estado: 'contratado', moneda: 'USD', superficie: '', valor_m2: '', notas: '',
        fases: (fasesDefecto || []).map(([nombre, porcentaje]) => ({ nombre, porcentaje: String(porcentaje) })) });
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const total = Number(d.superficie || 0) * Number(d.valor_m2 || 0);
  const suma = d.fases.reduce((s, f) => s + Number(f.porcentaje || 0), 0);
  const cambiarFase = (i, campo, v) => setD(x => ({ ...x, fases: x.fases.map((f, j) => (j === i ? { ...f, [campo]: v } : f)) }));

  const guardar = async () => {
    setGuardando(true); setError('');
    try {
      const body = { ...d, proyecto_id: proyecto.id };
      if (contrato) await put(`/honorarios/contratos/${contrato.id}`, body);
      else await post('/honorarios/contratos', body);
      onGuardado();
    } catch (err) { setError(err.message); setGuardando(false); }
  };

  return (
    <Modal titulo={contrato ? `Editar contrato — ${contrato.nombre}` : 'Nuevo contrato de honorarios'} onCerrar={onCerrar} ancho={640}>
      <AlertaError mensaje={error} onCerrar={() => setError('')} />
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 12 }}>
        <Campo label="Nombre *"><Input value={d.nombre} placeholder="Contrato original 3.000 m²" onChange={e => setD({ ...d, nombre: e.target.value })} /></Campo>
        <Campo label="Estado">
          <Select value={d.estado} onChange={e => setD({ ...d, estado: e.target.value })}>
            {Object.entries(ESTADOS_CONTRATO).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
        </Campo>
        <Campo label="Moneda">
          <Select value={d.moneda} onChange={e => setD({ ...d, moneda: e.target.value })}>
            <option value="USD">Dólares</option><option value="ARS">Pesos</option>
          </Select>
        </Campo>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12, alignItems: 'end' }}>
        <Campo label="Superficie (m²)"><Input type="number" min="0" value={d.superficie} onChange={e => setD({ ...d, superficie: e.target.value })} /></Campo>
        <Campo label={`Valor por m² (${d.moneda === 'USD' ? 'US$' : '$'})`}><Input type="number" min="0" step="0.01" value={d.valor_m2} onChange={e => setD({ ...d, valor_m2: e.target.value })} /></Campo>
        <div style={{ marginBottom: 16, fontSize: 14 }}>Honorarios: <strong>{fmtMon(total, d.moneda)}</strong></div>
      </div>

      <p style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 500 }}>Fases</p>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 6 }}>
        <thead><tr><th style={th}>Fase</th><th style={{ ...th, ...der, width: 80 }}>%</th><th style={{ ...th, ...der, width: 130 }}>Monto</th><th style={{ ...th, width: 24 }} /></tr></thead>
        <tbody>
          {d.fases.map((f, i) => (
            <tr key={f.id || i}>
              <td style={{ padding: '3px 4px' }}><Input value={f.nombre} onChange={e => cambiarFase(i, 'nombre', e.target.value)} style={{ padding: '6px 8px', fontSize: 13 }} /></td>
              <td style={{ padding: '3px 4px' }}><Input type="number" min="0" step="0.01" value={f.porcentaje} onChange={e => cambiarFase(i, 'porcentaje', e.target.value)} style={{ padding: '6px 8px', fontSize: 13, textAlign: 'right' }} /></td>
              <td style={{ ...td, ...der, borderBottom: 'none' }}>{fmtMon(total * Number(f.porcentaje || 0) / 100, d.moneda)}</td>
              <td><button type="button" title="Quitar fase" onClick={() => setD(x => ({ ...x, fases: x.fases.filter((_, j) => j !== i) }))}
                style={{ border: 'none', background: 'none', color: '#b71c1c', cursor: 'pointer', fontSize: 14 }}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, marginBottom: 14 }}>
        <Boton variante="texto" onClick={() => setD(x => ({ ...x, fases: [...x.fases, { nombre: '', porcentaje: '' }] }))}>+ Agregar fase</Boton>
        <span style={{ color: Math.abs(suma - 100) < 0.001 ? '#1b5e20' : '#b71c1c' }}>
          Suma de fases: <strong>{fmtPct(suma)}</strong>{Math.abs(suma - 100) >= 0.001 && ' (no suma 100%)'}
        </span>
      </div>
      <Campo label="Notas"><Input value={d.notas} onChange={e => setD({ ...d, notas: e.target.value })} /></Campo>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
        <Boton variante="secundario" onClick={onCerrar}>Cancelar</Boton>
        <Boton onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Boton>
      </div>
    </Modal>
  );
}

// ── Certificado: nuevo, ver o corregir ─────────────────────────────────────────
function ModalCertificado({ proyecto, contrato, certificado, onCerrar, onGuardado }) {
  // Para un certificado nuevo, lo "anterior" es todo lo certificado hasta ahora;
  // para uno existente, lo que había antes de él.
  const anteriorDe = (faseId) => {
    if (certificado) return certificado.filas.find(f => f.fase_id === faseId)?.pct_anterior || 0;
    return contrato.fases.find(f => f.id === faseId)?.pct_certificado || 0;
  };
  const [fecha, setFecha] = useState(certificado?.fecha || hoy());
  const [notas, setNotas] = useState(certificado?.notas || '');
  const [actual, setActual] = useState(() => Object.fromEntries(contrato.fases.map(f => [
    f.id, certificado ? String(certificado.filas.find(x => x.fase_id === f.id)?.pct_actual || '') : '',
  ])));
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');

  const filas = contrato.fases.map(f => {
    const ant = anteriorDe(f.id);
    const act = Number(actual[f.id] || 0);
    return { ...f, ant, act, acum: ant + act, montoAct: f.monto * act / 100, montoAcum: f.monto * (ant + act) / 100 };
  });
  const totalActual = filas.reduce((s, f) => s + f.montoAct, 0);
  const totalAcum = filas.reduce((s, f) => s + f.montoAcum, 0);
  // Un certificado posterior también suma: avisar si corregir este pasa una fase del 100%
  const posteriores = certificado
    ? contrato.certificados.filter(c => c.numero > certificado.numero)
    : [];
  const despues = (faseId) => posteriores.reduce((s, c) => s + (c.filas.find(f => f.fase_id === faseId)?.pct_actual || 0), 0);
  const pasados = filas.filter(f => f.acum + despues(f.id) > 100.0001);

  const guardar = async () => {
    setGuardando(true); setError('');
    try {
      const avances = Object.fromEntries(Object.entries(actual).map(([k, v]) => [k, Number(v || 0)]));
      if (certificado) await put(`/honorarios/certificados/${certificado.id}`, { fecha, notas, avances });
      else await post(`/honorarios/contratos/${contrato.id}/certificados`, { fecha, notas, avances });
      onGuardado();
    } catch (err) { setError(err.message); setGuardando(false); }
  };
  const pdf = async () => {
    try { await descargarGet(`/honorarios/certificados/${certificado.id}/pdf`, `Certificado_${certificado.numero}_${contrato.nombre}.pdf`); }
    catch (err) { setError(err.message); }
  };

  const numero = certificado ? certificado.numero : (contrato.certificados.at(-1)?.numero || 0) + 1;
  const m = (n) => fmtMon(n, contrato.moneda);
  return (
    <Modal titulo={`Certificado de honorarios N° ${numero}${certificado ? '' : ' (nuevo)'}`} onCerrar={onCerrar} ancho={1080}>
      <AlertaError mensaje={error} onCerrar={() => setError('')} />
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 13, color: '#444', margin: '-4px 0 12px' }}>
        <span>Cliente: <strong>{proyecto.cliente_nombre || '—'}</strong></span>
        <span>Obra: <strong>{proyecto.nombre}</strong></span>
        <span>Contrato: <strong>{contrato.nombre}</strong></span>
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'end', marginBottom: 6 }}>
        <div style={{ width: 170 }}><Campo label="Fecha"><Input type="date" value={fecha} onChange={e => setFecha(e.target.value)} /></Campo></div>
        <div style={{ flex: 1 }}><Campo label="Notas (salen en el PDF)"><Input value={notas} onChange={e => setNotas(e.target.value)} /></Campo></div>
      </div>
      <p style={{ margin: '0 0 8px', fontSize: 12, color: '#666' }}>Cargá el <strong>% actual</strong> de cada fase (el avance de este certificado, no el acumulado).</p>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={th}>Fase</th><th style={{ ...th, ...der }}>Monto fase</th>
              <th style={{ ...th, ...der }}>% ant.</th><th style={{ ...th, ...der, width: 90 }}>% actual</th><th style={{ ...th, ...der }}>% acum.</th>
              <th style={{ ...th, ...der }}>Actual</th><th style={{ ...th, ...der }}>Acumulado</th><th style={{ ...th, ...der }}>Saldo</th>
            </tr>
          </thead>
          <tbody>
            {filas.map(f => {
              const exceso = f.acum + despues(f.id) > 100.0001;
              return (
                <tr key={f.id}>
                  <td style={td}>{f.nombre} <span style={{ color: '#999', fontSize: 11 }}>({fmtPct(f.porcentaje)})</span></td>
                  <td style={{ ...td, ...der }}>{m(f.monto)}</td>
                  <td style={{ ...td, ...der, color: '#777' }}>{fmtPct(f.ant)}</td>
                  <td style={{ ...td, padding: '3px 6px' }}>
                    <Input type="number" min="0" max="100" step="0.01" value={actual[f.id]} placeholder="0"
                      onChange={e => setActual(a => ({ ...a, [f.id]: e.target.value }))}
                      style={{ padding: '5px 8px', fontSize: 13, textAlign: 'right', background: '#fffde7', borderColor: exceso ? '#b71c1c' : '#d0d0d0' }} />
                  </td>
                  <td style={{ ...td, ...der, fontWeight: 500, color: exceso ? '#b71c1c' : undefined }}>{fmtPct(f.acum)}</td>
                  <td style={{ ...td, ...der, fontWeight: 500 }}>{m(f.montoAct)}</td>
                  <td style={{ ...td, ...der }}>{m(f.montoAcum)}</td>
                  <td style={{ ...td, ...der, color: '#777' }}>{m(f.monto - f.montoAcum)}</td>
                </tr>
              );
            })}
            <tr style={{ background: '#f7f8fa', fontWeight: 600 }}>
              <td style={td}>TOTAL</td><td style={{ ...td, ...der }}>{m(contrato.total)}</td>
              <td colSpan={3} /><td style={{ ...td, ...der }}>{m(totalActual)}</td>
              <td style={{ ...td, ...der }}>{m(totalAcum)}</td><td style={{ ...td, ...der }}>{m(contrato.total - totalAcum)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      {pasados.length > 0 && <p style={{ color: '#b71c1c', fontSize: 12, margin: '8px 0 0' }}>⚠ Hay fases por encima del 100%.</p>}
      {posteriores.length > 0 && (
        <p style={{ color: '#8a6d00', fontSize: 12, margin: '8px 0 0' }}>
          Después de este hay {posteriores.length} certificado{posteriores.length > 1 ? 's' : ''}: si lo corregís, cambia lo «anterior» de los que siguen.
        </p>
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, gap: 10, flexWrap: 'wrap' }}>
        <div style={{ background: AZUL, color: '#fff', borderRadius: 8, padding: '8px 14px', fontSize: 14 }}>
          A facturar en este certificado: <strong>{m(totalActual)}</strong> <span style={{ fontSize: 11, opacity: 0.8 }}>+ IVA si corresponde</span>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          {certificado && <Boton variante="secundario" onClick={pdf}>⬇ PDF</Boton>}
          <Boton variante="secundario" onClick={onCerrar}>Cerrar</Boton>
          <Boton onClick={guardar} disabled={guardando || totalActual <= 0}>{guardando ? 'Guardando…' : certificado ? 'Guardar cambios' : 'Crear certificado'}</Boton>
        </div>
      </div>
    </Modal>
  );
}

// ── Crear una rendición de honorarios con los certificados elegidos ───────────
function ModalCrearRendicion({ proyecto, certificados, onCerrar }) {
  const navigate = useNavigate();
  const [fecha, setFecha] = useState(hoy());
  const [moneda, setMoneda] = useState('ARS');
  const [cotizacion, setCotizacion] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const necesitaCot = certificados.some(c => c.moneda !== moneda);
  useEffect(() => {
    if (!necesitaCot) return;
    get(`/honorarios/cotizacion?fecha=${fecha}`).then(r => { if (r.cotizacion) setCotizacion(String(r.cotizacion)); }).catch(() => {});
  }, [fecha, necesitaCot]);
  const enFactura = (c) => (c.moneda === moneda ? c.monto : (Number(cotizacion) ? (c.moneda === 'USD' ? c.monto * Number(cotizacion) : c.monto / Number(cotizacion)) : 0));
  const total = certificados.reduce((s, c) => s + enFactura(c), 0);
  const crear = async () => {
    setGuardando(true); setError('');
    try {
      const r = await post('/honorarios/rendiciones', { certificado_ids: certificados.map(c => c.id), fecha, moneda_facturacion: moneda, cotizacion: Number(cotizacion) || null });
      navigate(`/admin/rendiciones/${r.id}`);
    } catch (err) { setError(err.message); setGuardando(false); }
  };
  return (
    <Modal titulo="Crear rendición de honorarios" onCerrar={onCerrar} ancho={620}>
      <AlertaError mensaje={error} onCerrar={() => setError('')} />
      <p style={{ margin: '0 0 10px', fontSize: 13, color: '#444' }}>Cliente: <strong>{proyecto.cliente_nombre || '—'}</strong> · Obra: <strong>{proyecto.nombre}</strong></p>
      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 12 }}>
        <thead><tr><th style={th}>Certificado</th><th style={{ ...th, ...der }}>Monto (sin IVA)</th>{necesitaCot && <th style={{ ...th, ...der }}>En {moneda === 'USD' ? 'dólares' : 'pesos'}</th>}</tr></thead>
        <tbody>
          {certificados.map(c => (
            <tr key={c.id}><td style={td}>{c.contrato} — N° {c.numero}</td><td style={{ ...td, ...der }}>{fmtMon(c.monto, c.moneda)}</td>{necesitaCot && <td style={{ ...td, ...der }}>{fmtMon(enFactura(c), moneda)}</td>}</tr>
          ))}
          <tr style={{ fontWeight: 700, background: '#f7f8fa' }}><td style={td}>Total a repartir</td>{necesitaCot && <td style={td} />}<td style={{ ...td, ...der }}>{fmtMon(total, moneda)}</td></tr>
        </tbody>
      </table>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
        <Campo label="Fecha"><Input type="date" value={fecha} onChange={e => setFecha(e.target.value)} /></Campo>
        <Campo label="Se factura en">
          <Select value={moneda} onChange={e => setMoneda(e.target.value)}><option value="ARS">Pesos</option><option value="USD">Dólares</option></Select>
        </Campo>
        {necesitaCot && <Campo label="Dólar a $ (oficial sugerido)"><Input type="number" min="0" step="0.01" value={cotizacion} onChange={e => setCotizacion(e.target.value)} /></Campo>}
      </div>
      <p style={{ margin: '0 0 14px', fontSize: 12, color: '#666' }}>
        Se reparte en partes iguales entre los socios (lo podés cambiar después). A Santiago Viale se le suma el IVA por fuera.
      </p>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
        <Boton variante="secundario" onClick={onCerrar}>Cancelar</Boton>
        <Boton onClick={crear} disabled={guardando || (necesitaCot && !(Number(cotizacion) > 0))}>{guardando ? 'Creando…' : 'Crear rendición'}</Boton>
      </div>
    </Modal>
  );
}

// ── Facturación y cobros de las rendiciones armadas con certificados ──────────
function Facturacion({ proyectoId, version }) {
  const navigate = useNavigate();
  const [lista, setLista] = useState([]);
  useEffect(() => { get(`/honorarios/facturacion?proyecto_id=${proyectoId}`).then(setLista).catch(() => {}); }, [proyectoId, version]);
  if (!lista.length) return null;
  const monedas = [...new Set(lista.map(r => r.moneda || 'ARS'))];
  const sum = (k, mo) => lista.filter(r => (r.moneda || 'ARS') === mo).reduce((s, r) => s + r[k], 0);
  return (
    <div style={caja}>
      <div style={{ padding: '10px 12px' }}><strong style={{ fontSize: 14 }}>Rendiciones, facturación y cobros</strong></div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={th}>Rendición</th><th style={th}>Fecha</th><th style={th}>Certificados</th>
            <th style={{ ...th, ...der }}>Facturado</th><th style={{ ...th, ...der }}>(IVA)</th><th style={{ ...th, ...der }}>Cobrado</th>
            <th style={{ ...th, ...der }}>Retenciones</th><th style={{ ...th, ...der }}>Falta cobrar</th>
          </tr></thead>
          <tbody>
            {lista.map(r => {
              const mo = r.moneda || 'ARS';
              return (
                <tr key={r.id} onClick={() => navigate(`/admin/rendiciones/${r.id}`)} style={{ cursor: 'pointer' }} title="Abrir la rendición">
                  <td style={{ ...td, fontWeight: 600, color: AZUL }}>{r.tipo}{r.numero}</td><td style={td}>{fmtF(r.fecha)}</td>
                  <td style={{ ...td, whiteSpace: 'normal', color: '#555' }}>{r.certificados}</td>
                  <td style={{ ...td, ...der }}>{fmtMon(r.facturado, mo)}</td><td style={{ ...td, ...der, color: '#888' }}>{r.iva ? fmtMon(r.iva, mo) : '—'}</td>
                  <td style={{ ...td, ...der }}>{fmtMon(r.cobrado, mo)}</td><td style={{ ...td, ...der, color: '#8a6d00' }}>{r.retenciones ? fmtMon(r.retenciones, mo) : '—'}</td>
                  <td style={{ ...td, ...der, fontWeight: 600, color: r.pendiente > 0.005 ? '#b71c1c' : '#1b5e20' }}>{r.pendiente > 0.005 ? fmtMon(r.pendiente, mo) : '✓'}</td>
                </tr>
              );
            })}
            {lista.length > 1 && monedas.map(mo => (
              <tr key={mo} style={{ background: '#f7f8fa', fontWeight: 600 }}>
                <td style={td} colSpan={3}>Total{monedas.length > 1 ? ` en ${mo === 'USD' ? 'dólares' : 'pesos'}` : ''}</td>
                <td style={{ ...td, ...der }}>{fmtMon(sum('facturado', mo), mo)}</td><td style={{ ...td, ...der, color: '#888' }}>{fmtMon(sum('iva', mo), mo)}</td>
                <td style={{ ...td, ...der }}>{fmtMon(sum('cobrado', mo), mo)}</td><td style={{ ...td, ...der }}>{fmtMon(sum('retenciones', mo), mo)}</td>
                <td style={{ ...td, ...der }}>{fmtMon(sum('pendiente', mo), mo)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Planilla de certificados: % actual de cada fase en cada certificado ───────
// (como la "Carga de certificados" de la planilla del estudio)
function PlanillaCertificados({ contrato, onAbrir }) {
  const certs = contrato.certificados;
  const m = (n) => fmtMon(n, contrato.moneda);
  const celda = { ...td, ...der, minWidth: 70 };
  if (!certs.length) return <p style={{ margin: 0, padding: 12, fontSize: 13, color: '#999' }}>Sin certificados.</p>;
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead>
          <tr>
            <th style={{ ...th, position: 'sticky', left: 0, background: '#fff' }}>Certificado</th>
            <th style={{ ...th, ...der }}>% hon.</th>
            {certs.map(x => (
              <th key={x.id} onClick={() => onAbrir(x)} title="Ver o corregir" style={{ ...th, ...der, cursor: 'pointer', color: AZUL }}>N° {x.numero}</th>
            ))}
            <th style={{ ...th, ...der, background: '#f3f5f9' }}>Acum. fase</th>
          </tr>
          <tr>
            <td style={{ ...td, color: '#888', position: 'sticky', left: 0, background: '#fff' }}>Fecha</td><td style={td} />
            {certs.map(x => <td key={x.id} style={{ ...celda, color: '#888', fontSize: 12 }}>{fmtF(x.fecha)}</td>)}
            <td style={{ ...td, background: '#f3f5f9' }} />
          </tr>
        </thead>
        <tbody>
          {contrato.fases.map(f => (
            <tr key={f.id}>
              <td style={{ ...td, position: 'sticky', left: 0, background: '#fff' }}>{f.nombre}</td>
              <td style={{ ...td, ...der, color: '#888' }}>{fmtPct(f.porcentaje)}</td>
              {certs.map(x => {
                const v = x.filas.find(z => z.fase_id === f.id)?.pct_actual || 0;
                return <td key={x.id} style={{ ...celda, color: v ? '#1a1a1a' : '#ccc' }}>{v ? fmtPct(v) : '—'}</td>;
              })}
              <td style={{ ...celda, background: '#f3f5f9', fontWeight: 600, color: f.pct_certificado > 100.0001 ? '#b71c1c' : undefined }}>{fmtPct(f.pct_certificado)}</td>
            </tr>
          ))}
          <tr style={{ background: '#f7f8fa' }}>
            <td style={{ ...td, fontWeight: 600, position: 'sticky', left: 0, background: '#f7f8fa' }}>Monto del certificado</td><td style={td} />
            {certs.map(x => <td key={x.id} style={{ ...celda, fontWeight: 600 }}>{m(x.monto)}</td>)}
            <td style={{ ...celda, background: '#eceff4', fontWeight: 700 }}>{m(contrato.certificado)}</td>
          </tr>
          <tr>
            <td style={{ ...td, color: '#666', position: 'sticky', left: 0, background: '#fff' }}>Acumulado certificado</td><td style={td} />
            {certs.map(x => <td key={x.id} style={{ ...celda, color: '#666' }}>{m(x.monto_acumulado)}</td>)}
            <td style={{ ...celda, background: '#f3f5f9', color: '#666' }}>{fmtPct(contrato.avance)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ── Pestaña ────────────────────────────────────────────────────────────────────
export default function HonorariosProyecto({ proyecto }) {
  const navigate = useNavigate();
  const [elegidos, setElegidos] = useState(new Set()); // certificados para una rendición nueva
  const [version, setVersion] = useState(0);
  const [datos, setDatos] = useState({ contratos: [], fases_defecto: [] });
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [modal, setModal] = useState(null); // { tipo: 'contrato'|'cert', contrato?, certificado? }
  const [abiertos, setAbiertos] = useState({});
  const [planillas, setPlanillas] = useState({}); // contratos con la planilla de certificados a la vista

  const cargar = useCallback(async () => {
    try { setDatos(await get(`/honorarios?proyecto_id=${proyecto.id}`)); setVersion(v => v + 1); }
    catch (err) { setError(err.message); }
    finally { setCargando(false); }
  }, [proyecto.id]);
  useEffect(() => { cargar(); }, [cargar]);

  const cerrarYRecargar = () => { setModal(null); cargar(); };
  const borrarContrato = async (c) => {
    if (!window.confirm(`¿Borrar el contrato «${c.nombre}»?`)) return;
    try { await del(`/honorarios/contratos/${c.id}`); cargar(); } catch (err) { setError(err.message); }
  };
  const borrarCert = async (c, x) => {
    if (!window.confirm(`¿Borrar el certificado N° ${x.numero} de «${c.nombre}»?`)) return;
    try { await del(`/honorarios/certificados/${x.id}`); cargar(); } catch (err) { setError(err.message); }
  };
  const pdf = async (c, x) => {
    try { await descargarGet(`/honorarios/certificados/${x.id}/pdf`, `Certificado_${x.numero}_${c.nombre}.pdf`); }
    catch (err) { setError(err.message); }
  };

  const { contratos } = datos;
  const abierto = (id) => abiertos[id] ?? true;
  const monedas = [...new Set(contratos.map(c => c.moneda))];
  const sumar = (k) => contratos.reduce((s, c) => s + Number(c[k] || 0), 0);
  const supTotal = sumar('superficie');

  if (cargando) return <p style={{ color: '#666', fontSize: 14 }}>Cargando…</p>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <AlertaError mensaje={error} onCerrar={() => setError('')} />

      {/* Resumen de todos los contratos del proyecto */}
      <div style={caja}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px' }}>
          <strong style={{ fontSize: 14 }}>Honorarios del proyecto</strong>
          <Boton onClick={() => setModal({ tipo: 'contrato' })} style={{ padding: '6px 12px', fontSize: 13 }}>+ Contrato</Boton>
        </div>
        {contratos.length === 0 ? (
          <p style={{ padding: '0 12px 14px', margin: 0, color: '#888', fontSize: 13 }}>
            Todavía no hay contratos. Cargá el primero con su superficie, valor por m² y fases.
          </p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                <th style={th}>Contrato</th><th style={th}>Estado</th><th style={{ ...th, ...der }}>Superficie</th><th style={{ ...th, ...der }}>Valor/m²</th>
                <th style={{ ...th, ...der }}>Honorarios</th><th style={{ ...th, ...der }}>Certificado</th><th style={{ ...th, ...der }}>Saldo</th><th style={th}>Avance</th>
              </tr></thead>
              <tbody>
                {contratos.map(c => (
                  <tr key={c.id}>
                    <td style={{ ...td, fontWeight: 500 }}>{c.nombre}</td><td style={td}><BadgeContrato estado={c.estado} /></td>
                    <td style={{ ...td, ...der }}>{c.superficie.toLocaleString('es-AR')} m²</td><td style={{ ...td, ...der }}>{fmtMon(c.valor_m2, c.moneda)}</td>
                    <td style={{ ...td, ...der }}>{fmtMon(c.total, c.moneda)}</td><td style={{ ...td, ...der }}>{fmtMon(c.certificado, c.moneda)}</td>
                    <td style={{ ...td, ...der }}>{fmtMon(c.saldo, c.moneda)}</td><td style={td}><BarraAvance pct={c.avance} /></td>
                  </tr>
                ))}
                {contratos.length > 1 && monedas.length === 1 && (
                  <tr style={{ background: '#f7f8fa', fontWeight: 600 }}>
                    <td style={td}>TOTAL</td><td style={td} />
                    <td style={{ ...td, ...der }}>{supTotal.toLocaleString('es-AR')} m²</td>
                    <td style={{ ...td, ...der, fontWeight: 400, color: '#666' }} title="Valor por m² promedio">{supTotal ? fmtMon(sumar('total') / supTotal, monedas[0]) : '—'} prom.</td>
                    <td style={{ ...td, ...der }}>{fmtMon(sumar('total'), monedas[0])}</td><td style={{ ...td, ...der }}>{fmtMon(sumar('certificado'), monedas[0])}</td>
                    <td style={{ ...td, ...der }}>{fmtMon(sumar('saldo'), monedas[0])}</td>
                    <td style={td}><BarraAvance pct={sumar('total') ? sumar('certificado') / sumar('total') * 100 : 0} /></td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Facturacion proyectoId={proyecto.id} version={version} />

      {elegidos.size > 0 && (() => {
        const certs = contratos.flatMap(c => c.certificados.filter(x => elegidos.has(x.id)).map(x => ({ ...x, contrato: c.nombre, moneda: c.moneda })));
        const monedasSel = [...new Set(certs.map(x => x.moneda))];
        return (
          <div style={{ position: 'sticky', top: 8, zIndex: 5, display: 'flex', alignItems: 'center', gap: 12, background: AZUL, color: '#fff', borderRadius: 10, padding: '8px 12px', fontSize: 13 }}>
            <span>{certs.length} certificado{certs.length > 1 ? 's' : ''} elegido{certs.length > 1 ? 's' : ''}: {certs.map(x => `${x.contrato} N° ${x.numero}`).join(', ')}</span>
            {monedasSel.length === 1 && <strong>{fmtMon(certs.reduce((s, x) => s + x.monto, 0), monedasSel[0])}</strong>}
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
              <Boton variante="secundario" style={{ padding: '4px 10px', fontSize: 12, color: '#fff', borderColor: '#ffffff66' }} onClick={() => setElegidos(new Set())}>Cancelar</Boton>
              <Boton variante="secundario" style={{ padding: '4px 12px', fontSize: 12, background: '#fff', color: AZUL }} onClick={() => setModal({ tipo: 'rendicion', certificados: certs })}>Crear rendición</Boton>
            </span>
          </div>
        );
      })()}

      {/* Cada contrato: fases y certificados */}
      {contratos.map(c => (
        <div key={c.id} style={caja}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 12px', background: '#f8f9fa', borderBottom: abierto(c.id) ? '1px solid #e0e0e0' : 'none', borderRadius: abierto(c.id) ? '10px 10px 0 0' : 10, flexWrap: 'wrap' }}>
            <div onClick={() => setAbiertos(a => ({ ...a, [c.id]: !abierto(c.id) }))} style={{ display: 'flex', gap: 10, alignItems: 'center', cursor: 'pointer', userSelect: 'none' }}>
              <span style={{ fontSize: 11, color: '#888', display: 'inline-block', transform: abierto(c.id) ? 'rotate(90deg)' : 'none' }}>▶</span>
              <strong style={{ fontSize: 14 }}>{c.nombre}</strong><BadgeContrato estado={c.estado} />
              <span style={{ fontSize: 12, color: '#666' }}>{c.superficie.toLocaleString('es-AR')} m² × {fmtMon(c.valor_m2, c.moneda)} = {fmtMon(c.total, c.moneda)}</span>
              {Math.abs(c.suma_porcentajes - 100) >= 0.001 && <span style={{ fontSize: 12, color: '#b71c1c' }}>⚠ las fases suman {fmtPct(c.suma_porcentajes)}</span>}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {c.certificados.length > 0 && (
                <Boton variante="secundario" style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={() => { setPlanillas(p => ({ ...p, [c.id]: !p[c.id] })); setAbiertos(a => ({ ...a, [c.id]: true })); }}>
                  {planillas[c.id] ? 'Ocultar planilla' : 'Planilla de certificados'}
                </Boton>
              )}
              <Boton variante="secundario" style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => setModal({ tipo: 'contrato', contrato: c })}>Editar</Boton>
              {c.certificados.length === 0 && <Boton variante="secundario" style={{ padding: '5px 10px', fontSize: 12, color: '#b71c1c' }} onClick={() => borrarContrato(c)}>Borrar</Boton>}
              <Boton style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => setModal({ tipo: 'cert', contrato: c })}>+ Certificado</Boton>
            </div>
          </div>
          {abierto(c.id) && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(600px, 1fr))', gap: 0 }}>
              <div style={{ overflowX: 'auto', borderRight: '1px solid #eee' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead><tr>
                    <th style={th}>Fase</th><th style={{ ...th, ...der }}>%</th><th style={{ ...th, ...der }}>Monto</th>
                    <th style={th}>Avance</th><th style={{ ...th, ...der }}>Certificado</th><th style={{ ...th, ...der }}>Saldo</th>
                  </tr></thead>
                  <tbody>
                    {c.fases.map(f => (
                      <tr key={f.id}>
                        <td style={{ ...td, whiteSpace: 'normal' }}>{f.nombre}</td><td style={{ ...td, ...der, color: '#777' }}>{fmtPct(f.porcentaje)}</td>
                        <td style={{ ...td, ...der }}>{fmtMon(f.monto, c.moneda)}</td><td style={td}><BarraAvance pct={f.pct_certificado} ancho={50} /></td>
                        <td style={{ ...td, ...der }}>{fmtMon(f.certificado, c.moneda)}</td><td style={{ ...td, ...der, color: '#777' }}>{fmtMon(f.saldo, c.moneda)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead><tr>
                    <th style={{ ...th, width: 24 }} title="Elegí certificados para armar una rendición" /><th style={th}>N°</th><th style={th}>Fecha</th><th style={{ ...th, ...der }}>Monto</th><th style={{ ...th, ...der }}>Acumulado</th><th style={th}>Rendición</th><th style={th} />
                  </tr></thead>
                  <tbody>
                    {c.certificados.length === 0 && (
                      <tr><td colSpan={7} style={{ ...td, color: '#999', textAlign: 'center', padding: 16 }}>Sin certificados</td></tr>
                    )}
                    {[...c.certificados].reverse().map((x, i) => (
                      <tr key={x.id} onClick={() => setModal({ tipo: 'cert', contrato: c, certificado: x })} style={{ cursor: 'pointer', background: elegidos.has(x.id) ? '#eef2ff' : undefined }} title="Ver o corregir">
                        <td style={td} onClick={e => e.stopPropagation()}>
                          {!x.rendicion && (
                            <input type="checkbox" title="Elegir para una rendición" checked={elegidos.has(x.id)}
                              onChange={() => setElegidos(s => { const n = new Set(s); if (n.has(x.id)) n.delete(x.id); else n.add(x.id); return n; })} />
                          )}
                        </td>
                        <td style={{ ...td, fontWeight: 600 }}>N° {x.numero}</td><td style={td}>{fmtF(x.fecha)}</td>
                        <td style={{ ...td, ...der, fontWeight: 500 }}>{fmtMon(x.monto, c.moneda)}</td>
                        <td style={{ ...td, ...der, color: '#666' }}>{fmtMon(x.monto_acumulado, c.moneda)}</td>
                        <td style={td} onClick={e => e.stopPropagation()}>
                          {x.rendicion
                            ? <button type="button" onClick={() => navigate(`/admin/rendiciones/${x.rendicion.id}`)} style={{ border: 'none', background: '#e3f2fd', color: '#0d47a1', borderRadius: 10, padding: '1px 8px', fontSize: 12, cursor: 'pointer' }}>{x.rendicion.tipo}{x.rendicion.numero}</button>
                            : <span style={{ color: '#bbb', fontSize: 12 }}>—</span>}
                        </td>
                        <td style={{ ...td, ...der }} onClick={e => e.stopPropagation()}>
                          <button type="button" onClick={() => pdf(c, x)} style={{ border: 'none', background: 'none', color: AZUL, cursor: 'pointer', fontSize: 12 }}>⬇ PDF</button>
                          {i === 0 && !x.rendicion && <button type="button" onClick={() => borrarCert(c, x)} title="Borrar (solo el último)" style={{ border: 'none', background: 'none', color: '#b71c1c', cursor: 'pointer', fontSize: 12 }}>✕</button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {abierto(c.id) && planillas[c.id] && (
            <div style={{ borderTop: '1px solid #e0e0e0' }}>
              <p style={{ margin: 0, padding: '8px 12px 0', fontSize: 12, fontWeight: 600, color: AZUL, textTransform: 'uppercase' }}>Planilla de certificados — % actual de cada fase</p>
              <PlanillaCertificados contrato={c} onAbrir={(x) => setModal({ tipo: 'cert', contrato: c, certificado: x })} />
            </div>
          )}
        </div>
      ))}

      {modal?.tipo === 'contrato' && (
        <ModalContrato proyecto={proyecto} contrato={modal.contrato} fasesDefecto={datos.fases_defecto} onCerrar={() => setModal(null)} onGuardado={cerrarYRecargar} />
      )}
      {modal?.tipo === 'rendicion' && (
        <ModalCrearRendicion proyecto={proyecto} certificados={modal.certificados} onCerrar={() => setModal(null)} />
      )}
      {modal?.tipo === 'cert' && (
        <ModalCertificado proyecto={proyecto} contrato={modal.contrato} certificado={modal.certificado} onCerrar={() => setModal(null)} onGuardado={cerrarYRecargar} />
      )}
    </div>
  );
}
