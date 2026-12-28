import { CanActivate, ExecutionContext, Injectable, UnauthorizedException, SetMetadata } from "@nestjs/common";
import type { Request } from "express";
import { AuthService, type AuthUser } from "./auth.service.js";
import { Reflector } from "@nestjs/core";

export const IS_PUBLIC_KEY = "isPublic";
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

export type AuthenticatedRequest = Request & { authUser?: AuthUser; authToken?: string };

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = request.headers.authorization ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    const cookieToken = (request.headers.cookie ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith("gps-audit-session="))?.slice("gps-audit-session=".length);
    const token = match?.[1] ?? (cookieToken ? decodeURIComponent(cookieToken) : "");
    if (!token) throw new UnauthorizedException("Silakan login untuk mengakses fitur ini.");
    const user = await this.auth.resolveToken(token);
    if (!user) throw new UnauthorizedException("Sesi login tidak valid atau sudah kedaluwarsa. Silakan login kembali.");
    request.authUser = user;
    request.authToken = token;
    return true;
  }
}
