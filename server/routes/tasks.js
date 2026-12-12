import express from 'express';
import { query } from '../db.js';
import { writeTaskRatingToSheet, writeTaskToSheet } from '../sheetsWriters.js';

const router = express.Router();

function toTaskDto(t) {
  return {
    id: t.id,
    taskToken: t.task_token,
    timestamp: t.timestamp,
    employeeName: t.employee_name,
    employeeId: t.employee_id,
    taskType: t.task_type,
    taskFor: t.task_for,
    roleFor: t.role_for,
    taskDetail: t.task_detail,
    taskReason: t.task_reason,
    taskEndingDate: t.task_ending_date,
    actualCompleteDate: t.actual_complete_date,
    comment: t.comment,
    giverId: t.giver_id,
    status: t.status || 'PENDING',
    rating: t.rating,
    raterId: t.rater_id,
    ratingNotes: t.rating_notes,
    ratedAt: t.rated_at,
    source: t.source,
    createdAt: t.timestamp || t.actual_complete_date || new Date().toISOString(),
  };
}

// GET /tasks
router.get('/tasks', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(2000, Math.max(1, parseInt(req.query.limit, 10) || 500));
  const offset = (page - 1) * limit;
  const status = String(req.query.status || '').trim();

  const where = status ? `WHERE UPPER(status) = UPPER($1)` : '';
  const params = status ? [status] : [];
  const total = Number((await query(`SELECT COUNT(*) AS cnt FROM tasks ${where}`, params)).rows[0]?.cnt || 0);
  const { rows } = await query(
    `SELECT * FROM tasks ${where} ORDER BY timestamp DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  res.json({
    data: rows.map(toTaskDto),
    meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
});

// GET /tasks/completed
router.get('/tasks/completed', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM tasks WHERE status IN ('COMPLETED', 'RATED') ORDER BY actual_complete_date DESC`);
  res.json(rows.map(toTaskDto));
});

// GET /tasks/:id
router.get('/tasks/:id', async (req, res) => {
  const { rows } = await query(`SELECT * FROM tasks WHERE id = $1 OR task_token = $2 LIMIT 1`, [req.params.id, req.params.id]);
  if (!rows[0]) return res.status(404).json({ message: 'Task not found' });
  res.json(toTaskDto(rows[0]));
});

// POST /tasks
router.post('/tasks', async (req, res) => {
  try {
    const b = req.body || {};
    const token = `TASK-${Date.now().toString(36).toUpperCase()}`;
    const now = new Date().toISOString();
    const id = `task_${Date.now()}`;
    let employeeName = b.employeeName || '';
    if (!employeeName && b.employeeId) {
      const emp = (await query(`SELECT name FROM prime_employees WHERE employee_id = $1`, [b.employeeId])).rows[0];
      if (emp) employeeName = emp.name;
    }
    const giverId = req.user?.id || b.giverId || 'ACADEMIC_HEAD';

    await query(
      `INSERT INTO tasks (id, task_token, timestamp, employee_name, employee_id, task_type, task_for, role_for, task_detail, task_reason, task_ending_date, actual_complete_date, comment, giver_id, status, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, '', '', $12, 'PENDING', 'App')`,
      [
        id, token, now, employeeName, b.employeeId || '', b.taskType || 'General',
        b.taskFor || '', b.roleFor || '', b.taskDetail || '', b.taskReason || '',
        b.taskEndingDate || '', giverId,
      ]
    );

    await writeTaskToSheet({
      timestamp: now,
      employeeName,
      employeeId: b.employeeId,
      taskType: b.taskType,
      taskFor: b.taskFor,
      roleFor: b.roleFor,
      taskDetail: b.taskDetail,
      taskReason: b.taskReason,
      taskEndingDate: b.taskEndingDate,
      giverId,
      taskToken: token,
    });

    const created = (await query(`SELECT * FROM tasks WHERE id = $1`, [id])).rows[0];
    res.status(201).json(toTaskDto(created));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /tasks/:token/complete
router.post('/tasks/:token/complete', async (req, res) => {
  const token = req.params.token;
  const now = new Date().toISOString();
  await query(
    `UPDATE tasks SET status = 'COMPLETED', actual_complete_date = $1, comment = COALESCE($2, comment) WHERE task_token = $3 OR id = $4`,
    [now, req.body?.notes || null, token, token]
  );
  res.json({ message: 'Task completed successfully' });
});

// POST /tasks/:token/rate
router.post('/tasks/:token/rate', async (req, res) => {
  const token = req.params.token;
  const rating = Number(req.body?.rating || 0);
  const notes = req.body?.notes || '';
  const raterId = req.user?.id || 'ACADEMIC_HEAD';
  const now = new Date().toISOString();

  await query(
    `UPDATE tasks SET status = 'RATED', rating = $1, rater_id = $2, rating_notes = $3, rated_at = $4 WHERE task_token = $5 OR id = $6`,
    [rating, raterId, notes, now, token, token]
  );
  await writeTaskRatingToSheet({ taskToken: token, rating, raterId, notes });
  res.json({ message: 'Rating saved successfully' });
});

// PUT /tasks/:id
router.put('/tasks/:id', async (req, res) => {
  const b = req.body || {};
  await query(
    `UPDATE tasks SET task_detail = COALESCE($1, task_detail), task_ending_date = COALESCE($2, task_ending_date), comment = COALESCE($3, comment) WHERE id = $4 OR task_token = $5`,
    [b.taskDetail || null, b.taskEndingDate || null, b.comment || null, req.params.id, req.params.id]
  );
  const { rows } = await query(`SELECT * FROM tasks WHERE id = $1 OR task_token = $2`, [req.params.id, req.params.id]);
  res.json(rows[0] ? toTaskDto(rows[0]) : { message: 'Updated' });
});

// DELETE /tasks/:id
router.delete('/tasks/:id', async (req, res) => {
  await query(`DELETE FROM tasks WHERE id = $1 OR task_token = $2`, [req.params.id, req.params.id]);
  res.json({ message: 'Task deleted successfully' });
});

export default router;
