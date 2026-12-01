import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useRendiciones } from '../../hooks/useRendiciones';
import { get, getAccessToken } from '../../lib/api';
import {
  EncabezadoSeccion, Boton, Tabla, Fila, Celda,
  Modal, Campo, Input, Select, AlertaError, Buscador,
} from '../../components/ui';
import ModalMoverRendiciones, { deshacerMovimiento } from './ModalMoverRendiciones';

const AZUL = '#1a2744';
const TIPOS_HONORARIOS = ['RHDT', 'RHP'];

export const fmt = (n, moneda = 'ARS') =>
  moneda === 'USD'
    ? `U$S ${Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : `$ ${Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtF = (f) => {
  if (!f) return '—';
  const fecha = typeof f === 'string' ? f.split('T')[0] : f;
  const d = new Date(fecha + 'T00:00:00');
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('es-AR');
};

const ESTADO_COLORES = {
  borrador: { bg: '#fff8e1', color: '#f57f17', label: 'Borrador' },
  cerrada:  { bg: '#e8f5e9', color: '#1b5e20', label: 'Cerrada' },
  enviada:  { bg: '#e3f2fd', color: '#0d47a1', label: 'Enviada' },
};

export function BadgeEstado({ estado }) {
  const cfg = ESTADO_COLORES[estado] || { bg: '#f5f5f5', color: '#333', label: estado };
  return (
    <span style={{ display: 'inline-block', padding: '2px 10px', borderRadius: '20px', fontSize: '12px', fontWeight: 500, background: cfg.bg, color: cfg.color }}>
      {cfg.label}
    </span>
  );
}

// `proyectoFijo` (opcional): crea la rendición para ese proyecto sin mostrar el selector
// (se usa desde la pestaña Rendiciones del seguimiento de un proyecto).
export function FormNuevaRendicion({ proyectos = [], proyectoFijo, onGuardar, onCancelar, guardando, obtenerSiguienteNumero }) {
  const [form, setForm] = useState({
    proyecto_id: proyectoFijo ? String(proyectoFijo.id) : '',
    prefijo: '',
    tipo: 'RO',
    tipoPersonalizado: '',
    fecha: new Date().toISOString().split('T')[0],
    notas: '',
  });
  const [siguienteNumero, setSiguienteNumero] = useState(null);
  const [errores, setErrores] = useState({});
  const set = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.value }));

  const tipoBase = form.tipo === 'otro' ? form.tipoPersonalizado.trim().toUpperCase() : form.tipo;
  const tipoFinal = form.prefijo.trim() ? `${form.prefijo.trim().toUpperCase()}-${tipoBase}` : tipoBase;
  const esHonorarios = TIPOS_HONORARIOS.includes(tipoBase);

  useEffect(() => {
    if (form.proyecto_id && tipoFinal) {
      obtenerSiguienteNumero(form.proyecto_id, tipoFinal).then(setSiguienteNumero).catch(() => setSiguienteNumero(null));
    } else {
      setSiguienteNumero(null);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.proyecto_id, tipoFinal]);

  const validar = () => {
    const errs = {};
    if (!form.proyecto_id) errs.proyecto_id = 'Seleccioná un proyecto';
    if (!tipoBase) errs.tipo = 'Indicá el tipo de rendición';
    if (!form.fecha) errs.fecha = 'La fecha es obligatoria';
    setErrores(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!validar()) return;
    onGuardar({ proyecto_id: form.proyecto_id, tipo: tipoFinal, fecha: form.fecha, notas: form.notas, es_honorarios: esHonorarios });
  };

  return (
    <form onSubmit={handleSubmit} noValidate>
      {proyectoFijo ? (
        <p style={{ margin: '0 0 14px', fontSize: '14px' }}>
          Proyecto: <strong>{proyectoFijo.nombre}</strong>{proyectoFijo.cliente_nombre && <span style={{ color: '#666' }}> · {proyectoFijo.cliente_nombre}</span>}
        </p>
      ) : (
        <Campo label="Proyecto / Obra *" error={errores.proyecto_id}>
          <Select value={form.proyecto_id} onChange={set('proyecto_id')}>
            <option value="">Seleccioná un proyecto…</option>
            {proyectos.map(p => <option key={p.id} value={p.id}>{p.cliente_nombre} - {p.nombre}</option>)}
          </Select>
        </Campo>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '16px' }}>
        <Campo label="Prefijo (opcional)">
          <Input value={form.prefijo} onChange={set('prefijo')} placeholder="Ej: T, CDI" />
        </Campo>
        <Campo label="Tipo de rendición *" error={errores.tipo}>
          <Select value={form.tipo} onChange={set('tipo')}>
            <option value="RO">RO — Obra</option>
            <option value="RH">RH — Honorarios</option>
            <option value="RHDT">RHDT — Honorarios DT</option>
            <option value="RHP">RHP — Honorarios de Proyecto</option>
            <option value="RV">RV — Viáticos</option>
            <option value="RE">RE — Especialistas</option>
            <option value="otro">Otro…</option>
          </Select>
        </Campo>
      </div>
      {form.tipo === 'otro' && (
        <Campo label="Especificar tipo">
          <Input value={form.tipoPersonalizado} onChange={set('tipoPersonalizado')} placeholder="Ej: RM" />
        </Campo>
      )}
      {esHonorarios && (
        <div style={{ background: '#f0f4ff', border: '1px solid #c7d2fe', borderRadius: '8px', padding: '10px 14px', marginBottom: '16px', fontSize: '13px', color: '#1a2744' }}>
          Esta rendición usará la vista de <strong>Honorarios</strong> — podrás vincular rendiciones base y distribuir por socios.
        </div>
      )}
      {siguienteNumero !== null && tipoFinal && (
        <div style={{ background: '#f0f4ff', border: '1px solid #c7d2fe', borderRadius: '8px', padding: '10px 14px', marginBottom: '16px', fontSize: '13px', color: '#1a2744' }}>
          Esta será la rendición <strong>{tipoFinal}{siguienteNumero}</strong> para este proyecto.
        </div>
      )}
      <Campo label="Fecha *" error={errores.fecha}>
        <Input type="date" value={form.fecha} onChange={set('fecha')} />
      </Campo>
      <Campo label="Notas (opcional)">
        <Input value={form.notas} onChange={set('notas')} placeholder="Notas internas…" />
      </Campo>
      <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', marginTop: '8px' }}>
        <Boton type="button" variante="secundario" onClick={onCancelar}>Cancelar</Boton>
        <Boton type="submit" disabled={guardando}>{guardando ? 'Creando…' : 'Crear rendición'}</Boton>
      </div>
    </form>
  );
}

