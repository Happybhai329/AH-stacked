import express from 'express';
import { query } from '../db.js';
import { normalizeDateValue, normalizeStudentIdComparable } from '../studentMatch.js';

const router = express.Router();

const HW_POINTS = {
  COMPLETE: 10,
  'PARTIALLY COMPLETE': 7,
  'HALF COMPLETE': 5,
  INCOMPLETE: 2,
  'HW COPY FORGET': 1,
  ABSENT: 0,
};

const roundOne = (n) => Math.round((Number(n) || 0) * 10) / 10;

async function computePerformanceData({ fromDate, toDate, batchFilter = 'ALL' }) {
  const [stuRes, attRes, hwRes, resRes, cmpRes, headRes] = await Promise.all([
    query(`SELECT * FROM students WHERE deleted_at IS NULL`),
    query(`SELECT * FROM attendance_records`),
    query(`SELECT * FROM homework_details`),
    query(`SELECT * FROM test_results`),
    query(`SELECT * FROM student_complaints`),
    query(`SELECT * FROM heads_assignments WHERE LOWER(assignment_type) = 'batch'`),
  ]);

  const inDateRange = (dStr) => {
    if (!fromDate && !toDate) return true;
    const norm = normalizeDateValue(dStr);
    if (!norm) return true;
    if (fromDate && norm < fromDate) return false;
    if (toDate && norm > toDate) return false;
    return true;
  };

  const studentMap = {};
  const batchesSet = new Set();

  for (const s of stuRes.rows) {
    const sid = normalizeStudentIdComparable(s.student_id);
    if (!sid) continue;
    const batch = s.batch_name || 'Unassigned';
    if (batchFilter && batchFilter !== 'ALL' && batch.toLowerCase() !== batchFilter.toLowerCase()) continue;
    batchesSet.add(batch);
    studentMap[sid] = {
      id: sid,
      name: s.student_name || sid,
      batch,
      fatherName: s.father_name || '-',
      language: s.additional_language || 'English',
      mobile: s.mobile_numbers || '-',
      totalDays: 0,
      presentDays: 0,
      absentDays: 0,
      firstAttendanceDate: '',
      lastAttendanceDate: '',
      attendanceRecords: [],
      hwPoints: 0,
      countHw: 0,
      hwStatusCounts: {},
      totalObtainedMarks: 0,
      totalMaxMarks: 0,
      subjectStats: {},
    };
  }

  for (const a of attRes.rows) {
    if (!inDateRange(a.date)) continue;
    const sid = normalizeStudentIdComparable(a.student_id);
    const s = studentMap[sid];
    if (!s) continue;
    const d = normalizeDateValue(a.date) || a.date;
    const isPresent = String(a.presence_type || '').toUpperCase().includes('PRESENT');
    s.totalDays++;
    if (isPresent) s.presentDays++;
    else s.absentDays++;
    if (!s.firstAttendanceDate || d < s.firstAttendanceDate) s.firstAttendanceDate = d;
    if (!s.lastAttendanceDate || d > s.lastAttendanceDate) s.lastAttendanceDate = d;
    s.attendanceRecords.push({
      date: d,
      batch: a.batch || s.batch,
      presenceType: a.presence_type,
      teacherName: a.teacher_name || '',
    });
  }

  for (const h of hwRes.rows) {
    if (!inDateRange(h.date)) continue;
    const sid = normalizeStudentIdComparable(h.student_id);
    const s = studentMap[sid];
    if (!s) continue;
    const st = String(h.status || 'INCOMPLETE').trim().toUpperCase();
    const pts = HW_POINTS[st] !== undefined ? HW_POINTS[st] : 5;
    s.hwPoints += pts;
    s.countHw++;
    s.hwStatusCounts[st] = (s.hwStatusCounts[st] || 0) + 1;
  }

  const subjectByBatch = {};
  const testGroups = {};

  for (const r of resRes.rows) {
    if (!inDateRange(r.exam_date)) continue;
    const sid = normalizeStudentIdComparable(r.student_id);
    const s = studentMap[sid];
    if (!s) continue;
    const obt = Number(r.subject_obtained) || 0;
    const max = Number(r.subject_max) || (Number(r.exam_total_max) || 100);
    s.totalObtainedMarks += obt;
    s.totalMaxMarks += max > 0 ? max : 100;

    const subName = r.subject_name || 'General';
    if (!s.subjectStats[subName]) s.subjectStats[subName] = { sumObt: 0, sumMax: 0, count: 0 };
    s.subjectStats[subName].sumObt += obt;
    s.subjectStats[subName].sumMax += max;
    s.subjectStats[subName].count++;

    if (!subjectByBatch[s.batch]) subjectByBatch[s.batch] = {};
    if (!subjectByBatch[s.batch][subName]) subjectByBatch[s.batch][subName] = { sumObt: 0, sumMax: 0, count: 0 };
    subjectByBatch[s.batch][subName].sumObt += obt;
    subjectByBatch[s.batch][subName].sumMax += max;
    subjectByBatch[s.batch][subName].count++;

    const testKey = `${sid}|${r.exam_date}|${r.exam_type || r.test_id}`;
    testGroups[testKey] = {
      testId: r.test_id || r.exam_date,
      date: r.exam_date,
      examType: r.exam_type || 'Class Test',
      obtained: r.total_obtained || obt,
      max: r.exam_total_max || max,
    };
  }

  const headMap = {};
  for (const h of headRes.rows) headMap[h.target_name] = h.head_name;

  const students = [];
  const batchStats = {};
  for (const sid of Object.keys(studentMap)) {
    const s = studentMap[sid];
    const attPct = s.totalDays > 0 ? (s.presentDays / s.totalDays) * 100 : 0;
    const hwAvg = s.countHw > 0 ? ((s.hwPoints / s.countHw) / 10) * 100 : 0;
    const resPct = s.totalMaxMarks > 0 ? (s.totalObtainedMarks / s.totalMaxMarks) * 100 : 0;
    const weights = [
      { v: attPct, has: s.totalDays > 0 },
      { v: hwAvg, has: s.countHw > 0 },
      { v: resPct, has: s.totalMaxMarks > 0 },
    ].filter((x) => x.has);
    const overall = weights.length > 0 ? weights.reduce((a, b) => a + b.v, 0) / weights.length : 0;

    students.push({
      id: sid,
      name: s.name,
      batch: s.batch,
      attendance: roundOne(attPct),
      homework: roundOne(hwAvg),
      result: roundOne(resPct),
      overall: roundOne(overall),
    });

    if (!batchStats[s.batch]) {
      batchStats[s.batch] = { name: s.batch, totalOverall: 0, count: 0, attSum: 0, hwSum: 0, totalObtained: 0, totalMax: 0 };
    }
    const b = batchStats[s.batch];
    b.totalOverall += overall;
    b.attSum += attPct;
    b.hwSum += hwAvg;
    b.totalObtained += s.totalObtainedMarks;
    b.totalMax += s.totalMaxMarks;
    b.count++;
  }

  students.sort((a, b) => b.overall - a.overall);

  const batchRankings = Object.values(batchStats).map((d) => ({
    batch: d.name,
    headName: headMap[d.name] || '-',
    score: roundOne(d.totalOverall / Math.max(1, d.count)),
    att: roundOne(d.attSum / Math.max(1, d.count)),
    hw: roundOne(d.hwSum / Math.max(1, d.count)),
    res: roundOne(d.totalMax > 0 ? (d.totalObtained / d.totalMax) * 100 : 0),
    totalMarks: roundOne(d.totalMax),
  })).sort((a, b) => b.score - a.score);

  const subjectRankings = [];
  for (const bName of Object.keys(subjectByBatch)) {
    for (const sub of Object.keys(subjectByBatch[bName])) {
      const d = subjectByBatch[bName][sub];
      subjectRankings.push({
        batch: bName,
        subject: sub,
        avgPct: roundOne(d.sumMax > 0 ? (d.sumObt / d.sumMax) * 100 : 0),
        avgObtained: roundOne(d.sumObt / Math.max(1, d.count)),
        avgMax: roundOne(d.sumMax / Math.max(1, d.count)),
        tag: '',
      });
    }
  }
  subjectRankings.sort((a, b) => b.avgPct - a.avgPct);

  const complaintsByStudent = {};
  for (const c of cmpRes.rows) {
    const sid = normalizeStudentIdComparable(c.student_id);
    if (!sid) continue;
    if (!complaintsByStudent[sid]) complaintsByStudent[sid] = [];
    complaintsByStudent[sid].push({ date: c.date, text: c.complaint_text, status: c.status, pdf: c.pdf_link });
  }

  return {
    students,
    batches: Array.from(batchesSet).sort(),
    batchRankings,
    subjectRankings,
    studentMap,
    complaintsByStudent,
    testGroups,
  };
}

