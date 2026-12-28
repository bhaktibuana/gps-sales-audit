import { Body, Controller, ForbiddenException, Get, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { AuditPersistenceService } from "../audits/audit-persistence.service.js";
import type { AuthUser } from "../auth/auth.service.js";
import { SessionAuthGuard, type AuthenticatedRequest } from "../auth/session-auth.guard.js";

@Controller("review-cases")
@UseGuards(SessionAuthGuard)
export class ReviewCasesController {
  constructor(private readonly audits: AuditPersistenceService) {}

  @Get()
  list(
    @Query("status") status: string | undefined,
    @Query("search") search: string | undefined,
    @Query("auditId") auditId: string | undefined,
    @Query("category") category: string | undefined,
    @Query("includeInactive") includeInactive: string | undefined,
    @Query("limit") limit: string | undefined,
    @Query("offset") offset: string | undefined,
  ) {
    return this.audits.listReviewCases({
      status, search, auditId, category,
      includeInactive: includeInactive === "true",
      limit: limit ? Number(limit) : 100,
      offset: offset ? Number(offset) : 0,
    });
  }

  @Get("summary")
  summary(
    @Query("search") search: string | undefined,
    @Query("auditId") auditId: string | undefined,
    @Query("includeInactive") includeInactive: string | undefined,
  ) {
    return this.audits.getReviewQueueSummary({ search, auditId, includeInactive: includeInactive === "true" });
  }

  @Get(":caseId")
  get(@Param("caseId") caseId: string) {
    return this.audits.getReviewCase(caseId);
  }

  @Get(":caseId/events")
  events(@Param("caseId") caseId: string) {
    return this.audits.listReviewCaseEvents(caseId);
  }

  @Post(":caseId/overrides")
  overrides(
    @Param("caseId") caseId: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: { overrides?: Record<string, string>; manualCustomerMatch?: { customerCode: string; customerType: string; customerName: string } | null; notes?: string },
  ) {
    const user = request.authUser;
    this.requireDecisionRole(user);
    return this.audits.saveReviewCaseOverrides(caseId, {
      userId: user!.userId, fullName: user!.fullName, role: user!.role,
    }, { overrides: body?.overrides ?? {}, manualCustomerMatch: body?.manualCustomerMatch ?? null, notes: String(body?.notes ?? "") });
  }

  @Post(":caseId/customer-link")
  customerLink(
    @Param("caseId") caseId: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: { manualCustomerMatch?: { customerCode: string; customerType: string; customerName: string } | null; notes?: string },
  ) {
    const user = request.authUser;
    this.requireDecisionRole(user);
    return this.audits.saveReviewCaseCustomerLink(caseId, {
      userId: user!.userId, fullName: user!.fullName, role: user!.role,
    }, { manualCustomerMatch: body?.manualCustomerMatch ?? null, notes: String(body?.notes ?? "") });
  }

  @Post(":caseId/decision")
  decide(
    @Param("caseId") caseId: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: { decision?: string; reasonCode?: string; notes?: string; evidenceVideoId?: string | null },
  ) {
    const user = request.authUser;
    this.requireDecisionRole(user);
    return this.audits.decideReviewCase(caseId, {
      userId: user!.userId,
      fullName: user!.fullName,
      role: user!.role,
    }, {
      decision: String(body?.decision ?? ""),
      reasonCode: String(body?.reasonCode ?? ""),
      notes: String(body?.notes ?? ""),
      evidenceVideoId: body?.evidenceVideoId ? String(body.evidenceVideoId) : null,
    });
  }

  private requireDecisionRole(user?: AuthUser): void {
    if (!user || !["ADMIN", "SUPERVISOR"].includes(user.role)) {
      throw new ForbiddenException("Hanya Supervisor atau Admin yang dapat mencatat keputusan manual.");
    }
  }
}
