export const STUDENT_MATCH_FIELDS = [
  'startSession',
  'endSession',
  'dateOfApplication',
  'studentName',
  'fatherName',
  'dob',
  'mobileNumbers',
  'email',
  'motherName',
  'category',
  'fatherOccupation',
  'defenceService',
  'jobDescription',
  'class',
  'presentSchool'
];

export const STUDENT_MATCH_STRONG_FIELDS = [
  'studentName',
  'fatherName',
  'mobileNumbers',
  'dob',
  'email'
];

export const DB_DUPLICATE_MATCH_FIELDS = [
  'studentName',
  'fatherName',
  'dob',
  'mobileNumbers',
  'email',
  'motherName',
  'category',
  'fatherOccupation',
  'defenceService',
  'jobDescription',
  'class',
  'presentSchool'
];

export const BACKFILL_FIELDS = [
  'startSession',
  'endSession',
  'dateOfApplication',
  'studentName',
  'fatherName',
  'dob',
  'mobileNumbers',
  'email',
  'motherName',
  'category',
  'fatherOccupation',
  'defenceService',
  'jobDescription',
  'class',
  'presentSchool',
  'program'
];

export function normalizeStudentId(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim().replace(/\s+/g, '').toUpperCase();
}

export function normalizeStudentIdComparable(value) {
  const normalized = normalizeStudentId(value);
  if (!normalized) return '';
  const numericLike = normalized.match(/^(\d+)(?:\.0+)?$/);
  if (numericLike) return numericLike[1];
  return normalized.replace(/[^A-Z0-9]/g, '');
}

export function normalizeDateValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString().split('T')[0];
  }
  const raw = String(value).trim();
  if (!raw) return '';

  // YYYY-MM-DD or YYYY/MM/DD
  let m = raw.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY or MM/DD/YYYY (Google Sheets commonly uses M/D/YYYY or D/M/YYYY)
  m = raw.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (m) {
    const a = parseInt(m[1], 10);
    const b = parseInt(m[2], 10);
    const y = m[3];
    // Handle unambiguously if > 12, otherwise interpret consistently
    let month = a;
    let day = b;
    if (a > 12 && b <= 12) {
      day = a;
      month = b;
    } else if (b > 12 && a <= 12) {
      month = a;
      day = b;
    }
    return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().split('T')[0];
  }
  return raw.toLowerCase();
}

export function parseMobileNumbers(value) {
  if (value === null || value === undefined) return '';
  const raw = String(value).trim();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        return arr.map((x) => String(x || '').trim()).filter(Boolean).join(', ');
      }
    } catch {
      // fall through
    }
  }
  return raw;
}

export function normalizeMatchField(field, value) {
  if (value === null || value === undefined) return '';
  if (['dob', 'dateOfApplication', 'startSession', 'endSession'].includes(field)) {
    return normalizeDateValue(value);
  }
  const str = String(value).trim();
  if (!str) return '';
  if (field === 'mobileNumbers') {
    return str.replace(/\D+/g, '');
  }
  if (field === 'email') {
    return str.toLowerCase().replace(/\s+/g, '');
  }
  return str.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function buildStudentMatchKey(row) {
  const parts = STUDENT_MATCH_FIELDS.map((f) => normalizeMatchField(f, row[f]));
  if (parts.every((p) => !p)) return '';
  return parts.join('|');
}

export function buildDatabaseDuplicateKey(row) {
  const parts = DB_DUPLICATE_MATCH_FIELDS.map((f) => normalizeMatchField(f, row[f]));
  if (parts.every((p) => !p)) return '';
  return parts.join('|');
}

export function findNonConflictingBestMatches(sourceRow, targetRows, minMatchedFields = 3) {
  const sourceNorm = {};
  for (const f of STUDENT_MATCH_FIELDS) {
    sourceNorm[f] = normalizeMatchField(f, sourceRow[f]);
  }

  let bestScore = 0;
  let candidates = [];

  for (const targetRow of targetRows) {
    let matched = 0;
    let conflicting = false;
    let strongMatched = false;

    for (const f of STUDENT_MATCH_FIELDS) {
      const srcVal = sourceNorm[f];
      const tgtVal = normalizeMatchField(f, targetRow[f]);
      if (srcVal && tgtVal) {
        if (srcVal === tgtVal) {
          matched++;
          if (STUDENT_MATCH_STRONG_FIELDS.includes(f)) strongMatched = true;
        } else {
          conflicting = true;
          break;
        }
      }
    }

    if (conflicting || matched < minMatchedFields || !strongMatched) continue;

    if (matched > bestScore) {
      bestScore = matched;
      candidates = [{ row: targetRow, compared: matched }];
    } else if (matched === bestScore) {
      candidates.push({ row: targetRow, compared: matched });
    }
  }

  return candidates;
}

export function isClassFourFiveSix(classVal) {
  const s = String(classVal || '').trim().toLowerCase();
  return /(^|[^a-z0-9])(4|5|6|four|five|six)([^a-z0-9]|$)/i.test(s);
}
