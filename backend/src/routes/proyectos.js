const express = require('express');
const { query } = require('../db');
const auth = require('../middleware/auth');

const router = express.Router();
router.use(auth.verificar);

// Superficie del proyecto y horas de dibujo estimadas por m² (para estimar las horas totales).
// Las columnas se agregan solas la primera vez.
let columnasListas = null;
router.use(async (req, res, next) => {
  try {
    columnasListas ||= query(`
      ALTER TABLE proyectos ADD COLUMN IF NOT EXISTS superficie NUMERIC(12,2);
      ALTER TABLE proyectos ADD COLUMN IF NOT EXISTS horas_por_m2 NUMERIC(6,2);
    `).catch(err => { columnasListas = null; throw err; });
    await columnasListas;
    next();
  } catch (err) {
    console.error('Error agregando superficie a proyectos:', err);
    res.status(500).json({ error: 'No se pudo preparar la tabla de proyectos' });
  }
});
const numeroONull = (v) => (v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v));

router.get('/', async (req, res) => {
  const { estado, cliente_id } = req.query;
  const { id: usuario_id, rol } = req.usuario;
  const params = [];
  const condiciones = ['TRUE'];
  if (estado) { params.push(estado); condiciones.push(`p.estado = $${params.length}`); }
  if (cliente_id) { params.push(cliente_id); condiciones.push(`p.cliente_id = $${params.length}`); }
  if (rol === 'dibujante' && !req.query.todos) {
    params.push(usuario_id);
    condiciones.push(`EXISTS (
      SELECT 1 FROM proyecto_dibujantes pd
      JOIN dibujantes d ON d.id = pd.dibujante_id
      WHERE pd.proyecto_id = p.id AND d.usuario_id = $${params.length} AND pd.activo = TRUE
    )`);
  }
  const { rows } = await query(
    `SELECT p.*,
            c.nombre_razon_social AS cliente_nombre,
            COUNT(DISTINCT pd.dibujante_id) AS dibujantes_asignados,
            COALESCE(SUM(hd.horas), 0) AS horas_totales
     FROM proyectos p
     JOIN clientes c ON c.id = p.cliente_id
     LEFT JOIN proyecto_dibujantes pd ON pd.proyecto_id = p.id AND pd.activo = TRUE
     LEFT JOIN horas_dibujantes hd ON hd.proyecto_id = p.id
     WHERE ${condiciones.join(' AND ')}
     GROUP BY p.id, c.nombre_razon_social
     ORDER BY p.created_at DESC`,
    params
  );
  res.json(rows);
});

router.get('/:id', async (req, res) => {
  const { id: usuario_id, rol } = req.usuario;
  const { rows } = await query(
    `SELECT p.*,
            c.nombre_razon_social AS cliente_nombre,
            c.cuit AS cliente_cuit,
            c.email AS cliente_email,
            COALESCE(
              json_agg(json_build_object(
                'id', d.id,
                'nombre', d.nombre,
                'fecha_asignacion', pd.fecha_asignacion
              )) FILTER (WHERE d.id IS NOT NULL AND pd.activo = TRUE),
              '[]'
            ) AS dibujantes
     FROM proyectos p
     JOIN clientes c ON c.id = p.cliente_id
     LEFT JOIN proyecto_dibujantes pd ON pd.proyecto_id = p.id
     LEFT JOIN dibujantes d ON d.id = pd.dibujante_id
     WHERE p.id = $1
     GROUP BY p.id, c.nombre_razon_social, c.cuit, c.email`,
    [req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Proyecto no encontrado' });
  if (rol === 'dibujante') {
    const { rows: asig } = await query(
      `SELECT 1 FROM proyecto_dibujantes pd
       JOIN dibujantes d ON d.id = pd.dibujante_id
       WHERE pd.proyecto_id = $1 AND d.usuario_id = $2 AND pd.activo = TRUE`,
      [req.params.id, usuario_id]
    );
    if (!asig.length) return res.status(403).json({ error: 'Sin acceso a este proyecto' });
  }
  res.json(rows[0]);
});

router.post('/', auth.soloAdmin, async (req, res) => {
  const { cliente_id, nombre, descripcion, fecha_inicio, fecha_cierre_estimada, notas_internas, superficie, horas_por_m2 } = req.body;
  if (!cliente_id || !nombre?.trim()) {
    return res.status(400).json({ error: 'cliente_id y nombre son obligatorios' });
  }
  const { rows } = await query(
    `INSERT INTO proyectos (cliente_id, nombre, descripcion, fecha_inicio, fecha_cierre_estimada, notas_internas, superficie, horas_por_m2)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [cliente_id, nombre.trim(), descripcion || null,
     fecha_inicio || new Date().toISOString().split('T')[0],
     fecha_cierre_estimada || null, notas_internas || null, numeroONull(superficie), numeroONull(horas_por_m2)]
  );
  res.status(201).json(rows[0]);
});

router.put('/:id', auth.soloAdmin, async (req, res) => {
  const { cliente_id, nombre, descripcion, estado, fecha_inicio, fecha_cierre_estimada, notas_internas, superficie, horas_por_m2 } = req.body;
  if (!nombre?.trim()) return res.status(400).json({ error: 'El nombre es obligatorio' });
  const { rows } = await query(
    `UPDATE proyectos
     SET cliente_id = $1, nombre = $2, descripcion = $3, estado = $4,
         fecha_inicio = $5, fecha_cierre_estimada = $6, notas_internas = $7,
         superficie = $9, horas_por_m2 = $10,
         updated_at = NOW()
     WHERE id = $8 RETURNING *`,
    [cliente_id, nombre.trim(), descripcion || null,
     estado || 'activo', fecha_inicio, fecha_cierre_estimada || null,
     notas_internas || null, req.params.id, numeroONull(superficie), numeroONull(horas_por_m2)]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Proyecto no encontrado' });
  res.json(rows[0]);
});

router.patch('/:id/estado', auth.soloAdmin, async (req, res) => {
  const { estado } = req.body;
  const estadosValidos = ['activo', 'pausado', 'finalizado'];
  if (!estadosValidos.includes(estado)) {
    return res.status(400).json({ error: `Estado debe ser: ${estadosValidos.join(', ')}` });
  }
  const { rows } = await query(
    `UPDATE proyectos SET estado = $1, updated_at = NOW() WHERE id = $2 RETURNING id, nombre, estado`,
    [estado, req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ error: 'Proyecto no encontrado' });
  res.json(rows[0]);
});

router.post('/:id/dibujantes', auth.soloAdmin, async (req, res) => {
  const { dibujante_id } = req.body;
  if (!dibujante_id) return res.status(400).json({ error: 'dibujante_id es obligatorio' });
  const { rows } = await query(
    `INSERT INTO proyecto_dibujantes (proyecto_id, dibujante_id)
     VALUES ($1, $2)
     ON CONFLICT (proyecto_id, dibujante_id)
     DO UPDATE SET activo = TRUE, fecha_asignacion = CURRENT_DATE
     RETURNING *`,
    [req.params.id, dibujante_id]
  );
  res.status(201).json(rows[0]);
});

router.delete('/:id/dibujantes/:dibujante_id', auth.soloAdmin, async (req, res) => {
  await query(
    `UPDATE proyecto_dibujantes SET activo = FALSE
     WHERE proyecto_id = $1 AND dibujante_id = $2`,
    [req.params.id, req.params.dibujante_id]
  );
  res.status(204).send();
});

module.exports = router;
