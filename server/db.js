import pg from 'pg';
import sqlite3 from 'sqlite3';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Load server/.env first, then root .env as fallback
dotenv.config({ path: path.resolve(__dirname, '.env') });
dotenv.config({ path: path.resolve(ROOT_DIR, '.env') });

let dbType = 'none'; // 'postgres' | 'sqlite'
let pgPool = null;
let sqliteDb = null;

function convertSqlForSqlite(sql, params = []) {
  const expandedParams = [];
  const convertedSql = sql.replace(/\$(\d+)/g, (_, numStr) => {
    const idx = parseInt(numStr, 10) - 1;
    let val = idx >= 0 && idx < params.length ? params[idx] : null;
    if (val instanceof Date) val = val.toISOString();
    else if (typeof val === 'boolean') val = val ? 1 : 0;
    else if (val !== null && typeof val === 'object') val = JSON.stringify(val);
    expandedParams.push(val);
    return '?';
  });
  return { convertedSql, expandedParams };
}

export async function initDatabase() {
  let dbUrl = (process.env.DATABASE_URL || '').trim();

  // Supabase Free Plan Optimization: Rewrite port 5432 -> 6543 (Transaction Mode Pooler)
  if (dbUrl && dbUrl.includes('pooler.supabase.com:5432')) {
    console.log('[DB] Auto-optimizing Supabase pooler connection to port 6543 (Transaction Mode)...');
    dbUrl = dbUrl.replace('pooler.supabase.com:5432', 'pooler.supabase.com:6543');
  }

  if (dbUrl) {
    try {
      console.log('[DB] Attempting to connect to PostgreSQL (Supabase)...');
      pgPool = new pg.Pool({
        connectionString: dbUrl,
        ssl: { rejectUnauthorized: false },
        max: 5,
        idleTimeoutMillis: 5000,
        connectionTimeoutMillis: 10000,
      });
      await pgPool.query('SELECT 1');
      dbType = 'postgres';
      console.log('[DB] Connected to PostgreSQL successfully!');
      await createTables();
      return { dbType };
    } catch (err) {
      console.warn('[DB] PostgreSQL connection failed, falling back to SQLite3:', err.message);
      if (pgPool) {
        await pgPool.end().catch(() => {});
        pgPool = null;
      }
    }
  } else {
    console.log('[DB] DATABASE_URL not set; using local SQLite3 database.');
  }

  const dataDir = path.resolve(ROOT_DIR, 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'academic_manager.db');

  await new Promise((resolve, reject) => {
    sqliteDb = new sqlite3.Database(dbPath, (err) => {
      if (err) reject(err);
      else {
        dbType = 'sqlite';
        console.log(`[DB] Connected to SQLite fallback at: ${dbPath}`);
        resolve();
      }
    });
  });

  await query('PRAGMA journal_mode = WAL');
  await query('PRAGMA synchronous = NORMAL');
  await createTables();
  return { dbType };
}

export function getDbType() {
  return dbType;
}

export async function query(sql, params = []) {
  if (dbType === 'postgres') {
    const res = await pgPool.query(sql, params);
    return { rows: res.rows, rowCount: res.rowCount };
  }

  if (dbType === 'sqlite') {
    const { convertedSql, expandedParams } = convertSqlForSqlite(sql, params);
    const trimmed = convertedSql.trim();
    const upper = trimmed.toUpperCase();
    const isSelect = upper.startsWith('SELECT') || upper.startsWith('PRAGMA') || upper.startsWith('WITH') || upper.includes('RETURNING');

    if (isSelect) {
      return new Promise((resolve, reject) => {
        sqliteDb.all(trimmed, expandedParams, (err, rows) => {
          if (err) reject(err);
          else resolve({ rows: rows || [], rowCount: rows ? rows.length : 0 });
        });
      });
    }

    return new Promise((resolve, reject) => {
      sqliteDb.run(trimmed, expandedParams, function (err) {
        if (err) reject(err);
        else resolve({ rows: [], rowCount: this.changes || 0, lastID: this.lastID });
      });
    });
  }

  throw new Error('Database not initialized.');
}

