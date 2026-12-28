export type CustomerType = "A" | "S" | "WS" | string;

export interface GpsPoint {
  timestamp: string | null;
  latitude: number;
  longitude: number;
  altitude: number | null;
  sourceIndex: number;
  /** Geo Tracker gx:SimpleArrayData fields, when present in the KMZ. */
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
}

export interface GpsTrack {
  id: string;
  name: string;
  points: GpsPoint[];
}

export interface GpsTrackJson {
  schemaVersion: "1.0.0";
  source: { filename: string; format: "KMZ" };
  generatedAt: string;
  summary: {
    trackCount: number;
    pointCount: number;
    firstTimestamp: string | null;
    lastTimestamp: string | null;
  };
  tracks: GpsTrack[];
}

export interface CustomerRecord {
  code: string;
  type: string;
  name: string;
  latitude: number;
  longitude: number;
  sourceRow: number;
}

export interface CustomerMasterJson {
  schemaVersion: "1.0.0";
  source: { filename: string; format: "XLSX"; worksheet: string };
  generatedAt: string;
  summary: {
    total: number;
    agents: number;
    stores: number;
    invalidRows: number;
    duplicateCodes: number;
  };
  customers: CustomerRecord[];
  warnings: string[];
}

export interface ImportResponse<T> {
  filename: string;
  summary: Record<string, string | number | null>;
  data: T;
}

export type ValidationStatus = "PASS" | "FAIL" | "REVIEW";
export type CoordinateSource = "VIDEO_METADATA" | "VIDEO_OVERLAY" | "SALES_GPS" | "UNKNOWN";

export interface VideoCoordinateEvidence {
  latitude: number;
  longitude: number;
  source: CoordinateSource;
  recordedAt: string | null;
  metadataTag?: string | null;
}

export interface VideoProbeResult {
  filename: string;
  sizeBytes: number;
  durationSeconds: number | null;
  creationTime: string | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  gpsMetadata: VideoCoordinateEvidence | null;
}

export interface CvDetectionEvidence {
  detected: boolean;
  confidence: number | null;
  timestamps: string[];
  labels?: string[];
}

export interface CvDetectionJson {
  schemaVersion: "1.0.0";
  videoId: string;
  filename: string;
  poster: CvDetectionEvidence & { matchedReference: "banner_pb" | "poster_pb" | "poster_pl" | null };
  human: CvDetectionEvidence & { maxPeopleObserved: number | null };
  shop: CvDetectionEvidence;
  coordinate: VideoCoordinateEvidence | null;
  processedAt: string;
}

export interface VideoValidationJson {
  schemaVersion: "1.0.0";
  videoId: string;
  filename: string;
  visitId: string | null;
  customerCode: string | null;
  customerType: string | null;
  validation: {
    poster: { status: ValidationStatus; matchedReference: string | null; evidenceTimestamps: string[]; reason: string };
    location: { status: ValidationStatus; distanceMeters: number | null; radiusMeters: number; coordinateSource: CoordinateSource; reason: string };
    human: { status: ValidationStatus; evidenceTimestamps: string[]; reason: string };
    shop: { status: ValidationStatus; evidenceTimestamps: string[]; reason: string };
  };
  aiReview: { recommendation: ValidationStatus; reason: string; limitations: string[] };
  processedAt: string;
}

export interface FinalAuditJson {
  schemaVersion: "1.0.0";
  auditId: string;
  generatedAt: string;
  gpsAudit: Record<string, unknown>;
  videoValidation: VideoValidationJson[];
  visits: Array<{
    visitId: string;
    customerCode: string;
    customerType: string;
    gpsStopId: string | null;
    videoIds: string[];
    finalStatus: "VALID" | "INVALID" | "REVIEW";
  }>;
}


export interface GpsAuditParameters {
  customerGeofenceM: number;
  factoryGeofenceM: number;
  factory: { latitude: number; longitude: number };
  stopClusterRadiusM: number;
  minimumStopDurationSeconds: number;
  mergeGapSeconds: number;
  stationarySpeedThresholdMps: number;
  maximumStationarySampleGapSeconds: number;
  timezone: string;
  agentTypes: string[];
  agentMaxMinutes: number;
  storeMaxMinutes: number;
}

export interface GpsCustomerMatch {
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
  locationClassification: "FACTORY" | "CUSTOMER_MATCH" | "CUSTOMER_CLUSTER_MATCH" | "OUTSIDE_CUSTOMER_AREA";
  locationLabel: string;
  matchedCustomers: GpsCustomerMatch[];
  nearestCustomer: GpsCustomerMatch | null;
  customerCategory: "AGENT" | "STORE" | "MIXED" | null;
  allowedDurationMinutes: number | null;
  durationBreakdown: Array<{
    customerCode: string;
    customerName: string;
    customerType: string;
    category: "AGENT" | "STORE";
    allowedMinutes: number;
  }>;
  stopCompliance: "EXEMPT_FACTORY" | "OUTSIDE_ZONE" | "COMPLIANT" | "TIME_EXCEEDED" | "REVIEW_MIXED_CUSTOMER_TYPES";
  visitValidity: "NOT_APPLICABLE_FACTORY" | "NOT_VERIFIED" | "GPS_MATCH_PENDING_VIDEO";
  gpsConfidence: "HIGH" | "MEDIUM" | "LOW";
  warnings: string[];
  pointStartIndex: number;
  pointEndIndex: number;
}

export interface GpsShortVisitCandidate extends Omit<GpsAuditStop, "stopId" | "locationClassification" | "locationLabel" | "customerCategory" | "allowedDurationMinutes" | "stopCompliance" | "visitValidity"> {
  candidateId: string;
  status: "SHORT_VISIT_CANDIDATE";
}

export interface GpsAuditResult {
  schemaVersion: "1.0.0";
  auditId: string;
  generatedAt: string;
  source: {
    gpsFilename: string;
    customerFilename: string;
    trackNames: string[];
    /** Optional operational identifier supplied by the user for cross-source audit matching. */
    lenId?: string | null;
  };
  parameters: GpsAuditParameters;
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
  factoryPresence: Array<{
    event: "START_AT_FACTORY" | "RETURN_TO_FACTORY";
    trackId: string;
    firstRecordedInside: string;
    lastRecordedInside: string;
    firstRecordedOutside?: string | null;
    durationSeconds: number;
    interpretation: string;
  }>;
  stops: GpsAuditStop[];
  shortVisitCandidates: GpsShortVisitCandidate[];
  gpsTrack: GpsTrackJson;
  customers: CustomerRecord[];
  analysisWarnings: string[];
}