function useEstadoRecordado(clave, inicial) {
  const [valor, setValor] = useState(() => {
    try {
      const guardado = sessionStorage.getItem(clave);
      return guardado != null ? JSON.parse(guardado) : inicial;
    } catch { return inicial; }
  });
  useEffect(() => {
    try { sessionStorage.setItem(clave, JSON.stringify(valor)); } catch { /* sin almacenamiento */ }
  }, [clave, valor]);
  return [valor, setValor];
}

export default function Rendiciones() {
  const navigate = useNavigate();
  // Los filtros se recuerdan mientras la pestaña esté abierta: al entrar a una
  // rendición y volver, la lista queda como estaba.
  const [filtros, setFiltros] = useEstadoRecordado('rendiciones.filtros', { proyecto_id: '' });
  const [buscar, setBuscar] = useEstadoRecordado('rendiciones.buscar', '');
  const [filtroPrefijo, setFiltroPrefijo] = useEstadoRecordado('rendiciones.prefijo', '');
  const [filtroTipo, setFiltroTipo] = useEstadoRecordado('rendiciones.tipo', '');
  const [orden, setOrden] = useEstadoRecordado('rendiciones.orden', { campo: 'fecha', dir: 'desc' });
  const [totales, setTotales] = useState([]);
  const [proyectos, setProyectos] = useState([]);
  const [modal, setModal] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [errorAccion, setErrorAccion] = useState('');

  useEffect(() => {
    get('/proyectos').then(setProyectos).catch(() => {});
  }, []);

  const { rendiciones, cargando, error, crear, eliminar, obtenerSiguienteNumero, cargar } = useRendiciones(filtros);
  // Rendiciones tildadas para pasarlas a otro proyecto
  const [elegidas, setElegidas] = useState([]);
  const [aviso, setAviso] = useState('');
  const [ultimoMovimiento, setUltimoMovimiento] = useState(null);
  const deshacer = async () => {
    try {
      await deshacerMovimiento(ultimoMovimiento);
      setAviso(`Deshecho: ${ultimoMovimiento.rendiciones.map(x => `${x.antes}`).join(', ')} ${ultimoMovimiento.rendiciones.length > 1 ? 'volvieron' : 'volvió'} a ${[...new Set(ultimoMovimiento.rendiciones.map(x => x.proyecto_origen))].join(', ')}.`);
      setUltimoMovimiento(null);
      await cargar();
    } catch (err) { setAviso(`No se pudo deshacer: ${err.message}`); }
  };
  const alternar = (id) => setElegidas(e => e.includes(id) ? e.filter(x => x !== id) : [...e, id]);
  const BASE = import.meta.env.VITE_API_URL || 'http://localhost:4000/api';
  const prefijosDisponibles = useMemo(() => [...new Set(
    rendiciones.map(r => r.tipo.includes('-') ? r.tipo.split('-')[0] : null).filter(Boolean)
  )].sort(), [rendiciones]);

  const rendicionesFiltradas = useMemo(() => rendiciones
    .filter(r => {
      if (buscar && !r.proyecto_nombre?.toLowerCase().includes(buscar.toLowerCase()) &&
          !r.cliente_nombre?.toLowerCase().includes(buscar.toLowerCase())) return false;
      if (filtroPrefijo) {
        const prefijo = r.tipo.includes('-') ? r.tipo.split('-')[0] : '';
        if (prefijo !== filtroPrefijo) return false;
      }
      if (filtroTipo) {
        const tipoSinPrefijo = r.tipo.includes('-') ? r.tipo.split('-').slice(1).join('-') : r.tipo;
        if (tipoSinPrefijo !== filtroTipo) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const signo = orden.dir === 'asc' ? 1 : -1;
      const texto = (x, y) => String(x || '').localeCompare(String(y || ''), 'es', { numeric: true, sensitivity: 'base' });
      const numero = (x, y) => Number(x || 0) - Number(y || 0);
      let r = 0;
      switch (orden.campo) {
        case 'rendicion':     r = texto(`${a.tipo}${a.numero}`, `${b.tipo}${b.numero}`); break;
        case 'cliente':       r = texto(a.cliente_nombre, b.cliente_nombre); break;
        case 'proyecto':      r = texto(a.proyecto_nombre, b.proyecto_nombre); break;
        case 'fecha':         r = new Date(a.fecha) - new Date(b.fecha); break;
        case 'comprobantes':  r = numero(a.cantidad_comprobantes, b.cantidad_comprobantes); break;
        case 'total_ars':     r = numero(a.total_ars, b.total_ars); break;
        case 'total_usd':     r = numero(a.total_usd, b.total_usd); break;
        case 'estado':        r = texto(a.estado, b.estado); break;
        default:              r = 0;
      }
      // Desempate: más reciente primero
      return r * signo || new Date(b.fecha) - new Date(a.fecha);
    }), [rendiciones, buscar, filtroPrefijo, filtroTipo, orden]);

  // Clic en un título: si ya ordena por esa columna invierte el sentido; si no,
  // texto arranca A→Z y fechas/montos arrancan del más reciente/mayor.
  const CAMPOS_TEXTO = ['rendicion', 'cliente', 'proyecto', 'estado'];
  const ordenarPor = (campo) => setOrden(o => o.campo === campo
    ? { campo, dir: o.dir === 'asc' ? 'desc' : 'asc' }
    : { campo, dir: CAMPOS_TEXTO.includes(campo) ? 'asc' : 'desc' });
  const valorOrdenSelect = `${orden.campo}_${orden.dir}`;
  const OPCIONES_ORDEN = { fecha_desc: { campo: 'fecha', dir: 'desc' }, fecha_asc: { campo: 'fecha', dir: 'asc' }, rendicion_asc: { campo: 'rendicion', dir: 'asc' } };

  const idsKey = rendicionesFiltradas.map(r => r.id).join(',');
  // Solo cuentan las tildadas que siguen visibles con los filtros actuales
  const elegidasVisibles = elegidas.filter(id => rendicionesFiltradas.some(r => r.id === id));
  const todasElegidas = rendicionesFiltradas.length > 0 && elegidasVisibles.length === rendicionesFiltradas.length;

  useEffect(() => {
    if (!idsKey) { setTotales([]); return; }
    get(`/rendiciones/totales?ids=${idsKey}`).then(setTotales).catch(() => {});
  }, [idsKey]);

  const cerrarModal = () => { setModal(null); setErrorAccion(''); };

  const handleCrear = async (datos) => {
    setGuardando(true);
    setErrorAccion('');
    try {
      const nueva = await crear(datos);
      cerrarModal();
      navigate(`/admin/rendiciones/${nueva.id}`);
    } catch (err) { setErrorAccion(err.message); }
    finally { setGuardando(false); }
  };

  const handleEliminar = async () => {
    try { await eliminar(modal.id); cerrarModal(); }
    catch (err) { setErrorAccion(err.message); }
  };

  const setFiltro = (k) => (e) => setFiltros(p => ({ ...p, [k]: e.target.value }));

  return (
    <div style={{ padding: '32px', maxWidth: '1100px' }}>
           <EncabezadoSeccion
        titulo="Rendiciones"
        subtitulo={`${rendicionesFiltradas.length} rendición${rendicionesFiltradas.length !== 1 ? 'es' : ''}`}
        accion={
          <div style={{ display: 'flex', gap: '8px' }}>
            {idsKey && (
              <>
                <Boton variante="secundario" onClick={() => {
                  const token = getAccessToken();
                  window.open(`${BASE}/rendiciones/exportar/pdf?ids=${idsKey}&token=${token}`, '_blank');
                }}>⬇ PDF</Boton>
                <Boton variante="secundario" onClick={() => {
                  const token = getAccessToken();
                  window.open(`${BASE}/rendiciones/exportar/excel?ids=${idsKey}&token=${token}`, '_blank');
                }}>⬇ Excel</Boton>
              </>
            )}
            <Boton onClick={() => setModal('crear')}>+ Nueva rendición</Boton>
          </div>
        }
      />

      <div style={{ display: 'flex', gap: '12px', marginBottom: '20px', flexWrap: 'wrap', alignItems: 'center' }}>
        <Buscador value={buscar} onChange={setBuscar} placeholder="Buscar por cliente o proyecto…" />
        <Select value={filtros.proyecto_id} onChange={setFiltro('proyecto_id')} style={{ width: 'auto' }}>
          <option value="">Todos los proyectos</option>
          {proyectos.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
        </Select>
        <Select value={filtroTipo} onChange={e => setFiltroTipo(e.target.value)} style={{ width: 'auto' }}>
          <option value="">Todos los tipos</option>
          <option value="RO">RO — Obra</option>
          <option value="RH">RH — Honorarios</option>
          <option value="RHDT">RHDT — Honorarios DT</option>
          <option value="RHP">RHP — Honorarios de Proyecto</option>
          <option value="RV">RV — Viáticos</option>
          <option value="RE">RE — Especialistas</option>
        </Select>
        {prefijosDisponibles.length > 0 && (
          <Select value={filtroPrefijo} onChange={e => setFiltroPrefijo(e.target.value)} style={{ width: 'auto' }}>
            <option value="">Todos los prefijos</option>
            {prefijosDisponibles.map(p => <option key={p} value={p}>{p}</option>)}
          </Select>
        )}
        <Select value={OPCIONES_ORDEN[valorOrdenSelect] ? valorOrdenSelect : 'columna'}
          onChange={e => OPCIONES_ORDEN[e.target.value] && setOrden(OPCIONES_ORDEN[e.target.value])} style={{ width: 'auto' }}>
          <option value="fecha_desc">Más recientes primero</option>
          <option value="fecha_asc">Más antiguas primero</option>
          <option value="rendicion_asc">Por rendición A→Z</option>
          {!OPCIONES_ORDEN[valorOrdenSelect] && <option value="columna" disabled>Ordenado por columna</option>}
        </Select>
      </div>

      <AlertaError mensaje={errorAccion} onCerrar={() => setErrorAccion('')} />

      {totales.length > 0 && (
        <div style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: '12px', padding: '16px 20px', marginBottom: '20px' }}>
          <p style={{ margin: '0 0 12px', fontWeight: 500, fontSize: '14px', color: '#666' }}>Totales según filtros activos</p>
          {totales.map(t => (
            <div key={t.moneda} style={{ marginBottom: t.moneda === 'USD' ? 0 : '12px' }}>
              <p style={{ margin: '0 0 6px', fontSize: '12px', color: '#999', textTransform: 'uppercase' }}>
                {t.moneda === 'USD' ? 'U$S Dólares' : '$ Pesos argentinos'}
              </p>
              <div style={{ display: 'flex', gap: '24px', flexWrap: 'wrap' }}>
                {[
                  { label: 'Neto', valor: t.total_neto },
                  { label: 'IVA', valor: t.total_iva },
                  { label: 'IIBB y otros', valor: t.total_iibb },
                  { label: 'Total', valor: t.total, bold: true },
                ].map(item => (
                  <div key={item.label}>
                    <p style={{ margin: '0 0 2px', fontSize: '11px', color: '#999', textTransform: 'uppercase' }}>{item.label}</p>
                    <p style={{ margin: 0, fontSize: '15px', fontWeight: item.bold ? 700 : 400, color: item.bold ? AZUL : '#333' }}>
                      {t.moneda === 'USD'
                        ? `U$S ${Number(item.valor || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                        : `$ ${Number(item.valor || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {aviso && (
        <div role="status" style={{ background: '#e8f5e9', border: '1px solid #b7dfba', color: '#1b5e20', borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 13, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <span>{aviso}</span>
          {ultimoMovimiento && <Boton variante="secundario" onClick={deshacer} style={{ padding: '2px 10px', fontSize: 12, marginLeft: 'auto' }}>Deshacer</Boton>}
          <button type="button" onClick={() => { setAviso(''); setUltimoMovimiento(null); }} aria-label="Cerrar" style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 15, color: '#1b5e20' }}>×</button>
        </div>
      )}
      {elegidasVisibles.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', background: '#f0f4ff', border: '1px solid #c7d2fe', borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 13, color: AZUL }}>
          <strong>{elegidasVisibles.length === 1 ? '1 rendición elegida' : `${elegidasVisibles.length} rendiciones elegidas`}</strong>
          <Boton onClick={() => setModal('mover')} style={{ padding: '5px 12px', fontSize: 13 }}>Cambiar de proyecto…</Boton>
          <Boton variante="secundario" onClick={() => setElegidas([])} style={{ padding: '5px 12px', fontSize: 13 }}>Quitar selección</Boton>
        </div>
      )}
      {cargando ? <p style={{ color: '#666', fontSize: '14px' }}>Cargando…</p>
      : error ? <AlertaError mensaje={error} />
      : (
        <div style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: '12px', overflow: 'hidden' }}>
          <Tabla
            columnas={[
              <input key="todas" type="checkbox" aria-label="Elegir todas las rendiciones visibles" checked={todasElegidas}
                onChange={() => setElegidas(todasElegidas ? [] : rendicionesFiltradas.map(r => r.id))} style={{ width: 15, height: 15, accentColor: AZUL }} />,
              'Rendición', 'Cliente', 'Proyecto', 'Fecha', 'Comprobantes', 'Total ARS', 'Total USD', 'Estado', '']}
            ordenable={[null, 'rendicion', 'cliente', 'proyecto', 'fecha', 'comprobantes', 'total_ars', 'total_usd', 'estado', null]}
            orden={orden}
            onOrdenar={ordenarPor}
            datos={rendicionesFiltradas}
            vacio="No hay rendiciones. Creá la primera."
            renderFila={(r) => (
              <Fila key={r.id} onClick={() => navigate(`/admin/rendiciones/${r.id}`)}>
                <Celda style={{ width: 28, padding: '12px 4px 12px 14px' }}>
                  <input type="checkbox" checked={elegidas.includes(r.id)} aria-label={`Elegir ${r.tipo}${r.numero}`}
                    onClick={e => e.stopPropagation()} onChange={() => alternar(r.id)} style={{ width: 15, height: 15, accentColor: AZUL, cursor: 'pointer' }} />
                </Celda>
                <Celda>
                  <span style={{ fontWeight: 600, color: AZUL }}>{r.tipo}{r.numero}</span>
                  {r.es_honorarios && <span style={{ marginLeft: '6px', fontSize: '11px', background: '#e3f2fd', color: '#0d47a1', borderRadius: '10px', padding: '1px 6px' }}>Honorarios</span>}
                </Celda>
                <Celda style={{ fontWeight: 500 }}>{r.cliente_nombre}</Celda>
                <Celda style={{ color: '#666', fontSize: '13px' }}>{r.proyecto_nombre}</Celda>
                <Celda style={{ color: '#666', fontSize: '13px', whiteSpace: 'nowrap' }}>{fmtF(r.fecha)}</Celda>
                <Celda align="center">{r.cantidad_comprobantes}</Celda>
                <Celda style={{ fontWeight: 500 }}>{Number(r.total_ars) !== 0 ? fmt(r.total_ars, 'ARS') : '—'}</Celda>
                <Celda style={{ fontWeight: 500 }}>{Number(r.total_usd) !== 0 ? fmt(r.total_usd, 'USD') : '—'}</Celda>
                <Celda><BadgeEstado estado={r.estado} /></Celda>
                <Celda align="right">
                  <Boton variante="peligro" style={{ padding: '4px 10px', fontSize: '12px' }}
                    onClick={(e) => { e.stopPropagation(); setModal(r); }}>✕</Boton>
                </Celda>
              </Fila>
            )}
          />
        </div>
      )}

      {modal === 'crear' && (
        <Modal titulo="Nueva rendición" onCerrar={cerrarModal} ancho={520}>
          <AlertaError mensaje={errorAccion} onCerrar={() => setErrorAccion('')} />
          <FormNuevaRendicion proyectos={proyectos} onGuardar={handleCrear} onCancelar={cerrarModal}
            guardando={guardando} obtenerSiguienteNumero={obtenerSiguienteNumero} />
        </Modal>
      )}

      {modal === 'mover' && (
        <ModalMoverRendiciones ids={elegidasVisibles} onCerrar={cerrarModal}
          proyectoActualId={(() => { const ps = [...new Set(rendiciones.filter(r => elegidasVisibles.includes(r.id)).map(r => String(r.proyecto_id)))]; return ps.length === 1 ? ps[0] : null; })()}
          onMovidas={async (r) => {
            cerrarModal(); setElegidas([]); setUltimoMovimiento(r);
            setAviso(`Listo: ${r.rendiciones.map(x => `${x.antes} → ${x.despues}`).join(', ')} en ${r.proyecto.nombre}.`);
            await cargar();
          }} />
      )}

      {modal && modal !== 'crear' && modal !== 'mover' && (
        <Modal titulo="Eliminar rendición" onCerrar={cerrarModal} ancho={440}>
          <AlertaError mensaje={errorAccion} onCerrar={() => setErrorAccion('')} />
          <p style={{ fontSize: '14px', marginBottom: '8px' }}>
            ¿Eliminar la rendición <strong>{modal.tipo}{modal.numero}</strong>?
          </p>
          <p style={{ fontSize: '13px', color: '#666', marginBottom: '24px' }}>
            Esto también eliminará todos sus comprobantes asociados. Esta acción no se puede deshacer.
          </p>
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
            <Boton variante="secundario" onClick={cerrarModal}>Cancelar</Boton>
            <Boton variante="peligro" onClick={handleEliminar}>Sí, eliminar</Boton>
          </div>
        </Modal>
      )}
    </div>
  );
}
