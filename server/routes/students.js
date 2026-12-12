import express from 'express';
import { query } from '../db.js';
import {
  BACKFILL_FIELDS,
  buildDatabaseDuplicateKey,
  buildStudentMatchKey,
  DB_DUPLICATE_MATCH_FIELDS,
  findNonConflictingBestMatches,
  isClassFourFiveSix,
  normalizeDateValue,
  normalizeStudentIdComparable,
  parseMobileNumbers,
  STUDENT_MATCH_FIELDS,
} from '../studentMatch.js';
import {
  appendBatchHistoryToSheet,
  writeArchiveAndDeleteStudentRow,
  writeBackfillCellsToSheet,
  writeCancelStudentToSheet,
  writeDeleteAdmissionFromSheet,
  writeEnrollStudentToSheet,
  writeSyncStudentIdsToSheet,
  writeUpdateStudentToSheet,
} from '../googleSheets.js';

const router = express.Router();

function toStudentDto(r) {
  return {
    id: r.id,
    rowNumber: r.row_number,
    timestamp: r.timestamp || '',
    studentId: r.student_id || '',
    startSession: r.start_session || '',
    endSession: r.end_session || '',
    dateOfApplication: r.date_of_application || '',
    studentName: r.student_name || '',
    fatherName: r.father_name || '',
    dob: r.dob || '',
    mobileNumbers: parseMobileNumbers(r.mobile_numbers),
    email: r.email || '',
    motherName: r.mother_name || '',
    category: r.category || '',
    fatherOccupation: r.father_occupation || '',
    defenceService: r.defence_service || '',
    jobDescription: r.job_description || '',
    class: r.class || '',
    presentSchool: r.present_school || '',
    batchId: r.batch_id || '',
    batchName: r.batch_name || '',
    additionalLanguage: r.additional_language || '',
    program: r.program || '',
    status: r.status || 'ACTIVE',
  };
}

function toAdmissionDto(r) {
  return {
    id: r.id,
    rowNumber: r.row_number,
    timestamp: r.timestamp || '',
    studentId: r.student_id || '',
    startSession: r.start_session || '',
    endSession: r.end_session || '',
    dateOfApplication: r.date_of_application || '',
    studentName: r.student_name || '',
    fatherName: r.father_name || '',
    dob: r.dob || '',
    mobileNumbers: parseMobileNumbers(r.mobile_numbers),
    email: r.email || '',
    motherName: r.mother_name || '',
    category: r.category || '',
    fatherOccupation: r.father_occupation || '',
    defenceService: r.defence_service || '',
    jobDescription: r.job_description || '',
    class: r.class || '',
    presentSchool: r.present_school || '',
    program: r.program || '',
    status: r.status || 'PENDING',
  };
}

// GET /students
router.get('/students', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(5000, Math.max(1, parseInt(req.query.limit, 10) || 500));
    const offset = (page - 1) * limit;
    const search = String(req.query.search || '').trim().toLowerCase();
    const batchId = String(req.query.batchId || '').trim();
    const status = String(req.query.status || '').trim();

    const conditions = ['deleted_at IS NULL'];
    const params = [];

    if (status) {
      params.push(status);
      conditions.push(`status = $${params.length}`);
    }
    if (batchId) {
      params.push(batchId);
      const p1 = params.length;
      params.push(batchId.toLowerCase());
      const p2 = params.length;
      conditions.push(`(batch_id = $${p1} OR LOWER(batch_name) = $${p2})`);
    }
    if (search) {
      params.push(`%${search}%`);
      const p = params.length;
      conditions.push(
        `(LOWER(student_name) LIKE $${p} OR LOWER(student_id) LIKE $${p} OR LOWER(father_name) LIKE $${p} OR LOWER(mother_name) LIKE $${p} OR LOWER(mobile_numbers) LIKE $${p})`
      );
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const countRes = await query(`SELECT COUNT(*) AS cnt FROM students ${whereClause}`, params);
    const total = Number(countRes.rows[0]?.cnt || 0);

    const dataParams = [...params, limit, offset];
    const rowsRes = await query(
      `SELECT * FROM students ${whereClause} ORDER BY student_name ASC LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams
    );

    res.json({
      data: rowsRes.rows.map(toStudentDto),
      meta: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /students/active
router.get('/students/active', async (req, res) => {
  req.query.status = 'ACTIVE';
  const rows = (await query(`SELECT * FROM students WHERE deleted_at IS NULL AND status = 'ACTIVE' ORDER BY student_name ASC`)).rows;
  res.json({
    data: rows.map(toStudentDto),
    meta: { total: rows.length, page: 1, limit: rows.length || 500, totalPages: 1 },
  });
});

// GET /students/admissions
router.get('/students/admissions', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM admissions WHERE deleted_at IS NULL ORDER BY row_number DESC`);
  res.json(rows.map(toAdmissionDto));
});

