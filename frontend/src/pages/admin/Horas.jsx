import { useState, useEffect, useCallback, useRef } from 'react';
import { get, post, getAccessToken, descargarPost } from '../../lib/api';
import LiquidacionesDibujantes from './LiquidacionesDibujantes';
import SelectorProyectos from '../../components/SelectorProyectos';
import SelectorDibujantes from '../../components/SelectorDibujantes';
import {
  EncabezadoSeccion, Tabla, Fila, Celda,
  Select, Input, AlertaError, Boton, Modal, Campo, compararValores,
} from '../../components/ui';

const BASE = import.meta.env.VITE_API_URL || 'http://localhost:4000/api';

const fmt  = (n) => `$ ${Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtF = (f) => {
  if (!f) return '—';
  const fecha = typeof f === 'string' ? f.split('T')[0] : f;
  const d = new Date(fecha + 'T00:00:00');
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('es-AR');
};
const AZUL = '#1a2744';

// Columnas ordenables de la vista Detalle (el PDF usa el mismo orden que la pantalla)
const ORDEN_DETALLE = [
  { campo: 'fecha', tipo: 'fecha' },
  { campo: 'dibujante_nombre', tipo: 'texto' },
  { campo: 'proyecto_nombre', tipo: 'texto' },
  { campo: 'horas', tipo: 'numero' },
  { campo: 'tarifa_aplicada', tipo: 'numero' },
  { campo: 'costo_total', tipo: 'numero' },
  { campo: 'liquidada', tipo: 'texto', valor: (f) => f.liquidada ? 'Liquidada' : 'Pendiente' },
  { campo: 'descripcion_tarea', tipo: 'texto' },
];

const MESES = [
  'Enero','Febrero','Marzo','Abril','Mayo','Junio',
  'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
];

// Totales de todo lo que está filtrado (lo mismo que suma el PDF)
function totalesResumen(resumen) {
  const suma = (k) => resumen.reduce((s, r) => s + Number(r[k] || 0), 0);
  return {
    horas: suma('horas_totales'), costoHoras: suma('costo_horas'),
    monotributo: suma('monotributo'), costoTotal: suma('costo_total'),
    horasPendientes: suma('horas_pendientes'),
    dibujantes: new Set(resumen.map(r => r.dibujante_id)).size,
    proyectos: new Set(resumen.map(r => r.proyecto_id)).size,
  };
}

function TarjetasHoras({ resumen }) {
  const t = totalesResumen(resumen);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '14px', marginBottom: '24px' }}>
      {[
        { label: 'Horas totales', valor: `${t.horas.toFixed(1)} h`, color: AZUL },
        { label: 'Costo horas',   valor: fmt(t.costoHoras),         color: '#1a1a1a' },
        { label: 'Monotributo',   valor: fmt(t.monotributo),        color: '#0d47a1' },
        { label: 'Costo total',   valor: fmt(t.costoTotal),         color: '#b71c1c' },
        { label: 'Dibujantes',    valor: t.dibujantes,              color: '#0d47a1' },
        { label: 'Proyectos',     valor: t.proyectos,               color: '#1b5e20' },
      ].map(c => (
        <div key={c.label} style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: '12px', padding: '16px 20px' }}>
          <p style={{ margin: '0 0 4px', fontSize: '12px', color: '#666', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{c.label}</p>
          <p style={{ margin: 0, fontSize: '20px', fontWeight: 600, color: c.color }}>{c.valor}</p>
        </div>
      ))}
    </div>
  );
}

const tarifaEfectiva = (costo, horas) => (Number(horas) > 0 ? Number(costo) / Number(horas) : 0);

function BarraTotal({ horas, costo, etiqueta = 'Total de lo filtrado' }) {
  return (
    <div style={{
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px',
      background: AZUL, color: '#fff', borderRadius: '10px', padding: '12px 16px', fontSize: '15px',
    }}>
      <span style={{ fontWeight: 600 }}>{etiqueta}</span>
      <span style={{ display: 'flex', gap: '24px' }}>
        <span><strong>{Number(horas).toFixed(1)}</strong> h</span>
        <strong>{fmt(costo)}</strong>
      </span>
    </div>
  );
}

// Grupos desplegables: el botón general muestra u oculta el detalle de todos;
// cada grupo se puede abrir o cerrar tocando su encabezado.
// El estado vive en la pantalla principal, para que el PDF salga igual a lo que se ve.
function useDesplegables(porDefecto, reinicio) {
  const [cambios, setCambios] = useState({});
  useEffect(() => { setCambios({}); }, [porDefecto, reinicio]);
  const detalle = porDefecto;
  const abierto = (clave) => (clave in cambios ? cambios[clave] : detalle);
  const alternar = (clave) => setCambios(c => ({ ...c, [clave]: !abierto(clave) }));
  return [abierto, alternar];
}

function Flecha({ abierta }) {
  return (
    <span style={{ display: 'inline-block', width: '14px', color: '#888', fontSize: '11px', transition: 'transform .15s', transform: abierta ? 'rotate(90deg)' : 'none' }}>▶</span>
  );
}

function EncabezadoGrupo({ abierto, onAlternar, nombre, sub, horas, costo }) {
  return (
    <div onClick={onAlternar} style={{
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px',
      padding: '12px 16px', background: '#f8f9fa', borderBottom: abierto ? '1px solid #e0e0e0' : 'none',
      cursor: 'pointer', userSelect: 'none',
    }}>
      <div style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
        <Flecha abierta={abierto} />
        <span style={{ fontWeight: 500 }}>{nombre}</span>
        {sub && <span style={{ fontSize: '12px', color: '#666' }}>{sub}</span>}
      </div>
      <div style={{ display: 'flex', gap: '24px', fontSize: '14px' }}>
        <span><strong>{horas.toFixed(1)}</strong> h totales</span>
        <span style={{ fontWeight: 600, color: '#b71c1c' }}>{fmt(costo)}</span>
      </div>
    </div>
  );
}

const SIN_REGISTROS = (
  <p style={{ color: '#999', fontSize: '14px', textAlign: 'center', padding: '32px' }}>
    No hay registros para los filtros seleccionados.
  </p>
);

function PieResumen({ resumen }) {
  const t = totalesResumen(resumen);
  return (
    <>
      <BarraTotal horas={t.horas} costo={t.costoTotal} />
      {t.horasPendientes > 0 && (
        <p style={{ margin: 0, fontSize: '12px', color: '#666' }}>
          <span style={{ color: '#f57f17' }}>*</span> Incluye horas sin liquidar, valuadas a la tarifa actual del dibujante más su monotributo mensual actual repartido por horas (estimado hasta que se liquiden).
        </p>
      )}
    </>
  );
}

const marcaPendiente = (pendientes) => Number(pendientes) > 0 && (
  <span title="Incluye horas sin liquidar (estimado)" style={{ color: '#f57f17' }}> *</span>
);

// Clave de cada grupo según la vista (la misma que usa el PDF)
function claveGrupo(r, modo) {
  return String(modo === 'cliente' ? (r.cliente_id ?? 'sin') : modo === 'proyecto' ? r.proyecto_id : r.dibujante_id);
}

function TablaResumen({ resumen, abierto, alternar }) {
  if (!resumen.length) return SIN_REGISTROS;
  const porDibujante = {};
  resumen.forEach(r => {
    if (!porDibujante[r.dibujante_id]) {
      porDibujante[r.dibujante_id] = { nombre: r.dibujante_nombre, tarifa_actual: r.tarifa_actual, proyectos: [], horas: 0, monotributo: 0, costo: 0, pendientes: 0 };
    }
    const d = porDibujante[r.dibujante_id];
    d.proyectos.push(r);
    d.horas += Number(r.horas_totales);
    d.monotributo += Number(r.monotributo || 0);
    d.costo += Number(r.costo_total);
    d.pendientes += Number(r.horas_pendientes || 0);
  });
  return (
    <div style={{ marginBottom: '28px' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {Object.entries(porDibujante).map(([id, d]) => (
          <div key={id} style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: '10px', overflow: 'hidden' }}>
            <EncabezadoGrupo abierto={abierto(id)} onAlternar={() => alternar(id)} nombre={d.nombre}
              sub={`Tarifa actual: ${fmt(d.tarifa_actual)}/h`} horas={d.horas} costo={d.costo} />
            {abierto(id) && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                <tbody>
                  {d.proyectos.map(p => (
                    <tr key={p.proyecto_id} style={{ borderBottom: '1px solid #e0e0e0' }}>
                      <td style={{ padding: '8px 16px 8px 44px', color: '#666' }}>{p.proyecto_nombre}{marcaPendiente(p.horas_pendientes)}</td>
                      <td style={{ padding: '8px 16px' }}>{Number(p.horas_totales).toFixed(1)} h</td>
                      <td style={{ padding: '8px 16px', fontFamily: 'monospace', fontSize: '12px', color: '#999' }}>× {fmt(tarifaEfectiva(p.costo_horas, p.horas_totales))}/h</td>
                      <td style={{ padding: '8px 16px', textAlign: 'right', fontWeight: 500 }}>{fmt(p.costo_horas)}</td>
                    </tr>
                  ))}
                  {d.monotributo > 0 && (
                    <tr style={{ borderBottom: '1px solid #e0e0e0', background: '#f0f4ff' }}>
                      <td style={{ padding: '8px 16px 8px 44px', color: '#0d47a1', fontWeight: 500 }}>Monotributo</td>
                      <td colSpan={2} style={{ padding: '8px 16px', color: '#666', fontSize: '12px' }}>{d.pendientes > 0 ? <>estimado con el monotributo mensual actual <span style={{ color: '#f57f17' }}>*</span></> : 'parte de las liquidaciones'}</td>
                      <td style={{ padding: '8px 16px', textAlign: 'right', fontWeight: 600, color: '#0d47a1' }}>{fmt(d.monotributo)}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        ))}
        <PieResumen resumen={resumen} />
      </div>
    </div>
  );
}

// Mismo resumen, agrupado por proyecto (renglón = dibujante) o por cliente
// (renglón = proyecto, que a su vez se despliega para ver sus dibujantes)
function TablaAgrupada({ resumen, modo, abierto, alternar, proyAbierto, alternarProy }) {
  if (!resumen.length) return SIN_REGISTROS;
  const porCliente = modo === 'cliente';
  const grupos = {};
  resumen.forEach(r => {
    const clave = claveGrupo(r, modo);
    const g = grupos[clave] ||= {
      nombre: porCliente ? (r.cliente_nombre || 'Sin cliente') : r.proyecto_nombre,
      sub: porCliente ? '' : r.cliente_nombre, items: {}, horas: 0, costo: 0,
    };
    const claveItem = porCliente ? r.proyecto_id : r.dibujante_id;
    const it = g.items[claveItem] ||= {
      etiqueta: porCliente ? r.proyecto_nombre : r.dibujante_nombre,
      horas_totales: 0, costo_horas: 0, monotributo: 0, costo_total: 0, horas_pendientes: 0, filas: [],
    };
    ['horas_totales', 'costo_horas', 'monotributo', 'costo_total', 'horas_pendientes'].forEach(k => { it[k] += Number(r[k] || 0); });
    it.filas.push(r);
    g.horas += Number(r.horas_totales);
    g.costo += Number(r.costo_total);
  });
  const alfa = (a, b) => String(a).localeCompare(String(b), 'es');
  const lista = Object.entries(grupos).sort(([, a], [, b]) => alfa(a.nombre, b.nombre));
  const celda = { padding: '8px 16px' };
  const celdasMonto = (r) => (
    <>
      <td style={{ ...celda, fontSize: '12px', color: '#0d47a1' }}>{Number(r.monotributo) > 0 ? `+ monotributo ${fmt(r.monotributo)}` : ''}</td>
      <td style={{ ...celda, textAlign: 'right', fontWeight: 500 }}>{fmt(r.costo_total)}</td>
    </>
  );
  return (
    <div style={{ marginBottom: '28px' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {lista.map(([id, g]) => (
          <div key={id} style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: '10px', overflow: 'hidden' }}>
            <EncabezadoGrupo abierto={abierto(id)} onAlternar={() => alternar(id)} nombre={g.nombre} sub={g.sub} horas={g.horas} costo={g.costo} />
            {abierto(id) && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                <tbody>
                  {Object.entries(g.items).sort(([, a], [, b]) => alfa(a.etiqueta, b.etiqueta)).map(([k, r]) => {
                    const claveProy = `${id}-${k}`;
                    const ver = porCliente && proyAbierto(claveProy);
                    return [
                      <tr key={k} onClick={porCliente ? () => alternarProy(claveProy) : undefined}
                        style={{ borderBottom: '1px solid #e0e0e0', cursor: porCliente ? 'pointer' : 'default' }}>
                        <td style={{ ...celda, paddingLeft: '44px', color: '#666' }}>
                          {porCliente && <span style={{ marginLeft: '-20px', marginRight: '6px' }}><Flecha abierta={ver} /></span>}
                          {r.etiqueta}{marcaPendiente(r.horas_pendientes)}
                        </td>
                        <td style={celda}>{r.horas_totales.toFixed(1)} h</td>
                        <td style={{ ...celda, fontFamily: 'monospace', fontSize: '12px', color: '#999' }}>
                          {porCliente
                            ? `${r.filas.length} dibujante${r.filas.length !== 1 ? 's' : ''}`
                            : `× ${fmt(tarifaEfectiva(r.costo_horas, r.horas_totales))}/h`}
                        </td>
                        {celdasMonto(r)}
                      </tr>,
                      ...(ver ? r.filas.slice().sort((a, b) => alfa(a.dibujante_nombre, b.dibujante_nombre)).map(f => (
                        <tr key={`${k}-${f.dibujante_id}`} style={{ borderBottom: '1px solid #f0f0f0', background: '#fcfcfd', fontSize: '12px' }}>
                          <td style={{ ...celda, paddingLeft: '68px', color: '#888' }}>{f.dibujante_nombre}{marcaPendiente(f.horas_pendientes)}</td>
                          <td style={{ ...celda, color: '#555' }}>{Number(f.horas_totales).toFixed(1)} h</td>
                          <td style={{ ...celda, fontFamily: 'monospace', fontSize: '11px', color: '#999' }}>× {fmt(tarifaEfectiva(f.costo_horas, f.horas_totales))}/h</td>
                          <td style={{ ...celda, fontSize: '11px', color: '#0d47a1' }}>{Number(f.monotributo) > 0 ? `+ monotributo ${fmt(f.monotributo)}` : ''}</td>
                          <td style={{ ...celda, textAlign: 'right', color: '#555' }}>{fmt(f.costo_total)}</td>
                        </tr>
                      )) : []),
                    ];
                  })}
                </tbody>
              </table>
            )}
          </div>
        ))}
        <PieResumen resumen={resumen} />
      </div>
    </div>
  );
}

// Destinatario con el nombre del dibujante (sin importar mayúsculas ni acentos)
const normalizarNombre = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// Liquidar: se toca el dibujante y se confirma ahí mismo. El destinatario se elige solo
// (el que tiene su nombre; si no existe, se crea al confirmar).
function PanelLiquidacion({ pendientes, socios, destinatarios, onLiquidar, cargando }) {
  const [seleccion, setSeleccion] = useState(null);
  const [pagado_por_estudio, setPagadoPorEstudio] = useState(true);
  const [socio_id, setSocioId] = useState('');
  const [destinatario_id, setDestinatarioId] = useState('');
  const [cambiarDest, setCambiarDest] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');

  const elegir = (p) => {
    if (seleccion === p) { setSeleccion(null); return; }
    const d = destinatarios.find(x => normalizarNombre(x.nombre) === normalizarNombre(p.dibujante_nombre));
    setSeleccion(p); setDestinatarioId(d ? String(d.id) : ''); setCambiarDest(false); setError('');
  };

  const handleLiquidar = async () => {
    if (!pagado_por_estudio && !socio_id) { setError('Elegí el socio que pagó'); return; }
    setGuardando(true);
    setError('');
    try {
      await onLiquidar({
        dibujante_id: seleccion.dibujante_id,
        mes: seleccion.numero_mes,
        anio: seleccion.anio,
        destinatario_id: destinatario_id || null,
        pagado_por_estudio,
        socio_id: pagado_por_estudio ? null : socio_id,
      });
      setSeleccion(null);
    } catch (err) { setError(err.message); }
    finally { setGuardando(false); }
  };

  if (cargando) return <p style={{ color: '#666', fontSize: '14px' }}>Cargando…</p>;

  if (!pendientes.length) {
    return (
      <div style={{ background: '#e8f5e9', borderRadius: '12px', padding: '20px 24px', display: 'flex', alignItems: 'center', gap: '12px' }}>
        <span style={{ fontSize: '24px' }}>✓</span>
        <div>
          <p style={{ margin: 0, fontWeight: 500, color: '#1b5e20' }}>¡Todo liquidado!</p>
          <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#2e7d32' }}>No hay horas pendientes de pago.</p>
        </div>
      </div>
    );
  }

  const destElegido = destinatarios.find(d => String(d.id) === String(destinatario_id));

  return (
    <div>
      <p style={{ fontWeight: 500, fontSize: '15px', margin: '0 0 4px' }}>Horas pendientes de liquidación:</p>
      <p style={{ fontSize: '12px', color: '#888', margin: '0 0 12px' }}>Tocá un dibujante para liquidarlo.</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '24px' }}>
        {pendientes.map((p, i) => {
          const activo = seleccion === p;
          const total = Number(p.monto_total) + Number(p.monotributo || 0);
          return (
            <div key={i} style={{ border: `1px solid ${activo ? '#1a2744' : '#e0e0e0'}`, borderRadius: '10px', overflow: 'hidden', background: '#fff' }}>
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                background: activo ? '#e3f2fd' : '#fff', padding: '12px 16px', cursor: 'pointer', flexWrap: 'wrap', gap: '12px',
              }} onClick={() => elegir(p)}>
                <div style={{ display: 'flex', gap: '16px', alignItems: 'center' }}>
                  <span style={{ fontWeight: 500 }}>{p.dibujante_nombre}</span>
                  <span style={{ background: '#f0f0f0', borderRadius: '20px', padding: '2px 10px', fontSize: '12px', color: '#666' }}>
                    {MESES[Number(p.numero_mes) - 1]} {p.anio}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '20px', fontSize: '14px', alignItems: 'center' }}>
                  <span>{Number(p.horas_totales).toFixed(1)} h</span>
                  {Number(p.monotributo) > 0 && (
                    <span style={{ fontSize: '12px', color: '#666' }}>+ Mono: {fmt(p.monotributo)}</span>
                  )}
                  <span style={{ fontWeight: 700, color: '#b71c1c' }}>{fmt(total)}</span>
                </div>
              </div>

              {activo && (
                <div style={{ borderTop: '1px solid #e0e0e0', background: '#f8f9fa', padding: '12px 16px', display: 'flex', flexWrap: 'wrap', gap: '14px 24px', alignItems: 'center', fontSize: '13px' }}>
                  <span>
                    Horas <strong>{fmt(p.monto_total)}</strong>
                    {Number(p.monotributo) > 0 && <> + monotributo <strong>{fmt(p.monotributo)}</strong></>}
                  </span>
                  <span style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                    Destinatario:
                    {cambiarDest ? (
                      <Select value={destinatario_id} onChange={e => setDestinatarioId(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: '13px' }}>
                        <option value="">{p.dibujante_nombre} (crear)</option>
                        {destinatarios.map(d => <option key={d.id} value={d.id}>{d.nombre}</option>)}
                      </Select>
                    ) : (
                      <>
                        <strong>{destElegido ? destElegido.nombre : p.dibujante_nombre}</strong>
                        {!destElegido && <span style={{ color: '#888' }}>(se crea al confirmar)</span>}
                        <button type="button" onClick={() => setCambiarDest(true)} style={{ border: 'none', background: 'none', color: '#1565c0', cursor: 'pointer', fontSize: '12px', padding: 0 }}>cambiar</button>
                      </>
                    )}
                  </span>
                  <span style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
                    Pagó:
                    <label style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                      <input type="radio" name="pagador_liq" checked={pagado_por_estudio} onChange={() => setPagadoPorEstudio(true)} /> El estudio
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                      <input type="radio" name="pagador_liq" checked={!pagado_por_estudio} onChange={() => setPagadoPorEstudio(false)} /> Un socio
                    </label>
                    {!pagado_por_estudio && (
                      <Select value={socio_id} onChange={e => setSocioId(e.target.value)} style={{ width: 'auto', padding: '4px 8px', fontSize: '13px' }}>
                        <option value="">¿Quién?</option>
                        {socios.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
                      </Select>
                    )}
                  </span>
                  <span style={{ marginLeft: 'auto', display: 'flex', gap: '8px', alignItems: 'center' }}>
                    {error && <span style={{ color: '#b91c1c' }}>{error}</span>}
                    <Boton variante="secundario" style={{ padding: '6px 12px', fontSize: '13px' }} onClick={() => setSeleccion(null)}>Cancelar</Boton>
                    <Boton style={{ padding: '6px 14px', fontSize: '13px' }} onClick={handleLiquidar} disabled={guardando}>
                      {guardando ? 'Procesando…' : `✓ Liquidar ${fmt(total)}`}
                    </Boton>
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function Horas() {
  const [horas,      setHoras]      = useState([]);
  const [resumen,    setResumen]    = useState([]);
  const [pendientes, setPendientes] = useState([]);
  const [dibujantes, setDibujantes] = useState([]);
  const [proyectos,  setProyectos]  = useState([]);
  const [socios,     setSocios]     = useState([]);
  const [destinatarios, setDestinatarios] = useState([]);
  const [cargando,   setCargando]   = useState(true);
  const [cargandoPendientes, setCargandoPendientes] = useState(true);
  const [error,      setError]      = useState(null);

  const [modoFecha, setModoFecha] = useState('rango');
  const hoy = new Date();
  const [mesSeleccionado, setMesSeleccionado] = useState(
    `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`
  );
  const [filtros, setFiltros] = useState({ desde: '', hasta: '' });
  // Varios dibujantes y proyectos a la vez (Set vacío = todos), como en Movimientos
  const [dibujantesSel, setDibujantesSel] = useState(() => new Set());
  const [proyectosSel, setProyectosSel] = useState(() => new Set());
  const [vista, setVista] = useState('resumen');
  // Detalle de los grupos (Por dibujante / proyecto / cliente): visible u oculto para todos
  const [detalle, setDetalle] = useState(true);
  // Cada grupo (y cada proyecto, en Por cliente) se puede abrir o cerrar por separado
  const [grupoAbierto, alternarGrupo] = useDesplegables(detalle, vista);
  const [proyAbierto, alternarProy] = useDesplegables(false, `${vista}-${detalle}`);

  const filtrosEfectivos = (() => {
    const base = {
      ...filtros,
      dibujante_ids: [...dibujantesSel].join(','),
      proyecto_ids: [...proyectosSel].join(','),
    };
    if (modoFecha === 'mes' && mesSeleccionado) {
      const [anio, mes] = mesSeleccionado.split('-').map(Number);
      const desde = `${anio}-${String(mes).padStart(2, '0')}-01`;
      const ultimoDia = new Date(anio, mes, 0).getDate();
      const hasta = `${anio}-${String(mes).padStart(2, '0')}-${String(ultimoDia).padStart(2, '0')}`;
      return { ...base, desde, hasta };
    }
    return base;
  })();

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      Object.entries(filtrosEfectivos).forEach(([k, v]) => { if (v) params.set(k, v); });
      // La liquidación es por dibujante y mes completo: pendientes no se filtra por proyecto
      const pendientesParams = new URLSearchParams(params);
      pendientesParams.delete('proyecto_ids');
      const [h, r, d, p, s, dest, pend] = await Promise.all([
        get(`/horas?${params}`),
        get(`/horas/resumen?${params}`),
        get('/dibujantes'),
        get('/proyectos'),
        get('/socios'),
        get('/destinatarios'),
        get(`/horas/pendientes?${pendientesParams}`),
      ]);
      setHoras(h); setResumen(r); setDibujantes(d); setProyectos(p);
      setSocios(s); setDestinatarios(dest); setPendientes(pend);
    } catch (err) { setError(err.message); }
    finally { setCargando(false); setCargandoPendientes(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(filtrosEfectivos)]);

  useEffect(() => { cargar(); }, [cargar]);

  const handleLiquidar = async (datos) => {
    await post('/horas/liquidar', datos);
    await cargar();
  };

  const setF = (k) => (e) => setFiltros(p => ({ ...p, [k]: e.target.value }));

  const limpiarFiltros = () => {
    setFiltros({ desde: '', hasta: '' });
    setDibujantesSel(new Set());
    setProyectosSel(new Set());
    setModoFecha('rango');
  };

  // Orden de la vista Detalle: lo maneja esta pantalla para que el PDF salga igual
  const [ordenDetalle, setOrdenDetalle] = useState(null);
  const ordenarDetalle = (campo) => setOrdenDetalle(o => {
    const def = ORDEN_DETALLE.find(d => d.campo === campo);
    return o?.campo === campo
      ? { campo, dir: o.dir === 'asc' ? 'desc' : 'asc' }
      : { campo, dir: (def?.tipo || 'texto') === 'texto' ? 'asc' : 'desc' };
  });
  const horasOrdenadas = (() => {
    const def = ordenDetalle && ORDEN_DETALLE.find(d => d.campo === ordenDetalle.campo);
    if (!def) return horas;
    const valor = def.valor || ((f) => f[def.campo]);
    return [...horas].sort((a, b) => compararValores(valor(a), valor(b), def.tipo, ordenDetalle.dir));
  })();
  // Las liquidaciones que se ven en la pestaña Liquidaciones (con su filtro de alertas)
  const liquidacionesVisibles = useRef([]);

  // Texto de los filtros elegidos, para el encabezado de los PDF armados desde la pantalla
  const lineasFiltro = () => {
    const nombres = (sel, lista, todos, uno, varios) => {
      if (!sel.size) return todos;
      const n = lista.filter(x => sel.has(x.id) || sel.has(String(x.id))).map(x => x.nombre);
      return `${n.length === 1 ? uno : varios}: ${n.join(', ')}`;
    };
    const { desde, hasta } = filtrosEfectivos;
    const periodo = desde && hasta ? `Del ${fmtF(desde)} al ${fmtF(hasta)}`
      : desde ? `Desde el ${fmtF(desde)}` : hasta ? `Hasta el ${fmtF(hasta)}` : 'Todas las fechas';
    return [
      periodo,
      nombres(dibujantesSel, dibujantes, 'Todos los dibujantes', 'Dibujante', 'Dibujantes'),
      nombres(proyectosSel, proyectos, 'Todos los proyectos', 'Proyecto', 'Proyectos'),
    ];
  };
  const horasTxt = (n) => `${Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} h`;

  // PDF de las vistas con tabla (Detalle, Liquidar, Liquidaciones): se arma con lo que hay en pantalla
  const pdfDeTabla = async () => {
    let spec;
    if (vista === 'detalle') {
      spec = {
        titulo: 'Horas trabajadas — Detalle', archivo: 'horas_detalle', apaisado: true, lineas: lineasFiltro(),
        columnas: [
          { titulo: 'Fecha', ancho: 7 }, { titulo: 'Dibujante', ancho: 12 }, { titulo: 'Proyecto', ancho: 16 },
          { titulo: 'Horas', ancho: 6, alinear: 'derecha' }, { titulo: 'Tarifa', ancho: 10, alinear: 'derecha' },
          { titulo: 'Costo', ancho: 12, alinear: 'derecha' }, { titulo: 'Estado', ancho: 8 }, { titulo: 'Descripción', ancho: 29 },
        ],
        filas: horasOrdenadas.map(h => [
          fmtF(h.fecha), h.dibujante_nombre, h.proyecto_nombre, horasTxt(h.horas), `${fmt(h.tarifa_aplicada)}/h`,
          Number(h.monotributo) > 0 ? `${fmt(h.costo_total)}\nincl. mono ${fmt(h.monotributo)}` : fmt(h.costo_total),
          h.liquidada ? 'Liquidada' : 'Pendiente', h.descripcion_tarea || '—',
        ]),
        total: [`Total (${horas.length})`, '', '', horasTxt(totDetalle.horas), '', fmt(totDetalle.costo), '', ''],
      };
    } else if (vista === 'liquidar') {
      const totalH = pendientes.reduce((a, p) => a + Number(p.horas_totales), 0);
      const totalM = pendientes.reduce((a, p) => a + Number(p.monto_total), 0);
      const totalMono = pendientes.reduce((a, p) => a + Number(p.monotributo || 0), 0);
      spec = {
        titulo: 'Horas pendientes de liquidación', archivo: 'horas_pendientes', lineas: lineasFiltro().filter((_, i) => i !== 2),
        columnas: [
          { titulo: 'Dibujante', ancho: 22 }, { titulo: 'Período', ancho: 16 }, { titulo: 'Horas', ancho: 10, alinear: 'derecha' },
          { titulo: 'Horas × tarifa', ancho: 16, alinear: 'derecha' }, { titulo: 'Monotributo', ancho: 14, alinear: 'derecha' },
          { titulo: 'Total', ancho: 16, alinear: 'derecha' },
        ],
        filas: pendientes.map(p => [
          p.dibujante_nombre, `${MESES[Number(p.numero_mes) - 1]} ${p.anio}`, horasTxt(p.horas_totales),
          fmt(p.monto_total), Number(p.monotributo) > 0 ? fmt(p.monotributo) : '—', fmt(Number(p.monto_total) + Number(p.monotributo || 0)),
        ]),
        total: ['Total a liquidar', '', horasTxt(totalH), fmt(totalM), fmt(totalMono), fmt(totalM + totalMono)],
      };
    } else {
      const lista = liquidacionesVisibles.current || [];
      const tot = (k) => lista.reduce((a, l) => a + Number(l[k] || 0), 0);
      spec = {
        titulo: 'Liquidaciones de dibujantes', archivo: 'liquidaciones', apaisado: true, lineas: lineasFiltro().filter((_, i) => i !== 2),
        columnas: [
          { titulo: 'Período', ancho: 11 }, { titulo: 'Dibujante', ancho: 15 }, { titulo: 'Horas', ancho: 7, alinear: 'derecha' },
          { titulo: 'Tarifa', ancho: 11, alinear: 'derecha' }, { titulo: 'Monotributo', ancho: 11, alinear: 'derecha' },
          { titulo: 'Total', ancho: 12, alinear: 'derecha' }, { titulo: 'Liquidada', ancho: 9 }, { titulo: 'Transferencia', ancho: 24 },
        ],
        filas: lista.map(l => [
          `${MESES[l.mes - 1]} ${l.anio}`, l.dibujante, horasTxt(l.horas_totales), `${fmt(l.tarifa)}/h`,
          l.monotributo ? fmt(l.monotributo) : '—', fmt(l.monto_total), fmtF(l.fecha_liquidacion),
          l.pago
            ? `${fmt(l.pago.importe)} · ${fmtF(l.pago.fecha)} · ${Math.round(l.pago.importe * 100) === Math.round(l.monto_total * 100) ? 'coincide' : `dif. ${fmt(l.monto_total - l.pago.importe)}`}`
            : 'sin vincular',
        ]),
        total: [`Total (${lista.length})`, '', horasTxt(tot('horas_totales')), '', fmt(tot('monotributo')), fmt(tot('monto_total')), '', ''],
      };
    }
    try { await descargarPost('/horas/exportar/tabla', spec, `${spec.archivo}.pdf`); }
    catch (err) { setError(err.message); }
  };

  const exportar = (formato) => {
    if (formato === 'pdf' && ['detalle', 'liquidar', 'liquidaciones'].includes(vista)) return pdfDeTabla();
    const params = new URLSearchParams();
    Object.entries(filtrosEfectivos).forEach(([k, v]) => { if (v) params.set(k, v); });
    // En las vistas "Por proyecto" y "Por cliente" se exporta agrupado igual
    if (vista === 'proyecto' || vista === 'cliente') params.set('agrupar', vista);
    // El PDF sale igual a la pantalla: qué grupos están abiertos y, en Por cliente,
    // qué proyectos muestran sus dibujantes.
    if (['resumen', 'proyecto', 'cliente'].includes(vista)) {
      const modo = vista === 'resumen' ? 'dibujante' : vista;
      const claves = [...new Set(resumen.map(r => claveGrupo(r, modo)))];
      params.set('abiertos', claves.filter(grupoAbierto).join(','));
      if (vista === 'cliente') {
        const proy = [...new Set(resumen.map(r => `${claveGrupo(r, 'cliente')}-${r.proyecto_id}`))];
        params.set('proy', proy.filter(proyAbierto).join(','));
      }
    }
    const token = getAccessToken();
    if (token) params.set('token', token);
    window.open(`${BASE}/horas/exportar/${formato}?${params}`, '_blank');
  };

  const hayFiltrosActivos = dibujantesSel.size > 0 || proyectosSel.size > 0 || filtros.desde || filtros.hasta || modoFecha === 'mes';
  const totDetalle = {
    horas: horas.reduce((s, h) => s + Number(h.horas || 0), 0),
    costo: horas.reduce((s, h) => s + Number(h.costo_total || 0), 0),
  };

  return (
    <div style={{ padding: '32px', maxWidth: '1200px' }}>
      <EncabezadoSeccion
        titulo="Horas trabajadas"
        subtitulo="Vista completa con costos por dibujante y proyecto"
        accion={
          <div style={{ display: 'flex', gap: '8px' }}>
            <Boton variante="secundario" onClick={() => exportar('excel')}>⬇ Excel</Boton>
            <Boton variante="secundario" onClick={() => exportar('pdf')}>⬇ PDF</Boton>
          </div>
        }
      />
      <TarjetasHoras resumen={resumen} />

      <div style={{ display: 'flex', gap: '12px', marginBottom: '20px', flexWrap: 'wrap', alignItems: 'center' }}>
        <SelectorDibujantes dibujantes={dibujantes} seleccion={dibujantesSel} onCambiar={setDibujantesSel} />
        <SelectorProyectos proyectos={proyectos} seleccion={proyectosSel} onCambiar={setProyectosSel} incluirSinProyecto={false} />

        <div style={{ display: 'flex', gap: '4px', background: '#f0f0f0', borderRadius: '8px', padding: '3px' }}>
          {[{ id: 'rango', label: 'Fecha exacta' }, { id: 'mes', label: 'Por mes' }].map(opt => (
            <button key={opt.id} onClick={() => setModoFecha(opt.id)} style={{
              padding: '5px 10px', fontSize: '12px', borderRadius: '6px', border: 'none',
              background: modoFecha === opt.id ? '#fff' : 'transparent',
              boxShadow: modoFecha === opt.id ? '0 1px 2px rgba(0,0,0,0.1)' : 'none',
              cursor: 'pointer', fontFamily: 'inherit', color: modoFecha === opt.id ? AZUL : '#666',
              fontWeight: modoFecha === opt.id ? 600 : 400,
            }}>
              {opt.label}
            </button>
          ))}
        </div>

        {modoFecha === 'rango' ? (
          <>
            <Input type="date" value={filtros.desde} onChange={setF('desde')} style={{ width: 'auto' }} title="Desde" />
            <Input type="date" value={filtros.hasta} onChange={setF('hasta')} style={{ width: 'auto' }} title="Hasta" />
          </>
        ) : (
          <Input type="month" value={mesSeleccionado} onChange={e => setMesSeleccionado(e.target.value)} style={{ width: 'auto' }} />
        )}

        {hayFiltrosActivos && (
          <Boton variante="texto" onClick={limpiarFiltros}>Limpiar</Boton>
        )}

        <div style={{ marginLeft: 'auto', display: 'flex', gap: '4px', alignItems: 'center' }}>
          {['resumen', 'proyecto', 'cliente'].includes(vista) && (
            <button onClick={() => setDetalle(d => !d)} title={detalle ? 'Ocultar el detalle de todos los grupos' : 'Mostrar el detalle de todos los grupos'} style={{
              padding: '6px 12px', fontSize: '13px', borderRadius: '20px', border: '1px dashed #b0b0b0',
              background: 'transparent', color: '#555', cursor: 'pointer', fontFamily: 'inherit', marginRight: '8px',
            }}>
              {detalle ? '▾ Ocultar detalle' : '▸ Mostrar detalle'}
            </button>
          )}
          {['resumen', 'proyecto', 'cliente', 'detalle', 'liquidar', 'liquidaciones'].map(v => (
            <button key={v} onClick={() => setVista(v)} style={{
              padding: '6px 14px', fontSize: '13px', borderRadius: '20px', border: '1px solid',
              borderColor: vista === v ? AZUL : '#d0d0d0',
              background:  vista === v ? AZUL : 'transparent',
              color:       vista === v ? 'white' : '#666',
              cursor: 'pointer', fontFamily: 'inherit',
            }}>
              {v === 'detalle' ? 'Detalle' : v === 'resumen' ? 'Por dibujante' : v === 'proyecto' ? 'Por proyecto' : v === 'cliente' ? 'Por cliente' : v === 'liquidaciones' ? '📒 Liquidaciones' : `💰 Liquidar (${pendientes.length})`}
            </button>
          ))}
        </div>
      </div>

      {error && <AlertaError mensaje={error} />}

      {vista === 'liquidaciones' ? <LiquidacionesDibujantes filtros={filtrosEfectivos} refVisibles={liquidacionesVisibles} />
      : cargando ? <p style={{ color: '#666', fontSize: '14px' }}>Cargando…</p>
      : vista === 'resumen' ? <TablaResumen resumen={resumen} abierto={grupoAbierto} alternar={alternarGrupo} />
      : vista === 'proyecto' || vista === 'cliente' ? (
        <TablaAgrupada resumen={resumen} modo={vista} abierto={grupoAbierto} alternar={alternarGrupo}
          proyAbierto={proyAbierto} alternarProy={alternarProy} />
      )
      : vista === 'liquidar' ? (
        <div style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: '12px', padding: '24px' }}>
          <PanelLiquidacion
            pendientes={pendientes}
            socios={socios}
            destinatarios={destinatarios}
            onLiquidar={handleLiquidar}
            cargando={cargandoPendientes}
          />
        </div>
      ) : (
        <div style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: '12px', overflow: 'hidden' }}>
          <Tabla
            columnas={['Fecha', 'Dibujante', 'Proyecto', 'Horas', 'Tarifa', 'Costo', 'Estado', 'Descripción']}
            ordenable={ORDEN_DETALLE}
            orden={ordenDetalle}
            onOrdenar={ordenarDetalle}
            datos={horasOrdenadas}
            vacio="No hay registros de horas para los filtros seleccionados."
            renderFila={(h) => (
              <Fila key={h.id}>
                <Celda style={{ whiteSpace: 'nowrap', color: '#666', fontSize: '13px' }}>{fmtF(h.fecha)}</Celda>
                <Celda style={{ fontWeight: 500 }}>{h.dibujante_nombre}</Celda>
                <Celda style={{ color: '#666', fontSize: '13px' }}>{h.proyecto_nombre}</Celda>
                <Celda align="center" style={{ fontWeight: 600, color: AZUL }}>{Number(h.horas).toFixed(1)} h</Celda>
                <Celda style={{ fontFamily: 'monospace', fontSize: '12px', color: '#999' }}>{fmt(h.tarifa_aplicada)}/h</Celda>
                <Celda style={{ fontWeight: 600, color: '#b71c1c', whiteSpace: 'nowrap' }}>
                  {fmt(h.costo_total)}
                  {Number(h.monotributo) > 0 && (
                    <span style={{ display: 'block', fontWeight: 400, fontSize: '11px', color: '#0d47a1' }}>incl. mono {fmt(h.monotributo)}</span>
                  )}
                </Celda>
                <Celda>
                  <span style={{
                    display: 'inline-block', padding: '2px 10px', borderRadius: '20px',
                    fontSize: '12px', fontWeight: 500,
                    background: h.liquidada ? '#e8f5e9' : '#fff8e1',
                    color: h.liquidada ? '#1b5e20' : '#f57f17',
                  }}>
                    {h.liquidada ? 'Liquidada' : 'Pendiente'}
                  </span>
                </Celda>
                <Celda style={{ color: '#666', fontSize: '13px', maxWidth: '280px' }}>
                  <span style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {h.descripcion_tarea || '—'}
                  </span>
                </Celda>
              </Fila>
            )}
          />
          {horas.length > 0 && (
            <div style={{ padding: '12px' }}>
              <BarraTotal horas={totDetalle.horas} costo={totDetalle.costo}
                etiqueta={`Total de lo filtrado (${horas.length} registro${horas.length !== 1 ? 's' : ''})`} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
