import { contextBridge, ipcRenderer } from 'electron'
import type {
  ApiModelConfig,
  Application,
  CreateJobInput,
  DashboardStats,
  Document,
  FollowUp,
  Interview,
  Job,
  JobStatus,
  KeywordResult,
  NotificationRow,
  NotificationSource,
  NotificationJobContext,
  QueueItemView,
  QueueRunningItem,
  RecordJobResponseInput,
  ScanFilters,
  ScanResult,
  ScanStatus,
  Settings,
  TailorRequest,
  TailorResult,
  VerificationResult
} from './types'

export interface Api {
  getDashboardStats: () => Promise<DashboardStats>
  listJobs: (status?: JobStatus) => Promise<Job[]>
  getJob: (id: number) => Promise<Job | undefined>
  createJob: (input: CreateJobInput) => Promise<{ job: Job; wasBlacklisted: boolean }>
  updateJob: (id: number, fields: Partial<CreateJobInput & { status: JobStatus }>) => Promise<Job>
  deleteJob: (id: number) => Promise<void>
  deleteJobs: (ids: number[]) => Promise<{ requested: number; deleted: number; missingFromStore: number[]; stillPresentAfterFilter: number[] }>
  dedupeJobs: () => Promise<{ removedIds: number[]; remaining: number }>
  searchJobs: (query: string) => Promise<Job[]>
  importJobFromUrl: (url: string) => Promise<{ job: Job; wasBlacklisted: boolean }>
  openQuickAddWindow: () => Promise<void>
  scanBoards: (filters?: ScanFilters) => Promise<ScanResult>
  recomputeFit: (id: number) => Promise<Job>
  backfillJobDates: () => Promise<number>
  listDocuments: (jobId?: number) => Promise<Document[]>
  createDocument: (type: 'cv' | 'cover_letter', title: string, content: string, jobId?: number) => Promise<Document>
  updateDocument: (id: number, title: string, content: string) => Promise<Document>
  deleteDocument: (id: number) => Promise<void>
  exportDocumentPdf: (title: string, content: string, docType: string, documentId: number | null, company?: string, position?: string) => Promise<string | null>
  extractJobKeywords: (jobId: number) => Promise<KeywordResult>
  refineJobKeywords: (jobId: number) => Promise<KeywordResult>
  listApplications: () => Promise<(Application & { job_title: string; company: string })[]>
  getOrCreateApplication: (jobId: number) => Promise<Application>
  updateApplication: (id: number, fields: Partial<Application>) => Promise<Application>
  markApplied: (id: number, method: string, email?: string, name?: string) => Promise<Application>
  // The whole employer answer in one store write; see database.ts
  // `recordJobResponse`.
  recordJobResponse: (input: RecordJobResponseInput) => Promise<Job>
  listFollowUps: (includeCompleted?: boolean) => Promise<(FollowUp & { job_title: string; company: string })[]>
  createFollowUp: (appId: number, dueDate: string, type: FollowUp['type'], message?: string) => Promise<FollowUp>
  completeFollowUp: (id: number) => Promise<FollowUp>
  generateFollowUpMessage: (company: string, title: string, days: number) => Promise<string>
  listInterviews: (upcomingOnly?: boolean) => Promise<(Interview & { job_title: string; company: string })[]>
  createInterview: (
    appId: number,
    scheduledAt: string,
    type: Interview['type'],
    duration?: number,
    location?: string,
    interviewer?: string,
    notes?: string
  ) => Promise<Interview>
  updateInterview: (id: number, fields: Partial<Interview>) => Promise<Interview>
  getSettings: () => Promise<Settings>
  updateSettings: (partial: Partial<Settings>) => Promise<Settings>
  resetSettings: () => Promise<Settings>
  listApiModels: () => Promise<ApiModelConfig[]>
  saveApiModels: (models: ApiModelConfig[]) => Promise<ApiModelConfig[]>
  addApiModel: (model: Omit<ApiModelConfig, 'id'>) => Promise<ApiModelConfig[]>
  deleteApiModel: (id: string) => Promise<ApiModelConfig[]>
  tailorDocument: (request: TailorRequest) => Promise<TailorResult | { queued: true }>
  verifyDocument: (jobId: number, documentId: number, docType: 'cv' | 'cover_letter') => Promise<VerificationResult | { queued: true }>
  // The AUTOMATIC twins of the two channels above, and the split is the
  // point rather than the duplication: `verifyDocument` / `tailorDocument`
  // are reached only from a button, so they may spend the user's daily
  // budget and their queue rows may carry a grant; these two are reached
  // only from the job page's mount sweep, so they spend the app's budget
  // and their rows obey the `auto_queue_*` switches. `queued` is a boolean
  // here because an automatic row can be refused by its switch, in which
  // case nothing was added to the queue and the caller must not say it was.
  autoVerifyDocument: (jobId: number, documentId: number, docType: 'cv' | 'cover_letter') => Promise<VerificationResult | { queued: boolean }>
  autoTailorDocument: (request: TailorRequest) => Promise<TailorResult | { queued: boolean }>
  regenerateSection: (documentId: number, sectionName: string, jobId: number, extraContext?: string) => Promise<string | { queued: true }>
  queueList: () => Promise<Job[]>
  queueMarkSubmitted: (jobId: number, submittedAt?: number) => Promise<void>
  queueMarkResponse: (jobId: number, responseAt?: number) => Promise<void>
  tailorQuickApply: (jobId: number) => Promise<{ queued: true }>
  getScanStatus: () => Promise<ScanStatus>
  getScanEstimate: (boardNames: string[]) => Promise<number | null>
  clearScanResult: () => Promise<void>
  cancelScan: () => Promise<void>
  cancelImport: () => Promise<void>
  onScanProgress: (cb: (msg: string) => void) => () => void
  onScanCounters: (cb: (counters: { totalFound: number; totalAdded: number; totalSkipped: number; totalIncompatible: number; totalErrors: number }) => void) => () => void
  onScanComplete: (cb: (result: ScanResult) => void) => () => void
  onJobScoreUpdated: (cb: (job: Job) => void) => () => void
  onJobImported: (cb: (job: Job) => void) => () => void
  clearSeenUrls: () => Promise<void>
  clearAllData: () => Promise<void>
  retrofitLocations: () => Promise<{ updated: number; total: number }>
  listAIQueue: () => Promise<QueueItemView[]>
  aiQueueRunning: () => Promise<QueueRunningItem[]>
  listBoards: () => Promise<{ name: string; useBrowser: boolean; enabled: boolean }[]>
  getBoardHealth: () => Promise<Record<string, number[]>>
  retryAIQueueItem: (id: number) => Promise<QueueItemView[]>
  removeAIQueueItem: (id: number) => Promise<QueueItemView[]>
  clearAIQueue: () => Promise<{ removed: number; queue: QueueItemView[] }>
  openExternal: (url: string) => Promise<void>
  getSecurityStatus: () => Promise<{ mode: 'sealed' | 'plaintext-fallback' | 'uninitialized' }>
  listBlacklistedCompanies: () => Promise<string[]>
  addBlacklistedCompany: (name: string) => Promise<string[]>
  removeBlacklistedCompany: (name: string) => Promise<string[]>
  pickBackupFolder: () => Promise<{ path: string; warning: string | null } | null>
  runBackup: (dir: string, passphrase?: string) => Promise<{ ok: boolean; path?: string; error?: string }>
  getBackupStatus: () => Promise<{ path: string; lastSuccessAt: string; lastError: string }>
  listBackups: () => Promise<{ name: string; path: string; createdAt: string }[]>
  restoreBackup: (folderPath: string, passphrase?: string) => Promise<{ ok: boolean; path?: string; error?: string; warning?: string }>
  previewBackup: (folderPath: string) => Promise<{
    error?: string
    manifestError?: string
    createdAt?: string
    schema?: number
    encryptionMode?: string
    wrapped?: boolean
    signed?: boolean
    hasKdf?: boolean
    hasWrappedKey?: boolean
    hasLegacyKey?: boolean
    requiresPassphrase?: boolean
    fileCount?: number
  } | null>
  // Notification center — 6 channels, all invoke-style. Param shapes
  // mirror the helpers in electron/notifications.ts; the renderer
  // wrapper in src/api.ts re-strict-types the return shape.
  //
  // `notificationsList` can report a failure. It used to answer
  // `{ rows: [] }` when the store could not be read, which is
  // indistinguishable from "the store is empty" — so a failed read
  // rendered as a notification center with nothing in it, and every
  // record in the file, including a crash recorded while no renderer was
  // listening, was invisible. An empty answer to "what is in here?" is
  // the one thing a reader of this list is not allowed to fabricate.
  //
  // `unreadable` is the same argument one level in: the store migration
  // has to discard entries of `notifications` that are not rows, and the
  // list said nothing about it, so a store holding one unreadable string
  // reported itself as empty. It rides on the success arm because the read
  // genuinely succeeded — the drawer distinguishes "could not read it"
  // from "read it, and some of it is not a record".
  notificationsAdd: (params: { type: string; source?: NotificationSource; message: string; full_message: string; group_key?: string; job?: NotificationJobContext }) =>
    Promise<{ id: number } | { error: 'INTERNAL' }>
  notificationsList: () => Promise<{ rows: NotificationRow[]; unreadable: number } | { error: 'INTERNAL' }>
  notificationsDismiss: (params: { id: number }) => Promise<{ ok: true } | { error: 'INTERNAL' }>
  notificationsDismissMany: (params: { ids: number[] }) => Promise<{ updated: number } | { error: 'INTERNAL' }>
  notificationsDismissAll: () => Promise<{ updated: number } | { error: 'INTERNAL' }>
  notificationsPurgeOldDismissed: () => Promise<{ deleted: number }>
  /**
   * Fired when the MAIN process writes a record — today that means an
   * `uncaughtException`. Renderer-side writes announce themselves on the
   * window event in src/notifications/record.ts, because they happen in
   * the same renderer that would refresh; this one cannot, which is the
   * whole reason it is a channel.
   */
  onNotificationsChanged: (cb: () => void) => () => void
  onMainError: (cb: (message: string) => void) => () => void
}

