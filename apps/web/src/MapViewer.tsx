import { useEffect, useMemo, useRef, useState } from "react";
import type { GpsAuditResult, ReviewCaseRecord } from "./lib/api";

declare global {
  interface Window { L?: any; }
}

interface MapViewerProps {
  gpsAudit: GpsAuditResult | null;
  reviewCases?: ReviewCaseRecord[];
  finalAudit?: Record<string, any> | null;
  focusVideoId?: string | null;
  focusCoordinate?: { latitude: number; longitude: number } | null;
  focusGpsGap?: { fromCoordinate: { latitude: number; longitude: number }; toCoordinate: { latitude: number; longitude: number }; startTime?: string; endTime?: string; gapSeconds?: number } | null;
  focusSearchQuery?: string | null;
}

const EMPTY_REVIEW_CASES: ReviewCaseRecord[] = [];

type Position = [number, number];
type MapSearchKind = "CUSTOMER" | "VIDEO" | "GPS_STOP" | "SHORT_STOP" | "FACTORY" | "GPS_POINT";
type MapSearchItem = {
  key: string;
  kind: MapSearchKind;
  title: string;
  subtitle: string;
  searchText: string;
  position: Position;
  data: any;
};
type VideoAuditItem = Record<string, any> & {
  videoId?: string;
  filename?: string;
  coordinate?: { latitude: number; longitude: number } | null;
  coordinateSource?: string | null;
  recordingTimestamp?: string | null;
  finalStatus?: "VALID" | "INVALID" | "REVIEW";
  customerMatch?: { status?: string; customerCode?: string | null; customerType?: string | null; customerName?: string | null; distanceMeters?: number | null; nearestCustomerCandidate?: { customerCode?: string; customerType?: string; customerName?: string; distanceMeters?: number } | null; reason?: string };
};

