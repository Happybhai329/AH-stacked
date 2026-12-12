import { query, batchInsert, batchUpsert, getDbType } from './db.js';
import {
  fetchRemoteDepartments,
  fetchRemoteEmployees,
  fetchRemoteBatches,
  fetchRemoteSubjects,
  fetchRemoteStudents,
  fetchRemoteAdmissions,
  fetchRemoteCancelledAdmissions,
  fetchRemoteDeletedArchive,
  fetchRemoteBatchHistory,
  fetchRemoteTasks,
  fetchRemoteHeads,
  fetchRemoteSyllabus,
  fetchRemoteExamTypes,
  fetchRemoteClasses,
  fetchRemotePerformanceAndOperations,
} from './googleSheets.js';
import { normalizeStudentIdComparable } from './studentMatch.js';

let isSyncing = false;
let lastSyncTime = null;
let lastSyncError = null;
let lastSyncCounts = {};
let syncIntervalId = null;

function slugId(prefix, val) {
  const s = String(val || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return `${prefix}_${s || Math.random().toString(36).slice(2, 10)}`;
}

async function replaceTable(tableName, columns, rowsData) {
  await query(`DELETE FROM ${tableName}`);
  if (rowsData.length > 0) {
    await batchInsert(tableName, columns, rowsData, 200);
  }
}

export async function runFullInboundSync() {
  if (isSyncing) {
    console.log('[Sync] Sync already in progress, skipping...');
    return { status: 'already_running', lastSyncTime, counts: lastSyncCounts };
  }

  isSyncing = true;
  lastSyncError = null;
  const startTime = Date.now();
  console.log('[Sync] Starting full Google Sheets -> DB inbound sync...');

  try {
    const [
      departments,
      employees,
      batches,
      subjects,
      students,
      admissions,
      cancelled,
      archived,
      batchHistory,
      tasks,
      heads,
      syllabus,
      examTypes,
      classesData,
      perfOps,
    ] = await Promise.all([
      fetchRemoteDepartments(),
      fetchRemoteEmployees(),
      fetchRemoteBatches(),
      fetchRemoteSubjects(),
      fetchRemoteStudents(),
      fetchRemoteAdmissions(),
      fetchRemoteCancelledAdmissions(),
      fetchRemoteDeletedArchive(),
      fetchRemoteBatchHistory(),
      fetchRemoteTasks(),
      fetchRemoteHeads(),
      fetchRemoteSyllabus(),
      fetchRemoteExamTypes(),
      fetchRemoteClasses(),
      fetchRemotePerformanceAndOperations(),
    ]);

    const now = new Date().toISOString();

    // 1. Departments Auth
    const deptRows = departments.filter((d) => d.userId || d.departmentName).map((d, i) => ({
      id: d.departmentId || `dept_${i + 1}`,
      department_id: d.departmentId || '',
      department_name: d.departmentName || '',
      head_name: d.headName || '',
      parent_department: d.parentDepartment || '',
      head_id: d.headId || '',
      mobile: d.mobile || '',
      email: d.email || '',
      user_id: d.userId || `dept_user_${i + 1}`,
      password: d.password || '',
      role: 'MANAGER',
    }));
    await query('DELETE FROM departments_auth');
    if (deptRows.length > 0) {
      await batchUpsert(
        'departments_auth',
        ['id', 'department_id', 'department_name', 'head_name', 'parent_department', 'head_id', 'mobile', 'email', 'user_id', 'password', 'role'],
        'user_id',
        ['department_id', 'department_name', 'head_name', 'parent_department', 'head_id', 'mobile', 'email', 'password'],
        deptRows
      );
    }

    // 2. Employees
    const empMap = new Map();
    for (const e of employees) {
      if (!e.employeeId && !e.name) continue;
      const eid = (e.employeeId || slugId('EMP', e.name)).trim();
      empMap.set(eid, {
        employee_id: eid,
        name: e.name || '',
        department: e.department || '',
        sub_department: e.subDepartment || '',
        other_department: e.otherDepartment || '',
        contact: e.contact || '',
        joining_date: e.joiningDate || '',
        role: e.role || '',
        other_role: e.otherRole || '',
        permanent_address: e.permanentAddress || '',
        corresponding_address: e.correspondingAddress || '',
        status: e.status || 'Active',
        email: e.email || '',
        dob: e.dob || '',
        family_number: e.familyNumber || '',
        fathers_name: e.fathersName || '',
        resigned_date: e.resignedDate || '',
        password: e.password || '',
      });
    }
    await replaceTable(
      'prime_employees',
      ['employee_id', 'name', 'department', 'sub_department', 'other_department', 'contact', 'joining_date', 'role', 'other_role', 'permanent_address', 'corresponding_address', 'status', 'email', 'dob', 'family_number', 'fathers_name', 'resigned_date', 'password'],
      Array.from(empMap.values())
    );

    // 3. Subjects
    const subjMap = new Map();
    for (const s of subjects) {
      if (!s.name && !s.code) continue;
      const code = (s.code || slugId('SUB', s.name)).toUpperCase();
      const name = (s.name || code).trim();
      subjMap.set(code, {
        id: slugId('sub', code),
        code,
        name,
        is_active: 1,
        created_at: now,
        updated_at: now,
      });
    }
    await replaceTable('subjects', ['id', 'code', 'name', 'is_active', 'created_at', 'updated_at'], Array.from(subjMap.values()));

    // 4. Batches (map name -> id for students)
    const batchMap = new Map();
    const batchNameToId = new Map();
    for (const b of batches) {
      if (!b.name) continue;
      const cleanName = b.name.trim();
      const id = slugId('batch', cleanName);
      batchNameToId.set(cleanName.toLowerCase(), id);
      batchMap.set(cleanName.toLowerCase(), {
        id,
        name: cleanName,
        class_room: b.classRoom || '',
        subjects_csv: b.subjectsCsv || '',
        is_active: 1,
        created_at: now,
        updated_at: now,
      });
    }
    await replaceTable('batches', ['id', 'name', 'class_room', 'subjects_csv', 'is_active', 'created_at', 'updated_at'], Array.from(batchMap.values()));

    // 5. Students
    const enrolledIdSet = new Set();
    const stuMap = new Map();
    for (const s of students) {
      if (!s.studentName && !s.studentId) continue;
      const rawSid = (s.studentId || `ROW_${s.rowNumber}`).trim();
      const uniqueSid = stuMap.has(rawSid) ? `${rawSid}__R${s.rowNumber}` : rawSid;
      const normSid = normalizeStudentIdComparable(s.studentId);
      if (normSid) enrolledIdSet.add(normSid);
      const bLower = (s.batchName || '').trim().toLowerCase();
      stuMap.set(uniqueSid, {
        id: `stu_${s.rowNumber}_${slugId('id', uniqueSid)}`,
        row_number: s.rowNumber,
        timestamp: s.timestamp || '',
        student_id: uniqueSid,
        start_session: s.startSession || '',
        end_session: s.endSession || '',
        date_of_application: s.dateOfApplication || '',
        student_name: s.studentName || '',
        father_name: s.fatherName || '',
        dob: s.dob || '',
        mobile_numbers: s.mobileNumbers || '',
        email: s.email || '',
        mother_name: s.motherName || '',
        category: s.category || '',
        father_occupation: s.fatherOccupation || '',
        defence_service: s.defenceService || '',
        job_description: s.jobDescription || '',
        class: s.class || '',
        present_school: s.presentSchool || '',
        batch_id: batchNameToId.get(bLower) || null,
        batch_name: s.batchName || '',
        additional_language: s.additionalLanguage || '',
        program: s.program || '',
        status: 'ACTIVE',
        deleted_at: null,
        updated_at: now,
      });
    }
    await replaceTable(
      'students',
      ['id', 'row_number', 'timestamp', 'student_id', 'start_session', 'end_session', 'date_of_application', 'student_name', 'father_name', 'dob', 'mobile_numbers', 'email', 'mother_name', 'category', 'father_occupation', 'defence_service', 'job_description', 'class', 'present_school', 'batch_id', 'batch_name', 'additional_language', 'program', 'status', 'deleted_at', 'updated_at'],
      Array.from(stuMap.values())
    );

    // 6. Cancelled & Archived & Batch History
    const cancelledIdSet = new Set();
    const cancelRows = cancelled.map((c, idx) => {
      const nId = normalizeStudentIdComparable(c.studentId);
      if (nId) cancelledIdSet.add(nId);
      return {
        id: `can_${c.rowNumber || idx}`,
        cancelled_at: c.cancelledAt || '',
        cancelled_by: c.cancelledBy || '',
        cancel_reason: c.cancelReason || '',
        timestamp: c.timestamp || '',
        student_id: c.studentId || '',
        start_session: c.startSession || '',
        end_session: c.endSession || '',
        date_of_application: c.dateOfApplication || '',
        student_name: c.studentName || '',
        father_name: c.fatherName || '',
        dob: c.dob || '',
        mobile_numbers: c.mobileNumbers || '',
        email: c.email || '',
        mother_name: c.motherName || '',
        category: c.category || '',
        father_occupation: c.fatherOccupation || '',
        defence_service: c.defenceService || '',
        job_description: c.jobDescription || '',
        class: c.class || '',
        present_school: c.presentSchool || '',
        batch_name: c.batchName || '',
        additional_language: c.additionalLanguage || '',
        program: c.program || '',
      };
    });
    await replaceTable(
      'cancelled_admissions',
      ['id', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'timestamp', 'student_id', 'start_session', 'end_session', 'date_of_application', 'student_name', 'father_name', 'dob', 'mobile_numbers', 'email', 'mother_name', 'category', 'father_occupation', 'defence_service', 'job_description', 'class', 'present_school', 'batch_name', 'additional_language', 'program'],
      cancelRows
    );

    const archiveRows = archived.map((a, idx) => ({
      id: `arch_${a.rowNumber || idx}`,
      archived_at: a.archivedAt || '',
      archive_reason: a.archiveReason || '',
      source_batch: a.sourceBatch || '',
      timestamp: a.timestamp || '',
      student_id: a.studentId || '',
      student_name: a.studentName || '',
      father_name: a.fatherName || '',
      dob: a.dob || '',
      mobile_numbers: a.mobileNumbers || '',
      email: a.email || '',
      mother_name: a.motherName || '',
      category: a.category || '',
      father_occupation: a.fatherOccupation || '',
      defence_service: a.defenceService || '',
      job_description: a.jobDescription || '',
      class: a.class || '',
      present_school: a.presentSchool || '',
      batch_name: a.batchName || '',
      additional_language: a.additionalLanguage || '',
      program: a.program || '',
    }));
    await replaceTable(
      'deleted_students_archive',
      ['id', 'archived_at', 'archive_reason', 'source_batch', 'timestamp', 'student_id', 'student_name', 'father_name', 'dob', 'mobile_numbers', 'email', 'mother_name', 'category', 'father_occupation', 'defence_service', 'job_description', 'class', 'present_school', 'batch_name', 'additional_language', 'program'],
      archiveRows
    );

    const histRows = batchHistory.map((h, idx) => ({
      id: `hist_${h.rowNumber || idx}`,
      student_id: h.studentId || '',
      student_name: h.studentName || '',
      previous_batch: h.previousBatch || '',
      new_batch: h.newBatch || '',
      date_of_change: h.dateOfChange || '',
      changed_by: h.changedBy || '',
    }));
    await replaceTable('batch_change_history', ['id', 'student_id', 'student_name', 'previous_batch', 'new_batch', 'date_of_change', 'changed_by'], histRows);

    // 7. Admissions (Status ENROLLED / CANCELLED / PENDING computed cleanly)
    const admRows = admissions.filter((a) => a.studentName || a.studentId).map((a) => {
      const normSid = normalizeStudentIdComparable(a.studentId);
      let status = 'PENDING';
      if (normSid && enrolledIdSet.has(normSid)) status = 'ENROLLED';
      else if (normSid && cancelledIdSet.has(normSid)) status = 'CANCELLED';
      return {
        id: `adm_${a.rowNumber}`,
        row_number: a.rowNumber,
        timestamp: a.timestamp || '',
        student_id: a.studentId || '',
        start_session: a.startSession || '',
        end_session: a.endSession || '',
        date_of_application: a.dateOfApplication || '',
        student_name: a.studentName || '',
        father_name: a.fatherName || '',
        dob: a.dob || '',
        mobile_numbers: a.mobileNumbers || '',
        email: a.email || '',
        mother_name: a.motherName || '',
        category: a.category || '',
        father_occupation: a.fatherOccupation || '',
        defence_service: a.defenceService || '',
        job_description: a.jobDescription || '',
        class: a.class || '',
        present_school: a.presentSchool || '',
        program: a.program || '',
        status,
        deleted_at: null,
        updated_at: now,
      };
    });
    await replaceTable(
      'admissions',
      ['id', 'row_number', 'timestamp', 'student_id', 'start_session', 'end_session', 'date_of_application', 'student_name', 'father_name', 'dob', 'mobile_numbers', 'email', 'mother_name', 'category', 'father_occupation', 'defence_service', 'job_description', 'class', 'present_school', 'program', 'status', 'deleted_at', 'updated_at'],
      admRows
    );

    // 8. Tasks
    const taskRows = tasks.map((t, idx) => ({
      id: `task_${idx}_${slugId('tok', t.taskToken)}`,
      task_token: t.taskToken || `TASK-${idx}`,
      timestamp: t.timestamp || '',
      employee_name: t.employeeName || '',
      employee_id: t.employeeId || '',
      task_type: t.taskType || '',
      task_for: t.taskFor || '',
      role_for: t.roleFor || '',
      task_detail: t.taskDetail || '',
      task_reason: t.taskReason || '',
      task_ending_date: t.taskEndingDate || '',
      actual_complete_date: t.actualCompleteDate || '',
      comment: t.comment || '',
      giver_id: t.giverId || '',
      status: t.status || 'PENDING',
      rating: t.rating ?? null,
      rater_id: t.raterId || null,
      rating_notes: t.ratingNotes || '',
      rated_at: t.ratedAt || null,
      source: t.source || 'CompletedTask',
    }));
    await replaceTable(
      'tasks',
      ['id', 'task_token', 'timestamp', 'employee_name', 'employee_id', 'task_type', 'task_for', 'role_for', 'task_detail', 'task_reason', 'task_ending_date', 'actual_complete_date', 'comment', 'giver_id', 'status', 'rating', 'rater_id', 'rating_notes', 'rated_at', 'source'],
      taskRows
    );

    // 9. Heads & Syllabus & Exams
    await replaceTable(
      'heads_assignments',
      ['id', 'assignment_type', 'target_name', 'head_name', 'head_employee_id', 'assigned_date', 'assigned_by'],
      heads.map((h, i) => ({
        id: `head_${i + 1}`,
        assignment_type: h.assignmentType || '',
        target_name: h.targetName || '',
        head_name: h.headName || '',
        head_employee_id: h.headEmployeeId || '',
        assigned_date: h.assignedDate || '',
        assigned_by: h.assignedBy || '',
      }))
    );

    await replaceTable(
      'syllabus_modules',
      ['id', 'subject_name', 'batch_name', 'module_number', 'module_title', 'chapter_name', 'module_description', 'due_date', 'status', 'last_updated'],
      syllabus.map((s, i) => ({
        id: `syl_${s.rowNumber || i}`,
        subject_name: s.subjectName || '',
        batch_name: s.batchName || '',
        module_number: s.moduleNumber || '',
        module_title: s.moduleTitle || '',
        chapter_name: s.chapterName || '',
        module_description: s.moduleDescription || '',
        due_date: s.dueDate || '',
        status: s.status || 'Pending',
        last_updated: s.lastUpdated || now,
      }))
    );

    await replaceTable(
      'exam_types',
      ['id', 'sheet_id', 'name', 'subjects_with_marks', 'updated_at'],
      examTypes.map((e, i) => ({
        id: e.sheetId ? `exam_${e.sheetId}` : `exam_${i + 1}`,
        sheet_id: e.sheetId || String(i + 1),
        name: e.name || '',
        subjects_with_marks: e.subjectsWithMarks || '[]',
        updated_at: now,
      }))
    );

    // 10. Classes Schedules
    await replaceTable(
      'recurring_schedules',
      ['id', 'batch', 'week_day', 'time_slot', 'subject', 'duty_type', 'class_room', 'teacher_id', 'teacher_name', 'updated_at', 'updated_by'],
      classesData.recurring.map((r, i) => ({
        id: r.id || `rec_${i + 1}`,
        batch: r.batch || '',
        week_day: r.weekDay || '',
        time_slot: r.timeSlot || '',
        subject: r.subject || '',
        duty_type: r.dutyType || 'Teaching',
        class_room: r.classRoom || '',
        teacher_id: r.teacherId || '',
        teacher_name: r.teacherName || '',
        updated_at: r.updatedAt || '',
        updated_by: r.updatedBy || '',
      }))
    );

    const bSettingsMap = new Map();
    classesData.settings.forEach((s) => {
      if (s.batch) {
        bSettingsMap.set(s.batch, {
          batch: s.batch,
          use_day_wise: String(s.useDayWise || '').toLowerCase() === 'true' ? 1 : 0,
          updated_at: s.updatedAt || '',
          updated_by: s.updatedBy || '',
        });
      }
    });
    await replaceTable('batch_schedule_settings', ['batch', 'use_day_wise', 'updated_at', 'updated_by'], Array.from(bSettingsMap.values()));

    await replaceTable(
      'partial_schedules',
      ['id', 'date', 'batch', 'time_slot', 'subject', 'duty_type', 'class_room', 'original_teacher_id', 'replacement_teacher_id', 'reason', 'created_at', 'created_by'],
      classesData.partial.map((p, i) => ({
        id: p.id || `part_${i + 1}`,
        date: p.date || '',
        batch: p.batch || '',
        time_slot: p.timeSlot || '',
        subject: p.subject || '',
        duty_type: p.dutyType || '',
        class_room: p.classRoom || '',
        original_teacher_id: p.originalTeacherId || '',
        replacement_teacher_id: p.replacementTeacherId || '',
        reason: p.reason || '',
        created_at: p.createdAt || '',
        created_by: p.createdBy || '',
      }))
    );

    await replaceTable(
      'merged_classes',
      ['id', 'date', 'original_batch', 'merged_batch', 'time_slot', 'subject', 'duty_type', 'class_room', 'teacher_id', 'teacher_name', 'reason', 'status', 'created_at', 'created_by', 'updated_at', 'updated_by'],
      classesData.merged.map((m, i) => ({
        id: m.id || `mrg_${i + 1}`,
        date: m.date || '',
        original_batch: m.originalBatch || '',
        merged_batch: m.mergedBatch || '',
        time_slot: m.timeSlot || '',
        subject: m.subject || '',
        duty_type: m.dutyType || '',
        class_room: m.classRoom || '',
        teacher_id: m.teacherId || '',
        teacher_name: m.teacherName || '',
        reason: m.reason || '',
        status: m.status || 'Active',
        created_at: m.createdAt || '',
        created_by: m.createdBy || '',
        updated_at: m.updatedAt || '',
        updated_by: m.updatedBy || '',
      }))
    );

    await replaceTable(
      'sunday_duties',
      ['id', 'date', 'room_number', 'time_slot', 'start_time', 'end_time', 'teacher', 'remarks'],
      classesData.sunday.map((s, i) => ({
        id: `sun_${s.rowNumber || i}`,
        date: s.date || '',
        room_number: s.roomNumber || '',
        time_slot: s.timeSlot || '',
        start_time: s.startTime || '',
        end_time: s.endTime || '',
        teacher: s.teacher || '',
        remarks: s.remarks || '',
      }))
    );

    const wtMap = new Map();
    classesData.workTime.forEach((w) => {
      if (w.teacherId) {
        wtMap.set(w.teacherId, {
          teacher_id: w.teacherId,
          teacher_name: w.teacherName || '',
          start_time: w.startTime || '',
          end_time: w.endTime || '',
          start_minutes: parseInt(w.startMinutes, 10) || 0,
          end_minutes: parseInt(w.endMinutes, 10) || 0,
          updated_at: w.updatedAt || '',
          updated_by: w.updatedBy || '',
        });
      }
    });
    await replaceTable('teacher_work_times', ['teacher_id', 'teacher_name', 'start_time', 'end_time', 'start_minutes', 'end_minutes', 'updated_at', 'updated_by'], Array.from(wtMap.values()));

    await replaceTable(
      'teacher_absences',
      ['id', 'teacher_id', 'teacher_name', 'start_date', 'end_date', 'absence_type', 'reason', 'created_at'],
      classesData.absence.map((a, i) => ({
        id: `abs_${a.rowNumber || i}`,
        teacher_id: a.teacherId || '',
        teacher_name: a.teacherName || '',
        start_date: a.startDate || '',
        end_date: a.endDate || '',
        absence_type: a.absenceType || '',
        reason: a.reason || '',
        created_at: a.createdAt || '',
      }))
    );

    // 11. Performance & Operations (Attendance, HW, Results, Complaints, Calling, Jobs)
    await replaceTable(
      'attendance_records',
      ['id', 'date', 'batch', 'student_name', 'student_id', 'presence_type', 'teacher_id', 'teacher_name', 'call_reason'],
      perfOps.attendance.map((a, i) => ({
        id: `att_${i + 1}`,
        date: a.date || '',
        batch: a.batch || '',
        student_name: a.studentName || '',
        student_id: a.studentId || '',
        presence_type: a.presenceType || '',
        teacher_id: a.teacherId || '',
        teacher_name: a.teacherName || '',
        call_reason: a.callReason || '',
      }))
    );

    await replaceTable(
      'homework_records',
      ['id', 'date', 'batch', 'teacher_id', 'teacher_name', 'subjects_checked', 'not_checked_subjects', 'students_count', 'total_checks', 'copy_forget_count', 'created_at'],
      perfOps.hwRecords.map((h, i) => ({
        id: h.recordId || `hwr_${i + 1}`,
        date: h.date || '',
        batch: h.batch || '',
        teacher_id: h.teacherId || '',
        teacher_name: h.teacherName || '',
        subjects_checked: h.subjectsChecked || '',
        not_checked_subjects: h.notCheckedSubjects || '',
        students_count: parseInt(h.studentsCount, 10) || 0,
        total_checks: parseInt(h.totalChecks, 10) || 0,
        copy_forget_count: parseInt(h.copyForgetCount, 10) || 0,
        created_at: h.createdAt || '',
      }))
    );

    await replaceTable(
      'homework_details',
      ['id', 'date', 'batch', 'student_id', 'student_name', 'subject', 'status', 'teacher_id', 'teacher_name'],
      perfOps.hwDetails.map((h, i) => ({
        id: `hwd_${i + 1}`,
        date: h.date || '',
        batch: h.batch || '',
        student_id: h.studentId || '',
        student_name: h.studentName || '',
        subject: h.subject || '',
        status: h.status || '',
        teacher_id: h.teacherId || '',
        teacher_name: h.teacherName || '',
      }))
    );

    const testRows = [
      ...perfOps.finalResults.map((r, i) => ({
        id: `fr_${i + 1}`,
        source: 'Final_Results',
        test_id: r.testId || '',
        exam_date: r.examDate || '',
        batch_name: r.batchName || '',
        exam_type: r.examType || '',
        student_id: r.studentId || '',
        student_name: r.studentName || '',
        rank_val: r.rank || '',
        total_obtained: parseFloat(r.totalObtained) || 0,
        exam_total_max: parseFloat(r.examTotalMax) || 0,
        subject_name: r.subjectName || '',
        subject_obtained: parseFloat(r.subjectObtained) || 0,
        subject_max: parseFloat(r.subjectMax) || 0,
        comment: '',
      })),
      ...perfOps.resultData.map((r, i) => ({
        id: `rd_${i + 1}`,
        source: 'ResultData',
        test_id: '',
        exam_date: r.examDate || '',
        batch_name: r.batchName || '',
        exam_type: 'CLASS TEST',
        student_id: r.studentId || '',
        student_name: r.studentName || '',
        rank_val: '',
        total_obtained: 0,
        exam_total_max: 0,
        subject_name: r.subjectName || '',
        subject_obtained: parseFloat(r.subjectObtained) || 0,
        subject_max: 0,
        comment: r.comment || '',
      })),
    ];
    await replaceTable(
      'test_results',
      ['id', 'source', 'test_id', 'exam_date', 'batch_name', 'exam_type', 'student_id', 'student_name', 'rank_val', 'total_obtained', 'exam_total_max', 'subject_name', 'subject_obtained', 'subject_max', 'comment'],
      testRows
    );

    await replaceTable(
      'exam_mapping',
      ['id', 'exam_type', 'subject', 'subject_max_marks', 'exam_total_max_marks'],
      perfOps.examMapping.map((m, i) => ({
        id: `em_${i + 1}`,
        exam_type: m.examType || '',
        subject: m.subject || '',
        subject_max_marks: parseFloat(m.subjectMaxMarks) || 0,
        exam_total_max_marks: parseFloat(m.examTotalMaxMarks) || 0,
      }))
    );

    await replaceTable(
      'student_complaints',
      ['id', 'complaint_id', 'date', 'teacher_name', 'teacher_id', 'department', 'student_name', 'student_id', 'batch', 'complaint_text', 'status', 'pdf_link', 'submitted_at'],
      perfOps.studentComplaints.map((c, i) => ({
        id: `sc_${i + 1}`,
        complaint_id: c.complaintId || '',
        date: c.date || '',
        teacher_name: c.teacherName || '',
        teacher_id: c.teacherId || '',
        department: c.department || '',
        student_name: c.studentName || '',
        student_id: c.studentId || '',
        batch: c.batch || '',
        complaint_text: c.complaintText || '',
        status: c.status || '',
        pdf_link: c.pdfLink || '',
        submitted_at: c.submittedAt || '',
      }))
    );

    const grievMap = new Map();
    perfOps.grievanceComplaints.forEach((g, i) => {
      const cid = g.complaintId || `PC-ROW-${i + 1}`;
      grievMap.set(cid, {
        complaint_id: cid,
        student_id: g.studentId || '',
        student_name: g.studentName || '',
        parent_email: g.parentEmail || '',
        department: g.department || 'ACADEMIC',
        complaint_type: g.complaintType || '',
        complaint_text: g.complaintText || '',
        priority: g.priority || 'MEDIUM',
        status: g.status || 'PENDING',
        assigned_to: g.assignedTo || '',
        hod_response: g.hodResponse || '',
        employee_response: g.employeeResponse || '',
        created_date: g.createdDate || '',
        last_updated: g.lastUpdated || '',
        resolution_date: g.resolutionDate || '',
        father_name: g.fatherName || '',
        mother_name: g.motherName || '',
        complainant_name: g.complainantName || '',
        complainant_relation: g.complainantRelation || '',
        complainant_mobile: g.complainantMobile || '',
        expected_resolution_date: g.expectedResolutionDate || '',
        resolved_date: g.resolvedDate || '',
        created_by_id: g.createdById || '',
        created_by_name: g.createdByName || '',
        deleted_at: null,
      });
    });
    await replaceTable(
      'grievance_complaints',
      ['complaint_id', 'student_id', 'student_name', 'parent_email', 'department', 'complaint_type', 'complaint_text', 'priority', 'status', 'assigned_to', 'hod_response', 'employee_response', 'created_date', 'last_updated', 'resolution_date', 'father_name', 'mother_name', 'complainant_name', 'complainant_relation', 'complainant_mobile', 'expected_resolution_date', 'resolved_date', 'created_by_id', 'created_by_name', 'deleted_at'],
      Array.from(grievMap.values())
    );

    const callRecs = [
      ...perfOps.callRecords.map((r, i) => ({
        id: r.callId || `cr_${i + 1}`,
        call_id: r.callId || `cr_${i + 1}`,
        call_date: r.callDate || '',
        student_id: r.studentId || '',
        student_name: r.studentName || '',
        father_name: r.fatherName || '',
        mobile_number: r.mobileNumber || '',
        batch: r.batch || '',
        task_type: r.taskType || 'CALL',
        call_status: r.callStatus || 'COMPLETED',
        call_outcome: r.callOutcome || '',
        drop_message_status: r.dropMessageStatus || '',
        drop_message_content: r.dropMessageContent || '',
        remarks: r.remarks || '',
        task_key: r.taskKey || '',
        complaint_id: '',
        employee_id: r.employeeId || '',
        employee_name: r.employeeName || '',
        created_at: r.createdAt || '',
        updated_at: r.updatedAt || '',
      })),
    ];
    await replaceTable(
      'call_records',
      ['id', 'call_id', 'call_date', 'student_id', 'student_name', 'father_name', 'mobile_number', 'batch', 'task_type', 'call_status', 'call_outcome', 'drop_message_status', 'drop_message_content', 'remarks', 'task_key', 'complaint_id', 'employee_id', 'employee_name', 'created_at', 'updated_at'],
      callRecs
    );

    const posMap = new Map();
    perfOps.positions.forEach((p, i) => {
      const pid = p.positionId || `pos_${i + 1}`;
      posMap.set(pid, {
        position_id: pid,
        position_name: p.positionName || '',
        department_name: p.departmentName || '',
        parent_department: p.parentDepartment || '',
      });
    });
    await replaceTable('job_positions', ['position_id', 'position_name', 'department_name', 'parent_department'], Array.from(posMap.values()));

    await replaceTable(
      'job_requisitions',
      ['id', 'timestamp', 'requester_emp_id', 'requester_dept', 'requester_pos', 'department', 'position', 'num_candidates', 'salary', 'required_by', 'job_description', 'candidate_requirements', 'status'],
      perfOps.requisitions.map((r, i) => ({
        id: `req_${i + 1}`,
        timestamp: r.timestamp || '',
        requester_emp_id: r.requesterEmpId || '',
        requester_dept: r.requesterDept || '',
        requester_pos: r.requesterPos || '',
        department: r.department || '',
        position: r.position || '',
        num_candidates: parseInt(r.numCandidates, 10) || 1,
        salary: r.salary || '',
        required_by: r.requiredBy || '',
        job_description: r.jobDescription || '',
        candidate_requirements: r.candidateRequirements || '',
        status: r.status || 'Pending',
      }))
    );

    lastSyncCounts = {
      departments: deptRows.length,
      employees: empMap.size,
      batches: batchMap.size,
      subjects: subjMap.size,
      students: stuMap.size,
      admissions: admRows.length,
      cancelled: cancelRows.length,
      tasks: taskRows.length,
      heads: heads.length,
      syllabus: syllabus.length,
      exams: examTypes.length,
      recurring: classesData.recurring.length,
      attendance: perfOps.attendance.length,
      results: testRows.length,
      grievances: grievMap.size,
      callRecords: callRecs.length,
    };

    lastSyncTime = new Date().toISOString();
    await batchUpsert(
      'sync_meta',
      ['key', 'value', 'updated_at'],
      'key',
      ['value', 'updated_at'],
      [{ key: 'last_full_sync', value: JSON.stringify(lastSyncCounts), updated_at: lastSyncTime }]
    );

    const durationSec = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log(`[Sync] Full inbound sync completed in ${durationSec}s:`, lastSyncCounts);
    return { status: 'success', durationSec, lastSyncTime, counts: lastSyncCounts };
  } catch (err) {
    lastSyncError = err.message;
    console.error('[Sync] Full inbound sync failed:', err.message);
    return { status: 'error', error: err.message, lastSyncTime };
  } finally {
    isSyncing = false;
  }
}

export async function getSyncStatus() {
  let dbMeta = null;
  try {
    const res = await query(`SELECT value, updated_at FROM sync_meta WHERE key = $1`, ['last_full_sync']);
    dbMeta = res.rows[0] || null;
  } catch {
    // ignore before init
  }
  return {
    isSyncing,
    dbType: getDbType(),
    lastSyncTime: lastSyncTime || dbMeta?.updated_at || null,
    lastSyncError,
    counts: Object.keys(lastSyncCounts).length > 0
      ? lastSyncCounts
      : (dbMeta?.value ? JSON.parse(dbMeta.value) : {}),
  };
}

export function startPeriodicSync(intervalMinutes = 15) {
  if (syncIntervalId) clearInterval(syncIntervalId);
  if (!intervalMinutes || intervalMinutes <= 0) {
    console.log('[Sync] Periodic auto-sync disabled (manual sync trigger available at POST /api/sync/trigger).');
    return;
  }
  const ms = intervalMinutes * 60 * 1000;
  console.log(`[Sync] Scheduling periodic Google Sheets sync every ${intervalMinutes} minutes.`);
  syncIntervalId = setInterval(() => {
    runFullInboundSync().catch((err) => console.error('[Sync] Scheduled sync error:', err.message));
  }, ms);
}
