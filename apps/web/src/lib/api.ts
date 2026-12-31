export interface ImportResult<T> {
  filename: string;
  summary: Record<string, number | string | null>;
  data: T;
}

export interface GpsTrackData {
  schemaVersion: string;
  source: { filename: string; format: string };
  generatedAt: string;
  summary: {
    trackCount: number;
    pointCount: number;
    firstTimestamp: string | null;
    lastTimestamp: string | null;
  };
  tracks: Array<{
    id: string;
    name: string;
    points: Array<{
      timestamp: string | null;
      latitude: number;
      longitude: number;
      altitude: number | null;
      sourceIndex: number;
      speedMps?: number | null;
      courseRad?: number | null;
      horizontalAccuracyM?: number | null;
      verticalAccuracyM?: number | null;
      speedAccuracyMps?: number | null;
      courseAccuracyDegrees?: number | null;
      timezoneOffsetSeconds?: number | null;
      sourceCode?: number | null;
      satellitesUsed?: number | null;
      satellitesVisible?: number | null;
      hdop?: number | null;
      fixQuality?: number | null;
      mockLocation?: boolean | null;
      sourceDevice?: string | null;
    }>;
  }>;
}

export interface CustomerMasterData {
  schemaVersion: string;
  source: { filename: string; format: string; worksheet: string };
  generatedAt: string;
  summary: {
    total: number;
    agents: number;
    stores: number;
    invalidRows: number;
    duplicateCodes: number;
  };
  customers: Array<{
    code: string;
    type: string;
    name: string;
    latitude: number;
    longitude: number;
    sourceRow: number;
  }>;
  warnings: string[];
}

export async function uploadImport<T>(endpoint: string, file: File): Promise<ImportResult<T>> {
  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch(endpoint, { method: "POST", body: formData });
  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const message = Array.isArray(payload?.message)
      ? payload.message.join("; ")
      : payload?.message || `Request gagal (${response.status})`;
    throw new Error(message);
  }

  return payload as ImportResult<T>;
}

export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export interface GpsAuditCustomerMatch {
  code: string;
  type: string;
  name: string;
  category: "AGENT" | "STORE";
  distanceM: number;
}

export interface GpsAuditStop {
  stopId: string;
  trackId: string;
  trackName: string;
  startTime: string;
  endTime: string;
  durationSeconds: number;
  durationDisplay: string;
  center: { latitude: number; longitude: number };
  sampleCount: number;
  maxSampleGapSeconds: number;
  uniqueCoordinateCount: number;
  medianHorizontalAccuracyM: number | null;
  factoryDistanceM: number;
  locationClassification: string;
  locationLabel: string;
  matchedCustomers: GpsAuditCustomerMatch[];
  nearestCustomer: GpsAuditCustomerMatch | null;
  customerCategory: string | null;
  allowedDurationMinutes: number | null;
  durationBreakdown?: Array<{ customerCode: string; customerName: string; customerType: string; category: string; allowedMinutes: number }>;
  stopCompliance: string;
  visitValidity: string;
  gpsConfidence: "HIGH" | "MEDIUM" | "LOW";
  warnings: string[];
  pointStartIndex: number;
  pointEndIndex: number;
}

export interface GpsShortVisitCandidate extends Omit<GpsAuditStop,
  "stopId" | "locationClassification" | "locationLabel" | "customerCategory" | "allowedDurationMinutes" | "stopCompliance" | "visitValidity"> {
  candidateId: string;
  status: "SHORT_VISIT_CANDIDATE";
}

export interface GpsAuditResult {
  schemaVersion: string;
  auditId: string;
  generatedAt: string;
  source: { gpsFilename: string; customerFilename: string; trackNames: string[]; lenId?: string | null };
  parameters: Record<string, any> & { factory: { latitude: number; longitude: number } };
  summary: {
    date: string | null;
    timezone: string;
    startTime: string | null;
    endTime: string | null;
    trackingDurationSeconds: number;
    trackingDurationDisplay: string;
    gpsPoints: number;
    gpsPathDistanceKm: number;
    customerCount: number;
    agentCount: number;
    storeCount: number;
    mainStopCount: number;
    customerMatchStopCount: number;
    outsideCustomerAreaStopCount: number;
    factoryStopCount: number;
    timeViolationCount: number;
    shortVisitCandidateCount: number;
    outsideStopDurationTotalSeconds: number;
  };
  gpsQuality: {
    medianIntervalSeconds: number | null;
    p95IntervalSeconds: number | null;
    maxIntervalSeconds: number | null;
    intervalsOver60Seconds: number;
    intervalsOver120Seconds: number;
    intervalsOver240Seconds: number;
    medianHorizontalAccuracyM: number | null;
    p95HorizontalAccuracyM: number | null;
    mockLocationPoints: number;
    pointsWithoutSpeedMetadata: number;
    notes: string[];
  };
  factoryPresence: Array<Record<string, unknown>>;
  stops: GpsAuditStop[];
  shortVisitCandidates: GpsShortVisitCandidate[];
  gpsTrack: GpsTrackData;
  customers: CustomerMasterData["customers"];
  analysisWarnings: string[];
}

