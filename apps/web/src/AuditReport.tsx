import { useEffect, useMemo, useState } from "react";
import { toBlob, toJpeg } from "html-to-image";
import { listReviewCases, type AuditRunRecord, type GpsAuditResult } from "./lib/api";

type Props = { auditId: string | null; gpsAudit: GpsAuditResult | null; finalAudit: Record<string, any> | null; auditRun?: Partial<Pick<AuditRunRecord, "salesName" | "lenName" | "lenId" | "vehicleName" | "driverName" | "auditDate" | "createdAt">> | null };
function parseDate(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
function fmtDate(value?: string | null) {
  if (!value) return "—";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(dateOnly ? `${value}T00:00:00+07:00` : value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "short", year: "numeric" }).format(date);
}
function fmtTime(value?: string | null) {
  const date = parseDate(value);
  return date ? new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date).replace(":", ".") : "—";
}
function fmt(value?: string | null) {
  if (!value) return "—";
  return parseDate(value) ? `${fmtDate(value)} · ${fmtTime(value)}` : value;
}
function fmtPeriod(start?: string | null, end?: string | null) {
  if (!start || !end) return `${fmt(start)} – ${fmt(end)}`;
  const a = parseDate(start); const b = parseDate(end);
  if (!a || !b) return `${fmt(start)} – ${fmt(end)}`;
  const key = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  return key(a) === key(b) ? `${fmtDate(start)} · ${fmtTime(start)}–${fmtTime(end)}` : `${fmt(start)} – ${fmt(end)}`;
}
function customerKey(code: unknown, type: unknown) { return `${String(code ?? "").trim()}::${String(type ?? "").trim()}`; }
function money(value: number) { return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value); }
function durationLabel(minutes: number) { return `${Math.floor(minutes / 60)} jam ${Math.round(minutes % 60)} menit`; }
export function AuditReport({ auditId, gpsAudit, finalAudit, auditRun = null }: Props) {
  const [reviewCases, setReviewCases] = useState<Awaited<ReturnType<typeof listReviewCases>>>([]);
  const [, setLoading] = useState(false);
  useEffect(() => {
    let active = true;
    if (!auditId) { setReviewCases([]); return; }
    setLoading(true);
    const loadAllCases = async () => {
      const all: Awaited<ReturnType<typeof listReviewCases>> = [];
      let offset = 0;
      while (true) {
        const page = await listReviewCases({ auditId, includeInactive: true, limit: 200, offset });
        all.push(...page);
        if (page.length < 200) break;
        offset += page.length;
      }
      return all;
    };
    loadAllCases()
      .then((rows) => { if (active) setReviewCases(rows); })
      .catch(() => { if (active) setReviewCases([]); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [auditId, finalAudit?.finalAuditId]);

  type ReportVideo = Record<string, any> & {
    videoId: string;
    recordingTimestamp?: string | null;
    filename?: string | null;
    manualVerification?: { notes?: string | null } | null;
    finalReason?: string | null;
    customerMatch?: Record<string, any> | null;
  };
  const videos = Array.isArray(finalAudit?.videos) ? finalAudit.videos as ReportVideo[] : [];
  const videoCases = useMemo(() => new Map(reviewCases.filter((row) => row.subjectType === "VIDEO").map((row) => [row.subjectId, row])), [reviewCases]);
  const effectiveVideos = useMemo(() => videos.map((video) => {
    const review = videoCases.get(String(video.videoId));
    const overrides = review?.manualOverrides ?? {};
    const finalStatus = overrides.decision === "VALID" || overrides.decision === "INVALID" ? overrides.decision : String(video.finalStatus ?? "REVIEW").toUpperCase();
    const manualCustomer = overrides.manualCustomerMatch;
    const customerMatch = manualCustomer?.customerCode
      ? { ...(video.customerMatch ?? {}), status: overrides.customerMatch ?? "PASS", customerCode: manualCustomer.customerCode, customerType: manualCustomer.customerType, customerName: manualCustomer.customerName }
      : overrides.customerMatch === "FAIL" ? { ...(video.customerMatch ?? {}), status: "FAIL" } : video.customerMatch;
    return { ...video, finalStatus, customerMatch, reviewCase: review ?? null };
  }), [videos, videoCases]);
  // First/last visit are based on the actual video coordinate matching a customer
  // geofence (Customer Match PASS), independent of the visual final decision.
  // This intentionally does not require the video itself to be VALID.
  const customerAreaVisits = useMemo(() => effectiveVideos
    .filter((video) => video.customerMatch?.status === "PASS"
      && Boolean(video.customerMatch?.customerCode)
      && Boolean(parseDate(video.recordingTimestamp)))
    .sort((left, right) => Date.parse(String(left.recordingTimestamp)) - Date.parse(String(right.recordingTimestamp))), [effectiveVideos]);
  const firstCustomerVisit = customerAreaVisits[0] ?? null;
  const lastCustomerVisit = customerAreaVisits[customerAreaVisits.length - 1] ?? null;
  const customerVisitLabel = (video: ReportVideo | null) => video
    ? `${video.customerMatch?.customerCode ?? ""}${video.customerMatch?.customerType ?? ""} · ${video.customerMatch?.customerName ?? "Nama pelanggan tidak tersedia"}`
    : "Belum tersedia";

  const customers = gpsAudit?.customers ?? [];
  const visitedKeys = useMemo(() => new Set(effectiveVideos
    .filter((video) => {
      const customerLinked = String(video.customerMatch?.status ?? "").toUpperCase() === "PASS"
        && Boolean(video.customerMatch?.customerCode);
      if (!customerLinked) return false;
      if (video.finalStatus === "VALID") return true;
      // An INVALID video still proves that a video is linked to the visit once
      // a supervisor has completed its investigation. It remains INVALID in the
      // video findings; only the separate "no linked video" visit finding closes.
      return video.finalStatus === "INVALID"
        && video.reviewCase?.reviewStatus === "DECIDED"
        && video.reviewCase?.manualOverrides?.decision === "INVALID";
    })
    .map((video) => customerKey(video.customerMatch?.customerCode, video.customerMatch?.customerType))), [effectiveVideos]);
  const unvisitedCustomers = customers.filter((customer) => !visitedKeys.has(customerKey(customer.code, customer.type)));
  const customerVisitCases = useMemo(() => new Map(reviewCases.filter((row) => row.subjectType === "CUSTOMER_VISIT").map((row) => [row.subjectId, row])), [reviewCases]);

  const invalidVideos = effectiveVideos.filter((video) => video.finalStatus === "INVALID");
  const invalidStops = reviewCases.filter((row) => row.subjectType === "GPS_STOP" && row.humanDecision === "CONFIRMED_VIOLATION").map((row) => {
    const stop = row.payload?.stop ?? {};
    const actualMinutes = Math.max(0, Number(stop.durationSeconds ?? 0) / 60);
    const allowedMinutes = Math.max(0, Number(stop.allowedDurationMinutes ?? 0));
    const outside = String(stop.locationClassification ?? "") === "OUTSIDE_CUSTOMER_AREA" || String(stop.stopCompliance ?? "") === "OUTSIDE_ZONE";
    const linked = row.manualOverrides?.manualCustomerMatch;
    const customersInStop = Array.isArray(stop.matchedCustomers) ? stop.matchedCustomers : [];
    const linkedIsAgent = linked && (gpsAudit?.parameters?.agentTypes ?? ["A", "S", "WS"]).map((value: unknown) => String(value).toUpperCase()).includes(String(linked.customerType ?? "").toUpperCase());
    const effectiveAllowedMinutes = linked ? (linkedIsAgent ? 15 : 10) : allowedMinutes;
    const effectiveOutside = outside && !linked;
    const exceedsThreshold = actualMinutes > effectiveAllowedMinutes;
    // Threshold determines whether the stop is a violation; once exceeded, count the full actual duration.
    const violationMinutes = effectiveOutside || exceedsThreshold ? actualMinutes : 0;
    const related = linked ? `${linked.customerCode}${linked.customerType ?? ""} · ${linked.customerName ?? ""}` : customersInStop.map((item: any) => `${item.code}${item.type ?? ""} · ${item.name}`).join(", ") || "Di luar area pelanggan";
    return { row, stop, actualMinutes, allowedMinutes: effectiveAllowedMinutes, violationMinutes, related };
  });
  const invalidGpsAnomalies = reviewCases.filter((row) => ["GPS_GAP", "GPS_FROZEN", "GPS_JUMP", "GPS_ACCURACY", "GPS_MOCK"].includes(row.subjectType) && row.humanDecision === "CONFIRMED_VIOLATION");
  const gpsAnomalyMinutes = (row: typeof invalidGpsAnomalies[number]) => {
    if (row.subjectType === "GPS_GAP") return Math.max(0, Number(row.payload?.gapSeconds ?? 0) / 60);
    if (row.subjectType === "GPS_JUMP" && row.payload?.startTime && row.payload?.endTime) return Math.max(0, (Date.parse(row.payload.endTime) - Date.parse(row.payload.startTime)) / 60000);
    return 0;
  };
  const invalidGpsGapMinutes = invalidGpsAnomalies.reduce((sum, row) => sum + gpsAnomalyMinutes(row), 0);
  const totalViolationStopMinutes = invalidStops.reduce((sum, item) => sum + item.violationMinutes, 0) + invalidGpsGapMinutes;
  const penalty = totalViolationStopMinutes > 90 ? Math.ceil((totalViolationStopMinutes - 90) / 30) * 5000 : 0;
  const invalidMissingVisits = unvisitedCustomers.filter((customer) => customerVisitCases.get(`${customer.code}:${customer.type}`)?.humanDecision === "CONFIRMED_VIOLATION");
  const reportedUnvisitedCustomers = invalidMissingVisits;
  const totalReportedVisited = Math.max(0, customers.length - reportedUnvisitedCustomers.length);
  const pending = reviewCases.filter((row) => row.isActive && row.reviewStatus !== "DECIDED").length;
  const canFinalize = pending === 0 && finalAudit?.scopeCompatibility?.status === "MATCH" && finalAudit?.mode !== "SIMULATION";
  const reportNumber = `PB-AUDIT-${String(gpsAudit?.summary?.date ?? "").replaceAll("-", "")}-${String(auditId ?? "").slice(-8)}`;
  const auditDate = auditRun?.createdAt ?? null;
  const visitDate = gpsAudit?.summary?.date ?? auditRun?.auditDate ?? null;

  const reportJson = {
    reportNumber, auditId, auditDate, visitDate,
    salesName: auditRun?.salesName ?? null,
    len: auditRun?.lenName ?? auditRun?.lenId ?? gpsAudit?.source?.lenId ?? null,
    vehicle: auditRun?.vehicleName ?? null,
    firstCustomerVisit: firstCustomerVisit ? { time: firstCustomerVisit.recordingTimestamp, customerCode: firstCustomerVisit.customerMatch?.customerCode ?? null, customerType: firstCustomerVisit.customerMatch?.customerType ?? null, customerName: firstCustomerVisit.customerMatch?.customerName ?? null } : null,
    lastCustomerVisit: lastCustomerVisit ? { time: lastCustomerVisit.recordingTimestamp, customerCode: lastCustomerVisit.customerMatch?.customerCode ?? null, customerType: lastCustomerVisit.customerMatch?.customerType ?? null, customerName: lastCustomerVisit.customerMatch?.customerName ?? null } : null,
    trackingPeriod: { start: gpsAudit?.summary?.startTime ?? null, end: gpsAudit?.summary?.endTime ?? null },
    summary: { totalCustomers: customers.length, visited: totalReportedVisited, notVisited: reportedUnvisitedCustomers.length, invalidVisits: invalidVideos.length },
    stopRecap: { violationMinutes: totalViolationStopMinutes, toleranceMinutes: 90, penalty },
    notVisitedCustomers: reportedUnvisitedCustomers.map((customer) => ({ code: customer.code, type: customer.type, name: customer.name, investigation: customerVisitCases.get(`${customer.code}:${customer.type}`) ?? null })),
    invalidVideos, invalidStops: invalidStops.map(({ row, stop, actualMinutes, allowedMinutes, violationMinutes, related }) => ({ caseId: row.caseId, stop, actualMinutes, allowedMinutes, violationMinutes, related, notes: row.notes })),
    invalidGpsAnomalies,
    finalAudit, gpsAudit, reviewCases,
  };
  const downloadJson = () => {
    const blob = new Blob([JSON.stringify(reportJson, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob); const link = document.createElement("a");
    link.href = url; link.download = `final-audit-report-${auditId}.json`; link.click(); URL.revokeObjectURL(url);
  };
  const copyJpg = async () => {
    const node = document.querySelector<HTMLElement>(".report-document");
    if (!node) return;

    const downloadJpgFallback = async (reason: string) => {
      const dataUrl = await toJpeg(node, { pixelRatio: 2, backgroundColor: "#ffffff", cacheBust: true, quality: 0.95 });
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = `final-audit-report-${auditId}.jpg`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.alert(`Browser tidak mengizinkan copy gambar (${reason}). File JPG laporan sudah diunduh. Buka file tersebut lalu salin/tempel sesuai kebutuhan.`);
    };

    if (!window.isSecureContext || !navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      try {
        await downloadJpgFallback("clipboard gambar membutuhkan HTTPS atau localhost");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Gagal membuat file JPG.";
        window.alert(`Clipboard tidak tersedia dan export JPG gagal. ${message}`);
      }
      return;
    }

    try {
      // Clipboard API accepts PNG for broad browser interoperability.
      const imageBlob = toBlob(node, { pixelRatio: 2, backgroundColor: "#ffffff", cacheBust: true })
        .then((blob) => {
          if (!blob) throw new Error("Gagal membuat gambar laporan.");
          return blob;
        });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": imageBlob })]);
      window.alert("Gambar laporan berhasil disalin ke clipboard. Kamu bisa langsung paste (Ctrl+V / Cmd+V).");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Izin clipboard ditolak atau browser tidak mendukung penyalinan gambar.";
      try {
        await downloadJpgFallback(message);
      } catch (fallbackError) {
        const fallbackMessage = fallbackError instanceof Error ? fallbackError.message : "Gagal membuat file JPG.";
        window.alert(`Gagal menyalin gambar dan membuat fallback JPG. ${fallbackMessage}`);
      }
    }
  };

  if (!auditId || !gpsAudit || !finalAudit) return <div className="section-card empty-state"><div className="empty-icon">▤</div><h2>Laporan belum tersedia</h2><p>Pilih audit dari Audit History atau selesaikan GPS Audit, Video Review, dan Final Audit terlebih dahulu.</p></div>;

  return <div className="audit-report-page">
    <div className="page-heading no-print"><div><p className="eyebrow">OFFICIAL AUDIT OUTPUT</p><h1>Final Audit Report</h1><p className="muted">Kesimpulan kinerja sales berdasarkan bukti kunjungan, temuan GPS, dan keputusan investigasi.</p></div><div className="page-heading-actions"><button className="button secondary" onClick={() => void copyJpg()} disabled={!canFinalize}>Copy JPG</button><button className="button secondary" onClick={downloadJson} disabled={!canFinalize}>Download JSON</button><button className="button primary" onClick={() => window.print()} disabled={!canFinalize}>Cetak / Simpan PDF</button></div></div>
    <div className="section-card report-document">
      <header className="report-header"><div><p className="eyebrow">PT PUTRA BUANA BERSAMA</p><h1>LAPORAN AUDIT KINERJA SALES</h1><p>Nomor laporan: {reportNumber}</p></div><span className={`status-pill ${canFinalize ? "green" : "amber"}`}>{canFinalize ? "SIAP DITERBITKAN" : "DRAFT / PERLU PENYELESAIAN"}</span></header>
      <div className="report-meta-grid"><div><span>Tanggal audit</span><strong>{fmtDate(auditDate)}</strong></div><div><span>Tanggal kunjungan</span><strong>{fmtDate(visitDate)}</strong></div><div><span>LEN</span><strong>{auditRun?.lenName ?? auditRun?.lenId ?? gpsAudit.source?.lenId ?? "—"}</strong></div><div><span>Nama Sales</span><strong>{auditRun?.salesName ?? "—"}</strong></div><div><span>Kendaraan</span><strong>{auditRun?.vehicleName ?? "—"}</strong></div><div><span>Nama Sopir</span><strong>{auditRun?.driverName ?? "—"}</strong></div><div><span>Kunjungan pertama</span><strong>{firstCustomerVisit ? fmtTime(firstCustomerVisit.recordingTimestamp) : "Belum tersedia"}</strong><small>{customerVisitLabel(firstCustomerVisit)}</small></div><div><span>Kunjungan terakhir</span><strong>{lastCustomerVisit ? fmtTime(lastCustomerVisit.recordingTimestamp) : "Belum tersedia"}</strong><small>{customerVisitLabel(lastCustomerVisit)}</small></div><div><span>Periode tracking</span><strong>{fmtPeriod(gpsAudit.summary?.startTime, gpsAudit.summary?.endTime)}</strong></div></div>
      <h2>1. Ringkasan Audit</h2>
      <div className="report-kpi-grid"><div><span>Total Pelanggan</span><strong>{customers.length}</strong></div><div><span>Tidak Dikunjungi</span><strong>{reportedUnvisitedCustomers.length}</strong></div><div><span>Kunjungan Tidak Valid</span><strong>{invalidVideos.length}</strong></div></div>
      <h2>2. Rekap Pelanggaran Waktu</h2>
      <div className="report-kpi-grid"><div><span>Total waktu stop melanggar</span><strong>{durationLabel(totalViolationStopMinutes)}</strong></div><div><span>Batas toleransi</span><strong>90 menit</strong></div><div><span>Total penalti</span><strong>{money(penalty)}</strong></div></div>
      <h2>3. Pelanggan Tidak Dikunjungi</h2>
      <div className="audit-table-wrap"><table className="audit-table"><thead><tr><th>Kode</th><th>Nama</th><th>Status</th><th>Alasan</th></tr></thead><tbody>{reportedUnvisitedCustomers.map((customer) => { const item = customerVisitCases.get(`${customer.code}:${customer.type}`); return <tr key={`${customer.code}-${customer.type}`}><td><strong>{customer.code}{customer.type}</strong></td><td>{customer.name}</td><td><span className="status-pill red">TIDAK DIKUNJUNGI</span></td><td>{item?.notes || item?.systemReason || "Tidak ada bukti kunjungan yang valid."}</td></tr>; })}{reportedUnvisitedCustomers.length === 0 && <tr><td colSpan={4}>Tidak ada pelanggan yang ditetapkan tidak dikunjungi.</td></tr>}</tbody></table></div>
      <h2>4. Kunjungan Tidak Valid</h2>
      <div className="audit-table-wrap"><table className="audit-table"><thead><tr><th>Kode</th><th>Nama</th><th>Waktu</th><th>Bukti</th><th>Alasan</th></tr></thead><tbody>{invalidVideos.map((video) => <tr key={video.videoId}><td><strong>{video.customerMatch?.customerCode ? `${video.customerMatch.customerCode}${video.customerMatch.customerType ?? ""}` : "—"}</strong></td><td>{video.customerMatch?.customerName ?? "Tidak terhubung"}</td><td>{fmt(video.recordingTimestamp)}</td><td>{video.filename || video.videoId || "—"}</td><td>{video.manualVerification?.notes ?? video.finalReason ?? "Kriteria audit tidak terpenuhi."}</td></tr>)}{invalidVideos.length === 0 && <tr><td colSpan={5}>Tidak ada kunjungan yang diputuskan tidak valid.</td></tr>}</tbody></table></div>
      <h2>5. Daftar Pelanggaran Waktu</h2>
      <div className="audit-table-wrap"><table className="audit-table"><thead><tr><th>Temuan</th><th>Lokasi / Jenis</th><th>Batas</th><th>Waktu pelanggaran</th><th>Periode</th><th>Keputusan</th></tr></thead><tbody>
        {invalidStops.map(({ row, stop, allowedMinutes, violationMinutes }) => <tr key={row.caseId}><td><strong>{row.subjectId}</strong></td><td>{stop.locationLabel ?? "Lokasi stop"}<small>{row.manualOverrides?.manualCustomerMatch ? `${row.manualOverrides.manualCustomerMatch.customerCode}${row.manualOverrides.manualCustomerMatch.customerType ?? ""} · ${row.manualOverrides.manualCustomerMatch.customerName ?? ""}` : (stop.matchedCustomers ?? []).map((item: any) => `${item.code}${item.type} · ${item.name}`).join(", ") || "Di luar area pelanggan"}</small></td><td>{allowedMinutes ? `${allowedMinutes} menit` : "Tidak ada"}</td><td><strong>{violationMinutes.toFixed(1)} menit</strong></td><td>{fmtPeriod(stop.startTime, stop.endTime)}</td><td>{row.notes || "Pelanggaran dikonfirmasi"}</td></tr>)}
        {invalidGpsAnomalies.map((row) => { const minutes = gpsAnomalyMinutes(row); const start = row.payload?.startTime ?? row.payload?.timestamp; const end = row.payload?.endTime ?? row.payload?.timestamp; return <tr key={`gps-${row.caseId}`}><td><strong>{row.subjectId || row.title || "Anomali GPS"}</strong></td><td>{row.title || row.subjectType.replace("GPS_", "GPS ")}</td><td>—</td><td><strong>{minutes.toFixed(1)} menit</strong></td><td>{start && end ? fmtPeriod(start, end) : fmt(start)}</td><td>{row.notes || row.systemReason || "Pelanggaran GPS dikonfirmasi"}</td></tr>; })}
        {invalidStops.length === 0 && invalidGpsAnomalies.length === 0 && <tr><td colSpan={6}>Tidak ada pelanggaran waktu yang dikonfirmasi.</td></tr>}
      </tbody></table></div>
      <div className="report-signatures"><div><span>Disusun oleh</span><strong>GPS Sales Audit System</strong><small>{fmt(new Date().toISOString())}</small></div><div><span>Diperiksa / disahkan oleh</span><strong>________________________</strong><small>Nama dan tanda tangan Supervisor</small></div></div>
    </div>
  </div>;
}
