import { useEffect, useMemo, useState } from "react";
import { AuthenticatedVideo } from "./AuthenticatedVideo";
import type { GpsAuditResult, GpsAuditStop, GpsShortVisitCandidate } from "./lib/api";

type InvestigationFilter = "ALL" | "CUSTOMER" | "SHORT" | "OUTSIDE" | "VIDEO" | "FACTORY";
type CaseKind = "CUSTOMER_STOP" | "CUSTOMER_CLUSTER" | "OUTSIDE_STOP" | "SHORT_CANDIDATE" | "FACTORY" | "VIDEO_EVIDENCE";
type Coordinate = { latitude: number; longitude: number };
type CustomerMatch = { code: string; type: string; name: string; category?: string; distanceM?: number };

type InvestigationVideo = {
  videoId?: string;
  filename?: string;
  recordingTimestamp?: string | null;
  coordinate?: Coordinate | null;
  coordinateSource?: string | null;
  coordinateQuality?: Record<string, any> | null;
  durationSeconds?: number | null;
  finalStatus?: string | null;
  finalReason?: string | null;
  processingStatus?: string | null;
  aiReviewStatus?: string | null;
  processedAt?: string | null;
  reviewedAt?: string | null;
  visualChecks?: Record<string, any> | null;
  review?: Record<string, any> | null;
  customerMatch?: Record<string, any> | null;
  gpsStopMatch?: Record<string, any> | null;
  locationCheck?: Record<string, any> | null;
  [key: string]: any;
};

type VisitCase = {
  id: string;
  kind: CaseKind;
  title: string;
  subtitle: string;
  status: string;
  time: string | null;
  coordinate: Coordinate | null;
  stop?: GpsAuditStop;
  shortCandidate?: GpsShortVisitCandidate;
  customers: CustomerMatch[];
  nearestCustomer?: CustomerMatch | null;
  videos: InvestigationVideo[];
};

interface VisitInvestigationProps {
  gpsAudit: GpsAuditResult | null;
  finalAudit?: Record<string, any> | null;
  videoProcessing?: Record<string, any> | null;
  videoValidation?: Record<string, any> | null;
  videoBatchId?: string | null;
  onOpenMap?: () => void;
}

const AGENT_TYPES = new Set(["A", "S", "WS"]);

function formatCustomerId(code?: string | null, type?: string | null): string {
  return `${code ?? ""}${type ?? ""}`.trim() || "—";
}

function formatDateTime(value?: string | null): string {
  if (!value) return "Waktu tidak tersedia";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
}

