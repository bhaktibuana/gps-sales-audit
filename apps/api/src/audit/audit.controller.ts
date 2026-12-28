import { Body, Controller, Post } from "@nestjs/common";
import type { GpsAuditParameters, GpsAuditResult, GpsTrackJson, CustomerMasterJson } from "@gps-audit/contracts";
import { GpsAuditService } from "./gps-audit.service.js";
import { FinalAuditService } from "./final-audit.service.js";

interface RunGpsAuditBody {
  gpsTrack?: GpsTrackJson;
  customerMaster?: CustomerMasterJson;
  parameters?: Partial<GpsAuditParameters>;
}

@Controller("audit")
export class AuditController {
  constructor(
    private readonly gpsAuditService: GpsAuditService,
    private readonly finalAuditService: FinalAuditService,
  ) {}

  @Post("gps")
  runGpsAudit(@Body() body: RunGpsAuditBody): GpsAuditResult {
    return this.gpsAuditService.run(body?.gpsTrack, body?.customerMaster, body?.parameters);
  }

  @Post("final")
  runFinalAudit(@Body() body: { gpsAudit?: unknown; videoValidation?: unknown; timestampToleranceSeconds?: number }) {
    return this.finalAuditService.run(body ?? {});
  }
}
