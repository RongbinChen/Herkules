import axios from 'axios'

const API_URL = import.meta.env.VITE_API_URL || ''

function parseJwtPayload(token) {
  try {
    const [, payload] = token.split('.')
    if (!payload) return null
    return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))
  } catch {
    return null
  }
}

function isTokenExpired(token) {
  if (!token) return true
  const payload = parseJwtPayload(token)
  if (!payload?.exp) return false
  return payload.exp * 1000 <= Date.now()
}

const api = axios.create({
  baseURL: API_URL ? `${API_URL}/api` : '/api',
})

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token')
  if (token && !isTokenExpired(token)) {
    config.headers.Authorization = `Bearer ${token}`
  } else if (token) {
    localStorage.removeItem('token')
    localStorage.removeItem('user')
  }
  return config
})

export const authAPI = {
  // Admin-only: provisions a new account (requires an admin token). Public
  // self-registration is disabled server-side.
  register: (data) => api.post('/auth/register', data),
  login: (data) => api.post('/auth/login', data),
}

export const eventsAPI = {
  getAll: () => api.get('/events'),
  create: (data) => api.post('/events', data),
  update: (id, data) => api.put(`/events/${id}`, data),
  delete: (id) => api.delete(`/events/${id}`),
  exportIcs: () => api.get('/events/export.ics', { responseType: 'blob' }),
  // Owner-driven resolution of auto-created report reminders.
  dueReminders: () => api.get('/events/due-reminders'),
  resolveReminder: (id, data) => api.post(`/events/due-reminders/${id}/resolve`, data),
}

export const customersAPI = {
  getAll: () => api.get('/customers'),
  get: (id) => api.get(`/customers/${id}`),
  create: (data) => api.post('/customers', data),
  update: (id, data) => api.put(`/customers/${id}`, data),
  delete: (id) => api.delete(`/customers/${id}`),
  geocode: (address) => api.post('/customers/geocode', { address }),
  addNote: (id, content) => api.post(`/customers/${id}/notes`, { content }),
  updateNote: (id, noteId, content) => api.put(`/customers/${id}/notes/${noteId}`, { content }),
  deleteNote: (id, noteId) => api.delete(`/customers/${id}/notes/${noteId}`),
  // Cross-reference: link / unlink a tender-project thread to a customer.
  linkProject: (id, data) => api.post(`/customers/${id}/projects`, data),
  unlinkProject: (id, linkId) => api.delete(`/customers/${id}/projects/${linkId}`),
  createShare: (data) => api.post('/customers/share', data),
  // GMT tasks + service reports. The backend holds the service token.
  fieldService: (id) => api.get(`/customers/${id}/field-service`, { timeout: 12000 }),
  // Public — no auth required (interceptor omits the header when logged out).
  getShared: (token) => api.get(`/customers/share/${token}`),
}

export const visitReportsAPI = {
  list: (params = {}) => api.get('/visit-reports', { params }),
  get: (id) => api.get(`/visit-reports/${id}`),
  // Public read-only view. The interceptor sends a bearer token only when one
  // is still valid; the route itself does not require it.
  getShared: (token) => api.get(`/visit-reports/share/${encodeURIComponent(token)}`),
  sharedPhoto: (token, storedName) => api.get(
    `/visit-reports/share/${encodeURIComponent(token)}/photos/${encodeURIComponent(storedName)}`,
    { responseType: 'blob' },
  ),
  enableShare: (id) => api.post(`/visit-reports/${id}/share`),
  disableShare: (id) => api.delete(`/visit-reports/${id}/share`),
  create: (data) => api.post('/visit-reports', data),
  // Reports already on file for the same customer on the same visit day. Warns
  // about a re-import or a second write-up of the same meeting; never blocks.
  duplicates: (params) => api.get('/visit-reports/duplicates', { params }),
  update: (id, data) => api.put(`/visit-reports/${id}`, data),
  delete: (id) => api.delete(`/visit-reports/${id}`),
  // AI-structure raw notes (+ optional photos) into a draft — multipart, not saved.
  generate: (formData) => api.post('/visit-reports/generate', formData),
  // Concise AI summary of report text — keeps the body original, fills the summary field.
  summarize: (text) => api.post('/visit-reports/summarize', { text }),
  // Download the report as a .docx (pandoc-rendered on the server).
  exportDocx: (id) => api.get(`/visit-reports/${id}/export`, { responseType: 'blob' }),
  // Authenticated. <img src> cannot send the bearer token, so callers fetch a blob.
  attachment: (id, storedName) => api.get(
    `/visit-reports/${id}/attachments/${encodeURIComponent(storedName)}`,
    { responseType: 'blob' },
  ),
  photo: (id, storedName) => api.get(
    `/visit-reports/${id}/photos/${encodeURIComponent(storedName)}`,
    { responseType: 'blob' },
  ),
  photoFile: (storedName) => api.get(
    `/visit-reports/files/${encodeURIComponent(storedName)}`,
    { responseType: 'blob' },
  ),
  regenerateCaption: (id, storedName) => api.post(
    `/visit-reports/${id}/photos/${encodeURIComponent(storedName)}/caption`,
  ),
  captionDraft: (storedName, data) => api.post(
    `/visit-reports/photos/${encodeURIComponent(storedName)}/caption`,
    data,
  ),
}