const api: Api = {
  getDashboardStats: () => ipcRenderer.invoke('dashboard:stats'),
  listJobs: (status) => ipcRenderer.invoke('jobs:list', status),
  getJob: (id) => ipcRenderer.invoke('jobs:get', id),
  createJob: (input) => ipcRenderer.invoke('jobs:create', input),
  updateJob: (id, fields) => ipcRenderer.invoke('jobs:update', id, fields),
  deleteJob: (id) => ipcRenderer.invoke('jobs:delete', id),
  deleteJobs: (ids) => ipcRenderer.invoke('jobs:deleteMany', ids),
  dedupeJobs: () => ipcRenderer.invoke('jobs:dedupe'),
  searchJobs: (query) => ipcRenderer.invoke('jobs:search', query),
  importJobFromUrl: (url) => ipcRenderer.invoke('jobs:importFromUrl', url),
  openQuickAddWindow: () => ipcRenderer.invoke('quickadd:openWindow'),
  scanBoards: (filters) => ipcRenderer.invoke('jobs:scanBoards', filters),
  recomputeFit: (id) => ipcRenderer.invoke('jobs:recomputeFit', id),
  backfillJobDates: () => ipcRenderer.invoke('jobs:backfillDates'),
  getScanStatus: () => ipcRenderer.invoke('scan:status'),
  getScanEstimate: (boardNames) => ipcRenderer.invoke('boards:scanEstimate', boardNames),
  clearScanResult: () => ipcRenderer.invoke('scan:clearResult'),
  cancelScan: () => ipcRenderer.invoke('scan:cancel'),
  cancelImport: () => ipcRenderer.invoke('import:cancel'),
  onScanProgress: (cb: (msg: string) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, msg: string) => cb(msg)
    ipcRenderer.on('scan:progress', handler)
    return () => ipcRenderer.removeListener('scan:progress', handler)
  },
  onScanCounters: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, counters: { totalFound: number; totalAdded: number; totalSkipped: number; totalIncompatible: number; totalErrors: number }) => cb(counters)
    ipcRenderer.on('scan:counters', handler)
    return () => ipcRenderer.removeListener('scan:counters', handler)
  },
  onScanComplete: (cb: (result: ScanResult) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, result: ScanResult) => cb(result)
    ipcRenderer.on('scan:complete', handler)
    return () => ipcRenderer.removeListener('scan:complete', handler)
  },
  onJobScoreUpdated: (cb: (job: Job) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, job: Job) => cb(job)
    ipcRenderer.on('job:scoreUpdated', handler)
    return () => ipcRenderer.removeListener('job:scoreUpdated', handler)
  },
  onJobImported: (cb: (job: Job) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, job: Job) => cb(job)
    ipcRenderer.on('job:imported', handler)
    return () => ipcRenderer.removeListener('job:imported', handler)
  },
  listDocuments: (jobId) => ipcRenderer.invoke('documents:list', jobId),
  createDocument: (type, title, content, jobId) =>
    ipcRenderer.invoke('documents:create', type, title, content, jobId),
  updateDocument: (id, title, content) => ipcRenderer.invoke('documents:update', id, title, content),
  deleteDocument: (id) => ipcRenderer.invoke('documents:delete', id),
  exportDocumentPdf: (title, content, docType, documentId, company, position) => ipcRenderer.invoke('documents:exportPdf', title, content, docType, documentId, company, position),
  extractJobKeywords: (jobId) => ipcRenderer.invoke('keywords:extract', jobId),
  refineJobKeywords: (jobId) => ipcRenderer.invoke('keywords:refine', jobId),
  listApplications: () => ipcRenderer.invoke('applications:list'),
  getOrCreateApplication: (jobId) => ipcRenderer.invoke('applications:getOrCreate', jobId),
  updateApplication: (id, fields) => ipcRenderer.invoke('applications:update', id, fields),
  markApplied: (id, method, email, name) =>
    ipcRenderer.invoke('applications:markApplied', id, method, email, name),
  recordJobResponse: (input) => ipcRenderer.invoke('jobs:recordResponse', input),
  listFollowUps: (includeCompleted) => ipcRenderer.invoke('followUps:list', includeCompleted),
  createFollowUp: (appId, dueDate, type, message) =>
    ipcRenderer.invoke('followUps:create', appId, dueDate, type, message),
  completeFollowUp: (id) => ipcRenderer.invoke('followUps:complete', id),
  generateFollowUpMessage: (company, title, days) =>
    ipcRenderer.invoke('followUps:generateMessage', company, title, days),
  listInterviews: (upcomingOnly) => ipcRenderer.invoke('interviews:list', upcomingOnly),
  createInterview: (appId, scheduledAt, type, duration, location, interviewer, notes) =>
    ipcRenderer.invoke('interviews:create', appId, scheduledAt, type, duration, location, interviewer, notes),
  updateInterview: (id, fields) => ipcRenderer.invoke('interviews:update', id, fields),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (partial) => ipcRenderer.invoke('settings:update', partial),
  resetSettings: () => ipcRenderer.invoke('settings:reset'),
  listApiModels: () => ipcRenderer.invoke('models:list'),
  saveApiModels: (models) => ipcRenderer.invoke('models:save', models),
  addApiModel: (model) => ipcRenderer.invoke('models:add', model),
  deleteApiModel: (id) => ipcRenderer.invoke('models:delete', id),
  tailorDocument: (request) => ipcRenderer.invoke('ai:tailor', request),
  autoTailorDocument: (request) => ipcRenderer.invoke('ai:autoTailor', request),
  verifyDocument: (jobId, documentId, docType) => ipcRenderer.invoke('documents:verify', jobId, documentId, docType),
  autoVerifyDocument: (jobId, documentId, docType) => ipcRenderer.invoke('documents:autoVerify', jobId, documentId, docType),
  regenerateSection: (documentId, sectionName, jobId, extraContext) =>
    ipcRenderer.invoke('documents:regenerateSection', documentId, sectionName, jobId, extraContext),
  queueList: () => ipcRenderer.invoke('queue:list'),
  queueMarkSubmitted: (jobId, submittedAt) => ipcRenderer.invoke('queue:markSubmitted', jobId, submittedAt),
  queueMarkResponse: (jobId, responseAt) => ipcRenderer.invoke('queue:markResponse', jobId, responseAt),
  tailorQuickApply: (jobId) => ipcRenderer.invoke('tailor:quickApply', jobId),
  clearSeenUrls: () => ipcRenderer.invoke('db:clearSeenUrls'),
  clearAllData: () => ipcRenderer.invoke('db:clearAllData'),
  retrofitLocations: () => ipcRenderer.invoke('db:retrofitLocations'),
  listAIQueue: () => ipcRenderer.invoke('aiQueue:list'),
  aiQueueRunning: () => ipcRenderer.invoke('aiQueue:running'),
  aiQueueBlocked: () => ipcRenderer.invoke('aiQueue:blocked'),
  providerSpend: () => ipcRenderer.invoke('ai:providerSpend'),
  listBoards: () => ipcRenderer.invoke('boards:list'),
  getBoardHealth: () => ipcRenderer.invoke('boards:health'),
  retryAIQueueItem: (id) => ipcRenderer.invoke('aiQueue:retry', id),
  removeAIQueueItem: (id) => ipcRenderer.invoke('aiQueue:remove', id),
  clearAIQueue: () => ipcRenderer.invoke('aiQueue:clear'),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  getSecurityStatus: () => ipcRenderer.invoke('security:status'),
  listBlacklistedCompanies: () => ipcRenderer.invoke('blacklist:list'),
  addBlacklistedCompany: (name) => ipcRenderer.invoke('blacklist:add', name),
  removeBlacklistedCompany: (name) => ipcRenderer.invoke('blacklist:remove', name),
  pickBackupFolder: () => ipcRenderer.invoke('backup:pickFolder'),
  runBackup: (dir, passphrase) => ipcRenderer.invoke('backup:run', dir, passphrase),
  getBackupStatus: () => ipcRenderer.invoke('backup:status'),
  listBackups: () => ipcRenderer.invoke('backup:list'),
  restoreBackup: (folderPath, passphrase) => ipcRenderer.invoke('backup:restore', folderPath, passphrase),
  previewBackup: (folderPath) => ipcRenderer.invoke('backup:preview', folderPath),
  notificationsAdd: (params) => ipcRenderer.invoke('notifications:notificationsAdd', params),
  notificationsList: () => ipcRenderer.invoke('notifications:notificationsList'),
  notificationsDismiss: (params) => ipcRenderer.invoke('notifications:notificationsDismiss', params),
  notificationsDismissMany: (params) => ipcRenderer.invoke('notifications:notificationsDismissMany', params),
  notificationsDismissAll: () => ipcRenderer.invoke('notifications:notificationsDismissAll'),
  notificationsPurgeOldDismissed: () => ipcRenderer.invoke('notifications:notificationsPurgeOldDismissed'),
  onNotificationsChanged: (cb) => {
    const handler = () => cb()
    ipcRenderer.on('notifications:changed', handler)
    return () => ipcRenderer.removeListener('notifications:changed', handler)
  },
  onMainError: (cb: (message: string) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, message: string) => cb(message)
    ipcRenderer.on('main:errorToast', handler)
    return () => ipcRenderer.removeListener('main:errorToast', handler)
  }
}

contextBridge.exposeInMainWorld('api', api)
