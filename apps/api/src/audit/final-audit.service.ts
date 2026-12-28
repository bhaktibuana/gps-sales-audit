import { BadRequestException, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { GpsAuditResult, GpsAuditStop } from "@gps-audit/contracts";

export type FinalAuditStatus = "VALID" | "INVALID" | "REVIEW";
export type CheckStatus = "PASS" | "FAIL" | "REVIEW" | "SIMULATED";

interface VideoValidationBatchInput {
  schemaVersion?: string;
  batchId?: string;
  lenId?: string | null;
  sourceLenId?: string | null;
  reuse?: Record<string, unknown> | null;
  reviewer?: { provider?: string; model?: string; simulated?: boolean };
  videos?: Array<{
    videoId?: string;
    filename?: string;
    status?: string;
    error?: string | null;
    durationSeconds?: number | null;
    recordingTimestamp?: string | null;
    coordinateSource?: string | null;
    coordinate?: { latitude: number; longitude: number } | null;
    coordinateQuality?: Record<string, unknown> | null;
    review?: Record<string, any> | null;
  }>;
}

interface RunFinalAuditInput {
  gpsAudit?: unknown;
  videoValidation?: unknown;
  timestampToleranceSeconds?: number;
}

@Injectable()
export class FinalAuditService {
  run(input: RunFinalAuditInput): Record<string, unknown> {
    const gpsAudit = this.validateGpsAudit(input?.gpsAudit);
    const videoValidation = this.validateVideoValidation(input?.videoValidation);
    const toleranceSeconds = this.validateTolerance(input.timestampToleranceSeconds ?? 180);
    const videoItems = videoValidation.videos ?? [];
    if (videoItems.length === 0) {
      throw new BadRequestException("Video Validation belum berisi video untuk diaudit.");
    }
    const unfinishedReview = videoItems.filter((video) =>
      video.status === "NOT_REQUESTED" || video.status === "QUEUED" || video.status === "REVIEWING",
    );
    if (unfinishedReview.length > 0) {
      throw new BadRequestException(`${unfinishedReview.length} video belum selesai diproses oleh Evidence Reviewer.`);
    }
    const simulated = videoItems.some((video) => video.review?.reviewer?.simulated === true)
      || videoValidation.reviewer?.simulated === true
      || videoValidation.reviewer?.provider === "mock";
    const scopeCompatibility = this.assessScopeCompatibility(gpsAudit, videoValidation, videoItems);
    const videoResults = scopeCompatibility.canLink
      ? videoItems.map((video) => this.evaluateVideo(video, gpsAudit, toleranceSeconds, simulated))
      : videoItems.map((video) => this.buildScopeBlockedVideo(video, scopeCompatibility.reason));

    const validCount = videoResults.filter((item) => item.finalStatus === "VALID").length;
    const invalidCount = videoResults.filter((item) => item.finalStatus === "INVALID").length;
    const reviewCount = videoResults.filter((item) => item.finalStatus === "REVIEW").length;
    const customerLinkedCount = videoResults.filter((item) => item.customerMatch.status === "PASS").length;
    const visitMatchedCount = videoResults.filter((item) => item.gpsStopMatch.status === "PASS").length;
    const gpsStopLinkedCount = videoResults.filter((item) => item.gpsStopMatch.status === "PASS" && item.gpsStopMatch.source === "KMZ_STOP").length;

    // Do not calculate missing-video visits unless both GPS date and LEN ID
    // are explicitly verified against the video batch.
    const linkedStopCustomerPairs = new Set(videoResults
      .filter((item) => item.locationCheck.status === "PASS" && item.customerMatch.status === "PASS" && item.gpsStopMatch.status === "PASS")
      .filter((item) => typeof item.gpsStopMatch.stopId === "string" && typeof item.customerMatch.customerCode === "string")
      .map((item) => `${item.gpsStopMatch.stopId}:${item.customerMatch.customerCode}`));
    const customerStops = scopeCompatibility.canLink ? gpsAudit.stops.filter((stop) =>
      stop.locationClassification === "CUSTOMER_MATCH" || stop.locationClassification === "CUSTOMER_CLUSTER_MATCH",
    ) : [];
    const stopsWithoutVideo = customerStops.flatMap((stop) => stop.matchedCustomers
      .filter((customer) => !linkedStopCustomerPairs.has(`${stop.stopId}:${customer.code}`))
      .map((customer) => ({
        stopId: stop.stopId,
        startTime: stop.startTime,
        endTime: stop.endTime,
        customerCode: customer.code,
        customerType: customer.type,
        customerName: customer.name,
        reason: "Tidak ada video yang berhasil dicocokkan dengan pelanggan ini pada stop GPS dan batch yang diperiksa.",
        status: "REVIEW",
      })));

    const overallStatus: FinalAuditStatus = simulated || !scopeCompatibility.canLink
      ? "REVIEW"
      : invalidCount > 0
        ? "INVALID"
        : reviewCount > 0 || stopsWithoutVideo.length > 0
          ? "REVIEW"
          : "VALID";

    return {
      schemaVersion: "1.0.0",
      auditId: gpsAudit.auditId,
      finalAuditId: `FINAL-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`,
      generatedAt: new Date().toISOString(),
      mode: simulated ? "SIMULATION" : "PRODUCTION_REVIEW",
      decision: overallStatus,
      scopeCompatibility,
      reviewer: {
        provider: videoValidation.reviewer?.provider ?? "unknown",
        model: videoValidation.reviewer?.model ?? null,
        simulated,
      },
      source: {
        gpsAuditId: gpsAudit.auditId,
        videoBatchId: videoValidation.batchId ?? null,
        gpsLenId: (gpsAudit.source as { lenId?: string | null }).lenId ?? null,
        videoLenId: videoValidation.lenId ?? null,
        videoCount: videoItems.length,
        reuse: videoValidation.reuse ?? null,
        sourceVideoLenId: videoValidation.sourceLenId ?? videoValidation.lenId ?? null,
      },
      parameters: {
        customerGeofenceM: gpsAudit.parameters?.customerGeofenceM ?? 50,
        timestampToleranceSeconds: toleranceSeconds,
      },
      summary: {
        totalVideos: videoResults.length,
        customerLinkedVideos: customerLinkedCount,
        gpsStopLinkedVideos: gpsStopLinkedCount,
        visitMatchedVideos: visitMatchedCount,
        videoLocationMatchedVideos: videoResults.filter((item) => item.gpsStopMatch.status === "PASS" && item.gpsStopMatch.source === "VIDEO_LOCATION").length,
        valid: validCount,
        invalid: invalidCount,
        review: reviewCount,
        customerStopsWithoutVideo: scopeCompatibility.canLink ? stopsWithoutVideo.length : null,
        customerStopsWithoutVideoEvaluated: scopeCompatibility.canLink,
        simulated,
      },
      videos: videoResults,
      customerStopsWithoutVideo: stopsWithoutVideo,
      customerStopsWithoutVideoEvaluated: scopeCompatibility.canLink,
      limitations: [
        ...(simulated ? [
          "MODE SIMULASI: hasil reviewer berasal dari Mock AI dan bukan inspeksi visual GPT.",
          "Final decision sengaja dikunci REVIEW selama reviewer masih menggunakan provider mock.",
        ] : []),
        ...(!scopeCompatibility.canLink ? [scopeCompatibility.reason, "Pencocokan pelanggan, stop GPS, dan daftar stop tanpa video tidak dijalankan untuk mencegah penggabungan sumber yang berbeda."] : []),
        "Hasil akhir mengikuti bukti yang tersedia dan aturan aplikasi; admin tetap bertanggung jawab atas keputusan audit operasional.",
      ],
      output: "final-audit.json",
    };
  }

  private evaluateVideo(
    video: NonNullable<VideoValidationBatchInput["videos"]>[number],
    gpsAudit: GpsAuditResult,
    toleranceSeconds: number,
    batchIsSimulated: boolean,
  ): Record<string, any> {
    const review = video.review ?? null;
    const reviewer = review?.reviewer ?? {};
    const isSimulated = batchIsSimulated || reviewer.simulated === true || reviewer.provider === "mock";
    const coordinate = this.validCoordinate(video.coordinate) ? video.coordinate : null;
    const customerMatch = this.matchCustomer(coordinate, gpsAudit);
    const coordinateQuality = this.evaluateCoordinateQuality(video.coordinateSource ?? null, video.coordinateQuality ?? null);

    const findings = review?.findings ?? null;
    const posterStatus: CheckStatus = isSimulated ? "SIMULATED" : this.normalizedFindingStatus(findings?.poster?.status);
    const humanStatus: CheckStatus = isSimulated ? "SIMULATED" : this.normalizedFindingStatus(findings?.human?.status);
    const shopStatus: CheckStatus = isSimulated ? "SIMULATED" : this.normalizedFindingStatus(findings?.shop?.status);
    // Final validity is determined by exactly three gates:
    // official poster, shop context, and customer match.
    // Human detection is diagnostic only and MUST NOT block or fail a video.
    const requiredCriteriaPass = posterStatus === "PASS"
      && shopStatus === "PASS"
      && customerMatch.status === "PASS";
    const requiredCriteriaFail = posterStatus === "FAIL"
      || shopStatus === "FAIL"
      || customerMatch.status === "FAIL";
    const videoEvidencePass = !isSimulated && requiredCriteriaPass;
    const gpsStopMatch = this.matchGpsStop(
      customerMatch.customerCode,
      video.recordingTimestamp,
      gpsAudit.stops,
      toleranceSeconds,
      videoEvidencePass,
      customerMatch.distanceMeters,
    );
    const locationStatus: CheckStatus = customerMatch.status === "FAIL"
      ? "FAIL"
      : customerMatch.status !== "PASS"
        ? "REVIEW"
        : gpsStopMatch.status !== "PASS" ? "REVIEW" : "PASS";

    const locationReason = customerMatch.status !== "PASS"
      ? customerMatch.reason
      : gpsStopMatch.status !== "PASS"
        ? String(gpsStopMatch.reason ?? "Bukti lokasi belum dapat diverifikasi.")
        : gpsStopMatch.source === "VIDEO_LOCATION"
          ? "Video lolos pemeriksaan visual dan Customer Match. Tidak ada bukti KMZ yang menunjukkan durasi melebihi batas; durasi yang tidak tersedia tidak menghalangi Auto Pass."
          : "Video cocok dengan lokasi pelanggan dan durasi stop KMZ tidak melebihi batas kunjungan.";

    let finalStatus: FinalAuditStatus;
    let finalReason: string;
    if (isSimulated) {
      finalStatus = "REVIEW";
      finalReason = "Final audit dikunci REVIEW karena hasil visual berasal dari Mock Reviewer dan belum merupakan pemeriksaan gambar oleh GPT.";
    } else if (requiredCriteriaFail) {
      finalStatus = "INVALID";
      finalReason = "Poster, Shop, atau Customer Match secara tegas tidak memenuhi persyaratan audit. Status Human tidak memengaruhi keputusan akhir.";
    } else if (!requiredCriteriaPass) {
      finalStatus = "REVIEW";
      const pending = [
        ...(posterStatus !== "PASS" ? [`Poster ${posterStatus}`] : []),
        ...(shopStatus !== "PASS" ? [`Shop ${shopStatus}`] : []),
        ...(customerMatch.status !== "PASS" ? [`Customer Match ${customerMatch.status}`] : []),
      ];
      finalReason = `Kriteria penentu hasil akhir belum semuanya PASS: ${pending.join(", ")}. Human tidak termasuk kriteria penentu.`;
    } else {
      finalStatus = "VALID";
      finalReason = `Poster PASS, Shop PASS, dan Customer Match PASS. Human ${humanStatus} dicatat sebagai informasi saja dan tidak memengaruhi hasil akhir.`;
    }

    const matchedCustomer = customerMatch.customerCode
      ? gpsAudit.customers.find((customer) => customer.code === customerMatch.customerCode) ?? null
      : null;

    return {
      videoId: video.videoId ?? null,
      filename: video.filename ?? null,
      processingStatus: video.status ?? "UNKNOWN",
      recordingTimestamp: video.recordingTimestamp ?? null,
      coordinateSource: video.coordinateSource ?? null,
      coordinate,
      coordinateQuality,
      locationCheck: {
        status: locationStatus,
        reason: locationReason,
        radiusMeters: gpsAudit.parameters?.customerGeofenceM ?? 50,
      },
      customerMatch: {
        status: customerMatch.status,
        customerCode: customerMatch.customerCode,
        customerType: matchedCustomer?.type ?? null,
        customerName: matchedCustomer?.name ?? null,
        distanceMeters: customerMatch.distanceMeters,
        nearestCustomerCandidate: customerMatch.nearestCustomerCandidate,
        reason: customerMatch.reason,
      },
      gpsStopMatch,
      validityCriteria: {
        posterPass: posterStatus === "PASS",
        humanPass: humanStatus === "PASS",
        humanIsDecisionGate: false,
        shopPass: shopStatus === "PASS",
        customerMatchPass: customerMatch.status === "PASS",
        autoPassEligible: !isSimulated && requiredCriteriaPass,
      },
      visualChecks: {
        poster: { status: posterStatus, finding: findings?.poster ?? null },
        human: { status: humanStatus, finding: findings?.human ?? null },
        shop: { status: shopStatus, finding: findings?.shop ?? null },
        recommendation: isSimulated ? "SIMULATED" : review?.visualRecommendation ?? "REVIEW",
        reviewerProvider: reviewer.provider ?? "unknown",
        simulated: isSimulated,
      },
      finalStatus,
      finalReason,
      error: video.error ?? null,
    };
  }

  private matchCustomer(
    coordinate: { latitude: number; longitude: number } | null,
    gpsAudit: GpsAuditResult,
  ): {
    status: "PASS" | "FAIL" | "REVIEW";
    customerCode: string | null;
    distanceMeters: number | null;
    nearestCustomerCandidate: { customerCode: string; customerType: string; customerName: string; distanceMeters: number } | null;
    reason: string;
  } {
    if (!coordinate) {
      return { status: "REVIEW", customerCode: null, distanceMeters: null, nearestCustomerCandidate: null, reason: "Koordinat video tidak tersedia atau tidak valid." };
    }
    const radius = Number(gpsAudit.parameters?.customerGeofenceM ?? 50);
    const matches = gpsAudit.customers
      .map((customer) => ({ customer, distance: this.haversineMeters(coordinate, customer) }))
      .sort((left, right) => left.distance - right.distance);
    const nearest = matches[0];
    if (!nearest) {
      return { status: "REVIEW", customerCode: null, distanceMeters: null, nearestCustomerCandidate: null, reason: "Customer Master tidak memiliki koordinat pelanggan." };
    }
    const candidate = {
      customerCode: nearest.customer.code,
      customerType: nearest.customer.type,
      customerName: nearest.customer.name,
      distanceMeters: Math.round(nearest.distance * 10) / 10,
    };
    if (nearest.distance > radius) {
      return {
        status: "FAIL",
        customerCode: null,
        distanceMeters: candidate.distanceMeters,
        nearestCustomerCandidate: candidate,
        reason: `Pelanggan terdekat hanya merupakan kandidat (${nearest.customer.code}) pada jarak ${nearest.distance.toFixed(1)} m; berada di luar geofence ${radius} m. Ini bukan customer match.`,
      };
    }
    const second = matches[1];
    if (second && second.distance <= radius && (second.distance - nearest.distance) < 5) {
      return {
        status: "REVIEW",
        customerCode: null,
        distanceMeters: candidate.distanceMeters,
        nearestCustomerCandidate: candidate,
        reason: `Ada lebih dari satu pelanggan di dalam geofence dengan selisih jarak kurang dari 5 m (${nearest.customer.code} dan ${second.customer.code}); kandidat belum dapat ditetapkan sebagai customer match.`,
      };
    }
    return {
      status: "PASS",
      customerCode: nearest.customer.code,
      distanceMeters: candidate.distanceMeters,
      nearestCustomerCandidate: candidate,
      reason: `Koordinat video berada di dalam radius ${radius} m dari ${nearest.customer.code}.`,
    };
  }

  private assessScopeCompatibility(
    gpsAudit: GpsAuditResult,
    videoValidation: VideoValidationBatchInput,
    videos: NonNullable<VideoValidationBatchInput["videos"]>,
  ): Record<string, any> & { canLink: boolean; reason: string } {
    const gpsDate = gpsAudit.summary?.date ?? null;
    const videoDates = [...new Set(videos
      .map((video) => this.localDate(video.recordingTimestamp ?? null, gpsAudit.summary?.timezone ?? "Asia/Jakarta"))
      .filter((value): value is string => Boolean(value)))].sort();
    const missingTimestampCount = videos.filter((video) => !this.localDate(video.recordingTimestamp ?? null, gpsAudit.summary?.timezone ?? "Asia/Jakarta")).length;
    const gpsLenId = String((gpsAudit.source as { lenId?: string | null } | undefined)?.lenId ?? "").trim();
    const videoLenId = String(videoValidation.lenId ?? "").trim();
    const dateStatus = !gpsDate || videoDates.length === 0
      ? "UNVERIFIED"
      : videoDates.some((date) => date !== gpsDate) || videoDates.length > 1
        ? "MISMATCH"
        : missingTimestampCount > 0
          ? "UNVERIFIED"
          : "MATCH";
    const lenStatus = !gpsLenId || !videoLenId
      ? "UNVERIFIED"
      : (gpsLenId.toLocaleLowerCase() === videoLenId.toLocaleLowerCase() ? "MATCH" : "MISMATCH");
    const blockers: string[] = [];
    const warnings: string[] = [];
    if (dateStatus === "MISMATCH") blockers.push(`Tanggal GPS (${gpsDate ?? "tidak diketahui"}) tidak sama dengan tanggal video (${videoDates.join(", ") || "tidak diketahui"}).`);
    if (dateStatus === "UNVERIFIED") blockers.push("Tanggal GPS atau timestamp rekaman video tidak cukup untuk memverifikasi satu hari audit yang sama.");
    if (lenStatus === "MISMATCH") blockers.push(`LEN ID GPS (${gpsLenId}) berbeda dengan LEN ID video (${videoLenId}).`);
    if (lenStatus === "UNVERIFIED") blockers.push("LEN ID belum terverifikasi pada kedua sumber. Isi LEN ID GPS saat menjalankan GPS Audit dan LEN ID yang sama saat mengunggah batch video.");
    const canLink = dateStatus === "MATCH" && lenStatus === "MATCH";
    const status = canLink ? "MATCH" : (dateStatus === "MISMATCH" || lenStatus === "MISMATCH" ? "MISMATCH" : "UNVERIFIED");
    const reason = canLink
      ? `Tanggal ${gpsDate} dan LEN ID ${gpsLenId} cocok antara GPS dan video.`
      : blockers.join(" ");
    if (missingTimestampCount > 0) warnings.push(`${missingTimestampCount} video tidak memiliki timestamp rekaman yang dapat diverifikasi.`);
    return {
      status,
      canLink,
      gpsDate,
      videoDates,
      missingTimestampCount,
      dateStatus,
      gpsLenId: gpsLenId || null,
      videoLenId: videoLenId || null,
      lenStatus,
      reason,
      blockers,
      warnings,
    };
  }

  private localDate(value: string | null, timeZone: string): string | null {
    if (!value) return null;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return null;
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    return year && month && day ? `${year}-${month}-${day}` : null;
  }

  private buildScopeBlockedVideo(
    video: NonNullable<VideoValidationBatchInput["videos"]>[number],
    reason: string,
  ): Record<string, any> {
    const simulated = video.review?.reviewer?.simulated === true || video.review?.reviewer?.provider === "mock";
    const findings = video.review?.findings ?? null;
    const reviewer = video.review?.reviewer ?? {};
    return {
      videoId: video.videoId ?? null,
      filename: video.filename ?? null,
      processingStatus: video.status ?? "UNKNOWN",
      recordingTimestamp: video.recordingTimestamp ?? null,
      coordinateSource: video.coordinateSource ?? null,
      coordinate: this.validCoordinate(video.coordinate) ? video.coordinate : null,
      coordinateQuality: { status: "NOT_EVALUATED", reason: "Scope GPS/video belum cocok; pemeriksaan koordinat ditahan." },
      locationCheck: { status: "REVIEW", reason, radiusMeters: null },
      customerMatch: {
        status: "REVIEW",
        customerCode: null,
        customerType: null,
        customerName: null,
        distanceMeters: null,
        nearestCustomerCandidate: null,
        reason: "Tidak dilakukan pencarian pelanggan karena identitas sumber audit belum cocok.",
      },
      gpsStopMatch: { status: "REVIEW", stopId: null, reason: "Stop GPS tidak dicari karena tanggal/LEN ID belum cocok." },
      visualChecks: {
        poster: { status: simulated ? "SIMULATED" : this.normalizedFindingStatus(findings?.poster?.status), finding: findings?.poster ?? null },
        human: { status: simulated ? "SIMULATED" : this.normalizedFindingStatus(findings?.human?.status), finding: findings?.human ?? null },
        shop: { status: simulated ? "SIMULATED" : this.normalizedFindingStatus(findings?.shop?.status), finding: findings?.shop ?? null },
        recommendation: simulated ? "SIMULATED" : video.review?.visualRecommendation ?? "REVIEW",
        reviewerProvider: reviewer.provider ?? "unknown",
        simulated,
      },
      finalStatus: "REVIEW",
      finalReason: "Pencocokan ditahan karena GPS dan video belum terverifikasi berasal dari tanggal dan LEN yang sama.",
      error: video.error ?? null,
    };
  }

  private matchGpsStop(
    customerCode: string | null,
    recordingTimestamp: string | null | undefined,
    stops: GpsAuditStop[],
    toleranceSeconds: number,
    videoEvidencePass: boolean,
    distanceMeters: number | null,
  ): Record<string, unknown> {
    if (!customerCode) {
      return { status: "REVIEW", source: null, stopId: null, reason: "Video belum berhasil dicocokkan dengan satu pelanggan." };
    }

    const timeMs = recordingTimestamp ? Date.parse(recordingTimestamp) : NaN;
    const toleranceMs = toleranceSeconds * 1000;
    const candidates = Number.isFinite(timeMs)
      ? stops
        .filter((stop) => stop.matchedCustomers?.some((customer) => customer.code === customerCode))
        .map((stop) => {
          const start = Date.parse(stop.startTime);
          const end = Date.parse(stop.endTime);
          const inside = timeMs >= start - toleranceMs && timeMs <= end + toleranceMs;
          const gap = timeMs < start ? start - timeMs : timeMs > end ? timeMs - end : 0;
          return { stop, inside, gap };
        })
        .filter((item) => item.inside)
        .sort((left, right) => left.gap - right.gap)
      : [];

    const matched = candidates[0];
    if (matched?.stop.stopCompliance === "TIME_EXCEEDED") {
      return {
        status: "REVIEW",
        source: "KMZ_STOP",
        stopId: matched.stop.stopId,
        gpsConfidence: matched.stop.gpsConfidence,
        stopCompliance: matched.stop.stopCompliance,
        customerCode,
        durationSeconds: matched.stop.durationSeconds,
        allowedDurationMinutes: matched.stop.allowedDurationMinutes,
        reason: `Durasi kunjungan terukur ${matched.stop.durationDisplay} dan melebihi batas ${matched.stop.allowedDurationMinutes ?? "yang berlaku"} menit. Perlu investigasi manual.`,
      };
    }
    if (matched?.stop.stopCompliance === "REVIEW_MIXED_CUSTOMER_TYPES") {
      return {
        status: "REVIEW",
        source: "KMZ_STOP",
        stopId: matched.stop.stopId,
        gpsConfidence: matched.stop.gpsConfidence,
        stopCompliance: matched.stop.stopCompliance,
        customerCode,
        reason: "Stop KMZ berada pada cluster pelanggan dengan batas durasi berbeda; durasi maksimal belum dapat ditentukan secara pasti.",
      };
    }
    if (matched && matched.stop.gpsConfidence !== "LOW") {
      return {
        status: "PASS",
        source: "KMZ_STOP",
        stopId: matched.stop.stopId,
        gpsConfidence: matched.stop.gpsConfidence,
        stopCompliance: matched.stop.stopCompliance,
        durationSeconds: matched.stop.durationSeconds,
        allowedDurationMinutes: matched.stop.allowedDurationMinutes,
        customerCode,
        reason: `Video cocok dengan ${matched.stop.stopId} pada stop GPS pelanggan ${customerCode}; durasi tidak melebihi batas kunjungan.`,
      };
    }

    // User policy: if visual evidence and Customer Match pass, missing KMZ
    // duration is not a reason to send the visit to manual investigation.
    // A measured TIME_EXCEEDED stop above is the explicit exception.
    if (videoEvidencePass) {
      return {
        status: "PASS",
        source: "VIDEO_LOCATION",
        stopId: null,
        gpsConfidence: matched?.stop.gpsConfidence ?? null,
        stopCompliance: matched?.stop.stopCompliance ?? "DURATION_NOT_AVAILABLE",
        durationSeconds: matched?.stop.durationSeconds ?? null,
        allowedDurationMinutes: matched?.stop.allowedDurationMinutes ?? null,
        customerCode,
        distanceMeters,
        reason: matched
          ? `Video lolos pemeriksaan visual dan Customer Match ${customerCode}. Data stop KMZ tidak cukup kuat untuk mengukur durasi, tetapi tidak ada bukti pelanggaran batas maksimal.`
          : `Video lolos pemeriksaan visual dan Customer Match ${customerCode}. Durasi KMZ tidak tersedia; sesuai kebijakan, tidak ada bukti pelanggaran sehingga kunjungan Auto Pass.`,
      };
    }

    if (matched?.stop.gpsConfidence === "LOW") {
      return {
        status: "REVIEW",
        source: "KMZ_STOP",
        stopId: matched.stop.stopId,
        gpsConfidence: matched.stop.gpsConfidence,
        stopCompliance: matched.stop.stopCompliance,
        customerCode,
        reason: "Stop GPS cocok dari sisi waktu dan pelanggan, tetapi kualitas GPS rendah sehingga perlu pemeriksaan.",
      };
    }
    return {
      status: "REVIEW",
      source: null,
      stopId: null,
      customerCode,
      reason: `Belum ada bukti video lengkap yang memenuhi syarat Auto Pass untuk pelanggan ${customerCode}.`,
    };
  }

  private evaluateCoordinateQuality(
    coordinateSource: string | null,
    quality: Record<string, unknown> | null,
  ): { status: "PASS" | "REVIEW"; outlierCount: number | null; consistencyStatus: string | null; reason: string } {
    if (coordinateSource !== "VIDEO_OVERLAY_OCR") {
      return {
        status: "PASS",
        outlierCount: null,
        consistencyStatus: "NOT_APPLICABLE",
        reason: "Koordinat bukan berasal dari OCR overlay, atau sumbernya menggunakan metadata GPS.",
      };
    }
    if (!quality) {
      return {
        status: "REVIEW",
        outlierCount: null,
        consistencyStatus: null,
        reason: "Kualitas koordinat OCR tidak tersedia; jumlah observasi dan outlier belum dapat diverifikasi.",
      };
    }
    const outlierCount = Number.isFinite(Number(quality.outlierCount)) ? Number(quality.outlierCount) : null;
    const consistencyStatus = typeof quality.consistencyStatus === "string" ? quality.consistencyStatus : null;
    const inlierCount = Number.isFinite(Number(quality.inlierCount)) ? Number(quality.inlierCount) : null;
    const maxDeviation = Number.isFinite(Number(quality.maxObservedDeviationM)) ? Number(quality.maxObservedDeviationM) : null;
    const hasOutlier = (outlierCount ?? 0) > 0 || consistencyStatus === "CONSISTENT_WITH_OUTLIERS";
    const insufficientObservations = (inlierCount ?? 0) < 3;
    const excessiveDeviation = maxDeviation !== null && maxDeviation > 75;
    const status = hasOutlier || insufficientObservations || excessiveDeviation || consistencyStatus !== "CONSISTENT"
      ? "REVIEW"
      : "PASS";
    const reasons: string[] = [];
    if (hasOutlier) reasons.push(`terdapat ${outlierCount ?? "beberapa"} observasi outlier`);
    if (insufficientObservations) reasons.push("kurang dari tiga koordinat inlier");
    if (excessiveDeviation) reasons.push(`deviasi observasi maksimum ${maxDeviation?.toFixed(1)} m`);
    if (!consistencyStatus) reasons.push("status konsistensi tidak tersedia");
    else if (consistencyStatus !== "CONSISTENT" && !hasOutlier) reasons.push(`status konsistensi ${consistencyStatus}`);
    return {
      status,
      outlierCount,
      consistencyStatus,
      reason: status === "PASS"
        ? "Observasi koordinat OCR konsisten dan memiliki minimal tiga inlier."
        : `Koordinat OCR perlu ditinjau: ${reasons.join(", ") || "kualitas observasi belum memenuhi kriteria"}.`,
    };
  }

  private validateGpsAudit(value: unknown): GpsAuditResult {
    if (!value || typeof value !== "object") throw new BadRequestException("gpsAudit harus diisi dengan hasil GPS Audit.");
    const audit = value as GpsAuditResult;
    if (!Array.isArray(audit.customers) || !Array.isArray(audit.stops) || !audit.parameters) {
      throw new BadRequestException("gpsAudit tidak memiliki customers, stops, atau parameters yang diperlukan.");
    }
    return audit;
  }

  private validateVideoValidation(value: unknown): VideoValidationBatchInput & { videos: NonNullable<VideoValidationBatchInput["videos"]> } {
    if (!value || typeof value !== "object" || !Array.isArray((value as VideoValidationBatchInput).videos)) {
      throw new BadRequestException("videoValidation harus berisi array videos dari hasil Video Reviewer.");
    }
    return value as VideoValidationBatchInput & { videos: NonNullable<VideoValidationBatchInput["videos"]> };
  }

  private validateTolerance(value: number): number {
    if (!Number.isFinite(value) || value < 0 || value > 900) {
      throw new BadRequestException("timestampToleranceSeconds harus berada pada rentang 0–900 detik.");
    }
    return Math.floor(value);
  }

  private normalizedFindingStatus(value: unknown): CheckStatus {
    return value === "PASS" || value === "FAIL" || value === "REVIEW" ? value : "REVIEW";
  }

  private validCoordinate(value: unknown): value is { latitude: number; longitude: number } {
    if (!value || typeof value !== "object") return false;
    const coordinate = value as { latitude?: unknown; longitude?: unknown };
    return typeof coordinate.latitude === "number" && Number.isFinite(coordinate.latitude) && coordinate.latitude >= -90 && coordinate.latitude <= 90
      && typeof coordinate.longitude === "number" && Number.isFinite(coordinate.longitude) && coordinate.longitude >= -180 && coordinate.longitude <= 180;
  }

  private haversineMeters(
    left: { latitude: number; longitude: number },
    right: { latitude: number; longitude: number },
  ): number {
    const toRadians = (degrees: number) => degrees * Math.PI / 180;
    const latitudeDelta = toRadians(right.latitude - left.latitude);
    const longitudeDelta = toRadians(right.longitude - left.longitude);
    const a = Math.sin(latitudeDelta / 2) ** 2
      + Math.cos(toRadians(left.latitude)) * Math.cos(toRadians(right.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
    return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
}