// Unified command search (/customer /project /report).
export const searchAPI = {
  query: (type, q) => api.get('/search', { params: { type, q } }),
}

// Workspace AI assistant (DeepSeek tool loop over module data). Multi-step
// queries can take a while — give it a generous timeout.
const withContractToken = (token, extra = {}) => (
  token ? { ...extra, headers: { ...(extra.headers || {}), 'X-Contract-Token': token } } : extra
)

export const assistantAPI = {
  listThreads: () => api.get('/assistant/threads'),
  getThread: (id, token, lang) => api.get(`/assistant/threads/${id}`, withContractToken(token, {
    params: lang ? { lang } : undefined,
  })),
  createThread: () => api.post('/assistant/threads'),
  deleteThread: (id) => api.delete(`/assistant/threads/${id}`),
  chat: (messages, lang, { threadId, token } = {}) => api.post(
    '/assistant/chat',
    { messages, lang, threadId },
    withContractToken(token, { timeout: 180000 }),
  ),
}

// Hot projects — internal sales open/potential projects tracking (sensitive).
export const hotProjectsAPI = {
  list: (params = {}) => api.get('/hotprojects', { params }),
  get: (id) => api.get(`/hotprojects/${id}`),
  create: (data) => api.post('/hotprojects', data),
  update: (id, data) => api.put(`/hotprojects/${id}`, data),
  delete: (id) => api.delete(`/hotprojects/${id}`),
  addUpdate: (id, data) => api.post(`/hotprojects/${id}/updates`, data),
  close: (id, data) => api.post(`/hotprojects/${id}/close`, data),
  reopen: (id) => api.post(`/hotprojects/${id}/reopen`),
  summarize: (id) => api.post(`/hotprojects/${id}/summarize`),
  deleteUpdate: (id, updateId) => api.delete(`/hotprojects/${id}/updates/${updateId}`),
  // Shared date strip. Not filtered by hot-project visibility.
  calendar: () => api.get('/hotprojects/calendar'),
  createAlias: (data) => api.post('/hotprojects/aliases', data),
  updateAlias: (id, data) => api.put(`/hotprojects/aliases/${id}`, data),
  confirmAlias: (id) => api.post(`/hotprojects/aliases/${id}/confirm`),
  deleteAlias: (id) => api.delete(`/hotprojects/aliases/${id}`),
}

