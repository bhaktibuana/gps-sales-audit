import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getProjectRoot } from "../video-batch.paths.js";

export type ReviewFindingStatus = "PASS" | "FAIL" | "REVIEW";
export type AiReviewProvider = "mock" | "openai";

export interface EvidenceFrameInput {
  frameTimeSeconds: number;
  categories: string[];
  absolutePath: string;
}

export interface AiEvidenceReviewInput {
  batchId: string;
  lenId: string | null;
  videoId: string;
  filename: string;
  durationSeconds: number | null;
  recordingTimestamp: string | null;
  coordinateSource: string | null;
  coordinate: { latitude: number; longitude: number } | null;
  computerVision: Record<string, unknown>;
  evidenceFrames: EvidenceFrameInput[];
}

export interface AiEvidenceReviewResult {
  schemaVersion: "1.0.0";
  videoId: string;
  filename: string;
  reviewer: {
    provider: AiReviewProvider;
    model: string;
    simulated: boolean;
    responseId: string | null;
    reviewedAt: string;
    inputTokens: number | null;
    outputTokens: number | null;
    evidenceFramesSent: number;
    referenceImagesSent: number;
    estimatedCostUsd: number | null;
  };
  findings: {
    poster: {
      status: ReviewFindingStatus;
      confidence: number;
      matchedReference: "banner_pb" | "poster_pb" | "poster_pl" | "NONE";
      physicalPlacement: "STORE_FIXTURE" | "VEHICLE_LIVERY" | "SCREEN_OR_PRINTED_IMAGE" | "UNCLEAR" | "NOT_VISIBLE";
      evidenceFrames: string[];
      reason: string;
    };
    human: {
      status: ReviewFindingStatus;
      confidence: number;
      peopleObserved: number;
      evidenceFrames: string[];
      reason: string;
    };
    shop: {
      status: ReviewFindingStatus;
      confidence: number;
      retailEnvironmentObserved: boolean;
      visualSignals: string[];
      evidenceFrames: string[];
      reason: string;
    };
  };
  visualRecommendation: ReviewFindingStatus;
  summary: string;
  limitations: string[];
  locationOcrFallback: {
    status: "NOT_REQUESTED" | "FOUND" | "NOT_FOUND";
    coordinate: { latitude: number; longitude: number } | null;
    evidenceFrames: string[];
    reason: string;
  };
  locationCheck: {
    status: "NOT_EVALUATED";
    coordinateSource: string | null;
    coordinate: { latitude: number; longitude: number } | null;
    note: string;
  };
}

const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
const REQUEST_TIMEOUT_MS = Math.max(30_000, Number(process.env.OPENAI_REVIEW_TIMEOUT_MS ?? 180_000));
const DEFAULT_OPENAI_MODEL = "gpt-6-luna";
const configuredMaxEvidenceFrames = Number(process.env.AI_REVIEW_MAX_FRAMES ?? 8);
const MAX_EVIDENCE_FRAMES = Number.isFinite(configuredMaxEvidenceFrames)
  ? Math.max(1, Math.min(8, Math.floor(configuredMaxEvidenceFrames)))
  : 5;
export const AI_REVIEW_MODEL_CATALOG = [
  { id: "gpt-6-luna", label: "GPT-6 Luna", input: 0.1, output: 0.5 },
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", input: 1, output: 5 },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", input: 2, output: 10 },
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", input: 8, output: 40 },
] as const;
const MODEL_PRICING_USD_PER_MILLION: Record<string, { input: number; output: number }> =
  Object.fromEntries(AI_REVIEW_MODEL_CATALOG.map((model) => [model.id, { input: model.input, output: model.output }]));
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

