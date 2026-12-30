import { useState, useEffect } from 'react';
import { useIngresos } from '../../hooks/useIngresos';
import { get } from '../../lib/api';
import {
  EncabezadoSeccion, Boton, Tabla, Fila, Celda, Badge,
  Modal, Campo, Input, Select, Textarea, AlertaError, Buscador,
} from '../../components/ui';
import LectorComprobante, { buscarCoincidencia, descripcionConFactura } from '../../components/LectorComprobante';

const fmt = (monto, moneda) =>
  moneda === 'USD'
    ? `U$S ${Number(monto).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : `$ ${Number(monto).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtF = (f) => {
  if (!f) return '—';
  const fecha = typeof f === 'string' ? f.split('T')[0] : f;
  const d = new Date(fecha + 'T00:00:00');
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('es-AR');
};

function TarjetasResumen({ resumen }) {
  const porMoneda = { ARS: { facturado: 0, no_facturado: 0 }, USD: { facturado: 0, no_facturado: 0 } };
  resumen.forEach(r => { if (porMoneda[r.moneda]) porMoneda[r.moneda][r.tipo] = Number(r.total); });
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px', marginBottom: '28px' }}>
      {[
        { label: 'Facturado ARS',    valor: fmt(porMoneda.ARS.facturado,    'ARS'), color: '#1b5e20' },
        { label: 'No facturado ARS', valor: fmt(porMoneda.ARS.no_facturado, 'ARS'), color: '#e65100' },
        { label: 'Facturado USD',    valor: fmt(porMoneda.USD.facturado,    'USD'), color: '#0d47a1' },
        { label: 'No facturado USD', valor: fmt(porMoneda.USD.no_facturado, 'USD'), color: '#880e4f' },
      ].map(t => (
        <div key={t.label} style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: '12px', padding: '18px 20px' }}>
          <p style={{ margin: '0 0 6px', fontSize: '12px', color: '#666', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t.label}</p>
          <p style={{ margin: 0, fontSize: '20px', fontWeight: 600, color: t.color }}>{t.valor}</p>
        </div>
      ))}
    </div>
  );
}

