import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Queue, Worker, type Job } from "bullmq";
import yauzl from "yauzl";
import { createWriteStream } from "node:fs";
import { link, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type {
  VideoBatchItem,
  VideoBatchManifest,
  VideoBatchStatusResponse,
  VideoJobData,
  VideoProcessingResult,
  VideoProbePayload,
  VideoComputerVisionPayload,
  AiReviewJobData,
} from "./video-batch.types.js";
import { getAppStorageRoot } from "./video-batch.paths.js";
import { AiEvidenceReviewerService } from "./ai-review/ai-evidence-reviewer.service.js";
import { AuditPersistenceService } from "../audits/audit-persistence.service.js";

const VIDEO_QUEUE_NAME = "gps-sales-audit-video-processing";
const AI_REVIEW_QUEUE_NAME = "gps-sales-audit-ai-review";
const ALLOWED_VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".3gp", ".mkv", ".webm"]);
const MAX_VIDEO_FILES = Number(process.env.MAX_BATCH_VIDEO_FILES ?? 200);
const MAX_ZIP_ENTRIES = Number(process.env.MAX_BATCH_ZIP_ENTRIES ?? 1_000);
const MAX_VIDEO_SIZE_BYTES = Number(process.env.MAX_BATCH_VIDEO_SIZE_BYTES ?? 250 * 1024 * 1024);
const MAX_BATCH_UNCOMPRESSED_BYTES = Number(process.env.MAX_BATCH_UNCOMPRESSED_BYTES ?? 8 * 1024 * 1024 * 1024);
const DEFAULT_QUEUE_CONCURRENCY = Number(process.env.VIDEO_QUEUE_CONCURRENCY ?? 1);