export const followUpsAPI = {
  catalogue: () => api.get('/followups/catalogue'),
  // Compact execution strip for the dashboard. Dates already stored on the
  // follow-up; no contract value and no contract filenames.
  dashboard: () => api.get('/followups/dashboard'),
  list: (params = {}) => api.get('/followups', { params }),
  // The price is absent until the same unlock token the contract files use
  // is sent. Omit it and the record still loads; the amount does not.
  get: (id, token) => api.get(`/followups/${id}`, token ? withUnlock(token) : undefined),
  create: (data, token) => api.post('/followups', data, token ? withUnlock(token) : undefined),
  update: (id, data, token) => api.put(`/followups/${id}`, data, token ? withUnlock(token) : undefined),
  delete: (id) => api.delete(`/followups/${id}`),
  // Milestones are addressed by kind, not by row id — a record has at most one
  // of each, so the client never has to track which ones exist yet.
  saveMilestone: (id, kind, data) => api.put(`/followups/${id}/milestones/${kind}`, data),
  clearMilestone: (id, kind) => api.delete(`/followups/${id}/milestones/${kind}`),
  notifyMilestone: (id, kind) => api.post(`/followups/${id}/milestones/${kind}/notify`),
  addContact: (id, data) => api.post(`/followups/${id}/contacts`, data),
  updateContact: (id, contactId, data) => api.put(`/followups/${id}/contacts/${contactId}`, data),
  deleteContact: (id, contactId) => api.delete(`/followups/${id}/contacts/${contactId}`),
  addUpdate: (id, data) => api.post(`/followups/${id}/updates`, data),
  deleteUpdate: (id, updateId) => api.delete(`/followups/${id}/updates/${updateId}`),
  // Linked contracts sit behind the contracts module's team PIN, so these three
  // carry the same unlock token every /contracts call does.
  contracts: (id, token) => api.get(`/followups/${id}/contracts`, withUnlock(token)),
  availableContracts: (id, token) => api.get(`/followups/${id}/contracts/available`, withUnlock(token)),
  linkContracts: (id, fileIds, token) => api.put(`/followups/${id}/contracts`, { fileIds }, withUnlock(token)),
  // Reads the machine model / contract value / contract number out of the
  // selected files. Cached summaries return at once; an unread file spends
  // about a minute of GPU, hence the long timeout — bounded, so a wedged DGX
  // does not hold the dialog open forever.
  prefill: (fileIds, team, token) => api.post('/followups/prefill', { fileIds, team }, withUnlock(token, { timeout: 180000 })),
  // Commercial contracts with no live follow-up. Same PIN as the files: the
  // names are what the lock withholds.
  openOrders: (token) => api.get('/followups/open-orders', withUnlock(token)),
  // Proposed milestones. Cached summaries return at once; a contract the
  // summary could not date spends a DGX read, hence the same long timeout as
  // prefill. Apply is separate and does not call the model.
  suggestTimeline: (fileIds, token, deliveryStart) => api.post(
    '/followups/timeline',
    { fileIds, ...(deliveryStart ? { deliveryStart } : {}) },
    withUnlock(token, { timeout: 180000 }),
  ),
  suggestRecordTimeline: (id, token, deliveryStart) => api.post(
    `/followups/${id}/timeline`,
    deliveryStart ? { deliveryStart } : {},
    withUnlock(token, { timeout: 180000 }),
  ),
  applyTimeline: (id, proposals, replaceOrOpts = false) => {
    const opts = replaceOrOpts && typeof replaceOrOpts === 'object'
      ? replaceOrOpts
      : { replace: replaceOrOpts === true }
    return api.post(`/followups/${id}/timeline/apply`, {
      proposals,
      replace: opts.replace === true,
      corrections: opts.corrections === true,
    })
  },
}

export const agentsAPI = {
  getAll: () => api.get('/agents'),
  get: (id) => api.get(`/agents/${id}`),
  create: (data) => api.post('/agents', data),
  update: (id, data) => api.put(`/agents/${id}`, data),
  delete: (id) => api.delete(`/agents/${id}`),
}

export const tripsAPI = {
  getAll: () => api.get('/trips'),
  get: (id) => api.get(`/trips/${id}`),
  create: (data) => api.post('/trips', data),
  update: (id, data) => api.put(`/trips/${id}`, data),
  delete: (id) => api.delete(`/trips/${id}`),
  // planItinerary tries v4-pro then v4-flash, each with a 150s abort, so the
  // worst case is ~300s. Say so rather than relying on axios' default of none.
  plan: (id) => api.post(`/trips/${id}/plan`, null, { timeout: 300000 }),
  // One paste → the planner's constraint list. Runs on the local model, which
  // answers in seconds; the timeout covers the cloud fallback's slower path.
  planBrief: (payload) => api.post('/trips/plan-brief', payload, { timeout: 120000 }),
  // Public — no auth required (interceptor simply omits the header when logged out).
  getShared: (token) => api.get(`/trips/share/${token}`),
}

// Contract files. Every call except unlock/pin carries the short-lived token
// minted by unlock — the server rejects the request without it, so this is not
// a UI convenience but the actual gate.
const withUnlock = (token, extra = {}) => ({
  ...extra,
  headers: { ...(extra.headers || {}), 'X-Contract-Token': token },
})

