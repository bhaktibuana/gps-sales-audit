import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AuthenticatedVideo } from "./AuthenticatedVideo";
import { MapViewer } from "./MapViewer";
import type { GpsAuditResult } from "./lib/api";
import {
  decideReviewCase,
  getReviewCase,
  getReviewQueueSummary,
  listReviewCases,
  saveReviewCaseOverrides,
  saveReviewCaseCustomerLink,
  finalizeAudit,
  reopenAudit,
  type AuthUser,
  type ReviewCaseRecord,
  type ReviewQueueSummary,
} from "./lib/api";

type Decision = "CONFIRMED_VIOLATION" | "EXCUSED" | "DISMISSED" | "NEEDS_EVIDENCE" | "IGNORED";
type ReasonCode = "STORE_CLOSED" | "SUPERVISOR_INSTRUCTION" | "EMERGENCY" | "GPS_INACCURACY" | "FIELD_CONDITION" | "FALSE_POSITIVE" | "INSUFFICIENT_EVIDENCE" | "WRONG_UPLOAD" | "NOT_VISIT_VIDEO" | "OTHER";
type Category = "ALL" | "GPS" | "VIDEO" | "VISIT" | "SHORT_VISIT" | "SCOPE";

const decisionLabels: Record<Decision, string> = {
  CONFIRMED_VIOLATION: "INVALID · Pelanggaran",
  EXCUSED: "VALID · Dikecualikan",
  DISMISSED: "VALID · Bukan pelanggaran",
  NEEDS_EVIDENCE: "Minta bukti tambahan",
  IGNORED: "Abaikan temuan",
};
const reasonLabels: Record<ReasonCode, string> = {
  STORE_CLOSED: "Toko tutup",
  SUPERVISOR_INSTRUCTION: "Instruksi supervisor",
  EMERGENCY: "Keadaan darurat",
  GPS_INACCURACY: "Ketidakakuratan GPS",
  FIELD_CONDITION: "Kondisi lapangan / antrean toko",
  FALSE_POSITIVE: "False positive / temuan keliru",
  INSUFFICIENT_EVIDENCE: "Bukti belum cukup",
  WRONG_UPLOAD: "Salah upload / video LEN lain", NOT_VISIT_VIDEO: "Bukan video kunjungan (promosi/testing)", OTHER: "Alasan lainnya",
};
const categoryLabels: Record<Exclude<Category, "ALL">, string> = {
  GPS: "GPS dan geofence",
  VIDEO: "Bukti video",
  VISIT: "Kunjungan tanpa video terhubung",
  SHORT_VISIT: "Short Visit",
  SCOPE: "Data Mismatch",
};

function prettyStatus(value?: string | null): string {
  if (!value) return "Belum dinilai";
  return value.replaceAll("_", " ").toLocaleLowerCase("id-ID").replace(/^./, (c) => c.toUpperCase());
}
function formatDate(value?: string | null): string {
  if (!value) return "Waktu tidak tersedia";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });
}
function coordinateOf(payload: Record<string, any>): { latitude: number; longitude: number } | null {
  const source = payload.video ?? payload.stop ?? payload.candidate ?? payload.customer ?? payload;
  const point = source?.coordinate ?? source?.center;
  return typeof point?.latitude === "number" && typeof point?.longitude === "number" ? point : null;
}
function categoryIcon(category: string): string {
  if (category === "VIDEO" || category === "SCOPE") return "▶";
  if (category === "SHORT_VISIT") return "⌁";
  return "⌖";
}
function outcomeLabel(item: ReviewCaseRecord): string {
  if (item.humanDecision === "IGNORED") return "Diabaikan";
  const manual = item.manualOverrides?.decision;
  if (manual === "VALID") return "VALID";
  if (manual === "INVALID" || item.humanDecision === "CONFIRMED_VIOLATION") return "INVALID";
  if (["DISMISSED", "EXCUSED"].includes(String(item.humanDecision ?? ""))) return "VALID";
  if (!item.isActive) return "Arsip";
  return item.reviewStatus === "NEEDS_EVIDENCE" ? "Butuh bukti" : item.reviewStatus === "DECIDED" ? "VALID" : "PENDING";
}
function outcomeTone(item: ReviewCaseRecord): string {
  const label = outcomeLabel(item);
  return label === "INVALID" ? "red" : label === "VALID" || label === "Diabaikan" ? "green" : "amber";
}

const emptySummary: ReviewQueueSummary = {
  total: 0,
  byCategory: { GPS: 0, VIDEO: 0, VISIT: 0, SHORT_VISIT: 0, SCOPE: 0 },
  byStatus: { OPEN: 0, NEEDS_EVIDENCE: 0, DECIDED: 0 },
  includeInactive: false,
};

