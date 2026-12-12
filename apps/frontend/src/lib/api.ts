import axios from 'axios';

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

export const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Add auth token to requests
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Handle auth errors
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      window.location.href = '/auth/login';
    }
    return Promise.reject(error);
  }
);

// Auth endpoints
export const authApi = {
  login: (credentials: { username: string; password: string }) =>
    api.post('/auth/login', credentials),
  
  refresh: () => api.post('/auth/refresh'),
  
  logout: () => api.post('/auth/logout'),
};

// Users endpoints
export const usersApi = {
  getMe: () => api.get('/users/me'),
  updateMe: (data: any) => api.put('/users/me', data),
};

// Students endpoints
export const studentsApi = {
  getAll: (params?: any) => api.get('/students', { params }),
  getById: (id: string) => api.get(`/students/${id}`),
  create: (data: any) => api.post('/students', data),
  update: (id: string, data: any) => api.put(`/students/${id}`, data),
  delete: (id: string) => api.delete(`/students/${id}`),
  
  // Admissions
  getAdmissions: (params?: any) => api.get('/students/admissions', { params }),
  createAdmission: (data: any) => api.post('/students/admissions', data),
  getNew: () => api.get('/students/new'),
  deleteAdmission: (id: string) => api.delete(`/students/admissions/${id}`),
  deleteDuplicate: (id: string, studentId: string) =>
    api.delete(`/students/admissions/duplicate/${id}`, { params: { studentId } }),
  
  // Batch changes
  changeBatch: (data: { studentId: string; newBatchId: string }) =>
    api.post('/students/batch-change', data),
  
  getBatchHistory: (studentId: string) =>
    api.get(`/students/batch-history/${studentId}`),

  // Sync and duplicates
  getSyncPreview: () => api.get('/students/sync-preview'),
  syncIds: () => api.post('/students/sync'),
  getDuplicates: () => api.get('/students/duplicates'),
  backfill: (dryRun = false) => api.post('/students/backfill', { dryRun }),
};

// Employees endpoints
export const employeesApi = {
  getAll: () => api.get('/employees'),
  getById: (id: string) => api.get(`/employees/${id}`),
  create: (data: any) => api.post('/employees', data),
  update: (id: string, data: any) => api.put(`/employees/${id}`, data),
  delete: (id: string) => api.delete(`/employees/${id}`),
};

// Teachers endpoints
export const teachersApi = {
  getAll: () => api.get('/teachers'),
  getById: (id: string) => api.get(`/teachers/${id}`),
  create: (data: any) => api.post('/teachers', data),
  update: (id: string, data: any) => api.put(`/teachers/${id}`, data),
  delete: (id: string) => api.delete(`/teachers/${id}`),
};

// Batches endpoints
export const batchesApi = {
  getAll: () => api.get('/batches'),
  getById: (id: string) => api.get(`/batches/${id}`),
  create: (data: any) => api.post('/batches', data),
  update: (id: string, data: any) => api.put(`/batches/${id}`, data),
  delete: (id: string, params?: { action?: string; targetBatchId?: string }) =>
    api.delete(`/batches/${id}`, { params }),
  
  // Subjects in batch
  addSubject: (batchId: string, subjectId: string) =>
    api.post(`/batches/${batchId}/subjects`, { subjectId }),
  removeSubject: (batchId: string, subjectId: string) =>
    api.delete(`/batches/${batchId}/subjects/${subjectId}`),
};

// Subjects endpoints
export const subjectsApi = {
  getAll: () => api.get('/subjects'),
  getById: (id: string) => api.get(`/subjects/${encodeURIComponent(id)}`),
  create: (data: any) => api.post('/subjects', data),
  update: (id: string, data: any) => api.put(`/subjects/${encodeURIComponent(id)}`, data),
  delete: (id: string) => api.delete(`/subjects/${encodeURIComponent(id)}`),
};

export const syncApi = {
  getStatus: () => api.get('/sync/status'),
  trigger: () => api.post('/sync/trigger'),
};

