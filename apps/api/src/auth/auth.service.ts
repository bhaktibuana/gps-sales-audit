import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from "@nestjs/common";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { AuditPersistenceService } from "../audits/audit-persistence.service.js";

export type UserRole = "ADMIN" | "SUPERVISOR" | "AUDITOR";
export interface AuthUser {
  userId: string;
  username: string;
  fullName: string;
  role: UserRole;
  active: boolean;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private readonly sessionHours = Math.max(1, Math.min(72, Number(process.env.AUTH_SESSION_HOURS ?? 8)));

  constructor(private readonly persistence: AuditPersistenceService) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.persistence.getDatabasePool();
      await this.bootstrapInitialAdmin();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Authentication bootstrap ditunda sampai PostgreSQL tersedia: ${message}`);
    }
  }

  async login(usernameInput: string, password: string) {
    const username = String(usernameInput ?? "").trim().toLowerCase();
    if (!username || !password) throw new BadRequestException("Username dan password wajib diisi.");
    const pool = await this.persistence.getDatabasePool();
    await this.bootstrapInitialAdmin();
    const result = await pool.query(
      `SELECT user_id, username, full_name, password_hash, role, active
       FROM audit_users WHERE username = $1 LIMIT 1`,
      [username],
    );
    const row = result.rows[0];
    if (!row || !row.active || !this.verifyPassword(password, String(row.password_hash))) {
      throw new UnauthorizedException("Username atau password tidak cocok.");
    }

    const token = randomBytes(32).toString("base64url");
    const tokenHash = this.hashToken(token);
    const expiresAt = new Date(Date.now() + this.sessionHours * 60 * 60 * 1000);
    await pool.query(
      `INSERT INTO auth_sessions (session_hash, user_id, expires_at) VALUES ($1,$2,$3)`,
      [tokenHash, row.user_id, expiresAt],
    );
    await pool.query("UPDATE audit_users SET last_login_at = NOW() WHERE user_id = $1", [row.user_id]);
    return { token, expiresAt, user: this.toUser(row) };
  }

  async resolveToken(token: string): Promise<AuthUser | null> {
    if (!token || token.length < 20) return null;
    const pool = await this.persistence.getDatabasePool();
    const result = await pool.query(
      `SELECT u.user_id, u.username, u.full_name, u.role, u.active
       FROM auth_sessions s JOIN audit_users u ON u.user_id = s.user_id
       WHERE s.session_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW() AND u.active = TRUE
       LIMIT 1`,
      [this.hashToken(token)],
    );
    return result.rows[0] ? this.toUser(result.rows[0]) : null;
  }

  async logout(token: string): Promise<void> {
    if (!token) return;
    const pool = await this.persistence.getDatabasePool();
    await pool.query("UPDATE auth_sessions SET revoked_at = NOW() WHERE session_hash = $1 AND revoked_at IS NULL", [this.hashToken(token)]);
  }

  async listUsers() {
    const pool = await this.persistence.getDatabasePool();
    const result = await pool.query(
      `SELECT user_id, username, full_name, role, active, created_at, updated_at, last_login_at
       FROM audit_users ORDER BY created_at ASC`,
    );
    return result.rows.map((row) => ({ ...this.toUser(row), createdAt: row.created_at, updatedAt: row.updated_at, lastLoginAt: row.last_login_at }));
  }

  async createUser(input: { username?: string; fullName?: string; password?: string; role?: string }) {
    const username = String(input.username ?? "").trim().toLowerCase();
    const fullName = String(input.fullName ?? "").trim();
    const password = String(input.password ?? "");
    const role = String(input.role ?? "AUDITOR").toUpperCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new BadRequestException("Username harus 3–40 karakter dan hanya berisi huruf kecil, angka, titik, garis bawah, atau tanda hubung.");
    if (fullName.length < 2 || fullName.length > 120) throw new BadRequestException("Nama lengkap harus 2–120 karakter.");
    if (password.length < 12) throw new BadRequestException("Password minimal 12 karakter.");
    if (!["ADMIN", "SUPERVISOR", "AUDITOR"].includes(role)) throw new BadRequestException("Role tidak valid.");
    const pool = await this.persistence.getDatabasePool();
    const userId = `USR-${randomBytes(8).toString("hex").toUpperCase()}`;
    try {
      const result = await pool.query(
        `INSERT INTO audit_users (user_id, username, full_name, password_hash, role)
         VALUES ($1,$2,$3,$4,$5)
         RETURNING user_id, username, full_name, role, active, created_at, updated_at, last_login_at`,
        [userId, username, fullName, this.hashPassword(password), role],
      );
      return { ...this.toUser(result.rows[0]), createdAt: result.rows[0].created_at, updatedAt: result.rows[0].updated_at, lastLoginAt: result.rows[0].last_login_at };
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        throw new ConflictException("Username sudah digunakan.");
      }
      throw error;
    }
  }

  async updateUser(userId: string, input: { role?: string; active?: boolean }) {
    const pool = await this.persistence.getDatabasePool();
    const currentResult = await pool.query("SELECT user_id, username, full_name, role, active FROM audit_users WHERE user_id = $1", [userId]);
    const current = currentResult.rows[0];
    if (!current) throw new BadRequestException("User tidak ditemukan.");
    const nextRole = input.role == null ? String(current.role) : String(input.role).toUpperCase();
    const nextActive = input.active == null ? Boolean(current.active) : Boolean(input.active);
    if (!["ADMIN", "SUPERVISOR", "AUDITOR"].includes(nextRole)) throw new BadRequestException("Role tidak valid.");
    if ((current.role === "ADMIN" && (nextRole !== "ADMIN" || !nextActive)) || (current.active && current.role === "ADMIN" && !nextActive)) {
      const admins = await pool.query("SELECT COUNT(*)::int AS count FROM audit_users WHERE role = 'ADMIN' AND active = TRUE");
      if (Number(admins.rows[0]?.count ?? 0) <= 1) throw new BadRequestException("Tidak dapat menonaktifkan atau menurunkan role satu-satunya Admin aktif.");
    }
    await pool.query("UPDATE audit_users SET role = $2, active = $3, updated_at = NOW() WHERE user_id = $1", [userId, nextRole, nextActive]);
    if (!nextActive) await pool.query("UPDATE auth_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
    const updated = await pool.query(
      `SELECT user_id, username, full_name, role, active, created_at, updated_at, last_login_at FROM audit_users WHERE user_id = $1`, [userId]);
    return { ...this.toUser(updated.rows[0]), createdAt: updated.rows[0].created_at, updatedAt: updated.rows[0].updated_at, lastLoginAt: updated.rows[0].last_login_at };
  }

  private async bootstrapInitialAdmin(): Promise<void> {
    const pool = await this.persistence.getDatabasePool();
    const existing = await pool.query("SELECT COUNT(*)::int AS count FROM audit_users WHERE role = 'ADMIN' AND active = TRUE");
    if (Number(existing.rows[0]?.count ?? 0) > 0) return;
    const username = process.env.INITIAL_ADMIN_USERNAME?.trim().toLowerCase();
    const password = process.env.INITIAL_ADMIN_PASSWORD ?? "";
    const fullName = process.env.INITIAL_ADMIN_NAME?.trim() || "System Administrator";
    if (!username || password.length < 12) {
      this.logger.warn("Belum ada Admin aktif. Atur INITIAL_ADMIN_USERNAME dan INITIAL_ADMIN_PASSWORD (minimal 12 karakter) pada .env, lalu restart API.");
      return;
    }
    try {
      await this.createUser({ username, fullName, password, role: "ADMIN" });
      this.logger.log(`Initial Admin '${username}' berhasil dibuat.`);
    } catch (error) {
      this.logger.warn(`Initial Admin tidak dibuat: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private hashPassword(password: string): string {
    const salt = randomBytes(16).toString("hex");
    const derived = scryptSync(password, salt, 64).toString("hex");
    return `scrypt$${salt}$${derived}`;
  }

  private verifyPassword(password: string, stored: string): boolean {
    const [scheme, salt, expectedHex] = stored.split("$");
    if (scheme !== "scrypt" || !salt || !expectedHex) return false;
    const expected = Buffer.from(expectedHex, "hex");
    const actual = scryptSync(password, salt, expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  private hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  private toUser(row: Record<string, any>): AuthUser {
    return {
      userId: String(row.user_id), username: String(row.username), fullName: String(row.full_name),
      role: String(row.role) as UserRole, active: Boolean(row.active),
    };
  }
}