const SYSTEM_PROMPT = `You are the visual evidence reviewer for a retail sales-visit audit in Indonesia.
Your task is to assess ONLY the visual evidence in the supplied still frames and the accompanying computer-vision observations. You are not watching the original video; you must not claim to have seen motion or events between supplied frames.

Required visit evidence:
1. At least one of the three official company promotional materials (banner_pb, poster_pb, poster_pl) must be physically displayed in the customer's shop environment.
2. At least one human person must be clearly visible.
3. The scene must reasonably show a retail shop / warung / store or its customer-facing sales area.

CRITICAL POSTER RULES:
- A company logo, sticker, printed livery, or banner attached to a sales truck/car/motorcycle is NOT a qualifying shop poster.
- A poster shown on a phone/monitor or a loose printed image held in front of the camera is NOT proof that it is installed in the shop.
- A poster fixed to a shop wall, pole, window, counter, display, or other shop fixture may qualify.
- Assess each reference separately. A vehicle-livery match must never cancel a genuine poster mounted in the shop in another frame.
- If both a genuine shop poster and vehicle branding appear, PASS the poster criterion only when the shop-mounted poster is itself visibly supported; mention the vehicle branding as a non-qualifying observation in the reason.
- Similar colors or a logo fragment alone are not enough to identify an official poster reference.

HUMAN RULES:
- Report presence only. Do not identify people or infer age, gender, identity, or other personal attributes.
- A person-shaped poster/photo/statue is not a human person present in the scene.

SHOP RULES:
- Look for coherent retail context such as merchandise for sale, shelves, display cases, shop counter, storefront, point-of-sale/customer service area, or a recognizable warung/store layout.
- A branded vehicle, roadside scene, residential building, warehouse-like space, or poster alone is not sufficient evidence of a shop.
- Do not require every signal; assess the whole set of provided frames.

CONFIDENCE SCORE:
- For each poster, human, and shop finding, return confidence as a number from 0.0 to 1.0 representing your self-assessed confidence that the assigned status is supported by the supplied frames.
- Confidence is a qualitative model estimate, NOT a calibrated probability of correctness. Do not use it to change PASS/FAIL/REVIEW.
- Base confidence on visual clarity, directness of evidence, and consistency across frames. Use lower confidence for partial occlusion, tiny/blurred evidence, or ambiguous context.

DECISION POLICY — BE DECISIVE, NOT DEFAULT-TO-REVIEW:
- Evaluate all supplied visit frames together. One clear frame is enough to PASS a criterion; do not require the evidence to appear in multiple frames.
- HUMAN: if any supplied frame clearly shows a real person, return PASS and cite that frame. Do not return REVIEW merely because the person is small, partially turned, or not visible in every frame, provided at least one frame clearly shows a person. Return FAIL only when the sampled frames provide adequate views of the visit and no real person is present; use REVIEW only when image quality/occlusion makes presence genuinely impossible to determine.
- POSTER: if any supplied frame clearly shows one of the official references physically installed on a shop fixture, return PASS and cite it. Do not return REVIEW because the poster is not visible in every frame or because another frame also contains vehicle branding. Judge the qualifying shop poster independently. Return FAIL only when the sampled frames adequately show the relevant shop area and no qualifying official poster is present; use REVIEW only when the poster area is genuinely unreadable/obscured or the reference cannot be distinguished.
- SHOP: if any supplied frame clearly establishes a customer-facing retail environment using coherent signals (for example shelves/merchandise, counter, storefront, or warung layout), return PASS. Do not require every signal. Return FAIL only when the available frames clearly contradict a retail setting; use REVIEW only when the setting cannot reasonably be classified.
- Do not use REVIEW as a cautious middle option when the evidence supports PASS or FAIL. Choose the best-supported decision and explain the evidence briefly.
- Cite only exact frame IDs shown in the input, such as F02@2.00s. Never invent a timestamp or frame ID.
- PASS means the criterion is supported by at least one supplied frame. FAIL means the evidence clearly shows it is absent or contradicted. REVIEW is reserved for genuinely indeterminate evidence, not ordinary uncertainty.
- Computer-vision detector output is corroborating metadata, not ground truth; use it to guide attention, never as the sole basis for a visual PASS.
- Coordinates and timestamps are contextual metadata only. Do NOT decide geofence, customer matching, or GPS validity; the application's deterministic GPS engine handles location checks.
- When the input says OCR coordinate status is NOT_FOUND, inspect only the supplied visit evidence frames for a clearly visible complete GPS latitude/longitude overlay. Return a coordinate only when every digit and sign is clearly readable in the same frame or consistently across supplied frames. Never infer from scene, customer, GPS context, or external knowledge. If unclear or absent, return NOT_FOUND and null coordinates. If OCR status is FOUND, return NOT_REQUESTED and null coordinates.
- Return concise, evidence-grounded reasoning. Never make a final employment, disciplinary, or fraud accusation.`;

const REVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    poster: {
      type: "object",
      additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["PASS", "FAIL", "REVIEW"] },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        matched_reference: { type: "string", enum: ["banner_pb", "poster_pb", "poster_pl", "NONE"] },
        physical_placement: {
          type: "string",
          enum: ["STORE_FIXTURE", "VEHICLE_LIVERY", "SCREEN_OR_PRINTED_IMAGE", "UNCLEAR", "NOT_VISIBLE"],
        },
        evidence_frames: { type: "array", items: { type: "string" } },
        reason: { type: "string" },
      },
      required: ["status", "confidence", "matched_reference", "physical_placement", "evidence_frames", "reason"],
    },
    human: {
      type: "object",
      additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["PASS", "FAIL", "REVIEW"] },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        people_observed: { type: "integer" },
        evidence_frames: { type: "array", items: { type: "string" } },
        reason: { type: "string" },
      },
      required: ["status", "confidence", "people_observed", "evidence_frames", "reason"],
    },
    shop: {
      type: "object",
      additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["PASS", "FAIL", "REVIEW"] },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        retail_environment_observed: { type: "boolean" },
        visual_signals: { type: "array", items: { type: "string" } },
        evidence_frames: { type: "array", items: { type: "string" } },
        reason: { type: "string" },
      },
      required: ["status", "confidence", "retail_environment_observed", "visual_signals", "evidence_frames", "reason"],
    },
    summary: { type: "string" },
    limitations: { type: "array", items: { type: "string" } },
    location_ocr_fallback: {
      type: "object",
      additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["NOT_REQUESTED", "FOUND", "NOT_FOUND"] },
        latitude: { type: ["number", "null"] },
        longitude: { type: ["number", "null"] },
        evidence_frames: { type: "array", items: { type: "string" } },
        reason: { type: "string" },
      },
      required: ["status", "latitude", "longitude", "evidence_frames", "reason"],
    },
  },
  required: ["poster", "human", "shop", "summary", "limitations", "location_ocr_fallback"],
} as const;

