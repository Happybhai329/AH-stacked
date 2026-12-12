import express from 'express';
import { query } from '../db.js';
import {
  appendBatchHistoryToSheet,
  deleteBatchFromSheet,
  writeBatchToSheet,
  writeSubjectToSheet,
} from '../googleSheets.js';

const router = express.Router();

async function buildBatchList() {
  const [batchRes, subjRes, stuRes] = await Promise.all([
    query(`SELECT * FROM batches WHERE is_active = 1 ORDER BY name ASC`),
    query(`SELECT * FROM subjects WHERE is_active = 1 ORDER BY name ASC`),
    query(`SELECT batch_name, COUNT(*) AS cnt FROM students WHERE deleted_at IS NULL AND status = 'ACTIVE' GROUP BY batch_name`),
  ]);

  const countMap = new Map();
  for (const r of stuRes.rows) {
    countMap.set(String(r.batch_name || '').trim().toLowerCase(), Number(r.cnt || 0));
  }
  const subjByName = new Map();
  for (const s of subjRes.rows) {
    subjByName.set(String(s.name || '').trim().toLowerCase(), { id: s.id, name: s.name, code: s.code });
    subjByName.set(String(s.id || '').trim().toLowerCase(), { id: s.id, name: s.name, code: s.code });
  }

  return batchRes.rows.map((b) => {
    const csv = b.subjects_csv || '';
    const subjects = csv
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .map((name) => subjByName.get(name.toLowerCase()) || { id: name, name, code: name.slice(0, 3).toUpperCase() });
    return {
      id: b.id,
      name: b.name,
      classRoom: b.class_room || '',
      subjects,
      subjectsCsv: csv,
      studentCount: countMap.get(String(b.name || '').trim().toLowerCase()) || 0,
      createdAt: b.created_at,
    };
  });
}

async function resolveSubjectCsv(subjectInputs = []) {
  if (!Array.isArray(subjectInputs) || subjectInputs.length === 0) return '';
  const { rows } = await query(`SELECT * FROM subjects WHERE is_active = 1`);
  const byKey = new Map();
  for (const r of rows) {
    byKey.set(String(r.id).toLowerCase(), r.name);
    byKey.set(String(r.code).toLowerCase(), r.name);
    byKey.set(String(r.name).toLowerCase(), r.name);
  }
  const names = [];
  for (const item of subjectInputs) {
    const key = typeof item === 'object' ? String(item.name || item.id || '') : String(item || '');
    const resolved = byKey.get(key.trim().toLowerCase()) || key.trim();
    if (resolved && !names.includes(resolved)) names.push(resolved);
  }
  return names.join(', ');
}

// --- BATCHES ---

router.get('/batches', async (_req, res) => {
  res.json(await buildBatchList());
});

router.get('/batches/names', async (_req, res) => {
  const { rows } = await query(`SELECT name FROM batches WHERE is_active = 1 ORDER BY name ASC`);
  res.json(rows.map((r) => r.name));
});

router.get('/batches/name/:name', async (req, res) => {
  const list = await buildBatchList();
  const found = list.find((b) => b.name.toLowerCase() === req.params.name.toLowerCase());
  if (!found) return res.status(404).json({ message: 'Batch not found' });
  res.json(found);
});

router.get('/batches/:id/student-count', async (req, res) => {
  const list = await buildBatchList();
  const found = list.find((b) => b.id === req.params.id || b.name.toLowerCase() === req.params.id.toLowerCase());
  res.json({ count: found ? found.studentCount : 0 });
});

router.get('/batches/:id', async (req, res) => {
  const list = await buildBatchList();
  const found = list.find((b) => b.id === req.params.id || b.name.toLowerCase() === req.params.id.toLowerCase());
  if (!found) return res.status(404).json({ message: 'Batch not found' });
  res.json(found);
});

