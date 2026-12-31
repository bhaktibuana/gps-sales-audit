import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { diskStorage, memoryStorage } from "multer";
import { extname } from "node:path";
import { createReadStream } from "node:fs";
import type { Request, Response as ExpressResponse } from "express";
import { randomUUID } from "node:crypto";
import { VideoBatchService } from "./videos/video-batch.service.js";
import { getVideoIncomingDirectory } from "./videos/video-batch.paths.js";

@Controller("videos")
export class VideosController {
  constructor(private readonly videoBatchService: VideoBatchService) {}

  @Post("probe")
  @UseInterceptors(
    FileInterceptor("file", {
      storage: memoryStorage(),
      limits: { fileSize: 250 * 1024 * 1024 },
    }),
  )
  async probeVideo(@UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException("File video tidak ditemukan.");
    const extension = extname(file.originalname).toLowerCase();
    const allowed = new Set([".mp4", ".mov", ".m4v", ".3gp", ".mkv", ".webm"]);
    if (!allowed.has(extension)) throw new BadRequestException("Format video tidak didukung.");

    const workerUrl = (process.env.VIDEO_WORKER_URL ?? "http://localhost:8000").replace(/\/$/, "");
    const formData = new FormData();
    formData.append(
      "file",
      new Blob([new Uint8Array(file.buffer)], { type: file.mimetype || "application/octet-stream" }),
      file.originalname,
    );

    let workerResponse: globalThis.Response;
    try {
      workerResponse = await fetch(`${workerUrl}/probe`, {
        method: "POST",
        body: formData,
        signal: AbortSignal.timeout(180_000),
      });
    } catch {
      throw new ServiceUnavailableException(
        "Video Worker tidak dapat dihubungi. Pastikan FastAPI worker berjalan di port 8000.",
      );
    }

    const payload = await workerResponse.json().catch(() => null);
    if (!workerResponse.ok) {
      const detail = payload?.detail ?? "Video Worker gagal membaca file.";
      throw new HttpException(detail, workerResponse.status);
    }
    if (!payload) throw new BadGatewayException("Video Worker mengembalikan respons kosong.");
    return payload;
  }

