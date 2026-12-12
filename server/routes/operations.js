import express from 'express';
import { query } from '../db.js';
import { normalizeDateValue } from '../studentMatch.js';
import { writeCallRecordToSheet, writeGrievanceToSheet, writeRequisitionToSheet } from '../sheetsWriters.js';

const router = express.Router();

function toComplaintDto(c) {
  return {
    complaintId: c.complaint_id,
    studentId: c.student_id,
    studentName: c.student_name,
    parentEmail: c.parent_email,
    department: c.department,
    complaintType: c.complaint_type,
    complaintText: c.complaint_text,
    priority: c.priority,
    status: c.status,
    assignedTo: c.assigned_to,
    hodResponse: c.hod_response,
    employeeResponse: c.employee_response,
    createdDate: c.created_date,
    lastUpdated: c.last_updated,
    resolutionDate: c.resolution_date,
    fatherName: c.father_name,
    motherName: c.mother_name,
    complainantName: c.complainant_name,
    complainantRelation: c.complainant_relation,
    complainantMobile: c.complainant_mobile,
    expectedResolutionDate: c.expected_resolution_date,
    resolvedDate: c.resolved_date,
    createdById: c.created_by_id,
    createdByName: c.created_by_name,
  };
}

// =========================
// GRIEVANCE ENDPOINTS
// =========================