export async function runGpsAudit(gpsTrack: GpsTrackData, customerMaster: CustomerMasterData): Promise<GpsAuditResult> {
  const response = await fetch("/api/audit/gps", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ gpsTrack, customerMaster }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = Array.isArray(payload?.message)
      ? payload.message.join("; ")
      : payload?.message || `GPS Audit gagal (${response.status})`;
    throw new Error(message);
  }
  return payload as GpsAuditResult;
}

export type AuditRunStatus =
  | "DRAFT"
  | "GPS_COMPLETED"
  | "VIDEO_PROCESSING"
  | "AI_REVIEW_COMPLETED"
  | "FINALIZED"
  | "FAILED";

export interface AuditRunRecord {
  auditId: string;
  lenId: string | null;
  salesName: string | null;
  lenName: string | null;
  vehicleName: string | null;
  driverName: string | null;
  auditDate: string | null;
  status: AuditRunStatus;
  decision: "VALID" | "INVALID" | "REVIEW" | null;
  mode: string | null;
  gpsAuditId: string | null;
  gpsSourceFilename: string | null;
  customerSourceFilename: string | null;
  videoBatchId: string | null;
  gpsSummary: Record<string, unknown> | null;
  finalSummary: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  artifacts?: Array<{ key: string; filename: string; contentType: string; sizeBytes: number; updatedAt: string }>;
  events?: Array<{ id: number; type: string; message: string; details: Record<string, unknown> | null; createdAt: string }>;
}

async function readApiPayload<T>(response: Response, fallback: string): Promise<T> {
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = Array.isArray(payload?.message)
      ? payload.message.join("; ")
      : payload?.message || payload?.detail || `${fallback} (${response.status})`;
    throw new Error(message);
  }
  return payload as T;
}

export async function createAuditRun(input: { lenId?: string; salesName?: string; lenName?: string; vehicleName?: string; driverName?: string; auditDate?: string } = {}): Promise<AuditRunRecord> {
  const response = await fetch("/api/audits", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return readApiPayload<AuditRunRecord>(response, "Gagal membuat audit run");
}

export async function deleteAuditRun(auditId: string): Promise<{ auditId: string; deleted: boolean; evidenceDeleted: boolean; evidencePreservedForOtherAudits: boolean }> {
  const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}`, { method: "DELETE" });
  return readApiPayload(response, "Gagal menghapus audit");
}

export async function updateAuditRun(auditId: string, input: Partial<AuditRunRecord>): Promise<AuditRunRecord> {
  const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return readApiPayload<AuditRunRecord>(response, "Gagal memperbarui audit run");
}

export async function saveAuditArtifact(
  auditId: string,
  key: string,
  filename: string,
  data: unknown,
): Promise<{ auditId: string; key: string; filename: string; sizeBytes: number; saved: boolean }> {
  const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}/artifacts/${encodeURIComponent(key)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename, data }),
  });
  return readApiPayload(response, `Gagal menyimpan ${filename}`);
}

export async function deleteAuditArtifact(auditId: string, key: string): Promise<{ auditId: string; key: string; deleted: boolean }> {
  const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}/artifacts/${encodeURIComponent(key)}`, {
    method: "DELETE",
  });
  return readApiPayload(response, `Gagal menghapus artifact ${key}`);
}

export interface AuditHistoryResponse {
  items: AuditRunRecord[];
  total: number;
  limit: number;
  offset: number;
  facets: { lens: string[]; sales: string[] };
}

export interface AuditHistoryQuery {
  search?: string; workflowStatus?: string; decision?: string; lenId?: string;
  salesName?: string; dateFrom?: string; dateTo?: string; limit?: number; offset?: number;
  sortBy?: string; sortOrder?: "asc" | "desc";
}

export async function listAuditRuns(options: AuditHistoryQuery = {}): Promise<AuditHistoryResponse> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined && value !== null && String(value).trim() !== "") params.set(key, String(value));
  }
  const response = await fetch(`/api/audits${params.size ? `?${params.toString()}` : ""}`);
  return readApiPayload<AuditHistoryResponse>(response, "Gagal memuat Audit History");
}