export function FormIngreso({ inicial = {}, clientes, proyectos, socios, onGuardar, onCancelar, guardando, errorServidor, desdeBanco = false }) {  const [form, setForm] = useState({
    cliente_id:    inicial.cliente_id    || '',
    proyecto_id:   inicial.proyecto_id   || '',
    monto:         inicial.monto         || '',
    moneda:        inicial.moneda        || 'ARS',
    tipo:          inicial.tipo          || 'facturado',
    es_del_estudio: inicial.es_del_estudio !== undefined ? inicial.es_del_estudio : true,
    socio_id:      inicial.socio_id      || '',
    fecha:         inicial.fecha         || new Date().toISOString().split('T')[0],
    comprobante:   inicial.comprobante   || '',
    descripcion:   inicial.descripcion   || '',
    archivo_url:   inicial.archivo_url   || '',
    // IVA incluido en el depósito: vacío = automático (según la factura con IVA vinculada)
    iva:           inicial.iva_manual ? String(inicial.iva ?? '') : '',
  });
  // Con factura vinculada el IVA sale de la factura (entero) y la diferencia con lo cobrado son retenciones
  // Factura leída con OCR al cargar este ingreso: { duplicada, datos } (de /ingresos/ocr)
  const [facturaLeida, setFacturaLeida] = useState(null);
  const [usarFactura, setUsarFactura] = useState(true);
  const [socioFactura, setSocioFactura] = useState('');
  const facturaNueva = facturaLeida && !facturaLeida.duplicada;
  const facturaAplica = facturaLeida && usarFactura && (facturaLeida.duplicada || socioFactura);
  const conFactura = Boolean(inicial.iva_con_factura) || Boolean(facturaAplica);
  // IVA que va a tomar: el de la factura leída (si es de la misma moneda) o el ya calculado
  const ivaLeido = facturaAplica && facturaLeida.datos?.moneda === form.moneda ? Number(facturaLeida.datos.iva) || 0 : 0;
  const ivaAuto = !inicial.iva_manual && conFactura ? (facturaAplica ? ivaLeido : Number(inicial.iva) || 0) : 0;
  const ivaEfectivo = form.iva !== '' ? Number(form.iva) || 0 : ivaAuto;
  const netoIva = Math.max(0, Number(form.monto || 0) - ivaEfectivo);
  const [errores, setErrores] = useState({});
  const [clienteDetectado, setClienteDetectado] = useState(null);
  const set = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const proyectosFiltrados = form.cliente_id
    ? proyectos.filter(p => p.cliente_id === form.cliente_id && p.estado !== 'finalizado')
    : proyectos.filter(p => p.estado !== 'finalizado');

  const validar = () => {
    const errs = {};
    if (!form.cliente_id) errs.cliente_id = 'Seleccioná un cliente';
    if (!form.monto || Number(form.monto) <= 0) errs.monto = 'El monto debe ser mayor a 0';
    if (!form.fecha) errs.fecha = 'La fecha es obligatoria';
    if (!form.es_del_estudio && !form.socio_id) errs.socio_id = 'Seleccioná el socio acreedor';
    if (form.iva !== '' && (Number(form.iva) < 0 || Number(form.iva) > Number(form.monto))) errs.iva = 'El IVA no puede ser mayor que el monto';
    setErrores(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!validar()) return;
    onGuardar({ ...form, monto: Number(form.monto), es_del_estudio: Boolean(form.es_del_estudio), socio_id: form.es_del_estudio ? null : form.socio_id,
      iva: form.iva === '' ? '' : Number(form.iva), iva_manual: form.iva !== '',
      // Vincula la factura leída (o la crea en Facturas) para separar el IVA
      factura: !facturaAplica ? null
        : facturaLeida.duplicada ? { id: facturaLeida.duplicada }
        : { datos: { ...facturaLeida.datos, socio_id: socioFactura }, archivo_url: form.archivo_url } });
  };

  // Completa el formulario con lo leído de la factura por OCR.
  // En un ingreso la factura la emite el estudio: el cliente es el receptor.
  const handleDatosOCR = (datos) => {
    // ¿Es una factura de un socio? (la manda el backend: ya cargada en Facturas o para crearla)
    const f = datos.factura;
    if (f && (f.duplicada || f.datos?.socio_id || Number(f.datos?.iva) > 0)) {
      setFacturaLeida(f); setUsarFactura(true); setSocioFactura(f.datos?.socio_id ? String(f.datos.socio_id) : '');
    } else setFacturaLeida(null);
    const total = Number(datos.monto_total) || (Number(datos.monto_neto || 0) + Number(datos.iva || 0) + Number(datos.iibb || 0));
    const cliente = buscarCoincidencia(clientes.filter(c => c.activo), { cuit: datos.cuit_receptor, nombre: datos.receptor }, 'nombre_razon_social');
    setClienteDetectado(!cliente && datos.receptor ? { nombre: datos.receptor, cuit: datos.cuit_receptor || '' } : null);
    setForm(p => ({
      ...p,
      cliente_id:  cliente ? cliente.id : p.cliente_id,
      proyecto_id: cliente && cliente.id !== p.cliente_id ? '' : p.proyecto_id,
      tipo:        'facturado',
      comprobante: datos.numero_comprobante || p.comprobante,
      archivo_url: datos.archivo_url || p.archivo_url,
      // Desde el banco se mantienen la fecha y el monto del depósito; la factura va a la descripción
      ...(desdeBanco
        ? { descripcion: descripcionConFactura(p.descripcion, datos, p.monto, p.moneda) }
        : {
            monto:       total > 0 ? String(total) : p.monto,
            moneda:      datos.moneda === 'USD' || datos.moneda === 'ARS' ? datos.moneda : p.moneda,
            fecha:       datos.fecha || p.fecha,
            descripcion: datos.descripcion || p.descripcion,
          }),
    }));
  };

  return (
    <form onSubmit={handleSubmit} noValidate>
      <LectorComprobante endpoint="/ingresos/ocr" archivoUrl={form.archivo_url} onDatos={handleDatosOCR} />
      {clienteDetectado && !form.cliente_id && (
        <p style={{ margin: '-8px 0 12px', fontSize: '12px', color: '#8a5a00' }}>
          La factura está dirigida a <strong>{clienteDetectado.nombre}</strong>{clienteDetectado.cuit ? ` (CUIT ${clienteDetectado.cuit})` : ''}, que no coincide con ningún cliente activo. Elegilo a mano o cargalo en Clientes y Proyectos.
        </p>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
        <Campo label="Cliente *" error={errores.cliente_id}>
          <Select value={form.cliente_id} onChange={e => setForm(p => ({ ...p, cliente_id: e.target.value, proyecto_id: '' }))}>
            <option value="">Seleccioná…</option>
            {clientes.filter(c => c.activo).map(c => <option key={c.id} value={c.id}>{c.nombre_razon_social}</option>)}
          </Select>
        </Campo>
        <Campo label="Proyecto">
          <Select value={form.proyecto_id} onChange={set('proyecto_id')}>
            <option value="">Sin proyecto específico</option>
            {proyectosFiltrados.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
          </Select>
        </Campo>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: '16px' }}>
        <Campo label="Monto *" error={errores.monto}>
          <Input type="number" min="0" step="0.01" value={form.monto} onChange={set('monto')} placeholder="0.00" />
        </Campo>
        <Campo label="Moneda">
          <Select value={form.moneda} onChange={set('moneda')}>
            <option value="ARS">$ ARS</option>
            <option value="USD">U$S USD</option>
          </Select>
        </Campo>
        <Campo label="Tipo">
          <Select value={form.tipo} onChange={set('tipo')}>
            <option value="facturado">Facturado</option>
            <option value="no_facturado">No facturado</option>
          </Select>
        </Campo>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', alignItems: 'end' }}>
        <Campo label="IVA incluido en el monto" error={errores.iva}>
          <Input type="number" step="0.01" min="0" value={form.iva} onChange={set('iva')}
            placeholder={conFactura ? `según la factura: ${fmt(ivaAuto, form.moneda)}` : 'sin factura vinculada: cargalo a mano'} />
        </Campo>
        <p style={{ margin: '0 0 18px', fontSize: '12px', color: '#666', lineHeight: 1.4 }}>
          {conFactura && form.iva === '' && <>IVA de la factura{facturaAplica ? '' : ' vinculada'}{Number(inicial.retencion) > 0 && <> · retenciones (diferencia con la factura): <strong>{fmt(inicial.retencion, form.moneda)}</strong></>}<br /></>}
          {ivaEfectivo > 0
            ? <>Neto sin IVA: <strong>{fmt(netoIva, form.moneda)}</strong>. El IVA es impuesto: no se reparte ni cuenta como ingreso.</>
            : 'Si este pago tiene IVA (factura de Santiago), vinculalo a su factura en Facturas o escribí el IVA acá.'}
        </p>
      </div>
      {facturaLeida && (
        <div style={{ background: '#f4f7ff', border: '1px solid #c7d2fe', borderRadius: 10, padding: '10px 14px', marginBottom: 16, fontSize: 13 }}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
            <input type="checkbox" checked={usarFactura} onChange={e => setUsarFactura(e.target.checked)} />
            <span>
              {facturaLeida.duplicada
                ? <>Vincular con la factura <strong>{facturaLeida.datos.tipo_comprobante} {String(facturaLeida.datos.punto_venta || 0).padStart(4, '0')}-{String(facturaLeida.datos.numero || 0).padStart(8, '0')}</strong>, que ya está en Facturas</>
                : <>Guardar también esta factura en <strong>Facturas</strong> y vincularla</>}
              {Number(facturaLeida.datos.iva) > 0 && <> · IVA {fmt(facturaLeida.datos.iva, facturaLeida.datos.moneda)} de {fmt(facturaLeida.datos.total, facturaLeida.datos.moneda)}</>}
            </span>
          </label>
          {usarFactura && facturaNueva && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, marginLeft: 24 }}>
              <span style={{ color: '#555' }}>Emitida por</span>
              <Select value={socioFactura} onChange={e => setSocioFactura(e.target.value)} style={{ width: 240, padding: '4px 8px', fontSize: 13 }}>
                <option value="">Elegí el socio…</option>
                {socios.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </Select>
              {!socioFactura && <span style={{ color: '#b71c1c', fontSize: 12 }}>no reconocí al emisor</span>}
            </div>
          )}
        </div>
      )}
      <div style={{ border: '1px solid #d0d0d0', borderRadius: '10px', padding: '16px', marginBottom: '16px' }}>
        <p style={{ margin: '0 0 12px', fontWeight: 500, fontSize: '14px' }}>¿A quién se acredita?</p>
        <div style={{ display: 'flex', gap: '24px', marginBottom: '12px' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '14px' }}>
            <input type="radio" name="acreditacion" checked={form.es_del_estudio}
              onChange={() => setForm(p => ({ ...p, es_del_estudio: true, socio_id: '' }))} />
            Al estudio (se divide entre los 3 socios)
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '14px' }}>
            <input type="radio" name="acreditacion" checked={!form.es_del_estudio}
              onChange={() => setForm(p => ({ ...p, es_del_estudio: false }))} />
            A un socio específico
          </label>
        </div>
        {!form.es_del_estudio && (
          <Campo label="Socio acreedor *" error={errores.socio_id}>
            <Select value={form.socio_id} onChange={set('socio_id')}>
              <option value="">Seleccioná…</option>
              {socios.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </Select>
          </Campo>
        )}
        {form.es_del_estudio && form.monto > 0 && socios.length > 0 && (
          <div style={{ marginTop: '12px' }}>
            <p style={{ margin: '0 0 6px', fontSize: '12px', color: '#666' }}>Vista previa de distribución{ivaEfectivo > 0 ? ' (sobre el neto sin IVA)' : ''}:</p>
            {socios.map(s => (
              <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                <span style={{ color: '#666' }}>{s.nombre}</span>
                <span style={{ fontWeight: 500 }}>
                  {fmt(Math.round(netoIva * Number(s.porcentaje_participacion)) / 100, form.moneda)}
                  <span style={{ color: '#999', fontSize: '12px', marginLeft: '6px' }}>({s.porcentaje_participacion}%)</span>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
        <Campo label="Fecha *" error={errores.fecha}>
          <Input type="date" value={form.fecha} onChange={set('fecha')} />
        </Campo>
        <Campo label="N° comprobante / factura">
          <Input value={form.comprobante} onChange={set('comprobante')} placeholder="A-0001-00001234" />
        </Campo>
      </div>
      <Campo label="Descripción">
        <Textarea value={form.descripcion} onChange={set('descripcion')} placeholder="Detalles del pago…" />
      </Campo>
      {errorServidor && <AlertaError mensaje={errorServidor} />}
      <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end', marginTop: '8px' }}>
        <Boton type="button" variante="secundario" onClick={onCancelar}>Cancelar</Boton>
        <Boton type="submit" disabled={guardando}>
          {guardando ? 'Guardando…' : inicial.id ? 'Guardar cambios' : 'Registrar ingreso'}
        </Boton>
      </div>
    </form>
  );
}

export default function Ingresos() {
  const [filtros,     setFiltros]     = useState({ moneda: '', tipo: '', desde: '', hasta: '' });
  const [buscar,      setBuscar]      = useState('');
  const [modal,       setModal]       = useState(null);
  const [guardando,   setGuardando]   = useState(false);
  const [eliminando,  setEliminando]  = useState(false);
  const [errorAccion, setErrorAccion] = useState('');
  const [clientes,    setClientes]    = useState([]);
  const [proyectos,   setProyectos]   = useState([]);
  const [socios,      setSocios]      = useState([]);

  useEffect(() => {
    Promise.all([get('/clientes'), get('/proyectos'), get('/socios')])
      .then(([c, p, s]) => { setClientes(c); setProyectos(p); setSocios(s); })
      .catch(() => {});
  }, []);

  const { ingresos, resumen, cargando, error, crear, actualizar, eliminar } = useIngresos(filtros);
  const ingresosFiltrados = buscar
    ? ingresos.filter(i => i.cliente_nombre?.toLowerCase().includes(buscar.toLowerCase()) || i.proyecto_nombre?.toLowerCase().includes(buscar.toLowerCase()))
    : ingresos;

  const cerrarModal = () => { setModal(null); setErrorAccion(''); };

  const handleGuardar = async (datos) => {
    setGuardando(true);
    setErrorAccion('');
    try {
      if (modal === 'crear') await crear(datos);
      else await actualizar(modal.id, datos);
      cerrarModal();
    } catch (err) { setErrorAccion(err.message); }
    finally { setGuardando(false); }
  };

  const handleEliminar = async () => {
    setEliminando(true);
    try { await eliminar(modal.ingreso.id); cerrarModal(); }
    catch (err) { setErrorAccion(err.message); }
    finally { setEliminando(false); }
  };

  const setFiltro = (k) => (e) => setFiltros(p => ({ ...p, [k]: e.target.value }));

  return (
    <div style={{ padding: '32px', maxWidth: '1200px' }}>
      <EncabezadoSeccion
        titulo="Ingresos"
        subtitulo={`${ingresosFiltrados.length} registro${ingresosFiltrados.length !== 1 ? 's' : ''}`}
        accion={<Boton onClick={() => setModal('crear')}>+ Nuevo ingreso</Boton>}
      />
      <TarjetasResumen resumen={resumen} />
      <div style={{ display: 'flex', gap: '12px', marginBottom: '20px', flexWrap: 'wrap', alignItems: 'center' }}>
        <Buscador value={buscar} onChange={setBuscar} placeholder="Buscar por cliente, proyecto…" />
        <Select value={filtros.moneda} onChange={setFiltro('moneda')} style={{ width: 'auto' }}>
          <option value="">Todas las monedas</option>
          <option value="ARS">$ ARS</option>
          <option value="USD">U$S USD</option>
        </Select>
        <Select value={filtros.tipo} onChange={setFiltro('tipo')} style={{ width: 'auto' }}>
          <option value="">Todos los tipos</option>
          <option value="facturado">Facturado</option>
          <option value="no_facturado">No facturado</option>
        </Select>
        <Input type="date" value={filtros.desde} onChange={setFiltro('desde')} style={{ width: 'auto' }} title="Desde" />
        <Input type="date" value={filtros.hasta} onChange={setFiltro('hasta')} style={{ width: 'auto' }} title="Hasta" />
        {Object.values(filtros).some(Boolean) && (
          <Boton variante="texto" onClick={() => setFiltros({ moneda: '', tipo: '', desde: '', hasta: '' })}>Limpiar filtros</Boton>
        )}
      </div>
      <AlertaError mensaje={errorAccion} onCerrar={() => setErrorAccion('')} />
      {cargando ? <p style={{ color: '#666', fontSize: '14px' }}>Cargando…</p>
      : error ? <AlertaError mensaje={error} />
      : (
        <div style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: '12px', overflow: 'hidden' }}>
          <Tabla
            columnas={['Fecha', 'Cliente', 'Proyecto', 'Monto', 'Tipo', 'Acreditado a', 'Comprobante', '']}
            ordenable={[
              { campo: 'fecha', tipo: 'fecha' },
              { campo: 'cliente_nombre', tipo: 'texto' },
              { campo: 'proyecto_nombre', tipo: 'texto' },
              { campo: 'monto', tipo: 'monto', valor: (f) => [f.moneda, f.monto] },
              { campo: 'tipo', tipo: 'texto' },
              { campo: 'socio_nombre', tipo: 'texto', valor: (f) => f.es_del_estudio ? 'Estudio' : f.socio_nombre },
              { campo: 'comprobante', tipo: 'texto' },
              null,
            ]}
            datos={ingresosFiltrados}
            vacio="No hay ingresos registrados."
            renderFila={(i) => (
              <Fila key={i.id}>
                <Celda style={{ whiteSpace: 'nowrap', color: '#666', fontSize: '13px' }}>{fmtF(i.fecha)}</Celda>
                <Celda><span style={{ fontWeight: 500 }}>{i.cliente_nombre}</span></Celda>
                <Celda style={{ color: '#666', fontSize: '13px' }}>{i.proyecto_nombre || '—'}</Celda>
                <Celda style={{ whiteSpace: 'nowrap' }}>
                  <span style={{ fontWeight: 600, color: '#1b5e20' }}>{fmt(i.monto, i.moneda)}</span>
                  {Number(i.iva) > 0 && <div style={{ fontSize: 11, color: '#888' }} title={i.iva_manual ? 'IVA cargado a mano' : 'IVA según la factura vinculada'}>IVA {fmt(i.iva, i.moneda)}{Number(i.retencion) > 0 ? ` · ret. ${fmt(i.retencion, i.moneda)}` : ''} · neto {fmt(Number(i.monto) - Number(i.iva), i.moneda)}</div>}
                </Celda>
                <Celda><Badge estado={i.tipo} /></Celda>
                <Celda style={{ fontSize: '13px', color: '#666' }}>
                  {i.es_del_estudio ? '🏢 Estudio' : i.socio_nombre}
                </Celda>
                <Celda style={{ fontSize: '13px', color: '#999', fontFamily: 'monospace' }}>
                  {i.comprobante || '—'}
                  {i.archivo_url && <a href={i.archivo_url} target="_blank" rel="noopener noreferrer" title="Ver comprobante" style={{ marginLeft: '6px', textDecoration: 'none' }}>📎</a>}
                </Celda>
                <Celda align="right">
                  <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                    <Boton variante="secundario" style={{ padding: '4px 10px', fontSize: '12px' }} onClick={() => setModal(i)}>Editar</Boton>
                    <Boton variante="peligro" style={{ padding: '4px 10px', fontSize: '12px' }} onClick={() => setModal({ ingreso: i, eliminar: true })}>✕</Boton>
                  </div>
                </Celda>
              </Fila>
            )}
          />
        </div>
      )}
      {modal === 'crear' && (
        <Modal titulo="Nuevo ingreso" onCerrar={cerrarModal} ancho={660}>
          <FormIngreso inicial={{}} clientes={clientes} proyectos={proyectos} socios={socios}
            onGuardar={handleGuardar} onCancelar={cerrarModal} guardando={guardando} errorServidor={errorAccion} />
        </Modal>
      )}
      {modal && modal !== 'crear' && !modal.eliminar && (
        <Modal titulo={`Editar ingreso — ${fmtF(modal.fecha)}`} onCerrar={cerrarModal} ancho={660}>
          <AlertaError mensaje={errorAccion} onCerrar={() => setErrorAccion('')} />
          <FormIngreso inicial={modal} clientes={clientes} proyectos={proyectos} socios={socios}
            onGuardar={handleGuardar} onCancelar={cerrarModal} guardando={guardando} errorServidor={errorAccion} />
        </Modal>
      )}
      {modal?.eliminar && (
        <Modal titulo="Eliminar ingreso" onCerrar={cerrarModal} ancho={440}>
          <AlertaError mensaje={errorAccion} onCerrar={() => setErrorAccion('')} />
          <p style={{ fontSize: '15px', marginBottom: '8px' }}>¿Estás seguro que querés eliminar este ingreso?</p>
          <p style={{ fontSize: '14px', color: '#666', marginBottom: '24px' }}>
            <strong>{fmt(modal.ingreso.monto, modal.ingreso.moneda)}</strong> — {modal.ingreso.cliente_nombre} — {fmtF(modal.ingreso.fecha)}
          </p>
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
            <Boton variante="secundario" onClick={cerrarModal}>Cancelar</Boton>
            <Boton variante="peligro" onClick={handleEliminar} disabled={eliminando}>
              {eliminando ? 'Eliminando…' : 'Sí, eliminar'}
            </Boton>
          </div>
        </Modal>
      )}
    </div>
  );
}