// Classes endpoints
export const classesApi = {
  getBootstrap: () => api.get('/classes/bootstrap'),
  getRecurring: (batchId?: string) => api.get('/classes/recurring', { params: { batchId } }),
  saveRecurring: (data: any) => api.post('/classes/recurring', data),
  getScheduleForDate: (date: string) => api.get(`/classes/schedule/${date}`),
  getPartialOverrides: (date: string) => api.get(`/classes/partial/${date}`),
  savePartialOverride: (data: any) => api.post('/classes/partial', data),
  getWorkTimes: () => api.get('/classes/work-time'),
  saveWorkTime: (data: any) => api.post('/classes/work-time', data),
  deleteWorkTime: (teacherId: string) => api.delete(`/classes/work-time/${teacherId}`),
  getAbsences: (params?: any) => api.get('/classes/absences', { params }),
  saveAbsence: (data: any) => api.post('/classes/absences', data),
  getMerged: (date: string) => api.get(`/classes/merged/${date}`),
  saveMerged: (data: any) => api.post('/classes/merged', data),
  deleteMerged: (id: string) => api.delete(`/classes/merged/${id}`),
  getSunday: (date: string) => api.get(`/classes/sunday/${date}`),
  saveSunday: (data: any) => api.post('/classes/sunday', data),
  deleteSunday: (id: string) => api.delete(`/classes/sunday/${id}`),
  getFreeTime: (params: any) => api.get('/classes/analytics/free-time', { params }),
  getAvailable: (params: any) => api.get('/classes/analytics/available', { params }),
};

// Tasks endpoints
export const tasksApi = {
  getAll: (params?: any) => api.get('/tasks', { params }),
  getById: (id: string) => api.get(`/tasks/${id}`),
  create: (data: any) => api.post('/tasks', data),
  update: (id: string, data: any) => api.put(`/tasks/${id}`, data),
  delete: (id: string) => api.delete(`/tasks/${id}`),
  
  // Task completions
  complete: (taskId: string, data?: any) =>
    api.post(`/tasks/${taskId}/complete`, data),
  
  // Task ratings
  rate: (taskId: string, data: { rating: number; notes?: string }) =>
    api.post(`/tasks/${taskId}/rate`, data),
};

// Heads and Syllabus endpoints
export const headsApi = {
  getBootstrap: () => api.get('/heads/bootstrap'),
  saveSubjectHead: (data: any) => api.post('/heads/subject', data),
  saveBatchHead: (data: any) => api.post('/heads/batch', data),
  deleteSubjectHead: (id: string) => api.delete(`/heads/subject/${id}`),
  deleteBatchHead: (id: string) => api.delete(`/heads/batch/${id}`),
  getSyllabus: (params: any) => api.get('/heads/syllabus', { params }),
  saveSyllabus: (data: any) => api.post('/heads/syllabus', data),
  deleteSyllabus: (id: string) => api.delete(`/heads/syllabus/${id}`),
  getSyllabusOverview: () => api.get('/heads/syllabus/overview'),
  getSyllabusPdf: (params: any) => api.get('/heads/syllabus/pdf', { params }),
};

// Performance endpoints
export const performanceApi = {
  getLeaderboard: (params?: any) => api.get('/performance/leaderboard', { params }),
  getStudentReport: (studentId: string, params?: any) =>
    api.get(`/performance/report/${studentId}`, { params }),
};

// Daily academic follow-up alerts
export const dailyAlertsApi = {
  get: (date: string) => api.get('/daily-alerts', { params: { date } }),
};

// Grievance Department endpoints
export const grievanceApi = {
  getDashboard: () => api.get('/grievance/dashboard'),

  getComplaints: () => api.get('/grievance/complaints'),
  getComplaint: (complaintId: string) => api.get(`/grievance/complaints/${complaintId}`),
  searchComplaints: (q: string) => api.get('/grievance/complaints/search', { params: { q } }),
  createComplaint: (data: any) => api.post('/grievance/complaints', data),
  updateComplaint: (complaintId: string, data: any) => api.put(`/grievance/complaints/${complaintId}`, data),
  deleteComplaint: (complaintId: string) => api.delete(`/grievance/complaints/${complaintId}`),

  getPendingCalls: () => api.get('/grievance/pending-calls'),
  getCallLogs: (limit?: number) => api.get('/grievance/call-logs', { params: { limit } }),
  getCallbacks: () => api.get('/grievance/callbacks'),
  getCallSummary: () => api.get('/grievance/call-summary'),
  logCall: (data: any) => api.post('/grievance/calls', data),
  getCallRecords: (complaintId: string) => api.get(`/grievance/calls/${complaintId}`),
};

// Exams endpoints
export const examsApi = {
  getAll: () => api.get('/exams'),
  save: (data: any) => api.post('/exams', data),
  delete: (id: string) => api.delete(`/exams/${id}`),
  bootstrap: () => api.get('/exams/bootstrap'),
};

// Calling / Telecaller endpoints
export const callingApi = {
  getDashboard: (params?: { date?: string; batch?: string; taskType?: string }) =>
    api.get('/calling/dashboard', { params }),
  createTask: (data: any) => api.post('/calling/task/create', data),
  updateStatus: (data: any) => api.post('/calling/status/update', data),
  sendDropMessage: (data: any) => api.post('/calling/drop-message', data),
  markCompleted: (data: any) => api.post('/calling/complete', data),
};