function formatCustomerId(code?: string | null, type?: string | null): string {
  return `${code ?? ""}${type ?? ""}`.trim() || "—";
}
function formatTime(value?: string | null): string {
  if (!value) return "Tidak tersedia";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
}
function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60), remaining = total % 60;
  return hours > 0 ? `${hours}j ${String(minutes).padStart(2, "0")}m` : minutes > 0 ? `${minutes}m ${String(remaining).padStart(2, "0")}dtk` : `${remaining}dtk`;
}
function stopColor(classification: string, compliance: string): string {
  if (classification === "FACTORY") return "#64748b";
  if (compliance === "TIME_EXCEEDED" || compliance === "OUTSIDE_ZONE") return "#dc5555";
  if (classification === "CUSTOMER_MATCH" || classification === "CUSTOMER_CLUSTER_MATCH") return "#159b72";
  return "#d28a25";
}
function statusColor(status?: string): string {
  if (status === "VALID") return "#159b72";
  if (status === "INVALID") return "#dc5555";
  if (status === "REVIEW") return "#d28a25";
  return "#94a3b8";
}
function escapeHtml(value: unknown): string {
  const replacements: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" };
  return String(value ?? "").replace(/[&<>"']/g, (character) => replacements[character] ?? character);
}
function mapsUrl(latitude: number, longitude: number): string {
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}
function coordinateSourceLabel(value?: string | null): string {
  if (value === "VIDEO_METADATA") return "Metadata GPS video";
  if (value === "VIDEO_OVERLAY_OCR") return "OCR overlay video";
  return value || "Tidak diketahui";
}
function StatusPill({ status }: { status?: string }) {
  const color = status === "VALID" || status === "PASS"
    ? "green"
    : status === "INVALID" || status === "FAIL"
      ? "red"
      : status === "NOT_VISITED" || status === "NOT_LINKED"
        ? "gray"
        : "amber";
  const label = status === "NOT_VISITED" ? "BELUM ADA BUKTI" : status === "NOT_LINKED" ? "BELUM TERHUBUNG" : status ?? "UNKNOWN";
  return <span className={`status-pill ${color}`}>{label}</span>;
}

export function MapViewer({ gpsAudit, reviewCases = EMPTY_REVIEW_CASES, finalAudit = null, focusVideoId = null, focusCoordinate = null, focusGpsGap = null, focusSearchQuery = null }: MapViewerProps) {
  const mapElement = useRef<HTMLDivElement | null>(null);
  const mapInstance = useRef<any>(null);
  const layers = useRef<Record<string, any>>({});
  const customerMarkers = useRef<Map<string, any>>(new Map());
  const stopMarkers = useRef<Map<string, any>>(new Map());
  const shortStopMarkers = useRef<Map<string, any>>(new Map());
  const videoMarkers = useRef<Map<string, any>>(new Map());
  const factoryMarker = useRef<any>(null);
  const [showRoute, setShowRoute] = useState(true);
  const [showCustomers, setShowCustomers] = useState(true);
  const [showStops, setShowStops] = useState(true);
  const [showShortStops, setShowShortStops] = useState(false);
  const [showVideoPoints, setShowVideoPoints] = useState(true);
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const [selectedShortCandidateId, setSelectedShortCandidateId] = useState<string | null>(null);
  const [selectedTrackPoint, setSelectedTrackPoint] = useState<any | null>(null);
  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
  const [selectedCustomerCode, setSelectedCustomerCode] = useState<string | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [mapSearch, setMapSearch] = useState("");
  const [mapSearchOpen, setMapSearchOpen] = useState(false);

  const videoItems = useMemo<VideoAuditItem[]>(() => Array.isArray(finalAudit?.videos) ? finalAudit.videos : [], [finalAudit]);
  const gpsGapItems = useMemo(() => gpsAudit?.gpsTrack?.tracks.flatMap((track) => {
    const points = track.points ?? [];
    return points.slice(1).flatMap((point, index) => {
      const previous = points[index];
      const seconds = (new Date(point.timestamp ?? "").getTime() - new Date(previous.timestamp ?? "").getTime()) / 1000;
      if (!Number.isFinite(seconds) || seconds < 300) return [];
      const rad = (value: number) => value * Math.PI / 180;
      const dLat = rad(Number(point.latitude) - Number(previous.latitude));
      const dLon = rad(Number(point.longitude) - Number(previous.longitude));
      const lat1 = rad(Number(previous.latitude)), lat2 = rad(Number(point.latitude));
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
      const distanceBetweenSamplesM = 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
      // Same-area gaps and gaps touching a customer geofence are folded into GPS Stop.
      const customerGeofenceM = Number(gpsAudit?.parameters?.customerGeofenceM ?? 50);
      const distanceToCustomer = (sample: any, customer: any) => {
        const rad = (value: number) => value * Math.PI / 180;
        const dLat = rad(Number(customer.latitude) - Number(sample.latitude));
        const dLon = rad(Number(customer.longitude) - Number(sample.longitude));
        const lat1 = rad(Number(sample.latitude)), lat2 = rad(Number(customer.latitude));
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
        return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
      };
      const inCustomerArea = [previous, point].some((sample) => (gpsAudit?.customers ?? []).some((customer: any) => distanceToCustomer(sample, customer) <= customerGeofenceM));
      if ((Number.isFinite(distanceBetweenSamplesM) && distanceBetweenSamplesM <= 50) || inCustomerArea) return [];
      const factory = gpsAudit?.parameters?.factory ?? { latitude: -7.579127, longitude: 111.904962 };
      const distanceToFactory = (sample: any) => {
        const rad = (value: number) => value * Math.PI / 180;
        const dLat = rad(Number(sample.latitude) - factory.latitude);
        const dLon = rad(Number(sample.longitude) - factory.longitude);
        const lat1 = rad(factory.latitude), lat2 = rad(Number(sample.latitude));
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
        return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
      };
      // A gap bounded by points inside the 100 m factory geofence is not an anomaly.
      if (distanceToFactory(previous) <= 100 && distanceToFactory(point) <= 100) return [];
      return [{ trackName: track.name, from: previous, to: point, seconds }];
    });
  }) ?? [], [gpsAudit]);
  const scopeCanLink = finalAudit?.scopeCompatibility?.canLink === true && finalAudit?.scopeCompatibility?.status === "MATCH";
  const validVideoItems = useMemo(() => videoItems.filter((item) => item.coordinate && Number.isFinite(item.coordinate.latitude) && Number.isFinite(item.coordinate.longitude)), [videoItems]);
  const mapSearchIndex = useMemo<MapSearchItem[]>(() => {
    if (!gpsAudit) return [];
    const customerItems: MapSearchItem[] = gpsAudit.customers.map((customer) => {
      const customerId = formatCustomerId(customer.code, customer.type);
      const position: Position = [customer.latitude, customer.longitude];
      return {
        key: `customer:${customer.code}`,
        kind: "CUSTOMER",
        title: `${customerId} · ${customer.name}`,
        subtitle: `${["A", "S", "WS"].includes(customer.type.toUpperCase()) ? "Agen" : "Toko"} · Customer Location · ${customer.latitude.toFixed(6)}, ${customer.longitude.toFixed(6)}`,
        searchText: `${customerId} ${customer.code} ${customer.type} ${customer.name} customer pelanggan agen toko ${customer.latitude.toFixed(7)} ${customer.longitude.toFixed(7)}`,
        position,
        data: customer,
      };
    });
    const videoItemsForSearch: MapSearchItem[] = validVideoItems.map((video) => {
      const coordinate = video.coordinate!;
      const position: Position = [coordinate.latitude, coordinate.longitude];
      return {
        key: `video:${video.videoId}`,
        kind: "VIDEO",
        title: `${video.videoId ?? "Video"} · ${video.filename ?? ""}`,
        subtitle: `Actual Visit Location · ${formatTime(video.recordingTimestamp)} · ${coordinate.latitude.toFixed(6)}, ${coordinate.longitude.toFixed(6)}`,
        searchText: `${video.videoId ?? ""} ${video.filename ?? ""} video actual visit location ${video.recordingTimestamp ?? ""} ${formatTime(video.recordingTimestamp)} ${coordinate.latitude.toFixed(7)} ${coordinate.longitude.toFixed(7)} ${video.finalStatus ?? "REVIEW"}`,
        position,
        data: video,
      };
    });
    const stopItems: MapSearchItem[] = gpsAudit.stops.map((stop) => {
      const position: Position = [stop.center.latitude, stop.center.longitude];
      const customers = stop.matchedCustomers.map((customer) => formatCustomerId(customer.code, customer.type)).join(" ");
      return {
        key: `stop:${stop.stopId}`,
        kind: "GPS_STOP",
        title: `${stop.stopId} · ${stop.locationLabel}`,
        subtitle: `GPS Stop · ${formatTime(stop.startTime)} · ${stop.center.latitude.toFixed(6)}, ${stop.center.longitude.toFixed(6)}`,
        searchText: `${stop.stopId} ${stop.locationLabel} ${stop.startTime} ${stop.endTime} ${formatTime(stop.startTime)} ${formatTime(stop.endTime)} ${customers} ${stop.stopCompliance} ${stop.center.latitude.toFixed(7)} ${stop.center.longitude.toFixed(7)} gps stop pemberhentian`,
        position,
        data: stop,
      };
    });
    const inferredStopItems: MapSearchItem[] = reviewCases
      .filter((item) => item.subjectType === "GPS_STOP" && item.payload?.inferredFromGpsGap && item.payload?.stop?.center)
      .map((item) => {
        const stop = item.payload.stop as any;
        const position: Position = [Number(stop.center.latitude), Number(stop.center.longitude)];
        return { key: `stop:${item.subjectId}`, kind: "GPS_STOP", title: `${item.subjectId} · Indikasi GPS Stop`, subtitle: `GPS Stop inferred · ${formatTime(stop.startTime)} · ${position[0].toFixed(6)}, ${position[1].toFixed(6)}`, searchText: `${item.subjectId} gps stop inferred ${stop.startTime} ${stop.endTime} ${position[0]} ${position[1]}`, position, data: stop };
      });
    const shortItems: MapSearchItem[] = gpsAudit.shortVisitCandidates.map((candidate) => {
      const position: Position = [candidate.center.latitude, candidate.center.longitude];
      const customers = candidate.matchedCustomers.map((customer) => formatCustomerId(customer.code, customer.type)).join(" ");
      return {
        key: `short:${candidate.candidateId}`,
        kind: "SHORT_STOP",
        title: `${candidate.candidateId} · ${customers || "Kandidat kunjungan singkat"}`,
        subtitle: `Kandidat kunjungan · ${formatTime(candidate.startTime)} · ${candidate.center.latitude.toFixed(6)}, ${candidate.center.longitude.toFixed(6)}`,
        searchText: `${candidate.candidateId} ${customers} ${candidate.startTime} ${candidate.endTime} ${formatTime(candidate.startTime)} ${formatTime(candidate.endTime)} ${candidate.center.latitude.toFixed(7)} ${candidate.center.longitude.toFixed(7)} kandidat singkat short visit`,
        position,
        data: candidate,
      };
    });
    const factory = gpsAudit.parameters.factory;
    const factoryItem: MapSearchItem = {
      key: "factory:main",
      kind: "FACTORY",
      title: "Pabrik · Putra Buana",
      subtitle: `Factory Location · ${factory.latitude.toFixed(6)}, ${factory.longitude.toFixed(6)}`,
      searchText: `pabrik factory putra buana ${factory.latitude.toFixed(7)} ${factory.longitude.toFixed(7)}`,
      position: [factory.latitude, factory.longitude],
      data: factory,
    };
    const trackItems: MapSearchItem[] = gpsAudit.gpsTrack.tracks.flatMap((track) => track.points
      .filter((point) => Number.isFinite(point.latitude) && Number.isFinite(point.longitude))
      .map((point) => {
        const position: Position = [point.latitude, point.longitude];
        const pointNumber = point.sourceIndex + 1;
        return {
          key: `track:${track.id}:${point.sourceIndex}`,
          kind: "GPS_POINT" as const,
          title: `GPS Track Point #${pointNumber}`,
          subtitle: `${track.name} · ${formatTime(point.timestamp)} · ${point.latitude.toFixed(6)}, ${point.longitude.toFixed(6)}`,
          searchText: `gps track gps point ${pointNumber} ${point.sourceIndex} ${track.name} ${point.timestamp ?? ""} ${formatTime(point.timestamp)} ${point.latitude.toFixed(7)} ${point.longitude.toFixed(7)}`,
          position,
          data: { ...point, trackId: track.id, trackName: track.name, pointNumber },
        };
      }));
    return [...customerItems, ...videoItemsForSearch, ...stopItems, ...inferredStopItems, ...shortItems, factoryItem, ...trackItems];
  }, [gpsAudit, validVideoItems, reviewCases]);
  const mapSearchResults = useMemo(() => {
    const query = mapSearch.trim().toLocaleLowerCase("id-ID");
    if (!query) return [];
    return mapSearchIndex.filter((item) => item.searchText.toLocaleLowerCase("id-ID").includes(query)).slice(0, 12);
  }, [mapSearch, mapSearchIndex]);

  const routePositions = useMemo<Position[]>(() => {
    if (!gpsAudit) return [];
    const raw = gpsAudit.gpsTrack.tracks.flatMap((track) => track.points
      .filter((point) => Number.isFinite(point.latitude) && Number.isFinite(point.longitude))
      .map((point) => [point.latitude, point.longitude] as Position));
    if (raw.length <= 2200) return raw;
    const stride = Math.ceil(raw.length / 2200);
    const sampled = raw.filter((_, index) => index % stride === 0);
    const last = raw[raw.length - 1];
    if (sampled[sampled.length - 1] !== last) sampled.push(last);
    return sampled;
  }, [gpsAudit]);

  const customerStatus = useMemo(() => {
    const map = new Map<string, string>();
    if (!scopeCanLink) return map;
    for (const customer of gpsAudit?.customers ?? []) {
      const related = videoItems.filter((item) => item.customerMatch?.status === "PASS" && item.customerMatch?.customerCode === customer.code && (!item.customerMatch?.customerType || item.customerMatch.customerType === customer.type));
      if (related.some((item) => item.finalStatus === "INVALID")) map.set(customer.code, "INVALID");
      else if (related.some((item) => item.finalStatus === "REVIEW")) map.set(customer.code, "REVIEW");
      else if (related.some((item) => item.finalStatus === "VALID")) map.set(customer.code, "VALID");
      else map.set(customer.code, "NOT_VISITED");
    }
    return map;
  }, [gpsAudit?.auditId, gpsAudit?.customers, videoItems, scopeCanLink]);

  const fitPositions = useMemo<Position[]>(() => {
    if (!gpsAudit) return [];
    const customerPositions = gpsAudit.customers.map((customer) => [customer.latitude, customer.longitude] as Position);
    const stopPositions = gpsAudit.stops.map((stop) => [stop.center.latitude, stop.center.longitude] as Position);
    const videoPositions = validVideoItems.map((item) => [item.coordinate!.latitude, item.coordinate!.longitude] as Position);
    const factory = gpsAudit.parameters.factory;
    return [...routePositions, ...customerPositions, ...stopPositions, ...videoPositions, [factory.latitude, factory.longitude]];
  }, [gpsAudit, routePositions, validVideoItems]);

  useEffect(() => {
    if (!gpsAudit || !mapElement.current) return;
    if (!window.L) {
      setMapError("Leaflet gagal dimuat dari CDN. Periksa koneksi internet, lalu muat ulang halaman.");
      return;
    }
    const L = window.L;
    setMapError(null);
    const start = routePositions[0] ?? [-7.579127, 111.904962];
    const map = L.map(mapElement.current, { preferCanvas: true, scrollWheelZoom: true }).setView(start, 13);
    mapInstance.current = map;
    setMapReady(true);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors' }).addTo(map);

    map.createPane("auditMarkerPane");
    map.getPane("auditMarkerPane").style.zIndex = "650";
    map.createPane("videoMarkerPane");
    map.getPane("videoMarkerPane").style.zIndex = "680";
    const routeLayer = L.layerGroup();
    for (const track of gpsAudit.gpsTrack.tracks) {
      const validPoints = (track.points ?? []).filter((point) => Number.isFinite(point.latitude) && Number.isFinite(point.longitude));
      // Keep the route visually faithful while avoiding tens of thousands of Leaflet vertices.
      const stride = Math.max(1, Math.ceil(validPoints.length / 2200));
      const sampledPoints = validPoints.filter((_, index) => index % stride === 0 || index === validPoints.length - 1);
      let segment: Position[] = [];
      let previousTimestamp = "";
      const flushSegment = () => { if (segment.length > 1) L.polyline(segment, { color: "#3868d7", weight: 3.5, opacity: 0.82, interactive: false, smoothFactor: 1.5 }).addTo(routeLayer); segment = []; };
      for (const point of sampledPoints) {
        const currentTime = new Date(point.timestamp ?? "").getTime();
        const previousTime = new Date(previousTimestamp).getTime();
        if (segment.length && Number.isFinite(currentTime) && Number.isFinite(previousTime) && currentTime - previousTime >= 300_000) flushSegment();
        segment.push([point.latitude, point.longitude]);
        previousTimestamp = point.timestamp ?? "";
      }
      flushSegment();
    }
    const searchHighlightLayer = L.layerGroup().addTo(map);

    const customerLayer = L.layerGroup();
    customerMarkers.current.clear();
    stopMarkers.current.clear();
    shortStopMarkers.current.clear();
    videoMarkers.current.clear();
    factoryMarker.current = null;
    for (const customer of gpsAudit.customers) {
      const isAgent = ["A", "S", "WS"].includes(customer.type.toUpperCase());
      const status = customerStatus.get(customer.code);
      const fill = statusColor(status === "NOT_VISITED" ? undefined : status);
      const base = scopeCanLink ? fill : (isAgent ? "#2876db" : "#8958bb");
      const customerId = formatCustomerId(customer.code, customer.type);
      const popup = `<div class="map-popup"><strong>${escapeHtml(customerId)}</strong><b>${escapeHtml(customer.name)}</b><small>Customer Location · ${customer.latitude.toFixed(6)}, ${customer.longitude.toFixed(6)}</small><small>Geofence: radius 50 m</small><small>Status: ${escapeHtml(status === "NOT_VISITED" ? "Belum ada bukti video yang terhubung" : status ?? "Belum ada Final Audit")}</small></div>`;
      L.circle([customer.latitude, customer.longitude], { radius: 50, color: base, weight: 1, fillColor: base, fillOpacity: 0.055, interactive: false, bubblingMouseEvents: false }).addTo(customerLayer);
      const marker = L.circleMarker([customer.latitude, customer.longitude], { pane: "auditMarkerPane", radius: isAgent ? 8 : 7, color: "#ffffff", weight: 2, fillColor: base, fillOpacity: 0.98, bubblingMouseEvents: false }).bindPopup(popup);
      marker.on("click", () => { setSelectedCustomerCode(customer.code); setSelectedVideoId(null); setSelectedStopId(null); setSelectedShortCandidateId(null); setSelectedTrackPoint(null); layers.current.searchHighlight?.clearLayers(); });
      marker.on("mouseover", () => marker.bringToFront());
      marker.addTo(customerLayer);
      customerMarkers.current.set(customer.code, marker);
    }

    const stopLayer = L.layerGroup();
    for (const stop of gpsAudit.stops) {
      const stopReview = reviewCases.find((item) => item.subjectType === "GPS_STOP" && item.subjectId === stop.stopId);
      const manualRelation = stopReview?.manualOverrides?.manualCustomerMatch;
      const manualDecisionLabel = stopReview?.humanDecision === "CONFIRMED_VIOLATION" ? "Pelanggaran dikonfirmasi" : ["DISMISSED", "EXCUSED"].includes(String(stopReview?.humanDecision ?? "")) ? "Bukan pelanggaran" : "Belum diputuskan";
      const effectiveStopColor = stopReview?.humanDecision === "CONFIRMED_VIOLATION" ? "#dc5555" : ["DISMISSED", "EXCUSED"].includes(String(stopReview?.humanDecision ?? "")) ? "#159b72" : stopColor(stop.locationClassification, stop.stopCompliance);
      const manualCustomerLabel = manualRelation ? `${manualRelation.customerCode}${manualRelation.customerType ?? ""} · ${manualRelation.customerName ?? ""}` : stopReview?.manualOverrides?.manualCustomerMatchReviewed ? "Tidak terkait pelanggan manapun" : "Belum ditentukan";
      const popup = `<div class="map-popup"><strong>${escapeHtml(stop.stopId)} <span>${escapeHtml(stop.gpsConfidence)}</span></strong><b>${escapeHtml(stop.locationLabel)}</b><small>${escapeHtml(formatTime(stop.startTime))}–${escapeHtml(formatTime(stop.endTime))} · ${escapeHtml(formatDuration(stop.durationSeconds))}</small><small>${escapeHtml(stop.stopCompliance.replaceAll("_", " "))}</small><small>Pelanggan sistem: ${escapeHtml(stop.matchedCustomers.map((customer) => formatCustomerId(customer.code, customer.type)).join(", ") || "Tidak ada")}</small><small>Relasi manual: ${escapeHtml(manualCustomerLabel)}</small><small>Keputusan manual: ${escapeHtml(manualDecisionLabel)}</small><small>GPS Stop · ${stop.center.latitude.toFixed(6)}, ${stop.center.longitude.toFixed(6)}</small></div>`;
      const marker = L.circleMarker([stop.center.latitude, stop.center.longitude], { pane: "auditMarkerPane", radius: 9, color: "#ffffff", weight: 2, fillColor: effectiveStopColor, fillOpacity: 1, bubblingMouseEvents: false }).bindPopup(popup);
      marker.on("click", () => { setSelectedStopId(stop.stopId); setSelectedVideoId(null); setSelectedCustomerCode(null); setSelectedShortCandidateId(null); setSelectedTrackPoint(null); layers.current.searchHighlight?.clearLayers(); });
      marker.on("mouseover", () => marker.bringToFront());
      marker.addTo(stopLayer);
      stopMarkers.current.set(stop.stopId, marker);
    }

    // Inferred GPS Stops originate from long GPS gaps whose endpoint distance is <=50 m.
    // They are not part of the raw gpsAudit.stops artifact, so render them from review cases.
    for (const reviewCase of reviewCases) {
      if (reviewCase.subjectType !== "GPS_STOP" || !reviewCase.payload?.inferredFromGpsGap) continue;
      const inferredStop = reviewCase.payload?.stop as Record<string, any> | undefined;
      const center = inferredStop?.center;
      if (!center || !Number.isFinite(Number(center.latitude)) || !Number.isFinite(Number(center.longitude))) continue;
      const relation = reviewCase.manualOverrides?.manualCustomerMatch as any;
      const decisionLabel = reviewCase.humanDecision === "CONFIRMED_VIOLATION" ? "Pelanggaran dikonfirmasi" : ["DISMISSED", "EXCUSED"].includes(String(reviewCase.humanDecision ?? "")) ? "Bukan pelanggaran" : "Belum diputuskan";
      const relationLabel = relation ? `${relation.customerCode}${relation.customerType ?? ""} · ${relation.customerName ?? ""}` : reviewCase.manualOverrides?.manualCustomerMatchReviewed ? "Tidak terkait pelanggan manapun" : "Belum ditentukan";
      const marker = L.circleMarker([Number(center.latitude), Number(center.longitude)], { pane: "auditMarkerPane", radius: 10, color: "#ffffff", weight: 2, fillColor: "#d28a25", fillOpacity: 1, bubblingMouseEvents: false })
        .bindPopup(`<div class="map-popup"><strong>${escapeHtml(reviewCase.subjectId)} <span>LOW CONFIDENCE</span></strong><b>Indikasi GPS Stop dari gap</b><small>${escapeHtml(formatTime(inferredStop.startTime))}–${escapeHtml(formatTime(inferredStop.endTime))} · ${escapeHtml(formatDuration(Number(inferredStop.durationSeconds ?? 0)))}</small><small>Jarak kedua sampel: ${Math.round(Number(reviewCase.payload?.distanceBetweenSamplesM ?? 0))} m</small><small>Keputusan manual: ${escapeHtml(decisionLabel)}</small><small>Relasi pelanggan: ${escapeHtml(relationLabel)}</small><small>Koordinat: ${Number(center.latitude).toFixed(6)}, ${Number(center.longitude).toFixed(6)}</small></div>`);
      marker.on("click", () => { setSelectedStopId(reviewCase.subjectId); setSelectedVideoId(null); setSelectedCustomerCode(null); setSelectedShortCandidateId(null); setSelectedTrackPoint(null); });
      marker.addTo(stopLayer);
      stopMarkers.current.set(reviewCase.subjectId, marker);
    }

    const manualCustomerLinkLayer = L.layerGroup();
    for (const reviewCase of reviewCases) {
      if (!reviewCase.isActive && !reviewCase.manualOverrides?.manualCustomerMatchReviewed) continue;
      if (!reviewCase.manualOverrides?.manualCustomerMatchReviewed || !reviewCase.manualOverrides?.manualCustomerMatch) continue;
      const relation = reviewCase.manualOverrides.manualCustomerMatch as { customerCode?: string; customerType?: string; customerName?: string };
      const customer = gpsAudit.customers.find((item) => item.code === relation.customerCode && item.type === relation.customerType);
      if (!customer) continue;
      let source: { latitude: number; longitude: number } | null = null;
      if (reviewCase.subjectType === "GPS_STOP") {
        const stop = gpsAudit.stops.find((item) => item.stopId === reviewCase.subjectId);
        const inferredStop = reviewCase.payload?.stop as any;
        source = stop?.center ?? inferredStop?.center ?? null;
      } else if (reviewCase.subjectType === "GPS_GAP") {
        const point = reviewCase.payload?.coordinate ?? reviewCase.payload?.toCoordinate ?? reviewCase.payload?.fromCoordinate;
        if (typeof point?.latitude === "number" && typeof point?.longitude === "number") source = point;
      }
      if (!source) continue;
      const customerLabel = `${formatCustomerId(customer.code, customer.type)} · ${customer.name}`;
      const statusLabel = reviewCase.humanDecision === "CONFIRMED_VIOLATION" ? "Pelanggaran dikonfirmasi" : reviewCase.humanDecision ? "Bukan pelanggaran" : "Belum diputuskan";
      L.polyline([[source.latitude, source.longitude], [customer.latitude, customer.longitude]], { color: "#7c3aed", weight: 3, opacity: 0.9, dashArray: "5 6" })
        .bindPopup(`<div class="map-popup"><strong>RELASI PELANGGAN MANUAL</strong><b>${escapeHtml(reviewCase.title)}</b><small>${escapeHtml(customerLabel)}</small><small>${escapeHtml(statusLabel)}</small><small>Garis putus-putus menghubungkan titik GPS ke pelanggan pilihan pemeriksa.</small></div>`)
        .addTo(manualCustomerLinkLayer);
    }

    const shortLayer = L.layerGroup();
    for (const candidate of gpsAudit.shortVisitCandidates) {
      const popup = `<div class="map-popup"><strong>${escapeHtml(candidate.candidateId)} <span>Kandidat</span></strong><b>${escapeHtml(candidate.matchedCustomers.map((customer) => formatCustomerId(customer.code, customer.type)).join(", ") || "Dekat pelanggan")}</b><small>${escapeHtml(formatTime(candidate.startTime))}–${escapeHtml(formatTime(candidate.endTime))} · ${escapeHtml(formatDuration(candidate.durationSeconds))}</small></div>`;
      const marker = L.circleMarker([candidate.center.latitude, candidate.center.longitude], { pane: "auditMarkerPane", radius: 7, color: "#ffffff", weight: 1.5, fillColor: "#d28a25", fillOpacity: 0.95, bubblingMouseEvents: false }).bindPopup(popup);
      marker.on("click", () => { setSelectedShortCandidateId(candidate.candidateId); setSelectedStopId(null); setSelectedVideoId(null); setSelectedCustomerCode(null); setSelectedTrackPoint(null); layers.current.searchHighlight?.clearLayers(); });
      marker.on("mouseover", () => marker.bringToFront());
      marker.addTo(shortLayer);
      shortStopMarkers.current.set(candidate.candidateId, marker);
    }

    const videoLayer = L.layerGroup();
    for (const video of validVideoItems) {
      const coordinate = video.coordinate!;
      const color = statusColor(video.finalStatus);
      const matchedCustomer = scopeCanLink && video.customerMatch?.status === "PASS"
        ? gpsAudit.customers.find((customer) => customer.code === video.customerMatch?.customerCode)
        : null;
      if (matchedCustomer) {
        L.polyline([[matchedCustomer.latitude, matchedCustomer.longitude], [coordinate.latitude, coordinate.longitude]], {
          color, weight: 2.5, opacity: 0.85, dashArray: "6 6", interactive: false,
        }).addTo(videoLayer);
      }
      const videoMarker = L.marker([coordinate.latitude, coordinate.longitude], {
        pane: "videoMarkerPane",
        interactive: true,
        keyboard: true,
        bubblingMouseEvents: false,
        riseOnHover: true,
        icon: L.divIcon({ className: "video-location-icon", html: `<span style="--marker-color:${color}">V</span>`, iconSize: [30, 30], iconAnchor: [15, 15] }),
        title: `Actual Visit Location ${video.videoId ?? ""}`,
      });
      const customerName = video.customerMatch?.customerCode ? `${formatCustomerId(video.customerMatch.customerCode, video.customerMatch.customerType)} · ${video.customerMatch.customerName ?? ""}` : video.customerMatch?.nearestCustomerCandidate ? `Kandidat terdekat: ${formatCustomerId(video.customerMatch.nearestCustomerCandidate.customerCode, video.customerMatch.nearestCustomerCandidate.customerType)} · ${video.customerMatch.nearestCustomerCandidate.distanceMeters} m (belum match)` : "Belum terhubung dengan pelanggan";
      const popup = `<div class="map-popup"><strong>${escapeHtml(video.videoId ?? "Video")} <span>${escapeHtml(video.finalStatus ?? "REVIEW")}</span></strong><b>${escapeHtml(video.filename ?? "")}</b><small>Actual Visit Location · ${coordinate.latitude.toFixed(6)}, ${coordinate.longitude.toFixed(6)}</small><small>Sumber: ${escapeHtml(coordinateSourceLabel(video.coordinateSource))}</small><small>${escapeHtml(customerName)}</small><small>${escapeHtml(formatTime(video.recordingTimestamp))}</small></div>`;
      videoMarker.bindPopup(popup);
      videoMarker.on("click", (event: any) => {
        if (event?.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
        setSelectedVideoId(video.videoId ?? null); setSelectedCustomerCode(null); setSelectedStopId(null); setSelectedShortCandidateId(null); setSelectedTrackPoint(null);
        layers.current.searchHighlight?.clearLayers();
        videoMarker.openPopup();
      });
      videoMarker.addTo(videoLayer);
      if (video.videoId) videoMarkers.current.set(video.videoId, videoMarker);
    }

    const factory = gpsAudit.parameters.factory;
    const factoryLayer = L.layerGroup();
    L.circle([factory.latitude, factory.longitude], { radius: 100, color: "#64748b", weight: 1, fillColor: "#94a3b8", fillOpacity: 0.08, interactive: false, bubblingMouseEvents: false }).addTo(factoryLayer);
    factoryMarker.current = L.circleMarker([factory.latitude, factory.longitude], { pane: "auditMarkerPane", radius: 10, color: "#ffffff", weight: 2, fillColor: "#64748b", fillOpacity: 1, bubblingMouseEvents: false }).bindPopup(`<div class="map-popup"><strong>FACTORY</strong><b>Putra Buana</b><small>${factory.latitude.toFixed(6)}, ${factory.longitude.toFixed(6)} · radius 100 m</small></div>`).addTo(factoryLayer);

    const gpsGapLayer = L.layerGroup();
    for (const gap of gpsGapItems) {
      const from: Position = [gap.from.latitude, gap.from.longitude];
      const to: Position = [gap.to.latitude, gap.to.longitude];
      const duration = formatDuration(gap.seconds);
      const gapReview = reviewCases.find((item) => item.subjectType === "GPS_GAP" && item.payload?.startTime === gap.from.timestamp && item.payload?.endTime === gap.to.timestamp);
      const gapDecisionLabel = gapReview?.humanDecision === "CONFIRMED_VIOLATION" ? "Pelanggaran dikonfirmasi" : ["DISMISSED", "EXCUSED"].includes(String(gapReview?.humanDecision ?? "")) ? "Bukan pelanggaran" : "Belum diputuskan";
      const gapRelation = gapReview?.manualOverrides?.manualCustomerMatch;
      const gapRelationLabel = gapRelation ? `${gapRelation.customerCode}${gapRelation.customerType ?? ""} · ${gapRelation.customerName ?? ""}` : gapReview?.manualOverrides?.manualCustomerMatchReviewed ? "Tidak terkait pelanggan manapun" : "Belum ditentukan";
      const gapColor = gapReview?.humanDecision === "CONFIRMED_VIOLATION" ? "#dc5555" : ["DISMISSED", "EXCUSED"].includes(String(gapReview?.humanDecision ?? "")) ? "#159b72" : "#d28a25";
      L.polyline([from, to], { color: gapColor, weight: 5, opacity: 0.95, dashArray: "8 8" }).bindPopup(`<div class="map-popup"><strong>GPS GAP · ${escapeHtml(duration)}</strong><b>${escapeHtml(gap.trackName)}</b><small>Keputusan manual: ${escapeHtml(gapDecisionLabel)}</small><small>Relasi pelanggan: ${escapeHtml(gapRelationLabel)}</small><small>GPS terakhir: ${escapeHtml(formatTime(gap.from.timestamp))}</small><small>GPS muncul kembali: ${escapeHtml(formatTime(gap.to.timestamp))}</small><small>Jarak antar titik: ${Math.round((window.L as any).latLng(from).distanceTo((window.L as any).latLng(to)))} m</small><small><a href="https://www.google.com/maps?q=${from[0]},${from[1]}" target="_blank" rel="noreferrer">Google Maps titik sebelum gap ↗</a></small><small><a href="https://www.google.com/maps?q=${to[0]},${to[1]}" target="_blank" rel="noreferrer">Google Maps titik setelah gap ↗</a></small></div>`).addTo(gpsGapLayer);
      L.circleMarker(from, { pane: "auditMarkerPane", radius: 9, color: "#ffffff", weight: 2, fillColor: "#e11d48", fillOpacity: 1 }).bindPopup(`<div class="map-popup"><strong>TITIK GPS TERAKHIR SEBELUM GAP</strong><small>${escapeHtml(formatTime(gap.from.timestamp))}</small><small>${gap.from.latitude.toFixed(6)}, ${gap.from.longitude.toFixed(6)}</small><small><a href="https://www.google.com/maps?q=${gap.from.latitude},${gap.from.longitude}" target="_blank" rel="noreferrer">Buka di Google Maps ↗</a></small></div>`).addTo(gpsGapLayer);
      L.circleMarker(to, { pane: "auditMarkerPane", radius: 9, color: "#ffffff", weight: 2, fillColor: "#0f766e", fillOpacity: 1 }).bindPopup(`<div class="map-popup"><strong>TITIK GPS PERTAMA SETELAH GAP</strong><small>${escapeHtml(formatTime(gap.to.timestamp))}</small><small>${gap.to.latitude.toFixed(6)}, ${gap.to.longitude.toFixed(6)}</small><small><a href="https://www.google.com/maps?q=${gap.to.latitude},${gap.to.longitude}" target="_blank" rel="noreferrer">Buka di Google Maps ↗</a></small></div>`).addTo(gpsGapLayer);
    }

    const endpointsLayer = L.layerGroup();
    if (routePositions.length > 1) {
      L.circleMarker(routePositions[0], { pane: "auditMarkerPane", radius: 7, color: "#ffffff", weight: 2, fillColor: "#16a36c", fillOpacity: 1, bubblingMouseEvents: false }).bindPopup("GPS Start").addTo(endpointsLayer);
      L.circleMarker(routePositions[routePositions.length - 1], { pane: "auditMarkerPane", radius: 7, color: "#ffffff", weight: 2, fillColor: "#dd7b36", fillOpacity: 1, bubblingMouseEvents: false }).bindPopup("GPS End").addTo(endpointsLayer);
    }

    routeLayer.addTo(map); gpsGapLayer.addTo(map); customerLayer.addTo(map); stopLayer.addTo(map); manualCustomerLinkLayer.addTo(map); videoLayer.addTo(map); factoryLayer.addTo(map); endpointsLayer.addTo(map);
    layers.current = { route: routeLayer, gpsGaps: gpsGapLayer, customers: customerLayer, stops: stopLayer, manualCustomerLinks: manualCustomerLinkLayer, shorts: shortLayer, videos: videoLayer, factory: factoryLayer, endpoints: endpointsLayer, searchHighlight: searchHighlightLayer };
    if (fitPositions.length > 1) map.fitBounds(L.latLngBounds(fitPositions), { padding: [32, 32], maxZoom: 16 });
    else map.setView(start, 15);
    map.invalidateSize({ pan: false });
    return () => { setMapReady(false); map.remove(); mapInstance.current = null; layers.current = {}; customerMarkers.current.clear(); stopMarkers.current.clear(); shortStopMarkers.current.clear(); videoMarkers.current.clear(); factoryMarker.current = null; };
  }, [gpsAudit?.auditId, finalAudit?.finalAuditId, routePositions, fitPositions, validVideoItems, customerStatus, scopeCanLink, gpsGapItems, reviewCases]);

  useEffect(() => {
    const map = mapInstance.current;
    if (!map) return;
    const visibility: Record<string, boolean> = { route: showRoute, gpsGaps: showRoute, customers: showCustomers, stops: showStops, shorts: showShortStops, videos: showVideoPoints, factory: true, endpoints: showRoute };
    for (const [name, visible] of Object.entries(visibility)) {
      const layer = layers.current[name];
      if (!layer) continue;
      if (visible && !map.hasLayer(layer)) map.addLayer(layer);
      if (!visible && map.hasLayer(layer)) map.removeLayer(layer);
    }
  }, [showRoute, showCustomers, showStops, showShortStops, showVideoPoints, gpsAudit?.auditId, finalAudit?.finalAuditId]);

  if (!gpsAudit) return <div className="section-card empty-state"><div className="empty-icon">⌖</div><h2>Belum ada data peta</h2><p>Mulai audit dengan mengimpor GPS Track dan Customer Master, lalu jalankan GPS Audit.</p></div>;

  const selectedStop = gpsAudit.stops.find((stop) => stop.stopId === selectedStopId) ?? null;
  const selectedInferredStop = reviewCases.find((item) => item.subjectType === "GPS_STOP" && item.subjectId === selectedStopId && item.payload?.inferredFromGpsGap)?.payload?.stop as any;
  const selectedShortCandidate = gpsAudit.shortVisitCandidates.find((candidate) => candidate.candidateId === selectedShortCandidateId) ?? null;

  useEffect(() => {
    if (!mapReady || !mapInstance.current || (!focusVideoId && !focusCoordinate && !focusGpsGap)) return;
    const map = mapInstance.current;
    const L = window.L;
    if (!L) return;

    setSelectedVideoId(null); setSelectedCustomerCode(null); setSelectedStopId(null); setSelectedShortCandidateId(null); setSelectedTrackPoint(null);
    setShowRoute(true);
    setShowVideoPoints(true);
    layers.current.focusAnomaly?.remove();

    if (focusVideoId) {
      const searchItem = mapSearchIndex.find((item) => item.kind === "VIDEO" && item.data?.videoId === focusVideoId);
      const video = videoItems.find((item) => item.videoId === focusVideoId);
      const marker = videoMarkers.current.get(focusVideoId);
      const coordinate = video?.coordinate ?? focusCoordinate;
      if (coordinate) {
        // Mirror the normal map-search selection: populate the search field,
        // select the matching video and fly to its marker using the same zoom.
        setMapSearch(searchItem?.title ?? `${focusVideoId} ${video?.filename ?? ""}`.trim());
        setMapSearchOpen(false);
        setSelectedVideoId(focusVideoId);
        setShowVideoPoints(true);
        map.invalidateSize({ pan: false });
        map.flyTo(marker?.getLatLng?.() ?? [coordinate.latitude, coordinate.longitude], Math.max(map.getZoom(), 17), { duration: 0.55 });
        if (marker) marker.openPopup();
      }
      return;
    }

    const highlight = L.layerGroup();
    let target: Position;
    let popupLayer: any;
    let bounds: any = null;
    if (focusGpsGap?.fromCoordinate && focusGpsGap?.toCoordinate) {
      const from: Position = [focusGpsGap.fromCoordinate.latitude, focusGpsGap.fromCoordinate.longitude];
      const to: Position = [focusGpsGap.toCoordinate.latitude, focusGpsGap.toCoordinate.longitude];
      target = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
      const fromUrl = `https://www.google.com/maps?q=${from[0]},${from[1]}`;
      const toUrl = `https://www.google.com/maps?q=${to[0]},${to[1]}`;
      const gapLine = L.polyline([from, to], { color: "#f97316", weight: 9, opacity: 1, dashArray: "10 7" });
      gapLine.bindPopup(`<div class="map-popup"><strong>GPS GAP · ${escapeHtml(formatDuration(focusGpsGap.gapSeconds ?? 0))}</strong><small>${escapeHtml(formatTime(focusGpsGap.startTime))} – ${escapeHtml(formatTime(focusGpsGap.endTime))}</small><small><a href="${fromUrl}" target="_blank" rel="noreferrer">Google Maps titik sebelum gap ↗</a></small><small><a href="${toUrl}" target="_blank" rel="noreferrer">Google Maps titik setelah gap ↗</a></small></div>`).addTo(highlight);
      const fromMarker = L.circleMarker(from, { radius: 14, color: "#fff", weight: 3, fillColor: "#e11d48", fillOpacity: 1 });
      fromMarker.bindPopup(`<div class="map-popup"><strong>Titik terakhir sebelum GPS hilang</strong><small>${from[0].toFixed(6)}, ${from[1].toFixed(6)}</small><small><a href="${fromUrl}" target="_blank" rel="noreferrer">Buka di Google Maps ↗</a></small></div>`).addTo(highlight);
      const toMarker = L.circleMarker(to, { radius: 14, color: "#fff", weight: 3, fillColor: "#0f766e", fillOpacity: 1 });
      toMarker.bindPopup(`<div class="map-popup"><strong>Titik pertama setelah GPS kembali</strong><small>${to[0].toFixed(6)}, ${to[1].toFixed(6)}</small><small><a href="${toUrl}" target="_blank" rel="noreferrer">Buka di Google Maps ↗</a></small></div>`).addTo(highlight);
      bounds = L.latLngBounds([from, to]);
      popupLayer = gapLine;
    } else if (focusCoordinate) {
      target = [focusCoordinate.latitude, focusCoordinate.longitude];
      const url = `https://www.google.com/maps?q=${target[0]},${target[1]}`;
      const marker = L.circleMarker(target, { radius: 15, color: "#fff", weight: 3, fillColor: "#f97316", fillOpacity: 1 });
      marker.bindPopup(`<div class="map-popup"><strong>Titik anomali GPS</strong><small>${target[0].toFixed(6)}, ${target[1].toFixed(6)}</small><small><a href="${url}" target="_blank" rel="noreferrer">Buka di Google Maps ↗</a></small></div>`).addTo(highlight);
      popupLayer = marker;
    } else return;

    highlight.addTo(map);
    layers.current.focusAnomaly = highlight;
    map.invalidateSize({ pan: false });
    if (bounds && bounds.isValid()) {
      const diagonal = bounds.getNorthEast().distanceTo(bounds.getSouthWest());
      if (diagonal < 120) map.setView(target, 18, { animate: false });
      else map.fitBounds(bounds, { padding: [80, 80], maxZoom: 17, animate: false });
    } else {
      map.setView(target, 18, { animate: false });
    }
    popupLayer?.openPopup();
  }, [mapReady, focusVideoId, focusCoordinate?.latitude, focusCoordinate?.longitude, focusGpsGap?.fromCoordinate.latitude, focusGpsGap?.fromCoordinate.longitude, focusGpsGap?.toCoordinate.latitude, focusGpsGap?.toCoordinate.longitude, focusGpsGap?.gapSeconds, videoItems, mapSearchIndex, gpsAudit?.auditId, finalAudit?.finalAuditId]);

  const selectedVideo = videoItems.find((video) => video.videoId === selectedVideoId) ?? null;
  const selectedCustomer = gpsAudit.customers.find((customer) => customer.code === selectedCustomerCode) ?? null;
  const selectedVideosForCustomer = selectedCustomer ? videoItems.filter((video) => video.customerMatch?.customerCode === selectedCustomer.code) : [];
  const selectedVideoCustomer = selectedVideo && selectedVideo.customerMatch?.status === "PASS" && scopeCanLink
    ? gpsAudit.customers.find((customer) => customer.code === selectedVideo.customerMatch?.customerCode) ?? null
    : null;
  const selectedVideoBatchId = typeof finalAudit?.source?.videoBatchId === "string" ? finalAudit.source.videoBatchId : null;
  const selectedVideoStreamUrl = selectedVideo?.videoId && selectedVideoBatchId
    ? `/api/videos/batches/${encodeURIComponent(selectedVideoBatchId)}/videos/${encodeURIComponent(selectedVideo.videoId)}/stream`
    : null;

  const focusMapItem = (item: MapSearchItem) => {
    const map = mapInstance.current;
    if (!map) return;
    setSelectedStopId(null);
    setSelectedShortCandidateId(null);
    setSelectedVideoId(null);
    setSelectedCustomerCode(null);
    setSelectedTrackPoint(null);
    if (item.kind !== "GPS_POINT") layers.current.searchHighlight?.clearLayers();
    setMapSearch(item.title);
    setMapSearchOpen(false);
    let marker: any = null;
    const ensureLayer = (name: string) => {
      const layer = layers.current[name];
      if (layer && !map.hasLayer(layer)) map.addLayer(layer);
    };
    switch (item.kind) {
      case "CUSTOMER": {
        const customer = item.data as GpsAuditResult["customers"][number];
        setSelectedCustomerCode(customer.code);
        setShowCustomers(true);
        ensureLayer("customers");
        marker = customerMarkers.current.get(customer.code);
        break;
      }
      case "VIDEO": {
        const video = item.data as VideoAuditItem;
        setSelectedVideoId(video.videoId ?? null);
        setShowVideoPoints(true);
        ensureLayer("videos");
        marker = video.videoId ? videoMarkers.current.get(video.videoId) : null;
        break;
      }
      case "GPS_STOP": {
        const stop = item.data as GpsAuditResult["stops"][number];
        setSelectedStopId(stop.stopId);
        setShowStops(true);
        ensureLayer("stops");
        marker = stopMarkers.current.get(stop.stopId);
        break;
      }
      case "SHORT_STOP": {
        const candidate = item.data as GpsAuditResult["shortVisitCandidates"][number];
        setSelectedShortCandidateId(candidate.candidateId);
        setShowShortStops(true);
        ensureLayer("shorts");
        marker = shortStopMarkers.current.get(candidate.candidateId);
        break;
      }
      case "FACTORY":
        ensureLayer("factory");
        marker = factoryMarker.current;
        break;
      case "GPS_POINT": {
        setSelectedTrackPoint(item.data);
        setShowRoute(true);
        ensureLayer("route");
        const highlight = layers.current.searchHighlight;
        if (highlight) {
          highlight.clearLayers();
          const L = window.L;
          marker = L.circleMarker(item.position, {
            pane: "auditMarkerPane", radius: 9, color: "#ffffff", weight: 3,
            fillColor: "#2563eb", fillOpacity: 1, interactive: false, bubblingMouseEvents: false,
          }).bindPopup(`<div class="map-popup"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.subtitle)}</small></div>`);
          marker.addTo(highlight);
        }
        break;
      }
    }
    const target = marker?.getLatLng?.() ?? item.position;
    map.flyTo(target, Math.max(map.getZoom(), item.kind === "GPS_POINT" ? 17 : 17), { duration: 0.55 });
    if (marker?.openPopup) marker.openPopup();
  };

  // External focus requests use the same selection path as a user choosing a map-search result.
  useEffect(() => {
    if (!mapReady || !focusSearchQuery?.trim()) return;
    const query = focusSearchQuery.trim().toLocaleLowerCase("id-ID");
    const item = mapSearchIndex.find((entry) => entry.kind === "CUSTOMER" && (
      entry.title.toLocaleLowerCase("id-ID").startsWith(`${query} ·`) ||
      entry.searchText.toLocaleLowerCase("id-ID").includes(query)
    )) ?? mapSearchIndex.find((entry) => entry.kind === "GPS_STOP" && (
      entry.title.toLocaleLowerCase("id-ID").startsWith(`${query} ·`) ||
      entry.searchText.toLocaleLowerCase("id-ID").includes(query)
    ));
    if (item) focusMapItem(item);
  }, [mapReady, focusSearchQuery, mapSearchIndex]);

  return (
    <div className="map-workspace">
      <div className="map-summary-grid map-summary-grid-five">
        <div className="section-card map-summary-card"><span>GPS Track</span><strong>{gpsAudit.summary.gpsPoints.toLocaleString("id-ID")}</strong><small>titik · {gpsAudit.summary.gpsPathDistanceKm.toLocaleString("id-ID")} km</small></div>
        <div className="section-card map-summary-card"><span>Pelanggan</span><strong>{gpsAudit.customers.length}</strong><small>{gpsAudit.summary.agentCount} agen · {gpsAudit.summary.storeCount} toko</small></div>
        <div className="section-card map-summary-card"><span>Video GPS</span><strong>{validVideoItems.length}</strong><small>koordinat aktual tersedia</small></div>
        <div className="section-card map-summary-card"><span>Customer linked</span><strong>{finalAudit?.summary?.customerLinkedVideos ?? "—"}</strong><small>{scopeCanLink ? "match terverifikasi" : "belum dapat dicocokkan"}</small></div>
        <div className="section-card map-summary-card"><span>Tanggal audit</span><strong>{gpsAudit.summary.date ?? "—"}</strong><small>Audit ID: {gpsAudit.source.lenId || "belum dibuat"}</small></div>
      </div>
      {finalAudit && !scopeCanLink && <div className="map-integrity-warning"><strong>Lokasi video ditampilkan tanpa menghubungkannya ke pelanggan.</strong><span>{finalAudit.scopeCompatibility?.reason ?? `Kesamaan tanggal atau ID audit belum terverifikasi (${finalAudit.scopeCompatibility?.status ?? "UNVERIFIED"}).`} Marker video tetap terlihat dan dapat dicari satu per satu, tetapi tidak dihubungkan ke pelanggan sampai scope cocok.</span></div>}
      {!finalAudit && <div className="map-integrity-warning neutral"><strong>Final Audit belum tersedia.</strong><span>Peta menampilkan GPS Track, pelanggan, dan stop. Upload video, jalankan AI Review, lalu Final Audit untuk menampilkan koordinat aktual kunjungan.</span></div>}
      <div className="section-card map-panel">
        <div className="map-toolbar">
          <div><h3>Lokasi pelanggan dan bukti kunjungan</h3><p>Marker lingkaran menunjukkan Customer Location dari XLSX. Marker V menunjukkan Actual Visit Location dari video. Garis putus-putus hanya muncul untuk customer match yang terverifikasi.</p></div>
          <div className="map-layers">
            <label><input type="checkbox" checked={showRoute} onChange={(event) => setShowRoute(event.target.checked)} /> Rute GPS</label>
            <label><input type="checkbox" checked={showCustomers} onChange={(event) => setShowCustomers(event.target.checked)} /> Pelanggan</label>
            <label><input type="checkbox" checked={showVideoPoints} onChange={(event) => setShowVideoPoints(event.target.checked)} /> Lokasi video</label>
            <label><input type="checkbox" checked={showStops} onChange={(event) => setShowStops(event.target.checked)} /> Stop utama</label>
            <label><input type="checkbox" checked={showShortStops} onChange={(event) => setShowShortStops(event.target.checked)} /> Kandidat singkat</label>
          </div>
        </div>
        <div className="map-shop-search map-global-search">
          <label htmlFor="map-global-search-input">Cari semua titik di peta</label>
          <span className="map-search-scope-count">Mencakup {mapSearchIndex.length.toLocaleString("id-ID")} lokasi dan titik GPS dari seluruh layer.</span>
          <div className="map-shop-search-control">
            <span aria-hidden="true">⌕</span>
            <input
              id="map-global-search-input"
              type="search"
              value={mapSearch}
              placeholder="Cari pelanggan, agen, video, GPS stop, koordinat, atau waktu..."
              onFocus={() => setMapSearchOpen(true)}
              onChange={(event) => { setMapSearch(event.target.value); setMapSearchOpen(true); }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && mapSearchResults[0]) {
                  event.preventDefault();
                  focusMapItem(mapSearchResults[0]);
                }
                if (event.key === "Escape") setMapSearchOpen(false);
              }}
            />
            {mapSearch && <button type="button" aria-label="Hapus pencarian" onClick={() => { setMapSearch(""); setMapSearchOpen(false); }}>×</button>}
          </div>
          {mapSearchOpen && mapSearch.trim() && (
            <div className="map-shop-search-results map-global-search-results">
              {mapSearchResults.length > 0 ? mapSearchResults.map((item) => (
                <button type="button" key={item.key} onClick={() => focusMapItem(item)}>
                  <span><strong>{item.title}</strong><small>{item.subtitle}</small></span>
                  <small className={`map-search-kind ${item.kind.toLowerCase()}`}>{item.kind === "CUSTOMER" ? "PELANGGAN" : item.kind === "VIDEO" ? "VIDEO" : item.kind === "GPS_STOP" ? "GPS STOP" : item.kind === "SHORT_STOP" ? "KANDIDAT" : item.kind === "FACTORY" ? "PABRIK" : "GPS POINT"}</small>
                </button>
              )) : <p>Tidak ada titik peta yang cocok. Coba kode, nama, ID video, ID stop, waktu, atau koordinat.</p>}
              {mapSearchResults.length === 12 && <div className="map-search-result-note">Menampilkan 12 hasil pertama. Tambahkan kata kunci agar hasil lebih spesifik.</div>}
            </div>
          )}
        </div>
        <div className="map-legend map-legend-expanded">
          <span><i className="legend-dot route"/> Rute GPS</span><span><i className="legend-dot customer-source"/> Customer Location</span><span><i className="legend-dot video-source"/> Actual Visit Location</span><span><i className="legend-dot valid"/> Valid</span><span><i className="legend-dot invalid"/> Invalid</span><span><i className="legend-dot review"/> Review</span><span><i className="legend-dot factory"/> Factory</span><span><i className="legend-dot not-visited"/> Belum ada bukti</span>
        </div>
        <div className="leaflet-map-wrap">
          {routePositions.length > 0 ? <div ref={mapElement} className="leaflet-map"/> : <div className="map-empty">Tidak ada titik GPS dengan koordinat yang dapat dipetakan.</div>}
          {mapError && <div className="map-load-error">{mapError}</div>}
        </div>
        <p className="map-interpretation-note">Setelah scope cocok, warna marker pelanggan mengikuti status kunjungan: hijau VALID, merah INVALID, oranye REVIEW, abu-abu belum ada bukti video yang terhubung. Sebelum Final Audit terverifikasi, biru menandakan agen dan ungu menandakan toko. Warna marker video mengikuti status final masing-masing video.</p>
      </div>
      {selectedVideo && selectedVideo.coordinate && (
        <div className="section-card map-detail-card">
          <div className="map-detail-heading"><div><p className="eyebrow">ACTUAL VISIT LOCATION</p><h3>{selectedVideo.filename ?? selectedVideo.videoId}</h3><small>{selectedVideo.videoId} · {formatTime(selectedVideo.recordingTimestamp)}</small></div><StatusPill status={selectedVideo.finalStatus}/></div>
          {selectedVideoStreamUrl ? (
            <div className="map-video-player-block">
              <div><strong>Video kunjungan</strong><span>Putar bukti asli yang terkait dengan titik lokasi ini.</span></div>
              <video key={selectedVideo.videoId} className="map-video-player" controls playsInline preload="metadata" src={selectedVideoStreamUrl}>
                Browser tidak mendukung pemutaran video ini.
              </video>
            </div>
          ) : (
            <div className="map-video-unavailable"><strong>Video asli belum dapat diputar</strong><span>Referensi batch video tidak tersedia pada data Final Audit ini. Koordinat dan bukti audit tetap dapat diperiksa.</span></div>
          )}
          <div className="map-coordinate-grid">
            <div><span>Koordinat aktual dari video</span><strong>{selectedVideo.coordinate.latitude.toFixed(7)}, {selectedVideo.coordinate.longitude.toFixed(7)}</strong><small>Sumber: {coordinateSourceLabel(selectedVideo.coordinateSource)}</small><a href={mapsUrl(selectedVideo.coordinate.latitude, selectedVideo.coordinate.longitude)} target="_blank" rel="noreferrer">Buka Actual Visit Location di Google Maps ↗</a></div>
            <div><span>Customer Location</span>{selectedVideoCustomer ? <><strong>{formatCustomerId(selectedVideoCustomer.code, selectedVideoCustomer.type)} · {selectedVideoCustomer.name}</strong><small>{selectedVideoCustomer.latitude.toFixed(7)}, {selectedVideoCustomer.longitude.toFixed(7)}</small><a href={mapsUrl(selectedVideoCustomer.latitude, selectedVideoCustomer.longitude)} target="_blank" rel="noreferrer">Buka Customer Location di Google Maps ↗</a></> : <><strong>Belum terhubung</strong><small>{selectedVideo.customerMatch?.nearestCustomerCandidate ? `Kandidat terdekat: ${formatCustomerId(selectedVideo.customerMatch.nearestCustomerCandidate.customerCode, selectedVideo.customerMatch.nearestCustomerCandidate.customerType)} · ${selectedVideo.customerMatch.nearestCustomerCandidate.distanceMeters} m` : selectedVideo.customerMatch?.reason ?? "Pencocokan pelanggan tidak tersedia."}</small></>}</div>
          </div>
          <div className="map-detail-meta"><div><span>{selectedVideo.customerMatch?.status === "PASS" && scopeCanLink ? "Jarak ke pelanggan match" : "Jarak ke kandidat terdekat"}</span><strong>{selectedVideo.customerMatch?.distanceMeters == null ? "Tidak dihitung" : `${selectedVideo.customerMatch.distanceMeters} meter`}</strong></div><div><span>Location check</span><StatusPill status={selectedVideo.locationCheck?.status}/></div><div><span>GPS stop</span><strong>{selectedVideo.gpsStopMatch?.stopId ?? (selectedVideo.gpsStopMatch?.source === "VIDEO_LOCATION" ? "Video Location" : "Tidak match")}</strong><small>{selectedVideo.gpsStopMatch?.status ?? "—"}{selectedVideo.gpsStopMatch?.source === "VIDEO_LOCATION" ? " · tanpa KMZ stop" : ""}</small></div><div><span>Coordinate quality</span><StatusPill status={selectedVideo.coordinateQuality?.status}/></div></div>
          <div className="map-detail-reason"><strong>Alasan hasil audit</strong><p>{selectedVideo.finalReason ?? selectedVideo.locationCheck?.reason ?? "Tidak ada keterangan."}</p></div>
          <div className="map-detail-actions"><button className="button secondary small" onClick={() => { setSelectedVideoId(null); }}>Tutup detail</button></div>
        </div>
      )}
      {selectedCustomer && (
        <div className="section-card map-detail-card">
          <div className="map-detail-heading"><div><p className="eyebrow">CUSTOMER LOCATION</p><h3>{formatCustomerId(selectedCustomer.code, selectedCustomer.type)} · {selectedCustomer.name}</h3><small>Jenis pelanggan: {selectedCustomer.type}</small></div><StatusPill status={customerStatus.get(selectedCustomer.code) === "NOT_VISITED" ? "REVIEW" : customerStatus.get(selectedCustomer.code)}/></div>
          <div className="map-coordinate-grid single"><div><span>Koordinat resmi dari Customer Master</span><strong>{selectedCustomer.latitude.toFixed(7)}, {selectedCustomer.longitude.toFixed(7)}</strong><small>Geofence pelanggan: {gpsAudit.parameters.customerGeofenceM} meter</small><a href={mapsUrl(selectedCustomer.latitude, selectedCustomer.longitude)} target="_blank" rel="noreferrer">Buka Customer Location di Google Maps ↗</a></div></div>
          <div className="map-detail-reason"><strong>Bukti video terkait</strong>{selectedVideosForCustomer.length ? selectedVideosForCustomer.map((video) => <button className="map-related-video" key={video.videoId} onClick={() => { setSelectedCustomerCode(null); setSelectedVideoId(video.videoId ?? null); }}><span>{video.filename ?? video.videoId}</span><StatusPill status={video.finalStatus}/></button>) : <p>Belum ada video yang berhasil dicocokkan ke pelanggan ini. Ini bukan bukti bahwa pelanggan pasti tidak dikunjungi; periksa GPS stop dan daftar stop tanpa video.</p>}</div>
          <div className="map-detail-actions"><button className="button secondary small" onClick={() => setSelectedCustomerCode(null)}>Tutup detail</button></div>
        </div>
      )}
      {(selectedStop || selectedInferredStop) && (() => { const stop: any = selectedStop ?? selectedInferredStop; return <div className="section-card selected-stop-card"><div><p className="eyebrow">SELECTED GPS STOP</p><h3>{stop.stopId} · {stop.locationLabel}</h3><p>{formatTime(stop.startTime)} — {formatTime(stop.endTime)}</p>{stop.gpsConfidence === "LOW" && <small>Rentang GPS Gap digabung ke GPS Stop · confidence rendah · perlu verifikasi manual</small>}</div><div><span>Koordinat GPS stop</span><strong>{stop.center.latitude.toFixed(7)}, {stop.center.longitude.toFixed(7)}</strong></div><div><span>Durasi</span><strong>{stop.durationDisplay}</strong></div><div><span>Kepatuhan</span><strong>{String(stop.stopCompliance).replaceAll("_", " ")}</strong></div><div><span>GPS confidence</span><strong>{stop.gpsConfidence}</strong></div><a className="button secondary small" href={mapsUrl(stop.center.latitude, stop.center.longitude)} target="_blank" rel="noreferrer">Google Maps ↗</a><button className="button secondary small" onClick={() => setSelectedStopId(null)}>Tutup</button></div>; })()}
      {selectedShortCandidate && <div className="section-card selected-stop-card"><div><p className="eyebrow">SELECTED SHORT VISIT CANDIDATE</p><h3>{selectedShortCandidate.candidateId}</h3><p>{formatTime(selectedShortCandidate.startTime)} — {formatTime(selectedShortCandidate.endTime)}</p></div><div><span>Koordinat kandidat</span><strong>{selectedShortCandidate.center.latitude.toFixed(7)}, {selectedShortCandidate.center.longitude.toFixed(7)}</strong></div><div><span>Durasi</span><strong>{selectedShortCandidate.durationDisplay}</strong></div><div><span>Pelanggan terkait</span><strong>{selectedShortCandidate.matchedCustomers.map((customer) => formatCustomerId(customer.code, customer.type)).join(", ") || "Belum teridentifikasi"}</strong></div><a className="button secondary small" href={mapsUrl(selectedShortCandidate.center.latitude, selectedShortCandidate.center.longitude)} target="_blank" rel="noreferrer">Google Maps ↗</a><button className="button secondary small" onClick={() => setSelectedShortCandidateId(null)}>Tutup</button></div>}
      {selectedTrackPoint && <div className="section-card selected-stop-card"><div><p className="eyebrow">SELECTED GPS TRACK POINT</p><h3>GPS Track Point #{selectedTrackPoint.pointNumber}</h3><p>{selectedTrackPoint.trackName} · {formatTime(selectedTrackPoint.timestamp)}</p></div><div><span>Koordinat GPS</span><strong>{selectedTrackPoint.latitude.toFixed(7)}, {selectedTrackPoint.longitude.toFixed(7)}</strong></div><div><span>Kecepatan</span><strong>{selectedTrackPoint.speedMps == null ? "—" : `${selectedTrackPoint.speedMps.toFixed(2)} m/s`}</strong></div><div><span>Akurasi horizontal</span><strong>{selectedTrackPoint.horizontalAccuracyM == null ? "—" : `${selectedTrackPoint.horizontalAccuracyM} m`}</strong></div><a className="button secondary small" href={mapsUrl(selectedTrackPoint.latitude, selectedTrackPoint.longitude)} target="_blank" rel="noreferrer">Google Maps ↗</a><button className="button secondary small" onClick={() => { setSelectedTrackPoint(null); layers.current.searchHighlight?.clearLayers(); }}>Tutup</button></div>}
    </div>
  );
}
