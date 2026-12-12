import {
  getSpreadsheetIds,
  getRawSheet,
  appendSheetRow,
  updateSheetRow,
  deleteSheetRow,
} from './googleSheets.js';

function findCol(headers, aliases) {
  const norm = headers.map((h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, ''));
  for (const a of aliases) {
    const idx = norm.indexOf(String(a).toLowerCase().replace(/[^a-z0-9]/g, ''));
    if (idx !== -1) return idx;
  }
  return -1;
}

export async function writeTaskToSheet(task) {
  const { EMPLOYEE_DB_ID } = getSpreadsheetIds();
  const headers = [
    'timeStamp', "employee's Name", "employee's Id", 'taskType', 'taskFor', 'roleFor',
    'taskDetail', 'taskReason', 'taskEndingDate', 'ActualTaskCompleteDate', 'Comment',
    'TaskgiverId', 'Tasktoken'
  ];
  try {
    await appendSheetRow(EMPLOYEE_DB_ID, 'TaskGiven', [
      task.timestamp || new Date().toISOString(),
      task.employeeName || '',
      task.employeeId || '',
      task.taskType || '',
      task.taskFor || '',
      task.roleFor || '',
      task.taskDetail || '',
      task.taskReason || '',
      task.taskEndingDate || '',
      '',
      task.comment || '',
      task.giverId || '',
      task.taskToken || '',
    ], headers);
    return true;
  } catch (err) {
    console.warn('[Sheets] Task write-through warning:', err.message);
    return false;
  }
}

export async function writeTaskRatingToSheet({ taskToken, rating, raterId, notes }) {
  const { EMPLOYEE_DB_ID, ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    await appendSheetRow(EMPLOYEE_DB_ID, 'Ratedtask', [
      new Date().toISOString(),
      taskToken || '',
      rating,
      raterId || '',
      notes || '',
    ], ['Timestamp', 'Tasktoken', 'Rating', 'RaterId', 'Notes']);

    const { headers, rows } = await getRawSheet(ACADEMIC_DB_ID, 'CompletedTask');
    const tokIdx = findCol(headers, ['Tasktoken']);
    const commIdx = findCol(headers, ['Comment']);
    if (tokIdx !== -1 && commIdx !== -1) {
      const idx = rows.findIndex((r) => String(r[tokIdx] || '').trim() === String(taskToken || '').trim());
      if (idx !== -1) {
        const row = [...rows[idx]];
        row[commIdx] = `Rating: ${rating}${notes ? ` - ${notes}` : ''}`;
        await updateSheetRow(ACADEMIC_DB_ID, 'CompletedTask', idx + 2, row);
      }
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] Task rating write-through warning:', err.message);
    return false;
  }
}

export async function writeHeadAssignmentToSheet(action, payload) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    const { headers, rows } = await getRawSheet(ACADEMIC_DB_ID, 'heads');
    const typeIdx = findCol(headers, ['Assignment Type']);
    const targetIdx = findCol(headers, ['Target Name']);
    const empIdx = findCol(headers, ['Head Employee Unique ID']);
    if (action === 'UPSERT') {
      const idx = rows.findIndex(
        (r) =>
          String(r[typeIdx] || '').toLowerCase() === String(payload.assignmentType || '').toLowerCase() &&
          String(r[targetIdx] || '').toLowerCase() === String(payload.targetName || '').toLowerCase() &&
          String(r[empIdx] || '').toLowerCase() === String(payload.headEmployeeId || '').toLowerCase()
      );
      const values = [
        payload.assignmentType || '',
        payload.targetName || '',
        payload.headName || '',
        payload.headEmployeeId || '',
        payload.assignedDate || new Date().toLocaleDateString('en-US'),
        payload.assignedBy || 'Academic Head',
      ];
      if (idx !== -1) {
        await updateSheetRow(ACADEMIC_DB_ID, 'heads', idx + 2, values);
      } else {
        await appendSheetRow(ACADEMIC_DB_ID, 'heads', values, [
          'Assignment Type', 'Target Name', 'Head Name', 'Head Employee Unique ID', 'Assigned Date', 'Assigned By'
        ]);
      }
    } else if (action === 'DELETE') {
      const idx = rows.findIndex(
        (r) =>
          String(r[typeIdx] || '').toLowerCase() === String(payload.assignmentType || '').toLowerCase() &&
          String(r[targetIdx] || '').toLowerCase() === String(payload.targetName || '').toLowerCase() &&
          String(r[empIdx] || '').toLowerCase() === String(payload.headEmployeeId || '').toLowerCase()
      );
      if (idx !== -1) await deleteSheetRow(ACADEMIC_DB_ID, 'heads', idx + 2);
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] Heads write-through warning:', err.message);
    return false;
  }
}