@Injectable()
export class AiEvidenceReviewerService {
  // One reference packet per video batch/audit. The promise is cached so concurrent
  // video jobs cannot upload duplicate copies while the first upload is in flight.
  private readonly referenceFileIdsByBatch = new Map<string, Promise<Record<string, string>>>();
  getProvider(): AiReviewProvider {
    const configured = (process.env.AI_PROVIDER ?? "mock").trim().toLowerCase();
    return configured === "openai" ? "openai" : "mock";
  }

  isSimulated(): boolean {
    return this.getProvider() === "mock";
  }

  isConfigured(): boolean {
    return this.isSimulated() || Boolean(process.env.OPENAI_API_KEY?.trim());
  }

  getModel(): string {
    return this.isSimulated()
      ? "mock-evidence-reviewer-v1"
      : (process.env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL);
  }

  getAvailableModels() { return AI_REVIEW_MODEL_CATALOG.map(({ id, label }) => ({ id, label })); }
  isSupportedModel(model: string): boolean { return model === this.getModel() || AI_REVIEW_MODEL_CATALOG.some((item) => item.id === model); }

  async review(input: AiEvidenceReviewInput, modelOverride?: string): Promise<AiEvidenceReviewResult> {
    if (this.isSimulated()) return this.reviewWithMock(input);
    return this.reviewWithOpenAi(input, modelOverride);
  }

