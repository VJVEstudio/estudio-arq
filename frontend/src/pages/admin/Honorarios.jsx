import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { get } from '../../lib/api';
import { EncabezadoSeccion, AlertaError } from '../../components/ui';
import { BadgeContrato, BarraAvance, fmtMon } from '../seguimiento/HonorariosProyecto';

const fmtF = (f) => (f ? String(f).slice(0, 10).split('-').reverse().join('/') : '—');
const th = { textAlign: 'left', fontWeight: 500, fontSize: 11, color: '#6b6b6b', textTransform: 'uppercase', padding: '8px 12px', borderBottom: '1px solid #e0e0e0', whiteSpace: 'nowrap' };
const td = { padding: '7px 12px', fontSize: 13, borderBottom: '1px solid #f1f1f1', whiteSpace: 'nowrap' };
const der = { textAlign: 'right' };

// Listado general de honorarios: todos los proyectos con contratos, agrupados por cliente.
// Cada fila lleva a la pestaña Honorarios del proyecto.
export default function Honorarios() {
  const navigate = useNavigate();
  const [lista, setLista] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [verFinalizados, setVerFinalizados] = useState(false);

  useEffect(() => {
    get('/honorarios/resumen').then(setLista).catch(err => setError(err.message)).finally(() => setCargando(false));
  }, []);

  const filas = lista.flatMap(p => p.contratos
    .filter(c => verFinalizados || c.estado !== 'finalizado')
    .map((c, i) => ({ ...c, proyecto: p, primero: i === 0 })));
  const porCliente = {};
  filas.forEach(f => { (porCliente[f.proyecto.cliente_nombre || 'Sin cliente'] ||= []).push(f); });
  // Totales por moneda (solo lo contratado; lo "a aprobar" va aparte)
  const totales = {};
  filas.forEach(f => {
    const t = totales[f.moneda] ||= { total: 0, certificado: 0, saldo: 0, aAprobar: 0 };
    if (f.estado === 'a_aprobar') t.aAprobar += f.total;
    else { t.total += f.total; t.certificado += f.certificado; t.saldo += f.saldo; }
  });

  return (
    <div style={{ padding: '32px', maxWidth: '1300px' }}>
      <EncabezadoSeccion titulo="Honorarios" subtitulo="Contratos y certificados de avance por proyecto" />
      <AlertaError mensaje={error} onCerrar={() => setError('')} />

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 14, alignItems: 'center' }}>
        {Object.entries(totales).map(([m, t]) => (
          <div key={m} style={{ display: 'flex', gap: 18, background: '#fff', border: '1px solid #e0e0e0', borderRadius: 10, padding: '10px 14px', fontSize: 13 }}>
            <span>Contratado <strong>{fmtMon(t.total, m)}</strong></span>
            <span>Certificado <strong>{fmtMon(t.certificado, m)}</strong></span>
            <span style={{ color: '#b71c1c' }}>Saldo <strong>{fmtMon(t.saldo, m)}</strong></span>
            {t.aAprobar > 0 && <span style={{ color: '#8a6d00' }}>A aprobar <strong>{fmtMon(t.aAprobar, m)}</strong></span>}
          </div>
        ))}
        <label style={{ fontSize: 13, color: '#555', display: 'flex', gap: 6, alignItems: 'center', marginLeft: 'auto', cursor: 'pointer' }}>
          <input type="checkbox" checked={verFinalizados} onChange={e => setVerFinalizados(e.target.checked)} /> Ver finalizados
        </label>
      </div>

      {cargando ? <p style={{ color: '#666', fontSize: 14 }}>Cargando…</p> : (
        <div style={{ background: '#fff', border: '1px solid #e0e0e0', borderRadius: 12, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={th}>Proyecto</th><th style={th}>Contrato</th><th style={th}>Estado</th>
              <th style={{ ...th, ...der }}>Honorarios</th><th style={{ ...th, ...der }}>Certificado</th><th style={{ ...th, ...der }}>Saldo</th>
              <th style={th}>Avance</th><th style={th}>Último certificado</th>
            </tr></thead>
            <tbody>
              {filas.length === 0 && (
                <tr><td colSpan={8} style={{ ...td, textAlign: 'center', color: '#999', padding: 28, whiteSpace: 'normal' }}>
                  Todavía no hay contratos de honorarios. Se cargan desde Seguimiento → el proyecto → pestaña Honorarios.
                </td></tr>
              )}
              {Object.entries(porCliente).map(([cliente, fs]) => [
                <tr key={cliente}><td colSpan={8} style={{ ...td, background: '#f3f5f9', fontWeight: 600, color: '#1a2744' }}>{cliente}</td></tr>,
                ...fs.map(f => (
                  <tr key={f.id} onClick={() => navigate(`/admin/seguimiento/${f.proyecto.proyecto_id}?tab=honorarios`)} style={{ cursor: 'pointer' }} title="Abrir los honorarios del proyecto">
                    <td style={{ ...td, fontWeight: 500 }}>{f.primero ? f.proyecto.proyecto_nombre : ''}</td>
                    <td style={td}>{f.nombre}</td><td style={td}><BadgeContrato estado={f.estado} /></td>
                    <td style={{ ...td, ...der }}>{fmtMon(f.total, f.moneda)}</td><td style={{ ...td, ...der }}>{fmtMon(f.certificado, f.moneda)}</td>
                    <td style={{ ...td, ...der, fontWeight: 500 }}>{fmtMon(f.saldo, f.moneda)}</td><td style={td}><BarraAvance pct={f.avance} /></td>
                    <td style={{ ...td, color: '#666' }}>{f.primero && f.proyecto.ultimo_certificado
                      ? `N° ${f.proyecto.ultimo_certificado.numero} · ${fmtF(f.proyecto.ultimo_certificado.fecha)}` : ''}</td>
                  </tr>
                )),
              ])}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
