import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import pg, { type Pool as PgPool, type QueryResultRow } from "pg";
import { getAppStorageRoot } from "../videos/video-batch.paths.js";

const { Pool } = pg;

function gpsDistanceMeters(a: Record<string, any>, b: Record<string, any>): number {
  const latA = Number(a.latitude), lonA = Number(a.longitude);
  const latB = Number(b.latitude), lonB = Number(b.longitude);
  if (![latA, lonA, latB, lonB].every(Number.isFinite)) return Number.POSITIVE_INFINITY;
  const rad = (value: number) => value * Math.PI / 180;
  const dLat = rad(latB - latA), dLon = rad(lonB - lonA);
  const lat1 = rad(latA), lat2 = rad(latB);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

const ARTIFACTS = new Set([
  "gps-track",
  "customer-master",
  "gps-audit",
  "video-processing",
  "cv-detection",
  "video-validation",
  "final-audit",
]);

export type AuditRunStatus =
  | "DRAFT"
  | "GPS_COMPLETED"
  | "VIDEO_PROCESSING"
  | "AI_REVIEW_COMPLETED"
  | "FINALIZED"
  | "FAILED";

export interface CreateAuditRunInput {
  lenId?: string | null;
  salesName?: string | null;
  lenName?: string | null;
  vehicleName?: string | null;
  driverName?: string | null;
  auditDate?: string | null;
}

export interface UpdateAuditRunInput {
  lenId?: string | null;
  salesName?: string | null;
  lenName?: string | null;
  vehicleName?: string | null;
  driverName?: string | null;
  auditDate?: string | null;
  status?: AuditRunStatus;
  decision?: "VALID" | "INVALID" | "REVIEW" | null;
  mode?: string | null;
  gpsAuditId?: string | null;
  gpsSourceFilename?: string | null;
  customerSourceFilename?: string | null;
  videoBatchId?: string | null;
  gpsSummary?: Record<string, unknown> | null;
  finalSummary?: Record<string, unknown> | null;
  completedAt?: string | null;
}

interface AuditRunRow extends QueryResultRow {
  audit_id: string;
  len_id: string | null;
  sales_name: string | null;
  len_name: string | null;
  vehicle_name: string | null;
  driver_name: string | null;
  audit_date: string | null;
  status: AuditRunStatus;
  decision: string | null;
  mode: string | null;
  gps_audit_id: string | null;
  gps_source_filename: string | null;
  customer_source_filename: string | null;
  video_batch_id: string | null;
  gps_summary: Record<string, unknown> | null;
  final_summary: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

@Injectable()
export class AuditPersistenceService implements OnModuleDestroy {
  private readonly logger = new Logger(AuditPersistenceService.name);
  private pool: PgPool | null = null;
  private schemaReady: Promise<void> | null = null;
  private readonly storageRoot = getAppStorageRoot();

  private getPool(): PgPool {
    if (this.pool) return this.pool;
    const connectionString = process.env.DATABASE_URL?.trim();
    if (!connectionString) {
      throw new ServiceUnavailableException(
        "Audit History belum dikonfigurasi. Isi DATABASE_URL pada .env dan jalankan PostgreSQL.",
      );
    }
    this.pool = new Pool({
      connectionString,
      max: Number(process.env.AUDIT_DB_POOL_SIZE ?? 5),
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 30_000,
    });
    this.pool.on("error", (error) => this.logger.error(`PostgreSQL pool error: ${error.message}`));
    return this.pool;
  }

  private async ensureSchema(): Promise<void> {
    if (!this.schemaReady) {
      this.schemaReady = (async () => {
        const pool = this.getPool();
        await pool.query(`
          CREATE TABLE IF NOT EXISTS audit_runs (
            audit_id TEXT PRIMARY KEY,
            len_id TEXT,
            sales_name TEXT,
            len_name TEXT,
            vehicle_name TEXT,
            driver_name TEXT,
            audit_date DATE,
            status TEXT NOT NULL DEFAULT 'DRAFT',
            decision TEXT,
            mode TEXT,
            gps_audit_id TEXT,
            gps_source_filename TEXT,
            customer_source_filename TEXT,
            video_batch_id TEXT,
            gps_summary JSONB,
            final_summary JSONB,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            completed_at TIMESTAMPTZ
          );
          ALTER TABLE audit_runs ADD COLUMN IF NOT EXISTS len_name TEXT;
          ALTER TABLE audit_runs ADD COLUMN IF NOT EXISTS vehicle_name TEXT;
          ALTER TABLE audit_runs ADD COLUMN IF NOT EXISTS driver_name TEXT;
          CREATE INDEX IF NOT EXISTS audit_runs_created_at_idx ON audit_runs (created_at DESC);
          CREATE INDEX IF NOT EXISTS audit_runs_len_id_idx ON audit_runs (len_id);
          CREATE INDEX IF NOT EXISTS audit_runs_audit_date_idx ON audit_runs (audit_date DESC);

          CREATE TABLE IF NOT EXISTS audit_artifacts (
            audit_id TEXT NOT NULL REFERENCES audit_runs(audit_id) ON DELETE CASCADE,
            artifact_key TEXT NOT NULL,
            filename TEXT NOT NULL,
            relative_path TEXT NOT NULL,
            content_type TEXT NOT NULL DEFAULT 'application/json',
            size_bytes BIGINT NOT NULL DEFAULT 0,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (audit_id, artifact_key)
          );

          CREATE TABLE IF NOT EXISTS audit_events (
            id BIGSERIAL PRIMARY KEY,
            audit_id TEXT NOT NULL REFERENCES audit_runs(audit_id) ON DELETE CASCADE,
            event_type TEXT NOT NULL,
            message TEXT NOT NULL,
            details JSONB,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS audit_events_audit_created_idx ON audit_events (audit_id, created_at DESC);

          CREATE TABLE IF NOT EXISTS audit_users (
            user_id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            full_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('ADMIN', 'SUPERVISOR', 'AUDITOR')),
            active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_login_at TIMESTAMPTZ
          );
          CREATE TABLE IF NOT EXISTS auth_sessions (
            session_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES audit_users(user_id) ON DELETE CASCADE,
            expires_at TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            revoked_at TIMESTAMPTZ
          );
          CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions (user_id, expires_at DESC);

          CREATE TABLE IF NOT EXISTS audit_review_cases (
            case_id TEXT PRIMARY KEY,
            audit_id TEXT NOT NULL REFERENCES audit_runs(audit_id) ON DELETE CASCADE,
            subject_type TEXT NOT NULL,
            subject_id TEXT NOT NULL,
            title TEXT NOT NULL,
            system_status TEXT NOT NULL,
            system_reason TEXT,
            payload JSONB NOT NULL DEFAULT '{}'::jsonb,
            source_fingerprint TEXT NOT NULL DEFAULT '',
            review_status TEXT NOT NULL DEFAULT 'OPEN',
            human_decision TEXT,
            reason_code TEXT,
            notes TEXT,
            reviewer_user_id TEXT REFERENCES audit_users(user_id) ON DELETE SET NULL,
            reviewer_name TEXT,
            reviewer_role TEXT,
            decided_at TIMESTAMPTZ,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            inactive_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (audit_id, subject_type, subject_id)
          );
          ALTER TABLE audit_review_cases ADD COLUMN IF NOT EXISTS source_fingerprint TEXT NOT NULL DEFAULT '';
          ALTER TABLE audit_review_cases ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
          ALTER TABLE audit_review_cases ADD COLUMN IF NOT EXISTS inactive_at TIMESTAMPTZ;
          ALTER TABLE audit_review_cases ADD COLUMN IF NOT EXISTS manual_overrides JSONB NOT NULL DEFAULT '{}'::jsonb;
          ALTER TABLE audit_review_cases ADD COLUMN IF NOT EXISTS manual_override_notes TEXT;
          CREATE INDEX IF NOT EXISTS audit_review_cases_status_idx ON audit_review_cases (review_status, updated_at DESC);
          CREATE INDEX IF NOT EXISTS audit_review_cases_active_idx ON audit_review_cases (is_active, updated_at DESC);
          CREATE INDEX IF NOT EXISTS audit_review_cases_audit_idx ON audit_review_cases (audit_id, created_at DESC);

          CREATE TABLE IF NOT EXISTS audit_review_case_events (
            id BIGSERIAL PRIMARY KEY,
            case_id TEXT NOT NULL REFERENCES audit_review_cases(case_id) ON DELETE CASCADE,
            actor_user_id TEXT REFERENCES audit_users(user_id) ON DELETE SET NULL,
            actor_name TEXT NOT NULL,
            actor_role TEXT NOT NULL,
            action TEXT NOT NULL,
            previous_decision TEXT,
            new_decision TEXT,
            reason_code TEXT,
            notes TEXT,
            details JSONB,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS audit_review_events_case_idx ON audit_review_case_events (case_id, created_at DESC);
        `);
      })().catch((error: unknown) => {
        this.schemaReady = null;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`PostgreSQL is not ready: ${message}`);
        throw new ServiceUnavailableException(
          `PostgreSQL belum dapat diakses. Jalankan 'docker compose up -d postgres', lalu periksa DATABASE_URL. Detail: ${message}`,
        );
      });
    }
    await this.schemaReady;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }

  /** Shared PostgreSQL pool for authentication and human-review services. */
  async getDatabasePool(): Promise<PgPool> {
    await this.ensureSchema();
    return this.getPool();
  }

  async create(input: CreateAuditRunInput = {}) {
    await this.ensureSchema();
    const auditId = `AUDIT-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
    const result = await this.getPool().query<AuditRunRow>(
      `INSERT INTO audit_runs (audit_id, len_id, sales_name, len_name, vehicle_name, driver_name, audit_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [auditId, auditId, this.cleanText(input.salesName), this.cleanText(input.lenName), this.cleanText(input.vehicleName), this.cleanText(input.driverName), this.normalizeDate(input.auditDate)],
    );
    await this.addEvent(auditId, "AUDIT_CREATED", "Audit baru dibuat.", { generatedAuditId: auditId, salesName: input.salesName ?? null, lenName: input.lenName ?? null, vehicleName: input.vehicleName ?? null, driverName: input.driverName ?? null });
    return this.toAuditRun(result.rows[0]);
  }

  async list(options: {
    search?: string; status?: string; workflowStatus?: string; decision?: string;
    lenId?: string; salesName?: string; dateFrom?: string; dateTo?: string;
    limit?: number; offset?: number; sortBy?: string; sortOrder?: string;
  } = {}) {
    await this.ensureSchema();
    const requestedLimit = Number(options.limit ?? 25);
    const requestedOffset = Number(options.offset ?? 0);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(100, Math.floor(requestedLimit))) : 25;
    const offset = Number.isFinite(requestedOffset) ? Math.min(1_000_000_000, Math.max(0, Math.floor(requestedOffset))) : 0;
    const search = options.search?.trim() ? `%${options.search.trim()}%` : null;
    const rawStatus = options.status?.trim() || null;
    const workflowStatus = options.workflowStatus?.trim() || null;
    const decision = options.decision?.trim() || null;
    const lenId = options.lenId?.trim() || null;
    const salesName = options.salesName?.trim() ? `%${options.salesName.trim()}%` : null;
    const dateFrom = options.dateFrom?.trim() || null;
    const dateTo = options.dateTo?.trim() || null;
    const where = `WHERE ($1::text IS NULL OR audit_id ILIKE $1 OR COALESCE(len_id, '') ILIKE $1 OR COALESCE(sales_name, '') ILIKE $1 OR COALESCE(len_name, '') ILIKE $1 OR COALESCE(vehicle_name, '') ILIKE $1 OR COALESCE(audit_date::text, '') ILIKE $1 OR COALESCE(gps_source_filename, '') ILIKE $1 OR COALESCE(customer_source_filename, '') ILIKE $1)
      AND ($2::text IS NULL OR status = $2 OR decision = $2)
      AND ($3::text IS NULL OR ($3 = 'COMPLETED' AND status = 'FINALIZED' AND NOT EXISTS (SELECT 1 FROM audit_review_cases arc WHERE arc.audit_id = audit_runs.audit_id AND arc.is_active = TRUE AND arc.review_status <> 'DECIDED')) OR ($3 = 'IN_PROGRESS' AND (status <> 'FINALIZED' OR EXISTS (SELECT 1 FROM audit_review_cases arc WHERE arc.audit_id = audit_runs.audit_id AND arc.is_active = TRUE AND arc.review_status <> 'DECIDED'))))
      AND ($4::text IS NULL OR decision = $4)
      AND ($5::text IS NULL OR COALESCE(len_id, '') = $5 OR COALESCE(len_name, '') = $5)
      AND ($6::text IS NULL OR COALESCE(sales_name, '') ILIKE $6)
      AND ($7::date IS NULL OR audit_date >= $7::date)
      AND ($8::date IS NULL OR audit_date <= $8::date)`;
    const values = [search, rawStatus, workflowStatus, decision, lenId, salesName, dateFrom, dateTo];
    const sortColumns: Record<string, string> = { date: 'audit_date', created: 'created_at', sales: 'sales_name', len: 'len_name', status: `(CASE WHEN status = 'FINALIZED' AND NOT EXISTS (SELECT 1 FROM audit_review_cases arc WHERE arc.audit_id = audit_runs.audit_id AND arc.is_active = TRUE AND arc.review_status <> 'DECIDED') THEN 'COMPLETED' ELSE 'IN_PROGRESS' END)`, result: 'decision' };
    const sortColumn = sortColumns[options.sortBy ?? 'date'] ?? 'audit_date';
    const sortOrder = options.sortOrder?.toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const pool = this.getPool();
    const [rows, count, facets] = await Promise.all([
      pool.query<AuditRunRow>(`SELECT * FROM audit_runs ${where} ORDER BY ${sortColumn} ${sortOrder} NULLS LAST, created_at DESC LIMIT $9 OFFSET $10`, [...values, limit, offset]),
      pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM audit_runs ${where}`, values),
      pool.query<{ len_id: string | null; len_name: string | null; sales_name: string | null }>(`SELECT DISTINCT len_id, len_name, sales_name FROM audit_runs ORDER BY len_name NULLS LAST, sales_name NULLS LAST`),
    ]);
    return {
      items: rows.rows.map((row) => this.toAuditRun(row)),
      total: Number(count.rows[0]?.total ?? 0), limit, offset,
      facets: {
        lens: Array.from(new Set(facets.rows.map((row) => row.len_name || row.len_id).filter((value): value is string => Boolean(value)))),
        sales: Array.from(new Set(facets.rows.map((row) => row.sales_name).filter((value): value is string => Boolean(value)))),
      },
    };
  }

  async get(auditId: string) {
    await this.ensureSchema();
    const run = await this.findRun(auditId);
    const [artifacts, events] = await Promise.all([
      this.getPool().query(
        `SELECT artifact_key, filename, content_type, size_bytes, updated_at
         FROM audit_artifacts WHERE audit_id = $1 ORDER BY artifact_key`,
        [auditId],
      ),
      this.getPool().query(
        `SELECT id, event_type, message, details, created_at
         FROM audit_events WHERE audit_id = $1 ORDER BY created_at DESC LIMIT 100`,
        [auditId],
      ),
    ]);
    return {
      ...this.toAuditRun(run),
      artifacts: artifacts.rows.map((row) => ({
        key: row.artifact_key,
        filename: row.filename,
        contentType: row.content_type,
        sizeBytes: Number(row.size_bytes),
        updatedAt: row.updated_at,
      })),
      events: events.rows.map((row) => ({
        id: Number(row.id),
        type: row.event_type,
        message: row.message,
        details: row.details,
        createdAt: row.created_at,
      })),
    };
  }


  async assertEvidenceDeletionAllowed(auditId: string, batchId: string): Promise<{ audit: Record<string, unknown>; pendingInvestigations: number; otherAuditReferences: number }> {
    await this.ensureSchema();
    const audit = await this.findRun(auditId);
    if (audit.video_batch_id !== batchId) throw new BadRequestException("Batch video tidak cocok dengan audit ini.");
    if (audit.status !== "FINALIZED") throw new BadRequestException("Evidence hanya dapat dihapus setelah audit berstatus Completed.");
    const [pending, references] = await Promise.all([
      this.getPool().query(`SELECT COUNT(*)::int AS count FROM audit_review_cases WHERE audit_id = $1 AND is_active = TRUE AND review_status <> 'DECIDED'`, [auditId]),
      this.getPool().query(`SELECT COUNT(*)::int AS count FROM audit_runs WHERE video_batch_id = $1 AND audit_id <> $2`, [batchId, auditId]),
    ]);
    const pendingInvestigations = Number(pending.rows[0]?.count ?? 0);
    const otherAuditReferences = Number(references.rows[0]?.count ?? 0);
    if (pendingInvestigations > 0) throw new BadRequestException(`Masih ada ${pendingInvestigations} investigasi yang belum diputuskan.`);
    if (otherAuditReferences > 0) throw new BadRequestException("Batch ini masih direferensikan audit lain dan tidak dapat dihapus.");
    return { audit: this.toAuditRun(audit), pendingInvestigations, otherAuditReferences };
  }

  async update(auditId: string, input: UpdateAuditRunInput) {
    await this.ensureSchema();
    const existingRun = await this.findRun(auditId);
    if (existingRun.status === "FINALIZED") throw new BadRequestException("Audit sudah diterbitkan dan dikunci. Data tidak dapat diubah.");
    if (input.status === "FINALIZED") throw new BadRequestException("Gunakan aksi Finalisasi Audit agar seluruh pemeriksaan kelengkapan dijalankan.");
    const fields: Array<[keyof UpdateAuditRunInput, string, (value: unknown) => unknown]> = [
      ["lenId", "len_id", (value) => this.cleanText(value)],
      ["salesName", "sales_name", (value) => this.cleanText(value)],
      ["lenName", "len_name", (value) => this.cleanText(value)],
      ["vehicleName", "vehicle_name", (value) => this.cleanText(value)],
      ["driverName", "driver_name", (value) => this.cleanText(value)],
      ["auditDate", "audit_date", (value) => this.normalizeDate(value)],
      ["status", "status", (value) => this.validateStatus(value)],
      ["decision", "decision", (value) => this.validateDecision(value)],
      ["mode", "mode", (value) => this.cleanText(value)],
      ["gpsAuditId", "gps_audit_id", (value) => this.cleanText(value)],
      ["gpsSourceFilename", "gps_source_filename", (value) => this.cleanText(value)],
      ["customerSourceFilename", "customer_source_filename", (value) => this.cleanText(value)],
      ["videoBatchId", "video_batch_id", (value) => this.cleanText(value)],
      ["gpsSummary", "gps_summary", (value) => this.jsonValue(value)],
      ["finalSummary", "final_summary", (value) => this.jsonValue(value)],
      ["completedAt", "completed_at", (value) => value == null || value === "" ? null : new Date(String(value)).toISOString()],
    ];
    const assignments: string[] = [];
    const values: unknown[] = [];
    for (const [key, column, transform] of fields) {
      if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
      values.push(transform(input[key]));
      assignments.push(`${column} = $${values.length}${column.endsWith("_summary") ? "::jsonb" : ""}`);
    }
    if (assignments.length > 0) {
      values.push(auditId);
      await this.getPool().query(
        `UPDATE audit_runs SET ${assignments.join(", ")}, updated_at = NOW() WHERE audit_id = $${values.length}`,
        values,
      );
      await this.addEvent(auditId, "AUDIT_UPDATED", "Metadata audit diperbarui.", input as Record<string, unknown>);
    }
    return this.get(auditId);
  }

  async finalizeAudit(auditId: string, actor: { userId: string; fullName: string; role: string }) {
    await this.ensureSchema();
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const runResult = await client.query("SELECT * FROM audit_runs WHERE audit_id = $1 FOR UPDATE", [auditId]);
      const run = runResult.rows[0];
      if (!run) throw new NotFoundException("Audit tidak ditemukan.");
      if (run.status === "FINALIZED") { await client.query("COMMIT"); return await this.get(auditId); }
      const pendingResult = await client.query(
        `SELECT COUNT(*)::int AS count FROM audit_review_cases WHERE audit_id = $1 AND is_active = TRUE AND review_status <> 'DECIDED'`,
        [auditId],
      );
      const pending = Number(pendingResult.rows[0]?.count ?? 0);
      if (pending > 0) throw new BadRequestException(`Audit belum dapat diterbitkan. Masih ada ${pending} temuan investigasi yang belum diputuskan.`);
      const finalArtifact = await client.query("SELECT 1 FROM audit_artifacts WHERE audit_id = $1 AND artifact_key = 'final-audit'", [auditId]);
      if (!finalArtifact.rows[0]) throw new BadRequestException("Final Audit Report belum tersedia. Buat report sebelum menerbitkan audit.");
      await client.query("UPDATE audit_runs SET status = 'FINALIZED', completed_at = NOW(), updated_at = NOW() WHERE audit_id = $1", [auditId]);
      await client.query(
        `INSERT INTO audit_events (audit_id, event_type, message, details) VALUES ($1,'AUDIT_FINALIZED',$2,$3::jsonb)`,
        [auditId, `Audit difinalisasi dan report diterbitkan oleh ${actor.fullName}.`, JSON.stringify({ actorUserId: actor.userId, actorRole: actor.role })],
      );
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
    return this.get(auditId);
  }

  async reopenAudit(auditId: string, actor: { userId: string; fullName: string; role: string }) {
    await this.ensureSchema();
    const client = await this.getPool().connect();
    try {
      await client.query("BEGIN");
      const runResult = await client.query("SELECT * FROM audit_runs WHERE audit_id = $1 FOR UPDATE", [auditId]);
      const run = runResult.rows[0];
      if (!run) throw new NotFoundException("Audit tidak ditemukan.");
      if (run.status !== "FINALIZED") throw new BadRequestException("Audit belum diterbitkan atau sudah dalam status dapat diedit.");
      await client.query("UPDATE audit_runs SET status = 'DRAFT', completed_at = NULL, updated_at = NOW() WHERE audit_id = $1", [auditId]);
      await client.query(
        `INSERT INTO audit_events (audit_id, event_type, message, details) VALUES ($1, 'AUDIT_REOPENED', $2, $3::jsonb)`,
        [auditId, `Audit dibuka kembali untuk koreksi oleh ${actor.fullName}.`, JSON.stringify({ actorUserId: actor.userId, actorRole: actor.role, previousStatus: run.status })],
      );
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
    return this.get(auditId);
  }

  async saveArtifact(auditId: string, artifactKey: string, input: { filename?: string; data?: unknown }) {
    await this.ensureSchema();
    const auditRun = await this.findRun(auditId);
    if (auditRun.status === "FINALIZED") throw new BadRequestException("Audit sudah diterbitkan dan dikunci. Artifact tidak dapat diubah.");
    if (!ARTIFACTS.has(artifactKey)) throw new BadRequestException("Jenis artifact tidak dikenali.");
    if (input.data === undefined) throw new BadRequestException("Data artifact wajib dikirim.");
    const directory = join(this.storageRoot, "audits", auditId, "artifacts");
    await mkdir(directory, { recursive: true });
    const destination = join(directory, `${artifactKey}.json`);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    const serialized = `${JSON.stringify(input.data, null, 2)}\n`;
    await writeFile(temporary, serialized, "utf8");
    await rename(temporary, destination);
    const relativePath = relative(this.storageRoot, destination).split(sep).join("/");
    const filename = input.filename?.trim() || `${artifactKey}.json`;
    await this.getPool().query(
      `INSERT INTO audit_artifacts (audit_id, artifact_key, filename, relative_path, content_type, size_bytes, updated_at)
       VALUES ($1, $2, $3, $4, 'application/json', $5, NOW())
       ON CONFLICT (audit_id, artifact_key) DO UPDATE SET
         filename = EXCLUDED.filename, relative_path = EXCLUDED.relative_path,
         size_bytes = EXCLUDED.size_bytes, updated_at = NOW()`,
      [auditId, artifactKey, filename, relativePath, Buffer.byteLength(serialized)],
    );
    await this.addEvent(auditId, "ARTIFACT_SAVED", `${filename} disimpan.`, { artifactKey, sizeBytes: Buffer.byteLength(serialized) });
    if (artifactKey === "final-audit") {
      await this.syncReviewCasesFromArtifacts(auditId, input.data as Record<string, any>);
    }
    return { auditId, key: artifactKey, filename, sizeBytes: Buffer.byteLength(serialized), saved: true };
  }

  async syncReviewCasesForAudit(auditId: string): Promise<{ auditId: string; synchronized: boolean }> {
    await this.ensureSchema();
    await this.findRun(auditId);
    const finalAudit = await this.readArtifact(auditId, "final-audit") as Record<string, any>;
    await this.syncReviewCasesFromArtifacts(auditId, finalAudit);
    return { auditId, synchronized: true };
  }

  private async syncReviewCasesFromArtifacts(auditId: string, finalAudit: Record<string, any>): Promise<void> {
    let gpsAudit: Record<string, any> | null = null;
    let gpsArtifactAvailable = false;
    try {
      gpsAudit = await this.readArtifact(auditId, "gps-audit") as Record<string, any>;
      gpsArtifactAvailable = Array.isArray(gpsAudit?.stops) && Array.isArray(gpsAudit?.shortVisitCandidates);
    } catch {
      gpsAudit = null;
    }
    const videoResultsAvailable = Array.isArray(finalAudit?.videos);

    const candidates: Array<{
      subjectType: string; subjectId: string; title: string; systemStatus: string; systemReason: string; payload: Record<string, unknown>;
    }> = [];
    const stops = Array.isArray(gpsAudit?.stops) ? gpsAudit.stops as Record<string, any>[] : [];
    const videos = Array.isArray(finalAudit?.videos) ? finalAudit.videos as Record<string, any>[] : [];
    const scopeCanLink = finalAudit?.scopeCompatibility?.canLink === true && finalAudit?.scopeCompatibility?.status === "MATCH";

    // GPS integrity anomalies are first-class investigation findings. A gap is an
    // indication of missing telemetry, never automatic proof of misconduct.
    const gpsTracks = Array.isArray(gpsAudit?.gpsTrack?.tracks) ? gpsAudit.gpsTrack.tracks as Record<string, any>[] : [];
    for (const track of gpsTracks) {
      const points = Array.isArray(track.points) ? track.points as Record<string, any>[] : [];
      for (let index = 1; index < points.length; index += 1) {
        const previous = points[index - 1];
        const current = points[index];
        const previousMs = Date.parse(String(previous.timestamp ?? ""));
        const currentMs = Date.parse(String(current.timestamp ?? ""));
        const gapSeconds = (currentMs - previousMs) / 1000;
        if (!Number.isFinite(gapSeconds) || gapSeconds < 300) continue;
        const factory = gpsAudit?.parameters?.factory ?? { latitude: -7.579127, longitude: 111.904962 };
        const distanceToFactory = (sample: Record<string, any>) => {
          const lat = Number(sample.latitude), lon = Number(sample.longitude);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return Number.POSITIVE_INFINITY;
          const rad = (value: number) => value * Math.PI / 180;
          const dLat = rad(lat - Number(factory.latitude)), dLon = rad(lon - Number(factory.longitude));
          const lat1 = rad(Number(factory.latitude)), lat2 = rad(lat);
          const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
          return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
        };
        // Ignore gaps whose last and next GPS samples are both within the factory's 100 m geofence.
        if (distanceToFactory(previous) <= 100 && distanceToFactory(current) <= 100) continue;
        const subjectId = `${String(track.id ?? track.name ?? "TRACK")}:${String(previous.sourceIndex ?? index - 1)}-${String(current.sourceIndex ?? index)}`;
        const previousCoordinateValid = Number.isFinite(Number(previous.latitude)) && Number.isFinite(Number(previous.longitude));
        const currentCoordinateValid = Number.isFinite(Number(current.latitude)) && Number.isFinite(Number(current.longitude));
        const coordinate = previousCoordinateValid && currentCoordinateValid
          ? { latitude: (Number(previous.latitude) + Number(current.latitude)) / 2, longitude: (Number(previous.longitude) + Number(current.longitude)) / 2 }
          : previousCoordinateValid
            ? { latitude: Number(previous.latitude), longitude: Number(previous.longitude) }
            : currentCoordinateValid
              ? { latitude: Number(current.latitude), longitude: Number(current.longitude) } : null;
        const distanceBetweenSamplesM = gpsDistanceMeters(previous, current);
        const customers = Array.isArray(gpsAudit?.customers) ? gpsAudit.customers as Record<string, any>[] : [];
        const customerGeofenceM = Number(gpsAudit?.parameters?.customerGeofenceM ?? 50);
        const nearestDistance = (sample: Record<string, any>, customer: Record<string, any>) => {
          const lat1 = Number(sample.latitude) * Math.PI / 180;
          const lat2 = Number(customer.latitude) * Math.PI / 180;
          const dLat = (Number(customer.latitude) - Number(sample.latitude)) * Math.PI / 180;
          const dLon = (Number(customer.longitude) - Number(sample.longitude)) * Math.PI / 180;
          const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
          return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
        };
        const previousCustomerDistance = customers.reduce((minimum, customer) => Math.min(minimum, nearestDistance(previous, customer)), Number.POSITIVE_INFINITY);
        const currentCustomerDistance = customers.reduce((minimum, customer) => Math.min(minimum, nearestDistance(current, customer)), Number.POSITIVE_INFINITY);
        const gapBelongsToStop = distanceBetweenSamplesM <= 50
          || previousCustomerDistance <= customerGeofenceM
          || currentCustomerDistance <= customerGeofenceM;
        // Converted gaps are already included in gpsAudit.stops by GpsAuditService.
        // Do not create a separate GPS_GAP investigation case for the same interval.
        if (gapBelongsToStop) continue;

        const minutes = Math.floor(gapSeconds / 60);
        const reference = coordinate ?? (Number.isFinite(Number(previous.latitude)) && Number.isFinite(Number(previous.longitude)) ? { latitude: Number(previous.latitude), longitude: Number(previous.longitude) } : null);
        const nearestCustomer = reference ? customers.map((customer) => ({
          code: customer.code,
          type: customer.type,
          name: customer.name,
          distanceM: Math.round(nearestDistance(reference, customer) * 10) / 10,
        })).filter((item) => Number.isFinite(item.distanceM)).sort((a, b) => a.distanceM - b.distanceM)[0] ?? null : null;
        candidates.push({
          subjectType: "GPS_GAP", subjectId,
          title: `Jeda GPS ${minutes} menit · ${String(track.name ?? track.id ?? "Track")}`,
          systemStatus: "GPS_GAP_OVER_300_SECONDS",
          systemReason: `Tidak ada sampel GPS selama ${Math.round(gapSeconds)} detik (${String(previous.timestamp)} sampai ${String(current.timestamp)}). Jarak titik sebelum dan sesudah jeda ${Math.round(distanceBetweenSamplesM)} meter; interval ini tidak berada dalam radius GPS Stop 50 meter maupun area pelanggan ${customerGeofenceM} meter. Ini indikasi kehilangan kontinuitas rekaman, bukan bukti otomatis GPS sengaja dimatikan.`,
          payload: { anomalyType: "GPS_GAP", severity: "HIGH", trackId: track.id ?? null, trackName: track.name ?? null, startTime: previous.timestamp, endTime: current.timestamp, gapSeconds: Math.round(gapSeconds), distanceBetweenSamplesM: Math.round(distanceBetweenSamplesM * 10) / 10, fromCoordinate: { latitude: previous.latitude, longitude: previous.longitude }, toCoordinate: { latitude: current.latitude, longitude: current.longitude }, coordinate, nearestCustomer },
        });
      }
      // Consecutive identical coordinates can indicate a frozen location provider.
      let repeated = 1;
      for (let index = 1; index < points.length; index += 1) {
        const a = points[index - 1], b = points[index];
        const same = Number(a.latitude) === Number(b.latitude) && Number(a.longitude) === Number(b.longitude);
        repeated = same ? repeated + 1 : 1;
        if (repeated === 4) {
          const subjectId = `${String(track.id ?? track.name ?? "TRACK")}:FROZEN:${String(b.sourceIndex ?? index)}`;
          candidates.push({
            subjectType: "GPS_FROZEN", subjectId,
            title: `Koordinat GPS berulang · ${String(track.name ?? track.id ?? "Track")}`,
            systemStatus: "GPS_POSSIBLE_FROZEN",
            systemReason: "Empat atau lebih sampel berurutan memiliki koordinat identik. Periksa kemungkinan GPS frozen atau kualitas sumber data.",
            payload: { anomalyType: "GPS_FROZEN", trackId: track.id ?? null, trackName: track.name ?? null, timestamp: b.timestamp, repeatedSamples: repeated, coordinate: { latitude: Number(b.latitude), longitude: Number(b.longitude) } },
          });
        }
      }
      for (let index = 1; index < points.length; index += 1) {
        const a = points[index - 1], b = points[index];
        const seconds = (Date.parse(String(b.timestamp ?? "")) - Date.parse(String(a.timestamp ?? ""))) / 1000;
        if (!Number.isFinite(seconds) || seconds <= 0) continue;
        const rad = (value: number) => value * Math.PI / 180;
        const dLat = rad(Number(b.latitude) - Number(a.latitude));
        const dLon = rad(Number(b.longitude) - Number(a.longitude));
        const lat1 = rad(Number(a.latitude)), lat2 = rad(Number(b.latitude));
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
        const distanceM = 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
        const speedMps = distanceM / seconds;
        if (Number.isFinite(speedMps) && speedMps > 45) {
          const subjectId = `${String(track.id ?? track.name ?? "TRACK")}:JUMP:${String(a.sourceIndex ?? index - 1)}-${String(b.sourceIndex ?? index)}`;
          candidates.push({
            subjectType: "GPS_JUMP", subjectId,
            title: `Perpindahan GPS tidak wajar · ${String(track.name ?? track.id ?? "Track")}`,
            systemStatus: "GPS_SPEED_ANOMALY",
            systemReason: `Dua sampel berurutan menunjukkan perpindahan sekitar ${Math.round(speedMps * 3.6)} km/jam. Periksa timestamp, akurasi, dan kemungkinan lonjakan koordinat; ini bukan bukti otomatis manipulasi.`,
            payload: { anomalyType: "GPS_JUMP", trackId: track.id ?? null, trackName: track.name ?? null, startTime: a.timestamp, endTime: b.timestamp, distanceMeters: Math.round(distanceM), speedKmh: Math.round(speedMps * 3.6), fromCoordinate: { latitude: Number(a.latitude), longitude: Number(a.longitude) }, toCoordinate: { latitude: Number(b.latitude), longitude: Number(b.longitude) }, coordinate: { latitude: Number(b.latitude), longitude: Number(b.longitude) } },
          });
        }
      }
      for (const point of points) {
        if (Number(point.horizontalAccuracyM) > 100) {
          const subjectId = `${String(track.id ?? track.name ?? "TRACK")}:LOW_ACCURACY:${String(point.sourceIndex ?? "POINT")}`;
          candidates.push({
            subjectType: "GPS_ACCURACY", subjectId,
            title: `Akurasi GPS rendah · ${String(track.name ?? track.id ?? "Track")}`,
            systemStatus: "GPS_ACCURACY_OVER_100M",
            systemReason: `Sumber melaporkan horizontal accuracy ${Math.round(Number(point.horizontalAccuracyM))} meter. Periksa apakah titik ini layak digunakan sebagai bukti lokasi.`,
            payload: { anomalyType: "GPS_ACCURACY", trackId: track.id ?? null, trackName: track.name ?? null, timestamp: point.timestamp, accuracyMeters: Number(point.horizontalAccuracyM), coordinate: { latitude: Number(point.latitude), longitude: Number(point.longitude) } },
          });
        }
        if (point.mockLocation !== true) continue;
        const subjectId = `${String(track.id ?? track.name ?? "TRACK")}:MOCK:${String(point.sourceIndex ?? "POINT")}`;
        candidates.push({
          subjectType: "GPS_MOCK", subjectId,
          title: `Titik mock location · ${String(track.name ?? track.id ?? "Track")}`,
          systemStatus: "GPS_MOCK_LOCATION_FLAGGED",
          systemReason: "Sumber GPS menandai titik ini sebagai mock location. Verifikasi sumber perangkat dan konteks sebelum menyimpulkan manipulasi.",
          payload: { anomalyType: "GPS_MOCK", trackId: track.id ?? null, trackName: track.name ?? null, timestamp: point.timestamp, coordinate: { latitude: Number(point.latitude), longitude: Number(point.longitude) }, sourceDevice: point.sourceDevice ?? null },
        });
      }
    }
    for (const stop of stops) {
      const classification = String(stop.locationClassification ?? "");
      if (classification === "FACTORY") continue;
      const timeExceeded = String(stop.stopCompliance ?? "") === "TIME_EXCEEDED";
      const outside = classification === "OUTSIDE_CUSTOMER_AREA";
      // Compliant customer stops (including clusters within their additive
      // allowance) are valid by default and must not enter the investigation queue.
      if (!outside && !timeExceeded) continue;
      const status = timeExceeded ? "TIME_EXCEEDED" : "OUTSIDE_ZONE";
      const title = `${String(stop.stopId ?? "GPS Stop")} · ${String(stop.locationLabel ?? classification)}`;
      const breakdown = Array.isArray(stop.durationBreakdown) ? stop.durationBreakdown : [];
      const allowanceDetail = breakdown.length
        ? ` Rincian batas: ${breakdown.map((item: any) => `${String(item.customerCode)} (${String(item.category)} ${Number(item.allowedMinutes)} menit)`).join(" + ")} = ${Number(stop.allowedDurationMinutes ?? 0)} menit.`
        : "";
      const reasons = [
        outside ? "GPS stop berada di luar geofence pelanggan 50 meter; ini temuan untuk investigasi manual." : null,
        timeExceeded ? `Durasi berhenti ${String(stop.durationDisplay ?? "")} melebihi batas akumulasi ${Number(stop.allowedDurationMinutes ?? 0)} menit.${allowanceDetail} Periksa konteks aktivitas sebelum menetapkan pelanggaran.` : null,
        ...(Array.isArray(stop.warnings) ? stop.warnings.map((item: unknown) => String(item)) : []),
      ].filter(Boolean);
      candidates.push({
        subjectType: "GPS_STOP", subjectId: String(stop.stopId), title, systemStatus: status,
        systemReason: reasons.join(" "), payload: { stop, scopeCompatibility: finalAudit?.scopeCompatibility ?? null },
      });
    }

    // Short-visit candidates are deliberately excluded from investigations:
    // brief stationary activity is noisy and is not a standalone violation.

    for (const video of videos) {
      const videoId = String(video.videoId ?? "");
      if (!videoId) continue;
      const status = String(video.finalStatus ?? "REVIEW").toUpperCase();
      const simulated = video.visualChecks?.poster?.status === "SIMULATED"
        || video.visualChecks?.human?.status === "SIMULATED"
        || video.visualChecks?.shop?.status === "SIMULATED"
        || finalAudit?.mode === "SIMULATION";
      if (status === "VALID" && !simulated && scopeCanLink) continue;
      // Mock runs are simulations, not operational review cases. Keep scope mismatches visible,
      // but do not flood the human Review Queue with one simulated case per video.
      if (simulated && scopeCanLink) continue;
      const reason = [
        String(video.finalReason ?? video.locationCheck?.reason ?? "Bukti video memerlukan pemeriksaan manusia."),
        simulated ? "Mock Reviewer bersifat simulasi dan tidak memeriksa isi gambar secara independen." : null,
        !scopeCanLink ? String(finalAudit?.scopeCompatibility?.reason ?? "Kecocokan scope GPS/video belum terverifikasi.") : null,
      ].filter(Boolean).join(" ");
      candidates.push({
        subjectType: "VIDEO", subjectId: videoId,
        title: `${videoId} · ${String(video.filename ?? "Video evidence")}`,
        systemStatus: !scopeCanLink ? "REVIEW_SCOPE_MISMATCH" : simulated ? "SIMULATED_REVIEW" : status,
        systemReason: reason,
        payload: { video, videoBatchId: finalAudit?.source?.videoBatchId ?? null, scopeCompatibility: finalAudit?.scopeCompatibility ?? null },
      });
    }

    // Every customer without a valid video-backed visit becomes an explicit visit finding.
    // A supervisor can confirm a violation or excuse the non-visit (for example, a closed access road).
    const customers = Array.isArray(gpsAudit?.customers) ? gpsAudit.customers as Record<string, any>[] : [];
    // A customer is considered video-linked based on the CURRENT effective relation,
    // not the original AI match and not the video's validity decision. An INVALID video
    // can still prove that a visit video is attached to that customer; video validity
    // remains a separate audit dimension.
    const validVisitedKeys = new Set(videos
      .filter((video) => String(video.customerMatch?.status ?? "").toUpperCase() === "PASS" && String(video.customerMatch?.customerCode ?? "").trim() && String(video.customerMatch?.customerType ?? "").trim())
      .map((video) => `${String(video.customerMatch?.customerCode ?? "").trim()}::${String(video.customerMatch?.customerType ?? "").trim()}`));
    const customerGeofenceM = Number(gpsAudit?.parameters?.customerGeofenceM ?? 50);
    const hasVerifiedScope = scopeCanLink && Number.isFinite(customerGeofenceM) && customerGeofenceM > 0;
    for (const customer of customers) {
      const code = String(customer.code ?? "").trim();
      const type = String(customer.type ?? "").trim();
      if (!code || !type || validVisitedKeys.has(`${code}::${type}`)) continue;
      const subjectId = `${code}:${type}`;
      const customerCoordinate = { latitude: Number(customer.latitude), longitude: Number(customer.longitude) };
      const hasCustomerCoordinate = Number.isFinite(customerCoordinate.latitude) && Number.isFinite(customerCoordinate.longitude);
      // Distinguish a truly absent field video from a video that exists nearby
      // but has not been linked/validated by AI. Only the former is auto-decided.
      const nearbyVideos = hasVerifiedScope && hasCustomerCoordinate
        ? videos.filter((video) => {
            const coordinate = video.coordinate;
            if (!coordinate || !Number.isFinite(Number(coordinate.latitude)) || !Number.isFinite(Number(coordinate.longitude))) return false;
            return gpsDistanceMeters(customerCoordinate, coordinate) <= customerGeofenceM;
          })
        : [];
      const noVideoWithinRadius = hasVerifiedScope && hasCustomerCoordinate && nearbyVideos.length === 0;
      candidates.push({
        subjectType: "CUSTOMER_VISIT",
        subjectId,
        title: noVideoWithinRadius
          ? `Tidak ada video kunjungan · ${code}${type} · ${String(customer.name ?? "Pelanggan")}`
          : `Tidak ditemukan video kunjungan valid · ${code}${type} · ${String(customer.name ?? "Pelanggan")}`,
        systemStatus: noVideoWithinRadius ? "NO_VIDEO_WITHIN_RADIUS" : "NO_VALID_VIDEO",
        systemReason: noVideoWithinRadius
          ? `Tidak ditemukan satu pun video evidence dalam radius ${customerGeofenceM} meter dari titik pelanggan. Temuan otomatis diputuskan INVALID karena tidak ada video kunjungan.`
          : "Sistem tidak menemukan video yang berstatus VALID dan terhubung dengan pelanggan ini. Karena video mungkin tersedia di sekitar titik pelanggan, pemeriksaan manual tetap diperlukan.",
        payload: {
          customer: { code, type, name: String(customer.name ?? ""), latitude: customerCoordinate.latitude, longitude: customerCoordinate.longitude },
          finding: noVideoWithinRadius ? "NO_VIDEO_WITHIN_RADIUS" : "NO_VALID_VIDEO",
          noVideoWithinRadius,
          customerGeofenceM,
          nearbyVideoIds: nearbyVideos.map((video) => String(video.videoId ?? "")).filter(Boolean),
          evidenceVideoId: null,
        },
        ...(noVideoWithinRadius ? { autoDecision: true } : {}),
      } as any);
    }

    // A single audit/source pair may appear from several detection signals. Keep one case
    // per subject so multiple findings are consolidated into one investigation record.
    const uniqueCandidates = [...new Map(candidates.map((item) => [`${item.subjectType}:${item.subjectId}`, item])).values()];
    const pool = this.getPool();
    for (const item of uniqueCandidates) {
      const caseId = `CASE-${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
      const serializedPayload = JSON.stringify(item.payload);
      // Fingerprint only the material system finding, not the full evidence payload.
      // Payloads can be re-serialized or enriched during reload/sync without changing
      // the underlying finding; that must never erase a supervisor decision.
      // A wording/reason refresh is not a material system change. In particular,
      // manual overrides can affect derived reason text; that must never reopen a
      // human-decided case. Reopen only when the system status itself changes.
      const fingerprint = createHash("sha256").update(`${item.subjectType}\n${item.subjectId}\n${item.systemStatus}`).digest("hex");
      const previousResult = await pool.query(
        `SELECT case_id, source_fingerprint, human_decision, is_active FROM audit_review_cases WHERE audit_id = $1 AND subject_type = $2 AND subject_id = $3`,
        [auditId, item.subjectType, item.subjectId],
      );
      const previousCase = previousResult.rows[0] as { case_id: string; source_fingerprint: string; human_decision: string | null; is_active: boolean } | undefined;
      const sourceChanged = Boolean(previousCase && previousCase.source_fingerprint !== fingerprint);
      const wasInactive = Boolean(previousCase && !previousCase.is_active);
      const upsert = await pool.query(
        `INSERT INTO audit_review_cases (case_id, audit_id, subject_type, subject_id, title, system_status, system_reason, payload, source_fingerprint, is_active, inactive_at, review_status, human_decision, reason_code, notes, decided_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,TRUE,NULL,
           CASE WHEN $10::boolean THEN 'DECIDED' ELSE 'OPEN' END,
           CASE WHEN $10::boolean THEN 'CONFIRMED_VIOLATION' ELSE NULL END,
           CASE WHEN $10::boolean THEN 'INSUFFICIENT_EVIDENCE' ELSE NULL END,
           CASE WHEN $10::boolean THEN 'Tidak ada video kunjungan.' ELSE NULL END,
           CASE WHEN $10::boolean THEN NOW() ELSE NULL END)
         ON CONFLICT (audit_id, subject_type, subject_id) DO UPDATE SET
           title = EXCLUDED.title, system_status = EXCLUDED.system_status,
           system_reason = EXCLUDED.system_reason, payload = EXCLUDED.payload,
           review_status = CASE
             WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint AND $10::boolean THEN 'DECIDED'
             WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN 'OPEN'
             WHEN $10::boolean AND audit_review_cases.review_status = 'OPEN' AND audit_review_cases.human_decision IS NULL THEN 'DECIDED'
             ELSE audit_review_cases.review_status END,
           human_decision = CASE
             WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint AND $10::boolean THEN 'CONFIRMED_VIOLATION'
             WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN NULL
             WHEN $10::boolean AND audit_review_cases.review_status = 'OPEN' AND audit_review_cases.human_decision IS NULL THEN 'CONFIRMED_VIOLATION'
             ELSE audit_review_cases.human_decision END,
           reason_code = CASE
             WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint AND $10::boolean THEN 'INSUFFICIENT_EVIDENCE'
             WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN NULL
             WHEN $10::boolean AND audit_review_cases.review_status = 'OPEN' AND audit_review_cases.human_decision IS NULL THEN 'INSUFFICIENT_EVIDENCE'
             ELSE audit_review_cases.reason_code END,
           notes = CASE
             WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint AND $10::boolean THEN 'Tidak ada video kunjungan.'
             WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN NULL
             WHEN $10::boolean AND audit_review_cases.review_status = 'OPEN' AND audit_review_cases.human_decision IS NULL THEN 'Tidak ada video kunjungan.'
             ELSE audit_review_cases.notes END,
           decided_at = CASE
             WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint AND $10::boolean THEN NOW()
             WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN NULL
             WHEN $10::boolean AND audit_review_cases.review_status = 'OPEN' AND audit_review_cases.human_decision IS NULL THEN NOW()
             ELSE audit_review_cases.decided_at END,
           manual_overrides = CASE WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN '{}'::jsonb ELSE audit_review_cases.manual_overrides END,
           manual_override_notes = CASE WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN NULL ELSE audit_review_cases.manual_override_notes END,
           reviewer_user_id = CASE WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN NULL ELSE audit_review_cases.reviewer_user_id END,
           reviewer_name = CASE WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN NULL ELSE audit_review_cases.reviewer_name END,
           reviewer_role = CASE WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN NULL ELSE audit_review_cases.reviewer_role END,
           source_fingerprint = EXCLUDED.source_fingerprint,
           is_active = CASE WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN TRUE ELSE audit_review_cases.is_active END,
           inactive_at = CASE WHEN audit_review_cases.source_fingerprint IS DISTINCT FROM EXCLUDED.source_fingerprint THEN NULL ELSE audit_review_cases.inactive_at END,
           updated_at = NOW()
         RETURNING case_id, (xmax = 0) AS inserted`,
        [caseId, auditId, item.subjectType, item.subjectId, item.title, item.systemStatus, item.systemReason, serializedPayload, fingerprint, Boolean((item as any).autoDecision)],
      );
      const savedCaseId = String(upsert.rows[0].case_id);
      if (upsert.rows[0]?.inserted) {
        await pool.query(
          `INSERT INTO audit_review_case_events (case_id, actor_name, actor_role, action, new_decision, details)
           VALUES ($1, 'System', 'SYSTEM', 'CASE_CREATED', $2, $3::jsonb)`,
          [savedCaseId, item.systemStatus, JSON.stringify({ subjectType: item.subjectType, subjectId: item.subjectId })],
        );
        if ((item as any).autoDecision) {
          await pool.query(
            `INSERT INTO audit_review_case_events (case_id, actor_name, actor_role, action, new_decision, reason_code, notes, details)
             VALUES ($1, 'System', 'SYSTEM', 'AUTO_DECISION_NO_VIDEO', 'CONFIRMED_VIOLATION', 'INSUFFICIENT_EVIDENCE', 'Tidak ada video kunjungan.', $2::jsonb)`,
            [savedCaseId, JSON.stringify({ result: 'INVALID', evidenceVideoId: null, customerGeofenceM: (item.payload as any).customerGeofenceM })],
          );
        }
      } else if (sourceChanged || wasInactive) {
        await pool.query(
          `INSERT INTO audit_review_case_events (case_id, actor_name, actor_role, action, previous_decision, details)
           VALUES ($1, 'System', 'SYSTEM', $2, $3, $4::jsonb)`,
          [savedCaseId, sourceChanged ? "SYSTEM_FINDING_CHANGED" : "CASE_REACTIVATED", previousCase?.human_decision ?? null, JSON.stringify({ previousSystemFingerprint: previousCase?.source_fingerprint ?? null, currentSystemStatus: item.systemStatus, reactivated: wasInactive, note: sourceChanged ? "Keputusan manual dibuka kembali karena sumber temuan berubah." : "Kasus muncul kembali pada sinkronisasi audit terbaru." })],
        );
      }
    }

    const currentTypes = uniqueCandidates.map((item) => item.subjectType);
    const currentIds = uniqueCandidates.map((item) => item.subjectId);
    const superseded = await pool.query(
      `UPDATE audit_review_cases c SET is_active = FALSE, inactive_at = NOW(), updated_at = NOW()
       WHERE c.audit_id = $1 AND c.is_active = TRUE
         AND ((c.subject_type IN ('GPS_STOP','SHORT_VISIT','GPS_GAP','GPS_FROZEN','GPS_MOCK','GPS_JUMP','GPS_ACCURACY') AND $4::boolean = TRUE)
           OR (c.subject_type = 'VIDEO' AND $5::boolean = TRUE)
           OR (c.subject_type = 'CUSTOMER_VISIT' AND $5::boolean = TRUE))
         AND NOT EXISTS (
           SELECT 1 FROM unnest($2::text[], $3::text[]) AS current_case(subject_type, subject_id)
           WHERE current_case.subject_type = c.subject_type AND current_case.subject_id = c.subject_id
         )
       RETURNING case_id, subject_type, subject_id, human_decision`,
      [auditId, currentTypes, currentIds, gpsArtifactAvailable, videoResultsAvailable],
    );
    for (const stale of superseded.rows) {
      await pool.query(
        `INSERT INTO audit_review_case_events (case_id, actor_name, actor_role, action, previous_decision, details)
         VALUES ($1, 'System', 'SYSTEM', 'CASE_SUPERSEDED', $2, $3::jsonb)`,
        [stale.case_id, stale.human_decision, JSON.stringify({ subjectType: stale.subject_type, subjectId: stale.subject_id, note: "Temuan tidak lagi muncul pada sinkronisasi hasil audit terbaru; kasus diarsipkan, bukan dihapus." })],
      );
    }
    await this.addEvent(auditId, "REVIEW_CASES_SYNCED", `${uniqueCandidates.length} kasus aktif disiapkan untuk Human Review.`, { caseCount: uniqueCandidates.length, archivedCount: superseded.rowCount ?? 0 });
  }

  async listReviewCases(options: { status?: string; category?: string; search?: string; auditId?: string; includeInactive?: boolean; limit?: number; offset?: number } = {}) {
    await this.ensureSchema();
    const requestedLimit = Number(options.limit ?? 100);
    const requestedOffset = Number(options.offset ?? 0);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(200, Math.floor(requestedLimit))) : 100;
    const offset = Number.isFinite(requestedOffset) ? Math.max(0, Math.floor(requestedOffset)) : 0;
    const status = options.status?.trim() || null;
    const category = options.category?.trim() || null;
    const search = options.search?.trim() ? `%${options.search.trim()}%` : null;
    const auditId = options.auditId?.trim() || null;
    const includeInactive = options.includeInactive === true;
    const result = await this.getPool().query(
      `SELECT c.*, r.len_id, r.sales_name, r.audit_date,
         CASE
           WHEN c.subject_type = 'SHORT_VISIT' THEN 'SHORT_VISIT'
           WHEN c.subject_type = 'CUSTOMER_VISIT' THEN 'VISIT'
           WHEN c.subject_type = 'VIDEO' AND c.system_status = 'REVIEW_SCOPE_MISMATCH' THEN 'SCOPE'
           WHEN c.subject_type = 'VIDEO' THEN 'VIDEO'
           ELSE 'GPS'
         END AS review_category
       FROM audit_review_cases c JOIN audit_runs r ON r.audit_id = c.audit_id
       WHERE ($1::text IS NULL OR c.review_status = $1 OR c.human_decision = $1)
         AND ($2::text IS NULL OR c.audit_id = $2)
         AND ($3::text IS NULL OR c.case_id ILIKE $3 OR c.title ILIKE $3 OR c.subject_id ILIKE $3 OR c.system_status ILIKE $3 OR COALESCE(r.len_id,'') ILIKE $3 OR COALESCE(r.sales_name,'') ILIKE $3)
         AND ($4::text IS NULL OR CASE
           WHEN c.subject_type = 'SHORT_VISIT' THEN 'SHORT_VISIT'
           WHEN c.subject_type = 'CUSTOMER_VISIT' THEN 'VISIT'
           WHEN c.subject_type = 'VIDEO' AND c.system_status = 'REVIEW_SCOPE_MISMATCH' THEN 'SCOPE'
           WHEN c.subject_type = 'VIDEO' THEN 'VIDEO'
           ELSE 'GPS' END = $4)
         AND ($5::boolean = TRUE OR c.is_active = TRUE)
       ORDER BY c.is_active DESC, CASE c.review_status WHEN 'OPEN' THEN 0 WHEN 'NEEDS_EVIDENCE' THEN 1 ELSE 2 END, c.updated_at DESC
       LIMIT $6 OFFSET $7`,
      [status, auditId, search, category, includeInactive, limit, offset],
    );
    return result.rows.map((row) => this.toReviewCase(row));
  }

  async getReviewQueueSummary(options: { search?: string; auditId?: string; includeInactive?: boolean } = {}) {
    await this.ensureSchema();
    const search = options.search?.trim() ? `%${options.search.trim()}%` : null;
    const auditId = options.auditId?.trim() || null;
    const includeInactive = options.includeInactive === true;
    const result = await this.getPool().query(
      `WITH filtered AS (
         SELECT c.review_status,
           CASE
             WHEN c.subject_type = 'SHORT_VISIT' THEN 'SHORT_VISIT'
             WHEN c.subject_type = 'CUSTOMER_VISIT' THEN 'VISIT'
             WHEN c.subject_type = 'VIDEO' AND c.system_status = 'REVIEW_SCOPE_MISMATCH' THEN 'SCOPE'
             WHEN c.subject_type = 'VIDEO' THEN 'VIDEO'
             ELSE 'GPS'
           END AS category
         FROM audit_review_cases c JOIN audit_runs r ON r.audit_id = c.audit_id
         WHERE ($1::text IS NULL OR c.audit_id = $1)
           AND ($2::text IS NULL OR c.case_id ILIKE $2 OR c.title ILIKE $2 OR c.subject_id ILIKE $2 OR c.system_status ILIKE $2 OR COALESCE(r.len_id,'') ILIKE $2 OR COALESCE(r.sales_name,'') ILIKE $2)
           AND ($3::boolean = TRUE OR c.is_active = TRUE)
       )
       SELECT category, review_status, COUNT(*)::int AS count FROM filtered GROUP BY category, review_status
       ORDER BY category, review_status`,
      [auditId, search, includeInactive],
    );
    const byCategory: Record<string, number> = { GPS: 0, VIDEO: 0, VISIT: 0, SHORT_VISIT: 0, SCOPE: 0 };
    const byStatus: Record<string, number> = { OPEN: 0, NEEDS_EVIDENCE: 0, DECIDED: 0 };
    let total = 0;
    for (const row of result.rows) {
      const category = String(row.category);
      const status = String(row.review_status);
      const count = Number(row.count);
      byCategory[category] = (byCategory[category] ?? 0) + count;
      byStatus[status] = (byStatus[status] ?? 0) + count;
      total += count;
    }
    return { total, byCategory, byStatus, includeInactive };
  }

  async getReviewCase(caseId: string) {
    await this.ensureSchema();
    const result = await this.getPool().query(
      `SELECT c.*, r.len_id, r.sales_name, r.audit_date,
         CASE
           WHEN c.subject_type = 'SHORT_VISIT' THEN 'SHORT_VISIT'
           WHEN c.subject_type = 'CUSTOMER_VISIT' THEN 'VISIT'
           WHEN c.subject_type = 'VIDEO' AND c.system_status = 'REVIEW_SCOPE_MISMATCH' THEN 'SCOPE'
           WHEN c.subject_type = 'VIDEO' THEN 'VIDEO'
           ELSE 'GPS'
         END AS review_category
       FROM audit_review_cases c JOIN audit_runs r ON r.audit_id = c.audit_id WHERE c.case_id = $1`,
      [caseId],
    );
    if (!result.rows[0]) throw new NotFoundException("Kasus review tidak ditemukan.");
    const events = await this.listReviewCaseEvents(caseId);
    return { ...this.toReviewCase(result.rows[0]), events };
  }

  async listReviewCaseEvents(caseId: string) {
    await this.ensureSchema();
    const exists = await this.getPool().query("SELECT 1 FROM audit_review_cases WHERE case_id = $1", [caseId]);
    if (!exists.rows[0]) throw new NotFoundException("Kasus review tidak ditemukan.");
    const result = await this.getPool().query(
      `SELECT id, actor_user_id, actor_name, actor_role, action, previous_decision, new_decision, reason_code, notes, details, created_at
       FROM audit_review_case_events WHERE case_id = $1 ORDER BY created_at DESC`, [caseId]);
    return result.rows.map((row) => ({
      id: Number(row.id), actorUserId: row.actor_user_id, actorName: row.actor_name, actorRole: row.actor_role,
      action: row.action, previousDecision: row.previous_decision, newDecision: row.new_decision,
      reasonCode: row.reason_code, notes: row.notes, details: row.details, createdAt: row.created_at,
    }));
  }

  async decideReviewCase(caseId: string, actor: { userId: string; fullName: string; role: string }, input: { decision: string; reasonCode: string; notes: string; evidenceVideoId?: string | null }) {
    await this.ensureSchema();
    const allowedDecisions = ["CONFIRMED_VIOLATION", "EXCUSED", "DISMISSED", "NEEDS_EVIDENCE", "IGNORED"];
    const allowedReasons = ["STORE_CLOSED", "SUPERVISOR_INSTRUCTION", "EMERGENCY", "GPS_INACCURACY", "FIELD_CONDITION", "FALSE_POSITIVE", "INSUFFICIENT_EVIDENCE", "WRONG_UPLOAD", "NOT_VISIT_VIDEO", "OTHER"];
    if (!allowedDecisions.includes(input.decision)) throw new BadRequestException("Keputusan manual tidak valid.");
    if (!allowedReasons.includes(input.reasonCode)) throw new BadRequestException("Alasan keputusan tidak valid.");
    const notes = String(input.notes ?? "").trim();
    const pool = this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const currentResult = await client.query("SELECT * FROM audit_review_cases WHERE case_id = $1 FOR UPDATE", [caseId]);
      const current = currentResult.rows[0];
      if (!current) throw new NotFoundException("Kasus review tidak ditemukan.");
      const auditState = await client.query("SELECT status FROM audit_runs WHERE audit_id = $1", [current.audit_id]);
      if (auditState.rows[0]?.status === "FINALIZED") throw new BadRequestException("Audit sudah diterbitkan dan dikunci. Keputusan tidak dapat diubah.");
      if (current.is_active === false && current.review_status !== "DECIDED") throw new BadRequestException("Kasus ini sudah diarsipkan karena tidak lagi muncul pada hasil audit terbaru.");
      if (input.decision === "IGNORED" && current.subject_type !== "VIDEO") {
        throw new BadRequestException("Hanya temuan video yang dapat diabaikan dari laporan audit.");
      }
      if (current.subject_type === "VIDEO" && current.system_status === "REVIEW_SCOPE_MISMATCH" && input.decision !== "IGNORED") {
        throw new BadRequestException("Kasus ini merupakan masalah kecocokan data GPS/video. Perbaiki sumber audit atau abaikan video yang salah upload.");
      }
      if (current.subject_type === "CUSTOMER_VISIT" && ["DISMISSED", "EXCUSED"].includes(input.decision) && input.reasonCode === "FIELD_CONDITION" && !input.evidenceVideoId) {
        throw new BadRequestException("Untuk mengecualikan pelanggan karena kondisi akses lapangan, lampirkan video bukti terlebih dahulu.");
      }
      if (input.evidenceVideoId) {
        const finalAudit = await this.readArtifact(current.audit_id, "final-audit") as Record<string, any>;
        const evidenceExists = Array.isArray(finalAudit?.videos) && finalAudit.videos.some((video: Record<string, any>) => String(video.videoId) === String(input.evidenceVideoId));
        if (!evidenceExists) throw new BadRequestException("Video bukti tidak ditemukan pada audit yang sedang diperiksa.");
      }
      const previousDecision = current.human_decision as string | null;
      const reviewStatus = input.decision === "NEEDS_EVIDENCE" ? "NEEDS_EVIDENCE" : "DECIDED";
      const humanDecision = input.decision === "NEEDS_EVIDENCE" ? null : input.decision;
      const ignored = input.decision === "IGNORED";
      await client.query(
        `UPDATE audit_review_cases SET review_status = $2, human_decision = $3, reason_code = $4, notes = $5,
         reviewer_user_id = $6, reviewer_name = $7, reviewer_role = $8, decided_at = NOW(),
         is_active = CASE WHEN $9 THEN FALSE ELSE TRUE END, inactive_at = CASE WHEN $9 THEN NOW() ELSE NULL END,
         manual_overrides = CASE WHEN $10::text IS NULL THEN manual_overrides ELSE COALESCE(manual_overrides, '{}'::jsonb) || jsonb_build_object('evidenceVideoId', $10::text) END,
         updated_at = NOW() WHERE case_id = $1`,
        [caseId, reviewStatus, humanDecision, input.reasonCode, notes, actor.userId, actor.fullName, actor.role, ignored, input.evidenceVideoId ?? null],
      );
      await client.query(
        `INSERT INTO audit_review_case_events (case_id, actor_user_id, actor_name, actor_role, action, previous_decision, new_decision, reason_code, notes, details)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [caseId, actor.userId, actor.fullName, actor.role, input.decision === "NEEDS_EVIDENCE" ? "EVIDENCE_REQUESTED" : ignored ? "FINDING_IGNORED" : "DECISION_RECORDED", previousDecision, input.decision, input.reasonCode, notes, JSON.stringify({ reviewStatus, excludedFromAudit: ignored, evidenceVideoId: input.evidenceVideoId ?? null })],
      );
      await client.query(
        `INSERT INTO audit_events (audit_id, event_type, message, details)
         VALUES ($1, 'HUMAN_REVIEW_DECISION', $2, $3::jsonb)`,
        [current.audit_id, `Keputusan Human Review ${input.decision} oleh ${actor.fullName}.`, JSON.stringify({ caseId, actorUserId: actor.userId, actorRole: actor.role, reasonCode: input.reasonCode, evidenceVideoId: input.evidenceVideoId ?? null })],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return this.getReviewCase(caseId);
  }


  async saveReviewCaseCustomerLink(caseId: string, actor: { userId: string; fullName: string; role: string }, input: { manualCustomerMatch: { customerCode: string; customerType: string; customerName: string } | null; notes: string }) {
    await this.ensureSchema();
    const pool = this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("SELECT * FROM audit_review_cases WHERE case_id = $1 FOR UPDATE", [caseId]);
      const current = result.rows[0];
      if (!current) throw new NotFoundException("Kasus investigasi tidak ditemukan.");
      const auditState = await client.query("SELECT status FROM audit_runs WHERE audit_id = $1", [current.audit_id]);
      if (auditState.rows[0]?.status === "FINALIZED") throw new BadRequestException("Audit sudah diterbitkan dan dikunci. Relasi pelanggan tidak dapat diubah.");
      if (current.is_active === false && current.review_status !== "DECIDED") throw new BadRequestException("Kasus arsip tidak dapat diubah.");
      if (!["GPS_STOP", "GPS_GAP"].includes(String(current.subject_type))) {
        throw new BadRequestException("Relasi pelanggan manual hanya tersedia untuk GPS Stop dan GPS Gap.");
      }
      const manualCustomerMatch = input.manualCustomerMatch?.customerCode
        ? {
            customerCode: String(input.manualCustomerMatch.customerCode).trim(),
            customerType: String(input.manualCustomerMatch.customerType ?? "").trim(),
            customerName: String(input.manualCustomerMatch.customerName ?? "").trim(),
          }
        : null;
      const merged = { ...(current.manual_overrides ?? {}), manualCustomerMatch, manualCustomerMatchReviewed: true };
      const notes = String(input.notes ?? "").trim();
      await client.query(
        `UPDATE audit_review_cases SET manual_overrides = $2::jsonb, manual_override_notes = $3, updated_at = NOW() WHERE case_id = $1`,
        [caseId, JSON.stringify(merged), notes || current.manual_override_notes || null],
      );
      await client.query(
        `INSERT INTO audit_review_case_events (case_id, actor_user_id, actor_name, actor_role, action, notes, details)
         VALUES ($1,$2,$3,$4,'MANUAL_CUSTOMER_LINK',$5,$6::jsonb)`,
        [caseId, actor.userId, actor.fullName, actor.role, notes || null, JSON.stringify({ manualCustomerMatch, reviewed: true })],
      );
      await client.query(
        `INSERT INTO audit_events (audit_id, event_type, message, details) VALUES ($1,'MANUAL_CUSTOMER_LINK',$2,$3::jsonb)`,
        [current.audit_id, `Relasi pelanggan temuan GPS diperbarui oleh ${actor.fullName}.`, JSON.stringify({ caseId, subjectType: current.subject_type, subjectId: current.subject_id, manualCustomerMatch, notes })],
      );
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
    return this.getReviewCase(caseId);
  }

  async saveReviewCaseOverrides(caseId: string, actor: { userId: string; fullName: string; role: string }, input: { overrides: Record<string, string>; manualCustomerMatch?: { customerCode: string; customerType: string; customerName: string } | null; notes: string }) {
    await this.ensureSchema();
    const allowedKeys = new Set(["poster", "human", "shop", "customerMatch", "decision"]);
    const allowedValues = new Set(["PASS", "FAIL", "VALID", "INVALID"]);
    const entries = Object.entries(input.overrides ?? {});
    if (!entries.length || entries.some(([key, value]) => !allowedKeys.has(key) || !allowedValues.has(String(value))) || !["VALID", "INVALID"].includes(String(input.overrides?.decision ?? ""))) {
      throw new BadRequestException("Koreksi manual berisi kriteria atau status yang tidak valid.");
    }
    const notes = String(input.notes ?? "").trim();
    const pool = this.getPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("SELECT * FROM audit_review_cases WHERE case_id = $1 FOR UPDATE", [caseId]);
      const current = result.rows[0];
      if (!current) throw new NotFoundException("Kasus investigasi tidak ditemukan.");
      const auditState = await client.query("SELECT status FROM audit_runs WHERE audit_id = $1", [current.audit_id]);
      if (auditState.rows[0]?.status === "FINALIZED") throw new BadRequestException("Audit sudah diterbitkan dan dikunci. Keputusan tidak dapat diubah.");
      if (current.is_active === false && current.review_status !== "DECIDED") throw new BadRequestException("Kasus arsip hasil sinkronisasi tidak dapat dikoreksi.");
      if (current.subject_type !== "VIDEO") throw new BadRequestException("Koreksi hanya tersedia untuk Poster, Human, Shop, dan Customer Match pada kasus video.");
      if (current.system_status === "REVIEW_SCOPE_MISMATCH") throw new BadRequestException("Scope mismatch harus diperbaiki dari sumber data dan tidak dapat di-override.");
      const manualCustomerMatch = input.manualCustomerMatch && input.manualCustomerMatch.customerCode
        ? {
            customerCode: String(input.manualCustomerMatch.customerCode).trim(),
            customerType: String(input.manualCustomerMatch.customerType ?? "").trim(),
            customerName: String(input.manualCustomerMatch.customerName ?? "").trim(),
          }
        : null;
      const merged = { ...(current.manual_overrides ?? {}), ...input.overrides, manualCustomerMatch };
      const nextReviewStatus = "DECIDED";
      await client.query(`UPDATE audit_review_cases SET manual_overrides = $2::jsonb, manual_override_notes = $3,
        review_status = $7, human_decision = $8, is_active = FALSE, inactive_at = NOW(),
        reason_code = 'MANUAL_CORRECTION', notes = $3,
        reviewer_user_id = $4, reviewer_name = $5, reviewer_role = $6, decided_at = NOW(), updated_at = NOW() WHERE case_id = $1`,
        [caseId, JSON.stringify(merged), notes, actor.userId, actor.fullName, actor.role, nextReviewStatus, merged.decision]);
      // Once a linked video has been manually investigated, the customer visit is
      // considered evidenced regardless of whether the video itself is VALID or INVALID.
      // Video validity and physical visit occurrence are separate audit dimensions.
      const sourceVideoMatch = current.payload?.video?.customerMatch ?? {};
      const effectiveCustomerCode = manualCustomerMatch?.customerCode || (String(merged.customerMatch ?? sourceVideoMatch.status ?? "").toUpperCase() === "PASS" ? String(sourceVideoMatch.customerCode ?? "") : "");
      const effectiveCustomerType = manualCustomerMatch?.customerType || (String(merged.customerMatch ?? sourceVideoMatch.status ?? "").toUpperCase() === "PASS" ? String(sourceVideoMatch.customerType ?? "") : "");
      if (["VALID", "INVALID"].includes(String(merged.decision)) && effectiveCustomerCode && effectiveCustomerType) {
        const visitSubjectId = `${effectiveCustomerCode}:${effectiveCustomerType}`;
        const visitCaseResult = await client.query(
          `UPDATE audit_review_cases SET review_status = 'DECIDED', human_decision = 'DISMISSED', reason_code = 'MANUAL_CORRECTION',
             notes = 'Kunjungan dikonfirmasi memiliki video terhubung yang sudah diinvestigasi; status validitas video dicatat terpisah.', is_active = FALSE, inactive_at = NOW(),
             reviewer_user_id = $2, reviewer_name = $3, reviewer_role = $4, decided_at = NOW(), updated_at = NOW()
           WHERE audit_id = $1 AND subject_type = 'CUSTOMER_VISIT' AND subject_id = $5 AND is_active = TRUE RETURNING case_id`,
          [current.audit_id, actor.userId, actor.fullName, actor.role, visitSubjectId],
        );
        for (const visitCase of visitCaseResult.rows) {
          await client.query(
            `INSERT INTO audit_review_case_events (case_id, actor_user_id, actor_name, actor_role, action, new_decision, reason_code, notes, details)
             VALUES ($1,$2,$3,$4,'VISIT_CONFIRMED_BY_INVESTIGATED_VIDEO','DISMISSED','MANUAL_CORRECTION',$5,$6::jsonb)`,
            [visitCase.case_id, actor.userId, actor.fullName, actor.role, notes || null, JSON.stringify({ sourceVideoCaseId: caseId, videoId: current.subject_id, customerCode: effectiveCustomerCode, customerType: effectiveCustomerType })],
          );
        }
      }
      await client.query(`INSERT INTO audit_review_case_events (case_id, actor_user_id, actor_name, actor_role, action, notes, details)
        VALUES ($1,$2,$3,$4,'MANUAL_CRITERIA_OVERRIDE',$5,$6::jsonb)`,
        [caseId, actor.userId, actor.fullName, actor.role, notes, JSON.stringify({ overrides: input.overrides, manualCustomerMatch, effectiveOverrides: merged })]);
      await client.query(`INSERT INTO audit_events (audit_id, event_type, message, details) VALUES ($1,'MANUAL_CRITERIA_OVERRIDE',$2,$3::jsonb)`,
        [current.audit_id, `Koreksi kriteria investigasi oleh ${actor.fullName}.`, JSON.stringify({ caseId, overrides: input.overrides, manualCustomerMatch, notes })]);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
    return this.getReviewCase(caseId);
  }

  private toReviewCase(row: Record<string, any>) {
    return {
      caseId: row.case_id, auditId: row.audit_id, lenId: row.len_id, salesName: row.sales_name, auditDate: row.audit_date ? String(row.audit_date).slice(0, 10) : null,
      subjectType: row.subject_type, subjectId: row.subject_id, title: row.title, systemStatus: row.system_status, systemReason: row.system_reason,
      category: row.review_category ?? (row.subject_type === "CUSTOMER_VISIT" ? "VISIT" : row.subject_type === "SHORT_VISIT" ? "SHORT_VISIT" : row.subject_type === "VIDEO" && row.system_status === "REVIEW_SCOPE_MISMATCH" ? "SCOPE" : row.subject_type === "VIDEO" ? "VIDEO" : "GPS"),
      requiresHumanDecision: !(row.subject_type === "VIDEO" && row.system_status === "REVIEW_SCOPE_MISMATCH"),
      isActive: row.is_active !== false, inactiveAt: row.inactive_at ?? null,
      payload: row.payload, reviewStatus: row.review_status, humanDecision: row.human_decision, manualOverrides: row.manual_overrides ?? {}, manualOverrideNotes: row.manual_override_notes ?? null, reasonCode: row.reason_code, notes: row.notes,
      reviewer: row.reviewer_user_id ? { userId: row.reviewer_user_id, fullName: row.reviewer_name, role: row.reviewer_role } : null,
      decidedAt: row.decided_at, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  async readArtifact(auditId: string, artifactKey: string): Promise<unknown> {
    await this.ensureSchema();
    if (!ARTIFACTS.has(artifactKey)) throw new BadRequestException("Jenis artifact tidak dikenali.");
    await this.findRun(auditId);
    const result = await this.getPool().query(
      `SELECT relative_path FROM audit_artifacts WHERE audit_id = $1 AND artifact_key = $2`,
      [auditId, artifactKey],
    );
    if (!result.rows[0]) throw new NotFoundException(`Artifact ${artifactKey} belum tersedia.`);
    const filePath = resolve(this.storageRoot, String(result.rows[0].relative_path));
    const root = resolve(this.storageRoot);
    if (filePath !== root && !filePath.startsWith(`${root}${sep}`)) {
      throw new BadRequestException("Path artifact tidak valid.");
    }
    try {
      return JSON.parse(await readFile(filePath, "utf8")) as unknown;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ServiceUnavailableException(`Artifact tidak dapat dibaca dari storage: ${message}`);
    }
  }

  async deleteAudit(auditId: string) {
    await this.ensureSchema();
    const pool = this.getPool();
    const client = await pool.connect();
    let artifactPaths: string[] = [];
    let batchId: string | null = null;
    let deleteBatchStorage = false;
    try {
      await client.query("BEGIN");
      const found = await client.query<AuditRunRow>("SELECT * FROM audit_runs WHERE audit_id = $1 FOR UPDATE", [auditId]);
      const audit = found.rows[0];
      if (!audit) throw new NotFoundException("Audit tidak ditemukan.");
      if (audit.status === "FINALIZED") {
        const pending = await client.query(`SELECT COUNT(*)::int AS count FROM audit_review_cases WHERE audit_id = $1 AND is_active = TRUE AND review_status <> 'DECIDED'`, [auditId]);
        if (Number(pending.rows[0]?.count ?? 0) === 0) throw new BadRequestException("Audit berstatus Completed tidak dapat dihapus.");
      }
      batchId = audit.video_batch_id;
      const artifacts = await client.query("SELECT relative_path FROM audit_artifacts WHERE audit_id = $1", [auditId]);
      artifactPaths = artifacts.rows.map((row) => String(row.relative_path));
      await client.query("DELETE FROM audit_runs WHERE audit_id = $1", [auditId]);
      if (batchId) {
        const refs = await client.query("SELECT COUNT(*)::int AS count FROM audit_runs WHERE video_batch_id = $1", [batchId]);
        deleteBatchStorage = Number(refs.rows[0]?.count ?? 0) === 0;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    const root = resolve(this.storageRoot);
    for (const relativePath of artifactPaths) {
      const filePath = resolve(root, relativePath);
      if (filePath !== root && filePath.startsWith(`${root}${sep}`)) await rm(filePath, { force: true });
    }
    if (deleteBatchStorage && batchId) {
      const batchRoot = resolve(root, "video-batches", batchId);
      const batchParent = resolve(root, "video-batches");
      if (batchRoot.startsWith(`${batchParent}${sep}`)) await rm(batchRoot, { recursive: true, force: true });
    }
    return { auditId, deleted: true, evidenceDeleted: deleteBatchStorage, evidencePreservedForOtherAudits: Boolean(batchId && !deleteBatchStorage) };
  }

  async deleteArtifact(auditId: string, artifactKey: string) {
    await this.ensureSchema();
    if (!ARTIFACTS.has(artifactKey)) throw new BadRequestException("Jenis artifact tidak dikenali.");
    const auditRun = await this.findRun(auditId);
    if (auditRun.status !== "FINALIZED") throw new BadRequestException("Evidence hanya dapat dihapus setelah audit diterbitkan.");
    const result = await this.getPool().query(
      `SELECT relative_path FROM audit_artifacts WHERE audit_id = $1 AND artifact_key = $2`,
      [auditId, artifactKey],
    );
    if (!result.rows[0]) return { auditId, key: artifactKey, deleted: false };
    const filePath = resolve(this.storageRoot, String(result.rows[0].relative_path));
    const root = resolve(this.storageRoot);
    if (filePath !== root && !filePath.startsWith(`${root}${sep}`)) {
      throw new BadRequestException("Path artifact tidak valid.");
    }
    await this.getPool().query(
      `DELETE FROM audit_artifacts WHERE audit_id = $1 AND artifact_key = $2`,
      [auditId, artifactKey],
    );
    await rm(filePath, { force: true });
    await this.addEvent(auditId, "ARTIFACT_DELETED", `Artifact ${artifactKey} dihapus karena hasil audit tidak lagi berlaku.`, { artifactKey });
    return { auditId, key: artifactKey, deleted: true };
  }

  async appendEvent(auditId: string, eventType: string, message: string, details?: Record<string, unknown>) {
    await this.ensureSchema();
    await this.findRun(auditId);
    await this.addEvent(auditId, eventType, message, details);
    return { auditId, saved: true };
  }

  private async addEvent(auditId: string, eventType: string, message: string, details?: Record<string, unknown>) {
    await this.getPool().query(
      `INSERT INTO audit_events (audit_id, event_type, message, details) VALUES ($1, $2, $3, $4::jsonb)`,
      [auditId, eventType.slice(0, 80), message.slice(0, 500), details ? JSON.stringify(details) : null],
    );
  }

  private async findRun(auditId: string): Promise<AuditRunRow> {
    if (!/^AUDIT-\d{8}-[A-F0-9]{8}$/.test(auditId)) throw new BadRequestException("Audit ID tidak valid.");
    const result = await this.getPool().query<AuditRunRow>("SELECT * FROM audit_runs WHERE audit_id = $1", [auditId]);
    if (!result.rows[0]) throw new NotFoundException("Audit tidak ditemukan.");
    return result.rows[0];
  }

  private cleanText(value: unknown): string | null {
    if (value == null) return null;
    const text = String(value).trim();
    return text ? text.slice(0, 500) : null;
  }

  private normalizeDate(value: unknown): string | null {
    if (value == null || value === "") return null;
    const text = String(value).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      throw new BadRequestException("Tanggal audit harus menggunakan format YYYY-MM-DD.");
    }
    const parsed = new Date(`${text}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
      throw new BadRequestException("Tanggal audit tidak valid.");
    }
    return text;
  }

  private validateStatus(value: unknown): AuditRunStatus {
    const allowed: AuditRunStatus[] = ["DRAFT", "GPS_COMPLETED", "VIDEO_PROCESSING", "AI_REVIEW_COMPLETED", "FINALIZED", "FAILED"];
    if (!allowed.includes(value as AuditRunStatus)) throw new BadRequestException("Status audit tidak valid.");
    return value as AuditRunStatus;
  }

  private validateDecision(value: unknown): string | null {
    if (value == null || value === "") return null;
    if (!["VALID", "INVALID", "REVIEW"].includes(String(value))) throw new BadRequestException("Decision audit tidak valid.");
    return String(value);
  }

  private jsonValue(value: unknown): string | null {
    return value == null ? null : JSON.stringify(value);
  }

  private toAuditRun(row: AuditRunRow) {
    return {
      auditId: row.audit_id,
      lenId: row.len_id,
      salesName: row.sales_name,
      lenName: row.len_name,
      vehicleName: row.vehicle_name,
      driverName: row.driver_name,
      auditDate: row.audit_date ? String(row.audit_date).slice(0, 10) : null,
      status: row.status,
      decision: row.decision,
      mode: row.mode,
      gpsAuditId: row.gps_audit_id,
      gpsSourceFilename: row.gps_source_filename,
      customerSourceFilename: row.customer_source_filename,
      videoBatchId: row.video_batch_id,
      gpsSummary: row.gps_summary,
      finalSummary: row.final_summary,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
    };
  }
}
