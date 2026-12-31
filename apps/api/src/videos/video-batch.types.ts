export type VideoBatchStatus = "QUEUED" | "PROCESSING" | "COMPLETED" | "PARTIAL_FAILED" | "FAILED";
export type VideoItemStatus = "QUEUED" | "PROCESSING" | "RETRYING" | "COMPLETED" | "FAILED";
export type VideoAiReviewStatus = "NOT_REQUESTED" | "QUEUED" | "REVIEWING" | "COMPLETED" | "FAILED";

export interface VideoProbePayload {
  filename?: string;
  size_bytes?: number;
  duration_seconds?: number | null;
  creation_time?: string | null;
  recording_timestamp?: string | null;
  recording_timestamp_source?: string | null;
  gps_metadata?: Record<string, unknown> | null;
  gps_extraction?: Record<string, unknown> | null;
  video?: Record<string, unknown>;
  has_audio?: boolean;
  [key: string]: unknown;
}

export interface VideoComputerVisionPayload {
  schemaVersion?: string;
  filename?: string;
  processedAt?: string;
  frameSampling?: Record<string, unknown>;
  poster?: { status?: string; matchedReference?: string | null; confidence?: number | null; timestamps?: string[]; [key: string]: unknown };
  human?: { status?: string; method?: string; confidence?: number | null; modelScore?: number | null; timestamps?: string[]; [key: string]: unknown };
  shop?: { status?: string; method?: string; confidence?: number | null; timestamps?: string[]; [key: string]: unknown };
  vehicles?: { status?: string; method?: string; confidence?: number | null; timestamps?: string[]; [key: string]: unknown };
  evidenceFrames?: Array<{
    frameTimeSeconds: number;
    categories: string[];
    width: number;
    height: number;
    mimeType: string;
    storageKey?: string;
    url?: string;
    storageError?: string;
    imageBase64?: string;
  }>;
  modelStatus?: Record<string, unknown>;
  processingDurationSeconds?: number;
  decisionNote?: string;
  [key: string]: unknown;
}

export interface VideoComputerVisionSummary {
  posterStatus: string | null;
  posterReference: string | null;
  humanStatus: string | null;
  humanMethod: string | null;
  shopStatus: string | null;
  shopMethod: string | null;
  posterContextStatus: string | null;
  posterReason: string | null;
  posterCandidates: Array<{
    reference: string;
    status: string;
    contextStatus: string | null;
    reason: string | null;
    timestamps: string[];
    confidence: number | null;
  }>;
  vehicleStatus: string | null;
  evidenceFrames: Array<{ frameTimeSeconds: number; categories: string[]; url: string }>;
  modelAvailability: {
    person: boolean;
    shop: boolean;
    vehicle: boolean;
  };
}

export interface VideoBatchItem {
  videoId: string;
  filename: string;
  storageKey: string;
  sizeBytes: number;
  status: VideoItemStatus;
  attemptsMade: number;
  createdAt: string;
  startedAt: string | null;
  processedAt: string | null;
  durationSeconds: number | null;
  recordingTimestamp: string | null;
  originalRecordingTimestamp?: string | null;
  dateMismatch?: boolean;
  dateAdjustedToGps?: boolean;
  coordinateSource: string | null;
  coordinate: { latitude: number; longitude: number } | null;
  probe: VideoProbePayload | null;
  computerVision?: VideoComputerVisionPayload | null;
  computerVisionError?: string | null;
  aiReviewStatus?: VideoAiReviewStatus;
  aiReview?: Record<string, unknown> | null;
  aiReviewError?: string | null;
  error: string | null;
}

export interface VideoBatchManifest {
  schemaVersion: "1.0.0";
  batchId: string;
  lenId: string | null;
  auditId?: string | null;
  gpsAuditDate?: string | null;
  originalZipFilename: string;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  uploadStartedAt?: string | null;
  uploadCompletedAt?: string | null;
  uploadDurationMs?: number | null;
  processingStartedAt?: string | null;
  processingCompletedAt?: string | null;
  processingDurationMs?: number | null;
  aiReviewStartedAt?: string | null;
  aiReviewCompletedAt?: string | null;
  aiReviewDurationMs?: number | null;
  evidenceStatus?: "AVAILABLE" | "DELETED" | "PARTIAL";
  evidenceDeletedAt?: string | null;
  evidenceDeletedBy?: string | null;
  evidenceDeletedFileCount?: number;
  reuseSourceBatchId?: string;
  reuseMode?: "PROCESSING" | "AI_REVIEW";
  status: VideoBatchStatus;
  summary: {
    total: number;
    queued: number;
    processing: number;
    retrying: number;
    completed: number;
    failed: number;
    totalSizeBytes: number;
    processedDurationSeconds: number;
  };
  ignoredEntries: Array<{ filename: string; reason: string }>;
  videos: VideoBatchItem[];
}

export interface VideoBatchStatusResponse {
  batchId: string;
  lenId: string | null;
  ignoredEntries?: Array<{ filename: string; reason: string }>;
  auditId?: string | null;
  gpsAuditDate?: string | null;
  originalZipFilename: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  uploadStartedAt?: string | null;
  uploadCompletedAt?: string | null;
  uploadDurationMs?: number | null;
  processingStartedAt?: string | null;
  processingCompletedAt?: string | null;
  processingDurationMs?: number | null;
  aiReviewStartedAt?: string | null;
  aiReviewCompletedAt?: string | null;
  aiReviewDurationMs?: number | null;
  evidenceStatus?: "AVAILABLE" | "DELETED" | "PARTIAL";
  evidenceDeletedAt?: string | null;
  evidenceDeletedBy?: string | null;
  evidenceDeletedFileCount?: number;
  status: VideoBatchStatus;
  summary: VideoBatchManifest["summary"];
  aiReviewSummary: { total: number; queued: number; reviewing: number; completed: number; failed: number; notRequested: number; inputTokens: number; outputTokens: number; estimatedCostUsd: number | null };
  videos: Array<Pick<VideoBatchItem,
    "videoId" | "filename" | "sizeBytes" | "status" | "attemptsMade" |
    "durationSeconds" | "recordingTimestamp" | "originalRecordingTimestamp" | "dateMismatch" | "dateAdjustedToGps" | "coordinateSource" | "coordinate" | "error" | "aiReviewStatus" | "aiReviewError"
  > & {
    computerVisionSummary: VideoComputerVisionSummary | null;
    computerVisionError: string | null;
    aiReviewSummary: {
      visualRecommendation: string;
      posterStatus: string;
      humanStatus: string;
      shopStatus: string;
      summary: string;
      provider: string;
      simulated: boolean;
      inputTokens: number;
      outputTokens: number;
      estimatedCostUsd: number | null;
    } | null;
  }>;
}

export interface VideoProcessingResult extends VideoBatchManifest {
  output: "video-processing.json";
  note: string;
}

export interface AiReviewJobData {
  batchId: string;
  videoId: string;
  model?: string;
}

export interface VideoJobData {
  batchId: string;
  videoId: string;
  filename: string;
  filePath: string;
  sizeBytes: number;
}