async function runInSqliteTransaction(fn) {
  await query('BEGIN TRANSACTION');
  try {
    const result = await fn();
    await query('COMMIT');
    return result;
  } catch (err) {
    await query('ROLLBACK').catch(() => {});
    throw err;
  }
}

export async function batchInsert(tableName, columns, rowsData, chunkSize = 200) {
  if (!rowsData || rowsData.length === 0) return 0;
  let totalInserted = 0;

  const effectiveChunk = dbType === 'sqlite'
    ? Math.max(1, Math.min(chunkSize, Math.floor(800 / Math.max(1, columns.length))))
    : chunkSize;

  const colList = columns.join(', ');

  const execChunk = async (chunk) => {
    const params = [];
    const valueClauses = [];
    let paramIdx = 1;
    for (const row of chunk) {
      const rowPlaceholders = [];
      for (const col of columns) {
        params.push(row[col] !== undefined ? row[col] : null);
        rowPlaceholders.push(`$${paramIdx++}`);
      }
      valueClauses.push(`(${rowPlaceholders.join(', ')})`);
    }
    const sql = `INSERT INTO ${tableName} (${colList}) VALUES ${valueClauses.join(', ')}`;
    await query(sql, params);
    totalInserted += chunk.length;
  };

  if (dbType === 'sqlite') {
    await runInSqliteTransaction(async () => {
      for (let i = 0; i < rowsData.length; i += effectiveChunk) {
        await execChunk(rowsData.slice(i, i + effectiveChunk));
      }
    });
  } else {
    for (let i = 0; i < rowsData.length; i += effectiveChunk) {
      await execChunk(rowsData.slice(i, i + effectiveChunk));
    }
  }
  return totalInserted;
}

export async function batchUpsert(tableName, columns, conflictKey, updateColumns, rowsData, chunkSize = 200) {
  if (!rowsData || rowsData.length === 0) return 0;
  let totalProcessed = 0;

  const effectiveChunk = dbType === 'sqlite'
    ? Math.max(1, Math.min(chunkSize, Math.floor(800 / Math.max(1, columns.length))))
    : chunkSize;

  const colList = columns.join(', ');
  const conflictTarget = Array.isArray(conflictKey) ? conflictKey.join(', ') : conflictKey;
  const conflictClause = updateColumns && updateColumns.length > 0
    ? `ON CONFLICT (${conflictTarget}) DO UPDATE SET ${updateColumns.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`
    : `ON CONFLICT (${conflictTarget}) DO NOTHING`;

  const execChunk = async (chunk) => {
    const params = [];
    const valueClauses = [];
    let paramIdx = 1;
    for (const row of chunk) {
      const rowPlaceholders = [];
      for (const col of columns) {
        params.push(row[col] !== undefined ? row[col] : null);
        rowPlaceholders.push(`$${paramIdx++}`);
      }
      valueClauses.push(`(${rowPlaceholders.join(', ')})`);
    }
    const sql = `INSERT INTO ${tableName} (${colList}) VALUES ${valueClauses.join(', ')} ${conflictClause}`;
    await query(sql, params);
    totalProcessed += chunk.length;
  };

  if (dbType === 'sqlite') {
    await runInSqliteTransaction(async () => {
      for (let i = 0; i < rowsData.length; i += effectiveChunk) {
        await execChunk(rowsData.slice(i, i + effectiveChunk));
      }
    });
  } else {
    for (let i = 0; i < rowsData.length; i += effectiveChunk) {
      await execChunk(rowsData.slice(i, i + effectiveChunk));
    }
  }
  return totalProcessed;
}