function formatClock(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleTimeString("id-ID", {
    timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
}


function mapsUrl(point: Coordinate): string {
  return `https://www.google.com/maps?q=${point.latitude},${point.longitude}`;
}

function haversineMeters(a: Coordinate, b: Coordinate): number {
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const earthRadius = 6_371_000;
  const deltaLatitude = toRadians(b.latitude - a.latitude);
  const deltaLongitude = toRadians(b.longitude - a.longitude);
  const latitudeA = toRadians(a.latitude);
  const latitudeB = toRadians(b.latitude);
  const term = Math.sin(deltaLatitude / 2) ** 2
    + Math.cos(latitudeA) * Math.cos(latitudeB) * Math.sin(deltaLongitude / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(term), Math.sqrt(1 - term));
}

function numberDistance(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(1)} m` : "Tidak dihitung";
}

function statusClass(status?: string | null): string {
  if (["VALID", "PASS", "COMPLIANT", "COMPLETED"].includes(status ?? "")) return "green";
  if (["INVALID", "FAIL", "OUTSIDE_ZONE", "FAILED"].includes(status ?? "")) return "red";
  if (["GPS_MATCH_PENDING_VIDEO", "CUSTOMER_MATCH", "CUSTOMER_CLUSTER_MATCH", "REVIEW", "SIMULATED", "SHORT_VISIT_CANDIDATE"].includes(status ?? "")) return "amber";
  return "gray";
}

function statusLabel(status?: string | null): string {
  const labels: Record<string, string> = {
    GPS_MATCH_PENDING_VIDEO: "GPS MATCH · MENUNGGU VIDEO",
    CUSTOMER_MATCH: "CUSTOMER MATCH",
    CUSTOMER_CLUSTER_MATCH: "CUSTOMER CLUSTER",
    OUTSIDE_CUSTOMER_AREA: "DI LUAR AREA PELANGGAN",
    OUTSIDE_ZONE: "DI LUAR ZONA",
    SHORT_VISIT_CANDIDATE: "KANDIDAT KUNJUNGAN SINGKAT",
    NOT_VERIFIED: "BELUM TERVERIFIKASI",
    SIMULATED: "SIMULASI",
  };
  return labels[status ?? ""] ?? status ?? "BELUM DINILAI";
}

function visualFinding(video: InvestigationVideo, key: "poster" | "human" | "shop"): Record<string, any> | null {
  const direct = video.visualChecks?.[key];
  if (direct) return direct.finding ?? direct;
  const reviewFinding = video.review?.findings?.[key];
  return reviewFinding ?? null;
}


function toInvestigationVideo(
  source: Record<string, any>,
  processingRow?: Record<string, any>,
  validationRow?: Record<string, any>,
): InvestigationVideo {
  const review = source.review ?? validationRow?.review ?? processingRow?.aiReview?.review ?? processingRow?.aiReview ?? null;
  const processedAt = processingRow?.computerVision?.processedAt ?? processingRow?.processedAt ?? source.processedAt ?? null;
  const finalStatus = source.finalStatus ?? review?.visualRecommendation ?? null;
  return {
    ...source,
    videoId: source.videoId ?? validationRow?.videoId ?? processingRow?.videoId,
    filename: source.filename ?? validationRow?.filename ?? processingRow?.filename,
    recordingTimestamp: source.recordingTimestamp ?? validationRow?.recordingTimestamp ?? processingRow?.recordingTimestamp ?? null,
    coordinate: source.coordinate ?? validationRow?.coordinate ?? processingRow?.coordinate ?? null,
    coordinateSource: source.coordinateSource ?? validationRow?.coordinateSource ?? processingRow?.coordinateSource ?? null,
    coordinateQuality: source.coordinateQuality ?? validationRow?.coordinateQuality ?? null,
    durationSeconds: source.durationSeconds ?? validationRow?.durationSeconds ?? processingRow?.durationSeconds ?? null,
    processingStatus: source.processingStatus ?? processingRow?.status ?? validationRow?.status ?? null,
    aiReviewStatus: processingRow?.aiReviewStatus ?? validationRow?.status ?? null,
    processedAt,
    reviewedAt: review?.reviewer?.reviewedAt ?? source.reviewedAt ?? null,
    review,
    visualChecks: source.visualChecks ?? null,
    finalStatus,
    finalReason: source.finalReason ?? source.locationCheck?.reason ?? null,
    customerMatch: source.customerMatch ?? null,
    gpsStopMatch: source.gpsStopMatch ?? null,
    locationCheck: source.locationCheck ?? null,
  };
}

function Badge({ status }: { status: string }) {
  return <span className={`status-pill ${statusClass(status)}`}>{statusLabel(status)}</span>;
}

export function VisitInvestigation({ gpsAudit, finalAudit = null, videoProcessing = null, videoValidation = null, videoBatchId = null, onOpenMap }: VisitInvestigationProps) {
  const [filter, setFilter] = useState<InvestigationFilter>("ALL");
  const [search, setSearch] = useState("");
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);

  const scopeCanLink = finalAudit?.scopeCompatibility?.canLink === true && finalAudit?.scopeCompatibility?.status === "MATCH";
  const effectiveBatchId = videoBatchId
    ?? (typeof finalAudit?.source?.videoBatchId === "string" ? finalAudit.source.videoBatchId : null)
    ?? (typeof videoProcessing?.batchId === "string" ? videoProcessing.batchId : null)
    ?? (typeof videoValidation?.batchId === "string" ? videoValidation.batchId : null);

  const normalizedVideos = useMemo<InvestigationVideo[]>(() => {
    const finalRows = Array.isArray(finalAudit?.videos) ? finalAudit.videos as Record<string, any>[] : [];
    const validationRows = Array.isArray(videoValidation?.videos) ? videoValidation.videos as Record<string, any>[] : [];
    const processingRows = Array.isArray(videoProcessing?.videos) ? videoProcessing.videos as Record<string, any>[] : [];
    const baseRows = finalRows.length ? finalRows : validationRows.length ? validationRows : processingRows;
    const validationById = new Map(validationRows.map((item) => [String(item.videoId ?? ""), item]));
    const processingById = new Map(processingRows.map((item) => [String(item.videoId ?? ""), item]));
    return baseRows.map((item) => {
      const id = String(item.videoId ?? "");
      return toInvestigationVideo(item, processingById.get(id), validationById.get(id));
    });
  }, [finalAudit, videoProcessing, videoValidation]);

  const cases = useMemo<VisitCase[]>(() => {
    if (!gpsAudit) return normalizedVideos.map((video) => ({
      id: `video:${video.videoId ?? video.filename}`,
      kind: "VIDEO_EVIDENCE",
      title: video.filename ?? video.videoId ?? "Video kunjungan",
      subtitle: `${formatDateTime(video.recordingTimestamp)} · Lokasi video berdiri sendiri`,
      status: video.finalStatus ?? video.aiReviewStatus ?? "PENDING",
      time: video.recordingTimestamp ?? null,
      coordinate: video.coordinate ?? null,
      customers: [],
      videos: [video],
    }));

    const assignedVideoIds = new Set<string>();
    const result: VisitCase[] = [];
    const canUseStopVideoLinks = scopeCanLink;

    for (const stop of gpsAudit.stops) {
      const classification = stop.locationClassification;
      // Only outside-customer stops and measured duration violations require
      // investigation. Compliant customer stops/clusters are treated as valid.
      if (classification !== "FACTORY"
        && classification !== "OUTSIDE_CUSTOMER_AREA"
        && stop.stopCompliance !== "TIME_EXCEEDED") continue;
      const linkedVideos = canUseStopVideoLinks
        ? normalizedVideos.filter((video) => video.gpsStopMatch?.status === "PASS" && video.gpsStopMatch?.stopId === stop.stopId)
        : [];
      linkedVideos.forEach((video) => { if (video.videoId) assignedVideoIds.add(video.videoId); });
      const customers = stop.matchedCustomers ?? [];
      let kind: CaseKind = "OUTSIDE_STOP";
      let status = stop.visitValidity || stop.stopCompliance;
      let title = `${stop.stopId} · ${stop.locationLabel}`;
      if (classification === "FACTORY") {
        kind = "FACTORY";
        status = "EXEMPT_FACTORY";
        title = `${stop.stopId} · Aktivitas pabrik`;
      } else if (classification === "CUSTOMER_CLUSTER_MATCH") {
        kind = "CUSTOMER_CLUSTER";
        status = stop.stopCompliance === "TIME_EXCEEDED" ? "TIME_EXCEEDED" : "COMPLIANT";
        title = `${stop.stopId} · Cluster pelanggan (${customers.length})`;
      } else if (classification === "CUSTOMER_MATCH") {
        kind = "CUSTOMER_STOP";
        status = stop.stopCompliance === "TIME_EXCEEDED" ? "TIME_EXCEEDED" : "COMPLIANT";
        const matched = customers[0] ?? stop.nearestCustomer;
        title = matched ? `${formatCustomerId(matched.code, matched.type)} · ${matched.name}` : `${stop.stopId} · Customer Match`;
      } else {
        kind = "OUTSIDE_STOP";
        status = stop.stopCompliance || "OUTSIDE_ZONE";
        title = `${stop.stopId} · Di luar area pelanggan`;
      }
      const subtitle = `${formatClock(stop.startTime)}–${formatClock(stop.endTime)} · ${stop.durationDisplay} · ${stop.gpsConfidence} GPS`;
      result.push({
        id: `stop:${stop.stopId}`,
        kind,
        title,
        subtitle,
        status,
        time: stop.startTime,
        coordinate: stop.center,
        stop,
        customers,
        nearestCustomer: stop.nearestCustomer,
        videos: linkedVideos,
      });
    }

    for (const candidate of gpsAudit.shortVisitCandidates) {
      result.push({
        id: `short:${candidate.candidateId}`,
        kind: "SHORT_CANDIDATE",
        title: `${candidate.candidateId} · Kandidat kunjungan singkat`,
        subtitle: `${formatClock(candidate.startTime)}–${formatClock(candidate.endTime)} · ${candidate.durationDisplay}`,
        status: "SHORT_VISIT_CANDIDATE",
        time: candidate.startTime,
        coordinate: candidate.center,
        shortCandidate: candidate,
        customers: candidate.matchedCustomers ?? [],
        nearestCustomer: candidate.nearestCustomer,
        videos: [],
      });
    }

    for (const video of normalizedVideos) {
      if (video.videoId && assignedVideoIds.has(video.videoId)) continue;
      const matchedCustomer = scopeCanLink && video.customerMatch?.status === "PASS"
        ? gpsAudit.customers.find((customer) => customer.code === video.customerMatch?.customerCode)
        : null;
      result.push({
        id: `video:${video.videoId ?? video.filename}`,
        kind: "VIDEO_EVIDENCE",
        title: matchedCustomer ? `${formatCustomerId(matchedCustomer.code, matchedCustomer.type)} · ${matchedCustomer.name}` : (video.filename ?? video.videoId ?? "Video kunjungan"),
        subtitle: `${formatDateTime(video.recordingTimestamp)} · ${matchedCustomer ? "Video match ke pelanggan, GPS Stop belum tertaut" : "Bukti video tidak ditautkan ke GPS stop"}`,
        status: video.finalStatus ?? (video.aiReviewStatus === "COMPLETED" ? "REVIEW" : video.aiReviewStatus ?? "PENDING"),
        time: video.recordingTimestamp ?? null,
        coordinate: video.coordinate ?? null,
        customers: matchedCustomer ? [{ code: matchedCustomer.code, type: matchedCustomer.type, name: matchedCustomer.name, category: AGENT_TYPES.has(matchedCustomer.type.toUpperCase()) ? "AGENT" : "STORE", distanceM: Number(video.customerMatch?.distanceMeters) }] : [],
        videos: [video],
      });
    }

    return result.sort((a, b) => {
      const left = a.time ? new Date(a.time).getTime() : Number.POSITIVE_INFINITY;
      const right = b.time ? new Date(b.time).getTime() : Number.POSITIVE_INFINITY;
      return left - right;
    });
  }, [gpsAudit, normalizedVideos, scopeCanLink]);

  const filteredCases = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("id-ID");
    return cases.filter((item) => {
      const filterMatch = filter === "ALL"
        || (filter === "CUSTOMER" && (item.kind === "CUSTOMER_STOP" || item.kind === "CUSTOMER_CLUSTER"))
        || (filter === "SHORT" && item.kind === "SHORT_CANDIDATE")
        || (filter === "OUTSIDE" && item.kind === "OUTSIDE_STOP")
        || (filter === "VIDEO" && item.kind === "VIDEO_EVIDENCE")
        || (filter === "FACTORY" && item.kind === "FACTORY");
      if (!filterMatch) return false;
      if (!query) return true;
      const customerText = item.customers.map((customer) => `${formatCustomerId(customer.code, customer.type)} ${customer.name}`).join(" ");
      const videoText = item.videos.map((video) => `${video.videoId ?? ""} ${video.filename ?? ""}`).join(" ");
      const nearestText = item.nearestCustomer ? `${formatCustomerId(item.nearestCustomer.code, item.nearestCustomer.type)} ${item.nearestCustomer.name}` : "";
      return `${item.title} ${item.subtitle} ${item.id} ${item.stop?.stopId ?? ""} ${customerText} ${videoText} ${nearestText}`.toLocaleLowerCase("id-ID").includes(query);
    });
  }, [cases, filter, search]);

  useEffect(() => {
    if (!filteredCases.length) {
      setSelectedCaseId(null);
      return;
    }
    if (!selectedCaseId || !filteredCases.some((item) => item.id === selectedCaseId)) {
      setSelectedCaseId(filteredCases[0].id);
    }
  }, [filteredCases, selectedCaseId]);

  const selectedCase = filteredCases.find((item) => item.id === selectedCaseId) ?? null;
  const customerByCode = useMemo(() => new Map((gpsAudit?.customers ?? []).map((customer) => [customer.code, customer])), [gpsAudit]);
  const customerForVideo = (video: InvestigationVideo) => {
    if (!scopeCanLink || video.customerMatch?.status !== "PASS") return null;
    const code = String(video.customerMatch?.customerCode ?? "");
    return customerByCode.get(code) ?? null;
  };

  const timelineItems = useMemo(() => {
    if (!selectedCase) return [] as Array<{ id: string; time: string | null; title: string; detail: string; status: string }>;
    const items: Array<{ id: string; time: string | null; title: string; detail: string; status: string }> = [];
    const stop = selectedCase.stop;
    if (stop) {
      items.push({ id: `${stop.stopId}:gps`, time: stop.startTime, title: "GPS Stop terdeteksi", detail: `Berhenti selama ${stop.durationDisplay}. ${stop.locationLabel}. Confidence GPS ${stop.gpsConfidence}.`, status: stop.stopCompliance });
    }
    if (selectedCase.shortCandidate) {
      items.push({ id: `${selectedCase.shortCandidate.candidateId}:short`, time: selectedCase.shortCandidate.startTime, title: "Short Visit Candidate terdeteksi", detail: `Aktivitas singkat selama ${selectedCase.shortCandidate.durationDisplay}; belum memenuhi ambang Main Stop.`, status: "SHORT_VISIT_CANDIDATE" });
    }
    for (const video of selectedCase.videos) {
      items.push({ id: `${video.videoId}:recorded`, time: video.recordingTimestamp ?? null, title: "Video kunjungan direkam", detail: `${video.filename ?? video.videoId ?? "Video"} · Sumber koordinat: ${video.coordinateSource ?? "Tidak tersedia"}.`, status: video.processingStatus ?? "COMPLETED" });
      if (video.processedAt) items.push({ id: `${video.videoId}:processed`, time: video.processedAt, title: "Video Processing & Computer Vision selesai", detail: "Metadata, koordinat, frame, dan sinyal Computer Vision diproses.", status: "COMPLETED" });
      if (video.reviewedAt) items.push({ id: `${video.videoId}:review`, time: video.reviewedAt, title: "AI Evidence Review selesai", detail: video.review?.reviewer?.simulated ? "Reviewer berjalan dalam mode simulasi; tidak ada penilaian visual independen." : `Rekomendasi visual: ${video.review?.visualRecommendation ?? "tersedia"}.`, status: video.review?.reviewer?.simulated ? "SIMULATED" : video.review?.visualRecommendation ?? "COMPLETED" });
      else if (video.review || video.visualChecks) items.push({ id: `${video.videoId}:review`, time: null, title: "AI Evidence Review tersedia", detail: "Hasil review tersedia, tetapi timestamp reviewer tidak dicantumkan.", status: video.review?.reviewer?.simulated ? "SIMULATED" : "REVIEW" });
    }
    if (finalAudit?.generatedAt && selectedCase.videos.length) {
      items.push({ id: "final-audit", time: finalAudit.generatedAt, title: "Final Audit dihasilkan", detail: `Keputusan audit: ${finalAudit.decision ?? "REVIEW"}.`, status: finalAudit.decision ?? "REVIEW" });
    }
    return items.sort((a, b) => {
      if (!a.time) return 1;
      if (!b.time) return -1;
      return new Date(a.time).getTime() - new Date(b.time).getTime();
    });
  }, [selectedCase, finalAudit]);

  if (!gpsAudit && normalizedVideos.length === 0) {
    return <div className="section-card empty-state"><div className="empty-icon">◎</div><h2>Belum ada data investigasi</h2><p>Jalankan GPS Audit atau buka audit terdahulu yang memiliki video evidence untuk melihat kronologi kunjungan.</p></div>;
  }

  const customerStopCount = cases.filter((item) => item.kind === "CUSTOMER_STOP" || item.kind === "CUSTOMER_CLUSTER").length;
  const shortCount = cases.filter((item) => item.kind === "SHORT_CANDIDATE").length;
  const outsideCount = cases.filter((item) => item.kind === "OUTSIDE_STOP").length;
  const factoryCount = cases.filter((item) => item.kind === "FACTORY").length;
  const linkedVideoCount = cases.filter((item) => item.kind !== "VIDEO_EVIDENCE").reduce((total, item) => total + item.videos.length, 0);
  const scopeMismatch = Boolean(finalAudit && !scopeCanLink);

  const filterOptions: Array<{ id: InvestigationFilter; label: string; count: number }> = [
    { id: "ALL", label: "Semua aktivitas", count: cases.length },
    { id: "CUSTOMER", label: "Customer stop", count: customerStopCount },
    { id: "SHORT", label: "Short candidate", count: shortCount },
    { id: "OUTSIDE", label: "Di luar area", count: outsideCount },
    { id: "VIDEO", label: "Video evidence", count: cases.filter((item) => item.kind === "VIDEO_EVIDENCE").length },
    { id: "FACTORY", label: "Pabrik", count: factoryCount },
  ];

  return (
    <div className="visit-investigation-page">
      <div className="visit-investigation-intro">
        <div>
          <p className="eyebrow">VISIT EVIDENCE WORKSPACE</p>
          <h2>Investigasi aktivitas kunjungan</h2>
          <p className="muted">Telusuri GPS stop, kandidat kunjungan singkat, lokasi aktual video, dan hasil pemeriksaan dalam satu tampilan.</p>
        </div>
        <div className="visit-intro-actions">
          {finalAudit && <Badge status={finalAudit.decision ?? "REVIEW"} />}
          {onOpenMap && <button type="button" className="button secondary small" onClick={onOpenMap}>Buka Map Viewer →</button>}
        </div>
      </div>

      <div className="visit-investigation-stats">
        <div className="section-card visit-stat-card"><span>Customer stop / cluster</span><strong>{customerStopCount}</strong><small>Berada dalam geofence pelanggan</small></div>
        <div className="section-card visit-stat-card"><span>Short candidates</span><strong>{shortCount}</strong><small>Aktivitas di bawah ambang Main Stop</small></div>
        <div className="section-card visit-stat-card"><span>Outside area</span><strong>{outsideCount}</strong><small>Stop tidak cocok ke geofence pelanggan</small></div>
        <div className="section-card visit-stat-card"><span>Video evidence</span><strong>{normalizedVideos.length}</strong><small>{linkedVideoCount} terhubung ke GPS stop secara eksplisit</small></div>
      </div>

      {finalAudit && scopeMismatch && <div className="visit-integrity-notice"><strong>GPS dan video belum boleh digabungkan.</strong><span>{finalAudit.scopeCompatibility?.reason ?? "Kesamaan tanggal dan ID audit belum terverifikasi."} Video ditampilkan sebagai evidence terpisah; tidak dilekatkan ke pelanggan atau GPS stop.</span></div>}
      {finalAudit?.mode === "SIMULATION" && <div className="visit-simulation-notice"><strong>Mock Reviewer · Simulation only</strong><span>Finding visual poster, manusia, dan toko masih berstatus simulasi/REVIEW. Halaman ini tidak mengubah hasil simulasi menjadi keputusan valid.</span></div>}

      <div className="visit-investigation-toolbar section-card">
        <label className="visit-search"><span aria-hidden="true">⌕</span><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Cari kode pelanggan, nama, stop ID, video, atau lokasi..." /></label>
        <span className="visit-result-count">{filteredCases.length} aktivitas</span>
      </div>

      <div className="visit-filter-row" role="tablist" aria-label="Filter aktivitas investigasi">
        {filterOptions.map((option) => <button key={option.id} type="button" role="tab" aria-selected={filter === option.id} className={filter === option.id ? "active" : ""} onClick={() => setFilter(option.id)}>{option.label}<span>{option.count}</span></button>)}
      </div>

      <div className="visit-investigation-layout">
        <section className="section-card visit-case-list-panel">
          <div className="visit-panel-heading"><div><h3>Daftar aktivitas</h3><p>Pilih aktivitas untuk melihat detail dan buktinya.</p></div></div>
          <div className="visit-case-list">
            {filteredCases.length ? filteredCases.map((item) => (
              <button key={item.id} type="button" className={`visit-case-card ${selectedCaseId === item.id ? "selected" : ""}`} onClick={() => setSelectedCaseId(item.id)}>
                <span className={`visit-case-symbol ${item.kind.toLowerCase()}`}>{item.kind === "VIDEO_EVIDENCE" ? "▶" : item.kind === "SHORT_CANDIDATE" ? "⌁" : item.kind === "FACTORY" ? "⌂" : item.kind === "OUTSIDE_STOP" ? "!" : "⌖"}</span>
                <span className="visit-case-copy"><strong>{item.title}</strong><small>{item.subtitle}</small><em>{item.videos.length ? `${item.videos.length} video tertaut` : item.kind === "VIDEO_EVIDENCE" ? "Video mandiri" : item.kind === "SHORT_CANDIDATE" ? `${item.customers.length} kandidat pelanggan` : "Belum ada video tertaut"}</em></span>
                <span className="visit-case-status"><Badge status={item.status}/></span>
              </button>
            )) : <div className="visit-list-empty">Tidak ada aktivitas yang cocok dengan filter atau pencarian.</div>}
          </div>
        </section>

        <section className="visit-case-detail">
          {!selectedCase ? <div className="section-card empty-state"><h3>Tidak ada aktivitas dipilih</h3><p>Pilih item dari daftar aktivitas.</p></div> : (
            <>
              <div className="section-card visit-detail-header">
                <div><p className="eyebrow">{selectedCase.kind.replaceAll("_", " ")}</p><h3>{selectedCase.title}</h3><p>{selectedCase.subtitle}</p></div>
                <Badge status={selectedCase.status}/>
              </div>

              <div className="section-card visit-detail-section">
                <div className="visit-section-title"><div><h3>Timeline bukti</h3><p>Kronologi berdasarkan timestamp yang benar-benar tersedia.</p></div><span>{timelineItems.length} event</span></div>
                {timelineItems.length ? <div className="visit-timeline">{timelineItems.map((item) => <div className="visit-timeline-item" key={item.id}><span className={`visit-timeline-marker ${statusClass(item.status)}`}/><div className="visit-timeline-content"><div><strong>{item.title}</strong><Badge status={item.status}/></div><p>{item.detail}</p><small>{formatDateTime(item.time)}</small></div></div>)}</div> : <div className="visit-empty-note">Belum ada timestamp yang cukup untuk membentuk timeline.</div>}
              </div>

              <div className="section-card visit-detail-section">
                <div className="visit-section-title"><div><h3>Lokasi & pencocokan</h3><p>Pisahkan koordinat resmi, titik GPS stop, dan lokasi aktual video.</p></div></div>
                <div className="visit-location-grid">
                  {selectedCase.customers.length > 0 ? selectedCase.customers.map((match) => {
                    const customer = customerByCode.get(match.code);
                    const customerLocationLabel = selectedCase.kind === "SHORT_CANDIDATE"
                      ? "Kandidat pelanggan terdekat"
                      : selectedCase.kind === "CUSTOMER_CLUSTER"
                        ? "Pelanggan dalam cluster · kandidat area"
                        : "Customer Location";
                    return <div className="visit-location-card" key={match.code}>
                      <span>{customerLocationLabel}</span><strong>{formatCustomerId(match.code, match.type)} · {match.name}</strong>
                      {customer ? <><code>{customer.latitude.toFixed(7)}, {customer.longitude.toFixed(7)}</code><small>Jarak GPS stop/kandidat ke pelanggan: {numberDistance(match.distanceM)}</small><a href={mapsUrl(customer)} target="_blank" rel="noreferrer">Google Maps ↗</a></> : <small>Koordinat Customer Master tidak tersedia pada artifact audit.</small>}
                    </div>;
                  }) : selectedCase.nearestCustomer ? <div className="visit-location-card warning"><span>Kandidat pelanggan terdekat · bukan customer match</span><strong>{formatCustomerId(selectedCase.nearestCustomer.code, selectedCase.nearestCustomer.type)} · {selectedCase.nearestCustomer.name}</strong><small>Jarak dari stop: {numberDistance(selectedCase.nearestCustomer.distanceM)}</small><small>Pelanggan ini tidak dinyatakan dikunjungi karena berada di luar geofence.</small></div> : null}
                  {selectedCase.coordinate && <div className="visit-location-card gps"><span>{selectedCase.kind === "VIDEO_EVIDENCE" ? "Actual Visit Location" : "GPS Stop Location"}</span><strong>{selectedCase.kind === "VIDEO_EVIDENCE" ? "Koordinat aktual video" : selectedCase.stop?.stopId ?? selectedCase.shortCandidate?.candidateId ?? "Lokasi aktivitas"}</strong><code>{selectedCase.coordinate.latitude.toFixed(7)}, {selectedCase.coordinate.longitude.toFixed(7)}</code><small>{selectedCase.stop ? `${selectedCase.stop.durationDisplay} · ${selectedCase.stop.sampleCount} sampel GPS` : selectedCase.shortCandidate ? `${selectedCase.shortCandidate.durationDisplay} · ${selectedCase.shortCandidate.sampleCount} sampel GPS` : "Koordinat sumber video"}</small><a href={mapsUrl(selectedCase.coordinate)} target="_blank" rel="noreferrer">Google Maps ↗</a></div>}
                  {selectedCase.videos.filter((video) => video.coordinate).map((video) => {
                    const distanceFromStop = selectedCase.stop && video.coordinate && scopeCanLink && video.gpsStopMatch?.status === "PASS" && video.gpsStopMatch?.stopId === selectedCase.stop.stopId
                      ? haversineMeters(selectedCase.stop.center, video.coordinate)
                      : null;
                    const customerDistance = scopeCanLink && video.customerMatch?.status === "PASS" && typeof video.customerMatch?.distanceMeters === "number"
                      ? video.customerMatch.distanceMeters as number
                      : null;
                    return <div className="visit-location-card video" key={`video-location:${video.videoId}`}>
                      <span>Actual Visit Location · {video.videoId ?? "Video"}</span>
                      <strong>{video.filename ?? video.videoId ?? "Koordinat video"}</strong>
                      <code>{video.coordinate!.latitude.toFixed(7)}, {video.coordinate!.longitude.toFixed(7)}</code>
                      <small>Sumber: {video.coordinateSource ?? "Tidak diketahui"}</small>
                      {distanceFromStop != null && <small>Jarak dari GPS stop: {distanceFromStop.toFixed(1)} meter</small>}
                      {customerDistance != null && <small>Jarak ke customer match: {customerDistance.toFixed(1)} meter</small>}
                      {!scopeCanLink && <small>Perbandingan ke GPS/customer ditahan karena scope belum cocok.</small>}
                      <a href={mapsUrl(video.coordinate!)} target="_blank" rel="noreferrer">Google Maps ↗</a>
                    </div>;
                  })}
                </div>
                {selectedCase.kind === "CUSTOMER_CLUSTER" && <div className="visit-cluster-note">Stop ini berada di area beberapa pelanggan yang berdekatan. Daftar di atas adalah kandidat di dalam radius; satu GPS stop tidak membuktikan seluruh pelanggan dalam cluster telah dikunjungi.</div>}
                {selectedCase.kind === "SHORT_CANDIDATE" && <div className="visit-cluster-note">Kandidat ini berdurasi di bawah 3 menit. Ini merupakan indikasi aktivitas singkat, bukan bukti kunjungan valid. Cocokkan dengan bukti video dan kronologi sebelum mengambil keputusan.</div>}
                {selectedCase.kind === "OUTSIDE_STOP" && <div className="visit-cluster-note warning">Stop ini tidak berada di dalam geofence pelanggan. Periksa konteks aktivitas dan video terkait; kedekatan ke pelanggan terdekat tidak otomatis menjadi customer match.</div>}
                {selectedCase.stop && <><div className="visit-detail-metrics"><div><span>GPS confidence</span><strong>{selectedCase.stop.gpsConfidence}</strong></div><div><span>Kualitas jeda sampel</span><strong>{selectedCase.stop.maxSampleGapSeconds} detik</strong></div><div><span>Kepatuhan stop</span><strong>{selectedCase.stop.stopCompliance.replaceAll("_", " ")}</strong></div><div><span>Batas durasi total</span><strong>{selectedCase.stop.allowedDurationMinutes == null ? "Tidak berlaku" : `${selectedCase.stop.allowedDurationMinutes} menit`}</strong></div></div>{(selectedCase.stop.durationBreakdown?.length ?? 0) > 1 && <div className="visit-cluster-note"><strong>Perhitungan batas cluster:</strong> {selectedCase.stop.durationBreakdown!.map((item) => `${item.customerCode} (${item.category === "AGENT" ? "Agen" : "Toko"} ${item.allowedMinutes} menit)`).join(" + ")} = <strong>{selectedCase.stop.allowedDurationMinutes} menit</strong>.</div>}</>}
              </div>

              <div className="section-card visit-detail-section">
                <div className="visit-section-title"><div><h3>Video evidence</h3><p>Putar video asli dan lihat ringkasan pemeriksaan visual.</p></div><span>{selectedCase.videos.length} video</span></div>
                {selectedCase.videos.length ? <div className="visit-video-list">{selectedCase.videos.map((video) => {
                  const videoCustomer = customerForVideo(video);
                  const streamUrl = effectiveBatchId && video.videoId
                    ? `/api/videos/batches/${encodeURIComponent(effectiveBatchId)}/videos/${encodeURIComponent(video.videoId)}/stream`
                    : null;
                  const poster = visualFinding(video, "poster");
                  const human = visualFinding(video, "human");
                  const shop = visualFinding(video, "shop");
                  const evidenceFrames = [...new Set([...(poster?.evidenceFrames ?? []), ...(human?.evidenceFrames ?? []), ...(shop?.evidenceFrames ?? [])])];
                  return <article className="visit-video-card" key={video.videoId ?? video.filename}>
                    <div className="visit-video-heading"><div><strong>{video.filename ?? video.videoId ?? "Video kunjungan"}</strong><small>{video.videoId} · {formatDateTime(video.recordingTimestamp)}</small></div><Badge status={video.finalStatus ?? video.aiReviewStatus ?? "REVIEW"}/></div>
                    {streamUrl ? <AuthenticatedVideo className="visit-video-player" playsInline preload="metadata" src={streamUrl} /> : <div className="visit-empty-note">URL streaming video belum tersedia. Video Batch ID atau Video ID belum ditemukan.</div>}
                    <div className="visit-video-facts">
                      <div><span>Sumber koordinat</span><strong>{video.coordinateSource ?? "Tidak tersedia"}</strong></div>
                      <div><span>Kualitas koordinat</span><strong>{video.coordinateQuality?.status ?? "Belum dievaluasi"}</strong></div>
                      <div><span>Customer match</span><strong>{video.customerMatch?.customerCode && scopeCanLink ? `${formatCustomerId(video.customerMatch.customerCode, video.customerMatch.customerType)}${videoCustomer?.name ? ` · ${videoCustomer.name}` : video.customerMatch?.customerName ? ` · ${video.customerMatch.customerName}` : ""}` : "Tidak dihubungkan"}</strong></div>
                      <div><span>GPS stop match</span><strong>{video.gpsStopMatch?.status === "PASS" && scopeCanLink ? (video.gpsStopMatch.stopId ?? (video.gpsStopMatch.source === "VIDEO_LOCATION" ? "Video Location" : "PASS")) : "Tidak match"}</strong></div>
                    </div>
                    <div className="visit-visual-findings">
                      {[{ label: "Poster", value: poster }, { label: "Manusia", value: human }, { label: "Konteks toko", value: shop }].map((finding) => <div key={finding.label}><span>{finding.label}</span><Badge status={finding.value?.status ?? "NOT_AVAILABLE"}/>{typeof finding.value?.confidence === "number" && !video.review?.reviewer?.simulated && <small title="Estimasi keyakinan model, bukan probabilitas akurasi terkalibrasi">Confidence: {(Math.max(0, Math.min(1, finding.value.confidence)) * 100).toFixed(0)}%</small>}</div>)}
                    </div>
                    {evidenceFrames.length > 0 && <div className="visit-frame-list"><span>Referensi frame bukti</span>{evidenceFrames.map((frame: string) => <code key={frame}>{frame}</code>)}</div>}
                    {video.review?.reviewer?.simulated && <div className="visit-cluster-note">SIMULATED: Mock Reviewer tidak melihat frame secara mandiri. Finding visual tetap REVIEW dan bukan keputusan validasi gambar.</div>}
                    {(video.finalReason || video.locationCheck?.reason) && <div className="visit-video-reason"><strong>Alasan audit</strong><p>{video.finalReason ?? video.locationCheck?.reason}</p></div>}
                    {video.coordinate && <a href={mapsUrl(video.coordinate)} target="_blank" rel="noreferrer">Buka lokasi aktual video di Google Maps ↗</a>}
                    {videoCustomer && <small>Customer match terverifikasi oleh Final Audit: {formatCustomerId(videoCustomer.code, videoCustomer.type)} · {videoCustomer.name}</small>}
                  </article>;
                })}</div> : <div className="visit-no-video"><strong>Belum ada video yang tertaut ke aktivitas ini.</strong><span>{selectedCase.kind === "CUSTOMER_STOP" || selectedCase.kind === "CUSTOMER_CLUSTER" ? "GPS menunjukkan perangkat berada dekat pelanggan, tetapi belum ada video yang cocok ke GPS stop ini." : selectedCase.kind === "SHORT_CANDIDATE" ? "Kandidat kunjungan singkat belum memiliki relasi video eksplisit dari Final Audit. Jangan mengaitkan video hanya berdasarkan kedekatan waktu." : "Tidak ada video yang dicocokkan secara deterministik dengan aktivitas ini."}</span></div>}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
