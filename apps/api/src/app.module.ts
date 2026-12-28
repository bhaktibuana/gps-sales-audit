import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { HealthController } from "./health.controller.js";
import { ImportsController } from "./imports/imports.controller.js";
import { ImportsService } from "./imports/imports.service.js";
import { VideosController } from "./videos.controller.js";
import { VideoBatchService } from "./videos/video-batch.service.js";
import { AuditController } from "./audit/audit.controller.js";
import { GpsAuditService } from "./audit/gps-audit.service.js";
import { FinalAuditService } from "./audit/final-audit.service.js";
import { AiEvidenceReviewerService } from "./videos/ai-review/ai-evidence-reviewer.service.js";
import { AuditsController } from "./audits/audits.controller.js";
import { AuditPersistenceService } from "./audits/audit-persistence.service.js";
import { AuthController } from "./auth/auth.controller.js";
import { AuthService } from "./auth/auth.service.js";
import { SessionAuthGuard } from "./auth/session-auth.guard.js";
import { ReviewCasesController } from "./reviews/review-cases.controller.js";

@Module({
  controllers: [HealthController, ImportsController, VideosController, AuditController, AuditsController, AuthController, ReviewCasesController],
  providers: [ImportsService, GpsAuditService, FinalAuditService, VideoBatchService, AiEvidenceReviewerService, AuditPersistenceService, AuthService, SessionAuthGuard, { provide: APP_GUARD, useExisting: SessionAuthGuard }],
})
export class AppModule {}
