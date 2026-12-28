import { Controller, Get } from "@nestjs/common";
import { Public } from "./auth/session-auth.guard.js";

@Controller("health")
export class HealthController {
  @Public()
  @Get()
  getHealth() {
    return {
      status: "ok",
      service: "gps-sales-audit-api",
      timestamp: new Date().toISOString(),
    };
  }
}
