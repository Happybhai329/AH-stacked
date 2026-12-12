import express from 'express';
import { query } from '../db.js';
import { fetchRemoteExamTypes } from '../googleSheets.js';
import { writeExamTypeToSheet, writeHeadAssignmentToSheet, writeSyllabusToSheet } from '../sheetsWriters.js';

const router = express.Router();

// --- HEADS & SYLLABUS ---

router.get('/heads/bootstrap', async (_req, res) => {
  try {
    const [headRes, empRes, batchRes, subRes] = await Promise.all([
      query(`SELECT * FROM heads_assignments ORDER BY assigned_date DESC`),
      query(`SELECT employee_id, name, department, role FROM prime_employees ORDER BY name ASC`),
      query(`SELECT id, name, subjects_csv FROM batches WHERE is_active = 1 ORDER BY name ASC`),
      query(`SELECT id, name, code FROM subjects WHERE is_active = 1 ORDER BY name ASC`),
    ]);

    const mappedHeads = headRes.rows.map((h) => ({
      id: h.id,
      assignmentType: h.assignment_type,
      targetName: h.target_name,
      subjectName: h.assignment_type === 'Subject' ? h.target_name : '',
      batchName: h.assignment_type === 'Batch' ? h.target_name : '',
      headName: h.head_name,
      headEmployeeId: h.head_employee_id,
      assignedDate: h.assigned_date,
      assignedBy: h.assigned_by,
    }));

    res.json({
      subjectHeads: mappedHeads.filter((h) => String(h.assignmentType || '').toLowerCase() === 'subject'),
      batchHeads: mappedHeads.filter((h) => String(h.assignmentType || '').toLowerCase() === 'batch'),
      employees: empRes.rows.map((e) => ({ id: e.employee_id, employeeId: e.employee_id, name: e.name, department: e.department, role: e.role })),
      batches: batchRes.rows.map((b) => ({ id: b.id, name: b.name, subjectsCsv: b.subjects_csv })),
      subjects: subRes.rows,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/heads/subject', async (req, res) => {
  const b = req.body || {};
  const id = `head_sub_${Date.now()}`;
  const payload = {
    assignmentType: 'Subject',
    targetName: b.subjectName || b.targetName || '',
    headName: b.headName || '',
    headEmployeeId: b.headEmployeeId || '',
    assignedDate: b.assignedDate || new Date().toLocaleDateString('en-US'),
    assignedBy: req.user?.name || 'Academic Head',
  };
  await query(
    `INSERT INTO heads_assignments (id, assignment_type, target_name, head_name, head_employee_id, assigned_date, assigned_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, payload.assignmentType, payload.targetName, payload.headName, payload.headEmployeeId, payload.assignedDate, payload.assignedBy]
  );
  await writeHeadAssignmentToSheet('UPSERT', payload);
  res.status(201).json({ id, ...payload });
});

router.post('/heads/batch', async (req, res) => {
  const b = req.body || {};
  const id = `head_bat_${Date.now()}`;
  const payload = {
    assignmentType: 'Batch',
    targetName: b.batchName || b.targetName || '',
    headName: b.headName || '',
    headEmployeeId: b.headEmployeeId || '',
    assignedDate: b.assignedDate || new Date().toLocaleDateString('en-US'),
    assignedBy: req.user?.name || 'Academic Head',
  };
  await query(
    `INSERT INTO heads_assignments (id, assignment_type, target_name, head_name, head_employee_id, assigned_date, assigned_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, payload.assignmentType, payload.targetName, payload.headName, payload.headEmployeeId, payload.assignedDate, payload.assignedBy]
  );
  await writeHeadAssignmentToSheet('UPSERT', payload);
  res.status(201).json({ id, ...payload });
});

router.delete('/heads/subject/:id', async (req, res) => {
  const existing = (await query(`SELECT * FROM heads_assignments WHERE id = $1`, [req.params.id])).rows[0];
  await query(`DELETE FROM heads_assignments WHERE id = $1`, [req.params.id]);
  if (existing) await writeHeadAssignmentToSheet('DELETE', { assignmentType: existing.assignment_type, targetName: existing.target_name, headEmployeeId: existing.head_employee_id });
  res.json({ success: true });
});

router.delete('/heads/batch/:id', async (req, res) => {
  const existing = (await query(`SELECT * FROM heads_assignments WHERE id = $1`, [req.params.id])).rows[0];
  await query(`DELETE FROM heads_assignments WHERE id = $1`, [req.params.id]);
  if (existing) await writeHeadAssignmentToSheet('DELETE', { assignmentType: existing.assignment_type, targetName: existing.target_name, headEmployeeId: existing.head_employee_id });
  res.json({ success: true });
});

router.get('/heads/syllabus', async (req, res) => {
  const { batchName = '', subjectName = '' } = req.query;
  const conditions = [];
  const params = [];
  if (batchName) {
    params.push(batchName);
    conditions.push(`LOWER(batch_name) = LOWER($${params.length})`);
  }
  if (subjectName) {
    params.push(subjectName);
    conditions.push(`LOWER(subject_name) = LOWER($${params.length})`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(`SELECT * FROM syllabus_modules ${where} ORDER BY module_number ASC`, params);
  res.json(rows.map((m) => ({
    id: m.id,
    subjectName: m.subject_name,
    batchName: m.batch_name,
    moduleNumber: m.module_number,
    moduleTitle: m.module_title,
    chapterName: m.chapter_name,
    moduleDescription: m.module_description,
    dueDate: m.due_date,
    status: m.status || 'Pending',
    lastUpdated: m.last_updated,
  })));
});

router.post('/heads/syllabus', async (req, res) => {
  const b = req.body || {};
  const id = b.id || `syl_${Date.now()}`;
  const now = new Date().toISOString();
  await query(
    `INSERT INTO syllabus_modules (id, subject_name, batch_name, module_number, module_title, chapter_name, module_description, due_date, status, last_updated)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (id) DO UPDATE SET subject_name=EXCLUDED.subject_name, batch_name=EXCLUDED.batch_name, module_number=EXCLUDED.module_number, module_title=EXCLUDED.module_title, chapter_name=EXCLUDED.chapter_name, module_description=EXCLUDED.module_description, due_date=EXCLUDED.due_date, status=EXCLUDED.status, last_updated=EXCLUDED.last_updated`,
    [id, b.subjectName || '', b.batchName || '', String(b.moduleNumber || ''), b.moduleTitle || '', b.chapterName || '', b.moduleDescription || '', b.dueDate || '', b.status || 'Pending', now]
  );
  await writeSyllabusToSheet('UPSERT', b);
  res.status(201).json({ id, ...b, lastUpdated: now });
});

router.delete('/heads/syllabus/:id', async (req, res) => {
  const existing = (await query(`SELECT * FROM syllabus_modules WHERE id = $1`, [req.params.id])).rows[0];
  await query(`DELETE FROM syllabus_modules WHERE id = $1`, [req.params.id]);
  if (existing) await writeSyllabusToSheet('DELETE', { subjectName: existing.subject_name, batchName: existing.batch_name, moduleNumber: existing.module_number });
  res.json({ success: true });
});

router.get('/heads/syllabus/overview', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM syllabus_modules`);
  const map = new Map();
  for (const m of rows) {
    const key = `${m.batch_name}|${m.subject_name}`;
    if (!map.has(key)) {
      map.set(key, {
        batchName: m.batch_name,
        subjectName: m.subject_name,
        totalModules: 0,
        completedModules: 0,
        pendingModules: 0,
        moduleCount: 0,
        completedCount: 0,
        pendingCount: 0,
        latestStatus: 'Pending',
        lastUpdated: m.last_updated || new Date().toISOString(),
      });
    }
    const stat = map.get(key);
    stat.totalModules += 1;
    stat.moduleCount += 1;
    if (String(m.status || '').toLowerCase() === 'completed') {
      stat.completedModules += 1;
      stat.completedCount += 1;
    } else {
      stat.pendingModules += 1;
      stat.pendingCount += 1;
    }
  }
  const out = Array.from(map.values()).map((s) => ({
    ...s,
    latestStatus: s.pendingModules === 0 && s.totalModules > 0 ? 'Completed' : 'Pending',
  }));
  res.json(out);
});

router.get('/heads/syllabus/pdf', async (req, res) => {
  const { batchName = '', subjectName = '' } = req.query;
  const { rows } = await query(
    `SELECT * FROM syllabus_modules WHERE LOWER(batch_name) = LOWER($1) AND LOWER(subject_name) = LOWER($2) ORDER BY module_number ASC`,
    [batchName, subjectName]
  );
  const html = `<html><head><style>body{font-family:Arial,sans-serif;padding:24px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ddd;padding:8px;text-align:left}th{background:#f5f5f5}</style></head><body><h1>Syllabus</h1><h3>Batch: ${batchName} | Subject: ${subjectName}</h3><table><thead><tr><th>Module #</th><th>Title</th><th>Chapter</th><th>Description</th><th>Due Date</th><th>Status</th></tr></thead><tbody>${rows.map((m) => `<tr><td>${m.module_number}</td><td>${m.module_title}</td><td>${m.chapter_name}</td><td>${m.module_description}</td><td>${m.due_date}</td><td>${m.status}</td></tr>`).join('')}</tbody></table></body></html>`;
  res.json({
    fileName: `Syllabus_${batchName}_${subjectName}.html`,
    mimeType: 'text/html',
    base64: Buffer.from(html).toString('base64'),
  });
});

// --- EXAMS ---

function formatExamRow(e) {
  let parsed = [];
  try {
    parsed = typeof e.subjects_with_marks === 'string' ? JSON.parse(e.subjects_with_marks) : (e.subjects_with_marks || []);
  } catch {
    parsed = [];
  }
  return {
    id: e.id,
    sheetId: e.sheet_id,
    name: e.name,
    subjectsWithMarks: parsed,
    updatedAt: e.updated_at,
  };
}

router.get('/exams', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM exam_types ORDER BY name ASC`);
  res.json(rows.map(formatExamRow));
});

router.post('/exams', async (req, res) => {
  try {
    const { id, name, subjectsWithMarks = [] } = req.body || {};
    const now = new Date().toISOString();
    const recordId = id || `exam_${Date.now()}`;
    const existing = id ? (await query(`SELECT * FROM exam_types WHERE id = $1`, [id])).rows[0] : null;
    const sheetId = existing?.sheet_id || String(Date.now());
    const jsonStr = JSON.stringify(subjectsWithMarks);

    await query(
      `INSERT INTO exam_types (id, sheet_id, name, subjects_with_marks, updated_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, subjects_with_marks = EXCLUDED.subjects_with_marks, updated_at = EXCLUDED.updated_at`,
      [recordId, sheetId, name, jsonStr, now]
    );
    await writeExamTypeToSheet('UPSERT', { id: recordId, sheetId, name, subjectsWithMarks });
    res.json({ id: recordId, sheetId, name, subjectsWithMarks, updatedAt: now });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.delete('/exams/:id', async (req, res) => {
  const existing = (await query(`SELECT * FROM exam_types WHERE id = $1`, [req.params.id])).rows[0];
  await query(`DELETE FROM exam_types WHERE id = $1`, [req.params.id]);
  if (existing) await writeExamTypeToSheet('DELETE', { id: existing.id, sheetId: existing.sheet_id });
  res.json({ success: true });
});

router.get('/exams/bootstrap', async (_req, res) => {
  const remote = await fetchRemoteExamTypes().catch(() => []);
  let imported = 0;
  const now = new Date().toISOString();
  for (const r of remote) {
    if (!r.name) continue;
    const id = r.sheetId ? `exam_${r.sheetId}` : `exam_${r.rowNumber}`;
    await query(
      `INSERT INTO exam_types (id, sheet_id, name, subjects_with_marks, updated_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, subjects_with_marks = EXCLUDED.subjects_with_marks, updated_at = EXCLUDED.updated_at`,
      [id, r.sheetId || String(r.rowNumber), r.name, r.subjectsWithMarks || '[]', now]
    );
    imported++;
  }
  res.json({ imported, skipped: 0 });
});

export default router;