export function ReviewQueue({ user, auditId, auditStatus, onOpenMap, onOverrideSaved, onDecisionSaved, onAuditFinalized, gpsAudit = null, finalAudit = null, onIgnored, focusVideoId = null, focusCoordinate = null, focusGpsGap = null }: { user: AuthUser; auditId?: string | null; auditStatus?: string | null; focusVideoId?: string | null; focusCoordinate?: { latitude: number; longitude: number } | null; focusGpsGap?: { fromCoordinate: { latitude: number; longitude: number }; toCoordinate: { latitude: number; longitude: number }; startTime?: string; endTime?: string; gapSeconds?: number } | null; gpsAudit?: GpsAuditResult | null; finalAudit?: Record<string, any> | null; onIgnored?: (row: ReviewCaseRecord) => void; onOpenMap?: (videoId: string, coordinate?: { latitude: number; longitude: number }, gpsGap?: { fromCoordinate: { latitude: number; longitude: number }; toCoordinate: { latitude: number; longitude: number }; startTime?: string; endTime?: string; gapSeconds?: number } | null) => void; onOverrideSaved?: (row: ReviewCaseRecord) => void; onDecisionSaved?: (row: ReviewCaseRecord) => void; onAuditFinalized?: (record: import("./lib/api").AuditRunRecord) => void }) {
  const mapSectionRef = useRef<HTMLElement | null>(null);
  const [cases, setCases] = useState<ReviewCaseRecord[]>([]);
  const [summary, setSummary] = useState<ReviewQueueSummary>(emptySummary);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReviewCaseRecord | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [mapFocusSearchQuery, setMapFocusSearchQuery] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState("OPEN");
  const [categoryFilter, setCategoryFilter] = useState<Category>("ALL");
  const [includeInactive, setIncludeInactive] = useState(false);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [decision, setDecision] = useState<Decision>("CONFIRMED_VIOLATION");
  const [reasonCode, setReasonCode] = useState<ReasonCode>("OTHER");
  const [notes, setNotes] = useState("");
  const [overrideValues, setOverrideValues] = useState<Record<string, "PASS" | "FAIL">>({});
  const [visitDecision, setVisitDecision] = useState<"VALID" | "INVALID">("INVALID");
  const [overrideNotes, setOverrideNotes] = useState("");
  const [manualCustomerCode, setManualCustomerCode] = useState("");
  const [gpsCustomerLinkNotes, setGpsCustomerLinkNotes] = useState("");
  const [mapCases, setMapCases] = useState<ReviewCaseRecord[]>([]);
  const [ignoreReason, setIgnoreReason] = useState<"WRONG_UPLOAD" | "NOT_VISIT_VIDEO">("WRONG_UPLOAD");
  const [ignoreNotes, setIgnoreNotes] = useState("");
  const [evidenceVideoId, setEvidenceVideoId] = useState("");
  const [auditFinalized, setAuditFinalized] = useState(auditStatus === "FINALIZED");
  const [finalizingAudit, setFinalizingAudit] = useState(false);

  useEffect(() => { setAuditFinalized(auditStatus === "FINALIZED"); }, [auditStatus]);
  const canDecide = user.role === "ADMIN" || user.role === "SUPERVISOR";
  async function publishAudit() {
    if (!auditId || !window.confirm("Terbitkan Final Audit Report? Setelah diterbitkan, seluruh keputusan dan data audit akan dikunci.")) return;
    setFinalizingAudit(true); setError(null); setNotice(null);
    try {
      const finalizedRecord = await finalizeAudit(auditId);
      setAuditFinalized(finalizedRecord.status === "FINALIZED");
      onAuditFinalized?.(finalizedRecord);
      setNotice("Audit berhasil diterbitkan. Seluruh keputusan dan data audit sekarang terkunci.");
    } catch (err) { setError(err instanceof Error ? err.message : "Gagal menerbitkan audit."); }
    finally { setFinalizingAudit(false); }
  }

  async function reopenPublishedAudit() {
    if (!auditId || !window.confirm("Buka kembali audit yang sudah diterbitkan? Kunci audit akan dilepas sehingga keputusan dan data investigasi dapat diedit. Riwayat penerbitan tetap disimpan.")) return;
    setFinalizingAudit(true); setError(null); setNotice(null);
    try {
      const reopenedRecord = await reopenAudit(auditId);
      setAuditFinalized(false);
      onAuditFinalized?.(reopenedRecord);
      setNotice("Audit berhasil dibuka kembali. Data investigasi sekarang dapat dikoreksi. Terbitkan ulang setelah selesai.");
      await refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "Gagal membuka kembali audit."); }
    finally { setFinalizingAudit(false); }
  }

  const refresh = useCallback(async () => {
    if (!auditId) { setCases([]); setMapCases([]); setSummary(emptySummary); setSelectedId(null); setSelected(null); setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      const [rows, counts] = await Promise.all([
        listReviewCases({
          search: search || undefined,
          auditId: auditId || undefined,
          status: statusFilter === "ALL" ? undefined : statusFilter,
          category: categoryFilter === "ALL" ? undefined : categoryFilter,
          includeInactive,
          limit: 200,
        }),
        getReviewQueueSummary({ search: search || undefined, auditId: auditId || undefined, includeInactive }),
      ]);
      const orderedRows = [...rows].sort((a, b) => {
        const aVideo = a.subjectType === "VIDEO" ? Number(String(a.subjectId).match(/(\d+)/)?.[1] ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
        const bVideo = b.subjectType === "VIDEO" ? Number(String(b.subjectId).match(/(\d+)/)?.[1] ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
        if (aVideo !== bVideo) return aVideo - bVideo;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });
      setCases(orderedRows);
      setSummary(counts);
      setSelectedId((current) => current && orderedRows.some((row) => row.caseId === current) ? current : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Antrean review gagal dimuat.");
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, categoryFilter, includeInactive, auditId]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh(); }, 180);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  useEffect(() => {
    if (!detailOpen || !auditId) return;
    let cancelled = false;
    listReviewCases({ auditId, includeInactive: true, limit: 200 })
      .then((rows) => { if (!cancelled) setMapCases(rows); })
      .catch(() => { if (!cancelled) setMapCases([]); });
    return () => { cancelled = true; };
  }, [detailOpen, auditId]);

  useEffect(() => {
    if (!detailOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, [detailOpen]);

  useEffect(() => {
    if (!detailOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDetailOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [detailOpen]);

  useEffect(() => {
    if (!selectedId) { setSelected(null); return; }
    let cancelled = false;
    setDetailLoading(true);
    getReviewCase(selectedId).then((row) => { if (!cancelled) setSelected(row); })
      .catch((cause) => { if (!cancelled) setError(cause instanceof Error ? cause.message : "Detail kasus gagal dimuat."); })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [selectedId]);

  useEffect(() => {
    if (!selected) return;
    setVisitDecision(selected.manualOverrides?.decision === "VALID" ? "VALID" : "INVALID");
    setOverrideValues({});
    setOverrideNotes(selected.manualOverrideNotes ?? "");
    const linkedCustomer = (selected.manualOverrides as any)?.manualCustomerMatch;
    setManualCustomerCode(linkedCustomer?.customerCode ? `${linkedCustomer.customerCode}::${linkedCustomer.customerType ?? ""}` : "");
    setGpsCustomerLinkNotes(selected.manualOverrideNotes ?? "");
    setEvidenceVideoId(String(selected.manualOverrides?.evidenceVideoId ?? ""));
    if (selected.humanDecision && ["CONFIRMED_VIOLATION", "EXCUSED", "DISMISSED", "NEEDS_EVIDENCE", "IGNORED"].includes(selected.humanDecision)) {
      setDecision(selected.humanDecision as Decision);
    } else {
      setDecision("CONFIRMED_VIOLATION");
    }
    if (selected.reasonCode && Object.prototype.hasOwnProperty.call(reasonLabels, selected.reasonCode)) {
      setReasonCode(selected.reasonCode as ReasonCode);
    } else {
      setReasonCode("OTHER");
    }
    setNotes(selected.notes ?? "");
  }, [selected?.caseId]);

  async function saveDecision() {
    if (!selected) return;
    if (!selected.isActive && selected.reviewStatus !== "DECIDED") { setError("Kasus arsip hasil sinkronisasi tidak dapat diputuskan ulang."); return; }
    if (auditFinalized) { setError("Audit sudah diterbitkan dan dikunci."); return; }
    if (!selected.requiresHumanDecision) { setError("Masalah kecocokan data harus diperbaiki pada sumber audit, bukan melalui approval manual."); return; }
    setSaving(true); setError(null); setNotice(null);
    try {
      const updated = await decideReviewCase(selected.caseId, { decision, reasonCode, notes: notes.trim() || undefined, evidenceVideoId: evidenceVideoId || undefined });
      setSelected(updated);
      await onDecisionSaved?.(updated);
      setNotice(`Hasil investigasi ${decisionLabels[decision] ?? decision} tersimpan dan akan digunakan pada kesimpulan audit serta laporan.`);
      setNotes("");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Keputusan tidak dapat disimpan.");
    } finally { setSaving(false); }
  }

  async function saveGpsCustomerLink() {
    if (!selected || !canDecide || (!selected.isActive && selected.reviewStatus !== "DECIDED") || auditFinalized || !["GPS_STOP", "GPS_GAP"].includes(selected.subjectType)) return;
    setSaving(true); setError(null); setNotice(null);
    try {
      const [selectedCode, selectedType] = manualCustomerCode.split("::");
      const chosenCustomer = gpsAudit?.customers?.find((customer) => customer.code === selectedCode && customer.type === selectedType);
      const updated = await saveReviewCaseCustomerLink(selected.caseId, {
        manualCustomerMatch: chosenCustomer ? { customerCode: chosenCustomer.code, customerType: chosenCustomer.type, customerName: chosenCustomer.name } : null,
        notes: gpsCustomerLinkNotes.trim() || undefined,
      });
      setSelected(updated);
      setNotice(chosenCustomer
        ? `GPS ${selected.subjectType === "GPS_STOP" ? "Stop" : "Gap"} dihubungkan ke ${chosenCustomer.code}${chosenCustomer.type} · ${chosenCustomer.name}.`
        : "Relasi disimpan: titik GPS ini tidak terkait dengan pelanggan manapun.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Relasi pelanggan GPS gagal disimpan."); }
    finally { setSaving(false); }
  }

  async function ignoreFinding() {
    if (!selected || !canDecide || !selected.isActive || selected.subjectType !== "VIDEO") return;
    const reasonText = ignoreNotes.trim() || (ignoreReason === "WRONG_UPLOAD" ? "Video salah upload atau berasal dari LEN lain." : "File bukan video kunjungan.");
    setSaving(true); setError(null); setNotice(null);
    try {
      const updated = await decideReviewCase(selected.caseId, { decision: "IGNORED", reasonCode: ignoreReason, notes: reasonText });
      setSelected(updated);
      await onIgnored?.(updated);
      await onDecisionSaved?.(updated);
      setNotice("Temuan diabaikan. Video tidak dihitung sebagai VALID/INVALID dan dikecualikan dari laporan audit.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Temuan gagal diabaikan."); }
    finally { setSaving(false); }
  }

  async function saveOverrides() {
    if (!selected) return;
    if ((!selected.isActive && selected.reviewStatus !== "DECIDED") || !selected.requiresHumanDecision || auditFinalized || !canDecide) return;
    setSaving(true); setError(null); setNotice(null);
    try {
      const [selectedCode, selectedType] = manualCustomerCode.split("::");
      const chosenCustomer = gpsAudit?.customers?.find((customer) => customer.code === selectedCode && customer.type === selectedType);
      const updated = await saveReviewCaseOverrides(selected.caseId, {
        overrides: { ...overrideValues, decision: visitDecision },
        manualCustomerMatch: chosenCustomer ? { customerCode: chosenCustomer.code, customerType: chosenCustomer.type, customerName: chosenCustomer.name } : null,
        notes: overrideNotes.trim() || undefined,
      });
      setSelected(updated); setOverrideValues({}); setOverrideNotes("");
      await onOverrideSaved?.(updated);
      await onDecisionSaved?.(updated);
      setNotice(`Keputusan kunjungan ${visitDecision} berhasil disimpan. Hasil efektif dan laporan audit telah diperbarui.`);
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Koreksi manual gagal disimpan."); }
    finally { setSaving(false); }
  }

  const payload = selected?.payload ?? {};
  const video = payload.video as Record<string, any> | undefined;
  const matchedVideoCustomer = video?.customerMatch?.customerCode
    ? gpsAudit?.customers?.find((customer) => customer.code === video.customerMatch.customerCode && (!video.customerMatch.customerType || customer.type === video.customerMatch.customerType))
    : null;
  const matchedVideoCustomerName = matchedVideoCustomer?.name ?? video?.customerMatch?.customerName ?? null;
  const stop = payload.stop as Record<string, any> | undefined;
  const candidate = payload.candidate as Record<string, any> | undefined;
  const missingCustomer = payload.customer as Record<string, any> | undefined;
  const anomaly = payload.anomalyType ? payload : undefined;
  const coordinate = selected ? (coordinateOf(payload) ?? (anomaly?.coordinate as { latitude: number; longitude: number } | undefined) ?? null) : null;
  const batchId = String(payload.videoBatchId ?? "");
  const videoId = String(video?.videoId ?? selected?.subjectId ?? "");
  const scopeReason = payload.scopeCompatibility?.reason as string | undefined;
  const selectedCategory = selected ? (categoryLabels[(selected.category as Exclude<Category, "ALL">)] ?? "Human Review") : "";
  const isGpsStopOrGap = selected?.subjectType === "GPS_STOP" || selected?.subjectType === "GPS_GAP";
  const isCustomerVisit = selected?.subjectType === "CUSTOMER_VISIT";
  const [manualCustomerCodePart, manualCustomerTypePart] = manualCustomerCode.split("::");
  const selectedManualCustomer = gpsAudit?.customers?.find((customer) => customer.code === manualCustomerCodePart && customer.type === manualCustomerTypePart) ?? null;
  const currentManualCustomer = (selected?.manualOverrides as any)?.manualCustomerMatch ?? null;

  if (!auditId) {
    return <div className="review-queue-page review-workspace-redesign"><div className="page-heading review-page-heading investigation-hero-v2"><div><p className="eyebrow">HUMAN-IN-THE-LOOP</p><h1>Investigasi Temuan</h1><p className="muted">Pilih audit dari Audit History atau mulai audit baru untuk melihat temuan yang perlu diperiksa.</p></div></div><div className="section-card empty-state"><h2>Belum ada audit yang dipilih</h2><p>Investigasi hanya menampilkan temuan dari satu batch audit yang sedang aktif. Data audit lain tidak akan dicampur di sini.</p></div></div>;
  }

  return (
    <div className="review-queue-page">
      <div className="page-heading review-page-heading">
        <div><p className="eyebrow">HUMAN-IN-THE-LOOP</p><h1>Investigasi Temuan</h1><p className="muted">Periksa seluruh temuan pada batch ini, koreksi kriteria berdasarkan bukti, lalu gunakan keputusan efektif untuk laporan audit.</p></div>
        <div className="review-heading-actions">
          {canDecide && auditId && finalAudit && (auditFinalized ? <button className="button secondary" onClick={() => void reopenPublishedAudit()} disabled={finalizingAudit}>{finalizingAudit ? "Membuka kembali..." : "Buka Kembali untuk Koreksi"}</button> : <button className="button primary" onClick={() => void publishAudit()} disabled={finalizingAudit}>{finalizingAudit ? "Menerbitkan..." : "Terbitkan Final Audit"}</button>)}
          <button className="button secondary" onClick={() => void refresh()} disabled={loading}>{loading ? "Memuat..." : "↻ Refresh"}</button>
        </div>
      </div>

      <section className="review-overview-v2"><div className="review-overview-title"><div><h2>Ringkasan investigasi</h2><p>Status seluruh temuan pada audit aktif</p></div><span>{summary.total} temuan</span></div><div className="review-summary-grid">
        <div className="section-card"><span>Kasus terbuka</span><strong>{summary.byStatus.OPEN}</strong></div>
        <div className="section-card"><span>Butuh bukti</span><strong>{summary.byStatus.NEEDS_EVIDENCE}</strong></div>
        <div className="section-card"><span>Sudah diputuskan</span><strong>{summary.byStatus.DECIDED}</strong></div>
      </div></section>

      <div className="review-category-grid review-source-tabs" aria-label="Kelompok sumber temuan">
        <button className={`review-category-card ${categoryFilter === "ALL" ? "active" : ""}`} onClick={() => setCategoryFilter("ALL")}>
          <span className="review-category-icon all">◫</span><span className="review-category-copy"><strong>Semua sumber</strong><small>Gabungan seluruh temuan sesuai filter</small></span><b>{summary.total}</b>
        </button>
        <button className={`review-category-card ${categoryFilter === "GPS" ? "active" : ""}`} onClick={() => setCategoryFilter("GPS")}>
          <span className="review-category-icon gps">⌖</span><span className="review-category-copy"><strong>GPS dan geofence</strong><small>Zona luar, jeda GPS, GPS membeku, lokasi palsu, dan kualitas GPS</small></span><b>{summary.byCategory.GPS}</b>
        </button>
        <button className={`review-category-card ${categoryFilter === "VIDEO" ? "active" : ""}`} onClick={() => setCategoryFilter("VIDEO")}>
          <span className="review-category-icon video">▶</span><span className="review-category-copy"><strong>Bukti video</strong><small>Temuan visual dan hasil pemeriksaan</small></span><b>{summary.byCategory.VIDEO}</b>
        </button>
        <button className={`review-category-card ${categoryFilter === "VISIT" ? "active" : ""}`} onClick={() => setCategoryFilter("VISIT")}>
          <span className="review-category-icon video">⌂</span><span className="review-category-copy"><strong>Kunjungan tanpa video terhubung</strong><small>Pelanggan yang belum memiliki video terhubung dan selesai diinvestigasi</small></span><b>{summary.byCategory.VISIT ?? 0}</b>
        </button>
      </div>

      {error && <div className="notice error">{error}</div>}
      {notice && <div className="notice success">{notice}</div>}

      <div className="review-toolbar section-card review-explorer-toolbar">
        <label className="history-search"><span>⌕</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Cari kasus, pelanggan, video, LEN ID, atau ID audit..." /></label>
        <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
          <option value="OPEN">Kasus terbuka</option><option value="NEEDS_EVIDENCE">Butuh bukti tambahan</option><option value="DECIDED">Sudah diputuskan</option><option value="ALL">Semua status</option>
        </select>
        <label className="review-archive-toggle"><input type="checkbox" checked={includeInactive} onChange={(event) => setIncludeInactive(event.target.checked)} /><span>Tampilkan kasus arsip</span></label>
      </div>

      <section className="section-card review-case-list-panel review-sidebar-v2 review-list-only-panel">
          <div className="review-panel-heading"><div><h3>Daftar temuan</h3><p>{cases.length} temuan · Pilih salah satu untuk membuka detail investigasi</p></div></div>
          <div className="review-case-list">
            {loading && cases.length === 0 ? <div className="review-loading-skeleton" aria-label="Memuat temuan"><div className="skeleton-line wide" /><div className="skeleton-line" /><div className="skeleton-line short" /><div className="skeleton-line wide" /><div className="skeleton-line" /></div> : cases.length === 0 ? <div className="review-empty">Tidak ada temuan pada filter ini.</div> : cases.map((item) => (
              <button key={item.caseId} className={`review-case-row ${selectedId === item.caseId ? "selected" : ""} ${!item.isActive ? "archived" : ""}`} onClick={() => { setSelectedId(item.caseId); setDetailOpen(true); }}>
                <span className={`review-case-icon ${item.category.toLowerCase()}`}>{categoryIcon(item.category)}</span>
                <span className="review-case-copy"><strong>{item.title}</strong><small>{item.salesName || item.lenId || item.auditId} · {item.auditDate || "Tanggal tidak diketahui"}</small><em>{categoryLabels[item.category as Exclude<Category, "ALL">] ?? "Temuan sistem"} · {prettyStatus(item.systemStatus)}</em></span>
                <span className={`status-pill ${outcomeTone(item)}`}>{outcomeLabel(item)}</span>
                <span className="review-row-open">Lihat detail <span aria-hidden="true">↗</span></span>
              </button>
            ))}
          </div>
      </section>

      {detailOpen && createPortal(<div className="review-detail-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetailOpen(false); }}>
        <div className="review-detail-modal" role="dialog" aria-modal="true" aria-label="Detail investigasi temuan">
          <div className="review-detail-modal-header">
            <div><p className="eyebrow">DETAIL INVESTIGASI</p><h2>{selected?.title ?? "Memuat detail temuan"}</h2></div>
            <button type="button" className="button secondary small" onClick={() => setDetailOpen(false)}>Tutup <span aria-hidden="true">×</span></button>
          </div>
          <div className="review-detail-modal-content">
          <section className={`review-detail-panel review-detail-v2 ${!video && (isGpsStopOrGap || isCustomerVisit) ? "review-gps-modal-layout review-visit-modal-layout" : ""}`}>
          {detailLoading || !selected ? <div className="section-card review-detail-skeleton" aria-label="Memuat detail investigasi"><div className="skeleton-line wide" /><div className="skeleton-line" /><div className="skeleton-block" /><div className="skeleton-block half" /><div className="skeleton-block" /></div> : (
            <>
              <div className={`review-gps-detail-combined ${!video && (isGpsStopOrGap || isCustomerVisit) ? "active" : ""}`}>
              <div className="section-card review-detail-card review-detail-overview">
                <div className="review-detail-heading"><div><p className="eyebrow">{selected.subjectType} · {selected.subjectId}</p><h2>{selected.title}</h2><p className="muted">{selected.salesName || "Sales tidak diketahui"} · {selected.lenId || "LEN ID tidak tersedia"} · {selected.auditDate || "Tanggal audit tidak tersedia"}</p></div><span className={`status-pill ${outcomeTone(selected)}`}>{outcomeLabel(selected)}</span></div>
                <div className="review-case-category-line"><span>{selectedCategory}</span><span>System: {prettyStatus(selected.systemStatus)}</span><span>Status investigasi: {prettyStatus(selected.reviewStatus)}</span></div>
                <div className="review-system-finding"><div><strong>Temuan sistem</strong><span>{prettyStatus(selected.systemStatus)}</span></div><p>{selected.systemReason || "Sistem belum memberikan alasan tambahan."}</p><small>Temuan sistem ini tidak berubah ketika keputusan manual disimpan.</small></div>
                {selected.category === "SCOPE" && <div className="review-scope-blocker"><strong>Perlu koreksi data sumber, bukan approval.</strong><p>{scopeReason || "Tanggal GPS/video atau LEN ID tidak cocok. Periksa file sumber, buat audit dengan pasangan data yang benar, lalu jalankan ulang Final Audit."}</p><small>Keputusan manual dinonaktifkan agar supervisor tidak secara tidak sengaja mengesahkan bukti dari audit yang berbeda.</small></div>}
                {!selected.isActive && selected.reviewStatus === "DECIDED" && <div className="review-archive-notice">Keputusan sebelumnya sudah tersimpan. Selama audit belum diterbitkan, keputusan ini masih dapat dikoreksi; riwayat keputusan lama tetap disimpan.</div>}
                {!selected.isActive && selected.reviewStatus !== "DECIDED" && <div className="review-archive-notice">Kasus ini diarsipkan oleh sinkronisasi dan tidak dapat diputuskan ulang.</div>}
                {auditFinalized && <div className="review-archive-notice">Audit sudah diterbitkan. Semua perubahan dikunci.</div>}
                {video && <>
                  {batchId && videoId && <AuthenticatedVideo className="review-video-player" preload="metadata" src={`/api/videos/batches/${encodeURIComponent(batchId)}/videos/${encodeURIComponent(videoId)}/stream`} />}
                  <div className="review-facts-grid">
                    <div><span>Nama file</span><strong>{video.filename ?? "—"}</strong></div>
                    <div><span>Waktu rekaman</span><strong>{formatDate(video.recordingTimestamp)}</strong></div>
                    <div><span>Sumber koordinat</span><strong>{video.coordinateSource ?? "Tidak tersedia"}</strong></div>
                    <div><span>Kualitas koordinat</span><strong>{video.coordinateQuality?.status ?? "Belum dievaluasi"}</strong></div>
                    <div><span>Customer match</span><strong>{video.customerMatch?.customerCode ? `${video.customerMatch.customerCode}${video.customerMatch.customerType ?? ""}${matchedVideoCustomerName ? ` · ${matchedVideoCustomerName}` : ""}` : "Tidak terhubung"}</strong></div>
                    <div><span>GPS stop match</span><strong>{video.gpsStopMatch?.stopId ?? (video.gpsStopMatch?.source === "VIDEO_LOCATION" ? "Video Location" : "Tidak terhubung")}</strong></div>
                  </div>
                  <div className="review-visual-grid">{(["poster", "human", "shop"] as const).map((key) => {
                    const finding = video.visualChecks?.[key]?.finding ?? video.visualChecks?.[key] ?? video.review?.findings?.[key];
                    return <div key={key}><span>{key === "poster" ? "Poster" : key === "human" ? "Manusia" : "Konteks toko"}</span><strong>{prettyStatus(finding?.status ?? "NOT_AVAILABLE")}</strong></div>;
                  })}</div>
                  {Array.isArray(video.review?.findings?.poster?.evidenceFrames) && <div className="review-evidence-frames"><strong>Frame bukti</strong><span>{video.review.findings.poster.evidenceFrames.join(" · ")}</span></div>}
                  {coordinate && <div className="review-coordinate review-video-coordinate">
                    <div><span>Koordinat aktivitas</span><strong>{coordinate.latitude.toFixed(6)}, {coordinate.longitude.toFixed(6)}</strong></div>
                    <div className="review-coordinate-actions">
                      {onOpenMap && <button type="button" className="button primary small" onClick={() => {
                        onOpenMap(videoId, coordinate, null);
                        window.setTimeout(() => mapSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
                      }}>Lihat lokasi di Map Viewer ↗</button>}
                      <a className="button secondary small" href={`https://www.google.com/maps?q=${coordinate.latitude},${coordinate.longitude}`} target="_blank" rel="noreferrer">Google Maps ↗</a>
                    </div>
                  </div>}
                </>}
              </div>
                {video && <div className="section-card review-detail-card review-video-form-card">
                  <div className="review-manual-criteria"><div className="card-heading"><div><h3>Hasil pemeriksaan & keputusan kunjungan</h3><p>Isi hasil pemeriksaan berdasarkan bukti, lalu tentukan keputusan akhir kunjungan. Keputusan akhir menjadi penentu VALID atau INVALID.</p></div></div>
                    {[{key:"poster",label:"Poster",value:video.visualChecks?.poster?.finding?.status ?? video.visualChecks?.poster?.status ?? video.review?.findings?.poster?.status},{key:"human",label:"Human",value:video.visualChecks?.human?.finding?.status ?? video.visualChecks?.human?.status ?? video.review?.findings?.human?.status},{key:"shop",label:"Shop",value:video.visualChecks?.shop?.finding?.status ?? video.visualChecks?.shop?.status ?? video.review?.findings?.shop?.status},{key:"customerMatch",label:"Customer Match",value:video.customerMatch?.status}].map((item) => <label className="manual-criterion-row" key={item.key}><span><strong>{item.label}</strong><small>Sistem: {prettyStatus(item.value ?? "NOT_AVAILABLE")} · Manual: {selected.manualOverrides?.[item.key] ?? "Belum dikoreksi"}</small></span><select disabled={!canDecide || (!selected.isActive && selected.reviewStatus !== "DECIDED") || !selected.requiresHumanDecision || auditFinalized} value={overrideValues[item.key] ?? selected.manualOverrides?.[item.key] ?? (item.value === "PASS" ? "PASS" : "FAIL")} onChange={(event) => setOverrideValues((current) => ({...current, [item.key]: event.target.value as "PASS" | "FAIL"}))}><option value="PASS">PASS</option><option value="FAIL">FAIL</option></select></label>)}
                    <div className="manual-customer-match">
                      <label htmlFor="manual-customer-match-select"><strong>Hubungkan video ke pelanggan (opsional)</strong><small>Pilih pelanggan dari Customer Master. Peta akan menghubungkan video ke pelanggan ini jika Customer Match disimpan sebagai PASS.</small></label>
                      <input id="manual-customer-match-select" list="video-manual-customer-options" disabled={!canDecide || (!selected.isActive && selected.reviewStatus !== "DECIDED") || !selected.requiresHumanDecision || auditFinalized} value={manualCustomerCode} onChange={(event) => setManualCustomerCode(event.target.value)} placeholder="Cari kode atau nama pelanggan..." />
                      <datalist id="video-manual-customer-options">{[...(gpsAudit?.customers ?? [])].sort((a, b) => `${a.code}${a.type} ${a.name}`.localeCompare(`${b.code}${b.type} ${b.name}`, "id")).map((customer) => <option key={`${customer.code}-${customer.type}`} value={`${customer.code}::${customer.type}`} label={`${customer.code}${customer.type} · ${customer.name}`} />)}</datalist>
                      {manualCustomerCode && <small className="manual-customer-selected">Dipilih: {(() => { const [code, type] = manualCustomerCode.split("::"); const customer = gpsAudit?.customers?.find((item) => item.code === code && item.type === type); return customer ? `${customer.code}${customer.type} · ${customer.name}` : manualCustomerCode; })()}</small>}
                    </div>
                    <label className="manual-criterion-row"><span><strong>Keputusan akhir</strong><small>Keputusan ini menentukan status kunjungan pada hasil audit.</small></span><select disabled={!canDecide || (!selected.isActive && selected.reviewStatus !== "DECIDED") || !selected.requiresHumanDecision || auditFinalized} value={visitDecision} onChange={(event) => setVisitDecision(event.target.value as "VALID" | "INVALID")}><option value="VALID">VALID · Bukan Pelanggaran</option><option value="INVALID">INVALID · Pelanggaran</option></select></label>
                    <label className="review-notes"><span>Alasan keputusan (opsional)</span><textarea rows={2} value={overrideNotes} onChange={(event) => setOverrideNotes(event.target.value)} placeholder="Jelaskan bukti dan alasan keputusan..." /></label>
                    <button className="button primary" onClick={() => void saveOverrides()} disabled={saving || !canDecide || (!selected.isActive && selected.reviewStatus !== "DECIDED") || !selected.requiresHumanDecision || auditFinalized}>{saving ? "Menyimpan..." : "Simpan hasil pemeriksaan & keputusan"}</button>
                    {canDecide && selected.isActive && <div className="review-ignore-panel"><strong>Video ini bukan bagian dari kunjungan yang sedang diaudit?</strong><p>Pengabaian mengecualikan video dari hasil dan laporan, tanpa menghapus file atau bukti aslinya.</p><div className="review-form-grid"><label><span>Alasan pengabaian</span><select value={ignoreReason} onChange={(event) => setIgnoreReason(event.target.value as "WRONG_UPLOAD" | "NOT_VISIT_VIDEO")}><option value="WRONG_UPLOAD">Salah upload / video LEN lain</option><option value="NOT_VISIT_VIDEO">Bukan video kunjungan (promosi/testing)</option></select></label></div><label className="review-notes"><span>Catatan (opsional)</span><textarea rows={2} value={ignoreNotes} onChange={(event) => setIgnoreNotes(event.target.value)} placeholder="Contoh: video ini milik LEN lain pada tanggal yang sama..." /></label><button className="button secondary" onClick={() => void ignoreFinding()} disabled={saving}>Abaikan temuan ini</button></div>}
                  </div>
                </div>}
                {!video && <div className={`section-card review-detail-card review-nonvideo-detail-card ${isGpsStopOrGap || isCustomerVisit ? "review-gps-detail-card" : ""}`}>
                {anomaly && <div className="review-facts-grid">
          <div><span>Jenis anomali</span><strong>{String(anomaly.anomalyType).replaceAll("_", " ")}</strong></div>
          <div><span>Status investigasi</span><strong>{selected.reviewStatus === "DECIDED" ? (selected.humanDecision === "CONFIRMED_VIOLATION" ? "INVALID" : "VALID") : "REVIEW"}</strong></div>
          {(anomaly.nearestCustomer || selected.payload?.nearestCustomer) && <div><span>Pelanggan terdekat</span><strong>{(anomaly.nearestCustomer || selected.payload.nearestCustomer).code}{(anomaly.nearestCustomer || selected.payload.nearestCustomer).type ?? ""} · {(anomaly.nearestCustomer || selected.payload.nearestCustomer).name ?? ""} · {(anomaly.nearestCustomer || selected.payload.nearestCustomer).distanceM ?? "—"} m</strong></div>}
          <div><span>Tingkat indikasi</span><strong>{anomaly.severity ?? "Perlu ditinjau"}</strong></div>
          {anomaly.gapSeconds != null && <div><span>Durasi jeda</span><strong>{Math.floor(Number(anomaly.gapSeconds) / 60)} menit {Number(anomaly.gapSeconds) % 60} detik</strong></div>}
          {anomaly.repeatedSamples != null && <div><span>Sampel koordinat berulang</span><strong>{anomaly.repeatedSamples}</strong></div>}
          <div><span>Waktu mulai / titik</span><strong>{formatDate(anomaly.startTime ?? anomaly.timestamp)}</strong></div>
          {anomaly.endTime && <div><span>Waktu selesai</span><strong>{formatDate(anomaly.endTime)}</strong></div>}
          {anomaly.fromCoordinate && <div><span>Koordinat sebelum jeda</span><strong>{Number(anomaly.fromCoordinate.latitude).toFixed(6)}, {Number(anomaly.fromCoordinate.longitude).toFixed(6)}</strong></div>}
          {anomaly.toCoordinate && <div><span>Koordinat setelah jeda</span><strong>{Number(anomaly.toCoordinate.latitude).toFixed(6)}, {Number(anomaly.toCoordinate.longitude).toFixed(6)}</strong></div>}
        </div>}
        {stop && <div className="review-facts-grid">
                  <div><span>Waktu mulai</span><strong>{formatDate(stop.startTime)}</strong></div><div><span>Waktu selesai</span><strong>{formatDate(stop.endTime)}</strong></div>
                  <div><span>Durasi berhenti</span><strong>{stop.durationDisplay ?? "—"}</strong></div><div><span>GPS confidence</span><strong>{stop.gpsConfidence ?? "—"}</strong></div>
                  <div><span>Geofence terdekat</span><strong>{stop.nearestCustomer ? `${stop.nearestCustomer.code}${stop.nearestCustomer.type ?? ""} · ${stop.nearestCustomer.distanceM} m` : "Tidak ada"}</strong></div>
                  <div><span>GPS compliance</span><strong>{prettyStatus(stop.stopCompliance)}</strong></div>
                </div>}
                {stop && <div className="review-cluster-detail">
                  <h3>Pelanggan yang tercakup dalam stop ini</h3>
                  {Array.isArray(stop.matchedCustomers) && stop.matchedCustomers.length > 0 ? <div className="audit-table-wrap"><table className="audit-table"><thead><tr><th>Kode</th><th>Nama pelanggan</th><th>Jenis</th><th>Batas waktu</th></tr></thead><tbody>{stop.matchedCustomers.map((customer: any) => { const allowance = (stop.durationBreakdown ?? []).find((item: any) => item.customerCode === customer.code && item.customerType === customer.type); return <tr key={`${customer.code}-${customer.type}`}><td><strong>{customer.code}{customer.type}</strong></td><td>{customer.name}</td><td>{customer.category ?? allowance?.category ?? customer.type}</td><td>{allowance ? `${allowance.allowedMinutes} menit` : "—"}</td></tr>; })}</tbody></table></div> : <p className="muted">Stop ini tidak memiliki pelanggan yang terhubung secara otomatis.</p>}
                  {Array.isArray(stop.durationBreakdown) && stop.durationBreakdown.length > 0 && <p className="muted">Batas akumulasi cluster: {stop.durationBreakdown.map((item: any) => `${item.customerCode}${item.customerType} (${item.allowedMinutes}m)`).join(" + ")} = {Number(stop.allowedDurationMinutes ?? 0)} menit.</p>}
                </div>}
                {missingCustomer && <>
                  <div className="review-system-finding"><div><strong>Pelanggan belum memiliki bukti kunjungan valid</strong><span>{missingCustomer.code}{missingCustomer.type}</span></div><p>{missingCustomer.name ?? "Nama pelanggan tidak tersedia"}</p><small>Jika akses jalan tertutup atau ada kondisi lapangan lain, lampirkan video bukti dan catat alasan keputusan VALID.</small></div>
                  {missingCustomer.latitude != null && missingCustomer.longitude != null && Number.isFinite(Number(missingCustomer.latitude)) && Number.isFinite(Number(missingCustomer.longitude)) && <div className="review-coordinate review-video-coordinate">
                    <div><span>Koordinat toko</span><strong>{Number(missingCustomer.latitude).toFixed(6)}, {Number(missingCustomer.longitude).toFixed(6)}</strong></div>
                    <div className="review-coordinate-actions">
                      <button type="button" className="button primary small" onClick={() => {
                        setMapFocusSearchQuery(`${missingCustomer.code}${missingCustomer.type}`);
                        window.setTimeout(() => mapSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
                      }}>Lihat lokasi di Map Viewer ↗</button>
                      <a className="button secondary small" href={`https://www.google.com/maps?q=${Number(missingCustomer.latitude)},${Number(missingCustomer.longitude)}`} target="_blank" rel="noreferrer">Google Maps ↗</a>
                    </div>
                  </div>}
                </>}
                {candidate && <div className="review-facts-grid"><div><span>Waktu mulai</span><strong>{formatDate(candidate.startTime)}</strong></div><div><span>Waktu selesai</span><strong>{formatDate(candidate.endTime)}</strong></div><div><span>Durasi</span><strong>{candidate.durationDisplay ?? "—"}</strong></div><div><span>Nearest customer</span><strong>{candidate.nearestCustomer ? `${candidate.nearestCustomer.code}${candidate.nearestCustomer.type ?? ""} · ${candidate.nearestCustomer.distanceM} m` : "Tidak ada"}</strong></div></div>}
                {coordinate && <div className="review-coordinate"><div><span>Koordinat aktivitas</span><strong>{coordinate.latitude.toFixed(6)}, {coordinate.longitude.toFixed(6)}</strong></div><div className="review-coordinate-actions">{coordinate && onOpenMap && <button className="button primary small" onClick={() => { onOpenMap(videoId, coordinate, anomaly?.fromCoordinate && anomaly?.toCoordinate ? { fromCoordinate: anomaly.fromCoordinate, toCoordinate: anomaly.toCoordinate, startTime: anomaly.startTime, endTime: anomaly.endTime, gapSeconds: anomaly.gapSeconds } : null); if (isGpsStopOrGap && stop?.stopId) setMapFocusSearchQuery(String(stop.stopId)); mapSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>Lihat lokasi di Map Viewer ↗</button>}<a className="button secondary small" href={`https://www.google.com/maps?q=${coordinate.latitude},${coordinate.longitude}`} target="_blank" rel="noreferrer">Google Maps ↗</a></div></div>}
                </div>}
              </div>

              <div className={`section-card review-decision-card review-action-panel ${!video && (isGpsStopOrGap || isCustomerVisit) ? "review-gps-form-card review-visit-form-card" : ""}`}>
                {isGpsStopOrGap && <div className="manual-customer-match gps-manual-customer-link">
                  <div><strong>Relasi titik GPS ke pelanggan</strong><small>Tentukan apakah titik {selected.subjectType === "GPS_STOP" ? "stop" : "gap"} ini berkaitan dengan pelanggan tertentu. Pilih “Tidak terkait” jika lokasinya bukan area pelanggan.</small></div>
                  <label htmlFor="gps-manual-customer-search"><span>Cari pelanggan</span><input id="gps-manual-customer-search" list="gps-manual-customer-options" value={manualCustomerCode} disabled={!canDecide || (!selected.isActive && selected.reviewStatus !== "DECIDED") || auditFinalized} onChange={(event) => setManualCustomerCode(event.target.value)} placeholder="Ketik kode atau nama pelanggan..." /></label>
                  <datalist id="gps-manual-customer-options">{(gpsAudit?.customers ?? []).map((customer) => <option key={`${customer.code}-${customer.type}`} value={`${customer.code}::${customer.type}`} label={`${customer.code}${customer.type} · ${customer.name}`} />)}</datalist>
                  <small className="manual-customer-selected">{selectedManualCustomer ? `Dipilih: ${selectedManualCustomer.code}${selectedManualCustomer.type} · ${selectedManualCustomer.name}` : manualCustomerCode ? "Pilih salah satu pelanggan dari saran yang tersedia." : "Tidak ada pelanggan dipilih = tidak terkait pelanggan manapun."}</small>
                  {(selected.manualOverrides as any)?.manualCustomerMatchReviewed && <small className="manual-customer-selected">Relasi tersimpan: {currentManualCustomer ? `${currentManualCustomer.customerCode}${currentManualCustomer.customerType} · ${currentManualCustomer.customerName}` : "Tidak terkait pelanggan manapun"}</small>}
                  <label><span>Catatan relasi (opsional)</span><textarea rows={2} value={gpsCustomerLinkNotes} onChange={(event) => setGpsCustomerLinkNotes(event.target.value)} placeholder="Contoh: stop terjadi saat antre di toko..." /></label>
                  <button className="button secondary small" onClick={() => void saveGpsCustomerLink()} disabled={saving || !canDecide || (!selected.isActive && selected.reviewStatus !== "DECIDED") || auditFinalized || Boolean(manualCustomerCode && !selectedManualCustomer)}>{saving ? "Menyimpan..." : "Simpan relasi pelanggan"}</button>
                </div>}
                {!video && <><div className="card-heading"><div><h3>Penetapan hasil investigasi</h3><p>Tentukan apakah temuan ini benar merupakan pelanggaran. VALID berarti bukan pelanggaran; INVALID berarti masuk daftar pelanggaran dan laporan akhir.</p></div>{selected.reviewer && <span className="status-pill green">Ditinjau {selected.reviewer.fullName}</span>}</div>
                {selected.manualOverrides && Object.keys(selected.manualOverrides).length > 0 && <div className="review-recorded-decision"><strong>Koreksi kriteria tersimpan</strong><span>{selected.reviewer?.fullName ?? "Pemeriksa"} · {formatDate(selected.decidedAt)}</span><p>{Object.entries(selected.manualOverrides).map(([key, value]) => `${key}: ${value}`).join(" · ")}</p><p>{selected.manualOverrideNotes}</p></div>}
                {selected.humanDecision && <div className="review-recorded-decision"><strong>{decisionLabels[selected.humanDecision as Decision] ?? prettyStatus(selected.humanDecision)}</strong><span>{reasonLabels[selected.reasonCode as ReasonCode] ?? selected.reasonCode} · {formatDate(selected.decidedAt)}</span><p>{selected.notes}</p></div>}
                {!selected.requiresHumanDecision ? <div className="review-scope-blocker"><strong>Approval tidak tersedia untuk masalah scope.</strong><p>Perbaiki pasangan GPS Track dan video agar berasal dari tanggal serta LEN ID yang sama, kemudian jalankan Final Audit ulang.</p></div> : (!selected.isActive && selected.reviewStatus !== "DECIDED") ? <div className="review-archive-notice">Kasus arsip hasil sinkronisasi hanya dapat dilihat.</div> : !canDecide ? <div className="review-readonly-notice">Role Auditor dapat melihat kasus dan riwayat, tetapi hanya Supervisor atau Admin yang dapat mencatat keputusan.</div> : (
                  <>
                    <div className="review-form-grid">
                      <label><span>Hasil pemeriksaan</span><select value={decision} onChange={(event) => setDecision(event.target.value as Decision)}><option value="DISMISSED">VALID · Bukan pelanggaran</option><option value="CONFIRMED_VIOLATION">INVALID · Pelanggaran</option><option value="NEEDS_EVIDENCE">PENDING · Perlu bukti tambahan</option></select></label>
                      <label><span>Alasan</span><select value={reasonCode} onChange={(event) => setReasonCode(event.target.value as ReasonCode)}>{Object.entries(reasonLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                    </div>
                    <label className="review-notes"><span>Catatan / alasan (opsional)</span><textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} placeholder="Contoh: akses jalan ke pelanggan tertutup, antrean toko, atau gangguan GPS..." /></label>
                    {selected.subjectType === "CUSTOMER_VISIT" && <label className="review-notes"><span>Video bukti kondisi lapangan (opsional)</span><select value={evidenceVideoId} onChange={(event) => setEvidenceVideoId(event.target.value)}><option value="">Tidak melampirkan video</option>{(Array.isArray(finalAudit?.videos) ? finalAudit.videos : []).map((item: any) => <option key={item.videoId} value={String(item.videoId)}>{String(item.videoId)} · {String(item.filename ?? "Video")}</option>)}</select><small>Contoh: video yang merekam jalan akses tertutup. Video tetap tersimpan sebagai bukti audit.</small></label>}
                    {selected.humanDecision && <div className="review-warning-note">Mencatat keputusan baru akan menjadi revisi keputusan. Keputusan sebelumnya tetap ada di riwayat.</div>}
                    <button className="button primary" onClick={() => void saveDecision()} disabled={saving || auditFinalized}>{saving ? "Menyimpan..." : selected.isActive ? "Simpan keputusan review" : "Simpan koreksi keputusan"}</button>
                  </>
                )}
                </>}
                {!video && !isGpsStopOrGap && !isCustomerVisit && Array.isArray(selected.events) && selected.events.length > 0 && <div className="review-history"><h4>Riwayat keputusan</h4>{selected.events.map((event: Record<string, any>) => <div key={event.id} className="review-history-row"><strong>{event.action === "CASE_CREATED" ? "Kasus dibuat otomatis" : event.action === "EVIDENCE_REQUESTED" ? "Bukti tambahan diminta" : event.action === "CASE_SUPERSEDED" ? "Kasus diarsipkan" : event.action === "CASE_REACTIVATED" ? "Kasus diaktifkan kembali" : decisionLabels[event.newDecision as Decision] ?? prettyStatus(event.action)}</strong><span>{event.actorName} · {event.actorRole} · {formatDate(event.createdAt)}</span>{event.notes && <p>{event.notes}</p>}{event.details?.note && <p>{String(event.details.note)}</p>}</div>)}</div>}
              </div>
              {video && Array.isArray(selected.events) && selected.events.length > 0 && <details className="section-card review-history review-history-collapsible"><summary><span>Riwayat keputusan</span><small>{selected.events.length} aktivitas</small></summary><div className="review-history-content">{selected.events.map((event: Record<string, any>) => <div key={event.id} className="review-history-row"><strong>{event.action === "CASE_CREATED" ? "Kasus dibuat otomatis" : event.action === "EVIDENCE_REQUESTED" ? "Bukti tambahan diminta" : event.action === "CASE_SUPERSEDED" ? "Kasus diarsipkan" : event.action === "CASE_REACTIVATED" ? "Kasus diaktifkan kembali" : decisionLabels[event.newDecision as Decision] ?? prettyStatus(event.action)}</strong><span>{event.actorName} · {event.actorRole} · {formatDate(event.createdAt)}</span>{event.notes && <p>{event.notes}</p>}{event.details?.note && <p>{String(event.details.note)}</p>}</div>)}</div></details>}
            </>
          )}
          </section>
          {!video && isGpsStopOrGap && selected && <details className="section-card review-history review-history-collapsible review-gps-history-card"><summary><span>Riwayat keputusan</span><small>{selected.events?.length ?? 0} aktivitas</small></summary><div className="review-history-content">{Array.isArray(selected.events) && selected.events.length > 0 ? selected.events.map((event: Record<string, any>) => <div key={event.id} className="review-history-row"><strong>{event.action === "CASE_CREATED" ? "Kasus dibuat otomatis" : event.action === "EVIDENCE_REQUESTED" ? "Bukti tambahan diminta" : event.action === "CASE_SUPERSEDED" ? "Kasus diarsipkan" : event.action === "CASE_REACTIVATED" ? "Kasus diaktifkan kembali" : decisionLabels[event.newDecision as Decision] ?? prettyStatus(event.action)}</strong><span>{event.actorName} · {event.actorRole} · {formatDate(event.createdAt)}</span>{event.notes && <p>{event.notes}</p>}{event.details?.note && <p>{String(event.details.note)}</p>}</div>) : <p className="muted">Belum ada riwayat keputusan.</p>}</div></details>}
          {!video && isCustomerVisit && selected && <details className="section-card review-history review-history-collapsible review-gps-history-card review-visit-history-card"><summary><span>Riwayat keputusan</span><small>{selected.events?.length ?? 0} aktivitas</small></summary><div className="review-history-content">{Array.isArray(selected.events) && selected.events.length > 0 ? selected.events.map((event: Record<string, any>) => <div key={event.id} className="review-history-row"><strong>{event.action === "CASE_CREATED" ? "Kasus dibuat otomatis" : event.action === "EVIDENCE_REQUESTED" ? "Bukti tambahan diminta" : event.action === "CASE_SUPERSEDED" ? "Kasus diarsipkan" : event.action === "CASE_REACTIVATED" ? "Kasus diaktifkan kembali" : decisionLabels[event.newDecision as Decision] ?? prettyStatus(event.action)}</strong><span>{event.actorName} · {event.actorRole} · {formatDate(event.createdAt)}</span>{event.notes && <p>{event.notes}</p>}{event.details?.note && <p>{String(event.details.note)}</p>}</div>) : <p className="muted">Belum ada riwayat keputusan.</p>}</div></details>}
          <section ref={mapSectionRef} className="section-card review-embedded-map"><div className="card-heading"><div><h3>Peta investigasi</h3><p>Peta untuk membandingkan titik video, GPS stop, dan pelanggan.</p></div></div><MapViewer gpsAudit={gpsAudit} finalAudit={finalAudit} reviewCases={mapCases} focusVideoId={videoId || (focusCoordinate ? focusVideoId : null)} focusCoordinate={coordinate ?? focusCoordinate} focusGpsGap={focusGpsGap} focusSearchQuery={mapFocusSearchQuery} /></section>
          </div>
        </div>
      </div>, document.body)}
    </div>
  );
}