@Injectable()
export class VideoBatchService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VideoBatchService.name);
  private readonly storageRoot = getAppStorageRoot();
  private queue: Queue<VideoJobData> | null = null;
  private worker: Worker<VideoJobData, { status: string }> | null = null;
  private queueReady: Promise<void> | null = null;
  private readonly batchLocks = new Map<string, Promise<void>>();
  private aiReviewQueue: Queue<AiReviewJobData> | null = null;
  private aiReviewWorker: Worker<AiReviewJobData, { status: string }> | null = null;
  private aiReviewQueueReady: Promise<void> | null = null;

  constructor(private readonly aiEvidenceReviewer: AiEvidenceReviewerService, private readonly audits: AuditPersistenceService) {}

  async createBatch(
    file: Express.Multer.File,
    lenIdInput?: string,
    auditIdInput?: string,
    uploadStartedAtInput?: string,
    uploadCompletedAtInput?: string,
  ): Promise<VideoBatchStatusResponse> {
    if (!file?.path) throw new BadRequestException("File ZIP tidak ditemukan.");
    if (extname(file.originalname).toLowerCase() !== ".zip") {
      await this.removeFileQuietly(file.path);
      throw new BadRequestException("File video harus dikirim dalam format .zip.");
    }
    if (file.size > 2 * 1024 * 1024 * 1024) {
      await this.removeFileQuietly(file.path);
      throw new BadRequestException("Ukuran ZIP melebihi batas 2 GB.");
    }

    try {
      await this.ensureQueueReady();
    } catch (error) {
      await this.removeFileQuietly(file.path);
      throw error;
    }

    const auditId = String(auditIdInput ?? "").trim();
    if (!auditId) { await this.removeFileQuietly(file.path); throw new BadRequestException("Audit ID aktif dari Step 2 wajib disertakan."); }
    let auditRun: Awaited<ReturnType<AuditPersistenceService["get"]>>;
    try {
      auditRun = await this.audits.get(auditId);
    } catch (error) {
      await this.removeFileQuietly(file.path);
      throw error;
    }
    // Step 2 persists the canonical GPS result as an artifact. It is the
    // authoritative source for video-date validation; audit_runs.audit_date
    // is only a denormalized history field and can be empty or stale.
    let gpsAuditDate = "";
    try {
      const gpsArtifact = await this.audits.readArtifact(auditId, "gps-audit") as {
        summary?: { date?: unknown };
      };
      const artifactDate = typeof gpsArtifact?.summary?.date === "string"
        ? gpsArtifact.summary.date.slice(0, 10)
        : "";
      if (/^\d{4}-\d{2}-\d{2}$/.test(artifactDate) && !Number.isNaN(Date.parse(`${artifactDate}T00:00:00.000Z`))) {
        gpsAuditDate = artifactDate;
      }
    } catch {
      // Older audit records may have no GPS artifact; use their saved audit date.
    }
    if (!gpsAuditDate) {
      const savedDate = typeof auditRun.auditDate === "string" ? auditRun.auditDate.slice(0, 10) : "";
      if (/^\d{4}-\d{2}-\d{2}$/.test(savedDate) && !Number.isNaN(Date.parse(`${savedDate}T00:00:00.000Z`))) {
        gpsAuditDate = savedDate;
      }
    }
    if (!gpsAuditDate) {
      await this.removeFileQuietly(file.path);
      throw new BadRequestException("Tanggal GPS tidak ditemukan pada hasil GPS Audit Step 2 (summary.date) maupun Audit History. Pastikan GPS Audit sudah tersimpan, lalu coba kembali.");
    }
    if (auditRun.auditDate !== gpsAuditDate) {
      await this.audits.update(auditId, { auditDate: gpsAuditDate });
    }

    const batchId = this.createBatchId();
    const batchDirectory = this.getBatchDirectory(batchId);
    const filesDirectory = join(batchDirectory, "files");

    try {
      await mkdir(filesDirectory, { recursive: true });
      const extracted = await this.extractVideoEntries(file.path, filesDirectory, gpsAuditDate);
      if (extracted.videos.length === 0 && extracted.ignoredEntries.length === 0) {
        throw new BadRequestException(
          "ZIP tidak berisi video yang didukung. Format: MP4, MOV, M4V, 3GP, MKV, atau WEBM.",
        );
      }

      const now = new Date().toISOString();
      const uploadStartedAt = uploadStartedAtInput && Number.isFinite(Date.parse(uploadStartedAtInput)) ? new Date(uploadStartedAtInput).toISOString() : now;
      const uploadCompletedAt = uploadCompletedAtInput && Number.isFinite(Date.parse(uploadCompletedAtInput)) ? new Date(uploadCompletedAtInput).toISOString() : now;
      const manifest: VideoBatchManifest = {
        schemaVersion: "1.0.0",
        batchId,
        lenId: this.normalizeLenId(lenIdInput),
        auditId,
        gpsAuditDate,
        originalZipFilename: file.originalname,
        createdAt: now,
        updatedAt: now,
        startedAt: null,
        uploadStartedAt,
        uploadCompletedAt,
        uploadDurationMs: Math.max(0, Date.parse(uploadCompletedAt) - Date.parse(uploadStartedAt)),
        processingDurationMs: null,
        aiReviewStartedAt: null,
        aiReviewCompletedAt: null,
        aiReviewDurationMs: null,
        evidenceDeletedAt: null,
        evidenceDeletedBy: null,
        evidenceDeletedFileCount: 0,
        status: extracted.videos.length > 0 ? "QUEUED" : "COMPLETED",
        completedAt: extracted.videos.length > 0 ? null : now,
        summary: this.summarize(extracted.videos),
        ignoredEntries: extracted.ignoredEntries,
        videos: extracted.videos,
      };

      await this.persistManifest(manifest);

      try {
        if (extracted.videos.length > 0) await this.queue!.addBulk(extracted.videos.map((video) => ({
          name: "probe-video",
          data: {
            batchId,
            videoId: video.videoId,
            filename: video.filename,
            filePath: join(batchDirectory, video.storageKey),
            sizeBytes: video.sizeBytes,
          },
          opts: {
            jobId: `${batchId}-${video.videoId}`,
            attempts: 2,
            backoff: { type: "exponential", delay: 3_000 },
            removeOnComplete: 500,
            removeOnFail: 500,
          },
        })));
      } catch (error) {
        const reason = `Gagal memasukkan video ke antrean Redis: ${this.errorMessage(error)}`;
        await this.updateBatch(batchId, (current) => {
          current.videos.forEach((video) => {
            video.status = "FAILED";
            video.error = reason;
            video.processedAt = new Date().toISOString();
          });
          current.completedAt = new Date().toISOString();
          current.ignoredEntries.push({ filename: file.originalname, reason });
        });
        throw new ServiceUnavailableException(
          `ZIP berhasil diekstrak, tetapi antrean Redis gagal menerima pekerjaan pada batch ${batchId}. Periksa Redis lalu coba ulang batch.`,
        );
      }

      return this.toStatusResponse(await this.readManifest(batchId));
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      await rm(batchDirectory, { recursive: true, force: true });
      if (error instanceof BadRequestException) throw error;
      this.logger.error(`Gagal membuat batch ${batchId}: ${this.errorMessage(error)}`);
      throw new BadRequestException(`ZIP tidak dapat diproses: ${this.errorMessage(error)}`);
    } finally {
      await this.removeFileQuietly(file.path);
    }
  }

  private dateFromVideoFilename(filename: string): string | null {
    const match = filename.match(/(?:^|\D)(20\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?([0-2]\d|3[01])(?:\D|$)/);
    if (!match) return null;
    const date = `${match[1]}-${match[2]}-${match[3]}`;
    const parsed = new Date(`${date}T00:00:00.000Z`);
    return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date ? null : date;
  }

  private localDateOnly(value: string | null | undefined): string | null {
    if (!value) return null;
    const match = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
    return match?.[1] ?? null;
  }

  async adjustVideoDateToGps(batchId: string, videoId: string, actorName: string): Promise<Record<string, unknown>> {
    const manifest = await this.readManifest(batchId);
    const video = manifest.videos.find((item) => item.videoId === videoId);
    if (!video) throw new NotFoundException("Video tidak ditemukan pada batch.");
    if (!manifest.gpsAuditDate) throw new BadRequestException("Tanggal GPS audit tidak tersedia.");
    if (!video.dateMismatch) throw new BadRequestException("Video tidak memiliki mismatch tanggal OCR yang perlu dikoreksi.");
    const original = video.originalRecordingTimestamp ?? video.recordingTimestamp;
    const timeMatch = original?.match(/[T ](\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)/);
    const time = timeMatch ? `T${timeMatch[1]}` : "T00:00:00.000Z";
    const effective = `${manifest.gpsAuditDate}${time}`;
    await this.updateBatch(batchId, (current) => {
      const target = current.videos.find((item) => item.videoId === videoId);
      if (!target) return;
      target.originalRecordingTimestamp = original ?? null;
      target.recordingTimestamp = effective;
      target.dateAdjustedToGps = true;
      target.dateMismatch = false;
      target.aiReviewStatus = "NOT_REQUESTED";
      target.aiReviewError = null;
    });
    if (manifest.auditId) await this.audits.appendEvent(manifest.auditId, "VIDEO_DATE_ADJUSTED", "Tanggal efektif video disesuaikan dengan tanggal GPS Step 2.", { batchId, videoId, filename: video.filename, originalOcrTimestamp: original, gpsDate: manifest.gpsAuditDate, effectiveTimestamp: effective, actorName });
    return { batchId, videoId, originalRecordingTimestamp: original ?? null, recordingTimestamp: effective, dateMismatch: false, dateAdjustedToGps: true };
  }

  async deleteMismatchedVideo(batchId: string, videoId: string, actorName: string): Promise<Record<string, unknown>> {
    const manifest = await this.readManifest(batchId);
    const video = manifest.videos.find((item) => item.videoId === videoId);
    if (!video) throw new NotFoundException("Video tidak ditemukan pada batch.");
    if (!video.dateMismatch) throw new BadRequestException("Penghapusan khusus ini hanya tersedia untuk video mismatch tanggal.");
    const root = resolve(this.getBatchDirectory(batchId));
    const targets = [video.storageKey ? resolve(root, video.storageKey) : null, resolve(root, "evidence", videoId)];
    for (const target of targets) {
      if (!target) continue;
      if (target !== root && !target.startsWith(`${root}${sep}`)) throw new BadRequestException("Lokasi file video tidak valid.");
      await rm(target, { recursive: true, force: true });
      try { await stat(target); throw new Error(`File masih ada setelah penghapusan: ${target}`); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    await this.updateBatch(batchId, (current) => {
      current.videos = current.videos.filter((item) => item.videoId !== videoId);
      current.summary = this.summarize(current.videos);
    });
    if (manifest.auditId) await this.audits.appendEvent(manifest.auditId, "VIDEO_DATE_MISMATCH_DELETED", "Video dihapus karena tanggal OCR berbeda dari tanggal GPS.", { batchId, videoId, filename: video.filename, originalOcrTimestamp: video.recordingTimestamp, gpsDate: manifest.gpsAuditDate, actorName });
    return { batchId, videoId, deleted: true };
  }

  async deleteBatchEvidence(batchId: string, auditId: string, actorName: string): Promise<Record<string, unknown>> {
    await this.audits.assertEvidenceDeletionAllowed(auditId, batchId);
    const manifest = await this.readManifest(batchId);
    if (manifest.evidenceDeletedAt) return { batchId, evidenceStatus: "DELETED", deletedAt: manifest.evidenceDeletedAt, fileCount: manifest.evidenceDeletedFileCount ?? 0 };
    const root = resolve(this.getBatchDirectory(batchId));
    const targets = [join(root, "files"), join(root, "evidence")];
    let fileCount = 0;
    for (const target of targets) {
      try {
        const entries = await readdir(target, { withFileTypes: true });
        const countFiles = async (dir: string): Promise<number> => {
          let total = 0;
          for (const entry of await readdir(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) total += await countFiles(path);
            else if (entry.isFile()) total += 1;
          }
          return total;
        };
        fileCount += await countFiles(target);
        await rm(target, { recursive: true, force: true });
      } catch { /* absent evidence folder is already deleted */ }
    }
    const deletedAt = new Date().toISOString();
    await this.updateBatch(batchId, (current) => {
      current.evidenceDeletedAt = deletedAt;
      current.evidenceDeletedBy = actorName || "Unknown";
      current.evidenceDeletedFileCount = fileCount;
      for (const video of current.videos) video.storageKey = "";
      for (const video of current.videos) {
        for (const frame of video.computerVision?.evidenceFrames ?? []) {
          delete frame.storageKey;
          delete frame.url;
          delete frame.imageBase64;
        }
      }
    });
    await this.audits.appendEvent(auditId, "EVIDENCE_DELETED", "Video asli dan frame evidence dihapus setelah audit selesai.", { batchId, fileCount, deletedAt, actorName });
    return { batchId, evidenceStatus: "DELETED", deletedAt, fileCount };
  }

  private updateProcessingTiming(manifest: VideoBatchManifest): void {
    const terminal = manifest.videos.every((video) => ["COMPLETED", "FAILED"].includes(video.status));
    if (terminal && manifest.startedAt && !manifest.processingDurationMs) {
      manifest.processingDurationMs = Math.max(0, Date.parse(manifest.completedAt ?? new Date().toISOString()) - Date.parse(manifest.startedAt));
    }
  }

  private updateAiReviewTiming(manifest: VideoBatchManifest): void {
    const reviewRequested = manifest.videos.some((video) => video.aiReviewStatus && video.aiReviewStatus !== "NOT_REQUESTED");
    const terminal = manifest.videos.every((video) => ["NOT_REQUESTED", "COMPLETED", "FAILED"].includes(video.aiReviewStatus ?? "NOT_REQUESTED"));
    if (reviewRequested && terminal && manifest.aiReviewStartedAt && !manifest.aiReviewCompletedAt) {
      manifest.aiReviewCompletedAt = new Date().toISOString();
      manifest.aiReviewDurationMs = Math.max(0, Date.parse(manifest.aiReviewCompletedAt) - Date.parse(manifest.aiReviewStartedAt));
    }
  }

  async getBatchStatus(batchId: string): Promise<VideoBatchStatusResponse> {
    return this.toStatusResponse(await this.readManifest(batchId));
  }

  async createReuseBatch(sourceBatchId: string, mode: "PROCESSING" | "AI_REVIEW"): Promise<Record<string, unknown>> {
    const source = await this.readManifest(sourceBatchId);
    const readiness = await this.getReuseReadiness(sourceBatchId) as Record<string, any>;
    const canReuse = mode === "PROCESSING" ? readiness.canReuseProcessing === true : readiness.canReuseAiReview === true;
    if (!canReuse) {
      const reasons = mode === "PROCESSING" ? readiness.processingReasons : readiness.aiReviewReasons;
      throw new BadRequestException(Array.isArray(reasons) && reasons.length ? reasons.join(" ") : "Batch sumber belum memenuhi syarat reuse.");
    }

    const targetBatchId = this.createBatchId();
    const sourceRoot = resolve(this.getBatchDirectory(sourceBatchId));
    const targetRoot = resolve(this.getBatchDirectory(targetBatchId));
    const linkTree = async (from: string, to: string): Promise<void> => {
      await mkdir(to, { recursive: true });
      for (const entry of await readdir(from, { withFileTypes: true })) {
        const sourcePath = join(from, entry.name);
        const targetPath = join(to, entry.name);
        if (entry.isDirectory()) await linkTree(sourcePath, targetPath);
        else if (entry.isFile() && entry.name !== "video-processing.json") await link(sourcePath, targetPath);
      }
    };

    try {
      await linkTree(sourceRoot, targetRoot);
      const now = new Date().toISOString();
      const clone: VideoBatchManifest = {
        ...source,
        batchId: targetBatchId,
        createdAt: now,
        updatedAt: now,
        reuseSourceBatchId: sourceBatchId,
        reuseMode: mode,
        aiReviewStartedAt: mode === "AI_REVIEW" ? source.aiReviewStartedAt : null,
        aiReviewCompletedAt: mode === "AI_REVIEW" ? source.aiReviewCompletedAt : null,
        aiReviewDurationMs: mode === "AI_REVIEW" ? source.aiReviewDurationMs : null,
        videos: source.videos.map((video) => mode === "AI_REVIEW" ? { ...video } : {
          ...video,
          aiReviewStatus: "NOT_REQUESTED",
          aiReview: null,
          aiReviewError: null,
        }),
      };
      await this.persistManifest(clone);
      return { sourceBatchId, batchId: targetBatchId, mode, summary: clone.summary, aiReviewSummary: this.toStatusResponse(clone).aiReviewSummary };
    } catch (error) {
      await rm(targetRoot, { recursive: true, force: true });
      throw new ServiceUnavailableException(`Gagal membuat batch reuse independen: ${this.errorMessage(error)}`);
    }
  }

  async getReuseReadiness(batchId: string): Promise<Record<string, unknown>> {
    const manifest = await this.readManifest(batchId);
    const pendingProcessing = manifest.videos.filter((video) => !["COMPLETED", "FAILED"].includes(video.status));
    const incompleteReview = manifest.videos.filter((video) => video.aiReviewStatus !== "COMPLETED");
    const missingReviewPayload = manifest.videos.filter((video) => video.aiReviewStatus === "COMPLETED" && !video.aiReview);
    const missingFiles: string[] = [];
    const missingEvidenceFrames: string[] = [];
    const batchRoot = resolve(this.getBatchDirectory(batchId));

    for (const video of manifest.videos) {
      if (typeof video.storageKey !== "string" || !video.storageKey.trim()) {
        missingFiles.push(video.filename);
      } else {
        const filePath = resolve(batchRoot, video.storageKey);
        if (!filePath.startsWith(`${batchRoot}${sep}`)) {
          missingFiles.push(video.filename);
        } else {
          try {
            const fileStat = await stat(filePath);
            if (!fileStat.isFile()) missingFiles.push(video.filename);
          } catch {
            missingFiles.push(video.filename);
          }
        }
      }

      for (const frame of video.computerVision?.evidenceFrames ?? []) {
        if (!frame.storageKey) {
          missingEvidenceFrames.push(`${video.filename}: ${frame.frameTimeSeconds}s`);
          continue;
        }
        const framePath = resolve(batchRoot, frame.storageKey);
        if (!framePath.startsWith(`${batchRoot}${sep}`)) {
          missingEvidenceFrames.push(`${video.filename}: ${frame.frameTimeSeconds}s`);
          continue;
        }
        try {
          const frameStat = await stat(framePath);
          if (!frameStat.isFile()) missingEvidenceFrames.push(`${video.filename}: ${frame.frameTimeSeconds}s`);
        } catch {
          missingEvidenceFrames.push(`${video.filename}: ${frame.frameTimeSeconds}s`);
        }
      }
    }

    const processingReasons: string[] = [];
    if (manifest.videos.length === 0) processingReasons.push("Batch tidak memiliki video.");
    if (pendingProcessing.length > 0) processingReasons.push(`${pendingProcessing.length} video masih dalam proses Video Processing.`);
    if (missingFiles.length > 0) processingReasons.push(`${missingFiles.length} file video sumber tidak ditemukan.`);
    if (missingEvidenceFrames.length > 0) processingReasons.push(`${missingEvidenceFrames.length} frame evidence tidak tersedia.`);
    const aiReviewReasons = [...processingReasons];
    if (incompleteReview.length > 0) aiReviewReasons.push(`${incompleteReview.length} video belum memiliki hasil AI Review COMPLETED.`);
    if (missingReviewPayload.length > 0) aiReviewReasons.push(`${missingReviewPayload.length} video berstatus AI Review selesai tetapi payload hasilnya tidak tersedia.`);

    return {
      batchId,
      canReuse: aiReviewReasons.length === 0,
      canReuseProcessing: processingReasons.length === 0,
      canReuseAiReview: aiReviewReasons.length === 0,
      processingReasons,
      aiReviewReasons,
      reasons: aiReviewReasons,
      originalZipFilename: manifest.originalZipFilename,
      lenId: manifest.lenId,
      createdAt: manifest.createdAt,
      completedAt: manifest.completedAt,
      uploadStartedAt: manifest.uploadStartedAt ?? null,
      uploadCompletedAt: manifest.uploadCompletedAt ?? null,
      uploadDurationMs: manifest.uploadDurationMs ?? null,
      processingStartedAt: manifest.startedAt ?? null,
      processingCompletedAt: manifest.completedAt ?? null,
      processingDurationMs: manifest.processingDurationMs ?? null,
      aiReviewStartedAt: manifest.aiReviewStartedAt ?? null,
      aiReviewCompletedAt: manifest.aiReviewCompletedAt ?? null,
      aiReviewDurationMs: manifest.aiReviewDurationMs ?? null,
      evidenceStatus: manifest.evidenceDeletedAt ? "DELETED" : "AVAILABLE",
      evidenceDeletedAt: manifest.evidenceDeletedAt ?? null,
      status: manifest.status,
      summary: manifest.summary,
      aiReviewSummary: this.toStatusResponse(manifest).aiReviewSummary,
      missingFiles,
      missingEvidenceFrames,
    };
  }

  async getBatchResult(batchId: string): Promise<VideoProcessingResult> {
    const manifest = await this.readManifest(batchId);
    return {
      ...manifest,
      output: "video-processing.json",
      note: "Hasil pemrosesan metadata, GPS overlay OCR, dan Computer Vision per video. Ini belum merupakan keputusan validasi kunjungan final.",
    };
  }

  getAiReviewConfiguration(): { configured: boolean; provider: string; simulated: boolean; model: string; availableModels: { id: string; label: string }[]; note: string } {
    const provider = this.aiEvidenceReviewer.getProvider();
    const simulated = this.aiEvidenceReviewer.isSimulated();
    return {
      configured: this.aiEvidenceReviewer.isConfigured(),
      provider,
      simulated,
      model: this.aiEvidenceReviewer.getModel(),
      availableModels: this.aiEvidenceReviewer.getAvailableModels(),
      note: simulated
        ? "Mock Reviewer aktif. Tidak ada API eksternal atau biaya OpenAI; hasil hanya simulasi alur berdasarkan metadata Computer Vision."
        : `OpenAI aktif menggunakan ${this.aiEvidenceReviewer.getModel()}. AI Review memproses hingga seluruh video eligible dalam batch; maksimal ${Math.max(1, Math.min(8, Number(process.env.AI_REVIEW_MAX_FRAMES ?? 8)))} frame bukti per video. MP4 utuh tidak dikirim ke OpenAI.`,
    };
  }

  async startAiReview(batchId: string, requestedLimit?: number, requestedModel?: string): Promise<Record<string, unknown>> {
    const manifest = await this.readManifest(batchId);
    if (!this.aiEvidenceReviewer.isConfigured()) {
      throw new ServiceUnavailableException(
        "AI Reviewer belum siap. Jika ingin menggunakan OpenAI, isi OPENAI_API_KEY atau ubah AI_PROVIDER=mock untuk mode simulasi.",
      );
    }
    const selectedModel = this.aiEvidenceReviewer.isSimulated()
      ? this.aiEvidenceReviewer.getModel()
      : (requestedModel?.trim() || this.aiEvidenceReviewer.getModel());
    if (!this.aiEvidenceReviewer.isSimulated() && !this.aiEvidenceReviewer.isSupportedModel(selectedModel)) {
      throw new BadRequestException("Model AI Review tidak didukung. Pilih salah satu model yang tersedia pada katalog.");
    }
    const unfinished = manifest.videos.filter((video) => video.status !== "COMPLETED");
    if (unfinished.length > 0) {
      throw new BadRequestException(`Tunggu sampai seluruh video selesai diproses. ${unfinished.length} video masih belum selesai.`);
    }
    await this.ensureAiReviewQueueReady();

    const allEligible = manifest.videos.filter((video) =>
      video.computerVision && !video.dateMismatch && video.aiReviewStatus !== "COMPLETED" && video.aiReviewStatus !== "QUEUED" && video.aiReviewStatus !== "REVIEWING",
    );
    const limit = requestedLimit == null
      ? Math.max(1, allEligible.length)
      : Math.max(1, Math.min(10_000, Math.floor(Number(requestedLimit) || allEligible.length)));
    const eligible = allEligible.slice(0, limit);
    const withoutCv = manifest.videos.filter((video) => !video.computerVision);
    const aiRunStartedAt = new Date().toISOString();
    await this.updateBatch(batchId, (current) => {
      current.aiReviewStartedAt = aiRunStartedAt;
      current.aiReviewCompletedAt = null;
      current.aiReviewDurationMs = null;
      for (const video of current.videos) {
        if (!video.computerVision && video.aiReviewStatus !== "COMPLETED") {
          video.aiReviewStatus = "FAILED";
          video.aiReviewError = video.computerVisionError || "Computer Vision belum menghasilkan data untuk video ini.";
        }
      }
      for (const video of current.videos) {
        if (eligible.some((item) => item.videoId === video.videoId)) {
          video.aiReviewStatus = "QUEUED";
          video.aiReviewError = null;
        }
      }
    });

    try {
      if (eligible.length > 0) {
        const reviewRunId = randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
        await this.aiReviewQueue!.addBulk(eligible.map((video) => ({
          name: "review-video-evidence",
          data: { batchId, videoId: video.videoId, model: selectedModel },
          opts: {
            jobId: `${batchId}-${video.videoId}-AI-${reviewRunId}`,
            attempts: 2,
            backoff: { type: "exponential", delay: 5_000 },
            removeOnComplete: 500,
            removeOnFail: 500,
          },
        })));
      }
    } catch (error) {
      await this.updateBatch(batchId, (current) => {
        for (const video of current.videos) {
          if (eligible.some((item) => item.videoId === video.videoId) && video.aiReviewStatus === "QUEUED") {
            video.aiReviewStatus = "FAILED";
            video.aiReviewError = `Gagal memasukkan GPT review ke antrean: ${this.errorMessage(error)}`;
          }
        }
      });
      throw new ServiceUnavailableException(`Antrean GPT Reviewer tidak dapat menerima job: ${this.errorMessage(error)}`);
    }

    return {
      batchId,
      status: "QUEUED",
      queued: eligible.length,
      skippedAlreadyCompleted: manifest.videos.length - allEligible.length - withoutCv.length,
      remainingNotRequested: Math.max(0, allEligible.length - eligible.length),
      requestedLimit: limit,
      failedWithoutComputerVision: withoutCv.length,
      provider: this.aiEvidenceReviewer.getProvider(),
      simulated: this.aiEvidenceReviewer.isSimulated(),
      model: selectedModel,
      note: this.aiEvidenceReviewer.isSimulated()
        ? "Satu job Mock Reviewer dibuat untuk setiap video. Tidak ada panggilan API eksternal; hasil diberi label SIMULATED dan tidak boleh dipakai sebagai keputusan validasi final."
        : "Satu permintaan GPT dibuat untuk setiap video. Video MP4 utuh tidak dikirim; hanya JSON deteksi dan gambar evidence terpilih.",
    };
  }

  async getAiReviewResult(batchId: string): Promise<Record<string, unknown>> {
    const manifest = await this.readManifest(batchId);
    const counts = { total: manifest.videos.length, queued: 0, reviewing: 0, completed: 0, failed: 0, notRequested: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 as number | null };
    let pricingComplete = true;
    for (const video of manifest.videos) {
      const status = video.aiReviewStatus ?? "NOT_REQUESTED";
      if (status === "QUEUED") counts.queued += 1;
      else if (status === "REVIEWING") counts.reviewing += 1;
      else if (status === "COMPLETED") counts.completed += 1;
      else if (status === "FAILED") counts.failed += 1;
      else counts.notRequested += 1;
      const reviewer = (video.aiReview as Record<string, any> | null)?.reviewer;
      counts.inputTokens += Number(reviewer?.inputTokens ?? 0) || 0;
      counts.outputTokens += Number(reviewer?.outputTokens ?? 0) || 0;
      if (reviewer?.provider === "openai" && reviewer?.estimatedCostUsd == null) pricingComplete = false;
      if (counts.estimatedCostUsd !== null) counts.estimatedCostUsd += Number(reviewer?.estimatedCostUsd ?? 0) || 0;
    }
    if (!pricingComplete) counts.estimatedCostUsd = null;
    // Reviewer identity must come from the stored per-video results, not the
    // currently configured provider. This keeps reused batches deterministic
    // even if AI_PROVIDER or the model changes after the original review.
    const reviewerMetadata = manifest.videos
      .map((video) => (video.aiReview as Record<string, any> | null)?.reviewer)
      .filter((reviewer) => reviewer && typeof reviewer.provider === "string");
    const providers = [...new Set(reviewerMetadata.map((reviewer) => String(reviewer.provider)))];
    const models = [...new Set(reviewerMetadata.map((reviewer) => String(reviewer.model ?? "")).filter(Boolean))];
    return {
      schemaVersion: "1.0.0",
      batchId: manifest.batchId,
      lenId: manifest.lenId,
      createdAt: manifest.updatedAt,
      reviewer: {
        provider: providers.length === 1 ? providers[0] : providers.length > 1 ? "mixed" : "unknown",
        model: models.length === 1 ? models[0] : models.length > 1 ? "mixed" : null,
        simulated: reviewerMetadata.some((reviewer) => reviewer.simulated === true),
      },
      summary: counts,
      videos: manifest.videos.map((video) => ({
        videoId: video.videoId,
        filename: video.filename,
        status: video.aiReviewStatus ?? "NOT_REQUESTED",
        error: video.aiReviewError ?? null,
        durationSeconds: video.durationSeconds,
        recordingTimestamp: video.recordingTimestamp,
        coordinateSource: video.coordinateSource,
        coordinate: video.coordinate,
        coordinateQuality: (() => {
          const gps = video.probe?.gps_extraction as Record<string, any> | null | undefined;
          const extracted = gps?.coordinate ?? gps?.overlay_ocr?.coordinate ?? null;
          return extracted ? {
            consistencyStatus: extracted.consistency_status ?? null,
            observationCount: extracted.observation_count ?? null,
            inlierCount: extracted.inlier_count ?? null,
            outlierCount: extracted.outlier_count ?? null,
            maxDeviationFromMedianM: extracted.max_deviation_from_median_m ?? null,
            maxObservedDeviationM: extracted.max_observed_deviation_m ?? null,
          } : null;
        })(),
        review: video.aiReview ?? null,
      })),
      output: "video-validation.json",
      note: this.aiEvidenceReviewer.isSimulated()
        ? "SIMULATED: hasil Mock Reviewer hanya menguji integrasi. Tidak ada analisis visual GPT dan hasil ini tidak dapat menghasilkan kunjungan VALID. Lokasi tetap dicocokkan deterministik oleh Final Audit Engine."
        : "Hasil GPT adalah penilaian bukti visual poster, manusia, dan toko. Lokasi tidak diputuskan GPT; geofence/customer matching tetap menjadi tugas Final Audit Engine.",
    };
  }

  async getComputerVisionResult(batchId: string): Promise<Record<string, unknown>> {
    const manifest = await this.readManifest(batchId);
    const videos = manifest.videos.map((video) => ({
      videoId: video.videoId,
      filename: video.filename,
      durationSeconds: video.durationSeconds,
      recordingTimestamp: video.recordingTimestamp,
      coordinateSource: video.coordinateSource,
      coordinate: video.coordinate,
      status: video.status,
      computerVision: video.computerVision ?? null,
      computerVisionError: video.computerVisionError ?? null,
    }));
    const statusCount = (key: "poster" | "human" | "shop" | "vehicles") => videos.reduce<Record<string, number>>((counts, video) => {
      const payload = video.computerVision as VideoComputerVisionPayload | null;
      const status = payload?.[key]?.status ?? "NOT_RUN";
      counts[String(status)] = (counts[String(status)] ?? 0) + 1;
      return counts;
    }, {});
    return {
      schemaVersion: "1.0.0",
      batchId: manifest.batchId,
      lenId: manifest.lenId,
      createdAt: new Date().toISOString(),
      summary: {
        totalVideos: videos.length,
        computerVisionCompleted: videos.filter((video) => video.computerVision != null).length,
        computerVisionErrors: videos.filter((video) => video.computerVisionError != null).length,
        poster: statusCount("poster"),
        human: statusCount("human"),
        shop: statusCount("shop"),
        vehicles: statusCount("vehicles"),
      },
      modelAvailability: (() => {
        const firstPayload = manifest.videos.find((video) => video.computerVision)?.computerVision;
        const models = firstPayload?.modelStatus ?? {};
        return {
          person: models.personModelAvailable === true,
          shop: models.shopModelAvailable === true,
          vehicle: models.vehicleModelAvailable === true,
        };
      })(),
      videos,
      output: "cv-detection.json",
      note: "Hasil Computer Vision merupakan bukti deteksi awal, bukan keputusan validasi kunjungan. Status REVIEW/INCONCLUSIVE memerlukan pemeriksaan lebih lanjut; confidence/model score bukan probabilitas akurasi terkalibrasi.",
    };
  }

  async listRecentBatches(limitInput = 10): Promise<VideoBatchStatusResponse[]> {
    const limit = Math.min(50, Math.max(1, Number.isFinite(limitInput) ? Math.floor(limitInput) : 10));
    const root = join(this.storageRoot, "video-batches");
    try {
      const entries = await readdir(root, { withFileTypes: true });
      const manifests = await Promise.all(entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          try { return await this.readManifest(entry.name); }
          catch { return null; }
        }));
      return manifests
        .filter((item): item is VideoBatchManifest => item !== null)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, limit)
        .map((item) => this.toStatusResponse(item));
    } catch {
      return [];
    }
  }

  onModuleInit(): void {
    // Start queue consumers on API startup so queued jobs resume after restarts.
    // Redis is optional for the rest of the API, so a missing Redis instance is non-fatal here.
    void this.ensureQueueReady().catch((error: unknown) => {
      this.logger.warn(`Video queue belum aktif saat startup: ${this.errorMessage(error)}`);
    });
    if (this.aiEvidenceReviewer.isConfigured()) {
      void this.ensureAiReviewQueueReady().catch((error: unknown) => {
        this.logger.warn(`AI review queue belum aktif saat startup: ${this.errorMessage(error)}`);
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled([
      this.worker?.close(),
      this.queue?.close(),
      this.aiReviewWorker?.close(),
      this.aiReviewQueue?.close(),
    ].filter((item): item is Promise<void> => Boolean(item)));
  }

  private async ensureQueueReady(): Promise<void> {
    if (!this.queueReady) {
      this.queueReady = (async () => {
        const connection = this.redisConnectionOptions();
        this.queue = new Queue<VideoJobData>(VIDEO_QUEUE_NAME, {
          connection,
          defaultJobOptions: {
            removeOnComplete: 500,
            removeOnFail: 500,
          },
        });
        this.worker = new Worker<VideoJobData, { status: string }>(
          VIDEO_QUEUE_NAME,
          (job) => this.processVideoJob(job),
          {
            connection,
            concurrency: Math.max(1, Math.min(4, DEFAULT_QUEUE_CONCURRENCY)),
            limiter: { max: 4, duration: 1_000 },
            lockDuration: 15 * 60 * 1_000,
            maxStalledCount: 1,
          },
        );
        this.worker.on("error", (error) => this.logger.error(`Video queue worker error: ${error.message}`));
        const readiness = Promise.all([this.queue.waitUntilReady(), this.worker.waitUntilReady()]).then(() => undefined);
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            readiness,
            new Promise<never>((_, reject) => {
              timeoutHandle = setTimeout(() => reject(new Error("Redis readiness timeout after 8 seconds.")), 8_000);
            }),
          ]);
        } finally {
          if (timeoutHandle) clearTimeout(timeoutHandle);
        }
        this.logger.log(`Video queue ready; concurrency=${Math.max(1, Math.min(4, DEFAULT_QUEUE_CONCURRENCY))}`);
      })().catch(async (error: unknown) => {
        await Promise.allSettled([this.worker?.close(), this.queue?.close()].filter((item): item is Promise<void> => Boolean(item)));
        this.worker = null;
        this.queue = null;
        this.queueReady = null;
        throw new ServiceUnavailableException(
          `Redis queue belum siap. Jalankan "docker compose up -d redis" lalu coba lagi. Detail: ${this.errorMessage(error)}`,
        );
      });
    }
    await this.queueReady;
  }

  private async ensureAiReviewQueueReady(): Promise<void> {
    if (!this.aiReviewQueueReady) {
      this.aiReviewQueueReady = (async () => {
        const connection = this.redisConnectionOptions();
        this.aiReviewQueue = new Queue<AiReviewJobData>(AI_REVIEW_QUEUE_NAME, {
          connection,
          defaultJobOptions: { removeOnComplete: 500, removeOnFail: 500 },
        });
        const concurrency = Math.max(1, Math.min(4, Number(process.env.AI_REVIEW_QUEUE_CONCURRENCY ?? 1)));
        this.aiReviewWorker = new Worker<AiReviewJobData, { status: string }>(
          AI_REVIEW_QUEUE_NAME,
          (job) => this.processAiReviewJob(job),
          {
            connection,
            concurrency,
            limiter: { max: 2, duration: 1_000 },
            lockDuration: 10 * 60 * 1_000,
            maxStalledCount: 1,
          },
        );
        this.aiReviewWorker.on("error", (error) => this.logger.error(`AI review worker error: ${error.message}`));
        await Promise.all([this.aiReviewQueue.waitUntilReady(), this.aiReviewWorker.waitUntilReady()]);
        this.logger.log(`AI review queue ready; concurrency=${concurrency}; model=${this.aiEvidenceReviewer.getModel()}`);
      })().catch(async (error: unknown) => {
        await Promise.allSettled([this.aiReviewWorker?.close(), this.aiReviewQueue?.close()].filter((item): item is Promise<void> => Boolean(item)));
        this.aiReviewWorker = null;
        this.aiReviewQueue = null;
        this.aiReviewQueueReady = null;
        throw new ServiceUnavailableException(`Redis queue GPT Reviewer belum siap: ${this.errorMessage(error)}`);
      });
    }
    await this.aiReviewQueueReady;
  }

  private async processAiReviewJob(job: Job<AiReviewJobData>): Promise<{ status: string }> {
    const { batchId, videoId, model } = job.data;
    await this.updateBatch(batchId, (manifest) => {
      const video = manifest.videos.find((item) => item.videoId === videoId);
      if (!video) throw new Error(`Video ${videoId} tidak ditemukan pada batch ${batchId}.`);
      video.aiReviewStatus = "REVIEWING";
      video.aiReviewError = null;
    });

    try {
      const manifest = await this.readManifest(batchId);
      const video = manifest.videos.find((item) => item.videoId === videoId);
      if (!video?.computerVision) throw new Error("Hasil Computer Vision tidak tersedia untuk video ini.");
      const storedFrames = (video.computerVision.evidenceFrames ?? [])
        .filter((frame) => typeof frame.storageKey === "string" && !frame.storageError)
        .slice(0, 8);
      const evidenceFrames = storedFrames.map((frame) => {
        const absolutePath = resolve(this.getBatchDirectory(batchId), frame.storageKey!);
        const batchRoot = resolve(this.getBatchDirectory(batchId));
        if (!absolutePath.startsWith(`${batchRoot}${sep}`)) throw new Error("Storage key evidence tidak valid.");
        return { frameTimeSeconds: frame.frameTimeSeconds, categories: frame.categories, absolutePath };
      });
      const result = await this.aiEvidenceReviewer.review({
        batchId,
        lenId: manifest.lenId,
        videoId,
        filename: video.filename,
        durationSeconds: video.durationSeconds,
        recordingTimestamp: video.recordingTimestamp,
        coordinateSource: video.coordinateSource,
        coordinate: video.coordinate,
        computerVision: video.computerVision as Record<string, unknown>,
        evidenceFrames,
      }, model);
      await this.updateBatch(batchId, (current) => {
        const currentVideo = current.videos.find((item) => item.videoId === videoId);
        if (!currentVideo) return;
        currentVideo.aiReviewStatus = "COMPLETED";
        currentVideo.aiReview = result as unknown as Record<string, unknown>;
        // AI coordinate fallback is applied only when the original OCR/GPS
        // extraction had no coordinate. Keep the raw OCR diagnostics in probe.
        if (!currentVideo.coordinate && result.locationOcrFallback.status === "FOUND" && result.locationOcrFallback.coordinate) {
          currentVideo.coordinate = result.locationOcrFallback.coordinate;
          currentVideo.coordinateSource = "AI_FRAME_READING";
        }
        currentVideo.aiReviewError = null;
        this.updateAiReviewTiming(current);
      });
      return { status: "COMPLETED" };
    } catch (error) {
      const attempt = job.attemptsMade + 1;
      const maxAttempts = Number(job.opts.attempts ?? 1);
      const finalAttempt = attempt >= maxAttempts;
      await this.updateBatch(batchId, (manifest) => {
        const video = manifest.videos.find((item) => item.videoId === videoId);
        if (!video) return;
        video.aiReviewStatus = finalAttempt ? "FAILED" : "QUEUED";
        video.aiReviewError = this.errorMessage(error);
        this.updateAiReviewTiming(manifest);
      });
      if (!finalAttempt) throw error;
      this.logger.warn(`AI review ${videoId} failed after ${attempt} attempts: ${this.errorMessage(error)}`);
      return { status: "FAILED" };
    }
  }

  private redisConnectionOptions() {
    const redisUrl = new URL(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
    const options: {
      host: string;
      port: number;
      username?: string;
      password?: string;
      db?: number;
      maxRetriesPerRequest: null;
      retryStrategy?: (times: number) => number | null;
      tls?: {};
    } = {
      host: redisUrl.hostname || "127.0.0.1",
      port: Number(redisUrl.port || 6379),
      maxRetriesPerRequest: null,
      retryStrategy: (times: number) => times > 5 ? null : Math.min(times * 250, 1_000),
    };
    if (redisUrl.username) options.username = decodeURIComponent(redisUrl.username);
    if (redisUrl.password) options.password = decodeURIComponent(redisUrl.password);
    const db = redisUrl.pathname.replace(/^\//, "");
    if (db) options.db = Number(db);
    if (redisUrl.protocol === "rediss:") options.tls = {};
    return options;
  }

  private async processVideoJob(job: Job<VideoJobData>): Promise<{ status: string }> {
    const data = job.data;
    await this.updateBatch(data.batchId, (manifest) => {
      const video = manifest.videos.find((item) => item.videoId === data.videoId);
      if (!video) throw new Error(`Video ${data.videoId} tidak ditemukan pada manifest ${data.batchId}.`);
      video.status = "PROCESSING";
      video.attemptsMade = job.attemptsMade + 1;
      video.startedAt ??= new Date().toISOString();
      video.error = null;
      manifest.startedAt ??= new Date().toISOString();
    });

    try {
      // CV runs first. Its extracted frame set is passed to OCR inside the worker,
      // avoiding a second FFmpeg frame-extraction pass for the normal OCR path.
      let computerVision: VideoComputerVisionPayload | null = null;
      let computerVisionError: string | null = null;
      try {
        computerVision = await this.callVideoWorkerComputerVision(data.filePath, data.filename);
        await this.persistCvEvidenceFrames(data.batchId, data.videoId, computerVision);
      } catch (error) {
        computerVisionError = this.errorMessage(error);
        this.logger.warn(`Computer Vision tidak selesai untuk ${data.filename}: ${computerVisionError}`);
      }
      const probe = await this.callVideoWorker(data.filePath, data.filename, Boolean(computerVision));
      if (computerVision && computerVision.overlayOcr && typeof computerVision.overlayOcr === "object") {
        const overlayOcr = computerVision.overlayOcr as Record<string, unknown>;
        const coordinate = overlayOcr.coordinate as Record<string, unknown> | null;
        const existing = (probe.gps_extraction ?? {}) as Record<string, unknown>;
        if (!probe.gps_metadata && coordinate) {
          probe.gps_extraction = { ...existing, status: "FOUND_OVERLAY_OCR", source: "VIDEO_OVERLAY_OCR", coordinate, overlay_ocr: overlayOcr };
        } else {
          probe.gps_extraction = { ...existing, overlay_ocr: overlayOcr };
        }
        if (overlayOcr.timestamp_range && typeof overlayOcr.timestamp_range === "object") {
          const range = overlayOcr.timestamp_range as Record<string, unknown>;
          if (typeof range.first === "string") {
            probe.recording_timestamp = range.first;
            probe.recording_timestamp_source = "VIDEO_OVERLAY_OCR";
          }
        }
      }
      await this.updateBatch(data.batchId, (manifest) => {
        const video = manifest.videos.find((item) => item.videoId === data.videoId);
        if (!video) throw new Error(`Video ${data.videoId} tidak ditemukan saat menyimpan hasil.`);
        const extraction = probe.gps_extraction as Record<string, unknown> | undefined;
        const coordinate = extraction?.coordinate as { latitude?: number; longitude?: number } | null | undefined;
        const fallbackCoordinate = probe.gps_metadata as { latitude?: number; longitude?: number } | null | undefined;
        const resolvedCoordinate = coordinate ?? fallbackCoordinate;
        video.status = "COMPLETED";
        video.processedAt = new Date().toISOString();
        video.durationSeconds = typeof probe.duration_seconds === "number" ? probe.duration_seconds : null;
        video.recordingTimestamp = typeof probe.recording_timestamp === "string" ? probe.recording_timestamp : null;
        video.originalRecordingTimestamp = video.recordingTimestamp;
        video.dateMismatch = Boolean(
          manifest.gpsAuditDate
          && probe.recording_timestamp_source === "VIDEO_OVERLAY_OCR"
          && this.localDateOnly(video.recordingTimestamp)
          && this.localDateOnly(video.recordingTimestamp) !== manifest.gpsAuditDate
          && !video.dateAdjustedToGps,
        );
        video.coordinateSource = typeof extraction?.source === "string" ? extraction.source : null;
        video.coordinate = typeof resolvedCoordinate?.latitude === "number" && typeof resolvedCoordinate.longitude === "number"
          ? { latitude: resolvedCoordinate.latitude, longitude: resolvedCoordinate.longitude }
          : null;
        video.probe = probe;
        video.computerVision = computerVision;
        video.computerVisionError = computerVisionError;
        video.error = null;
        this.updateProcessingTiming(manifest);
      });
      return { status: "COMPLETED" };
    } catch (error) {
      const attempt = job.attemptsMade + 1;
      const maxAttempts = Number(job.opts.attempts ?? 1);
      const finalAttempt = attempt >= maxAttempts;
      await this.updateBatch(data.batchId, (manifest) => {
        const video = manifest.videos.find((item) => item.videoId === data.videoId);
        if (!video) return;
        video.status = finalAttempt ? "FAILED" : "RETRYING";
        video.attemptsMade = attempt;
        video.error = this.errorMessage(error);
        if (finalAttempt) video.processedAt = new Date().toISOString();
        if (finalAttempt) this.updateProcessingTiming(manifest);
      });
      if (!finalAttempt) throw error;
      this.logger.warn(`Video ${data.filename} failed after ${attempt} attempts: ${this.errorMessage(error)}`);
      return { status: "FAILED" };
    }
  }

  private async callVideoWorker(filePath: string, filename: string, skipOcr = false): Promise<VideoProbePayload> {
    const buffer = await readFile(filePath);
    if (buffer.byteLength > MAX_VIDEO_SIZE_BYTES) {
      throw new Error(`Ukuran video melebihi batas ${Math.round(MAX_VIDEO_SIZE_BYTES / 1024 / 1024)} MB.`);
    }

    const formData = new FormData();
    formData.append("file", new Blob([new Uint8Array(buffer)], { type: this.mimeType(filename) }), filename);
    const workerUrl = (process.env.VIDEO_WORKER_URL ?? "http://localhost:8000").replace(/\/$/, "");
    let response: Response;
    try {
      response = await fetch(`${workerUrl}/probe${skipOcr ? "?skip_ocr=true" : ""}`, {
        method: "POST",
        body: formData,
        signal: AbortSignal.timeout(5 * 60 * 1000),
      });
    } catch (error) {
      throw new Error(`Video Worker tidak dapat dihubungi: ${this.errorMessage(error)}`);
    }
    const payload = await response.json().catch(() => null) as VideoProbePayload | { detail?: string } | null;
    if (!response.ok) {
      const detail = payload && "detail" in payload ? payload.detail : null;
      throw new Error(typeof detail === "string" ? detail : `Video Worker merespons HTTP ${response.status}.`);
    }
    if (!payload) throw new Error("Video Worker mengembalikan respons kosong atau JSON tidak valid.");
    return payload as VideoProbePayload;
  }

  private async callVideoWorkerComputerVision(filePath: string, filename: string): Promise<VideoComputerVisionPayload> {
    const buffer = await readFile(filePath);
    if (buffer.byteLength > MAX_VIDEO_SIZE_BYTES) {
      throw new Error(`Ukuran video melebihi batas ${Math.round(MAX_VIDEO_SIZE_BYTES / 1024 / 1024)} MB.`);
    }
    const formData = new FormData();
    formData.append("file", new Blob([new Uint8Array(buffer)], { type: this.mimeType(filename) }), filename);
    const workerUrl = (process.env.VIDEO_WORKER_URL ?? "http://localhost:8000").replace(/\/$/, "");
    let response: Response;
    try {
      response = await fetch(`${workerUrl}/computer-vision`, {
        method: "POST",
        body: formData,
        signal: AbortSignal.timeout(10 * 60 * 1_000),
      });
    } catch (error) {
      throw new Error(`Computer Vision Worker tidak dapat dihubungi: ${this.errorMessage(error)}`);
    }
    const payload = await response.json().catch(() => null) as VideoComputerVisionPayload | { detail?: string } | null;
    if (!response.ok) {
      const detail = payload && "detail" in payload ? payload.detail : null;
      throw new Error(typeof detail === "string" ? detail : `Computer Vision Worker merespons HTTP ${response.status}.`);
    }
    if (!payload) throw new Error("Computer Vision Worker mengembalikan respons kosong atau JSON tidak valid.");
    return payload as VideoComputerVisionPayload;
  }

  private async persistCvEvidenceFrames(
    batchId: string,
    videoId: string,
    computerVision: VideoComputerVisionPayload,
  ): Promise<void> {
    const frames = Array.isArray(computerVision.evidenceFrames) ? computerVision.evidenceFrames : [];
    if (frames.length === 0) return;

    const evidenceDirectory = join(this.getBatchDirectory(batchId), "evidence", videoId);
    try {
      await mkdir(evidenceDirectory, { recursive: true });
    } catch (error) {
      computerVision.evidenceFrames = frames.map(({ imageBase64: _imageBase64, ...frame }) => ({
        ...frame,
        storageError: `Tidak dapat membuat folder evidence: ${this.errorMessage(error)}`,
      }));
      return;
    }

    const persisted: NonNullable<VideoComputerVisionPayload["evidenceFrames"]> = [];
    for (const frame of frames.slice(0, 8)) {
      const base64 = frame.imageBase64;
      const allowedCategories = new Set(["poster", "human", "shop", "vehicle_context", "context", "poster_candidate_vehicle", "poster_candidate_review"]);
      const categories = Array.isArray(frame.categories)
        ? frame.categories.filter((item) => allowedCategories.has(item)).sort()
        : [];
      const withoutImage = { ...frame, categories };
      delete withoutImage.imageBase64;
      if (typeof base64 !== "string" || base64.length < 100 || base64.length > 5_000_000) {
        persisted.push({ ...withoutImage, storageError: "Evidence image Base64 kosong atau melebihi batas 5 MB." });
        continue;
      }
      const imageBuffer = Buffer.from(base64, "base64");
      if (imageBuffer.length < 4 || imageBuffer.length > 3 * 1024 * 1024 || imageBuffer[0] !== 0xff || imageBuffer[1] !== 0xd8 || imageBuffer[2] !== 0xff) {
        persisted.push({ ...withoutImage, storageError: "Format evidence tidak valid atau ukuran melebihi 3 MB." });
        continue;
      }
      const safeCategories = categories.length ? categories.join("-") : "frame";
      const timeMs = Math.max(0, Math.round(Number(frame.frameTimeSeconds) * 1_000));
      const filename = `f-${timeMs}-${safeCategories}.jpg`;
      const target = join(evidenceDirectory, filename);
      try {
        await writeFile(target, imageBuffer);
        persisted.push({
          ...withoutImage,
          storageKey: `evidence/${videoId}/${filename}`,
          url: `/api/videos/batches/${encodeURIComponent(batchId)}/evidence/${encodeURIComponent(videoId)}/${encodeURIComponent(filename)}`,
        });
      } catch (error) {
        persisted.push({ ...withoutImage, storageError: `Gagal menyimpan evidence: ${this.errorMessage(error)}` });
      }
    }
    computerVision.evidenceFrames = persisted;
  }

  async getVideoFileInfo(batchId: string, videoId: string): Promise<{ filePath: string; filename: string; sizeBytes: number }> {
    if (!/^BATCH-[0-9]{8}-[A-F0-9]{8}$/.test(batchId) || !/^VID-[0-9]{4}$/.test(videoId)) {
      throw new BadRequestException("Identitas video tidak valid.");
    }

    const manifest = await this.readManifest(batchId);
    const video = manifest.videos.find((item) => item.videoId === videoId);
    if (!video) throw new NotFoundException("Video tidak ditemukan pada batch ini.");

    const batchRoot = resolve(this.getBatchDirectory(batchId));
    const filePath = resolve(batchRoot, video.storageKey);
    if (!filePath.startsWith(`${batchRoot}${sep}`)) {
      throw new BadRequestException("Lokasi penyimpanan video tidak valid.");
    }

    try {
      const fileStats = await stat(filePath);
      if (!fileStats.isFile()) throw new Error("Not a file");
      return { filePath, filename: video.filename, sizeBytes: fileStats.size };
    } catch {
      throw new NotFoundException("File video tidak ditemukan pada penyimpanan batch.");
    }
  }

  async readEvidenceFrame(batchId: string, videoId: string, filename: string): Promise<Buffer> {
    if (!/^BATCH-[0-9]{8}-[A-F0-9]{8}$/.test(batchId)
      || !/^VID-[0-9]{4}$/.test(videoId)
      || !/^f-[0-9]{1,12}-[a-z0-9_-]+\.jpg$/i.test(filename)) {
      throw new BadRequestException("Identitas evidence tidak valid.");
    }
    const evidencePath = join(this.getBatchDirectory(batchId), "evidence", videoId, filename);
    try {
      return await readFile(evidencePath);
    } catch {
      throw new BadRequestException("Frame evidence tidak ditemukan.");
    }
  }

  private async extractVideoEntries(
    zipPath: string,
    filesDirectory: string,
    gpsAuditDate?: string,
  ): Promise<{ videos: VideoBatchItem[]; ignoredEntries: Array<{ filename: string; reason: string }> }> {
    let zipFile: yauzl.ZipFile;
    try {
      zipFile = await yauzl.openPromise(zipPath, {
        lazyEntries: true,
        autoClose: true,
        decodeStrings: true,
        validateEntrySizes: true,
        strictFileNames: false,
      });
    } catch {
      throw new BadRequestException("ZIP tidak valid atau rusak.");
    }

    const videos: VideoBatchItem[] = [];
    const ignoredEntries: Array<{ filename: string; reason: string }> = [];
    let entryCount = 0;
    let totalUncompressedBytes = 0;
    let totalExtractedBytes = 0;

    try {
      for await (const entry of zipFile.eachEntry()) {
        entryCount += 1;
        if (entryCount > MAX_ZIP_ENTRIES) {
          throw new BadRequestException(`ZIP berisi lebih dari ${MAX_ZIP_ENTRIES} entry.`);
        }
        const normalizedName = entry.fileName.replace(/\\/g, "/");
        this.assertSafeZipEntryName(normalizedName);
        if (normalizedName.endsWith("/")) continue;

        const filename = basename(normalizedName);
        if (!filename || filename === ".DS_Store" || normalizedName.startsWith("__MACOSX/")) continue;
        const extension = extname(filename).toLowerCase();
        if (!ALLOWED_VIDEO_EXTENSIONS.has(extension)) {
          if (ignoredEntries.length < 100) ignoredEntries.push({ filename: normalizedName, reason: "Format file bukan video yang didukung." });
          continue;
        }
        const filenameDate = this.dateFromVideoFilename(filename);
        if (gpsAuditDate && filenameDate && filenameDate !== gpsAuditDate) {
          if (ignoredEntries.length < 100) ignoredEntries.push({ filename, reason: `Tanggal filename ${filenameDate} berbeda dari tanggal GPS ${gpsAuditDate}; video dilewati sebelum CV.` });
          continue;
        }
        const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
        if ((unixMode & 0o170000) === 0o120000) {
          throw new BadRequestException(`ZIP mengandung symbolic link yang tidak diizinkan: ${normalizedName}`);
        }
        if (entry.uncompressedSize <= 0 || entry.uncompressedSize > MAX_VIDEO_SIZE_BYTES) {
          throw new BadRequestException(`${filename}: ukuran video harus antara 1 byte dan ${Math.round(MAX_VIDEO_SIZE_BYTES / 1024 / 1024)} MB.`);
        }
        totalUncompressedBytes += entry.uncompressedSize;
        if (totalUncompressedBytes > MAX_BATCH_UNCOMPRESSED_BYTES) {
          throw new BadRequestException(`Total ukuran hasil ekstraksi melebihi ${Math.round(MAX_BATCH_UNCOMPRESSED_BYTES / 1024 / 1024 / 1024)} GB.`);
        }
        if (videos.length >= MAX_VIDEO_FILES) {
          throw new BadRequestException(`Jumlah video melebihi batas ${MAX_VIDEO_FILES} file per batch.`);
        }

        const videoId = `VID-${String(videos.length + 1).padStart(4, "0")}`;
        const safeName = this.safeFilename(filename);
        const storageKey = `files/${videoId}__${safeName}`;
        const outputPath = resolve(filesDirectory, `${videoId}__${safeName}`);
        if (!outputPath.startsWith(`${resolve(filesDirectory)}${sep}`)) {
          throw new BadRequestException(`Nama file ZIP tidak aman: ${normalizedName}`);
        }

        const readStream = await zipFile.openReadStreamPromise(entry);
        let extractedFileBytes = 0;
        const sizeGuard = new Transform({
          transform: (chunk: Buffer, _encoding, callback) => {
            extractedFileBytes += chunk.length;
            totalExtractedBytes += chunk.length;
            if (extractedFileBytes > MAX_VIDEO_SIZE_BYTES) {
              callback(new Error(`${filename}: ukuran aktual hasil ekstraksi melewati batas per-video.`));
              return;
            }
            if (extractedFileBytes > entry.uncompressedSize) {
              callback(new Error(`${filename}: data hasil ekstraksi melebihi ukuran yang tercatat pada ZIP.`));
              return;
            }
            if (totalExtractedBytes > MAX_BATCH_UNCOMPRESSED_BYTES) {
              callback(new Error("Total ukuran aktual hasil ekstraksi melewati batas batch."));
              return;
            }
            callback(null, chunk);
          },
        });
        await pipeline(readStream, sizeGuard, createWriteStream(outputPath, { flags: "wx" }));
        const fileStats = await stat(outputPath);
        if (fileStats.size !== entry.uncompressedSize) {
          throw new BadRequestException(`Ukuran hasil ekstraksi tidak sesuai untuk ${filename}.`);
        }

        const now = new Date().toISOString();
        videos.push({
          videoId,
          filename,
          storageKey,
          sizeBytes: fileStats.size,
          status: "QUEUED",
          attemptsMade: 0,
          createdAt: now,
          startedAt: null,
          processedAt: null,
          durationSeconds: null,
          recordingTimestamp: null,
          coordinateSource: null,
          coordinate: null,
          probe: null,
          computerVision: null,
          computerVisionError: null,
          aiReviewStatus: "NOT_REQUESTED",
          aiReview: null,
          aiReviewError: null,
          error: null,
        });
      }
    } catch (error) {
      zipFile.close();
      await rm(resolve(filesDirectory, ".."), { recursive: true, force: true });
      throw error;
    }

    return { videos, ignoredEntries };
  }

  private assertSafeZipEntryName(name: string): void {
    if (!name || name.includes("\0") || name.startsWith("/") || /^[a-zA-Z]:/.test(name)) {
      throw new BadRequestException(`ZIP entry memiliki path tidak aman: ${name}`);
    }
    const segments = name.split("/");
    if (segments.some((segment) => segment === ".." || segment === ".")) {
      throw new BadRequestException(`ZIP entry mencoba keluar dari folder ekstraksi: ${name}`);
    }
  }

  private async updateBatch(batchId: string, mutate: (manifest: VideoBatchManifest) => void): Promise<VideoBatchManifest> {
    const previous = this.batchLocks.get(batchId) ?? Promise.resolve();
    let resolveCurrent!: () => void;
    const current = new Promise<void>((resolvePromise) => { resolveCurrent = resolvePromise; });
    const chained = previous.then(() => current);
    this.batchLocks.set(batchId, chained);
    await previous;
    try {
      const manifest = await this.readManifest(batchId);
      mutate(manifest);
      manifest.updatedAt = new Date().toISOString();
      this.recalculateBatch(manifest);
      await this.persistManifest(manifest);
      return manifest;
    } finally {
      resolveCurrent();
      if (this.batchLocks.get(batchId) === chained) this.batchLocks.delete(batchId);
    }
  }

  private recalculateBatch(manifest: VideoBatchManifest): void {
    const counts = { queued: 0, processing: 0, retrying: 0, completed: 0, failed: 0 };
    for (const video of manifest.videos) counts[video.status.toLowerCase() as keyof typeof counts] += 1;
    manifest.summary = {
      ...manifest.summary,
      ...counts,
      total: manifest.videos.length,
      processedDurationSeconds: Number(manifest.videos.reduce((sum, video) => sum + (video.durationSeconds ?? 0), 0).toFixed(2)),
    };

    const pending = counts.queued + counts.processing + counts.retrying;
    if (pending > 0) {
      manifest.status = counts.processing + counts.retrying + counts.completed + counts.failed > 0 ? "PROCESSING" : "QUEUED";
      manifest.completedAt = null;
    } else if (counts.failed > 0 && counts.completed > 0) {
      manifest.status = "PARTIAL_FAILED";
      manifest.completedAt ??= new Date().toISOString();
    } else if (counts.failed === manifest.videos.length) {
      manifest.status = "FAILED";
      manifest.completedAt ??= new Date().toISOString();
    } else {
      manifest.status = "COMPLETED";
      manifest.completedAt ??= new Date().toISOString();
    }
  }

  private summarize(videos: VideoBatchItem[]): VideoBatchManifest["summary"] {
    return {
      total: videos.length,
      queued: videos.length,
      processing: 0,
      retrying: 0,
      completed: 0,
      failed: 0,
      totalSizeBytes: videos.reduce((sum, item) => sum + item.sizeBytes, 0),
      processedDurationSeconds: 0,
    };
  }

  private async readManifest(batchId: string): Promise<VideoBatchManifest> {
    if (!/^BATCH-[0-9]{8}-[A-F0-9]{8}$/.test(batchId)) {
      throw new BadRequestException("Batch ID tidak valid.");
    }
    const path = join(this.getBatchDirectory(batchId), "video-processing.json");
    try {
      return JSON.parse(await readFile(path, "utf8")) as VideoBatchManifest;
    } catch {
      throw new BadRequestException(`Batch ${batchId} tidak ditemukan.`);
    }
  }

  private async persistManifest(manifest: VideoBatchManifest): Promise<void> {
    const directory = this.getBatchDirectory(manifest.batchId);
    await mkdir(directory, { recursive: true });
    const target = join(directory, "video-processing.json");
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(manifest, null, 2), "utf8");
    await rename(temporary, target);
  }

  private toStatusResponse(manifest: VideoBatchManifest): VideoBatchStatusResponse {
    return {
      batchId: manifest.batchId,
      lenId: manifest.lenId,
      auditId: manifest.auditId ?? null,
      gpsAuditDate: manifest.gpsAuditDate ?? null,
      ignoredEntries: manifest.ignoredEntries ?? [],
      originalZipFilename: manifest.originalZipFilename,
      createdAt: manifest.createdAt,
      updatedAt: manifest.updatedAt,
      completedAt: manifest.completedAt,
      uploadStartedAt: manifest.uploadStartedAt ?? null,
      uploadCompletedAt: manifest.uploadCompletedAt ?? null,
      uploadDurationMs: manifest.uploadDurationMs ?? null,
      processingStartedAt: manifest.startedAt ?? null,
      processingCompletedAt: manifest.completedAt ?? null,
      processingDurationMs: manifest.processingDurationMs ?? null,
      aiReviewStartedAt: manifest.aiReviewStartedAt ?? null,
      aiReviewCompletedAt: manifest.aiReviewCompletedAt ?? null,
      aiReviewDurationMs: manifest.aiReviewDurationMs ?? null,
      evidenceStatus: manifest.evidenceDeletedAt ? "DELETED" : (manifest.evidenceStatus ?? "AVAILABLE"),
      evidenceDeletedAt: manifest.evidenceDeletedAt ?? null,
      evidenceDeletedBy: manifest.evidenceDeletedBy ?? null,
      evidenceDeletedFileCount: manifest.evidenceDeletedFileCount ?? 0,
      status: manifest.status,
      summary: manifest.summary,
      aiReviewSummary: (() => {
        const counts = { total: manifest.videos.length, queued: 0, reviewing: 0, completed: 0, failed: 0, notRequested: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 as number | null };
        let pricingComplete = true;
        for (const video of manifest.videos) {
          const status = video.aiReviewStatus ?? "NOT_REQUESTED";
          if (status === "QUEUED") counts.queued += 1;
          else if (status === "REVIEWING") counts.reviewing += 1;
          else if (status === "COMPLETED") counts.completed += 1;
          else if (status === "FAILED") counts.failed += 1;
          else counts.notRequested += 1;
          const reviewer = (video.aiReview as Record<string, any> | null)?.reviewer;
          counts.inputTokens += Number(reviewer?.inputTokens ?? 0) || 0;
          counts.outputTokens += Number(reviewer?.outputTokens ?? 0) || 0;
          if (reviewer?.provider === "openai" && reviewer?.estimatedCostUsd == null) pricingComplete = false;
          if (counts.estimatedCostUsd !== null) counts.estimatedCostUsd += Number(reviewer?.estimatedCostUsd ?? 0) || 0;
        }
        if (!pricingComplete) counts.estimatedCostUsd = null;
        return counts;
      })(),
      videos: manifest.videos.map((video) => {
        const cv = video.computerVision ?? null;
        const modelStatus = cv?.modelStatus ?? {};
        return {
          videoId: video.videoId,
          filename: video.filename,
          sizeBytes: video.sizeBytes,
          status: video.status,
          attemptsMade: video.attemptsMade,
          durationSeconds: video.durationSeconds,
          recordingTimestamp: video.recordingTimestamp,
          originalRecordingTimestamp: video.originalRecordingTimestamp ?? null,
          dateMismatch: video.dateMismatch === true,
          dateAdjustedToGps: video.dateAdjustedToGps === true,
          coordinateSource: video.coordinateSource,
          coordinate: video.coordinate,
          error: video.error,
          aiReviewStatus: video.aiReviewStatus ?? "NOT_REQUESTED",
          aiReviewError: video.aiReviewError ?? null,
          aiReviewSummary: video.aiReview && typeof video.aiReview === "object" ? {
            visualRecommendation: String((video.aiReview as Record<string, any>).visualRecommendation ?? "REVIEW"),
            posterStatus: String((video.aiReview as Record<string, any>).findings?.poster?.status ?? "REVIEW"),
            humanStatus: String((video.aiReview as Record<string, any>).findings?.human?.status ?? "REVIEW"),
            shopStatus: String((video.aiReview as Record<string, any>).findings?.shop?.status ?? "REVIEW"),
            summary: String((video.aiReview as Record<string, any>).summary ?? ""),
            provider: String((video.aiReview as Record<string, any>).reviewer?.provider ?? "unknown"),
            simulated: (video.aiReview as Record<string, any>).reviewer?.simulated === true,
            inputTokens: Number((video.aiReview as Record<string, any>).reviewer?.inputTokens ?? 0) || 0,
            outputTokens: Number((video.aiReview as Record<string, any>).reviewer?.outputTokens ?? 0) || 0,
            estimatedCostUsd: (video.aiReview as Record<string, any>).reviewer?.estimatedCostUsd == null ? null : Number((video.aiReview as Record<string, any>).reviewer?.estimatedCostUsd),
          } : null,
          computerVisionSummary: cv ? {
            posterStatus: cv.poster?.status ?? null,
            posterReference: cv.poster?.matchedReference ?? null,
            humanStatus: cv.human?.status ?? null,
            humanMethod: cv.human?.method ?? null,
            shopStatus: cv.shop?.status ?? null,
            shopMethod: cv.shop?.method ?? null,
            posterContextStatus: (cv.poster as Record<string, unknown> | undefined)?.contextValidation && typeof ((cv.poster as Record<string, any>).contextValidation as any)?.status === "string"
              ? String(((cv.poster as Record<string, any>).contextValidation as any).status)
              : null,
            posterReason: typeof (cv.poster as Record<string, any> | undefined)?.reason === "string"
              ? String((cv.poster as Record<string, any>).reason)
              : null,
            posterCandidates: Object.entries(
              ((cv.poster as Record<string, any> | undefined)?.referenceResults ?? {}) as Record<string, Record<string, any>>,
            )
              .filter(([, candidate]) => candidate.status === "DETECTED" || candidate.status === "REVIEW")
              .map(([reference, candidate]) => ({
                reference,
                status: String(candidate.status),
                contextStatus: typeof candidate.contextValidation?.status === "string" ? candidate.contextValidation.status : null,
                reason: typeof candidate.reason === "string" ? candidate.reason : null,
                timestamps: Array.isArray(candidate.timestamps) ? candidate.timestamps.map(String) : (Array.isArray(candidate.candidateTimestamps) ? candidate.candidateTimestamps.map(String) : []),
                confidence: typeof candidate.confidence === "number" ? candidate.confidence : null,
              })),
            vehicleStatus: (cv.vehicles as Record<string, unknown> | undefined)?.status
              ? String((cv.vehicles as Record<string, any>).status)
              : null,
            evidenceFrames: (cv.evidenceFrames ?? [])
              .filter((frame) => typeof frame.url === "string")
              .map((frame) => ({ frameTimeSeconds: frame.frameTimeSeconds, categories: frame.categories, url: frame.url! })),
            modelAvailability: {
              person: modelStatus.personModelAvailable === true,
              shop: modelStatus.shopModelAvailable === true,
              vehicle: modelStatus.vehicleModelAvailable === true,
            },
          } : null,
          computerVisionError: video.computerVisionError ?? null,
        };
      }),
    };
  }

  private getBatchDirectory(batchId: string): string {
    return join(this.storageRoot, "video-batches", batchId);
  }

  private createBatchId(): string {
    const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    return `BATCH-${date}-${randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
  }

  private normalizeLenId(value?: string): string | null {
    const normalized = value?.trim();
    return normalized ? normalized.slice(0, 80) : null;
  }

  private safeFilename(value: string): string {
    const cleaned = basename(value).replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^\.+/, "").slice(0, 140);
    return cleaned || `video${extname(value).toLowerCase() || ".mp4"}`;
  }

  private mimeType(filename: string): string {
    const extension = extname(filename).toLowerCase();
    const types: Record<string, string> = {
      ".mp4": "video/mp4", ".mov": "video/quicktime", ".m4v": "video/x-m4v",
      ".3gp": "video/3gpp", ".mkv": "video/x-matroska", ".webm": "video/webm",
    };
    return types[extension] ?? "application/octet-stream";
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private async removeFileQuietly(path: string): Promise<void> {
    try { await rm(path, { force: true }); } catch { /* best-effort cleanup */ }
  }
}
