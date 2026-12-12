import { google } from 'googleapis';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { normalizeDateValue, normalizeStudentIdComparable, parseMobileNumbers } from './studentMatch.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '.env') });
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

let sheetsClient = null;
const sheetGidCache = new Map();

export function getSpreadsheetIds() {
  return {
    EMPLOYEE_DB_ID:
      process.env.EMPLOYEE_DB_ID ||
      process.env.GOOGLE_LOGIN_SHEET_ID ||
      '1AxdiOpaij8Lnx0TV5iMhgVlADfN0LeXzwOdmbzmrlGA',
    ACADEMIC_DB_ID:
      process.env.ACADEMIC_DB_ID ||
      process.env.GOOGLE_CLASSES_STUDENTS_SHEET_ID ||
      '1DK4OpEdEDh2z_Ng9vIHbci41yBLSQ2m4ZXI7sqA7mJs',
    TEACHER_APP_DB_ID:
      process.env.TEACHER_APP_DB_ID ||
      process.env.GOOGLE_HOMEWORK_SHEET_ID ||
      '1IR48k48Koil2lHv_coP8yBmLYUcGBOy_9xgdd9t6YR8',
    ADMISSIONS_DB_ID:
      process.env.ADMISSIONS_DB_ID ||
      process.env.GOOGLE_ADMISSIONS_SHEET_ID ||
      '1StEreMtS9_mbt4Np-T0J4WK5ILwDqyxmtqwxw8ZebOA',
    CALLING_DB_ID:
      process.env.CALLING_DB_ID ||
      '12FZpI5aftOfockOMeZf0rNRZozZ9JFOPtSSLEdFFpUg',
    GRIEVANCE_DB_ID:
      process.env.GRIEVANCE_DB_ID ||
      '1cQtrY026MlF7yvEg8YtsPyB_DKxTV9Da_0BC7W6E9Nw',
  };
}

export function getSheetsClient() {
  if (sheetsClient) return sheetsClient;
  const clientEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  let privateKey = (process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || process.env.GOOGLE_PRIVATE_KEY || '').trim();
  if (!clientEmail || !privateKey) {
    console.warn('[Sheets] Missing Google Service Account credentials in environment.');
    return null;
  }
  if (privateKey.startsWith('"') && privateKey.endsWith('"')) privateKey = privateKey.slice(1, -1);
  if (privateKey.startsWith("'") && privateKey.endsWith("'")) privateKey = privateKey.slice(1, -1);
  privateKey = privateKey.replace(/\\n/g, '\n');

  const auth = new google.auth.JWT({
    email: clientEmail,
    key: privateKey,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  sheetsClient = google.sheets({ version: 'v4', auth });
  return sheetsClient;
}

function normHeader(h) {
  return String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function colIndexToLetter(idx) {
  let temp;
  let letter = '';
  let n = idx;
  while (n >= 0) {
    temp = n % 26;
    letter = String.fromCharCode(temp + 65) + letter;
    n = Math.floor(n / 26) - 1;
  }
  return letter;
}

export async function getRawSheet(spreadsheetId, sheetName) {
  const sheets = getSheetsClient();
  if (!sheets || !spreadsheetId) return { headers: [], rows: [] };
  try {
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `'${sheetName}'`,
      valueRenderOption: 'FORMATTED_VALUE',
    });
    const values = res.data.values || [];
    if (values.length === 0) return { headers: [], rows: [] };
    return {
      headers: values[0].map((h) => String(h || '').trim()),
      rows: values.slice(1),
    };
  } catch (err) {
    console.warn(`[Sheets] Could not read '${sheetName}' (${spreadsheetId}): ${err.message}`);
    return { headers: [], rows: [] };
  }
}

export async function getSheetRecords(spreadsheetId, sheetName, fieldAliases = null) {
  const { headers, rows } = await getRawSheet(spreadsheetId, sheetName);
  if (headers.length === 0 || rows.length === 0) return [];

  const colMap = new Map();
  if (fieldAliases) {
    headers.forEach((h, idx) => {
      const n = normHeader(h);
      if (!n) return;
      for (const [targetField, aliases] of Object.entries(fieldAliases)) {
        if (colMap.has(targetField)) continue;
        if (aliases.some((alias) => normHeader(alias) === n)) {
          colMap.set(targetField, idx);
        }
      }
    });
  }

  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.every((c) => c === undefined || c === null || String(c).trim() === '')) continue;
    const obj = { rowNumber: i + 2 };
    if (fieldAliases) {
      for (const targetField of Object.keys(fieldAliases)) {
        const idx = colMap.get(targetField);
        obj[targetField] = idx !== undefined && row[idx] !== undefined ? String(row[idx]).trim() : '';
      }
    } else {
      headers.forEach((h, idx) => {
        if (h) obj[h] = row[idx] !== undefined ? String(row[idx]).trim() : '';
      });
    }
    out.push(obj);
  }
  return out;
}

async function getSheetGid(spreadsheetId, sheetName) {
  const cacheKey = `${spreadsheetId}:${sheetName}`;
  if (sheetGidCache.has(cacheKey)) return sheetGidCache.get(cacheKey);
  const sheets = getSheetsClient();
  if (!sheets) return null;
  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'sheets.properties(sheetId,title)',
  });
  for (const s of meta.data.sheets || []) {
    sheetGidCache.set(`${spreadsheetId}:${s.properties.title}`, s.properties.sheetId);
  }
  return sheetGidCache.get(cacheKey) ?? null;
}

export async function ensureSheetExists(spreadsheetId, sheetName, headers = []) {
  const sheets = getSheetsClient();
  if (!sheets || !spreadsheetId) return false;
  const gid = await getSheetGid(spreadsheetId, sheetName);
  if (gid !== null) return true;
  try {
    const res = await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [{ addSheet: { properties: { title: sheetName } } }],
      },
    });
    const added = res.data.replies?.[0]?.addSheet?.properties;
    if (added) sheetGidCache.set(`${spreadsheetId}:${sheetName}`, added.sheetId);
    if (headers.length > 0) {
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `'${sheetName}'!A1`,
        valueInputOption: 'USER_ENTERED',
        requestBody: { values: [headers] },
      });
    }
    return true;
  } catch (err) {
    console.warn(`[Sheets] Failed creating sheet '${sheetName}': ${err.message}`);
    return false;
  }
}