router.get('/grievance/dashboard', async (_req, res) => {
  try {
    const [cmpRes, callRes] = await Promise.all([
      query(`SELECT * FROM grievance_complaints WHERE deleted_at IS NULL ORDER BY last_updated DESC`),
      query(`SELECT * FROM call_records ORDER BY created_at DESC LIMIT 100`),
    ]);
    const complaints = cmpRes.rows.map(toComplaintDto);
    const todayKey = new Date().toISOString().split('T')[0];
    const pendingCalls = complaints
      .filter((c) => c.status !== 'RESOLVED' && c.status !== 'CLOSED')
      .map((c) => ({
        complaintId: c.complaintId,
        studentName: c.studentName,
        complainantMobile: c.complainantMobile || '',
        department: c.department,
        priority: c.priority,
        status: c.status,
      }));

    res.json({
      totalComplaints: complaints.length,
      pendingComplaints: complaints.filter((c) => c.status === 'PENDING').length,
      inProgressComplaints: complaints.filter((c) => c.status === 'IN PROGRESS').length,
      highPriorityCount: complaints.filter((c) => c.priority === 'HIGH PRIORITY').length,
      pendingCallsToday: pendingCalls.length,
      callStats: {
        total: callRes.rows.filter((r) => normalizeDateValue(r.call_date) === todayKey).length,
        completed: callRes.rows.filter((r) => r.call_status === 'COMPLETED').length,
      },
      pendingCalls,
      recentCallLogs: callRes.rows.slice(0, 50).map((r) => ({
        createdAt: r.created_at,
        callDate: r.call_date,
        complaintId: r.complaint_id || r.task_key,
        studentName: r.student_name,
        callStatus: r.call_status,
      })),
      complaints,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/grievance/complaints', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM grievance_complaints WHERE deleted_at IS NULL ORDER BY created_date DESC`);
  res.json(rows.map(toComplaintDto));
});

router.get('/grievance/complaints/search', async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (q.length < 2) return res.json([]);
  const { rows } = await query(
    `SELECT * FROM grievance_complaints WHERE deleted_at IS NULL AND (LOWER(complaint_id) LIKE $1 OR LOWER(student_name) LIKE $1 OR LOWER(student_id) LIKE $1 OR LOWER(department) LIKE $1)`,
    [`%${q}%`]
  );
  res.json(rows.map(toComplaintDto));
});

router.get('/grievance/complaints/:complaintId', async (req, res) => {
  const { rows } = await query(`SELECT * FROM grievance_complaints WHERE complaint_id = $1 AND deleted_at IS NULL`, [req.params.complaintId]);
  if (!rows[0]) return res.status(404).json({ message: 'Complaint not found' });
  res.json(toComplaintDto(rows[0]));
});

router.post('/grievance/complaints', async (req, res) => {
  try {
    const d = req.body || {};
    const complaintId = d.complaintId || `PC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    const today = new Date().toLocaleDateString('en-US');
    const record = {
      complaintId,
      studentId: d.studentId || '',
      studentName: d.studentName || '',
      parentEmail: d.parentEmail || '',
      department: d.department || 'ACADEMIC',
      complaintType: d.complaintType || 'General',
      complaintText: d.complaintText || '',
      priority: d.priority || 'MEDIUM',
      status: d.status || 'PENDING',
      assignedTo: d.assignedTo || '',
      hodResponse: d.hodResponse || '',
      employeeResponse: d.employeeResponse || '',
      createdDate: today,
      lastUpdated: today,
      resolutionDate: '',
      fatherName: d.fatherName || '',
      motherName: d.motherName || '',
      complainantName: d.complainantName || '',
      complainantRelation: d.complainantRelation || '',
      complainantMobile: d.complainantMobile || '',
      expectedResolutionDate: d.expectedResolutionDate || '',
      resolvedDate: '',
      createdById: req.user?.id || d.createdById || '',
      createdByName: req.user?.name || d.createdByName || 'Academic Head',
    };

    await query(
      `INSERT INTO grievance_complaints (complaint_id, student_id, student_name, parent_email, department, complaint_type, complaint_text, priority, status, assigned_to, hod_response, employee_response, created_date, last_updated, resolution_date, father_name, mother_name, complainant_name, complainant_relation, complainant_mobile, expected_resolution_date, resolved_date, created_by_id, created_by_name, deleted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, NULL)`,
      [
        record.complaintId, record.studentId, record.studentName, record.parentEmail, record.department,
        record.complaintType, record.complaintText, record.priority, record.status, record.assignedTo,
        record.hodResponse, record.employeeResponse, record.createdDate, record.lastUpdated, record.resolutionDate,
        record.fatherName, record.motherName, record.complainantName, record.complainantRelation, record.complainantMobile,
        record.expectedResolutionDate, record.resolvedDate, record.createdById, record.createdByName,
      ]
    );
    await writeGrievanceToSheet('UPSERT', record);
    res.status(201).json(record);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.put('/grievance/complaints/:complaintId', async (req, res) => {
  const existing = (await query(`SELECT * FROM grievance_complaints WHERE complaint_id = $1`, [req.params.complaintId])).rows[0];
  if (!existing) return res.status(404).json({ message: 'Complaint not found' });
  const d = req.body || {};
  const nextStatus = d.status || existing.status;
  const today = new Date().toLocaleDateString('en-US');
  await query(
    `UPDATE grievance_complaints SET status=$1, priority=$2, assigned_to=$3, hod_response=$4, employee_response=$5, last_updated=$6, resolved_date=$7 WHERE complaint_id=$8`,
    [
      nextStatus, d.priority || existing.priority, d.assignedTo ?? existing.assigned_to,
      d.hodResponse ?? existing.hod_response, d.employeeResponse ?? existing.employee_response,
      today, nextStatus === 'RESOLVED' ? today : existing.resolved_date, existing.complaint_id,
    ]
  );
  const updated = toComplaintDto((await query(`SELECT * FROM grievance_complaints WHERE complaint_id = $1`, [existing.complaint_id])).rows[0]);
  await writeGrievanceToSheet('UPSERT', updated);
  res.json(updated);
});

router.delete('/grievance/complaints/:complaintId', async (req, res) => {
  await query(`UPDATE grievance_complaints SET deleted_at = $1 WHERE complaint_id = $2`, [new Date().toISOString(), req.params.complaintId]);
  await writeGrievanceToSheet('DELETE', { complaintId: req.params.complaintId });
  res.json({ success: true });
});

router.get('/grievance/pending-calls', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM grievance_complaints WHERE deleted_at IS NULL AND status != 'RESOLVED'`);
  res.json(rows.map(toComplaintDto));
});

router.get('/grievance/call-logs', async (req, res) => {
  const limit = parseInt(req.query.limit, 10) || 50;
  const { rows } = await query(`SELECT * FROM call_records ORDER BY created_at DESC LIMIT $1`, [limit]);
  res.json(rows.map((r) => ({
    id: r.id, callId: r.call_id, callDate: r.call_date, studentId: r.student_id, studentName: r.student_name,
    mobileNumber: r.mobile_number, callStatus: r.call_status, callOutcome: r.call_outcome, remarks: r.remarks, createdAt: r.created_at,
  })));
});

router.get('/grievance/callbacks', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM call_records WHERE call_status = 'CALLBACK_SCHEDULED' ORDER BY created_at DESC`);
  res.json(rows);
});

router.get('/grievance/call-summary', async (_req, res) => {
  const { rows } = await query(`SELECT call_status, COUNT(*) AS cnt FROM call_records GROUP BY call_status`);
  res.json(rows);
});

router.post('/grievance/calls', async (req, res) => {
  const b = req.body || {};
  const id = `CALL_${Date.now()}`;
  const now = new Date().toISOString();
  const rec = {
    id, callId: id, callDate: b.callDate || now.split('T')[0], studentId: b.studentId || '',
    studentName: b.studentName || '', fatherName: b.fatherName || '', mobileNumber: b.mobileNumber || b.complainantMobile || '',
    batch: b.batch || 'GRIEVANCE', taskType: 'GRIEVANCE', callStatus: b.callStatus || 'COMPLETED',
    callOutcome: b.callOutcome || '', dropMessageStatus: '', dropMessageContent: '',
    remarks: b.remarks || '', taskKey: b.complaintId || id, complaintId: b.complaintId || '',
    employeeId: req.user?.id || '', employeeName: req.user?.name || '', createdAt: now, updatedAt: now,
  };
  await query(
    `INSERT INTO call_records (id, call_id, call_date, student_id, student_name, father_name, mobile_number, batch, task_type, call_status, call_outcome, drop_message_status, drop_message_content, remarks, task_key, complaint_id, employee_id, employee_name, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [rec.id, rec.callId, rec.callDate, rec.studentId, rec.studentName, rec.fatherName, rec.mobileNumber, rec.batch, rec.taskType, rec.callStatus, rec.callOutcome, rec.dropMessageStatus, rec.dropMessageContent, rec.remarks, rec.taskKey, rec.complaintId, rec.employeeId, rec.employeeName, rec.createdAt, rec.updatedAt]
  );
  await writeCallRecordToSheet(rec);
  res.status(201).json(rec);
});

router.get('/grievance/calls/:complaintId', async (req, res) => {
  const { rows } = await query(`SELECT * FROM call_records WHERE complaint_id = $1 OR task_key = $1 ORDER BY created_at DESC`, [req.params.complaintId]);
  res.json(rows);
});

// =========================
// CALLING / TELECALLER ENDPOINTS
// =========================

router.get('/calling/dashboard', async (req, res) => {
  try {
    const dateKey = normalizeDateValue(req.query.date) || new Date().toISOString().split('T')[0];
    const batchFilter = String(req.query.batch || 'ALL');
    const taskTypeFilter = String(req.query.taskType || 'ALL');

    const [stuRes, attRes, hwRes, callRes] = await Promise.all([
      query(`SELECT student_id, student_name, father_name, mobile_numbers, batch_name FROM students WHERE deleted_at IS NULL`),
      query(`SELECT * FROM attendance_records WHERE LOWER(presence_type) LIKE '%absent%'`),
      query(`SELECT * FROM homework_details WHERE LOWER(status) IN ('incomplete', 'hw copy forget')`),
      query(`SELECT * FROM call_records ORDER BY created_at DESC`),
    ]);

    const stuMap = new Map(stuRes.rows.map((s) => [s.student_id, s]));
    const completedKeys = new Set(
      callRes.rows.filter((r) => r.call_status === 'COMPLETED' || r.call_status === 'RESOLVED').map((r) => r.task_key || r.call_id)
    );

    let pendingTasks = [];
    for (const a of attRes.rows) {
      const d = normalizeDateValue(a.date) || a.date;
      if (d !== dateKey) continue;
      const key = `ABSENT|${d}|${a.student_id}`;
      if (completedKeys.has(key)) continue;
      const stu = stuMap.get(a.student_id);
      pendingTasks.push({
        taskKey: key, callDate: d, taskType: 'ABSENT', studentId: a.student_id,
        studentName: a.student_name || stu?.student_name || 'Student',
        fatherName: stu?.father_name || 'Parent', mobile: stu?.mobile_numbers || '',
        batch: a.batch || stu?.batch_name || 'General',
        reason: a.call_reason || `Marked ABSENT on ${d}`,
        source: 'ATTENDANCE', status: 'PENDING',
      });
    }

    for (const h of hwRes.rows) {
      const d = normalizeDateValue(h.date) || h.date;
      if (d !== dateKey) continue;
      const key = `HOMEWORK|${d}|${h.student_id}`;
      if (completedKeys.has(key)) continue;
      const stu = stuMap.get(h.student_id);
      pendingTasks.push({
        taskKey: key, callDate: d, taskType: 'HOMEWORK', studentId: h.student_id,
        studentName: h.student_name || stu?.student_name || 'Student',
        fatherName: stu?.father_name || 'Parent', mobile: stu?.mobile_numbers || '',
        batch: h.batch || stu?.batch_name || 'General',
        reason: `HW ${h.status}: ${h.subject}`, source: 'HOMEWORK', status: 'PENDING',
      });
    }

    // Add manual pending call records
    callRes.rows.filter((r) => r.call_status === 'PENDING' && !completedKeys.has(r.task_key || r.call_id)).forEach((r) => {
      pendingTasks.push({
        taskKey: r.task_key || r.call_id, callDate: r.call_date, taskType: r.task_type || 'MANUAL',
        studentId: r.student_id, studentName: r.student_name, fatherName: r.father_name,
        mobile: r.mobile_number, batch: r.batch || 'GENERAL', reason: r.remarks || 'Follow-up call',
        source: 'MANUAL', status: 'PENDING',
      });
    });

    if (batchFilter !== 'ALL') pendingTasks = pendingTasks.filter((t) => t.batch.toLowerCase() === batchFilter.toLowerCase());
    const filteredTasks = taskTypeFilter !== 'ALL' ? pendingTasks.filter((t) => t.taskType === taskTypeFilter) : pendingTasks;

    const completedCalls = callRes.rows.filter((r) => r.call_status !== 'PENDING').map((r) => ({
      id: r.call_id || r.id,
      callDate: r.call_date,
      studentId: r.student_id,
      studentName: r.student_name,
      fatherName: r.father_name,
      mobile: r.mobile_number,
      batch: r.batch,
      taskType: r.task_type,
      callStatus: r.call_status,
      outcome: r.call_outcome,
      remarks: r.remarks,
      dropMessageContent: r.drop_message_content,
      createdAt: r.created_at,
    }));

    res.json({
      dateKey,
      pendingTasks: filteredTasks,
      completedCalls,
      summary: {
        absentPending: pendingTasks.filter((t) => t.taskType === 'ABSENT').length,
        homeworkPending: pendingTasks.filter((t) => t.taskType === 'HOMEWORK').length,
        manualPending: pendingTasks.filter((t) => t.taskType === 'MANUAL' || t.taskType === 'ANNOUNCEMENT').length,
        grievancePending: pendingTasks.filter((t) => t.taskType === 'GRIEVANCE').length,
        totalPending: pendingTasks.length,
        totalCompleted: completedCalls.length,
      },
      lastRefresh: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/calling/task/create', async (req, res) => {
  const b = req.body || {};
  const taskKey = `MANUAL|${Date.now()}`;
  const now = new Date().toISOString();
  await query(
    `INSERT INTO call_records (id, call_id, call_date, student_id, student_name, father_name, mobile_number, batch, task_type, call_status, remarks, task_key, employee_id, employee_name, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'PENDING',$10,$11,$12,$13,$14,$14)`,
    [taskKey, taskKey, b.callDate || now.split('T')[0], b.studentId || 'MANUAL', b.studentName || '', b.fatherName || '', b.mobile || '', b.batch || 'GENERAL', b.taskType || 'MANUAL', b.reason || '', taskKey, req.user?.id || '', req.user?.name || '', now]
  );
  res.status(201).json({ success: true, taskKey });
});

async function saveCallingUpdate(req, statusOverride) {
  const b = req.body || {};
  const id = `CALL_${Date.now()}`;
  const now = new Date().toISOString();
  const rec = {
    id, callId: id, callDate: b.callDate || now.split('T')[0], studentId: b.studentId || '',
    studentName: b.studentName || '', fatherName: b.fatherName || '', mobileNumber: b.mobile || b.mobileNumber || '',
    batch: b.batch || 'GENERAL', taskType: b.taskType || 'MANUAL',
    callStatus: statusOverride || b.callStatus || b.status || 'COMPLETED',
    callOutcome: b.outcome || b.callOutcome || 'Connected',
    dropMessageStatus: b.dropMessageContent ? 'SENT' : '',
    dropMessageContent: b.dropMessageContent || b.message || '',
    remarks: b.remarks || '', taskKey: b.taskKey || id, complaintId: '',
    employeeId: req.user?.id || '', employeeName: req.user?.name || '',
    createdAt: now, updatedAt: now,
  };
  await query(
    `INSERT INTO call_records (id, call_id, call_date, student_id, student_name, father_name, mobile_number, batch, task_type, call_status, call_outcome, drop_message_status, drop_message_content, remarks, task_key, complaint_id, employee_id, employee_name, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [rec.id, rec.callId, rec.callDate, rec.studentId, rec.studentName, rec.fatherName, rec.mobileNumber, rec.batch, rec.taskType, rec.callStatus, rec.callOutcome, rec.dropMessageStatus, rec.dropMessageContent, rec.remarks, rec.taskKey, rec.complaintId, rec.employeeId, rec.employeeName, rec.createdAt, rec.updatedAt]
  );
  await writeCallRecordToSheet(rec);
  return rec;
}

router.post('/calling/status/update', async (req, res) => res.json(await saveCallingUpdate(req)));
router.post('/calling/drop-message', async (req, res) => res.json(await saveCallingUpdate(req, 'DROP_MESSAGE_SENT')));
router.post('/calling/complete', async (req, res) => res.json(await saveCallingUpdate(req, 'COMPLETED')));

// =========================
// JOB REQUISITION ENDPOINTS
// =========================

router.get('/jobs/bootstrap', async (_req, res) => {
  const [deptRes, posRes, reqRes] = await Promise.all([
    query(`SELECT DISTINCT department_name FROM departments_auth WHERE department_name != '' ORDER BY department_name ASC`),
    query(`SELECT * FROM job_positions ORDER BY position_name ASC`),
    query(`SELECT * FROM job_requisitions ORDER BY timestamp DESC`),
  ]);

  const deptSet = new Set(deptRes.rows.map((d) => d.department_name));
  posRes.rows.forEach((p) => { if (p.department_name) deptSet.add(p.department_name); });

  res.json({
    departments: Array.from(deptSet).sort(),
    positions: posRes.rows.map((p) => ({
      positionId: p.position_id,
      positionName: p.position_name,
      departmentName: p.department_name,
      parentDepartment: p.parent_department,
    })),
    requisitions: reqRes.rows.map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      requesterEmpId: r.requester_emp_id,
      requesterDept: r.requester_dept,
      requesterPos: r.requester_pos,
      department: r.department,
      position: r.position,
      numCandidates: r.num_candidates,
      salary: r.salary,
      requiredBy: r.required_by,
      jobDescription: r.job_description,
      candidateRequirements: r.candidate_requirements,
      status: r.status,
    })),
  });
});

router.get('/jobs/requisitions', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM job_requisitions ORDER BY timestamp DESC`);
  res.json(rows.map((r) => ({
    id: r.id, timestamp: r.timestamp, requesterEmpId: r.requester_emp_id, requesterDept: r.requester_dept,
    requesterPos: r.requester_pos, department: r.department, position: r.position, numCandidates: r.num_candidates,
    salary: r.salary, requiredBy: r.required_by, jobDescription: r.job_description, candidateRequirements: r.candidate_requirements, status: r.status,
  })));
});

router.post('/jobs/requisitions', async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.requesterEmpId || !b.department || !b.position) {
      return res.status(400).json({ message: 'Requester Employee ID, Department, and Position are required.' });
    }
    const id = `req_${Date.now()}`;
    const timestamp = new Date().toLocaleString('en-US');
    await query(
      `INSERT INTO job_requisitions (id, timestamp, requester_emp_id, requester_dept, requester_pos, department, position, num_candidates, salary, required_by, job_description, candidate_requirements, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'Pending')`,
      [id, timestamp, b.requesterEmpId, b.requesterDept || '', b.requesterPos || '', b.department, b.position, Number(b.numCandidates || 1), String(b.salary || ''), b.requiredBy || '', b.jobDescription || '', b.candidateRequirements || '']
    );
    const synced = await writeRequisitionToSheet({ ...b, timestamp });
    res.status(201).json({
      status: synced ? 'Success' : 'PartialSuccess',
      message: synced ? 'Job requirement submitted successfully!' : 'Requirement saved locally (Google Sheet update pending).',
      data: b,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// =========================
// NOTIFICATIONS STUBS
// =========================
router.post('/notifications/whatsapp', (req, res) => res.json({ success: true, payload: req.body }));
router.post('/notifications/email', (req, res) => res.json({ success: true, payload: req.body }));
router.post('/notifications/daily-digest', (req, res) => res.json({ success: true, query: req.query }));
router.post('/notifications/test', (_req, res) => res.json({ success: true }));

export default router;
