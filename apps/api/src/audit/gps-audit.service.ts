import { BadRequestException, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type {
  CustomerMasterJson,
  CustomerRecord,
  GpsAuditParameters,
  GpsAuditResult,
  GpsAuditStop,
  GpsCustomerMatch,
  GpsPoint,
  GpsTrack,
  GpsTrackJson,
} from "@gps-audit/contracts";

const DEFAULT_PARAMETERS: GpsAuditParameters = {
  customerGeofenceM: 50,
  factoryGeofenceM: 100,
  factory: { latitude: -7.579127, longitude: 111.904962 },
  stopClusterRadiusM: 50,
  minimumStopDurationSeconds: 180,
  mergeGapSeconds: 120,
  stationarySpeedThresholdMps: 1.5,
  maximumStationarySampleGapSeconds: 240,
  timezone: "Asia/Jakarta",
  agentTypes: ["A", "S", "WS"],
  agentMaxMinutes: 15,
  storeMaxMinutes: 10,
};

type NormalizedPoint = GpsPoint & {
  timestamp: string;
  timestampMs: number;
  index: number;
  speedMps: number | null;
  horizontalAccuracyM: number | null;
  mockLocation: boolean;
  trackId: string;
};

type Segment = {
  trackId: string;
  trackName: string;
  points: NormalizedPoint[];
  inferredFromGpsGap?: boolean;
  customerAnchorCode?: string;
};

@Injectable()
export class GpsAuditService {
  run(gpsTrackInput: unknown, customerInput: unknown, overrides?: Partial<GpsAuditParameters>): GpsAuditResult {
    const gpsTrack = this.validateGpsTrack(gpsTrackInput);
    const customerMaster = this.validateCustomerMaster(customerInput);
    const parameters = this.mergeParameters(overrides);
    const customers = customerMaster.customers;
    const analysisWarnings: string[] = [];

    const normalizedTracks = gpsTrack.tracks.map((track) => ({
      track,
      points: this.normalizePoints(track.points, track.id),
    }));

    const totalPoints = normalizedTracks.reduce((sum, item) => sum + item.points.length, 0);
    const timestampedPoints = normalizedTracks.reduce((sum, item) => sum + item.points.filter((point) => Number.isFinite(point.timestampMs)).length, 0);
    if (totalPoints === 0) throw new BadRequestException("GPS track tidak memiliki titik koordinat yang valid.");
    if (timestampedPoints < 2) {
      throw new BadRequestException("Minimal dua titik GPS dengan timestamp diperlukan untuk mendeteksi durasi pemberhentian.");
    }

    const pointsWithoutSpeedMetadata = normalizedTracks.reduce(
      (sum, item) => sum + item.points.filter((point) => point.speedMps === null).length,
      0,
    );
    const tracksWithSpeed = normalizedTracks.map(({ track, points }) => ({
      track,
      points: this.attachDerivedSpeeds(points, parameters),
    }));

    const allPoints = tracksWithSpeed.flatMap((item) => item.points);
    if (pointsWithoutSpeedMetadata > 0) {
      analysisWarnings.push(
        `${pointsWithoutSpeedMetadata.toLocaleString("id-ID")} titik tidak memiliki speed metadata. Kecepatan untuk titik tersebut dihitung dari jarak dan selang waktu koordinat berurutan.`,
      );
    }
    if (customerMaster.summary.duplicateCodes > 0) {
      analysisWarnings.push(`Customer Master memiliki ${customerMaster.summary.duplicateCodes} kode pelanggan duplikat; hasil pencocokan kode perlu ditinjau.`);
    }
    if (customerMaster.summary.invalidRows > 0) {
      analysisWarnings.push(`Customer Master melewati ${customerMaster.summary.invalidRows} baris yang tidak valid saat import.`);
    }

    const mainStops: GpsAuditStop[] = [];
    // Short stationary activity is intentionally not promoted to an audit
    // finding. Only main GPS stops are retained for duration analysis.
    const shortCandidates: GpsAuditResult["shortVisitCandidates"] = [];
    let stopSequence = 0;

    for (const { track, points } of tracksWithSpeed) {
      const detectedSegments = this.detectSlowSegments(track, points, parameters).map((segment) => ({
        ...segment,
        customerAnchorCode: this.nearestCustomerAnchor(segment.points, customers, parameters.customerGeofenceM),
      }));
      const gapStopSegments = this.detectGapStopSegments(track, points, customers, parameters);
      const mergedSegments = this.mergeSegments(
        [...detectedSegments, ...gapStopSegments],
        parameters,
      );

      for (const segment of mergedSegments) {
        const durationSeconds = Math.max(0, (segment.points.at(-1)!.timestampMs - segment.points[0].timestampMs) / 1000);
        const matches = this.matchCustomers(segment.points, customers, parameters.customerGeofenceM, parameters.agentTypes);
        if (durationSeconds < parameters.minimumStopDurationSeconds) {
          // Ignore brief market/traffic noise. A short visit is only validated
          // through a qualifying video + Customer Match in Final Audit.
          continue;
        }

        stopSequence += 1;
        const stop = this.buildStop(
          `STOP-${String(stopSequence).padStart(3, "0")}`,
          segment,
          matches,
          parameters,
        );
        if (segment.inferredFromGpsGap) {
          stop.gpsConfidence = "LOW";
          stop.warnings = [...stop.warnings, "Rentang waktu GPS Gap digabungkan ke GPS Stop karena berada dalam radius 50 meter atau area pelanggan. Durasi mencakup periode tanpa sampel GPS dan perlu diverifikasi."];
        }
        mainStops.push(stop);
      }
    }

    const factoryPresence = tracksWithSpeed.flatMap(({ track, points }) =>
      this.detectFactoryPresence(track, points.filter((point) => Number.isFinite(point.timestampMs)), parameters),
    );
    const gpsQuality = this.buildGpsQuality(allPoints, pointsWithoutSpeedMetadata);
    const allTimestamped = allPoints.filter((point) => Number.isFinite(point.timestampMs));
    const firstPoint = allTimestamped.reduce((best, point) => point.timestampMs < best.timestampMs ? point : best);
    const lastPoint = allTimestamped.reduce((best, point) => point.timestampMs > best.timestampMs ? point : best);
    const trackingDurationSeconds = Math.max(0, (lastPoint.timestampMs - firstPoint.timestampMs) / 1000);
    const pathDistanceKm = tracksWithSpeed.reduce((total, item) => {
      let distance = 0;
      for (let index = 1; index < item.points.length; index += 1) {
        distance += this.haversineM(item.points[index - 1], item.points[index]);
      }
      return total + distance / 1000;
    }, 0);

    const matchedStops = mainStops.filter((stop) => stop.matchedCustomers.length > 0);
    const outsideStops = mainStops.filter((stop) => stop.locationClassification === "OUTSIDE_CUSTOMER_AREA");
    const factoryStops = mainStops.filter((stop) => stop.locationClassification === "FACTORY");
    const violations = mainStops.filter((stop) => stop.stopCompliance === "TIME_EXCEEDED");

    if (gpsQuality.mockLocationPoints > 0) {
      analysisWarnings.push(`Ditemukan ${gpsQuality.mockLocationPoints} titik yang ditandai sebagai mock location.`);
    }
    if (gpsQuality.intervalsOver240Seconds > 0) {
      analysisWarnings.push(`Ada ${gpsQuality.intervalsOver240Seconds} jeda antar-sampel di atas 240 detik; bagian rute tersebut perlu ditinjau.`);
    }

    return {
      schemaVersion: "1.0.0",
      auditId: `GPS-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomUUID().slice(0, 8).toUpperCase()}`,
      generatedAt: new Date().toISOString(),
      source: {
        gpsFilename: gpsTrack.source?.filename ?? "gps-track.json",
        customerFilename: customerMaster.source?.filename ?? "data-pelanggan.json",
        trackNames: gpsTrack.tracks.map((track) => track.name),
      },
      parameters,
      summary: {
        date: this.formatWibIso(new Date(firstPoint.timestampMs), parameters.timezone).slice(0, 10),
        timezone: parameters.timezone,
        startTime: this.formatWibIso(new Date(firstPoint.timestampMs), parameters.timezone),
        endTime: this.formatWibIso(new Date(lastPoint.timestampMs), parameters.timezone),
        trackingDurationSeconds: Math.round(trackingDurationSeconds),
        trackingDurationDisplay: this.formatDuration(trackingDurationSeconds),
        gpsPoints: totalPoints,
        gpsPathDistanceKm: this.round(pathDistanceKm, 3),
        customerCount: customers.length,
        agentCount: customers.filter((customer) => parameters.agentTypes.includes(customer.type.toUpperCase())).length,
        storeCount: customers.filter((customer) => !parameters.agentTypes.includes(customer.type.toUpperCase())).length,
        mainStopCount: mainStops.length,
        customerMatchStopCount: matchedStops.length,
        outsideCustomerAreaStopCount: outsideStops.length,
        factoryStopCount: factoryStops.length,
        timeViolationCount: violations.length,
        shortVisitCandidateCount: shortCandidates.length,
        outsideStopDurationTotalSeconds: Math.round(outsideStops.reduce((sum, stop) => sum + stop.durationSeconds, 0)),
      },
      gpsQuality,
      factoryPresence,
      stops: mainStops,
      shortVisitCandidates: shortCandidates,
      gpsTrack,
      customers,
      analysisWarnings,
    };
  }

  private validateGpsTrack(input: unknown): GpsTrackJson {
    if (!input || typeof input !== "object") throw new BadRequestException("gpsTrack JSON tidak ditemukan.");
    const value = input as Partial<GpsTrackJson>;
    if (!Array.isArray(value.tracks) || value.tracks.length === 0) {
      throw new BadRequestException("gpsTrack.tracks harus berupa array yang tidak kosong.");
    }
    const malformedTrack = value.tracks.some((track) =>
      !track || typeof track.id !== "string" || !Array.isArray(track.points),
    );
    if (malformedTrack) {
      throw new BadRequestException("Setiap track harus memiliki id dan array points yang valid.");
    }
    return value as GpsTrackJson;
  }

  private validateCustomerMaster(input: unknown): CustomerMasterJson {
    if (!input || typeof input !== "object") throw new BadRequestException("customerMaster JSON tidak ditemukan.");
    const value = input as Partial<CustomerMasterJson>;
    if (!Array.isArray(value.customers) || value.customers.length === 0) {
      throw new BadRequestException("customerMaster.customers harus berupa array yang tidak kosong.");
    }
    if (!value.summary || typeof value.summary !== "object") {
      throw new BadRequestException("customerMaster.summary tidak ditemukan atau tidak valid.");
    }
    const invalid = value.customers.some((customer) =>
      !customer?.code || !customer?.type ||
      !Number.isFinite(customer.latitude) || !Number.isFinite(customer.longitude) ||
      customer.latitude < -90 || customer.latitude > 90 || customer.longitude < -180 || customer.longitude > 180,
    );
    if (invalid) throw new BadRequestException("Customer Master berisi pelanggan dengan koordinat atau identitas tidak valid.");
    return value as CustomerMasterJson;
  }

  private mergeParameters(overrides?: Partial<GpsAuditParameters>): GpsAuditParameters {
    const merged: GpsAuditParameters = {
      ...DEFAULT_PARAMETERS,
      ...overrides,
      factory: { ...DEFAULT_PARAMETERS.factory, ...(overrides?.factory ?? {}) },
      agentTypes: overrides?.agentTypes?.map((type) => type.toUpperCase()) ?? [...DEFAULT_PARAMETERS.agentTypes],
    };
    const positiveValues = [
      merged.customerGeofenceM,
      merged.factoryGeofenceM,
      merged.stopClusterRadiusM,
      merged.minimumStopDurationSeconds,
      merged.mergeGapSeconds,
      merged.stationarySpeedThresholdMps,
      merged.maximumStationarySampleGapSeconds,
      merged.agentMaxMinutes,
      merged.storeMaxMinutes,
    ];
    if (positiveValues.some((value) => !Number.isFinite(value) || value <= 0)) {
      throw new BadRequestException("Parameter audit harus berupa angka positif.");
    }
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: merged.timezone });
    } catch {
      throw new BadRequestException(`Timezone tidak valid: ${merged.timezone}`);
    }
    if (!Number.isFinite(merged.factory.latitude) || !Number.isFinite(merged.factory.longitude) ||
        merged.factory.latitude < -90 || merged.factory.latitude > 90 ||
        merged.factory.longitude < -180 || merged.factory.longitude > 180) {
      throw new BadRequestException("Koordinat pabrik tidak valid.");
    }
    return merged;
  }

  private normalizePoints(points: GpsPoint[], trackId: string): NormalizedPoint[] {
    if (!Array.isArray(points)) return [];
    return points.flatMap((rawPoint, index) => {
      const point = rawPoint as GpsPoint & Record<string, unknown>;
      const timestamp = this.readTimestamp(point);
      const timestampMs = timestamp ? Date.parse(timestamp) : Number.NaN;
      if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude) ||
          point.latitude < -90 || point.latitude > 90 || point.longitude < -180 || point.longitude > 180) return [];
      return [{
        ...point,
        timestamp: timestamp ?? "",
        timestampMs,
        index,
        speedMps: this.readNullableNumber(point.speedMps ?? point.speed_mps),
        horizontalAccuracyM: this.readNullableNumber(point.horizontalAccuracyM ?? point.horizontal_accuracy_m),
        mockLocation: Boolean(point.mockLocation ?? point.mock_location ?? false),
        trackId,
      }];
    });
  }

  private readTimestamp(point: Record<string, unknown>): string | null {
    const value = point.timestamp ?? point.timestamp_local ?? point.timestamp_utc;
    if (typeof value !== "string" || !value.trim()) return null;
    return Number.isFinite(Date.parse(value)) ? value : null;
  }

  private readNullableNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
    return null;
  }

  private attachDerivedSpeeds(points: NormalizedPoint[], parameters: GpsAuditParameters): NormalizedPoint[] {
    return points.map((point, index) => {
      if (point.speedMps !== null) return point;
      // For the first point, estimate forward from the next observation so a
      // track without speed metadata does not lose the beginning of a stop.
      const referencePoint = index === 0 ? points[1] : points[index - 1];
      if (!referencePoint) return point;
      const gapSeconds = index === 0
        ? (referencePoint.timestampMs - point.timestampMs) / 1000
        : (point.timestampMs - referencePoint.timestampMs) / 1000;
      if (!Number.isFinite(gapSeconds) || gapSeconds <= 0 || gapSeconds > parameters.maximumStationarySampleGapSeconds) return point;
      return { ...point, speedMps: this.haversineM(referencePoint, point) / gapSeconds };
    });
  }

  private nearestCustomerAnchor(
    points: NormalizedPoint[],
    customers: CustomerRecord[],
    geofenceM: number,
  ): string | undefined {
    if (points.length === 0 || customers.length === 0) return undefined;
    const center = this.medianCenter(points);
    const nearest = customers
      .map((customer) => ({ code: customer.code, distance: this.haversineM(center, customer) }))
      .sort((a, b) => a.distance - b.distance)[0];
    return nearest && nearest.distance <= geofenceM ? String(nearest.code) : undefined;
  }

  private detectGapStopSegments(
    track: GpsTrack,
    points: NormalizedPoint[],
    customers: CustomerRecord[],
    parameters: GpsAuditParameters,
  ): Segment[] {
    const segments: Segment[] = [];
    for (let index = 1; index < points.length; index += 1) {
      const previous = points[index - 1];
      const current = points[index];
      const gapSeconds = (current.timestampMs - previous.timestampMs) / 1000;
      if (!Number.isFinite(gapSeconds) || gapSeconds < 300) continue;
      if (this.haversineM(previous, parameters.factory) <= parameters.factoryGeofenceM &&
          this.haversineM(current, parameters.factory) <= parameters.factoryGeofenceM) continue;

      const endpointDistance = this.haversineM(previous, current);
      const sameStopArea = endpointDistance <= parameters.stopClusterRadiusM;
      const previousCustomerDistance = customers.reduce((minimum, customer) => Math.min(minimum, this.haversineM(previous, customer)), Number.POSITIVE_INFINITY);
      const currentCustomerDistance = customers.reduce((minimum, customer) => Math.min(minimum, this.haversineM(current, customer)), Number.POSITIVE_INFINITY);
      const previousInCustomerArea = previousCustomerDistance <= parameters.customerGeofenceM;
      const currentInCustomerArea = currentCustomerDistance <= parameters.customerGeofenceM;
      if (!sameStopArea && !previousInCustomerArea && !currentInCustomerArea) continue;

      // If the endpoints are far apart but one endpoint is inside a customer
      // geofence, anchor the inferred stop to that customer-area endpoint.
      // This preserves the customer location instead of using a misleading midpoint.
      const anchor = sameStopArea ? null : (previousInCustomerArea && (!currentInCustomerArea || previousCustomerDistance <= currentCustomerDistance) ? previous : current);
      const startPoint = anchor
        ? { ...anchor, timestamp: previous.timestamp, timestampMs: previous.timestampMs }
        : previous;
      const endPoint = anchor
        ? { ...anchor, timestamp: current.timestamp, timestampMs: current.timestampMs }
        : current;
      const anchorCustomer = customers
        .map((customer) => ({ customer, distance: Math.min(this.haversineM(previous, customer), this.haversineM(current, customer)) }))
        .sort((a, b) => a.distance - b.distance)[0];
      segments.push({
        trackId: track.id,
        trackName: track.name,
        points: [startPoint, endPoint],
        inferredFromGpsGap: true,
        customerAnchorCode: anchorCustomer && anchorCustomer.distance <= parameters.customerGeofenceM
          ? String(anchorCustomer.customer.code)
          : this.nearestCustomerAnchor([startPoint, endPoint], customers, parameters.customerGeofenceM),
      });
    }
    return segments;
  }

  private detectSlowSegments(track: GpsTrack, points: NormalizedPoint[], parameters: GpsAuditParameters): Segment[] {
    const segments: Segment[] = [];
    let current: NormalizedPoint[] = [];
    const flush = () => {
      if (current.length > 0) segments.push({ trackId: track.id, trackName: track.name, points: current });
      current = [];
    };

    for (const point of points) {
      if (!Number.isFinite(point.timestampMs) || point.speedMps === null || point.speedMps > parameters.stationarySpeedThresholdMps) {
        flush();
        continue;
      }

      if (current.length === 0) {
        current = [point];
        continue;
      }

      const previous = current[current.length - 1];
      const gapSeconds = (point.timestampMs - previous.timestampMs) / 1000;
      const center = this.medianCenter(current);
      const distanceFromCenter = this.haversineM(center, point);

      if (
        gapSeconds > 0 &&
        gapSeconds <= parameters.maximumStationarySampleGapSeconds &&
        distanceFromCenter <= parameters.stopClusterRadiusM
      ) {
        current.push(point);
      } else {
        flush();
        current = [point];
      }
    }
    flush();
    return segments;
  }

  private mergeSegments(segments: Segment[], parameters: GpsAuditParameters): Segment[] {
    const ordered = [...segments].sort((a, b) => {
      const aStart = a.points[0]?.timestampMs ?? 0;
      const bStart = b.points[0]?.timestampMs ?? 0;
      return aStart - bStart;
    });
    const merged: Segment[] = [];
    for (const segment of ordered) {
      const previous = merged.at(-1);
      if (!previous || previous.trackId !== segment.trackId) {
        merged.push({ ...segment, points: [...segment.points] });
        continue;
      }
      const previousStart = previous.points[0].timestampMs;
      const previousEnd = previous.points.at(-1)!.timestampMs;
      const nextStart = segment.points[0].timestampMs;
      const gapSeconds = (nextStart - previousEnd) / 1000;
      const centerDistance = this.haversineM(this.medianCenter(previous.points), this.medianCenter(segment.points));
      const overlapsInTime = nextStart <= previousEnd;
      const closeInTime = gapSeconds >= 0 && gapSeconds <= parameters.mergeGapSeconds;
      const sameCustomerAnchor = Boolean(previous.customerAnchorCode)
        && previous.customerAnchorCode === segment.customerAnchorCode;
      if ((overlapsInTime || closeInTime) && (centerDistance <= parameters.stopClusterRadiusM || sameCustomerAnchor)) {
        previous.points.push(...segment.points);
        previous.points.sort((a, b) => a.timestampMs - b.timestampMs);
        previous.inferredFromGpsGap = previous.inferredFromGpsGap || segment.inferredFromGpsGap;
        previous.customerAnchorCode = previous.customerAnchorCode ?? segment.customerAnchorCode;
      } else {
        merged.push({ ...segment, points: [...segment.points] });
      }
    }
    return merged;
  }

  private buildStop(
    stopId: string,
    segment: Segment,
    matches: { matched: GpsCustomerMatch[]; nearest: GpsCustomerMatch | null },
    parameters: GpsAuditParameters,
  ): GpsAuditStop {
    const points = segment.points;
    const center = this.medianCenter(points);
    const durationSeconds = (points.at(-1)!.timestampMs - points[0].timestampMs) / 1000;
    const maxSampleGapSeconds = this.maxSampleGap(points);
    const uniqueCoordinateCount = this.uniqueCoordinateCount(points);
    const medianHorizontalAccuracyM = this.medianNullable(points.map((point) => point.horizontalAccuracyM));
    const factoryDistanceM = this.haversineM(center, parameters.factory);
    const isFactory = factoryDistanceM <= parameters.factoryGeofenceM;
    const matched = matches.matched;
    const categories = [...new Set(matched.map((customer) => customer.category))];
    const category = categories.length === 0 ? null : categories.length > 1 ? "MIXED" : categories[0];
    // Cluster allowance is additive: every matched customer contributes its
    // own visit allowance (agent 15m, store 10m). Mixed clusters are therefore
    // evaluated deterministically instead of being sent to a special review.
    const durationBreakdown = matched.map((customer) => ({
      customerCode: customer.code,
      customerName: customer.name,
      customerType: customer.type,
      category: customer.category,
      allowedMinutes: parameters.agentTypes.includes(customer.type.toUpperCase())
        ? parameters.agentMaxMinutes
        : parameters.storeMaxMinutes,
    }));
    const allowedDurationMinutes = durationBreakdown.length > 0
      ? durationBreakdown.reduce((total, item) => total + item.allowedMinutes, 0)
      : null;

    let locationClassification: GpsAuditStop["locationClassification"];
    let locationLabel: string;
    let stopCompliance: GpsAuditStop["stopCompliance"];
    let visitValidity: GpsAuditStop["visitValidity"];

    if (isFactory) {
      locationClassification = "FACTORY";
      locationLabel = "Pabrik";
      stopCompliance = "EXEMPT_FACTORY";
      visitValidity = "NOT_APPLICABLE_FACTORY";
    } else if (matched.length === 0) {
      locationClassification = "OUTSIDE_CUSTOMER_AREA";
      locationLabel = "Di luar area pelanggan";
      stopCompliance = "OUTSIDE_ZONE";
      visitValidity = "NOT_VERIFIED";
    } else {
      locationClassification = matched.length === 1 ? "CUSTOMER_MATCH" : "CUSTOMER_CLUSTER_MATCH";
      locationLabel = matched.length === 1
        ? `${matched[0].code} — ${matched[0].name || "Tanpa nama"}`
        : `Cluster pelanggan (${matched.length})`;
      visitValidity = "GPS_MATCH_PENDING_VIDEO";
      stopCompliance = durationSeconds > (allowedDurationMinutes ?? 0) * 60 ? "TIME_EXCEEDED" : "COMPLIANT";
    }

    const warnings = this.buildSegmentWarnings(points, maxSampleGapSeconds, uniqueCoordinateCount);
    return {
      stopId,
      trackId: segment.trackId,
      trackName: segment.trackName,
      startTime: this.formatWibIso(new Date(points[0].timestampMs), parameters.timezone),
      endTime: this.formatWibIso(new Date(points.at(-1)!.timestampMs), parameters.timezone),
      durationSeconds: Math.round(durationSeconds),
      durationDisplay: this.formatDuration(durationSeconds),
      center: { latitude: this.round(center.latitude, 8), longitude: this.round(center.longitude, 8) },
      sampleCount: points.length,
      maxSampleGapSeconds: this.round(maxSampleGapSeconds, 1),
      uniqueCoordinateCount,
      medianHorizontalAccuracyM: medianHorizontalAccuracyM === null ? null : this.round(medianHorizontalAccuracyM, 1),
      factoryDistanceM: this.round(factoryDistanceM, 1),
      locationClassification,
      locationLabel,
      matchedCustomers: matched,
      nearestCustomer: matches.nearest,
      customerCategory: category,
      allowedDurationMinutes,
      durationBreakdown,
      stopCompliance,
      visitValidity,
      gpsConfidence: this.confidence(points.length, maxSampleGapSeconds, uniqueCoordinateCount),
      warnings,
      pointStartIndex: points[0].sourceIndex ?? points[0].index,
      pointEndIndex: points.at(-1)!.sourceIndex ?? points.at(-1)!.index,
    };
  }

  private matchCustomers(
    points: NormalizedPoint[],
    customers: CustomerRecord[],
    geofenceM: number,
    agentTypes: string[],
  ): { matched: GpsCustomerMatch[]; nearest: GpsCustomerMatch | null } {
    const center = this.medianCenter(points);
    const nearestFirst = customers.map((customer) => {
      const exactDistanceM = this.haversineM(center, customer);
      const isAgent = agentTypes.includes(customer.type.toUpperCase());
      return {
        match: {
          code: customer.code,
          type: customer.type,
          name: customer.name,
          category: isAgent ? "AGENT" as const : "STORE" as const,
          distanceM: this.round(exactDistanceM, 1),
        },
        exactDistanceM,
      };
    }).sort((left, right) => left.exactDistanceM - right.exactDistanceM);
    return {
      matched: nearestFirst.filter((customer) => customer.exactDistanceM <= geofenceM).map((customer) => customer.match),
      nearest: nearestFirst[0]?.match ?? null,
    };
  }

  private detectFactoryPresence(
    track: GpsTrack,
    points: NormalizedPoint[],
    parameters: GpsAuditParameters,
  ): GpsAuditResult["factoryPresence"] {
    if (points.length === 0) return [];
    const inside = points.map((point) => this.haversineM(point, parameters.factory) <= parameters.factoryGeofenceM);
    const events: GpsAuditResult["factoryPresence"] = [];

    if (inside[0]) {
      let lastInsideIndex = 0;
      while (lastInsideIndex + 1 < inside.length && inside[lastInsideIndex + 1]) lastInsideIndex += 1;
      events.push({
        event: "START_AT_FACTORY",
        trackId: track.id,
        firstRecordedInside: this.formatWibIso(new Date(points[0].timestampMs), parameters.timezone),
        lastRecordedInside: this.formatWibIso(new Date(points[lastInsideIndex].timestampMs), parameters.timezone),
        firstRecordedOutside: lastInsideIndex + 1 < points.length
          ? this.formatWibIso(new Date(points[lastInsideIndex + 1].timestampMs), parameters.timezone)
          : null,
        durationSeconds: Math.max(0, Math.round((points[lastInsideIndex].timestampMs - points[0].timestampMs) / 1000)),
        interpretation: "Perangkat terekam berada di geofence pabrik pada awal perjalanan. Ini menunjukkan kehadiran di zona, bukan bukti berhenti diam terus-menerus.",
      });
    }

    const lastIndex = points.length - 1;
    if (inside[lastIndex]) {
      let firstIndex = lastIndex;
      while (firstIndex > 0 && inside[firstIndex - 1]) firstIndex -= 1;
      if (firstIndex > 0) {
        events.push({
          event: "RETURN_TO_FACTORY",
          trackId: track.id,
          firstRecordedInside: this.formatWibIso(new Date(points[firstIndex].timestampMs), parameters.timezone),
          lastRecordedInside: this.formatWibIso(new Date(points[lastIndex].timestampMs), parameters.timezone),
          durationSeconds: Math.max(0, Math.round((points[lastIndex].timestampMs - points[firstIndex].timestampMs) / 1000)),
          interpretation: "Perangkat kembali masuk geofence pabrik dan berada di dalamnya sampai titik tracking terakhir. Ini menunjukkan kehadiran di zona, bukan bukti berhenti diam terus-menerus.",
        });
      }
    }
    return events;
  }

  private buildGpsQuality(points: NormalizedPoint[], pointsWithoutSpeedMetadata: number): GpsAuditResult["gpsQuality"] {
    const intervals: number[] = [];
    const accuracies: number[] = [];
    let mockLocationPoints = 0;
    const byTrackOrder = [...points];
    for (const point of byTrackOrder) {
      if (point.horizontalAccuracyM !== null) accuracies.push(point.horizontalAccuracyM);
      if (point.mockLocation) mockLocationPoints += 1;
    }
    // Points are passed in track order. Ignore missing/invalid timestamps and non-positive intervals.
    const tracks = new Map<string, NormalizedPoint[]>();
    for (const point of byTrackOrder) {
      const key = point.trackId;
      const list = tracks.get(key) ?? [];
      list.push(point);
      tracks.set(key, list);
    }
    for (const list of tracks.values()) {
      for (let index = 1; index < list.length; index += 1) {
        const interval = (list[index].timestampMs - list[index - 1].timestampMs) / 1000;
        if (Number.isFinite(interval) && interval > 0) intervals.push(interval);
      }
    }
    const sortedIntervals = [...intervals].sort((a, b) => a - b);
    const sortedAccuracies = [...accuracies].sort((a, b) => a - b);
    const medianInterval = this.median(sortedIntervals);
    const p95Interval = this.percentile(sortedIntervals, 0.95);
    const maxInterval = sortedIntervals.at(-1) ?? null;
    const notes: string[] = [];
    if (intervals.some((value) => value > 60)) notes.push("Terdapat jeda sampel GPS lebih dari 60 detik.");
    if (pointsWithoutSpeedMetadata > 0) notes.push("Sebagian kecepatan dihitung dari perubahan koordinat karena speed metadata tidak tersedia.");
    if (mockLocationPoints > 0) notes.push("Ada titik yang ditandai sebagai mock location oleh sumber GPS.");

    return {
      medianIntervalSeconds: medianInterval === null ? null : this.round(medianInterval, 1),
      p95IntervalSeconds: p95Interval === null ? null : this.round(p95Interval, 1),
      maxIntervalSeconds: maxInterval === null ? null : this.round(maxInterval, 1),
      intervalsOver60Seconds: intervals.filter((value) => value > 60).length,
      intervalsOver120Seconds: intervals.filter((value) => value > 120).length,
      intervalsOver240Seconds: intervals.filter((value) => value > 240).length,
      medianHorizontalAccuracyM: this.median(sortedAccuracies) === null ? null : this.round(this.median(sortedAccuracies)!, 1),
      p95HorizontalAccuracyM: this.percentile(sortedAccuracies, 0.95) === null ? null : this.round(this.percentile(sortedAccuracies, 0.95)!, 1),
      mockLocationPoints,
      pointsWithoutSpeedMetadata,
      notes,
    };
  }

  private buildSegmentWarnings(points: NormalizedPoint[], maxGap: number, uniqueCount: number): string[] {
    const warnings: string[] = [];
    const ratio = points.length > 0 ? uniqueCount / points.length : 1;
    if (maxGap > 120) warnings.push(`Jeda sampel maksimum ${this.round(maxGap, 1)} detik; durasi berhenti merupakan estimasi.`);
    if (ratio <= 0.25 && points.length >= 4) warnings.push("Banyak koordinat berulang; kemungkinan GPS frozen perlu diperiksa.");
    if (points.length < 5) warnings.push("Jumlah sampel sedikit untuk memastikan seluruh durasi.");
    return warnings;
  }

  private confidence(sampleCount: number, maxGap: number, uniqueCount: number): "HIGH" | "MEDIUM" | "LOW" {
    const uniqueRatio = sampleCount > 0 ? uniqueCount / sampleCount : 0;
    if (uniqueRatio <= 0.25 && sampleCount >= 4) return "LOW";
    if (maxGap > 120 || sampleCount < 5) return "MEDIUM";
    return "HIGH";
  }

  private medianCenter(points: Array<{ latitude: number; longitude: number }>): { latitude: number; longitude: number } {
    return {
      latitude: this.median(points.map((point) => point.latitude)) ?? 0,
      longitude: this.median(points.map((point) => point.longitude)) ?? 0,
    };
  }

  private maxSampleGap(points: NormalizedPoint[]): number {
    let maximum = 0;
    for (let index = 1; index < points.length; index += 1) {
      maximum = Math.max(maximum, (points[index].timestampMs - points[index - 1].timestampMs) / 1000);
    }
    return maximum;
  }

  private uniqueCoordinateCount(points: NormalizedPoint[]): number {
    return new Set(points.map((point) => `${point.latitude.toFixed(7)},${point.longitude.toFixed(7)}`)).size;
  }

  private medianNullable(values: Array<number | null>): number | null {
    return this.median(values.filter((value): value is number => value !== null));
  }

  private median(values: number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  }

  private percentile(values: number[], quantile: number): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.max(0, Math.ceil(quantile * sorted.length) - 1);
    return sorted[index];
  }

  private haversineM(
    first: { latitude: number; longitude: number },
    second: { latitude: number; longitude: number },
  ): number {
    const toRadians = (value: number) => value * Math.PI / 180;
    const latitudeDelta = toRadians(second.latitude - first.latitude);
    const longitudeDelta = toRadians(second.longitude - first.longitude);
    const firstLatitude = toRadians(first.latitude);
    const secondLatitude = toRadians(second.latitude);
    const a = Math.sin(latitudeDelta / 2) ** 2 +
      Math.cos(firstLatitude) * Math.cos(secondLatitude) * Math.sin(longitudeDelta / 2) ** 2;
    return 6_371_000 * 2 * Math.asin(Math.sqrt(a));
  }

  private formatWibIso(date: Date, timeZone = "Asia/Jakarta"): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(date);
    const record = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const epochSecond = Math.floor(date.getTime() / 1000) * 1000;
    const wallClockAsUtc = Date.UTC(
      Number(record.year), Number(record.month) - 1, Number(record.day),
      Number(record.hour), Number(record.minute), Number(record.second),
    );
    const offsetMinutes = Math.round((wallClockAsUtc - epochSecond) / 60_000);
    const sign = offsetMinutes >= 0 ? "+" : "-";
    const absoluteOffset = Math.abs(offsetMinutes);
    const offset = `${sign}${String(Math.floor(absoluteOffset / 60)).padStart(2, "0")}:${String(absoluteOffset % 60).padStart(2, "0")}`;
    return `${record.year}-${record.month}-${record.day}T${record.hour}:${record.minute}:${record.second}${offset}`;
  }

  private formatDuration(seconds: number): string {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const remainingSeconds = total % 60;
    if (hours > 0) return `${hours}j ${String(minutes).padStart(2, "0")}m ${String(remainingSeconds).padStart(2, "0")}dtk`;
    if (minutes > 0) return `${minutes}m ${String(remainingSeconds).padStart(2, "0")}dtk`;
    return `${remainingSeconds}dtk`;
  }

  private round(value: number, decimals: number): number {
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
  }
}