export async function writeSyllabusToSheet(action, mod) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    const { headers, rows } = await getRawSheet(ACADEMIC_DB_ID, 'Syllabus');
    const sIdx = findCol(headers, ['Subject Name']);
    const bIdx = findCol(headers, ['Batch Name']);
    const mIdx = findCol(headers, ['Module Number']);
    const idx = rows.findIndex(
      (r) =>
        String(r[sIdx] || '').toLowerCase() === String(mod.subjectName || '').toLowerCase() &&
        String(r[bIdx] || '').toLowerCase() === String(mod.batchName || '').toLowerCase() &&
        String(r[mIdx] || '').toLowerCase() === String(mod.moduleNumber || '').toLowerCase()
    );
    if (action === 'UPSERT') {
      const values = [
        mod.subjectName || '',
        mod.batchName || '',
        mod.moduleNumber || '',
        mod.moduleTitle || '',
        mod.chapterName || '',
        mod.moduleDescription || '',
        mod.dueDate || '',
        new Date().toISOString(),
      ];
      if (idx !== -1) await updateSheetRow(ACADEMIC_DB_ID, 'Syllabus', idx + 2, values);
      else await appendSheetRow(ACADEMIC_DB_ID, 'Syllabus', values, [
        'Subject Name', 'Batch Name', 'Module Number', 'Module Title', 'Chapter Name', 'Module Description', 'Due Date', 'Last Updated'
      ]);
    } else if (action === 'DELETE' && idx !== -1) {
      await deleteSheetRow(ACADEMIC_DB_ID, 'Syllabus', idx + 2);
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] Syllabus write-through warning:', err.message);
    return false;
  }
}

export async function writeExamTypeToSheet(action, exam) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    const { headers, rows } = await getRawSheet(ACADEMIC_DB_ID, 'Exam_Types');
    const idIdx = findCol(headers, ['ID']);
    const targetId = String(exam.sheetId || exam.id || '');
    const idx = rows.findIndex((r) => String(r[idIdx] || '') === targetId);
    if (action === 'UPSERT') {
      const jsonStr = typeof exam.subjectsWithMarks === 'string'
        ? exam.subjectsWithMarks
        : JSON.stringify(exam.subjectsWithMarks || []);
      const values = [targetId, exam.name || '', jsonStr];
      if (idx !== -1) await updateSheetRow(ACADEMIC_DB_ID, 'Exam_Types', idx + 2, values);
      else await appendSheetRow(ACADEMIC_DB_ID, 'Exam_Types', values, ['ID', 'Exam_Type_Name', 'Subjects_With_Marks']);
    } else if (action === 'DELETE' && idx !== -1) {
      await deleteSheetRow(ACADEMIC_DB_ID, 'Exam_Types', idx + 2);
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] ExamType write-through warning:', err.message);
    return false;
  }
}

export async function writeRequisitionToSheet(reqData) {
  const { EMPLOYEE_DB_ID } = getSpreadsheetIds();
  try {
    await appendSheetRow(EMPLOYEE_DB_ID, 'Requisitions', [
      reqData.timestamp || new Date().toLocaleString('en-US'),
      reqData.requesterEmpId || '',
      reqData.requesterDept || '',
      reqData.requesterPos || '',
      reqData.department || '',
      reqData.position || '',
      String(reqData.numCandidates || 1),
      String(reqData.salary || ''),
      reqData.requiredBy || '',
      reqData.jobDescription || '',
      reqData.candidateRequirements || '',
      reqData.status || 'Pending',
    ], [
      'Timestamp', 'Requester Emp ID', 'Requester Department', 'Requester Position',
      'Department (for Job)', 'Position (for Job)', 'Number of Candidates',
      'Salary (Monthly)', 'Required By Date', 'Job Description', 'Candidate Requirements', 'Status'
    ]);
    return true;
  } catch (err) {
    console.warn('[Sheets] Requisition write-through warning:', err.message);
    return false;
  }
}