// GET /students/new (replicates code.gs getNewStudents comparing Admissions vs students_database & cancel_admission)
router.get('/students/new', async (_req, res) => {
  try {
    const [admRes, stuRes, canRes] = await Promise.all([
      query(`SELECT * FROM admissions WHERE deleted_at IS NULL AND status = 'PENDING' ORDER BY row_number DESC`),
      query(`SELECT * FROM students WHERE deleted_at IS NULL`),
      query(`SELECT * FROM cancelled_admissions`),
    ]);

    const dbRows = stuRes.rows.map(toStudentDto);
    const canRows = canRes.rows.map((c) => ({
      studentId: c.student_id || '',
      studentName: c.student_name || '',
      fatherName: c.father_name || '',
      motherName: c.mother_name || '',
      dob: c.dob || '',
      mobileNumbers: c.mobile_numbers || '',
      email: c.email || '',
      category: c.category || '',
      fatherOccupation: c.father_occupation || '',
      defenceService: c.defence_service || '',
      jobDescription: c.job_description || '',
      class: c.class || '',
      presentSchool: c.present_school || '',
      startSession: c.start_session || '',
      endSession: c.end_session || '',
      dateOfApplication: c.date_of_application || '',
    }));

    const enrolledIds = new Set();
    const cancelledIds = new Set();
    const dbMatchMap = new Map();

    for (const r of dbRows) {
      const nid = normalizeStudentIdComparable(r.studentId);
      if (nid) enrolledIds.add(nid);
      const key = buildStudentMatchKey(r);
      if (key) {
        if (!dbMatchMap.has(key)) dbMatchMap.set(key, []);
        dbMatchMap.get(key).push(r);
      }
    }
    for (const c of canRows) {
      const nid = normalizeStudentIdComparable(c.studentId);
      if (nid) cancelledIds.add(nid);
    }

    const allMatchRows = [...dbRows, ...canRows];
    const possibleDuplicates = [];
    const newStudents = [];

    for (const rawAdm of admRes.rows) {
      const adm = toAdmissionDto(rawAdm);
      const normSid = normalizeStudentIdComparable(adm.studentId);
      if (normSid && (enrolledIds.has(normSid) || cancelledIds.has(normSid))) continue;

      const matchKey = buildStudentMatchKey(adm);
      let matches = [];
      if (matchKey && dbMatchMap.has(matchKey)) {
        matches = dbMatchMap.get(matchKey).map((row) => ({ row, compared: STUDENT_MATCH_FIELDS.length }));
      } else {
        matches = findNonConflictingBestMatches(adm, allMatchRows, 3);
      }

      const mismatched = matches.filter((m) => normalizeStudentIdComparable(m.row.studentId) !== normSid);
      if (mismatched.length > 0) {
        const first = mismatched[0].row;
        possibleDuplicates.push({
          id: adm.id,
          studentName: adm.studentName,
          studentId: adm.studentId,
          status: 'possible_duplicate',
          duplicateOfId: first.studentId,
          duplicateOfName: first.studentName,
          duplicateCount: mismatched.length,
          admissionRowNumber: adm.rowNumber || adm.id,
          fullData: adm,
        });
      } else {
        newStudents.push({
          id: adm.id,
          studentName: adm.studentName,
          studentId: adm.studentId,
          status: 'new',
          admissionRowNumber: adm.rowNumber || adm.id,
          fullData: adm,
        });
      }
    }

    res.json([...possibleDuplicates, ...newStudents]);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /students/sync-preview
router.get('/students/sync-preview', async (_req, res) => {
  try {
    const [admRes, stuRes] = await Promise.all([
      query(`SELECT * FROM admissions WHERE deleted_at IS NULL`),
      query(`SELECT * FROM students WHERE deleted_at IS NULL`),
    ]);
    const admissions = admRes.rows.map(toAdmissionDto);
    const dbRows = stuRes.rows.map(toStudentDto);

    const dbMatchMap = new Map();
    for (const r of dbRows) {
      const k = buildStudentMatchKey(r);
      if (k) {
        if (!dbMatchMap.has(k)) dbMatchMap.set(k, []);
        dbMatchMap.get(k).push(r);
      }
    }

    const mismatches = [];
    let totalMatches = 0;
    let ambiguousCount = 0;

    for (const adm of admissions) {
      const admNormId = normalizeStudentIdComparable(adm.studentId);
      if (!admNormId) continue;

      const key = buildStudentMatchKey(adm);
      let candidates = [];
      let matchType = 'strict';
      let matchedFields = STUDENT_MATCH_FIELDS.length;

      if (key && dbMatchMap.has(key)) {
        candidates = dbMatchMap.get(key);
      } else {
        const relaxed = findNonConflictingBestMatches(adm, dbRows, 3);
        if (relaxed.length > 0) {
          matchType = 'relaxed';
          matchedFields = relaxed[0].compared;
          candidates = relaxed.map((x) => x.row);
        }
      }

      if (candidates.length === 0) continue;
      if (candidates.length > 1) ambiguousCount++;
      const matched = candidates[0];
      const dbNormId = normalizeStudentIdComparable(matched.studentId);

      if (admNormId !== dbNormId) {
        mismatches.push({
          id: matched.id,
          rowNumber: matched.rowNumber,
          studentName: matched.studentName,
          fatherName: matched.fatherName,
          mobile: matched.mobileNumbers,
          oldId: matched.studentId,
          newId: adm.studentId,
          studentId: matched.studentId,
          matchedFields,
          matchType,
        });
      } else {
        totalMatches++;
      }
    }

    res.json({
      totalMatches,
      totalMismatches: mismatches.length,
      ambiguousCount,
      mismatches,
      admissionsCount: admissions.length,
      databaseCount: dbRows.length,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /students/sync
router.post('/students/sync', async (_req, res) => {
  try {
    const [admRes, stuRes] = await Promise.all([
      query(`SELECT * FROM admissions WHERE deleted_at IS NULL`),
      query(`SELECT * FROM students WHERE deleted_at IS NULL`),
    ]);
    const admissions = admRes.rows.map(toAdmissionDto);
    const dbRows = stuRes.rows.map(toStudentDto);

    const dbMatchMap = new Map();
    for (const r of dbRows) {
      const k = buildStudentMatchKey(r);
      if (k) {
        if (!dbMatchMap.has(k)) dbMatchMap.set(k, []);
        dbMatchMap.get(k).push(r);
      }
    }

    const sheetUpdates = [];
    let updated = 0;

    for (const adm of admissions) {
      const admNormId = normalizeStudentIdComparable(adm.studentId);
      if (!admNormId) continue;

      const key = buildStudentMatchKey(adm);
      let matched = null;
      if (key && dbMatchMap.has(key)) matched = dbMatchMap.get(key)[0];
      else {
        const relaxed = findNonConflictingBestMatches(adm, dbRows, 3);
        if (relaxed.length > 0) matched = relaxed[0].row;
      }

      if (matched && admNormId !== normalizeStudentIdComparable(matched.studentId)) {
        await query(`UPDATE students SET student_id = $1, updated_at = $2 WHERE id = $3`, [
          adm.studentId,
          new Date().toISOString(),
          matched.id,
        ]);
        await query(`UPDATE admissions SET status = 'ENROLLED', updated_at = $1 WHERE id = $2`, [
          new Date().toISOString(),
          adm.id,
        ]);
        sheetUpdates.push({ rowNumber: matched.rowNumber, oldId: matched.studentId, newId: adm.studentId });
        updated++;
      }
    }

    if (sheetUpdates.length > 0) {
      await writeSyncStudentIdsToSheet(sheetUpdates);
    }

    res.json({ success: true, message: `Synced ${updated} student ID(s).`, updated });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /students/duplicates
router.get('/students/duplicates', async (_req, res) => {
  try {
    const { rows } = await query(`SELECT * FROM students WHERE deleted_at IS NULL ORDER BY row_number ASC`);
    const dbRows = rows.map(toStudentDto);
    const map = new Map();
    for (const row of dbRows) {
      const key = buildDatabaseDuplicateKey(row);
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row);
    }

    const groups = [];
    for (const [key, groupRows] of map.entries()) {
      if (groupRows.length < 2) continue;
      groups.push({
        duplicateKey: key,
        count: groupRows.length,
        rows: groupRows.map((row) => ({
          id: row.id,
          rowNumber: row.rowNumber || row.id,
          studentId: row.studentId,
          studentName: row.studentName,
          motherName: row.motherName,
          fatherName: row.fatherName,
          mobile: row.mobileNumbers,
          email: row.email,
          dob: row.dob,
          class: row.class,
          batchName: row.batchName,
          duplicateKey: key,
          matchedData: DB_DUPLICATE_MATCH_FIELDS.map((f) => ({ field: f, value: row[f] || '' })),
        })),
      });
    }

    res.json({
      totalRows: dbRows.length,
      totalDuplicateGroups: groups.length,
      totalDuplicateRows: groups.reduce((acc, g) => acc + g.count, 0),
      groups,
      matchedOnFields: DB_DUPLICATE_MATCH_FIELDS,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /students/backfill (Data Retracer from code.gs)
router.post('/students/backfill', async (req, res) => {
  try {
    const dryRun = Boolean(req.body?.dryRun);
    const [admRes, stuRes] = await Promise.all([
      query(`SELECT * FROM admissions WHERE deleted_at IS NULL`),
      query(`SELECT * FROM students WHERE deleted_at IS NULL`),
    ]);
    const admissions = admRes.rows.map(toAdmissionDto);
    const students = stuRes.rows.map(toStudentDto);

    const admById = new Map();
    const admByKey = new Map();
    for (const a of admissions) {
      const nid = normalizeStudentIdComparable(a.studentId);
      if (nid) admById.set(nid, a);
      const k = buildStudentMatchKey(a);
      if (k) {
        if (!admByKey.has(k)) admByKey.set(k, []);
        admByKey.get(k).push(a);
      }
    }

    const colMap = {
      startSession: 'start_session',
      endSession: 'end_session',
      dateOfApplication: 'date_of_application',
      studentName: 'student_name',
      fatherName: 'father_name',
      dob: 'dob',
      mobileNumbers: 'mobile_numbers',
      email: 'email',
      motherName: 'mother_name',
      category: 'category',
      fatherOccupation: 'father_occupation',
      defenceService: 'defence_service',
      jobDescription: 'job_description',
      class: 'class',
      presentSchool: 'present_school',
      program: 'program',
    };

    const patches = [];
    let matchedRows = 0;

    for (const s of students) {
      const nid = normalizeStudentIdComparable(s.studentId);
      let adm = nid ? admById.get(nid) : null;
      if (!adm) {
        const k = buildStudentMatchKey(s);
        if (k && admByKey.has(k)) adm = admByKey.get(k)[0];
        else {
          const relaxed = findNonConflictingBestMatches(s, admissions, 3);
          if (relaxed.length > 0) adm = relaxed[0].row;
        }
      }
      if (!adm) continue;
      matchedRows++;

      const fieldsToFill = {};
      for (const f of BACKFILL_FIELDS) {
        const cur = String(s[f] || '').trim();
        const src = String(adm[f] || '').trim();
        if (!cur && src) fieldsToFill[f] = src;
      }
      if (Object.keys(fieldsToFill).length > 0) {
        patches.push({ id: s.id, rowNumber: s.rowNumber, studentId: s.studentId, studentName: s.studentName, fields: fieldsToFill });
      }
    }

    if (!dryRun && patches.length > 0) {
      const now = new Date().toISOString();
      for (const p of patches) {
        const sets = [];
        const vals = [];
        for (const [field, val] of Object.entries(p.fields)) {
          const dbCol = colMap[field];
          if (!dbCol) continue;
          vals.push(val);
          sets.push(`${dbCol} = $${vals.length}`);
        }
        vals.push(now);
        sets.push(`updated_at = $${vals.length}`);
        vals.push(p.id);
        await query(`UPDATE students SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
      }
      await writeBackfillCellsToSheet(patches);
    }

    res.json({
      success: true,
      dryRun,
      totalStudents: students.length,
      matchedRows,
      updatedRows: patches.length,
      updatedFieldsCount: patches.reduce((acc, p) => acc + Object.keys(p.fields).length, 0),
      patches: patches.slice(0, 50),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /students/batch-history/:studentId
router.get('/students/batch-history/:studentId', async (req, res) => {
  const sid = req.params.studentId;
  const { rows } = await query(
    `SELECT * FROM batch_change_history WHERE LOWER(student_id) = LOWER($1) ORDER BY id DESC`,
    [sid]
  );
  res.json(
    rows.map((r) => ({
      id: r.id,
      studentId: r.student_id,
      studentName: r.student_name,
      previousBatch: r.previous_batch,
      newBatch: r.new_batch,
      dateOfChange: r.date_of_change,
      changedByName: r.changed_by || 'Admin',
    }))
  );
});

// POST /students/batch-change
router.post('/students/batch-change', async (req, res) => {
  try {
    const { studentId, newBatchId } = req.body || {};
    if (!studentId || !newBatchId) return res.status(400).json({ message: 'studentId and newBatchId are required' });

    const stuRes = await query(
      `SELECT * FROM students WHERE (id = $1 OR LOWER(student_id) = LOWER($2)) AND deleted_at IS NULL LIMIT 1`,
      [studentId, studentId]
    );
    const student = stuRes.rows[0];
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const batchRes = await query(
      `SELECT * FROM batches WHERE (id = $1 OR LOWER(name) = LOWER($2)) LIMIT 1`,
      [newBatchId, newBatchId]
    );
    const targetBatch = batchRes.rows[0];
    if (!targetBatch) return res.status(404).json({ message: 'Target batch not found' });

    if (student.batch_id === targetBatch.id || student.batch_name === targetBatch.name) {
      return res.json({ success: true, message: 'Student is already in this batch.' });
    }

    const now = new Date().toISOString();
    const prevBatch = student.batch_name || '';
    const changedBy = req.user?.name || req.body?.changedBy || 'Academic Head';

    await query(
      `UPDATE students SET batch_id = $1, batch_name = $2, updated_at = $3 WHERE id = $4`,
      [targetBatch.id, targetBatch.name, now, student.id]
    );
    await query(
      `INSERT INTO batch_change_history (id, student_id, student_name, previous_batch, new_batch, date_of_change, changed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [`hist_${Date.now()}`, student.student_id, student.student_name, prevBatch, targetBatch.name, now, changedBy]
    );

    await writeUpdateStudentToSheet(student.student_id, { batchName: targetBatch.name, studentName: student.student_name }, prevBatch, changedBy);
    res.json({ success: true, message: `Student batch changed successfully to ${targetBatch.name}.` });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /students/student-id/:studentId
router.get('/students/student-id/:studentId', async (req, res) => {
  const { rows } = await query(`SELECT * FROM students WHERE LOWER(student_id) = LOWER($1) AND deleted_at IS NULL LIMIT 1`, [req.params.studentId]);
  if (!rows[0]) return res.status(404).json({ message: 'Student not found' });
  res.json(toStudentDto(rows[0]));
});

// GET /students/:id
router.get('/students/:id', async (req, res) => {
  const { rows } = await query(`SELECT * FROM students WHERE (id = $1 OR LOWER(student_id) = LOWER($2)) AND deleted_at IS NULL LIMIT 1`, [req.params.id, req.params.id]);
  if (!rows[0]) return res.status(404).json({ message: 'Student not found' });
  res.json(toStudentDto(rows[0]));
});

// POST /students (Enroll new student)
router.post('/students', async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.studentName || !b.studentId) {
      return res.status(400).json({ message: 'studentName and studentId are required' });
    }
    if (isClassFourFiveSix(b.class) && !String(b.additionalLanguage || '').trim()) {
      return res.status(400).json({ message: 'Additional language is required for Class 4, 5, or 6 students' });
    }

    let batchName = b.batchName || '';
    let batchId = b.batchId || '';
    if (batchId) {
      const br = await query(`SELECT * FROM batches WHERE id = $1 OR LOWER(name) = LOWER($2) LIMIT 1`, [batchId, batchId]);
      if (br.rows[0]) {
        batchId = br.rows[0].id;
        batchName = br.rows[0].name;
      } else {
        batchName = batchName || batchId;
      }
    }

    const now = new Date().toISOString();
    const id = `stu_${Date.now()}`;
    await query(
      `INSERT INTO students (id, row_number, timestamp, student_id, start_session, end_session, date_of_application, student_name, father_name, dob, mobile_numbers, email, mother_name, category, father_occupation, defence_service, job_description, class, present_school, batch_id, batch_name, additional_language, program, status, deleted_at, updated_at)
       VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, 'ACTIVE', NULL, $23)`,
      [
        id, now, b.studentId, b.startSession || '', b.endSession || '', b.dateOfApplication || '',
        b.studentName, b.fatherName || '', normalizeDateValue(b.dob) || '', b.mobileNumbers || '',
        b.email || '', b.motherName || '', b.category || '', b.fatherOccupation || '',
        b.defenceService || '', b.jobDescription || '', b.class || '', b.presentSchool || '',
        batchId, batchName, b.additionalLanguage || '', b.program || '', now,
      ]
    );

    // Mark matching admission ENROLLED locally (without deleting from Admissions sheet, matching code.gs)
    await query(`UPDATE admissions SET status = 'ENROLLED', updated_at = $1 WHERE LOWER(student_id) = LOWER($2)`, [now, b.studentId]);

    const changedBy = req.user?.name || 'Academic Head';
    if (batchName) {
      await query(
        `INSERT INTO batch_change_history (id, student_id, student_name, previous_batch, new_batch, date_of_change, changed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [`hist_${Date.now()}`, b.studentId, b.studentName, '', batchName, now, changedBy]
      );
    }

    await writeEnrollStudentToSheet({ ...b, batchName, changedBy });

    const created = (await query(`SELECT * FROM students WHERE id = $1`, [id])).rows[0];
    res.status(201).json(toStudentDto(created));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// PUT /students/:id
router.put('/students/:id', async (req, res) => {
  try {
    const existingRes = await query(`SELECT * FROM students WHERE (id = $1 OR LOWER(student_id) = LOWER($2)) AND deleted_at IS NULL LIMIT 1`, [req.params.id, req.params.id]);
    const existing = existingRes.rows[0];
    if (!existing) return res.status(404).json({ message: 'Student not found' });

    const b = req.body || {};
    let batchName = b.batchName !== undefined ? b.batchName : existing.batch_name;
    let batchId = b.batchId !== undefined ? b.batchId : existing.batch_id;
    if (b.batchId && b.batchId !== existing.batch_id) {
      const br = await query(`SELECT * FROM batches WHERE id = $1 OR LOWER(name) = LOWER($2) LIMIT 1`, [b.batchId, b.batchId]);
      if (br.rows[0]) {
        batchId = br.rows[0].id;
        batchName = br.rows[0].name;
      }
    }

    const next = {
      startSession: b.startSession ?? existing.start_session,
      endSession: b.endSession ?? existing.end_session,
      studentName: b.studentName ?? existing.student_name,
      fatherName: b.fatherName ?? existing.father_name,
      dob: b.dob !== undefined ? normalizeDateValue(b.dob) : existing.dob,
      mobileNumbers: b.mobileNumbers ?? existing.mobile_numbers,
      email: b.email ?? existing.email,
      motherName: b.motherName ?? existing.mother_name,
      category: b.category ?? existing.category,
      fatherOccupation: b.fatherOccupation ?? existing.father_occupation,
      defenceService: b.defenceService ?? existing.defence_service,
      jobDescription: b.jobDescription ?? existing.job_description,
      class: b.class ?? existing.class,
      presentSchool: b.presentSchool ?? existing.present_school,
      batchId,
      batchName,
      additionalLanguage: b.additionalLanguage ?? existing.additional_language,
      program: b.program ?? existing.program,
    };

    const now = new Date().toISOString();
    await query(
      `UPDATE students SET start_session=$1, end_session=$2, student_name=$3, father_name=$4, dob=$5, mobile_numbers=$6, email=$7, mother_name=$8, category=$9, father_occupation=$10, defence_service=$11, job_description=$12, class=$13, present_school=$14, batch_id=$15, batch_name=$16, additional_language=$17, program=$18, updated_at=$19 WHERE id=$20`,
      [
        next.startSession, next.endSession, next.studentName, next.fatherName, next.dob,
        next.mobileNumbers, next.email, next.motherName, next.category, next.fatherOccupation,
        next.defenceService, next.jobDescription, next.class, next.presentSchool,
        next.batchId, next.batchName, next.additionalLanguage, next.program, now, existing.id,
      ]
    );

    const changedBy = req.user?.name || 'Academic Head';
    if (next.batchName && next.batchName !== existing.batch_name) {
      await query(
        `INSERT INTO batch_change_history (id, student_id, student_name, previous_batch, new_batch, date_of_change, changed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [`hist_${Date.now()}`, existing.student_id, next.studentName, existing.batch_name || '', next.batchName, now, changedBy]
      );
    }

    await writeUpdateStudentToSheet(existing.student_id, next, existing.batch_name, changedBy);
    const updated = (await query(`SELECT * FROM students WHERE id = $1`, [existing.id])).rows[0];
    res.json(toStudentDto(updated));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /students/:id (Cancel admission & move to cancel_admission)
router.delete('/students/:id', async (req, res) => {
  try {
    const existingRes = await query(`SELECT * FROM students WHERE (id = $1 OR LOWER(student_id) = LOWER($2)) AND deleted_at IS NULL LIMIT 1`, [req.params.id, req.params.id]);
    const existing = existingRes.rows[0];
    if (!existing) return res.status(404).json({ message: 'Student not found' });

    const cancelledBy = req.user?.name || 'Academic Head';
    const reason = req.body?.reason || 'Cancelled by admin from active students';
    const now = new Date().toISOString();

    await query(
      `INSERT INTO cancelled_admissions (id, cancelled_at, cancelled_by, cancel_reason, timestamp, student_id, start_session, end_session, date_of_application, student_name, father_name, dob, mobile_numbers, email, mother_name, category, father_occupation, defence_service, job_description, class, present_school, batch_name, additional_language, program)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
      [
        `can_${Date.now()}`, now, cancelledBy, reason, existing.timestamp, existing.student_id,
        existing.start_session, existing.end_session, existing.date_of_application, existing.student_name,
        existing.father_name, existing.dob, existing.mobile_numbers, existing.email, existing.mother_name,
        existing.category, existing.father_occupation, existing.defence_service, existing.job_description,
        existing.class, existing.present_school, existing.batch_name, existing.additional_language, existing.program,
      ]
    );
    await query(`UPDATE students SET deleted_at = $1, status = 'CANCELLED', updated_at = $1 WHERE id = $2`, [now, existing.id]);
    await writeCancelStudentToSheet(existing.student_id, reason, cancelledBy);

    res.json({ success: true, message: 'Student admission cancelled and archived successfully' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /students/admissions/:id
router.delete('/students/admissions/:id', async (req, res) => {
  const { rows } = await query(`SELECT * FROM admissions WHERE id = $1 OR row_number = $2 LIMIT 1`, [req.params.id, parseInt(req.params.id, 10) || -1]);
  if (rows[0]) {
    await query(`UPDATE admissions SET deleted_at = $1, status = 'CANCELLED' WHERE id = $2`, [new Date().toISOString(), rows[0].id]);
    await writeDeleteAdmissionFromSheet(rows[0].student_id, rows[0].row_number);
  }
  res.json({ success: true, message: 'Admission entry deleted successfully.' });
});

// DELETE /students/admissions/duplicate/:id?studentId=...
// Supports both:
// 1) Enroll New Students -> Delete Entry from BOTH Admissions & students_database
// 2) DB Duplicate Check -> Archive & delete duplicate student row from students_database
router.delete('/students/admissions/duplicate/:id', async (req, res) => {
  try {
    const idParam = req.params.id;
    const studentId = String(req.query.studentId || '').trim();
    const now = new Date().toISOString();

    const admRes = await query(`SELECT * FROM admissions WHERE id = $1 OR row_number = $2 LIMIT 1`, [idParam, parseInt(idParam, 10) || -1]);
    if (admRes.rows[0]) {
      const adm = admRes.rows[0];
      await query(`UPDATE admissions SET deleted_at = $1, status = 'CANCELLED' WHERE id = $2`, [now, adm.id]);
      await writeDeleteAdmissionFromSheet(adm.student_id, adm.row_number);
      if (studentId) {
        const stuRes = await query(`SELECT * FROM students WHERE LOWER(student_id) = LOWER($1) AND deleted_at IS NULL`, [studentId]);
        for (const s of stuRes.rows) {
          await query(`UPDATE students SET deleted_at = $1, status = 'CANCELLED' WHERE id = $2`, [now, s.id]);
          await writeArchiveAndDeleteStudentRow(s.row_number, s.student_id, 'Duplicate admission entry deleted', s.batch_name);
        }
      }
      return res.json({ success: true, message: 'Duplicate entry deleted from Admissions and Students Database.' });
    }

    // DB Duplicate Check case: delete exact duplicate student row by rowNumber / id
    const stuRes = await query(
      `SELECT * FROM students WHERE (id = $1 OR row_number = $2 OR LOWER(student_id) = LOWER($3)) AND deleted_at IS NULL LIMIT 1`,
      [idParam, parseInt(idParam, 10) || -1, studentId]
    );
    if (stuRes.rows[0]) {
      const s = stuRes.rows[0];
      await query(`UPDATE students SET deleted_at = $1, status = 'DELETED' WHERE id = $2`, [now, s.id]);
      await writeArchiveAndDeleteStudentRow(s.row_number, s.student_id, 'Exact duplicate removed', s.batch_name);
      return res.json({ success: true, message: 'Duplicate student row archived and deleted.' });
    }

    res.status(404).json({ message: 'Duplicate entry not found' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

export default router;
