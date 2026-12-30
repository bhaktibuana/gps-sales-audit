import { useEffect, useRef, useState } from "react";
import { downloadJson } from "./lib/api";

interface VideoBatchStatus {
  batchId: string;
  lenId: string | null;
  auditId?: string | null;
  gpsAuditDate?: string | null;
  ignoredEntries?: Array<{ filename: string; reason: string }>;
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
  status: "QUEUED" | "PROCESSING" | "COMPLETED" | "PARTIAL_FAILED" | "FAILED";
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
  aiReviewSummary: { total: number; queued: number; reviewing: number; completed: number; failed: number; notRequested: number; inputTokens: number; outputTokens: number; estimatedCostUsd: number | null };
  videos: Array<{
    videoId: string;
    filename: string;
    sizeBytes: number;
    status: "QUEUED" | "PROCESSING" | "RETRYING" | "COMPLETED" | "FAILED";
    attemptsMade: number;
    durationSeconds: number | null;
    recordingTimestamp: string | null;
    originalRecordingTimestamp?: string | null;
    dateMismatch?: boolean;
    dateAdjustedToGps?: boolean;
    coordinateSource: string | null;
    coordinate: { latitude: number; longitude: number } | null;
    error: string | null;
    computerVisionSummary: {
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
      modelAvailability: { person: boolean; shop: boolean; vehicle: boolean };
    } | null;
    computerVisionError: string | null;
    aiReviewStatus: "NOT_REQUESTED" | "QUEUED" | "REVIEWING" | "COMPLETED" | "FAILED";
    aiReviewError: string | null;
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

const ACTIVE_STATUSES = new Set(["QUEUED", "PROCESSING"]);

function AuthenticatedEvidenceImage({ url, alt, loading }: { url: string; alt: string; loading?: "lazy" | "eager" }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setObjectUrl(null);
    setFailed(false);

    // Use fetch so the shared API fetch wrapper can attach the session Bearer token.
    void fetch(url, { credentials: "same-origin" })
      .then((response) => {
        if (!response.ok) throw new Error(`Evidence image request failed (${response.status})`);
        return response.blob();
      })
      .then((blob) => {
        if (!blob.type.startsWith("image/")) throw new Error("Evidence response is not an image");
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
      })
      .catch(() => { if (active) setFailed(true); });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [url]);

  if (failed) return <span className="batch-evidence-image-error">Preview bukti tidak dapat dimuat</span>;
  return objectUrl
    ? <img src={objectUrl} alt={alt} loading={loading ?? "lazy"} />
    : <span className="batch-evidence-image-loading" role="img" aria-label={`Memuat ${alt}`}>Memuat bukti…</span>;
}


function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    QUEUED: "Menunggu antrean",
    PROCESSING: "Diproses",
    RETRYING: "Mengulang",
    COMPLETED: "Selesai",
    PARTIAL_FAILED: "Sebagian gagal",
    FAILED: "Gagal",
  };
  return labels[status] ?? status;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatDuration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return minutes > 0 ? `${minutes}m ${remainder}dtk` : `${remainder}dtk`;
}

async function readError(response: Response): Promise<string> {
  const payload = await response.json().catch(() => null);
  if (Array.isArray(payload?.message)) return payload.message.join("; ");
  return payload?.message || payload?.detail || `Request gagal (${response.status}).`;
}

interface VideoBatchPanelProps {
  onBatchChange?: (batchId: string | null) => void;
  lenId: string;
  onLenIdChange: (value: string) => void;
  phase: "upload" | "review";
  onContinueToReview: () => void;
  onContinueToFinal: () => void;
  onProcessingSettled?: (ready: boolean) => void;
  onReviewSettled?: (ready: boolean) => void;
  initialBatchId?: string | null;
  reusedMode?: boolean;
  reusedAiReviewAvailable?: boolean;
  auditId?: string | null;
  auditCompleted?: boolean;
}