router.post('/batches', async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ message: 'Batch name is required' });
    const dup = (await query(`SELECT id FROM batches WHERE LOWER(name) = LOWER($1) AND is_active = 1`, [name])).rows[0];
    if (dup) return res.status(409).json({ message: 'Batch already exists' });

    const subjectsCsv = await resolveSubjectCsv(req.body?.subjects || []);
    const classRoom = String(req.body?.classRoom || '').trim();
    const id = `batch_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    const now = new Date().toISOString();

    await query(
      `INSERT INTO batches (id, name, class_room, subjects_csv, is_active, created_at, updated_at) VALUES ($1, $2, $3, $4, 1, $5, $5)`,
      [id, name, classRoom, subjectsCsv, now]
    );
    await writeBatchToSheet({ name, subjectsCsv, classRoom });

    const list = await buildBatchList();
    res.status(201).json(list.find((b) => b.id === id) || { id, name, classRoom, subjectsCsv });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.put('/batches/:id', async (req, res) => {
  try {
    const existing = (await query(`SELECT * FROM batches WHERE id = $1 OR LOWER(name) = LOWER($2) LIMIT 1`, [req.params.id, req.params.id])).rows[0];
    if (!existing) return res.status(404).json({ message: 'Batch not found' });

    const newName = String(req.body?.name || existing.name).trim();
    const classRoom = req.body?.classRoom !== undefined ? String(req.body.classRoom) : existing.class_room;
    const subjectsCsv = req.body?.subjects !== undefined ? await resolveSubjectCsv(req.body.subjects) : existing.subjects_csv;
    const now = new Date().toISOString();

    await query(
      `UPDATE batches SET name = $1, class_room = $2, subjects_csv = $3, updated_at = $4 WHERE id = $5`,
      [newName, classRoom, subjectsCsv, now, existing.id]
    );

    if (newName.toLowerCase() !== existing.name.toLowerCase()) {
      const affected = (await query(`SELECT student_id, student_name FROM students WHERE LOWER(batch_name) = LOWER($1) AND deleted_at IS NULL`, [existing.name])).rows;
      await query(`UPDATE students SET batch_name = $1, updated_at = $2 WHERE LOWER(batch_name) = LOWER($3)`, [newName, now, existing.name]);
      for (const s of affected) {
        await query(
          `INSERT INTO batch_change_history (id, student_id, student_name, previous_batch, new_batch, date_of_change, changed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [`hist_${Date.now()}_${s.student_id}`, s.student_id, s.student_name, existing.name, newName, now, req.user?.name || 'Batch Rename']
        );
      }
    }

    await writeBatchToSheet({ name: newName, subjectsCsv, classRoom, previousName: existing.name });
    const list = await buildBatchList();
    res.json(list.find((b) => b.id === existing.id) || { id: existing.id, name: newName, classRoom, subjectsCsv });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.delete('/batches/:id', async (req, res) => {
  try {
    const existing = (await query(`SELECT * FROM batches WHERE id = $1 OR LOWER(name) = LOWER($2) LIMIT 1`, [req.params.id, req.params.id])).rows[0];
    if (!existing) return res.status(404).json({ message: 'Batch not found' });

    const action = String(req.query.action || 'shift_students');
    const targetBatchId = String(req.query.targetBatchId || '').trim();
    const now = new Date().toISOString();
    let targetBatch = null;

    if (action === 'shift_students' && targetBatchId) {
      targetBatch = (await query(`SELECT * FROM batches WHERE id = $1 OR LOWER(name) = LOWER($2) LIMIT 1`, [targetBatchId, targetBatchId])).rows[0];
      if (!targetBatch) return res.status(400).json({ message: 'Target batch not found' });
      const affected = (await query(`SELECT student_id, student_name FROM students WHERE LOWER(batch_name) = LOWER($1) AND deleted_at IS NULL`, [existing.name])).rows;
      await query(`UPDATE students SET batch_id = $1, batch_name = $2, updated_at = $3 WHERE LOWER(batch_name) = LOWER($4)`, [
        targetBatch.id, targetBatch.name, now, existing.name
      ]);
      for (const s of affected) {
        await query(
          `INSERT INTO batch_change_history (id, student_id, student_name, previous_batch, new_batch, date_of_change, changed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [`hist_${Date.now()}_${s.student_id}`, s.student_id, s.student_name, existing.name, targetBatch.name, now, req.user?.name || 'Batch Deleted']
        );
      }
    } else if (action === 'delete_students') {
      const affected = (await query(`SELECT * FROM students WHERE LOWER(batch_name) = LOWER($1) AND deleted_at IS NULL`, [existing.name])).rows;
      for (const s of affected) {
        await query(
          `INSERT INTO deleted_students_archive (id, archived_at, archive_reason, source_batch, timestamp, student_id, student_name, father_name, dob, mobile_numbers, email, mother_name, category, father_occupation, defence_service, job_description, class, present_school, batch_name, additional_language, program)
           VALUES ($1, $2, 'Batch deleted', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
          [
            `arch_${Date.now()}_${s.student_id}`, now, existing.name, s.timestamp, s.student_id,
            s.student_name, s.father_name, s.dob, s.mobile_numbers, s.email, s.mother_name,
            s.category, s.father_occupation, s.defence_service, s.job_description,
            s.class, s.present_school, existing.name, s.additional_language, s.program,
          ]
        );
      }
      await query(`UPDATE students SET deleted_at = $1, status = 'DELETED', updated_at = $1 WHERE LOWER(batch_name) = LOWER($2)`, [now, existing.name]);
    }

    await query(`UPDATE batches SET is_active = 0, updated_at = $1 WHERE id = $2`, [now, existing.id]);
    await deleteBatchFromSheet(existing.name, action, targetBatch?.name);

    res.json({ success: true, message: `Batch "${existing.name}" deleted successfully.` });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/batches/:batchId/subjects/:subjectId', async (req, res) => {
  const b = (await query(`SELECT * FROM batches WHERE id = $1 LIMIT 1`, [req.params.batchId])).rows[0];
  if (!b) return res.status(404).json({ message: 'Batch not found' });
  const csv = await resolveSubjectCsv([...(b.subjects_csv || '').split(','), req.params.subjectId]);
  await query(`UPDATE batches SET subjects_csv = $1 WHERE id = $2`, [csv, b.id]);
  await writeBatchToSheet({ name: b.name, subjectsCsv: csv, classRoom: b.class_room });
  res.json({ success: true, subjectsCsv: csv });
});

router.delete('/batches/:batchId/subjects/:subjectId', async (req, res) => {
  const b = (await query(`SELECT * FROM batches WHERE id = $1 LIMIT 1`, [req.params.batchId])).rows[0];
  if (!b) return res.status(404).json({ message: 'Batch not found' });
  const sub = (await query(`SELECT name FROM subjects WHERE id = $1 OR LOWER(code) = LOWER($2) LIMIT 1`, [req.params.subjectId, req.params.subjectId])).rows[0];
  const removeName = (sub?.name || req.params.subjectId).toLowerCase();
  const next = (b.subjects_csv || '').split(',').map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== removeName).join(', ');
  await query(`UPDATE batches SET subjects_csv = $1 WHERE id = $2`, [next, b.id]);
  await writeBatchToSheet({ name: b.name, subjectsCsv: next, classRoom: b.class_room });
  res.json({ success: true, subjectsCsv: next });
});

// --- SUBJECTS ---

router.get('/subjects', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM subjects WHERE is_active = 1 ORDER BY name ASC`);
  res.json(
    rows.map((s) => ({
      id: s.id,
      name: s.name,
      code: s.code,
      subjectName: s.name,
      subjectCode: s.code,
    }))
  );
});

router.get('/subjects/:id', async (req, res) => {
  const { rows } = await query(`SELECT * FROM subjects WHERE id = $1 OR LOWER(code) = LOWER($2) LIMIT 1`, [req.params.id, req.params.id]);
  if (!rows[0]) return res.status(404).json({ message: 'Subject not found' });
  const s = rows[0];
  res.json({ id: s.id, name: s.name, code: s.code, subjectName: s.name, subjectCode: s.code });
});

router.post('/subjects', async (req, res) => {
  try {
    const name = String(req.body?.name || req.body?.subjectName || '').trim();
    let code = String(req.body?.code || req.body?.subjectCode || '').trim().toUpperCase();
    if (!name) return res.status(400).json({ message: 'Subject name is required' });
    if (!code) code = name.slice(0, 3).toUpperCase();

    const dup = (await query(`SELECT id FROM subjects WHERE (LOWER(code) = LOWER($1) OR LOWER(name) = LOWER($2)) AND is_active = 1`, [code, name])).rows[0];
    if (dup) return res.status(409).json({ message: 'Subject name or code already exists' });

    const id = `sub_${code.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    const now = new Date().toISOString();
    await query(
      `INSERT INTO subjects (id, code, name, is_active, created_at, updated_at) VALUES ($1, $2, $3, 1, $4, $4)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, is_active = 1, updated_at = EXCLUDED.updated_at`,
      [id, code, name, now]
    );
    await writeSubjectToSheet('CREATE', { name, code });
    res.status(201).json({ id, name, code, subjectName: name, subjectCode: code });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.put('/subjects/:code', async (req, res) => {
  try {
    const key = req.params.code;
    const existing = (await query(`SELECT * FROM subjects WHERE LOWER(code) = LOWER($1) OR id = $2 LIMIT 1`, [key, key])).rows[0];
    if (!existing) return res.status(404).json({ message: 'Subject not found' });
    const name = String(req.body?.name || req.body?.subjectName || existing.name).trim();
    const code = String(req.body?.code || req.body?.subjectCode || existing.code).trim().toUpperCase();
    await query(`UPDATE subjects SET name = $1, code = $2, updated_at = $3 WHERE id = $4`, [name, code, new Date().toISOString(), existing.id]);
    await writeSubjectToSheet('UPDATE', { name, code, oldCode: existing.code });
    res.json({ id: existing.id, name, code, subjectName: name, subjectCode: code });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.delete('/subjects/:code', async (req, res) => {
  const key = req.params.code;
  const existing = (await query(`SELECT * FROM subjects WHERE LOWER(code) = LOWER($1) OR id = $2 LIMIT 1`, [key, key])).rows[0];
  if (!existing) return res.status(404).json({ message: 'Subject not found' });
  await query(`UPDATE subjects SET is_active = 0, updated_at = $1 WHERE id = $2`, [new Date().toISOString(), existing.id]);
  await writeSubjectToSheet('DELETE', { code: existing.code });
  res.json({ message: 'Subject deleted successfully' });
});

// --- EMPLOYEES & TEACHERS ---

router.get('/employees', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM prime_employees ORDER BY name ASC`);
  res.json(
    rows.map((e) => ({
      id: e.employee_id,
      employeeId: e.employee_id,
      name: e.name,
      department: e.department,
      subDepartment: e.sub_department,
      designation: e.role,
      role: e.role,
      email: e.email,
      phone: e.contact,
      status: e.status,
    }))
  );
});

router.post('/employees', async (req, res) => {
  const b = req.body || {};
  await query(
    `INSERT INTO prime_employees (employee_id, name, department, role, email, contact, status) VALUES ($1, $2, $3, $4, $5, $6, 'Active')`,
    [b.employeeId, b.name, b.department || 'ACADEMIC', b.designation || '', b.email || '', b.phone || '']
  );
  res.status(201).json({ id: b.employeeId, ...b });
});

router.get('/teachers', async (_req, res) => {
  const { rows } = await query(
    `SELECT * FROM prime_employees WHERE LOWER(department) LIKE '%academic%' OR LOWER(sub_department) LIKE '%teach%' OR LOWER(role) LIKE '%teach%' ORDER BY name ASC`
  );
  res.json(
    rows.map((e) => ({
      id: e.employee_id,
      teacherId: e.employee_id,
      name: e.name,
      email: e.email,
      department: e.department,
      role: e.role,
      status: e.status,
    }))
  );
});

export default router;