router.get('/performance/leaderboard', async (req, res) => {
  try {
    const { fromDate, toDate, batchFilter = 'ALL' } = req.query;
    const data = await computePerformanceData({ fromDate, toDate, batchFilter });
    res.json({
      students: data.students,
      batches: data.batches,
      batchRankings: data.batchRankings,
      subjectRankings: data.subjectRankings,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/performance/report/:studentId', async (req, res) => {
  try {
    const sid = normalizeStudentIdComparable(req.params.studentId);
    const { fromDate, toDate, batchFilter = 'ALL' } = req.query;
    const data = await computePerformanceData({ fromDate, toDate, batchFilter });
    const s = data.studentMap[sid];
    if (!s) return res.json({ error: `Student not found for ID: ${req.params.studentId}` });

    const rowSummary = data.students.find((x) => x.id === sid) || { attendance: 0, homework: 0, result: 0, overall: 0 };
    const subjectAnalytics = Object.entries(s.subjectStats).map(([subject, d]) => ({
      subject,
      avgPct: roundOne(d.sumMax > 0 ? (d.sumObt / d.sumMax) * 100 : 0),
      avgObtained: roundOne(d.sumObt / Math.max(1, d.count)),
      avgMax: roundOne(d.sumMax / Math.max(1, d.count)),
      totalObtained: roundOne(d.sumObt),
      totalMax: roundOne(d.sumMax),
      recordsCounted: d.count,
    })).sort((a, b) => b.avgPct - a.avgPct);

    const hwComplete = s.hwStatusCounts.COMPLETE || 0;
    const hwIncomplete = (s.hwStatusCounts.INCOMPLETE || 0) + (s.hwStatusCounts['HALF COMPLETE'] || 0) + (s.hwStatusCounts['PARTIALLY COMPLETE'] || 0);

    res.json({
      student: { id: sid, name: s.name, batch: s.batch, fatherName: s.fatherName, language: s.language, mobile: s.mobile },
      metrics: { attendance: rowSummary.attendance, homework: rowSummary.homework, result: rowSummary.result, overall: rowSummary.overall },
      complaints: data.complaintsByStudent[sid] || [],
      attendance: {
        present: s.presentDays,
        absent: s.absentDays,
        total: s.totalDays,
        percentage: rowSummary.attendance,
        audit: {
          studentId: sid,
          selectedDateRange: fromDate && toDate ? `${fromDate} to ${toDate}` : 'All Dates',
          presentRecords: s.presentDays,
          absentRecords: s.absentDays,
          totalRecords: s.totalDays,
          firstAttendanceDate: s.firstAttendanceDate || '-',
          lastAttendanceDate: s.lastAttendanceDate || '-',
        },
        records: s.attendanceRecords,
      },
      homework: {
        total: s.countHw,
        complete: hwComplete,
        incomplete: hwIncomplete,
        absent: s.hwStatusCounts.ABSENT || 0,
        copyForget: s.hwStatusCounts['HW COPY FORGET'] || 0,
        completionRate: s.countHw > 0 ? roundOne((hwComplete / s.countHw) * 100) : 0,
        breakdown: s.hwStatusCounts,
      },
      results: {
        strongest: subjectAnalytics[0] ? `${subjectAnalytics[0].subject} (${subjectAnalytics[0].avgPct}%)` : '-',
        weakest: subjectAnalytics.length ? `${subjectAnalytics[subjectAnalytics.length - 1].subject} (${subjectAnalytics[subjectAnalytics.length - 1].avgPct}%)` : '-',
        subjects: subjectAnalytics,
        weakSubjects: subjectAnalytics.slice(-2).map((x) => `${x.subject} (${x.avgPct}%)`),
        totalObtainedMarks: roundOne(s.totalObtainedMarks),
        totalMaximumMarks: roundOne(s.totalMaxMarks),
        overallPercentage: rowSummary.result,
      },
      testAudit: Object.entries(data.testGroups).filter(([k]) => k.startsWith(`${sid}|`)).map(([, v]) => v),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// --- DAILY ALERTS ---

router.get('/daily-alerts', async (req, res) => {
  try {
    const selectedDate = normalizeDateValue(req.query.date) || new Date().toISOString().split('T')[0];
    const [batchRes, stuRes, attRes, hwRes, resRes] = await Promise.all([
      query(`SELECT name FROM batches WHERE is_active = 1 ORDER BY name ASC`),
      query(`SELECT student_id, student_name, batch_name FROM students WHERE deleted_at IS NULL AND status = 'ACTIVE'`),
      query(`SELECT * FROM attendance_records`),
      query(`SELECT * FROM homework_records`),
      query(`SELECT * FROM test_results`),
    ]);

    const studentsByBatch = new Map();
    for (const s of stuRes.rows) {
      const b = s.batch_name || 'Unassigned';
      if (!studentsByBatch.has(b)) studentsByBatch.set(b, 0);
      studentsByBatch.set(b, studentsByBatch.get(b) + 1);
    }

    const alerts = [];
    let updatedBatches = 0;

    for (const { name } of batchRes.rows) {
      const totalStudents = studentsByBatch.get(name) || 0;
      const dayAtt = attRes.rows.filter((a) => String(a.batch || '').toLowerCase() === name.toLowerCase() && normalizeDateValue(a.date) === selectedDate);
      const dayHw = hwRes.rows.filter((h) => String(h.batch || '').toLowerCase() === name.toLowerCase() && normalizeDateValue(h.date) === selectedDate);
      const dayRes = resRes.rows.filter((r) => String(r.batch_name || '').toLowerCase() === name.toLowerCase() && normalizeDateValue(r.exam_date) === selectedDate);

      const hasAttendance = dayAtt.length > 0;
      const hasHomework = dayHw.length > 0;
      const hasResult = dayRes.length > 0;
      const presentCount = dayAtt.filter((a) => String(a.presence_type || '').toUpperCase().includes('PRESENT')).length;
      const absentCount = dayAtt.length - presentCount;

      if (hasAttendance && hasHomework) updatedBatches++;
      alerts.push({
        batch: name,
        batchName: name,
        totalStudents,
        hasAttendance,
        hasHomework,
        hasResult,
        attendanceMarkedCount: dayAtt.length,
        presentCount,
        absentCount,
        homeworkRecordsCount: dayHw.length,
        resultsCount: dayRes.length,
        status: hasAttendance && hasHomework ? 'UPDATED' : 'PENDING',
        missing: [
          ...(!hasAttendance ? ['Attendance'] : []),
          ...(!hasHomework ? ['Homework'] : []),
        ],
      });
    }

    res.json({
      selectedDate,
      selectedDisplayDate: selectedDate,
      allBatchesUpdated: alerts.length > 0 && updatedBatches === alerts.length,
      batches: batchRes.rows.map((b) => b.name),
      totalBatches: alerts.length,
      updatedBatches,
      pendingBatches: alerts.length - updatedBatches,
      alerts,
      batchesList: alerts,
      rosterMessage: `${updatedBatches}/${alerts.length} batches updated for ${selectedDate}.`,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

export default router;