export async function getAuditRun(auditId: string): Promise<AuditRunRecord> {
  const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}`);
  return readApiPayload<AuditRunRecord>(response, "Gagal membuka audit");
}

export interface VideoBatchReuseReadiness {
  batchId: string;
  canReuse: boolean;
  canReuseProcessing: boolean;
  canReuseAiReview: boolean;
  processingReasons: string[];
  aiReviewReasons: string[];
  reasons: string[];
  originalZipFilename: string;
  lenId: string | null;
  createdAt: string;
  completedAt: string | null;
  status: string;
  summary: { total: number; completed: number; failed: number; totalSizeBytes: number };
  aiReviewSummary: { total: number; queued: number; reviewing: number; completed: number; failed: number; notRequested: number };
  missingFiles: string[];
  missingEvidenceFrames: string[];
}

export async function getVideoBatchReuseReadiness(batchId: string): Promise<VideoBatchReuseReadiness> {
  const response = await fetch(`/api/videos/batches/${encodeURIComponent(batchId)}/reuse-readiness`);
  return readApiPayload<VideoBatchReuseReadiness>(response, "Gagal memeriksa kesiapan reuse video");
}

export async function createVideoBatchReuse(batchId: string, mode: "PROCESSING" | "AI_REVIEW"): Promise<{ sourceBatchId: string; batchId: string; mode: "PROCESSING" | "AI_REVIEW" }> {
  const response = await fetch(`/api/videos/batches/${encodeURIComponent(batchId)}/reuse`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }),
  });
  return readApiPayload(response, "Gagal menggunakan ulang video dari Audit History");
}

export async function getAuditArtifact<T>(auditId: string, key: string): Promise<T> {
  const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}/artifacts/${encodeURIComponent(key)}`);
  return readApiPayload<T>(response, `Gagal memuat artifact ${key}`);
}

export async function appendAuditEvent(
  auditId: string,
  type: string,
  message: string,
  details?: Record<string, unknown>,
): Promise<void> {
  const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type, message, details }),
  });
  await readApiPayload(response, "Gagal mencatat aktivitas audit");
}

// Human Review & Approval API (v1.1.1)
export type UserRole = "ADMIN" | "SUPERVISOR" | "AUDITOR";
export interface AuthUser {
  userId: string;
  username: string;
  fullName: string;
  role: UserRole;
  active: boolean;
}
export interface AuthSession {
  token: string;
  expiresAt: string;
  user: AuthUser;
}
export interface ReviewCaseRecord {
  caseId: string;
  auditId: string;
  lenId: string | null;
  salesName: string | null;
  auditDate: string | null;
  subjectType: "GPS_STOP" | "SHORT_VISIT" | "VIDEO" | string;
  category: "GPS" | "VIDEO" | "VISIT" | "SHORT_VISIT" | "SCOPE" | string;
  requiresHumanDecision: boolean;
  isActive: boolean;
  inactiveAt: string | null;
  subjectId: string;
  title: string;
  systemStatus: string;
  systemReason: string | null;
  payload: Record<string, any>;
  reviewStatus: "OPEN" | "NEEDS_EVIDENCE" | "DECIDED" | string;
  humanDecision: "CONFIRMED_VIOLATION" | "EXCUSED" | "DISMISSED" | "MANUAL_OVERRIDE" | "IGNORED" | null;
  manualOverrides?: Record<string, any>;
  manualOverrideNotes?: string | null;
  reasonCode: string | null;
  notes: string | null;
  reviewer: { userId: string; fullName: string; role: UserRole } | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  events?: Array<Record<string, any>>;
}

const AUTH_TOKEN_KEY = "gps-audit-auth-token";
export function getAuthToken(): string | null {
  try { return sessionStorage.getItem(AUTH_TOKEN_KEY); } catch { return null; }
}
export function setAuthToken(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(AUTH_TOKEN_KEY, token);
    else sessionStorage.removeItem(AUTH_TOKEN_KEY);
  } catch { /* session storage can be unavailable in strict browser contexts */ }
}
function authHeaders(initial?: HeadersInit): Headers {
  const headers = new Headers(initial);
  const token = getAuthToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return headers;
}

export async function login(username: string, password: string): Promise<AuthSession> {
  const response = await fetch("/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }),
  });
  return readApiPayload<AuthSession>(response, "Login gagal");
}
export async function getCurrentUser(): Promise<AuthUser> {
  const response = await fetch("/api/auth/me", { headers: authHeaders() });
  return readApiPayload<AuthUser>(response, "Sesi login tidak valid");
}
export async function logout(): Promise<void> {
  const response = await fetch("/api/auth/logout", { method: "POST", headers: authHeaders() });
  await readApiPayload(response, "Logout gagal");
}
export interface ManagedUser extends AuthUser {
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}
export async function listUsers(): Promise<ManagedUser[]> {
  const response = await fetch("/api/auth/users", { headers: authHeaders() });
  return readApiPayload<ManagedUser[]>(response, "Gagal memuat pengguna");
}
export async function createUser(input: { username: string; fullName: string; password: string; role: UserRole }): Promise<ManagedUser> {
  const response = await fetch("/api/auth/users", {
    method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(input),
  });
  return readApiPayload<ManagedUser>(response, "Gagal membuat pengguna");
}
export async function updateUser(userId: string, input: { role?: UserRole; active?: boolean }): Promise<ManagedUser> {
  const response = await fetch(`/api/auth/users/${encodeURIComponent(userId)}`, {
    method: "PATCH", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(input),
  });
  return readApiPayload<ManagedUser>(response, "Gagal memperbarui pengguna");
}
export interface ReviewQueueSummary {
  total: number;
  byCategory: Record<"GPS" | "VIDEO" | "VISIT" | "SHORT_VISIT" | "SCOPE", number>;
  byStatus: Record<"OPEN" | "NEEDS_EVIDENCE" | "DECIDED", number>;
  includeInactive: boolean;
}