export const contractsAPI = {
  unlock: (team, pin) => api.post('/contracts/unlock', { team, pin }),
  // Exempt accounts only. The body has no PIN; the server checks the account
  // email and, when it is on the allowlist, returns the same team token.
  openSession: (team) => api.post('/contracts/unlock', { team }),
  pinStatus: () => api.get('/contracts/pin-status'),
  setPin: (team, pin) => api.put('/contracts/pin', { team, pin }),
  list: (customerId, token) => api.get(`/contracts/customer/${customerId}`, withUnlock(token)),
  upload: (customerId, token, formData, onUploadProgress) =>
    api.post(`/contracts/customer/${customerId}`, formData, withUnlock(token, { onUploadProgress })),
  download: (fileId, token) =>
    api.get(`/contracts/files/${fileId}/download`, withUnlock(token, { responseType: 'blob' })),
  remove: (fileId, token) => api.delete(`/contracts/files/${fileId}`, withUnlock(token)),
  // Cross-customer list for the standalone Contracts module. `params` takes
  // docType / customerId / q / limit / offset; team is never sent — the server
  // takes it from the unlock token and ignores anything the client claims.
  listAll: (params, token) => api.get('/contracts/files', withUnlock(token, { params })),
  summary: (token) => api.get('/contracts/files/summary', withUnlock(token)),
  // Customers that have contracts on file for the unlocked team — feeds the
  // Ask-AI picker so it only offers customers a question can be answered from.
  askCustomers: (token) => api.get('/contracts/customers', withUnlock(token)),
  patch: (fileId, data, token) => api.patch(`/contracts/files/${fileId}`, data, withUnlock(token)),
  // Key-terms summary of one file. Uncached it spends a minute in the local
  // model, so the timeout is generous — but bounded, since a wedged DGX must
  // not hold the tab open forever. `refresh` re-runs it instead of reading the
  // stored copy, and the server only lets the uploader or an admin do that.
  summarize: (fileId, token, refresh = false) =>
    api.post(`/contracts/files/${fileId}/summary`, { refresh }, withUnlock(token, { timeout: 180000 })),
  // Ask AI about one customer's contracts. A local model on the DGX reads the
  // transcribed pages, so this can take a few seconds — override the client's
  // default timeout. `history` carries prior turns for follow-up questions.
  ask: (customerId, question, token, history = []) =>
    api.post('/contracts/ask', { customerId, question, history }, withUnlock(token, { timeout: 180000 })),
  // Transcription pause control — owner-gated server-side, no unlock token. GET
  // reads {paused, draining, online}; POST {action:'pause'|'resume'} toggles it.
  ocrControlStatus: () => api.get('/contracts/ocr/control'),
  ocrControl: (action) => api.post('/contracts/ocr/control', { action }),
}

// Contract comparison. Its own API, not the contract library. The axios
// instance already sends the login token. There is no team PIN header.
export const contractCompareAPI = {
  start: (formData) => api.post('/contract-compare', formData, { timeout: 120000 }),
  status: (id) => api.get(`/contract-compare/${id}`),
  download: (id, format) => api.get(`/contract-compare/${id}/download`, {
    params: { format },
    responseType: 'blob',
    timeout: 120000,
  }),
}

export const libraryAPI = {
  status: () => api.get('/library/status'),
  list: (parentId) => api.get('/library/nodes', { params: parentId ? { parentId } : {} }),
  createFolder: (data) => api.post('/library/folders', data),
  upload: (file, parentId, onUploadProgress) => {
    const body = new FormData();
    body.append('file', file);
    if (parentId) body.append('parentId', String(parentId));
    return api.post('/library/files', body, { timeout: 120000, onUploadProgress });
  },
  download: (id) => api.get(`/library/nodes/${id}/download`, { responseType: 'blob', timeout: 120000 }),
  rename: (id, name) => api.patch(`/library/nodes/${id}`, { name }),
  move: (id, parentId) => api.post(`/library/nodes/${id}/move`, { parentId }),
  copy: (id, parentId) => api.post(`/library/nodes/${id}/copy`, { parentId }, { timeout: 120000 }),
  star: (id) => api.post(`/library/nodes/${id}/star`),
  remove: (id) => api.delete(`/library/nodes/${id}`),
  info: (id) => api.get(`/library/nodes/${id}`),
  shares: (id) => api.get(`/library/nodes/${id}/shares`),
  createShare: (id, days) => api.post(`/library/nodes/${id}/shares`, { days }),
  revokeShare: (id) => api.post(`/library/shares/${id}/revoke`),
}

export const usersAPI = {
  getAll: () => api.get('/users'),
  getVisible: () => api.get('/users/visible'),
  getActivitySummary: () => api.get('/users/activity-summary'),
  updateMe: (data) => api.put('/users/me', data),
  getAdminNotices: () => api.get('/users/me/admin-notices'),
  dismissAdminNotice: (noticeId) => api.post(`/users/me/admin-notices/${noticeId}/dismiss`),
  getCalendarFeed: () => api.get('/users/me/calendar-feed'),
  getAllCalendarFeeds: () => api.get('/users/calendar-feeds'),
  rotateCalendarFeed: () => api.post('/users/me/calendar-feed/rotate'),
  create: (data) => api.post('/users', data),
  update: (id, data) => api.put(`/users/${id}`, data),
  delete: (id) => api.delete(`/users/${id}`),
}

export const holidaysAPI = {
  getCalendars: () => api.get('/holidays/calendars'),
}

export default api