  @Post("batches")
  @UseInterceptors(
    FileInterceptor("file", {
      storage: diskStorage({
        destination: (_request, _file, callback) => callback(null, getVideoIncomingDirectory()),
        filename: (_request, file, callback) => callback(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`),
      }),
      limits: { fileSize: 2 * 1024 * 1024 * 1024 },
    }),
  )
  async createVideoBatch(
    @UploadedFile() file?: Express.Multer.File,
    @Body("lenId") lenId?: string,
    @Body("auditId") auditId?: string,
    @Req() request?: Request,
  ) {
    if (!file) throw new BadRequestException("File ZIP video tidak ditemukan.");
    return this.videoBatchService.createBatch(file, lenId, auditId, request?.header("x-upload-started-at"), new Date().toISOString());
  }

  @Get("ai-review/config")
  getAiReviewConfiguration() {
    return this.videoBatchService.getAiReviewConfiguration();
  }

  @Post("batches/:batchId/ai-review")
  startAiReview(@Param("batchId") batchId: string, @Body("limit") limit?: number, @Body("model") model?: string) {
    return this.videoBatchService.startAiReview(batchId, limit, model);
  }

  @Get("batches/:batchId/ai-review-result")
  getAiReviewResult(@Param("batchId") batchId: string) {
    return this.videoBatchService.getAiReviewResult(batchId);
  }

  @Get("batches")
  listVideoBatches(@Query("limit") limit?: string) {
    return this.videoBatchService.listRecentBatches(Number(limit ?? 10));
  }

  @Get("batches/:batchId/reuse-readiness")
  getVideoBatchReuseReadiness(@Param("batchId") batchId: string) {
    return this.videoBatchService.getReuseReadiness(batchId);
  }

  @Post("batches/:batchId/reuse")
  createVideoBatchReuse(@Param("batchId") batchId: string, @Body("mode") mode: "PROCESSING" | "AI_REVIEW") {
    if (mode !== "PROCESSING" && mode !== "AI_REVIEW") throw new BadRequestException("Mode reuse tidak valid.");
    return this.videoBatchService.createReuseBatch(batchId, mode);
  }

  @Get("batches/:batchId/result")
  getVideoBatchResult(@Param("batchId") batchId: string) {
    return this.videoBatchService.getBatchResult(batchId);
  }

  @Get("batches/:batchId/cv-result")
  getVideoComputerVisionResult(@Param("batchId") batchId: string) {
    return this.videoBatchService.getComputerVisionResult(batchId);
  }

  @Get("batches/:batchId/videos/:videoId/stream")
  async streamVideo(
    @Param("batchId") batchId: string,
    @Param("videoId") videoId: string,
    @Req() request: Request,
    @Res() response: ExpressResponse,
  ): Promise<void> {
    const file = await this.videoBatchService.getVideoFileInfo(batchId, videoId);
    const extension = extname(file.filename).toLowerCase();
    const contentTypes: Record<string, string> = {
      ".mp4": "video/mp4",
      ".mov": "video/quicktime",
      ".m4v": "video/x-m4v",
      ".3gp": "video/3gpp",
      ".mkv": "video/x-matroska",
      ".webm": "video/webm",
    };
    const contentType = contentTypes[extension] ?? "application/octet-stream";
    const encodedFilename = encodeURIComponent(file.filename);
    response.setHeader("Content-Type", contentType);
    response.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodedFilename}`);
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");

    const rangeHeader = request.headers.range;
    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match || file.sizeBytes <= 0) {
        response.status(416).setHeader("Content-Range", `bytes */${file.sizeBytes}`).end();
        return;
      }
      const suffixLength = match[1] === "" ? Number(match[2]) : null;
      const start = suffixLength !== null ? Math.max(0, file.sizeBytes - suffixLength) : Number(match[1]);
      const requestedEnd = match[2] === "" || suffixLength !== null ? file.sizeBytes - 1 : Number(match[2]);
      const end = Math.min(requestedEnd, file.sizeBytes - 1);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= file.sizeBytes || end < start) {
        response.status(416).setHeader("Content-Range", `bytes */${file.sizeBytes}`).end();
        return;
      }
      response.status(206);
      response.setHeader("Content-Range", `bytes ${start}-${end}/${file.sizeBytes}`);
      response.setHeader("Content-Length", String(end - start + 1));
      createReadStream(file.filePath, { start, end }).pipe(response);
      return;
    }

    response.status(200);
    response.setHeader("Content-Length", String(file.sizeBytes));
    createReadStream(file.filePath).pipe(response);
  }

  @Get("batches/:batchId/evidence/:videoId/:filename")
  async getVideoEvidenceFrame(
    @Param("batchId") batchId: string,
    @Param("videoId") videoId: string,
    @Param("filename") filename: string,
  ) {
    const image = await this.videoBatchService.readEvidenceFrame(batchId, videoId, filename);
    return new StreamableFile(image, { type: "image/jpeg", disposition: "inline" });
  }

  @Delete("batches/:batchId/evidence")
  deleteVideoBatchEvidence(
    @Param("batchId") batchId: string,
    @Body() body: { auditId?: string; actorName?: string },
  ) {
    if (!body?.auditId) throw new BadRequestException("Audit ID wajib disertakan untuk menghapus evidence.");
    return this.videoBatchService.deleteBatchEvidence(batchId, body.auditId, body.actorName ?? "Unknown");
  }


  @Post("batches/:batchId/videos/:videoId/adjust-date")
  adjustVideoDateToGps(@Param("batchId") batchId: string, @Param("videoId") videoId: string, @Body("actorName") actorName?: string) {
    return this.videoBatchService.adjustVideoDateToGps(batchId, videoId, actorName ?? "Unknown");
  }

  @Delete("batches/:batchId/videos/:videoId")
  deleteMismatchedVideo(@Param("batchId") batchId: string, @Param("videoId") videoId: string, @Body() body: { actorName?: string }) {
    return this.videoBatchService.deleteMismatchedVideo(batchId, videoId, body?.actorName ?? "Unknown");
  }

  @Get("batches/:batchId")
  getVideoBatchStatus(@Param("batchId") batchId: string) {
    return this.videoBatchService.getBatchStatus(batchId);
  }
}