export async function listReviewCases(options: { status?: string; category?: string; search?: string; auditId?: string; includeInactive?: boolean; limit?: number; offset?: number } = {}): Promise<ReviewCaseRecord[]> {
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.category) params.set("category", options.category);
  if (options.search?.trim()) params.set("search", options.search.trim());
  if (options.auditId) params.set("auditId", options.auditId);
  if (options.includeInactive) params.set("includeInactive", "true");
  if (options.limit) params.set("limit", String(options.limit));
  if (options.offset != null) params.set("offset", String(options.offset));
  const response = await fetch(`/api/review-cases${params.size ? `?${params.toString()}` : ""}`, { headers: authHeaders() });
  return readApiPayload<ReviewCaseRecord[]>(response, "Gagal memuat antrean review");
}

export async function getReviewQueueSummary(options: { search?: string; auditId?: string; includeInactive?: boolean } = {}): Promise<ReviewQueueSummary> {
  const params = new URLSearchParams();
  if (options.search?.trim()) params.set("search", options.search.trim());
  if (options.auditId) params.set("auditId", options.auditId);
  if (options.includeInactive) params.set("includeInactive", "true");
  const response = await fetch(`/api/review-cases/summary${params.size ? `?${params.toString()}` : ""}`, { headers: authHeaders() });
  return readApiPayload<ReviewQueueSummary>(response, "Gagal memuat ringkasan Review Queue");
}
export async function getReviewCase(caseId: string): Promise<ReviewCaseRecord> {
  const response = await fetch(`/api/review-cases/${encodeURIComponent(caseId)}`, { headers: authHeaders() });
  return readApiPayload<ReviewCaseRecord>(response, "Gagal membuka kasus review");
}
export async function decideReviewCase(caseId: string, input: { decision: string; reasonCode: string; notes?: string; evidenceVideoId?: string | null }): Promise<ReviewCaseRecord> {
  const response = await fetch(`/api/review-cases/${encodeURIComponent(caseId)}/decision`, {
    method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(input),
  });
  return readApiPayload<ReviewCaseRecord>(response, "Gagal menyimpan keputusan review");
}

export async function saveReviewCaseOverrides(caseId: string, input: { overrides: Record<string, "PASS" | "FAIL" | "VALID" | "INVALID">; manualCustomerMatch?: { customerCode: string; customerType: string; customerName: string } | null; notes?: string }): Promise<ReviewCaseRecord> {
  const response = await fetch(`/api/review-cases/${encodeURIComponent(caseId)}/overrides`, {
    method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(input),
  });
  return readApiPayload<ReviewCaseRecord>(response, "Gagal menyimpan koreksi manual");
}

export async function saveReviewCaseCustomerLink(caseId: string, input: { manualCustomerMatch: { customerCode: string; customerType: string; customerName: string } | null; notes?: string }): Promise<ReviewCaseRecord> {
  const response = await fetch(`/api/review-cases/${encodeURIComponent(caseId)}/customer-link`, {
    method: "POST", headers: authHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(input),
  });
  return readApiPayload<ReviewCaseRecord>(response, "Gagal menyimpan relasi pelanggan GPS");
}

export async function finalizeAudit(auditId: string): Promise<AuditRunRecord> {
  const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}/finalize`, { method: "POST", headers: authHeaders() });
  return readApiPayload<AuditRunRecord>(response, "Gagal menerbitkan audit");
}

export async function reopenAudit(auditId: string): Promise<AuditRunRecord> {
  const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}/reopen`, { method: "POST", headers: authHeaders() });
  return readApiPayload<AuditRunRecord>(response, "Gagal membuka kembali audit");
}

export async function syncAuditReviewCases(auditId: string): Promise<{ auditId: string; synchronized: boolean }> {
  const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}/review-cases/sync`, { method: "POST", headers: authHeaders() });
  return readApiPayload(response, "Gagal menyiapkan kasus Human Review");
}