  private reviewWithMock(input: AiEvidenceReviewInput): AiEvidenceReviewResult {
    const cv = input.computerVision as Record<string, any>;
    const poster = cv.poster ?? {};
    const referenceResults = poster.referenceResults && typeof poster.referenceResults === "object"
      ? Object.entries(poster.referenceResults as Record<string, Record<string, any>>)
      : [];
    const candidateFrames = input.evidenceFrames.map((frame, index) => this.frameId(frame, index));
    const posterEvidence = input.evidenceFrames
      .map((frame, index) => ({ frame, id: this.frameId(frame, index) }))
      .filter(({ frame }) => frame.categories.some((category) => category.toLowerCase().includes("poster")))
      .map(({ id }) => id);
    const humanEvidence = input.evidenceFrames
      .map((frame, index) => ({ frame, id: this.frameId(frame, index) }))
      .filter(({ frame }) => frame.categories.some((category) => category.toLowerCase().includes("human")))
      .map(({ id }) => id);

    const rejectedVehicleCandidate = referenceResults.find(([, result]) =>
      result?.contextValidation?.status === "REJECTED_VEHICLE_SURFACE",
    );
    const nonVehicleCandidate = referenceResults.find(([, result]) =>
      result?.status === "DETECTED" && result?.contextValidation?.status !== "REJECTED_VEHICLE_SURFACE",
    );
    const selectedCandidate = nonVehicleCandidate ?? rejectedVehicleCandidate;
    const matchedReference = selectedCandidate?.[0] ?? poster.matchedReference ?? "NONE";
    const posterStatus: ReviewFindingStatus = "REVIEW";
    const physicalPlacement = rejectedVehicleCandidate && !nonVehicleCandidate
      ? "VEHICLE_LIVERY"
      : "UNCLEAR";
    const posterReason = nonVehicleCandidate
      ? `SIMULASI: Computer Vision menemukan kandidat ${matchedReference}, tetapi Mock Reviewer tidak melihat gambar secara mandiri sehingga pemasangan fisik di toko belum dapat dikonfirmasi.`
      : rejectedVehicleCandidate
        ? `SIMULASI: kandidat ${matchedReference} ditandai bertumpang tindih dengan kendaraan. Kandidat ini tidak dihitung sebagai poster toko.`
        : "SIMULASI: belum ada kandidat poster yang dapat dikonfirmasi. Pemeriksaan visual sungguhan belum dilakukan.";

    const personModelAvailable = (cv.modelStatus as Record<string, unknown> | undefined)?.personModelAvailable === true;
    const humanDetected = cv.human?.status === "DETECTED" && personModelAvailable;
    const peopleObserved = Math.max(0, Math.min(100, Math.floor(Number(cv.human?.maxPeopleObserved) || 0)));
    const shopModelAvailable = (cv.modelStatus as Record<string, unknown> | undefined)?.shopModelAvailable === true;

    const findings: AiEvidenceReviewResult["findings"] = {
      poster: {
        status: posterStatus,
        confidence: 0,
        matchedReference: ["banner_pb", "poster_pb", "poster_pl"].includes(String(matchedReference))
          ? matchedReference as AiEvidenceReviewResult["findings"]["poster"]["matchedReference"]
          : "NONE",
        physicalPlacement,
        evidenceFrames: posterEvidence.slice(0, 8),
        reason: posterReason,
      },
      human: {
        status: "REVIEW",
        confidence: 0,
        peopleObserved,
        evidenceFrames: humanEvidence.slice(0, 8),
        reason: humanDetected
          ? `SIMULASI: Computer Vision memberikan sinyal kandidat manusia (maksimum ${peopleObserved} orang), tetapi Mock Reviewer tidak memeriksa gambar secara independen. Ini belum dapat dinyatakan PASS.`
          : "SIMULASI: deteksi manusia belum tersedia atau belum menghasilkan kandidat. Perlu pemeriksaan visual sungguhan.",
      },
      shop: {
        status: "REVIEW",
        confidence: 0,
        retailEnvironmentObserved: false,
        visualSignals: [],
        evidenceFrames: candidateFrames.slice(0, 8),
        reason: shopModelAvailable
          ? "SIMULASI: model scene lokal tersedia, tetapi Mock Reviewer tidak memverifikasi konteks toko dari gambar."
          : "SIMULASI: Shop Detection lokal belum tersedia dan Mock Reviewer tidak melakukan analisis visual. Perlu pemeriksaan gambar oleh reviewer sungguhan.",
      },
    };

    return {
      schemaVersion: "1.0.0",
      videoId: input.videoId,
      filename: input.filename,
      reviewer: {
        provider: "mock",
        model: this.getModel(),
        simulated: true,
        responseId: null,
        reviewedAt: new Date().toISOString(),
        inputTokens: null,
        outputTokens: null,
        evidenceFramesSent: 0,
        referenceImagesSent: 0,
        estimatedCostUsd: null,
      },
      findings,
      // A mock reviewer must never produce a production PASS/FAIL decision.
      visualRecommendation: "REVIEW",
      summary: "MODE SIMULASI: alur reviewer diuji menggunakan metadata Computer Vision. Tidak ada model vision yang memeriksa isi gambar dan hasil ini bukan validasi kunjungan sungguhan.",
      locationOcrFallback: {
        status: "NOT_REQUESTED",
        coordinate: null,
        evidenceFrames: [],
        reason: "Mock Reviewer tidak memeriksa gambar. Fallback koordinat hanya dijalankan oleh AI Reviewer sungguhan ketika OCR tidak menemukan koordinat.",
      },
      limitations: [
        "SIMULATION_ONLY: hasil ini dibuat oleh Mock Reviewer dan bukan analisis GPT atau model vision.",
        "Poster dan konteks toko belum diperiksa secara visual oleh reviewer independen.",
        "Status PASS pada deteksi manusia hanya menyalin indikasi Computer Vision dan tidak membuktikan hasil secara independen.",
        "Hasil Mock Reviewer tidak boleh digunakan untuk menyatakan kunjungan VALID atau INVALID.",
      ],
      locationCheck: {
        status: "NOT_EVALUATED",
        coordinateSource: input.coordinateSource,
        coordinate: input.coordinate,
        note: "Lokasi tetap harus dicocokkan oleh Final Audit Engine dengan Customer Master dan GPS track.",
      },
    };
  }

  private async reviewWithOpenAi(input: AiEvidenceReviewInput, modelOverride?: string): Promise<AiEvidenceReviewResult> {
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) {
      throw new ServiceUnavailableException(
        "AI_PROVIDER=openai membutuhkan OPENAI_API_KEY. Ubah AI_PROVIDER=mock untuk pengujian gratis.",
      );
    }
    if (!input.evidenceFrames.length) {
      throw new Error("Tidak ada evidence frame yang tersimpan untuk dikirim ke GPT Reviewer.");
    }

    const model = modelOverride?.trim() || this.getModel();
    const validFrames = input.evidenceFrames.slice(0, MAX_EVIDENCE_FRAMES);
    const allowedFrameIds = new Set(validFrames.map((frame, index) => this.frameId(frame, index)));
    const inputContent: Array<Record<string, unknown>> = [
      {
        type: "input_text",
        text: this.buildReviewContext(input, validFrames),
      },
    ];

