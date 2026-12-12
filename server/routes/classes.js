import express from 'express';
import { query } from '../db.js';
import { writeClassScheduleToSheet } from '../sheetsWriters.js';

const router = express.Router();

function timeToMinutes(t) {
  if (!t || !String(t).includes(':')) return 0;
  const [h, m] = String(t).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function getWeekDay(dateStr) {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const d = new Date(dateStr);
  return Number.isNaN(d.getTime()) ? 'Monday' : days[d.getDay()];
}

function toRecurringDto(r) {
  return {
    id: r.id,
    batchId: r.batch,
    batch: r.batch,
    weekDay: r.week_day || null,
    timeSlot: r.time_slot,
    subject: r.subject,
    dutyType: r.duty_type || 'Teaching',
    classRoom: r.class_room || '',
    teacherId: r.teacher_id || '',
    teacherName: r.teacher_name || '',
    updatedAt: r.updated_at,
    updatedBy: r.updated_by,
  };
}

router.get('/classes/bootstrap', async (_req, res) => {
  try {
    const [empRes, batchRes, subRes, wtRes, recRes] = await Promise.all([
      query(`SELECT * FROM prime_employees WHERE LOWER(department) LIKE '%academic%' OR LOWER(sub_department) LIKE '%teach%' OR LOWER(role) LIKE '%teach%' ORDER BY name ASC`),
      query(`SELECT * FROM batches WHERE is_active = 1 ORDER BY name ASC`),
      query(`SELECT * FROM subjects WHERE is_active = 1 ORDER BY name ASC`),
      query(`SELECT * FROM teacher_work_times ORDER BY teacher_name ASC`),
      query(`SELECT * FROM recurring_schedules ORDER BY batch ASC, time_slot ASC`),
    ]);

    res.json({
      teachers: empRes.rows.map((e) => ({ id: e.employee_id, teacherId: e.employee_id, name: e.name, email: e.email })),
      batches: batchRes.rows.map((b) => ({ id: b.id, name: b.name, classRoom: b.class_room || '' })),
      subjects: subRes.rows.map((s) => ({ id: s.id, name: s.name, code: s.code })),
      workTimes: wtRes.rows.map((w) => ({
        teacherId: w.teacher_id,
        teacherName: w.teacher_name,
        startTime: w.start_time,
        endTime: w.end_time,
        startMinutes: w.start_minutes,
        endMinutes: w.end_minutes,
      })),
      recurring: recRes.rows.map(toRecurringDto),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/classes/recurring', async (req, res) => {
  const batchId = req.query.batchId;
  const rows = batchId
    ? (await query(`SELECT * FROM recurring_schedules WHERE LOWER(batch) = LOWER($1) ORDER BY time_slot ASC`, [batchId])).rows
    : (await query(`SELECT * FROM recurring_schedules ORDER BY batch ASC, time_slot ASC`)).rows;
  res.json(rows.map(toRecurringDto));
});

router.post('/classes/recurring', async (req, res) => {
  try {
    const { batchId, weekDay = null, entries = [] } = req.body || {};
    const batch = (await query(`SELECT name FROM batches WHERE id = $1 OR LOWER(name) = LOWER($2) LIMIT 1`, [batchId, batchId])).rows[0]?.name || batchId;
    const now = new Date().toISOString();
    const user = req.user?.name || 'Academic Head';

    if (weekDay) {
      await query(`DELETE FROM recurring_schedules WHERE LOWER(batch) = LOWER($1) AND LOWER(week_day) = LOWER($2)`, [batch, weekDay]);
    } else {
      await query(`DELETE FROM recurring_schedules WHERE LOWER(batch) = LOWER($1) AND (week_day IS NULL OR week_day = '')`, [batch]);
    }

    const sheetRows = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const id = e.id || `rec_${Date.now()}_${i}`;
      await query(
        `INSERT INTO recurring_schedules (id, batch, week_day, time_slot, subject, duty_type, class_room, teacher_id, teacher_name, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, batch, weekDay || '', e.timeSlot || '', e.subject || '', e.dutyType || 'Teaching', e.classRoom || '', e.teacherId || '', e.teacherName || '', now, user]
      );
      sheetRows.push([id, batch, weekDay || '', e.timeSlot || '', e.subject || '', e.dutyType || 'Teaching', e.classRoom || '', e.teacherId || '', e.teacherName || '', now, user]);
    }

    await writeClassScheduleToSheet('RecurringSchedule', sheetRows, (row, headers) => {
      const bIdx = headers.findIndex((h) => h.toLowerCase() === 'batch');
      const wIdx = headers.findIndex((h) => h.toLowerCase() === 'weekday');
      return String(row[bIdx] || '').toLowerCase() === String(batch).toLowerCase() &&
        String(row[wIdx] || '').toLowerCase() === String(weekDay || '').toLowerCase();
    });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/classes/schedule/:date', async (req, res) => {
  const date = req.params.date;
  const weekDay = getWeekDay(date);
  const [rec, ovr, mrg] = await Promise.all([
    query(`SELECT * FROM recurring_schedules WHERE LOWER(week_day) = LOWER($1) OR week_day = '' OR week_day IS NULL`, [weekDay]),
    query(`SELECT * FROM partial_schedules WHERE date = $1`, [date]),
    query(`SELECT * FROM merged_classes WHERE date = $1`, [date]),
  ]);
  res.json({
    recurring: rec.rows.map(toRecurringDto),
    overrides: ovr.rows.map((p) => ({
      id: p.id, date: p.date, batch: p.batch, timeSlot: p.time_slot, subject: p.subject,
      dutyType: p.duty_type, classRoom: p.class_room, originalTeacherId: p.original_teacher_id,
      replacementTeacherId: p.replacement_teacher_id, reason: p.reason,
    })),
    merged: mrg.rows.map((m) => ({
      id: m.id, date: m.date, originalBatch: m.original_batch, mergedBatch: m.merged_batch,
      timeSlot: m.time_slot, subject: m.subject, dutyType: m.duty_type, classRoom: m.class_room,
      teacherId: m.teacher_id, teacherName: m.teacher_name, reason: m.reason, status: m.status,
    })),
  });
});

router.get('/classes/partial/:date', async (req, res) => {
  const { rows } = await query(`SELECT * FROM partial_schedules WHERE date = $1`, [req.params.date]);
  res.json(rows.map((p) => ({
    id: p.id, date: p.date, batch: p.batch, timeSlot: p.time_slot, subject: p.subject,
    dutyType: p.duty_type, classRoom: p.class_room, originalTeacherId: p.original_teacher_id,
    replacementTeacherId: p.replacement_teacher_id, reason: p.reason,
  })));
});

router.post('/classes/partial', async (req, res) => {
  const b = req.body || {};
  const id = `part_${Date.now()}`;
  const now = new Date().toISOString();
  const user = req.user?.name || 'Academic Head';
  await query(
    `INSERT INTO partial_schedules (id, date, batch, time_slot, subject, duty_type, class_room, original_teacher_id, replacement_teacher_id, reason, created_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [id, b.date || '', b.batch || '', b.timeSlot || '', b.subject || '', b.dutyType || '', b.classRoom || '', b.originalTeacherId || '', b.replacementTeacherId || '', b.reason || '', now, user]
  );
  await writeClassScheduleToSheet('PartialSchedule', [[id, b.date || '', b.batch || '', b.timeSlot || '', b.subject || '', b.dutyType || '', b.classRoom || '', b.originalTeacherId || '', b.replacementTeacherId || '', b.reason || '', now, user]]);
  res.status(201).json({ id, ...b });
});

router.get('/classes/work-time', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM teacher_work_times ORDER BY teacher_name ASC`);
  res.json(rows.map((w) => ({
    teacherId: w.teacher_id, teacherName: w.teacher_name, startTime: w.start_time,
    endTime: w.end_time, startMinutes: w.start_minutes, endMinutes: w.end_minutes,
  })));
});

router.post('/classes/work-time', async (req, res) => {
  const { teacherId, startTime, endTime } = req.body || {};
  const tName = (await query(`SELECT name FROM prime_employees WHERE employee_id = $1`, [teacherId])).rows[0]?.name || teacherId;
  const sMin = timeToMinutes(startTime);
  const eMin = timeToMinutes(endTime);
  const now = new Date().toISOString();
  const user = req.user?.name || 'Academic Head';
  await query(
    `INSERT INTO teacher_work_times (teacher_id, teacher_name, start_time, end_time, start_minutes, end_minutes, updated_at, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (teacher_id) DO UPDATE SET teacher_name = EXCLUDED.teacher_name, start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time, start_minutes = EXCLUDED.start_minutes, end_minutes = EXCLUDED.end_minutes, updated_at = EXCLUDED.updated_at`,
    [teacherId, tName, startTime, endTime, sMin, eMin, now, user]
  );
  await writeClassScheduleToSheet('TeacherWorkTime', [[teacherId, tName, startTime, endTime, String(sMin), String(eMin), now, user]], (row) => String(row[0] || '') === String(teacherId));
  res.json({ teacherId, teacherName: tName, startTime, endTime, startMinutes: sMin, endMinutes: eMin });
});

router.delete('/classes/work-time/:teacherId', async (req, res) => {
  await query(`DELETE FROM teacher_work_times WHERE teacher_id = $1`, [req.params.teacherId]);
  await writeClassScheduleToSheet('TeacherWorkTime', [], (row) => String(row[0] || '') === String(req.params.teacherId));
  res.json({ success: true });
});

router.get('/classes/absences', async (_req, res) => {
  const { rows } = await query(`SELECT * FROM teacher_absences ORDER BY start_date DESC`);
  res.json(rows.map((a) => ({
    id: a.id, teacherId: a.teacher_id, teacherName: a.teacher_name,
    startDate: a.start_date, endDate: a.end_date, absenceType: a.absence_type, reason: a.reason,
  })));
});

router.post('/classes/absences', async (req, res) => {
  const b = req.body || {};
  const tName = b.teacherName || (await query(`SELECT name FROM prime_employees WHERE employee_id = $1`, [b.teacherId])).rows[0]?.name || '';
  const id = `abs_${Date.now()}`;
  const now = new Date().toISOString();
  await query(
    `INSERT INTO teacher_absences (id, teacher_id, teacher_name, start_date, end_date, absence_type, reason, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, b.teacherId || '', tName, b.startDate || '', b.endDate || b.startDate || '', b.absenceType || 'Leave', b.reason || '', now]
  );
  await writeClassScheduleToSheet('TeacherAbsence', [[b.teacherId || '', tName, b.startDate || '', b.endDate || b.startDate || '', b.absenceType || 'Leave', b.reason || '', now]]);
  res.status(201).json({ id, ...b, teacherName: tName });
});

router.get('/classes/merged/:date', async (req, res) => {
  const { rows } = await query(`SELECT * FROM merged_classes WHERE date = $1`, [req.params.date]);
  res.json(rows.map((m) => ({
    id: m.id, date: m.date, originalBatch: m.original_batch, mergedBatch: m.merged_batch,
    timeSlot: m.time_slot, subject: m.subject, dutyType: m.duty_type, classRoom: m.class_room,
    teacherId: m.teacher_id, teacherName: m.teacher_name, reason: m.reason, status: m.status,
  })));
});

router.post('/classes/merged', async (req, res) => {
  const b = req.body || {};
  const id = `mrg_${Date.now()}`;
  const now = new Date().toISOString();
  const user = req.user?.name || 'Academic Head';
  await query(
    `INSERT INTO merged_classes (id, date, original_batch, merged_batch, time_slot, subject, duty_type, class_room, teacher_id, teacher_name, reason, status, created_at, created_by, updated_at, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Active', $12, $13, $12, $13)`,
    [id, b.date || '', b.originalBatch || '', b.mergedBatch || '', b.timeSlot || '', b.subject || '', b.dutyType || 'Teaching', b.classRoom || '', b.teacherId || '', b.teacherName || '', b.reason || '', now, user]
  );
  await writeClassScheduleToSheet('MergedClasses', [[id, b.date || '', b.originalBatch || '', b.mergedBatch || '', b.timeSlot || '', b.subject || '', b.dutyType || 'Teaching', b.classRoom || '', b.teacherId || '', b.teacherName || '', b.reason || '', 'Active', now, user, now, user]]);
  res.status(201).json({ id, ...b });
});

router.delete('/classes/merged/:id', async (req, res) => {
  await query(`DELETE FROM merged_classes WHERE id = $1`, [req.params.id]);
  await writeClassScheduleToSheet('MergedClasses', [], (row) => String(row[0] || '') === String(req.params.id));
  res.json({ success: true });
});

router.get('/classes/sunday/:date', async (req, res) => {
  const { rows } = await query(`SELECT * FROM sunday_duties WHERE date = $1`, [req.params.date]);
  res.json(rows.map((s) => ({
    id: s.id, date: s.date, roomNumber: s.room_number, timeSlot: s.time_slot,
    startTime: s.start_time, endTime: s.end_time, teacher: s.teacher, remarks: s.remarks,
  })));
});

router.post('/classes/sunday', async (req, res) => {
  const { date, entries = [] } = req.body || {};
  await query(`DELETE FROM sunday_duties WHERE date = $1`, [date]);
  const sheetRows = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const id = `sun_${Date.now()}_${i}`;
    await query(
      `INSERT INTO sunday_duties (id, date, room_number, time_slot, start_time, end_time, teacher, remarks) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, date, e.roomNumber || '', e.timeSlot || '', e.startTime || '', e.endTime || '', e.teacher || '', e.remarks || '']
    );
    sheetRows.push([date, e.roomNumber || '', e.timeSlot || '', e.startTime || '', e.endTime || '', e.teacher || '', e.remarks || '']);
  }
  await writeClassScheduleToSheet('SundayDutySchedule', sheetRows, (row) => String(row[0] || '') === String(date));
  res.json({ success: true });
});

router.delete('/classes/sunday/:id', async (req, res) => {
  await query(`DELETE FROM sunday_duties WHERE id = $1`, [req.params.id]);
  res.json({ success: true });
});

router.get('/classes/analytics/free-time', async (req, res) => {
  const date = String(req.query.date || new Date().toISOString().split('T')[0]);
  const teacherId = req.query.teacherId ? String(req.query.teacherId) : null;
  const weekDay = getWeekDay(date);

  const [empRes, recRes, ovrRes, mrgRes, absRes, wtRes] = await Promise.all([
    query(`SELECT employee_id, name FROM prime_employees WHERE LOWER(department) LIKE '%academic%' OR LOWER(role) LIKE '%teach%' ORDER BY name ASC`),
    query(`SELECT * FROM recurring_schedules WHERE LOWER(week_day) = LOWER($1) OR week_day = '' OR week_day IS NULL`, [weekDay]),
    query(`SELECT * FROM partial_schedules WHERE date = $1`, [date]),
    query(`SELECT * FROM merged_classes WHERE date = $1`, [date]),
    query(`SELECT * FROM teacher_absences WHERE start_date <= $1 AND end_date >= $1`, [date]),
    query(`SELECT * FROM teacher_work_times`),
  ]);

  const wtMap = new Map(wtRes.rows.map((w) => [w.teacher_id, w]));
  const absMap = new Map(absRes.rows.map((a) => [a.teacher_id, a]));
  const teachers = teacherId ? empRes.rows.filter((t) => t.employee_id === teacherId) : empRes.rows;

  res.json(teachers.map((t) => {
    const wt = wtMap.get(t.employee_id);
    const totalSlots = wt && wt.end_minutes > wt.start_minutes ? Math.max(1, Math.round((wt.end_minutes - wt.start_minutes) / 60)) : 6;
    const abs = absMap.get(t.employee_id);
    if (abs) {
      return { teacherId: t.employee_id, teacherName: t.name, utilization: 0, busySlots: 0, totalSlots, onLeave: true, leaveReason: abs.reason || 'Leave' };
    }
    const busy = new Set();
    recRes.rows.filter((r) => r.teacher_id === t.employee_id && r.time_slot).forEach((r) => busy.add(r.time_slot));
    ovrRes.rows.forEach((o) => {
      if (o.original_teacher_id === t.employee_id) busy.delete(o.time_slot);
      if (o.replacement_teacher_id === t.employee_id && o.time_slot) busy.add(o.time_slot);
    });
    mrgRes.rows.filter((m) => m.teacher_id === t.employee_id && m.time_slot).forEach((m) => busy.add(m.time_slot));
    const busySlots = busy.size;
    return {
      teacherId: t.employee_id,
      teacherName: t.name,
      utilization: Math.round((busySlots / totalSlots) * 100),
      busySlots,
      totalSlots,
      onLeave: false,
      leaveReason: '',
    };
  }));
});

router.get('/classes/analytics/available', async (req, res) => {
  const date = String(req.query.date || new Date().toISOString().split('T')[0]);
  const timeSlot = String(req.query.timeSlot || '').trim();
  const weekDay = getWeekDay(date);

  const [empRes, recRes, absRes] = await Promise.all([
    query(`SELECT employee_id, name, role FROM prime_employees WHERE LOWER(department) LIKE '%academic%' OR LOWER(role) LIKE '%teach%' ORDER BY name ASC`),
    query(`SELECT * FROM recurring_schedules WHERE (LOWER(week_day) = LOWER($1) OR week_day = '' OR week_day IS NULL) AND time_slot = $2`, [weekDay, timeSlot]),
    query(`SELECT * FROM teacher_absences WHERE start_date <= $1 AND end_date >= $1`, [date]),
  ]);

  const busyIds = new Set(recRes.rows.map((r) => r.teacher_id));
  const absIds = new Set(absRes.rows.map((a) => a.teacher_id));
  res.json(
    empRes.rows
      .filter((t) => !busyIds.has(t.employee_id) && !absIds.has(t.employee_id))
      .map((t) => ({ id: t.employee_id, teacherId: t.employee_id, name: t.name, role: t.role }))
  );
});

export default router;