async function createTables() {
  const statements = [
    `CREATE TABLE IF NOT EXISTS sync_meta (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS departments_auth (
      id TEXT PRIMARY KEY,
      department_id TEXT,
      department_name TEXT,
      head_name TEXT,
      parent_department TEXT,
      head_id TEXT,
      mobile TEXT,
      email TEXT,
      user_id TEXT UNIQUE,
      password TEXT,
      role TEXT DEFAULT 'MANAGER'
    )`,

    `CREATE TABLE IF NOT EXISTS prime_employees (
      employee_id TEXT PRIMARY KEY,
      name TEXT,
      department TEXT,
      sub_department TEXT,
      other_department TEXT,
      contact TEXT,
      joining_date TEXT,
      role TEXT,
      other_role TEXT,
      permanent_address TEXT,
      corresponding_address TEXT,
      status TEXT,
      email TEXT,
      dob TEXT,
      family_number TEXT,
      fathers_name TEXT,
      resigned_date TEXT,
      password TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS batches (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE,
      class_room TEXT,
      subjects_csv TEXT,
      is_active INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE,
      name TEXT UNIQUE,
      is_active INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS students (
      id TEXT PRIMARY KEY,
      row_number INTEGER,
      timestamp TEXT,
      student_id TEXT UNIQUE,
      start_session TEXT,
      end_session TEXT,
      date_of_application TEXT,
      student_name TEXT,
      father_name TEXT,
      dob TEXT,
      mobile_numbers TEXT,
      email TEXT,
      mother_name TEXT,
      category TEXT,
      father_occupation TEXT,
      defence_service TEXT,
      job_description TEXT,
      class TEXT,
      present_school TEXT,
      batch_id TEXT,
      batch_name TEXT,
      additional_language TEXT,
      program TEXT,
      status TEXT DEFAULT 'ACTIVE',
      deleted_at TEXT,
      updated_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS admissions (
      id TEXT PRIMARY KEY,
      row_number INTEGER,
      timestamp TEXT,
      student_id TEXT,
      start_session TEXT,
      end_session TEXT,
      date_of_application TEXT,
      student_name TEXT,
      father_name TEXT,
      dob TEXT,
      mobile_numbers TEXT,
      email TEXT,
      mother_name TEXT,
      category TEXT,
      father_occupation TEXT,
      defence_service TEXT,
      job_description TEXT,
      class TEXT,
      present_school TEXT,
      program TEXT,
      status TEXT DEFAULT 'PENDING',
      deleted_at TEXT,
      updated_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS cancelled_admissions (
      id TEXT PRIMARY KEY,
      cancelled_at TEXT,
      cancelled_by TEXT,
      cancel_reason TEXT,
      timestamp TEXT,
      student_id TEXT,
      start_session TEXT,
      end_session TEXT,
      date_of_application TEXT,
      student_name TEXT,
      father_name TEXT,
      dob TEXT,
      mobile_numbers TEXT,
      email TEXT,
      mother_name TEXT,
      category TEXT,
      father_occupation TEXT,
      defence_service TEXT,
      job_description TEXT,
      class TEXT,
      present_school TEXT,
      batch_name TEXT,
      additional_language TEXT,
      program TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS deleted_students_archive (
      id TEXT PRIMARY KEY,
      archived_at TEXT,
      archive_reason TEXT,
      source_batch TEXT,
      timestamp TEXT,
      student_id TEXT,
      student_name TEXT,
      father_name TEXT,
      dob TEXT,
      mobile_numbers TEXT,
      email TEXT,
      mother_name TEXT,
      category TEXT,
      father_occupation TEXT,
      defence_service TEXT,
      job_description TEXT,
      class TEXT,
      present_school TEXT,
      batch_name TEXT,
      additional_language TEXT,
      program TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS batch_change_history (
      id TEXT PRIMARY KEY,
      student_id TEXT,
      student_name TEXT,
      previous_batch TEXT,
      new_batch TEXT,
      date_of_change TEXT,
      changed_by TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      task_token TEXT UNIQUE,
      timestamp TEXT,
      employee_name TEXT,
      employee_id TEXT,
      task_type TEXT,
      task_for TEXT,
      role_for TEXT,
      task_detail TEXT,
      task_reason TEXT,
      task_ending_date TEXT,
      actual_complete_date TEXT,
      comment TEXT,
      giver_id TEXT,
      status TEXT DEFAULT 'PENDING',
      rating REAL,
      rater_id TEXT,
      rating_notes TEXT,
      rated_at TEXT,
      source TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS heads_assignments (
      id TEXT PRIMARY KEY,
      assignment_type TEXT,
      target_name TEXT,
      head_name TEXT,
      head_employee_id TEXT,
      assigned_date TEXT,
      assigned_by TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS syllabus_modules (
      id TEXT PRIMARY KEY,
      subject_name TEXT,
      batch_name TEXT,
      module_number TEXT,
      module_title TEXT,
      chapter_name TEXT,
      module_description TEXT,
      due_date TEXT,
      status TEXT DEFAULT 'Pending',
      last_updated TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS exam_types (
      id TEXT PRIMARY KEY,
      sheet_id TEXT,
      name TEXT,
      subjects_with_marks TEXT,
      updated_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS recurring_schedules (
      id TEXT PRIMARY KEY,
      batch TEXT,
      week_day TEXT,
      time_slot TEXT,
      subject TEXT,
      duty_type TEXT,
      class_room TEXT,
      teacher_id TEXT,
      teacher_name TEXT,
      updated_at TEXT,
      updated_by TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS batch_schedule_settings (
      batch TEXT PRIMARY KEY,
      use_day_wise INTEGER DEFAULT 0,
      updated_at TEXT,
      updated_by TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS partial_schedules (
      id TEXT PRIMARY KEY,
      date TEXT,
      batch TEXT,
      time_slot TEXT,
      subject TEXT,
      duty_type TEXT,
      class_room TEXT,
      original_teacher_id TEXT,
      replacement_teacher_id TEXT,
      reason TEXT,
      created_at TEXT,
      created_by TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS merged_classes (
      id TEXT PRIMARY KEY,
      date TEXT,
      original_batch TEXT,
      merged_batch TEXT,
      time_slot TEXT,
      subject TEXT,
      duty_type TEXT,
      class_room TEXT,
      teacher_id TEXT,
      teacher_name TEXT,
      reason TEXT,
      status TEXT,
      created_at TEXT,
      created_by TEXT,
      updated_at TEXT,
      updated_by TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS sunday_duties (
      id TEXT PRIMARY KEY,
      date TEXT,
      room_number TEXT,
      time_slot TEXT,
      start_time TEXT,
      end_time TEXT,
      teacher TEXT,
      remarks TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS teacher_work_times (
      teacher_id TEXT PRIMARY KEY,
      teacher_name TEXT,
      start_time TEXT,
      end_time TEXT,
      start_minutes INTEGER,
      end_minutes INTEGER,
      updated_at TEXT,
      updated_by TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS teacher_absences (
      id TEXT PRIMARY KEY,
      teacher_id TEXT,
      teacher_name TEXT,
      start_date TEXT,
      end_date TEXT,
      absence_type TEXT,
      reason TEXT,
      created_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS attendance_records (
      id TEXT PRIMARY KEY,
      date TEXT,
      batch TEXT,
      student_name TEXT,
      student_id TEXT,
      presence_type TEXT,
      teacher_id TEXT,
      teacher_name TEXT,
      call_reason TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS homework_records (
      id TEXT PRIMARY KEY,
      date TEXT,
      batch TEXT,
      teacher_id TEXT,
      teacher_name TEXT,
      subjects_checked TEXT,
      not_checked_subjects TEXT,
      students_count INTEGER,
      total_checks INTEGER,
      copy_forget_count INTEGER,
      created_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS homework_details (
      id TEXT PRIMARY KEY,
      date TEXT,
      batch TEXT,
      student_id TEXT,
      student_name TEXT,
      subject TEXT,
      status TEXT,
      teacher_id TEXT,
      teacher_name TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS test_results (
      id TEXT PRIMARY KEY,
      source TEXT,
      test_id TEXT,
      exam_date TEXT,
      batch_name TEXT,
      exam_type TEXT,
      student_id TEXT,
      student_name TEXT,
      rank_val TEXT,
      total_obtained REAL,
      exam_total_max REAL,
      subject_name TEXT,
      subject_obtained REAL,
      subject_max REAL,
      comment TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS exam_mapping (
      id TEXT PRIMARY KEY,
      exam_type TEXT,
      subject TEXT,
      subject_max_marks REAL,
      exam_total_max_marks REAL
    )`,

    `CREATE TABLE IF NOT EXISTS student_complaints (
      id TEXT PRIMARY KEY,
      complaint_id TEXT,
      date TEXT,
      teacher_name TEXT,
      teacher_id TEXT,
      department TEXT,
      student_name TEXT,
      student_id TEXT,
      batch TEXT,
      complaint_text TEXT,
      status TEXT,
      pdf_link TEXT,
      submitted_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS grievance_complaints (
      complaint_id TEXT PRIMARY KEY,
      student_id TEXT,
      student_name TEXT,
      parent_email TEXT,
      department TEXT,
      complaint_type TEXT,
      complaint_text TEXT,
      priority TEXT,
      status TEXT,
      assigned_to TEXT,
      hod_response TEXT,
      employee_response TEXT,
      created_date TEXT,
      last_updated TEXT,
      resolution_date TEXT,
      father_name TEXT,
      mother_name TEXT,
      complainant_name TEXT,
      complainant_relation TEXT,
      complainant_mobile TEXT,
      expected_resolution_date TEXT,
      resolved_date TEXT,
      created_by_id TEXT,
      created_by_name TEXT,
      deleted_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS call_records (
      id TEXT PRIMARY KEY,
      call_id TEXT,
      call_date TEXT,
      student_id TEXT,
      student_name TEXT,
      father_name TEXT,
      mobile_number TEXT,
      batch TEXT,
      task_type TEXT,
      call_status TEXT,
      call_outcome TEXT,
      drop_message_status TEXT,
      drop_message_content TEXT,
      remarks TEXT,
      task_key TEXT,
      complaint_id TEXT,
      employee_id TEXT,
      employee_name TEXT,
      created_at TEXT,
      updated_at TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS job_positions (
      position_id TEXT PRIMARY KEY,
      position_name TEXT,
      department_name TEXT,
      parent_department TEXT
    )`,

    `CREATE TABLE IF NOT EXISTS job_requisitions (
      id TEXT PRIMARY KEY,
      timestamp TEXT,
      requester_emp_id TEXT,
      requester_dept TEXT,
      requester_pos TEXT,
      department TEXT,
      position TEXT,
      num_candidates INTEGER,
      salary TEXT,
      required_by TEXT,
      job_description TEXT,
      candidate_requirements TEXT,
      status TEXT
    )`,

    `CREATE INDEX IF NOT EXISTS idx_students_batch ON students (batch_name)`,
    `CREATE INDEX IF NOT EXISTS idx_students_sid ON students (student_id)`,
    `CREATE INDEX IF NOT EXISTS idx_admissions_sid ON admissions (student_id)`,
    `CREATE INDEX IF NOT EXISTS idx_att_date_batch ON attendance_records (date, batch)`,
    `CREATE INDEX IF NOT EXISTS idx_hw_det_date_batch ON homework_details (date, batch)`,
    `CREATE INDEX IF NOT EXISTS idx_results_sid ON test_results (student_id)`
  ];

  for (const stmt of statements) {
    await query(stmt);
  }
  console.log('[DB] Schema verified/created successfully.');
}