    // Upload the three official references once for this audit batch. Each video
    // request reuses the same OpenAI file IDs instead of retransmitting image bytes.
    const referenceFileIds = await this.getOrUploadReferenceFileIds(input.batchId, apiKey);
    for (const reference of [
      { id: "banner_pb", fileId: referenceFileIds.banner_pb },
      { id: "poster_pb", fileId: referenceFileIds.poster_pb },
      { id: "poster_pl", fileId: referenceFileIds.poster_pl },
    ]) {
      inputContent.push({ type: "input_text", text: `Official visual reference: ${reference.id}. Use this only as a comparison reference; it is not evidence that the poster appears in the visit.` });
      inputContent.push({ type: "input_image", file_id: reference.fileId, detail: "high" });
    }

    for (const [index, frame] of validFrames.entries()) {
      const image = await readFile(frame.absolutePath);
      if (image.length < 4 || image.length > MAX_IMAGE_BYTES || image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff) {
        throw new Error(`Evidence frame ${this.frameId(frame, index)} tidak valid atau melebihi batas ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
      }
      const frameId = this.frameId(frame, index);
      inputContent.push({
        type: "input_text",
        text: `VISIT EVIDENCE FRAME ${frameId}. Categories from Computer Vision: ${frame.categories.join(", ") || "context"}. This frame belongs to the submitted visit video.`,
      });
      inputContent.push({
        type: "input_image",
        image_url: `data:image/jpeg;base64,${image.toString("base64")}`,
        detail: "high",
      });
    }

    const requestBody = {
      model,
      store: false,
      input: [
        { role: "system", content: [{ type: "input_text", text: SYSTEM_PROMPT }] },
        { role: "user", content: inputContent },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "sales_visit_visual_review",
          strict: true,
          schema: REVIEW_SCHEMA,
        },
      },
      max_output_tokens: 2_000,
    };

    let response: Response;
    try {
      response = await fetch(OPENAI_RESPONSES_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(`OpenAI API tidak dapat dihubungi: ${this.errorMessage(error)}`);
    }

    const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) {
      const error = payload?.error as Record<string, unknown> | undefined;
      const message = typeof error?.message === "string" ? error.message : `OpenAI API merespons HTTP ${response.status}.`;
      if (response.status === 401) throw new Error("OPENAI_API_KEY ditolak (401). Periksa API key pada .env.");
      if (response.status === 429) throw new Error(`OpenAI API rate limit/quota tercapai: ${message}`);
      throw new Error(`OpenAI API gagal (${response.status}): ${message}`);
    }
    if (!payload) throw new Error("OpenAI API mengembalikan respons kosong atau JSON tidak valid.");
    if (payload.status === "incomplete") {
      const details = payload.incomplete_details as Record<string, unknown> | undefined;
      throw new Error(`GPT Reviewer menghasilkan respons tidak lengkap (${String(details?.reason ?? "unknown")}).`);
    }
    if (payload.status === "failed") {
      const details = payload.error as Record<string, unknown> | undefined;
      throw new Error(`GPT Reviewer gagal: ${String(details?.message ?? "unknown error")}`);
    }

    const outputText = this.extractOutputText(payload);
    if (!outputText) throw new Error("GPT Reviewer tidak mengembalikan output JSON.");

    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(outputText) as Record<string, any>;
    } catch {
      throw new Error("GPT Reviewer mengembalikan JSON yang tidak dapat diparsing.");
    }
    this.validateReviewShape(parsed);

    const findings = {
      poster: {
        status: parsed.poster.status as ReviewFindingStatus,
        confidence: this.normalizeConfidence(parsed.poster.confidence),
        matchedReference: parsed.poster.matched_reference as AiEvidenceReviewResult["findings"]["poster"]["matchedReference"],
        physicalPlacement: parsed.poster.physical_placement as AiEvidenceReviewResult["findings"]["poster"]["physicalPlacement"],
        evidenceFrames: this.filterFrameIds(parsed.poster.evidence_frames, allowedFrameIds),
        reason: String(parsed.poster.reason),
      },
      human: {
        status: parsed.human.status as ReviewFindingStatus,
        confidence: this.normalizeConfidence(parsed.human.confidence),
        peopleObserved: Math.max(0, Math.min(100, Math.floor(Number(parsed.human.people_observed) || 0))),
        evidenceFrames: this.filterFrameIds(parsed.human.evidence_frames, allowedFrameIds),
        reason: String(parsed.human.reason),
      },
      shop: {
        status: parsed.shop.status as ReviewFindingStatus,
        confidence: this.normalizeConfidence(parsed.shop.confidence),
        retailEnvironmentObserved: Boolean(parsed.shop.retail_environment_observed),
        visualSignals: Array.isArray(parsed.shop.visual_signals) ? parsed.shop.visual_signals.map(String).slice(0, 12) : [],
        evidenceFrames: this.filterFrameIds(parsed.shop.evidence_frames, allowedFrameIds),
        reason: String(parsed.shop.reason),
      },
    };

    const guardLimitations: string[] = [];
    // Never accept an internally inconsistent PASS from the model. A poster is
    // qualifying only when the model places it on a shop fixture and cites an
    // actual supplied evidence frame (not a vehicle, screen, or loose print).
    if (findings.poster.status === "PASS" && (
      findings.poster.matchedReference === "NONE" ||
      findings.poster.physicalPlacement !== "STORE_FIXTURE" ||
      findings.poster.evidenceFrames.length === 0
    )) {
      findings.poster.status = "REVIEW";
      findings.poster.reason = "GPT memberi PASS, tetapi bukti tidak memenuhi guard aplikasi: poster harus cocok dengan referensi resmi, terlihat terpasang pada fixture toko, dan memiliki frame bukti.";
      guardLimitations.push("Poster PASS diturunkan menjadi REVIEW karena tidak memenuhi konsistensi referensi, penempatan fisik, atau evidence frame.");
    }
    if (findings.human.status === "PASS" && (
      findings.human.peopleObserved < 1 || findings.human.evidenceFrames.length === 0
    )) {
      findings.human.status = "REVIEW";
      findings.human.reason = "GPT memberi PASS, tetapi tidak menyertakan jumlah manusia dan frame bukti yang memadai.";
      guardLimitations.push("Human PASS diturunkan menjadi REVIEW karena jumlah manusia atau frame bukti tidak valid.");
    }
    if (findings.shop.status === "PASS" && (
      !findings.shop.retailEnvironmentObserved || findings.shop.evidenceFrames.length === 0
    )) {
      findings.shop.status = "REVIEW";
      findings.shop.reason = "GPT memberi PASS, tetapi tidak menyertakan indikator lingkungan retail dan frame bukti yang memadai.";
      guardLimitations.push("Shop PASS diturunkan menjadi REVIEW karena indikator lingkungan retail atau frame bukti tidak tersedia.");
    }

    const statuses = [findings.poster.status, findings.human.status, findings.shop.status];
    const visualRecommendation: ReviewFindingStatus = statuses.includes("FAIL")
      ? "FAIL"
      : statuses.includes("REVIEW") ? "REVIEW" : "PASS";
    const usage = payload.usage as Record<string, unknown> | undefined;
    const inputTokens = typeof usage?.input_tokens === "number" ? usage.input_tokens : null;
    const outputTokens = typeof usage?.output_tokens === "number" ? usage.output_tokens : null;
    const pricing = MODEL_PRICING_USD_PER_MILLION[model];
    const estimatedCostUsd = pricing && inputTokens !== null && outputTokens !== null
      ? (inputTokens * pricing.input + outputTokens * pricing.output) / 1_000_000
      : null;
    const limitations = Array.isArray(parsed.limitations) ? parsed.limitations.map(String).slice(0, 10) : [];
    limitations.push(...guardLimitations);
    const rawLocationFallback = parsed.location_ocr_fallback as Record<string, any>;
    const fallbackStatus = rawLocationFallback.status as "NOT_REQUESTED" | "FOUND" | "NOT_FOUND";
    const fallbackLatitude = rawLocationFallback.latitude;
    const fallbackLongitude = rawLocationFallback.longitude;
    const fallbackCoordinateIsValid = typeof fallbackLatitude === "number" && Number.isFinite(fallbackLatitude)
      && fallbackLatitude >= -90 && fallbackLatitude <= 90
      && typeof fallbackLongitude === "number" && Number.isFinite(fallbackLongitude)
      && fallbackLongitude >= -180 && fallbackLongitude <= 180;
    const locationOcrFallback: AiEvidenceReviewResult["locationOcrFallback"] = {
      status: fallbackStatus === "FOUND" && fallbackCoordinateIsValid && input.coordinate === null
        ? "FOUND"
        : input.coordinate === null ? "NOT_FOUND" : "NOT_REQUESTED",
      coordinate: fallbackStatus === "FOUND" && fallbackCoordinateIsValid && input.coordinate === null
        ? { latitude: fallbackLatitude, longitude: fallbackLongitude }
        : null,
      evidenceFrames: this.filterFrameIds(rawLocationFallback.evidence_frames, allowedFrameIds),
      reason: String(rawLocationFallback.reason ?? ""),
    };
    if (locationOcrFallback.status === "FOUND" && locationOcrFallback.evidenceFrames.length === 0) {
      locationOcrFallback.status = "NOT_FOUND";
      locationOcrFallback.coordinate = null;
      locationOcrFallback.reason = "AI membaca koordinat tetapi tidak menyertakan frame bukti yang valid; hasil ditolak.";
    }

    return {
      schemaVersion: "1.0.0",
      videoId: input.videoId,
      filename: input.filename,
      reviewer: {
        provider: "openai",
        model,
        simulated: false,
        responseId: typeof payload.id === "string" ? payload.id : null,
        reviewedAt: new Date().toISOString(),
        inputTokens,
        outputTokens,
        evidenceFramesSent: validFrames.length,
        referenceImagesSent: 3,
        estimatedCostUsd,
      },
      findings,
      visualRecommendation,
      summary: String(parsed.summary),
      limitations: limitations.slice(0, 16),
      locationOcrFallback,
      locationCheck: {
        status: "NOT_EVALUATED",
        coordinateSource: locationOcrFallback.status === "FOUND" ? "AI_FRAME_READING" : input.coordinateSource,
        coordinate: locationOcrFallback.status === "FOUND" ? locationOcrFallback.coordinate : input.coordinate,
        note: "AI hanya membaca koordinat overlay dari frame yang sudah dikirim. Validitas lokasi tetap harus dicocokkan oleh GPS Audit Engine dengan Customer Master dan GPS track.",
      },
    };
  }


  private async getOrUploadReferenceFileIds(batchId: string, apiKey: string): Promise<Record<string, string>> {
    const existing = this.referenceFileIdsByBatch.get(batchId);
    if (existing) return existing;

    const uploadPromise = (async () => {
      const references = [
        { id: "banner_pb", filename: "banner_pb.jpeg" },
        { id: "poster_pb", filename: "poster_pb.jpeg" },
        { id: "poster_pl", filename: "poster_pl.jpeg" },
      ];
      const uploaded: Record<string, string> = {};
      for (const reference of references) {
        const bytes = await this.readOfficialPoster(reference.filename);
        const form = new FormData();
        form.append("purpose", "vision");
        form.append("file", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), reference.filename);
        let response: Response;
        try {
          response = await fetch("https://api.openai.com/v1/files", {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}` },
            body: form,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
        } catch (error) {
          throw new Error(`Gagal meng-upload referensi ${reference.id} ke OpenAI: ${this.errorMessage(error)}`);
        }
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!response.ok || typeof payload?.id !== "string") {
          const error = payload?.error as Record<string, unknown> | undefined;
          throw new Error(`Upload referensi ${reference.id} gagal (${response.status}): ${String(error?.message ?? "respons file tidak valid")}`);
        }
        uploaded[reference.id] = payload.id;
      }
      return uploaded;
    })();

    this.referenceFileIdsByBatch.set(batchId, uploadPromise);
    try {
      return await uploadPromise;
    } catch (error) {
      // Permit a retry after a transient upload failure; never cache a rejected promise.
      this.referenceFileIdsByBatch.delete(batchId);
      throw error;
    }
  }

  private async readOfficialPoster(filename: string): Promise<Buffer> {
    const path = join(getProjectRoot(), "apps", "video-worker", "assets", "posters", filename);
    try {
      return await readFile(path);
    } catch {
      throw new Error(`Referensi poster resmi tidak ditemukan: ${filename}`);
    }
  }

  private buildReviewContext(input: AiEvidenceReviewInput, frames: EvidenceFrameInput[]): string {
    const cv = input.computerVision as Record<string, any>;
    const poster = cv.poster ?? {};
    const referenceResults = poster.referenceResults && typeof poster.referenceResults === "object"
      ? Object.fromEntries(Object.entries(poster.referenceResults as Record<string, any>).map(([key, value]) => [key, {
        status: value?.status ?? null,
        candidateTimestamps: value?.candidateTimestamps ?? value?.timestamps ?? [],
        contextValidation: value?.contextValidation?.status ?? null,
        reason: value?.reason ?? null,
        confidence: value?.confidence ?? null,
      }]))
      : {};
    // Minimize data shared with the model: no LEN ID, customer identity, exact GPS
    // coordinates, recording timestamp, original filename, or full video is sent.
    // The application retains those values locally for deterministic location checks.
    const context = {
      video: {
        durationSeconds: input.durationSeconds,
        ocrCoordinateStatus: input.coordinate ? "FOUND" : "NOT_FOUND",
      },
      computerVision: {
        poster: {
          status: poster.status ?? null,
          matchedReference: poster.matchedReference ?? null,
          confidence: poster.confidence ?? null,
          referenceResults,
        },
        human: {
          status: cv.human?.status ?? null,
          method: cv.human?.method ?? null,
          timestamps: cv.human?.timestamps ?? [],
          maxPeopleObserved: cv.human?.maxPeopleObserved ?? null,
        },
        vehicles: {
          status: cv.vehicles?.status ?? null,
          vehicleClasses: cv.vehicles?.vehicleClasses ?? [],
          timestamps: cv.vehicles?.timestamps ?? [],
        },
        shopHint: {
          status: cv.shop?.status ?? null,
          method: cv.shop?.method ?? null,
          reason: cv.shop?.reason ?? null,
        },
      },
      selectedFrames: frames.map((frame, index) => ({
        frameId: this.frameId(frame, index),
        frameTimeSeconds: frame.frameTimeSeconds,
        categories: frame.categories,
      })),
      instructions: [
        "Assess poster, human, and shop from all supplied visit frames together.",
        "Use the decisive policy: one clear positive frame is enough for PASS; reserve REVIEW for genuinely indeterminate evidence.",
        "For human presence, any clearly visible real person in any supplied frame is PASS even if absent from other frames.",
        "For poster and shop, do not require the evidence to appear in multiple frames.",
        "The CV data is corroborating metadata; inspect the images independently.",
        "The official poster reference images are comparison references, not visit evidence.",
        "Do not decide whether coordinates are inside a customer geofence.",
        ...(input.coordinate === null ? [
          "OCR did not detect a coordinate for this video. As a fallback within this same review, inspect ONLY the already-supplied visit evidence frames for a clearly visible GPS coordinate overlay.",
          "If a complete latitude and longitude pair is clearly readable in one or more supplied frames, return location_ocr_fallback.status=FOUND, numeric latitude and longitude, and cite the exact frame ID(s).",
          "Do not infer coordinates from shop appearance, CV metadata, customer identity, or outside knowledge. Never guess, complete missing digits, or average conflicting readings.",
          "If no complete coordinate pair is clearly readable, return NOT_FOUND with latitude and longitude null. Do not request or assume additional frames.",
        ] : [
          "OCR already detected a coordinate. Do not perform coordinate fallback; return location_ocr_fallback.status=NOT_REQUESTED with null latitude and longitude.",
        ]),
        "Cite evidence using only the exact frameId values listed in selectedFrames.",
      ],
    };
    return `Review this sales visit evidence. Return only the required structured result.\n\nINPUT_CONTEXT_JSON:\n${JSON.stringify(context)}`;
  }

  private normalizeConfidence(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
  }

  private frameId(frame: EvidenceFrameInput, index: number): string {
    return `F${String(index + 1).padStart(2, "0")}@${Number(frame.frameTimeSeconds).toFixed(2)}s`;
  }

  private filterFrameIds(values: unknown, allowed: Set<string>): string[] {
    if (!Array.isArray(values)) return [];
    return [...new Set(values.map(String).filter((value) => allowed.has(value)))].slice(0, 8);
  }

  private validateReviewShape(value: Record<string, any>): void {
    const validStatuses = new Set(["PASS", "FAIL", "REVIEW"]);
    for (const key of ["poster", "human", "shop"] as const) {
      if (!value[key] || !validStatuses.has(value[key].status)) {
        throw new Error(`Output GPT Reviewer tidak memiliki findings.${key}.status yang valid.`);
      }
      if (typeof value[key].confidence !== "number" || !Number.isFinite(value[key].confidence) || value[key].confidence < 0 || value[key].confidence > 1) throw new Error(`Output GPT Reviewer tidak memiliki findings.${key}.confidence valid (0-1).`);
      if (typeof value[key].reason !== "string") throw new Error(`Output GPT Reviewer tidak memiliki findings.${key}.reason.`);
      if (!Array.isArray(value[key].evidence_frames)) throw new Error(`Output GPT Reviewer tidak memiliki findings.${key}.evidence_frames.`);
    }
    if (typeof value.summary !== "string" || !Array.isArray(value.limitations)) {
      throw new Error("Output GPT Reviewer tidak sesuai schema summary/limitations.");
    }
    const fallback = value.location_ocr_fallback;
    if (!fallback || !["NOT_REQUESTED", "FOUND", "NOT_FOUND"].includes(fallback.status)
      || typeof fallback.reason !== "string" || !Array.isArray(fallback.evidence_frames)
      || (fallback.latitude !== null && typeof fallback.latitude !== "number")
      || (fallback.longitude !== null && typeof fallback.longitude !== "number")) {
      throw new Error("Output GPT Reviewer tidak sesuai schema location_ocr_fallback.");
    }
  }

  private extractOutputText(payload: Record<string, unknown>): string | null {
    if (typeof payload.output_text === "string") return payload.output_text;
    const output = Array.isArray(payload.output) ? payload.output as Array<Record<string, unknown>> : [];
    for (const item of output) {
      if (item.type !== "message" || !Array.isArray(item.content)) continue;
      for (const content of item.content as Array<Record<string, unknown>>) {
        if (content.type === "output_text" && typeof content.text === "string") return content.text;
        if (content.type === "refusal") throw new Error("GPT Reviewer menolak permintaan analisis.");
      }
    }
    return null;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