export async function writeGrievanceToSheet(action, c) {
  const { GRIEVANCE_DB_ID } = getSpreadsheetIds();
  try {
    const { headers, rows } = await getRawSheet(GRIEVANCE_DB_ID, 'Complaint_Lifecycle');
    const idIdx = findCol(headers, ['ComplaintID']);
    const idx = rows.findIndex((r) => String(r[idIdx] || '') === String(c.complaintId || ''));
    if (action === 'DELETE') {
      if (idx !== -1) await deleteSheetRow(GRIEVANCE_DB_ID, 'Complaint_Lifecycle', idx + 2);
      return true;
    }
    const rowValues = [
      c.complaintId || '', c.studentId || '', c.studentName || '', c.parentEmail || '',
      c.department || 'ACADEMIC', c.complaintType || '', c.complaintText || '',
      c.priority || 'MEDIUM', c.status || 'PENDING', c.assignedTo || '',
      c.hodResponse || '', c.employeeResponse || '', c.createdDate || '',
      c.lastUpdated || '', c.resolutionDate || '', c.fatherName || '',
      c.motherName || '', c.complainantName || '', c.complainantRelation || '',
      c.complainantMobile || '', '', '', '', c.expectedResolutionDate || '',
      c.resolvedDate || '', c.createdById || '', c.createdByName || '',
    ];
    if (idx !== -1) await updateSheetRow(GRIEVANCE_DB_ID, 'Complaint_Lifecycle', idx + 2, rowValues);
    else await appendSheetRow(GRIEVANCE_DB_ID, 'Complaint_Lifecycle', rowValues);
    return true;
  } catch (err) {
    console.warn('[Sheets] Grievance write-through warning:', err.message);
    return false;
  }
}

export async function writeCallRecordToSheet(rec) {
  const { CALLING_DB_ID } = getSpreadsheetIds();
  try {
    await appendSheetRow(CALLING_DB_ID, 'Call_Records', [
      rec.callId || '', rec.callDate || '', rec.studentId || '', rec.studentName || '',
      rec.fatherName || '', rec.mobileNumber || '', rec.batch || '', rec.taskType || '',
      rec.callStatus || '', rec.callOutcome || '', rec.dropMessageStatus || '',
      rec.dropMessageContent || '', rec.remarks || '', rec.createdAt || '',
      rec.updatedAt || '', rec.taskKey || '', rec.employeeId || '', rec.employeeName || '',
    ]);
    await appendSheetRow(CALLING_DB_ID, 'Call_Log', [
      rec.createdAt || '', rec.updatedAt || '', rec.callDate || '', rec.taskKey || '',
      rec.taskType || '', rec.studentId || '', rec.studentName || '', rec.fatherName || '',
      rec.mobileNumber || '', rec.batch || '', rec.remarks || '', 'SHEET',
      rec.callStatus || '', rec.callOutcome || '', rec.remarks || '',
      rec.studentId || '', rec.employeeId || '', rec.employeeName || '',
    ]);
    return true;
  } catch (err) {
    console.warn('[Sheets] Call record write-through warning:', err.message);
    return false;
  }
}

export async function writeClassScheduleToSheet(sheetName, rows2D, replaceMatchFn = null) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    if (replaceMatchFn) {
      const { headers, rows } = await getRawSheet(ACADEMIC_DB_ID, sheetName);
      for (let i = rows.length - 1; i >= 0; i--) {
        if (replaceMatchFn(rows[i], headers)) {
          await deleteSheetRow(ACADEMIC_DB_ID, sheetName, i + 2);
        }
      }
    }
    for (const r of rows2D) {
      await appendSheetRow(ACADEMIC_DB_ID, sheetName, r);
    }
    return true;
  } catch (err) {
    console.warn(`[Sheets] ${sheetName} write-through warning:`, err.message);
    return false;
  }
}