export async function appendSheetRow(spreadsheetId, sheetName, rowValues, headersIfNew = []) {
  const sheets = getSheetsClient();
  if (!sheets || !spreadsheetId) return false;
  await ensureSheetExists(spreadsheetId, sheetName, headersIfNew);
  await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `'${sheetName}'!A1`,
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [rowValues] },
  });
  return true;
}

export async function updateSheetRow(spreadsheetId, sheetName, rowNumber, rowValues) {
  const sheets = getSheetsClient();
  if (!sheets || !spreadsheetId || !rowNumber || rowNumber < 2) return false;
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `'${sheetName}'!A${rowNumber}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [rowValues] },
  });
  return true;
}

export async function deleteSheetRow(spreadsheetId, sheetName, rowNumber) {
  const sheets = getSheetsClient();
  if (!sheets || !spreadsheetId || !rowNumber || rowNumber < 2) return false;
  const gid = await getSheetGid(spreadsheetId, sheetName);
  if (gid === null) return false;
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [{
        deleteDimension: {
          range: {
            sheetId: gid,
            dimension: 'ROWS',
            startIndex: rowNumber - 1,
            endIndex: rowNumber,
          },
        },
      }],
    },
  });
  return true;
}

function findHeaderIdx(headers, aliases) {
  const norm = headers.map((h) => normHeader(h));
  for (const a of aliases) {
    const idx = norm.indexOf(normHeader(a));
    if (idx !== -1) return idx;
  }
  return -1;
}

// =========================
// INBOUND FETCHERS
// =========================

export async function fetchRemoteDepartments() {
  const { EMPLOYEE_DB_ID } = getSpreadsheetIds();
  return getSheetRecords(EMPLOYEE_DB_ID, 'Departments', {
    departmentId: ['DepartmentID'],
    departmentName: ['DepartmentName'],
    headName: ['HeadName'],
    parentDepartment: ['ParentDepartment'],
    headId: ['HeadId'],
    mobile: ['Department_mobile_number', 'Mobile'],
    email: ['Department_email_id', 'Email'],
    userId: ['user_id', 'userId'],
    password: ['password'],
  });
}

export async function fetchRemoteEmployees() {
  const { EMPLOYEE_DB_ID } = getSpreadsheetIds();
  return getSheetRecords(EMPLOYEE_DB_ID, 'Employees', {
    employeeId: ['EmployeeID', 'EmpId', 'ID'],
    name: ['Name', 'EmployeeName', 'TeacherName'],
    department: ['Department'],
    subDepartment: ['Sub_Department', 'SubDepartment'],
    otherDepartment: ['Other_Department'],
    contact: ['Contact', 'Mobile', 'Phone'],
    joiningDate: ['JoiningDate'],
    role: ['Role', 'Designation'],
    otherRole: ['Other_Role'],
    permanentAddress: ['PermanentAddress'],
    correspondingAddress: ['CorrespondingAddress'],
    status: ['Status'],
    email: ['Email', 'EmailID'],
    dob: ['DOB'],
    familyNumber: ['Family Number'],
    fathersName: ['Fathers name', 'FatherName'],
    resignedDate: ['Resigned date'],
    password: ['password'],
  });
}

export async function fetchRemoteBatches() {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  return getSheetRecords(ACADEMIC_DB_ID, 'Batches', {
    name: ['Batches', 'BatchName', 'Batch'],
    subjectsCsv: ['Subject', 'Subjects', 'SubjectsCSV'],
    classRoom: ['ClassRoom', 'Room'],
  });
}

export async function fetchRemoteSubjects() {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  return getSheetRecords(ACADEMIC_DB_ID, 'Subjects', {
    name: ['Subjects', 'SubjectName', 'Name'],
    code: ['Subject_code', 'SubjectCode', 'Code'],
  });
}

const STUDENT_ALIASES = {
  timestamp: ['Timestamp'],
  studentId: ['StudentsId', 'StudentID', 'StudentId'],
  startSession: ['Start Session', 'StartSession'],
  endSession: ['End Session', 'EndSession'],
  dateOfApplication: ['Date of Application', 'DateOfApplication'],
  studentName: ['Student Name', 'StudentName'],
  fatherName: ["Father's Name", 'FatherName'],
  dob: ['DOB'],
  mobileNumbers: ['Mobile Numbers', 'MobileNumbers', 'Mobile'],
  email: ['Email'],
  motherName: ["Mother's Name", 'MotherName'],
  category: ['Category'],
  fatherOccupation: ["Father's Occupation", 'FatherOccupation'],
  defenceService: ['Defence Service', 'DefenceService'],
  jobDescription: ['Job Description', 'JobDescription'],
  class: ['Class'],
  presentSchool: ['Present School', 'PresentSchool'],
  batchName: ['Batch', 'BatchName'],
  additionalLanguage: ['Additional Language', 'AdditionalLanguage'],
  program: ['Program'],
};

export async function fetchRemoteStudents() {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  const rows = await getSheetRecords(ACADEMIC_DB_ID, 'students_database', STUDENT_ALIASES);
  return rows.map((r) => ({
    ...r,
    mobileNumbers: parseMobileNumbers(r.mobileNumbers),
    dob: normalizeDateValue(r.dob) || r.dob,
    startSession: normalizeDateValue(r.startSession) || r.startSession,
    endSession: normalizeDateValue(r.endSession) || r.endSession,
    dateOfApplication: normalizeDateValue(r.dateOfApplication) || r.dateOfApplication,
  }));
}

export async function fetchRemoteAdmissions() {
  const { ADMISSIONS_DB_ID } = getSpreadsheetIds();
  const rows = await getSheetRecords(ADMISSIONS_DB_ID, 'Admissions', {
    timestamp: ['Timestamp'],
    studentId: ['StudentsId', 'StudentID'],
    startSession: ['Start Session'],
    endSession: ['End Session'],
    dateOfApplication: ['Date of Application'],
    studentName: ['Student Name'],
    fatherName: ["Father's Name"],
    dob: ['DOB'],
    mobileNumbers: ['Mobile Numbers'],
    email: ['Email'],
    motherName: ["Mother's Name"],
    category: ['Category'],
    fatherOccupation: ["Father's Occupation"],
    defenceService: ['Defence Service'],
    jobDescription: ['Job Description'],
    class: ['Class'],
    presentSchool: ['Present School'],
    program: ['Program'],
  });
  return rows.map((r) => ({
    ...r,
    mobileNumbers: parseMobileNumbers(r.mobileNumbers),
    dob: normalizeDateValue(r.dob) || r.dob,
    startSession: normalizeDateValue(r.startSession) || r.startSession,
    endSession: normalizeDateValue(r.endSession) || r.endSession,
    dateOfApplication: normalizeDateValue(r.dateOfApplication) || r.dateOfApplication,
  }));
}

export async function fetchRemoteCancelledAdmissions() {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  return getSheetRecords(ACADEMIC_DB_ID, 'cancel_admission', {
    cancelledAt: ['Cancelled At'],
    cancelledBy: ['Cancelled By'],
    cancelReason: ['Cancel Reason'],
    ...STUDENT_ALIASES,
  });
}

export async function fetchRemoteDeletedArchive() {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  return getSheetRecords(ACADEMIC_DB_ID, 'deleted_students_archive', {
    archivedAt: ['Archived At'],
    archiveReason: ['Archive Reason'],
    sourceBatch: ['Source Batch'],
    ...STUDENT_ALIASES,
  });
}

export async function fetchRemoteBatchHistory() {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  return getSheetRecords(ACADEMIC_DB_ID, 'student_batch_history', {
    studentId: ['StudentsId', 'StudentID'],
    studentName: ['Student Name', 'StudentName'],
    previousBatch: ['Previous Batch', 'PreviousBatch'],
    newBatch: ['New Batch', 'NewBatch'],
    dateOfChange: ['Date of Change', 'DateOfChange'],
    changedBy: ['Changed By', 'ChangedBy'],
  });
}

export async function fetchRemoteTasks() {
  const { ACADEMIC_DB_ID, EMPLOYEE_DB_ID } = getSpreadsheetIds();
  const TASK_ALIASES = {
    timestamp: ['timeStamp', 'Timestamp'],
    employeeName: ["employee's Name", 'EmployeeName'],
    employeeId: ["employee's Id", 'EmployeeId'],
    taskType: ['taskType'],
    taskFor: ['taskFor'],
    roleFor: ['roleFor'],
    taskDetail: ['taskDetail'],
    taskReason: ['taskReason'],
    taskEndingDate: ['taskEndingDate'],
    actualCompleteDate: ['ActualTaskCompleteDate'],
    comment: ['Comment'],
    giverId: ['TaskgiverId'],
    taskToken: ['Tasktoken'],
  };

  const [completedRows, taskGivenRows, ratedRows] = await Promise.all([
    getSheetRecords(ACADEMIC_DB_ID, 'CompletedTask', TASK_ALIASES),
    getSheetRecords(EMPLOYEE_DB_ID, 'TaskGiven', TASK_ALIASES).catch(() => []),
    getSheetRecords(EMPLOYEE_DB_ID, 'Ratedtask', {
      timestamp: ['Timestamp'],
      taskToken: ['Tasktoken', 'TaskToken'],
      rating: ['Rating'],
      raterId: ['RaterId'],
      notes: ['Notes', 'Comment'],
    }).catch(() => []),
  ]);

  const ratedMap = new Map(ratedRows.map((r) => [r.taskToken, r]));
  const taskMap = new Map();

  for (const r of taskGivenRows) {
    if (!r.taskToken && !r.taskDetail) continue;
    const token = r.taskToken || `TG-${r.rowNumber}`;
    taskMap.set(token, { ...r, taskToken: token, status: 'PENDING', source: 'TaskGiven' });
  }
  for (const r of completedRows) {
    if (!r.taskToken && !r.taskDetail) continue;
    const token = r.taskToken || `CT-${r.rowNumber}`;
    const existing = taskMap.get(token) || {};
    const rated = ratedMap.get(token);
    const parsedRating = rated?.rating
      ? parseFloat(rated.rating)
      : (r.comment && /^Rating:\s*(\d+(\.\d+)?)/i.test(r.comment)
        ? parseFloat(r.comment.match(/^Rating:\s*(\d+(\.\d+)?)/i)[1])
        : null);
    taskMap.set(token, {
      ...existing,
      ...r,
      taskToken: token,
      status: parsedRating !== null && !Number.isNaN(parsedRating) ? 'RATED' : (r.actualCompleteDate ? 'COMPLETED' : (existing.status || 'COMPLETED')),
      rating: parsedRating,
      raterId: rated?.raterId || null,
      ratingNotes: rated?.notes || r.comment || '',
      ratedAt: rated?.timestamp || null,
      source: existing.source ? 'TaskGiven+CompletedTask' : 'CompletedTask',
    });
  }
  return Array.from(taskMap.values());
}

export async function fetchRemoteHeads() {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  return getSheetRecords(ACADEMIC_DB_ID, 'heads', {
    assignmentType: ['Assignment Type'],
    targetName: ['Target Name'],
    headName: ['Head Name'],
    headEmployeeId: ['Head Employee Unique ID'],
    assignedDate: ['Assigned Date'],
    assignedBy: ['Assigned By'],
  });
}

export async function fetchRemoteSyllabus() {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  const [modules, progress] = await Promise.all([
    getSheetRecords(ACADEMIC_DB_ID, 'Syllabus', {
      subjectName: ['Subject Name'],
      batchName: ['Batch Name'],
      moduleNumber: ['Module Number'],
      moduleTitle: ['Module Title'],
      chapterName: ['Chapter Name'],
      moduleDescription: ['Module Description'],
      dueDate: ['Due Date'],
      lastUpdated: ['Last Updated'],
    }),
    getSheetRecords(ACADEMIC_DB_ID, 'ModuleProgress', {
      batchName: ['Batch Name', 'Batch'],
      subjectName: ['Subject Name', 'Subject'],
      moduleNumber: ['Module Number', 'Module'],
      status: ['Status'],
    }).catch(() => []),
  ]);

  const progressMap = new Map();
  for (const p of progress) {
    progressMap.set(`${p.batchName}|${p.subjectName}|${p.moduleNumber}`.toLowerCase(), p.status || 'Completed');
  }
  return modules.map((m) => ({
    ...m,
    status: progressMap.get(`${m.batchName}|${m.subjectName}|${m.moduleNumber}`.toLowerCase()) || 'Pending',
  }));
}

export async function fetchRemoteExamTypes() {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  return getSheetRecords(ACADEMIC_DB_ID, 'Exam_Types', {
    sheetId: ['ID'],
    name: ['Exam_Type_Name'],
    subjectsWithMarks: ['Subjects_With_Marks'],
  });
}

export async function fetchRemoteClasses() {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  const [recurring, settings, partial, merged, sunday, workTime, absence] = await Promise.all([
    getSheetRecords(ACADEMIC_DB_ID, 'RecurringSchedule', {
      id: ['ID'],
      batch: ['Batch'],
      weekDay: ['WeekDay'],
      timeSlot: ['Time Slot'],
      subject: ['Subject'],
      dutyType: ['Duty Type'],
      classRoom: ['ClassRoom'],
      teacherId: ['Teacher ID'],
      teacherName: ['Teacher Name'],
      updatedAt: ['Updated At'],
      updatedBy: ['Updated By'],
    }),
    getSheetRecords(ACADEMIC_DB_ID, 'BatchScheduleSettings', {
      batch: ['Batch'],
      useDayWise: ['UseDayWiseSchedule'],
      updatedAt: ['Updated At'],
      updatedBy: ['Updated By'],
    }),
    getSheetRecords(ACADEMIC_DB_ID, 'PartialSchedule', {
      id: ['ID'],
      date: ['Date'],
      batch: ['Batch'],
      timeSlot: ['Time Slot'],
      subject: ['Subject'],
      dutyType: ['Duty Type'],
      classRoom: ['ClassRoom'],
      originalTeacherId: ['Original Teacher ID'],
      replacementTeacherId: ['Replacement Teacher ID'],
      reason: ['Reason'],
      createdAt: ['Created At'],
      createdBy: ['Created By'],
    }),
    getSheetRecords(ACADEMIC_DB_ID, 'MergedClasses', {
      id: ['ID'],
      date: ['Date'],
      originalBatch: ['Original Batch'],
      mergedBatch: ['Merged Batch'],
      timeSlot: ['Time Slot'],
      subject: ['Subject'],
      dutyType: ['Duty Type'],
      classRoom: ['ClassRoom'],
      teacherId: ['Teacher ID'],
      teacherName: ['Teacher Name'],
      reason: ['Reason'],
      status: ['Status'],
      createdAt: ['Created At'],
      createdBy: ['Created By'],
      updatedAt: ['Updated At'],
      updatedBy: ['Updated By'],
    }),
    getSheetRecords(ACADEMIC_DB_ID, 'SundayDutySchedule', {
      date: ['Date'],
      roomNumber: ['Room Number'],
      timeSlot: ['Time Slot'],
      startTime: ['Start Time'],
      endTime: ['End Time'],
      teacher: ['Teacher'],
      remarks: ['Remarks'],
    }),
    getSheetRecords(ACADEMIC_DB_ID, 'TeacherWorkTime', {
      teacherId: ['Teacher ID'],
      teacherName: ['Teacher Name'],
      startTime: ['Start Time'],
      endTime: ['End Time'],
      startMinutes: ['Start Minutes'],
      endMinutes: ['End Minutes'],
      updatedAt: ['Updated At'],
      updatedBy: ['Updated By'],
    }),
    getSheetRecords(ACADEMIC_DB_ID, 'TeacherAbsence', {
      teacherId: ['Teacher ID'],
      teacherName: ['Teacher Name'],
      startDate: ['Start Date'],
      endDate: ['End Date'],
      absenceType: ['Absence Type'],
      reason: ['Reason'],
      createdAt: ['Created At'],
    }),
  ]);
  return { recurring, settings, partial, merged, sunday, workTime, absence };
}

export async function fetchRemotePerformanceAndOperations() {
  const { TEACHER_APP_DB_ID, ACADEMIC_DB_ID, EMPLOYEE_DB_ID, CALLING_DB_ID, GRIEVANCE_DB_ID } = getSpreadsheetIds();
  const [
    attendance,
    hwRecords,
    hwDetails,
    resultData,
    finalResults,
    examMapping,
    studentComplaints,
    grievanceComplaints,
    callRecords,
    callLogs,
    positions,
    requisitions,
  ] = await Promise.all([
    getSheetRecords(TEACHER_APP_DB_ID, "Student'sAttendenceData", {
      date: ['Date'],
      batch: ['Batch'],
      studentName: ['StudentsName ', 'StudentsName', 'StudentName'],
      studentId: ['StudentsId', 'StudentID'],
      presenceType: ['PresenceType'],
      teacherId: ['TeacherID'],
      teacherName: ['TeacherName'],
      callReason: ['Call Reason'],
    }),
    getSheetRecords(TEACHER_APP_DB_ID, 'hw_record', {
      recordId: ['RecordID'],
      date: ['Date'],
      batch: ['Batch'],
      teacherId: ['TeacherID'],
      teacherName: ['TeacherName'],
      subjectsChecked: ['SubjectsChecked'],
      notCheckedSubjects: ['NotCheckedSubjects'],
      studentsCount: ['StudentsCount'],
      totalChecks: ['TotalChecks'],
      copyForgetCount: ['CopyForgetCount'],
      createdAt: ['CreatedAt'],
    }),
    getSheetRecords(TEACHER_APP_DB_ID, 'Homework_data', {
      date: ['Date'],
      batch: ['Batch'],
      studentId: ['StudentsId', 'StudentID'],
      studentName: ['StudentsName', 'StudentName'],
      subject: ['Subject', 'SubjectName'],
      status: ['HomeworkStatus', 'Status'],
      teacherId: ['TeacherID'],
      teacherName: ['TeacherName'],
    }).catch(() => []),
    getSheetRecords(TEACHER_APP_DB_ID, 'ResultData', {
      timestamp: ['Timestamp'],
      batchName: ['BATCH'],
      examDate: ['DATE'],
      studentName: ["STUDENT'S NAME", 'StudentName'],
      studentId: ["STUDENT'S ID", 'StudentID'],
      subjectName: ['SUBJECT NAME'],
      subjectObtained: ['SUBJECT MARKS'],
      comment: ['COMMNET FOR RESULT', 'COMMENT FOR RESULT'],
    }),
    getSheetRecords(ACADEMIC_DB_ID, 'Final_Results', {
      testId: ['Test ID'],
      examDate: ['Exam Date'],
      batchName: ['Batch Name'],
      examType: ['Exam Type'],
      studentId: ['Student ID'],
      studentName: ['Student Name'],
      rank: ['Rank'],
      totalObtained: ['Total Obtained Marks'],
      examTotalMax: ['Exam Total Max Marks'],
      subjectName: ['Subject Name'],
      subjectObtained: ['Subject Obtained Marks'],
      subjectMax: ['Subject Max Marks'],
    }),
    getSheetRecords(ACADEMIC_DB_ID, 'Exam_Mapping', {
      examType: ['Exam_Type'],
      subject: ['Subject'],
      subjectMaxMarks: ['Subject_Max_Marks'],
      examTotalMaxMarks: ['Exam_Total_Max_Marks'],
    }),
    getSheetRecords(ACADEMIC_DB_ID, 'StudentComplaints', {
      complaintId: ['Complaint ID'],
      date: ['Date'],
      teacherName: ['Teacher Name'],
      teacherId: ['Teacher EmployeeID'],
      department: ['Department'],
      studentName: ['Student Name'],
      studentId: ['Student ID'],
      batch: ['Batch'],
      complaintText: ['Complaint Text'],
      status: ['Status'],
      pdfLink: ['PDF Link'],
      submittedAt: ['Submitted At'],
    }),
    getSheetRecords(GRIEVANCE_DB_ID, 'Complaint_Lifecycle', {
      complaintId: ['ComplaintID'],
      studentId: ['StudentID'],
      studentName: ['StudentName'],
      parentEmail: ['ParentEmail'],
      department: ['Department'],
      complaintType: ['ComplaintType'],
      complaintText: ['ComplaintText'],
      priority: ['Priority'],
      status: ['Status'],
      assignedTo: ['AssignedTo'],
      hodResponse: ['HODResponse'],
      employeeResponse: ['EmployeeResponse'],
      createdDate: ['CreatedDate'],
      lastUpdated: ['LastUpdated'],
      resolutionDate: ['ResolutionDate'],
      fatherName: ['FatherName'],
      motherName: ['MotherName'],
      complainantName: ['ComplainantName'],
      complainantRelation: ['ComplainantRelation'],
      complainantMobile: ['ComplainantMobile'],
      expectedResolutionDate: ['ExpectedResolutionDate'],
      resolvedDate: ['ResolvedDate'],
      createdById: ['CreatedByID'],
      createdByName: ['CreatedByName'],
    }),
    getSheetRecords(CALLING_DB_ID, 'Call_Records', {
      callId: ['CallID'],
      callDate: ['CallDate'],
      studentId: ['StudentID'],
      studentName: ['StudentName'],
      fatherName: ['FatherName'],
      mobileNumber: ['MobileNumber'],
      batch: ['Batch'],
      taskType: ['TaskType'],
      callStatus: ['CallStatus'],
      callOutcome: ['CallOutcome'],
      dropMessageStatus: ['DropMessageStatus'],
      dropMessageContent: ['DropMessageContent'],
      remarks: ['Remarks'],
      createdAt: ['CreatedAt'],
      updatedAt: ['UpdatedAt'],
      taskKey: ['TaskKey'],
      employeeId: ['EmployeeID'],
      employeeName: ['EmployeeName'],
    }),
    getSheetRecords(CALLING_DB_ID, 'Call_Log', {
      createdAt: ['CreatedAt'],
      updatedAt: ['UpdatedAt'],
      callDate: ['CallDate'],
      taskKey: ['TaskKey'],
      taskType: ['TaskType'],
      studentId: ['StudentsId', 'StudentID'],
      studentName: ['StudentName'],
      fatherName: ['FatherName'],
      mobileNumber: ['MobileNumber'],
      batch: ['Batch'],
      remarks: ['Remarks'],
      status: ['Status'],
      outcome: ['Outcome'],
      employeeId: ['EmployeeID'],
      employeeName: ['EmployeeName'],
    }),
    getSheetRecords(EMPLOYEE_DB_ID, 'Positions', {
      positionId: ['PositionID'],
      positionName: ['PositionName'],
      departmentName: ['DepartmentName'],
      parentDepartment: ['ParentDepartment'],
    }),
    getSheetRecords(EMPLOYEE_DB_ID, 'Requisitions', {
      timestamp: ['Timestamp'],
      requesterEmpId: ['Requester Emp ID'],
      requesterDept: ['Requester Department'],
      requesterPos: ['Requester Position'],
      department: ['Department (for Job)'],
      position: ['Position (for Job)'],
      numCandidates: ['Number of Candidates'],
      salary: ['Salary (Monthly)'],
      requiredBy: ['Required By Date'],
      jobDescription: ['Job Description'],
      candidateRequirements: ['Candidate Requirements'],
      status: ['Status'],
    }),
  ]);

  return {
    attendance,
    hwRecords,
    hwDetails,
    resultData,
    finalResults,
    examMapping,
    studentComplaints,
    grievanceComplaints,
    callRecords,
    callLogs,
    positions,
    requisitions,
  };
}

// =========================
// OUTBOUND WRITE-THROUGH HELPERS (Code.gs Parity)
// =========================

const STUDENTS_DB_HEADERS = [
  'Timestamp', 'StudentsId', 'Start Session', 'End Session', 'Date of Application',
  'Student Name', "Father's Name", 'DOB', 'Mobile Numbers', 'Email', "Mother's Name",
  'Category', "Father's Occupation", 'Defence Service', 'Job Description', 'Class',
  'Present School', 'Batch', 'Additional Language', 'Program'
];

export async function findStudentSheetRow(studentId) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  const { headers, rows } = await getRawSheet(ACADEMIC_DB_ID, 'students_database');
  const sidIdx = findHeaderIdx(headers, ['StudentsId', 'StudentID', 'StudentId']);
  const target = normalizeStudentIdComparable(studentId);
  if (sidIdx === -1 || !target) return { headers, rows, rowNumber: null, rowData: null };
  for (let i = 0; i < rows.length; i++) {
    if (normalizeStudentIdComparable(rows[i][sidIdx]) === target) {
      return { headers, rows, rowNumber: i + 2, rowData: rows[i] };
    }
  }
  return { headers, rows, rowNumber: null, rowData: null };
}

export async function appendBatchHistoryToSheet({ studentId, studentName, previousBatch, newBatch, changedBy }) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    await appendSheetRow(
      ACADEMIC_DB_ID,
      'student_batch_history',
      [studentId || '', studentName || '', previousBatch || '', newBatch || '', new Date().toLocaleString('en-US'), changedBy || 'Academic Head'],
      ['StudentsId', 'Student Name', 'Previous Batch', 'New Batch', 'Date of Change', 'Changed By']
    );
  } catch (err) {
    console.warn('[Sheets] Failed appending batch history:', err.message);
  }
}

export async function writeEnrollStudentToSheet(s) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    const nowStr = new Date().toLocaleString('en-US');
    await appendSheetRow(ACADEMIC_DB_ID, 'students_database', [
      s.timestamp || nowStr,
      s.studentId || '',
      s.startSession || '',
      s.endSession || '',
      s.dateOfApplication || '',
      s.studentName || '',
      s.fatherName || '',
      s.dob || '',
      s.mobileNumbers || '',
      s.email || '',
      s.motherName || '',
      s.category || '',
      s.fatherOccupation || '',
      s.defenceService || '',
      s.jobDescription || '',
      s.class || '',
      s.presentSchool || '',
      s.batchName || '',
      s.additionalLanguage || '',
      s.program || '',
    ], STUDENTS_DB_HEADERS);
    if (s.batchName) {
      await appendBatchHistoryToSheet({
        studentId: s.studentId,
        studentName: s.studentName,
        previousBatch: '',
        newBatch: s.batchName,
        changedBy: s.changedBy || 'Academic Head',
      });
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] Enroll student write-through warning:', err.message);
    return false;
  }
}

export async function writeUpdateStudentToSheet(studentId, updated, previousBatchName, changedBy) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    const { headers, rowNumber, rowData } = await findStudentSheetRow(studentId);
    if (!rowNumber || !rowData) return false;
    const row = [...rowData];
    const setField = (aliases, val) => {
      if (val === undefined) return;
      const idx = findHeaderIdx(headers, aliases);
      if (idx !== -1) row[idx] = val ?? '';
    };
    setField(['Start Session'], updated.startSession);
    setField(['End Session'], updated.endSession);
    setField(['Student Name'], updated.studentName);
    setField(["Father's Name"], updated.fatherName);
    setField(['DOB'], updated.dob);
    setField(['Mobile Numbers'], updated.mobileNumbers);
    setField(['Email'], updated.email);
    setField(["Mother's Name"], updated.motherName);
    setField(['Category'], updated.category);
    setField(["Father's Occupation"], updated.fatherOccupation);
    setField(['Defence Service'], updated.defenceService);
    setField(['Job Description'], updated.jobDescription);
    setField(['Class'], updated.class);
    setField(['Present School'], updated.presentSchool);
    setField(['Batch'], updated.batchName);
    setField(['Additional Language'], updated.additionalLanguage);
    setField(['Program'], updated.program);

    await updateSheetRow(ACADEMIC_DB_ID, 'students_database', rowNumber, row);
    if (updated.batchName && previousBatchName !== undefined && updated.batchName !== previousBatchName) {
      await appendBatchHistoryToSheet({
        studentId,
        studentName: updated.studentName,
        previousBatch: previousBatchName || '',
        newBatch: updated.batchName,
        changedBy: changedBy || 'Academic Head',
      });
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] Update student write-through warning:', err.message);
    return false;
  }
}

export async function writeCancelStudentToSheet(studentId, reason, cancelledBy) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    const { headers, rowNumber, rowData } = await findStudentSheetRow(studentId);
    if (!rowNumber || !rowData) return false;
    const cancelHeaders = ['Cancelled At', 'Cancelled By', 'Cancel Reason', ...headers];
    const padded = headers.map((_, idx) => rowData[idx] ?? '');
    await appendSheetRow(
      ACADEMIC_DB_ID,
      'cancel_admission',
      [new Date().toLocaleDateString('en-US'), cancelledBy || 'Academic Head', reason || 'Cancelled by admin', ...padded],
      cancelHeaders
    );
    await deleteSheetRow(ACADEMIC_DB_ID, 'students_database', rowNumber);
    return true;
  } catch (err) {
    console.warn('[Sheets] Cancel student write-through warning:', err.message);
    return false;
  }
}

export async function writeArchiveAndDeleteStudentRow(rowNumberHint, studentId, reason = 'Duplicate deleted', sourceBatch = '') {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    const { headers, rows } = await getRawSheet(ACADEMIC_DB_ID, 'students_database');
    const sidIdx = findHeaderIdx(headers, ['StudentsId', 'StudentID']);
    const targetNorm = normalizeStudentIdComparable(studentId);
    let targetRowNum = null;
    if (rowNumberHint && Number.isInteger(Number(rowNumberHint)) && Number(rowNumberHint) >= 2) {
      const idx = Number(rowNumberHint) - 2;
      if (rows[idx] && (!targetNorm || normalizeStudentIdComparable(rows[idx][sidIdx]) === targetNorm)) {
        targetRowNum = Number(rowNumberHint);
      }
    }
    if (!targetRowNum && targetNorm) {
      for (let i = rows.length - 1; i >= 0; i--) {
        if (normalizeStudentIdComparable(rows[i][sidIdx]) === targetNorm) {
          targetRowNum = i + 2;
          break;
        }
      }
    }
    if (!targetRowNum) return false;
    const rowData = rows[targetRowNum - 2] || [];
    const padded = headers.map((_, idx) => rowData[idx] ?? '');
    const batchIdx = findHeaderIdx(headers, ['Batch']);
    await appendSheetRow(
      ACADEMIC_DB_ID,
      'deleted_students_archive',
      [new Date().toLocaleDateString('en-US'), reason, sourceBatch || (batchIdx !== -1 ? rowData[batchIdx] : ''), ...padded],
      ['Archived At', 'Archive Reason', 'Source Batch', ...headers]
    );
    await deleteSheetRow(ACADEMIC_DB_ID, 'students_database', targetRowNum);
    return true;
  } catch (err) {
    console.warn('[Sheets] Archive duplicate write-through warning:', err.message);
    return false;
  }
}

export async function writeDeleteAdmissionFromSheet(studentId, rowNumberHint = null) {
  const { ADMISSIONS_DB_ID } = getSpreadsheetIds();
  try {
    const { headers, rows } = await getRawSheet(ADMISSIONS_DB_ID, 'Admissions');
    const sidIdx = findHeaderIdx(headers, ['StudentsId', 'StudentID']);
    const targetNorm = normalizeStudentIdComparable(studentId);
    let targetRowNum = null;
    if (rowNumberHint && Number.isInteger(Number(rowNumberHint)) && Number(rowNumberHint) >= 2) {
      const idx = Number(rowNumberHint) - 2;
      if (rows[idx] && (!targetNorm || normalizeStudentIdComparable(rows[idx][sidIdx]) === targetNorm)) {
        targetRowNum = Number(rowNumberHint);
      }
    }
    if (!targetRowNum && targetNorm) {
      for (let i = 0; i < rows.length; i++) {
        if (normalizeStudentIdComparable(rows[i][sidIdx]) === targetNorm) {
          targetRowNum = i + 2;
          break;
        }
      }
    }
    if (!targetRowNum) return false;
    await deleteSheetRow(ADMISSIONS_DB_ID, 'Admissions', targetRowNum);
    return true;
  } catch (err) {
    console.warn('[Sheets] Delete admission write-through warning:', err.message);
    return false;
  }
}

export async function writeSyncStudentIdsToSheet(updates = []) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  const sheets = getSheetsClient();
  if (!sheets || updates.length === 0) return false;
  try {
    const { headers, rows } = await getRawSheet(ACADEMIC_DB_ID, 'students_database');
    const sidIdx = findHeaderIdx(headers, ['StudentsId', 'StudentID']);
    if (sidIdx === -1) return false;
    const colLetter = colIndexToLetter(sidIdx);
    const data = [];
    for (const u of updates) {
      let rowNum = u.rowNumber ? Number(u.rowNumber) : null;
      if (!rowNum || !rows[rowNum - 2]) {
        const oldNorm = normalizeStudentIdComparable(u.oldId);
        const foundIdx = rows.findIndex((r) => normalizeStudentIdComparable(r[sidIdx]) === oldNorm);
        if (foundIdx !== -1) rowNum = foundIdx + 2;
      }
      if (rowNum) {
        data.push({ range: `'students_database'!${colLetter}${rowNum}`, values: [[u.newId]] });
      }
    }
    if (data.length > 0) {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: ACADEMIC_DB_ID,
        requestBody: { valueInputOption: 'USER_ENTERED', data },
      });
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] Sync Student IDs write-through warning:', err.message);
    return false;
  }
}

export async function writeBackfillCellsToSheet(cellPatches = []) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  const sheets = getSheetsClient();
  if (!sheets || cellPatches.length === 0) return false;
  try {
    const { headers } = await getRawSheet(ACADEMIC_DB_ID, 'students_database');
    const fieldAliasesMap = {
      startSession: ['Start Session'],
      endSession: ['End Session'],
      dateOfApplication: ['Date of Application'],
      studentName: ['Student Name'],
      fatherName: ["Father's Name"],
      dob: ['DOB'],
      mobileNumbers: ['Mobile Numbers'],
      email: ['Email'],
      motherName: ["Mother's Name"],
      category: ['Category'],
      fatherOccupation: ["Father's Occupation"],
      defenceService: ['Defence Service'],
      jobDescription: ['Job Description'],
      class: ['Class'],
      presentSchool: ['Present School'],
      program: ['Program'],
    };
    const data = [];
    for (const patch of cellPatches) {
      if (!patch.rowNumber) continue;
      for (const [field, val] of Object.entries(patch.fields || {})) {
        const aliases = fieldAliasesMap[field];
        if (!aliases) continue;
        const colIdx = findHeaderIdx(headers, aliases);
        if (colIdx !== -1) {
          data.push({
            range: `'students_database'!${colIndexToLetter(colIdx)}${patch.rowNumber}`,
            values: [[val]],
          });
        }
      }
    }
    if (data.length > 0) {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: ACADEMIC_DB_ID,
        requestBody: { valueInputOption: 'USER_ENTERED', data },
      });
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] Data Retracer write-through warning:', err.message);
    return false;
  }
}

export async function writeBatchToSheet({ name, subjectsCsv, classRoom, previousName }) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  const sheets = getSheetsClient();
  if (!sheets) return false;
  try {
    const { headers, rows } = await getRawSheet(ACADEMIC_DB_ID, 'Batches');
    const nameIdx = findHeaderIdx(headers, ['Batches', 'BatchName']);
    const subjIdx = findHeaderIdx(headers, ['Subject', 'Subjects']);
    const roomIdx = findHeaderIdx(headers, ['ClassRoom']);
    const lookup = (previousName || name).trim().toLowerCase();
    let rowIdx = rows.findIndex((r) => String(r[nameIdx] || '').trim().toLowerCase() === lookup);

    if (rowIdx !== -1) {
      const row = [...rows[rowIdx]];
      row[nameIdx] = name;
      if (subjIdx !== -1 && subjectsCsv !== undefined) row[subjIdx] = subjectsCsv;
      if (roomIdx !== -1 && classRoom !== undefined) row[roomIdx] = classRoom;
      await updateSheetRow(ACADEMIC_DB_ID, 'Batches', rowIdx + 2, row);

      // Rename batch in students_database if batch was renamed
      if (previousName && previousName.trim().toLowerCase() !== name.trim().toLowerCase()) {
        const stuSheet = await getRawSheet(ACADEMIC_DB_ID, 'students_database');
        const bIdx = findHeaderIdx(stuSheet.headers, ['Batch']);
        const sIdIdx = findHeaderIdx(stuSheet.headers, ['StudentsId']);
        const sNameIdx = findHeaderIdx(stuSheet.headers, ['Student Name']);
        if (bIdx !== -1) {
          const bCol = colIndexToLetter(bIdx);
          const batchPatches = [];
          for (let i = 0; i < stuSheet.rows.length; i++) {
            const sr = stuSheet.rows[i];
            if (String(sr[bIdx] || '').trim().toLowerCase() === previousName.trim().toLowerCase()) {
              batchPatches.push({ range: `'students_database'!${bCol}${i + 2}`, values: [[name]] });
              await appendBatchHistoryToSheet({
                studentId: sr[sIdIdx] || '',
                studentName: sr[sNameIdx] || '',
                previousBatch: previousName,
                newBatch: name,
                changedBy: 'Batch Rename',
              });
            }
          }
          if (batchPatches.length > 0) {
            await sheets.spreadsheets.values.batchUpdate({
              spreadsheetId: ACADEMIC_DB_ID,
              requestBody: { valueInputOption: 'USER_ENTERED', data: batchPatches },
            });
          }
        }
      }
    } else {
      await appendSheetRow(ACADEMIC_DB_ID, 'Batches', [name, subjectsCsv || '', classRoom || ''], ['Batches', 'Subject', 'ClassRoom']);
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] Batch write-through warning:', err.message);
    return false;
  }
}

export async function deleteBatchFromSheet(batchName, action, targetBatchName) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  const sheets = getSheetsClient();
  if (!sheets) return false;
  try {
    // 1. Handle affected students in students_database
    const stuSheet = await getRawSheet(ACADEMIC_DB_ID, 'students_database');
    const bIdx = findHeaderIdx(stuSheet.headers, ['Batch']);
    const sIdIdx = findHeaderIdx(stuSheet.headers, ['StudentsId']);
    const sNameIdx = findHeaderIdx(stuSheet.headers, ['Student Name']);
    const matchedRows = [];
    for (let i = 0; i < stuSheet.rows.length; i++) {
      if (String(stuSheet.rows[i][bIdx] || '').trim().toLowerCase() === batchName.trim().toLowerCase()) {
        matchedRows.push({ rowNum: i + 2, row: stuSheet.rows[i] });
      }
    }

    if (matchedRows.length > 0) {
      if (action === 'shift_students' && targetBatchName) {
        const colLetter = colIndexToLetter(bIdx);
        await sheets.spreadsheets.values.batchUpdate({
          spreadsheetId: ACADEMIC_DB_ID,
          requestBody: {
            valueInputOption: 'USER_ENTERED',
            data: matchedRows.map((m) => ({
              range: `'students_database'!${colLetter}${m.rowNum}`,
              values: [[targetBatchName]],
            })),
          },
        });
        for (const m of matchedRows) {
          await appendBatchHistoryToSheet({
            studentId: m.row[sIdIdx] || '',
            studentName: m.row[sNameIdx] || '',
            previousBatch: batchName,
            newBatch: targetBatchName,
            changedBy: 'Batch Deleted (Shift)',
          });
        }
      } else if (action === 'delete_students') {
        for (const m of matchedRows.slice().reverse()) {
          const padded = stuSheet.headers.map((_, idx) => m.row[idx] ?? '');
          await appendSheetRow(
            ACADEMIC_DB_ID,
            'deleted_students_archive',
            [new Date().toLocaleDateString('en-US'), 'Batch deleted', batchName, ...padded],
            ['Archived At', 'Archive Reason', 'Source Batch', ...stuSheet.headers]
          );
          await deleteSheetRow(ACADEMIC_DB_ID, 'students_database', m.rowNum);
        }
      }
    }

    // 2. Delete batch row from Batches
    const bSheet = await getRawSheet(ACADEMIC_DB_ID, 'Batches');
    const bnIdx = findHeaderIdx(bSheet.headers, ['Batches', 'BatchName']);
    const bRowIdx = bSheet.rows.findIndex((r) => String(r[bnIdx] || '').trim().toLowerCase() === batchName.trim().toLowerCase());
    if (bRowIdx !== -1) {
      await deleteSheetRow(ACADEMIC_DB_ID, 'Batches', bRowIdx + 2);
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] Delete batch write-through warning:', err.message);
    return false;
  }
}

export async function writeSubjectToSheet(action, { name, code, oldCode }) {
  const { ACADEMIC_DB_ID } = getSpreadsheetIds();
  try {
    const { headers, rows } = await getRawSheet(ACADEMIC_DB_ID, 'Subjects');
    const nameIdx = findHeaderIdx(headers, ['Subjects', 'SubjectName']);
    const codeIdx = findHeaderIdx(headers, ['Subject_code', 'SubjectCode']);
    if (action === 'CREATE') {
      await appendSheetRow(ACADEMIC_DB_ID, 'Subjects', [name, code], ['Subjects', 'Subject_code']);
    } else if (action === 'UPDATE') {
      const target = (oldCode || code || '').trim().toLowerCase();
      const idx = rows.findIndex((r) => String(r[codeIdx] || '').trim().toLowerCase() === target);
      if (idx !== -1) {
        const row = [...rows[idx]];
        if (name !== undefined) row[nameIdx] = name;
        if (code !== undefined) row[codeIdx] = code;
        await updateSheetRow(ACADEMIC_DB_ID, 'Subjects', idx + 2, row);
      }
    } else if (action === 'DELETE') {
      const target = (code || '').trim().toLowerCase();
      const idx = rows.findIndex((r) => String(r[codeIdx] || '').trim().toLowerCase() === target);
      if (idx !== -1) {
        await deleteSheetRow(ACADEMIC_DB_ID, 'Subjects', idx + 2);
      }
    }
    return true;
  } catch (err) {
    console.warn('[Sheets] Subject write-through warning:', err.message);
    return false;
  }
}