export function VideoBatchPanel({ onBatchChange, lenId, onLenIdChange, phase, onContinueToReview, onContinueToFinal, onProcessingSettled, onReviewSettled, initialBatchId, reusedMode = false, reusedAiReviewAvailable = false, auditId = null }: VideoBatchPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [batch, setBatch] = useState<VideoBatchStatus | null>(null);
  const [uploading, setUploading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadingCv, setDownloadingCv] = useState(false);
  const [startingAiReview, setStartingAiReview] = useState(false);
  const [downloadingAiReview, setDownloadingAiReview] = useState(false);
  const [aiReviewConfigured, setAiReviewConfigured] = useState(false);
  const [aiReviewSimulated, setAiReviewSimulated] = useState(true);
  const [aiReviewModel, setAiReviewModel] = useState("mock-evidence-reviewer-v1");
  const [availableAiModels, setAvailableAiModels] = useState<Array<{ id: string; label: string }>>([]);
  const [selectedAiModel, setSelectedAiModel] = useState("");
  const [aiReviewNote, setAiReviewNote] = useState("Mock Reviewer aktif tanpa API key.");
  const createdInThisSessionRef = useRef(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelSuccess, setPanelSuccess] = useState<string | null>(null);
  const [selectedEvidenceFrame, setSelectedEvidenceFrame] = useState<{ url: string; alt: string; label: string } | null>(null);

  useEffect(() => {
    if (!selectedEvidenceFrame) return;
    const handleKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setSelectedEvidenceFrame(null); };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedEvidenceFrame]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/videos/ai-review/config")
      .then(async (response) => {
        if (!response.ok) throw new Error(await readError(response));
        return response.json() as Promise<{ configured: boolean; provider: string; simulated: boolean; model: string; availableModels?: Array<{ id: string; label: string }>; note?: string }>;
      })
      .then((payload) => {
        if (!cancelled) {
          setAiReviewConfigured(payload.configured === true);
          setAiReviewSimulated(payload.simulated === true);
          setAiReviewModel(payload.model || "mock-evidence-reviewer-v1");
          setAvailableAiModels(payload.availableModels ?? []);
          setSelectedAiModel(payload.model || "");
          setAiReviewNote(payload.note || "");
        }
      })
      .catch(() => {
        if (!cancelled) setAiReviewConfigured(false);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (createdInThisSessionRef.current && batch?.batchId) onBatchChange?.(batch.batchId);
  }, [batch?.batchId, onBatchChange]);

  useEffect(() => {
    let cancelled = false;
    const endpoint = initialBatchId
      ? `/api/videos/batches/${encodeURIComponent(initialBatchId)}`
      : null;
    const request = endpoint
      ? fetch(endpoint).then(async (response) => {
          if (!response.ok) throw new Error(await readError(response));
          return [await response.json() as VideoBatchStatus];
        })
      : Promise.resolve([] as VideoBatchStatus[]);
    request
      .then((items) => {
        if (!cancelled && items.length > 0) {
          setBatch(items[0]);
          if (!lenId.trim() && items[0].lenId) onLenIdChange(items[0].lenId);
        }
      })
      .catch(() => {
        // Redis and batch history are optional until the first batch is submitted.
      });
    return () => { cancelled = true; };
  }, [initialBatchId]);

  useEffect(() => {
    if (!batch || (!ACTIVE_STATUSES.has(batch.status) && batch.aiReviewSummary.queued === 0 && batch.aiReviewSummary.reviewing === 0)) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/videos/batches/${encodeURIComponent(batch.batchId)}`);
        if (!response.ok) throw new Error(await readError(response));
        const payload = await response.json() as VideoBatchStatus;
        if (!cancelled) setBatch(payload);
      } catch (error) {
        if (!cancelled) setPanelError(error instanceof Error ? error.message : "Gagal memperbarui status batch.");
      }
    };
    const interval = window.setInterval(() => void refresh(), 2000);
    void refresh();
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [batch?.batchId, batch?.status, batch?.aiReviewSummary.queued, batch?.aiReviewSummary.reviewing]);

  async function submitBatch() {
    if (!lenId.trim()) {
      setPanelError("ID audit belum tersedia. Kembali ke tahap identitas audit.");
      return;
    }
    if (!selectedFile) {
      setPanelError("Pilih file ZIP yang berisi video kunjungan.");
      return;
    }
    setPanelError(null);
    setPanelSuccess(null);
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      if (lenId.trim()) formData.append("lenId", lenId.trim());
      if (auditId) formData.append("auditId", auditId);
      const response = await fetch("/api/videos/batches", { method: "POST", headers: { "X-Upload-Started-At": new Date().toISOString() }, body: formData });
      if (!response.ok) throw new Error(await readError(response));
      const payload = await response.json() as VideoBatchStatus;
      createdInThisSessionRef.current = true;
      setBatch(payload);
      setSelectedFile(null);
      if (inputRef.current) inputRef.current.value = "";
      const ignored = payload.ignoredEntries?.length ?? 0;
      setPanelSuccess(`${payload.summary.total} video diterima${ignored ? `, ${ignored} file dilewati` : ""} pada batch ${payload.batchId}.`);
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : "Gagal mengirim ZIP video.");
    } finally {
      setUploading(false);
    }
  }

  async function adjustVideoDate(videoId: string) {
    if (!batch) return;
    setPanelError(null); setPanelSuccess(null);
    try {
      const response = await fetch(`/api/videos/batches/${encodeURIComponent(batch.batchId)}/videos/${encodeURIComponent(videoId)}/adjust-date`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ actorName: "Operator" }) });
      if (!response.ok) throw new Error(await readError(response));
      const refreshed = await fetch(`/api/videos/batches/${encodeURIComponent(batch.batchId)}`);
      if (!refreshed.ok) throw new Error(await readError(refreshed));
      setBatch(await refreshed.json() as VideoBatchStatus);
      setPanelSuccess(`Tanggal efektif ${videoId} disesuaikan dengan tanggal GPS ${batch.gpsAuditDate ?? "audit"}.`);
    } catch (error) { setPanelError(error instanceof Error ? error.message : "Gagal menyesuaikan tanggal video."); }
  }

  async function deleteMismatchedVideo(videoId: string) {
    if (!batch || !window.confirm(`Hapus video ${videoId} beserta file asli dan seluruh evidence turunannya?`)) return;
    setPanelError(null); setPanelSuccess(null);
    try {
      const response = await fetch(`/api/videos/batches/${encodeURIComponent(batch.batchId)}/videos/${encodeURIComponent(videoId)}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ actorName: "Operator" }) });
      if (!response.ok) throw new Error(await readError(response));
      const refreshed = await fetch(`/api/videos/batches/${encodeURIComponent(batch.batchId)}`);
      if (!refreshed.ok) throw new Error(await readError(refreshed));
      setBatch(await refreshed.json() as VideoBatchStatus);
      setPanelSuccess(`${videoId} dan file turunannya berhasil dihapus.`);
    } catch (error) { setPanelError(error instanceof Error ? error.message : "Gagal menghapus video."); }
  }

  function formatElapsed(ms: number | null | undefined): string {
    if (ms == null || !Number.isFinite(ms)) return "Belum tersedia";
    const seconds = Math.max(0, Math.round(ms / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    return [hours ? `${hours} jam` : "", minutes ? `${minutes} menit` : "", remainder || (!hours && !minutes) ? `${remainder} detik` : ""].filter(Boolean).join(" ");
  }

  async function downloadResult() {
    if (!batch) return;
    setDownloading(true);
    setPanelError(null);
    try {
      const response = await fetch(`/api/videos/batches/${encodeURIComponent(batch.batchId)}/result`);
      if (!response.ok) throw new Error(await readError(response));
      const payload = await response.json();
      downloadJson(`video-processing-${batch.batchId}.json`, payload);
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : "Gagal mengunduh hasil pemrosesan video.");
    } finally {
      setDownloading(false);
    }
  }

  async function downloadCvResult() {
    if (!batch) return;
    setDownloadingCv(true);
    setPanelError(null);
    try {
      const response = await fetch(`/api/videos/batches/${encodeURIComponent(batch.batchId)}/cv-result`);
      if (!response.ok) throw new Error(await readError(response));
      const payload = await response.json();
      downloadJson(`cv-detection-${batch.batchId}.json`, payload);
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : "Gagal mengunduh hasil Computer Vision.");
    } finally {
      setDownloadingCv(false);
    }
  }

  async function startAiReview(limit?: number) {
    if (!batch) return;
    setStartingAiReview(true);
    setPanelError(null);
    setPanelSuccess(null);
    try {
      const response = await fetch(`/api/videos/batches/${encodeURIComponent(batch.batchId)}/ai-review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(limit == null ? {} : { limit }), ...(selectedAiModel ? { model: selectedAiModel } : {}) }),
      });
      if (!response.ok) throw new Error(await readError(response));
      await response.json();
      const statusResponse = await fetch(`/api/videos/batches/${encodeURIComponent(batch.batchId)}`);
      if (statusResponse.ok) setBatch(await statusResponse.json() as VideoBatchStatus);
      // Queue state is shown in the live AI Review progress indicator; avoid a redundant banner.
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : "Gagal memulai GPT Evidence Reviewer.");
    } finally {
      setStartingAiReview(false);
    }
  }

  async function downloadAiReviewResult() {
    if (!batch) return;
    setDownloadingAiReview(true);
    setPanelError(null);
    try {
      const response = await fetch(`/api/videos/batches/${encodeURIComponent(batch.batchId)}/ai-review-result`);
      if (!response.ok) throw new Error(await readError(response));
      const payload = await response.json();
      downloadJson(`video-validation-${batch.batchId}.json`, payload);
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : "Gagal mengunduh video-validation.json.");
    } finally {
      setDownloadingAiReview(false);
    }
  }

  const summary = batch?.summary;
  const settled = summary ? summary.completed + summary.failed : 0;
  const progress = summary && summary.total > 0 ? Math.round((settled / summary.total) * 100) : 0;
  const isActive = batch ? ACTIVE_STATUSES.has(batch.status) : false;
  const batchLenMatches = reusedMode ? Boolean(batch) : Boolean(batch?.lenId && lenId.trim() && batch.lenId.trim().toLocaleLowerCase() === lenId.trim().toLocaleLowerCase());
  const processingSettled = Boolean(batch && !isActive && (batch.summary.completed + batch.summary.failed) > 0);
  const reviewSettled = Boolean(batch
    && batch.aiReviewSummary.completed + batch.aiReviewSummary.failed > 0
    && batch.aiReviewSummary.queued === 0
    && batch.aiReviewSummary.reviewing === 0
    && batch.aiReviewSummary.notRequested === 0);
  useEffect(() => { onProcessingSettled?.(processingSettled && batchLenMatches); }, [processingSettled, batchLenMatches, onProcessingSettled]);
  useEffect(() => { onReviewSettled?.(reviewSettled && batchLenMatches); }, [reviewSettled, batchLenMatches, onReviewSettled]);
  const statusClass = batch?.status === "COMPLETED" ? "green" : batch?.status === "FAILED" || batch?.status === "PARTIAL_FAILED" ? "red" : "amber";
  const firstCvSummary = batch?.videos.find((video) => video.computerVisionSummary)?.computerVisionSummary ?? null;
  const personModelMissing = firstCvSummary != null && (
    firstCvSummary.modelAvailability.person === false || firstCvSummary.humanMethod === "OPENCV_HOG_FALLBACK"
  );
  const shopModelMissing = firstCvSummary != null && (
    firstCvSummary.modelAvailability.shop === false || firstCvSummary.shopStatus === "MODEL_UNAVAILABLE"
  );
  const vehicleModelMissing = firstCvSummary != null && firstCvSummary.modelAvailability.vehicle === false;

  return (
    <section className="section-card video-batch-card">
      <div className="video-batch-heading">
        <div className="video-batch-icon">▣</div>
        <div>
          <h3>{phase === "upload" ? "Upload Video Kunjungan" : "AI Evidence Review"}</h3>
          <p>{phase === "upload" ? "Unggah satu ZIP video untuk diproses. Sistem akan mengekstrak metadata, koordinat, timestamp, dan frame bukti." : "Periksa hasil penilaian visual setiap video sebelum melanjutkan ke Final Audit."}</p>
        </div>
        <span className="status-pill gray">Orchestrator</span>
      </div>

      {panelError && <div className="notice error batch-notice">{panelError}</div>}
      {panelSuccess && phase === "upload" && <div className="notice success batch-notice">{panelSuccess}</div>}

      {phase === "upload" && (
        <div className="guided-upload-panel">
          {reusedMode
            ? <div className="notice success batch-notice"><strong>Batch video dari audit sebelumnya sedang digunakan.</strong> Upload baru dinonaktifkan agar batch sumber tidak tertimpa. Untuk mengganti sumber, mulai audit baru atau batalkan pilihan reuse.</div>
            : <>
              <div className="upload-audit-context">ID audit: <strong>{auditId || "Belum dibuat"}</strong> · Video ZIP akan ditautkan ke audit ini.</div>
              <div className="batch-input-grid batch-input-grid-single">
                <div className="batch-field">
                  <span>File video ZIP</span>
                  <input ref={inputRef} type="file" accept=".zip,application/zip" onChange={(event) => setSelectedFile(event.target.files?.[0] ?? null)}/>
                  <small>{selectedFile ? `${selectedFile.name} · ${formatBytes(selectedFile.size)}` : "Maksimal 2 GB per ZIP; maksimal 200 video."}</small>
                </div>
              </div>
              <div className="batch-actions">
                <button className="button primary" disabled={uploading || !selectedFile || !lenId.trim()} onClick={() => void submitBatch()}>
                  {uploading ? "Mengunggah & menyiapkan batch..." : "Upload dan proses video ZIP →"}
                </button>
              </div>
            </>}
          {processingSettled && batchLenMatches && <div className="guided-next-action"><div><strong>Pemrosesan video selesai</strong><span>{batch?.summary.completed ?? 0} video berhasil diproses, {batch?.summary.failed ?? 0} gagal. Tahap berikutnya adalah pemeriksaan bukti visual.</span></div><button className="button primary small" onClick={onContinueToReview}>Lanjut ke AI Review →</button></div>}
          {batch && processingSettled && !batchLenMatches && <div className="batch-model-notice"><strong>ID audit batch tidak cocok.</strong><p>ID audit batch video adalah {batch.lenId || "tidak tersedia"}, sedangkan audit ini menggunakan {lenId || "belum dibuat"}. Pastikan ZIP diunggah dari audit yang sedang aktif.</p></div>}
        </div>
      )}
      {phase === "review" && (
        <div className="guided-review-panel">
          {reusedMode && <div className="notice success batch-notice"><strong>Video dari Audit History aktif.</strong> Video dan hasil Computer Vision menggunakan batch reuse independen. {reusedAiReviewAvailable ? "Hasil AI Review juga menggunakan hasil tersimpan; tidak ada panggilan AI ulang." : "AI Review belum dijalankan pada batch ini dan siap diuji menggunakan model yang aktif."} Batch sumber tidak diubah.</div>}
          {!batch && <div className="notice error">Batch video belum ditemukan. Kembali ke tahap upload video dan kirim ZIP terlebih dahulu.</div>}
          {batch && (!reusedMode || !reusedAiReviewAvailable) && <div className="batch-actions ai-review-actions">
            {!aiReviewSimulated && availableAiModels.length > 0 && <label className="ai-model-selector"><span>Model AI Review</span><select value={selectedAiModel} onChange={(event) => setSelectedAiModel(event.target.value)} disabled={startingAiReview || isActive}><option value="">Gunakan model default server ({aiReviewModel})</option>{availableAiModels.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</select></label>}
            {aiReviewSimulated ? (
              <button className="button primary ai-review-start-button" disabled={isActive || startingAiReview || !aiReviewConfigured || batch.aiReviewSummary.queued > 0 || batch.aiReviewSummary.reviewing > 0 || !processingSettled || !batchLenMatches || batch.aiReviewSummary.notRequested === 0} onClick={() => void startAiReview()}>
                {startingAiReview ? "Menyiapkan Reviewer..." : "Jalankan Mock Evidence Review"}
              </button>
            ) : (
              <>
                <button className="button primary ai-review-start-button" disabled={isActive || startingAiReview || !aiReviewConfigured || batch.aiReviewSummary.queued > 0 || batch.aiReviewSummary.reviewing > 0 || !processingSettled || !batchLenMatches || batch.aiReviewSummary.notRequested === 0} onClick={() => void startAiReview()}>
                  {startingAiReview ? "Menyiapkan AI Review..." : "Jalankan AI Review Semua Video"}
                </button>
              </>
            )}
            {(batch.aiReviewSummary.completed + batch.aiReviewSummary.failed > 0) && <button className="button secondary small" disabled={downloadingAiReview} onClick={() => void downloadAiReviewResult()}>{downloadingAiReview ? "Menyiapkan JSON..." : "Download video-validation.json"}</button>}
          </div>}
          {reviewSettled && batchLenMatches && <div className="guided-next-action"><div><strong>AI Evidence Review selesai</strong><span>{batch?.aiReviewSummary.completed ?? 0} selesai dan {batch?.aiReviewSummary.failed ?? 0} gagal. Periksa ringkasan dan lanjutkan ke Final Audit.</span></div><button className="button primary small" onClick={onContinueToFinal}>Lanjut ke Final Audit →</button></div>}
          {batch && reviewSettled && !batchLenMatches && <div className="batch-model-notice"><strong>ID audit batch tidak cocok dengan GPS.</strong><p>AI Review sudah selesai, tetapi Final Audit harus menggunakan ID audit yang sama. Upload batch yang benar sebelum melanjutkan.</p></div>}
          {batch && batch.aiReviewSummary.notRequested > 0 && batch.aiReviewSummary.completed + batch.aiReviewSummary.failed > 0 && <div className="batch-model-notice"><strong>{batch.aiReviewSummary.notRequested} video belum direview.</strong><p>Final Audit belum bisa dijalankan sampai semua video yang dapat direview memiliki status akhir. Periksa kegagalan Computer Vision atau pemrosesan video.</p></div>}
        </div>
      )}
      {batch && !isActive && <details className="batch-technical-actions"><summary>Data teknis dan download hasil pemrosesan</summary><div className="batch-actions"><button className="button secondary small" disabled={downloading} onClick={() => void downloadResult()}>{downloading ? "Menyiapkan JSON..." : "Download video-processing.json"}</button><button className="button secondary small" disabled={downloadingCv} onClick={() => void downloadCvResult()}>{downloadingCv ? "Menyiapkan JSON..." : "Download cv-detection.json"}</button></div></details>}

      {batch && (
        <div className="batch-result">
          <div className="batch-result-heading">
            <div><span>Batch terakhir</span><strong>{batch.lenId || batch.batchId}</strong><small>{batch.originalZipFilename}</small></div>
            <span className={`status-pill ${statusClass}`}>{statusLabel(batch.status)}</span>
          </div>
          {(batch.ignoredEntries?.length ?? 0) > 0 && <div className="batch-model-notice"><strong>{batch.ignoredEntries?.length} file dilewati saat upload</strong>{batch.ignoredEntries?.map((entry, index) => <p key={`${entry.filename}-${index}`}><strong>{entry.filename}</strong>: {entry.reason}</p>)}</div>}
          <div className="video-processing-progress">
            <div className="batch-progress-heading">
              <div className="process-title"><strong>Video Processing</strong><span className="status-pill gray">Computer Vision</span></div>
              <strong>{progress}%</strong>
            </div>
            <div className={`batch-progress-track ${isActive ? "is-active" : "is-complete"}`} role="progressbar" aria-label="Progres Video Processing" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><div style={{ width: `${progress}%` }}/></div>
            <div className="process-duration">
              <strong>Waktu proses</strong>
              <span>{formatElapsed(batch.processingDurationMs)}{batch.processingStartedAt ? ` · mulai ${new Date(batch.processingStartedAt).toLocaleString("id-ID")}` : ""}{batch.processingCompletedAt ? ` · selesai ${new Date(batch.processingCompletedAt).toLocaleString("id-ID")}` : ""}</span>
            </div>
            <div className="batch-summary-grid">
              <div><strong>{summary?.total ?? 0}</strong><span>Total video</span></div>
              <div><strong>{summary?.completed ?? 0}</strong><span>Selesai</span></div>
              <div><strong>{summary?.processing ?? 0}</strong><span>Diproses</span></div>
              <div><strong>{summary?.queued ?? 0}</strong><span>Antrean</span></div>
              <div><strong>{summary?.failed ?? 0}</strong><span>Gagal</span></div>
            </div>
          </div>
          {!aiReviewConfigured && <div className="batch-model-notice"><strong>AI Reviewer belum siap.</strong><p>Untuk memakai AI sungguhan, atur AI_PROVIDER=openai dan OPENAI_API_KEY pada file .env root. Model default: gpt-6-luna. Mock tetap tersedia untuk simulasi gratis.</p></div>}
          {aiReviewConfigured && aiReviewSimulated && <div className="batch-model-notice"><strong>MODE SIMULASI AKTIF — tanpa API key dan tanpa biaya OpenAI.</strong><p>{aiReviewNote}</p><p>Mock Reviewer hanya menguji alur dan memetakan sinyal Computer Vision menjadi hasil simulasi. Mock tidak melihat atau memahami gambar, sehingga seluruh hasil tetap diberi label SIMULATED dan Final Audit akan dikunci ke REVIEW.</p></div>}
          {(batch.aiReviewSummary.queued + batch.aiReviewSummary.reviewing + batch.aiReviewSummary.completed + batch.aiReviewSummary.failed > 0) && (
            <div className="ai-review-progress">
              <div className="ai-review-progress-heading"><div><strong>AI Evidence Review</strong><span className={`status-pill ${aiReviewSimulated ? "amber" : "gray"}`}>{aiReviewSimulated ? "SIMULATED" : aiReviewModel}</span></div><strong>{Math.round(((batch.aiReviewSummary.completed + batch.aiReviewSummary.failed) / Math.max(1, batch.aiReviewSummary.completed + batch.aiReviewSummary.failed + batch.aiReviewSummary.queued + batch.aiReviewSummary.reviewing)) * 100)}%</strong></div>
              <div className={`batch-progress-track ai-progress-track ${batch.aiReviewSummary.queued + batch.aiReviewSummary.reviewing > 0 ? "is-active" : "is-complete"}`} role="progressbar" aria-label="Progres AI Evidence Review" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(((batch.aiReviewSummary.completed + batch.aiReviewSummary.failed) / Math.max(1, batch.aiReviewSummary.completed + batch.aiReviewSummary.failed + batch.aiReviewSummary.queued + batch.aiReviewSummary.reviewing)) * 100)}><div style={{ width: `${Math.round(((batch.aiReviewSummary.completed + batch.aiReviewSummary.failed) / Math.max(1, batch.aiReviewSummary.completed + batch.aiReviewSummary.failed + batch.aiReviewSummary.queued + batch.aiReviewSummary.reviewing)) * 100)}%` }}/></div>
              <div className="process-duration">
                <strong>Waktu AI Review</strong>
                <span>{formatElapsed(batch.aiReviewDurationMs)}{batch.aiReviewStartedAt ? ` · mulai ${new Date(batch.aiReviewStartedAt).toLocaleString("id-ID")}` : ""}{batch.aiReviewCompletedAt ? ` · selesai ${new Date(batch.aiReviewCompletedAt).toLocaleString("id-ID")}` : ""}</span>
              </div>
              <div className="batch-summary-grid">
                <div><strong>{batch.aiReviewSummary.completed}</strong><span>Selesai</span></div>
                <div><strong>{batch.aiReviewSummary.reviewing}</strong><span>Direview</span></div>
                <div><strong>{batch.aiReviewSummary.queued}</strong><span>Antrean</span></div>
                <div><strong>{batch.aiReviewSummary.failed}</strong><span>Gagal</span></div>
                {!aiReviewSimulated && <div><strong>{batch.aiReviewSummary.estimatedCostUsd == null ? "—" : `$${batch.aiReviewSummary.estimatedCostUsd.toFixed(6)}`}</strong><span>Estimasi biaya API</span></div>}
              </div>
              {!aiReviewSimulated && <small className="batch-video-coordinate">Token input: {batch.aiReviewSummary.inputTokens.toLocaleString("id-ID")} · output: {batch.aiReviewSummary.outputTokens.toLocaleString("id-ID")}</small>}
            </div>
          )}
          {(personModelMissing || shopModelMissing || vehicleModelMissing) && (
            <div className="batch-model-notice">
              <strong>Beberapa model Computer Vision belum tersedia.</strong>
              {personModelMissing && <p>Deteksi manusia lokal belum memakai model MediaPipe. GPT Reviewer tetap akan menilai manusia dari frame visual yang dikirim, tetapi hasil Computer Vision lokal bersifat indikatif.</p>}
              {shopModelMissing && <p>Model scene classifier lokal (Places365) belum tersedia. Ini tidak menghalangi GPT Shop Review; GPT akan menilai konteks toko dari frame pilihan pada tahap berikutnya.</p>}
              {vehicleModelMissing && <p>Pemeriksaan banner yang menempel pada kendaraan belum aktif. Tanpa model kendaraan, kandidat poster sengaja diturunkan menjadi REVIEW.</p>}
              <p>Untuk mengaktifkan pemeriksaan kendaraan pada pemrosesan batch berikutnya, jalankan dari root project:</p>
              <pre>docker compose exec video-worker python scripts/download_cv_models.py --vehicle-only{`\n`}docker compose restart video-worker</pre>
              <small>Batch yang sudah selesai tidak diproses ulang otomatis. Setelah model siap, kirim ulang batch pengujian yang ingin dianalisis.</small>
            </div>
          )}
          <div className="batch-video-list">
            {batch.videos.map((video) => (
              <div className="batch-video-row" key={video.videoId}>
                <div className="batch-video-header">
                  <div className="batch-video-main"><strong>{video.videoId}</strong><span title={video.filename}>{video.filename}</span></div>
                  <div className="batch-video-meta">
                  {video.durationSeconds != null && <small>{formatDuration(video.durationSeconds)}</small>}
                    <span className={`status-pill ${video.status === "COMPLETED" ? "green" : video.status === "FAILED" ? "red" : "amber"}`}>{statusLabel(video.status)}</span>
                  </div>
                </div>
                {video.error && <small className="batch-video-error">{video.error}</small>}
                {video.dateMismatch && <div className="batch-model-notice"><strong>⚠ Tanggal OCR berbeda dari tanggal GPS</strong><p>OCR: {video.recordingTimestamp ?? "Tidak terbaca"} · GPS: {batch.gpsAuditDate ?? "—"}. Video ditahan dan tidak akan dikirim ke AI Review sebelum ditangani.</p><div className="batch-actions"><button type="button" className="button primary small" onClick={() => void adjustVideoDate(video.videoId)}>Sesuaikan tanggal dengan GPS</button><button type="button" className="button secondary small" onClick={() => void deleteMismatchedVideo(video.videoId)}>Hapus video</button></div></div>}
                {video.dateAdjustedToGps && <small className="batch-video-coordinate">Tanggal efektif disesuaikan ke GPS. Timestamp OCR asli: {video.originalRecordingTimestamp ?? "—"}</small>}
                {video.coordinate && <small className="batch-video-coordinate">{video.coordinate.latitude.toFixed(6)}, {video.coordinate.longitude.toFixed(6)} · {video.coordinateSource ?? "GPS"}</small>}
                {video.computerVisionSummary && (
                  <div className="batch-cv-statuses">
                    <span className={`status-pill ${video.computerVisionSummary.posterStatus === "DETECTED" ? "green" : video.computerVisionSummary.posterStatus === "REVIEW" ? "amber" : "gray"}`}>
                      Poster: {video.computerVisionSummary.posterStatus ?? "—"}{video.computerVisionSummary.posterReference ? ` (${video.computerVisionSummary.posterReference})` : ""}
                    </span>
                    <span className={`status-pill ${video.computerVisionSummary.humanStatus === "DETECTED" ? "green" : video.computerVisionSummary.humanStatus === "REVIEW" || video.computerVisionSummary.humanStatus === "INCONCLUSIVE" ? "amber" : "gray"}`}>
                      Manusia: {video.computerVisionSummary.humanStatus ?? "—"}
                    </span>
                    <span className={`status-pill ${video.computerVisionSummary.shopStatus === "DETECTED" ? "green" : video.computerVisionSummary.shopStatus === "REVIEW" ? "amber" : "gray"}`}>
                      Toko: {video.computerVisionSummary.shopStatus ?? "—"}
                    </span>
                  </div>
                )}
                {video.computerVisionSummary?.evidenceFrames?.length ? (
                  <div className="batch-evidence-grid">
                    {video.computerVisionSummary.evidenceFrames.map((frame) => (
                      <button type="button" key={frame.url} className="batch-evidence-thumb" onClick={() => setSelectedEvidenceFrame({ url: frame.url, alt: `Bukti ${frame.categories.join(", ")} pada ${frame.frameTimeSeconds.toFixed(1)} detik`, label: `${frame.categories.join(" · ")} · ${frame.frameTimeSeconds.toFixed(1)}s` })} aria-label={`Perbesar bukti ${frame.categories.join(", ")}`}>
                        <AuthenticatedEvidenceImage url={frame.url} alt={`Bukti ${frame.categories.join(", ")} pada ${frame.frameTimeSeconds.toFixed(1)} detik`} loading="lazy"/>
                        <span>{frame.categories.join(" · ")} · {frame.frameTimeSeconds.toFixed(1)}s</span>
                      </button>
                    ))}
                  </div>
                ) : null}
                {video.computerVisionError && <small className="batch-video-error">Computer Vision: {video.computerVisionError}</small>}
                {video.aiReviewStatus !== "NOT_REQUESTED" && (
                  <div className="ai-review-video-result">
                    <div className="batch-cv-statuses">
                      <span className={`status-pill ${video.aiReviewStatus === "COMPLETED" ? "green" : video.aiReviewStatus === "FAILED" ? "red" : "amber"}`}>{video.aiReviewSummary?.simulated ? "MOCK" : "GPT"}: {video.aiReviewStatus}</span>
                      {video.aiReviewSummary && <span className={`status-pill ${video.aiReviewSummary.visualRecommendation === "PASS" ? "green" : video.aiReviewSummary.visualRecommendation === "FAIL" ? "red" : "amber"}`}>Visual: {video.aiReviewSummary.visualRecommendation}</span>}
                      {video.aiReviewSummary && <span className={`status-pill ${video.aiReviewSummary.posterStatus === "PASS" ? "green" : video.aiReviewSummary.posterStatus === "FAIL" ? "red" : "amber"}`}>Poster: {video.aiReviewSummary.posterStatus}</span>}
                      {video.aiReviewSummary && <span className={`status-pill ${video.aiReviewSummary.humanStatus === "PASS" ? "green" : video.aiReviewSummary.humanStatus === "FAIL" ? "red" : "amber"}`}>Manusia: {video.aiReviewSummary.humanStatus}</span>}
                      {video.aiReviewSummary && <span className={`status-pill ${video.aiReviewSummary.shopStatus === "PASS" ? "green" : video.aiReviewSummary.shopStatus === "FAIL" ? "red" : "amber"}`}>Toko: {video.aiReviewSummary.shopStatus}</span>}
                    </div>
                    {video.aiReviewSummary?.summary && <small className="batch-video-coordinate">{video.aiReviewSummary.simulated ? "Mock:" : "GPT:"} {video.aiReviewSummary.summary}</small>}
                    {video.aiReviewSummary && !video.aiReviewSummary.simulated && video.aiReviewSummary.estimatedCostUsd != null && <small className="batch-video-coordinate">Token: {video.aiReviewSummary.inputTokens.toLocaleString("id-ID")} in / {video.aiReviewSummary.outputTokens.toLocaleString("id-ID")} out · Estimasi ${video.aiReviewSummary.estimatedCostUsd.toFixed(6)}</small>}
                    {video.aiReviewError && <small className="batch-video-error">GPT Reviewer: {video.aiReviewError}</small>}
                  </div>
                )}
              </div>
            ))}
          </div>
          <p className="batch-footnote">Computer Vision merupakan deteksi bukti awal. Status HOG fallback, model yang belum tersedia, atau skor yang belum terkalibrasi tidak boleh diperlakukan sebagai keputusan validasi final.</p>
        </div>
      )}
      {selectedEvidenceFrame && (
        <div className="evidence-preview-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedEvidenceFrame(null); }}>
          <section className="evidence-preview-modal" role="dialog" aria-modal="true" aria-label="Preview frame bukti">
            <header><div><strong>Preview bukti kunjungan</strong><span>{selectedEvidenceFrame.label}</span></div><button type="button" className="evidence-preview-close" onClick={() => setSelectedEvidenceFrame(null)} aria-label="Tutup preview">×</button></header>
            <AuthenticatedEvidenceImage url={selectedEvidenceFrame.url} alt={selectedEvidenceFrame.alt} loading="eager"/>
          </section>
        </div>
      )}
    </section>
  );
}
