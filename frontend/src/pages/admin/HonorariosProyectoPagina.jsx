import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { get } from '../../lib/api';
import { Boton, AlertaError } from '../../components/ui';
import HonorariosProyecto from '../seguimiento/HonorariosProyecto';

// Honorarios de un proyecto (se entra desde Clientes y Proyectos o desde el listado de Honorarios)
export default function HonorariosProyectoPagina() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [proyecto, setProyecto] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setProyecto(null);
    get(`/honorarios?proyecto_id=${id}`).then(d => setProyecto(d.proyecto)).catch(err => setError(err.message));
  }, [id]);

  return (
    <div style={{ padding: '24px 28px', maxWidth: 1500 }}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
        <Boton variante="texto" onClick={() => navigate('/admin/clientes-proyectos')} style={{ color: '#666', fontSize: 13 }}>← Clientes y Proyectos</Boton>
        <Boton variante="texto" onClick={() => navigate('/admin/honorarios')} style={{ color: '#666', fontSize: 13, marginLeft: 12 }}>Todos los honorarios</Boton>
      </div>
      <AlertaError mensaje={error} onCerrar={() => setError('')} />
      {proyecto && (
        <>
          <div style={{ marginBottom: 16 }}>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 500 }}>Honorarios — {proyecto.nombre}</h1>
            <p style={{ margin: '4px 0 0', fontSize: 14, color: '#666' }}>Cliente: {proyecto.cliente_nombre || '—'}</p>
          </div>
          <HonorariosProyecto proyecto={proyecto} />
        </>
      )}
    </div>
  );
}
