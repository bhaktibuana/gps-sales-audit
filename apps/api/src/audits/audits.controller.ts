import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import { SessionAuthGuard, type AuthenticatedRequest } from "../auth/session-auth.guard.js";
import {
  AuditPersistenceService,
  type CreateAuditRunInput,
  type UpdateAuditRunInput,
} from "./audit-persistence.service.js";

@Controller("audits")
export class AuditsController {
  constructor(private readonly audits: AuditPersistenceService) {}

  @Post()
  create(@Body() body: CreateAuditRunInput) {
    return this.audits.create(body ?? {});
  }

  @Get()
  list(
    @Query("search") search?: string,
    @Query("status") status?: string,
    @Query("workflowStatus") workflowStatus?: string,
    @Query("decision") decision?: string,
    @Query("lenId") lenId?: string,
    @Query("salesName") salesName?: string,
    @Query("dateFrom") dateFrom?: string,
    @Query("dateTo") dateTo?: string,
    @Query("sortBy") sortBy?: string,
    @Query("sortOrder") sortOrder?: string,
    @Query("limit") limit?: string,
    @Query("offset") offset?: string,
  ) {
    return this.audits.list({ search, status, workflowStatus, decision, lenId, salesName, dateFrom, dateTo, sortBy, sortOrder, limit: limit ? Number(limit) : 25, offset: offset ? Number(offset) : 0 });
  }

  @Delete(":auditId")
  delete(@Param("auditId") auditId: string) {
    return this.audits.deleteAudit(auditId);
  }

  @Get(":auditId")
  get(@Param("auditId") auditId: string) {
    return this.audits.get(auditId);
  }

  @Patch(":auditId")
  update(@Param("auditId") auditId: string, @Body() body: UpdateAuditRunInput) {
    return this.audits.update(auditId, body ?? {});
  }

  @Put(":auditId/artifacts/:artifactKey")
  saveArtifact(
    @Param("auditId") auditId: string,
    @Param("artifactKey") artifactKey: string,
    @Body() body: { filename?: string; data?: unknown },
  ) {
    return this.audits.saveArtifact(auditId, artifactKey, body ?? {});
  }

  @Get(":auditId/artifacts/:artifactKey")
  readArtifact(@Param("auditId") auditId: string, @Param("artifactKey") artifactKey: string) {
    return this.audits.readArtifact(auditId, artifactKey);
  }

  @Delete(":auditId/artifacts/:artifactKey")
  deleteArtifact(@Param("auditId") auditId: string, @Param("artifactKey") artifactKey: string) {
    return this.audits.deleteArtifact(auditId, artifactKey);
  }



  @UseGuards(SessionAuthGuard)
  @Post(":auditId/finalize")
  finalize(@Param("auditId") auditId: string, @Req() request: AuthenticatedRequest) {
    const user = request.authUser;
    if (!user || !["ADMIN", "SUPERVISOR"].includes(user.role)) {
      throw new ForbiddenException("Hanya Supervisor atau Admin yang dapat menerbitkan audit.");
    }
    return this.audits.finalizeAudit(auditId, { userId: user.userId, fullName: user.fullName, role: user.role });
  }

  @UseGuards(SessionAuthGuard)
  @Post(":auditId/reopen")
  reopen(@Param("auditId") auditId: string, @Req() request: AuthenticatedRequest) {
    const user = request.authUser;
    if (!user || !["ADMIN", "SUPERVISOR"].includes(user.role)) {
      throw new ForbiddenException("Hanya Supervisor atau Admin yang dapat membuka kembali audit.");
    }
    return this.audits.reopenAudit(auditId, { userId: user.userId, fullName: user.fullName, role: user.role });
  }

  @UseGuards(SessionAuthGuard)
  @Post(":auditId/review-cases/sync")
  syncReviewCases(@Param("auditId") auditId: string, @Req() request: AuthenticatedRequest) {
    if (!request.authUser || !["ADMIN", "SUPERVISOR"].includes(request.authUser.role)) {
      throw new ForbiddenException("Hanya Supervisor atau Admin yang dapat menyiapkan antrean Human Review.");
    }
    return this.audits.syncReviewCasesForAudit(auditId);
  }

  @Post(":auditId/events")
  appendEvent(
    @Param("auditId") auditId: string,
    @Body() body: { type?: string; message?: string; details?: Record<string, unknown> },
  ) {
    return this.audits.appendEvent(auditId, body?.type || "NOTE", body?.message || "Aktivitas audit dicatat.", body?.details);
  }
}
