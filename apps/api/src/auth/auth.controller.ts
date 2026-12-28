import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Req, Res, UseGuards, ForbiddenException } from "@nestjs/common";
import { AuthService, type AuthUser } from "./auth.service.js";
import type { Response } from "express";
import { Public, SessionAuthGuard, type AuthenticatedRequest } from "./session-auth.guard.js";

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post("login")
  login(@Body() body: { username?: string; password?: string }, @Res({ passthrough: true }) response: Response) {
    const session = this.auth.login(body?.username ?? "", body?.password ?? "");
    return session.then((result) => {
      const hours = Math.max(1, Math.min(72, Number(process.env.AUTH_SESSION_HOURS ?? 8)));
      response.cookie("gps-audit-session", result.token, { httpOnly: true, sameSite: "lax", secure: process.env.COOKIE_SECURE === "true" || process.env.NODE_ENV === "production", path: "/api", maxAge: hours * 60 * 60 * 1000 });
      return result;
    });
  }

  @UseGuards(SessionAuthGuard)
  @Get("me")
  me(@Req() request: AuthenticatedRequest) {
    return request.authUser;
  }

  @UseGuards(SessionAuthGuard)
  @Post("logout")
  async logout(@Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response) {
    await this.auth.logout(request.authToken ?? "");
    response.clearCookie("gps-audit-session", { httpOnly: true, sameSite: "lax", secure: process.env.COOKIE_SECURE === "true" || process.env.NODE_ENV === "production", path: "/api" });
    return { loggedOut: true };
  }

  @UseGuards(SessionAuthGuard)
  @Get("users")
  async listUsers(@Req() request: AuthenticatedRequest) {
    this.requireAdmin(request.authUser);
    return this.auth.listUsers();
  }

  @UseGuards(SessionAuthGuard)
  @Post("users")
  async createUser(@Req() request: AuthenticatedRequest, @Body() body: { username?: string; fullName?: string; password?: string; role?: string }) {
    this.requireAdmin(request.authUser);
    return this.auth.createUser(body ?? {});
  }

  @UseGuards(SessionAuthGuard)
  @Patch("users/:userId")
  async updateUser(@Req() request: AuthenticatedRequest, @Param("userId") userId: string, @Body() body: { role?: string; active?: boolean }) {
    this.requireAdmin(request.authUser);
    const actor = request.authUser!;
    if (actor.userId === userId && (body?.active === false || (body?.role && body.role.toUpperCase() !== actor.role))) {
      throw new BadRequestException("Admin tidak dapat menonaktifkan akun atau mengubah role akunnya sendiri.");
    }
    return this.auth.updateUser(userId, body ?? {});
  }

  private requireAdmin(user?: AuthUser): void {
    if (user?.role !== "ADMIN") throw new ForbiddenException("Hanya Admin yang dapat mengelola pengguna.");
  }
}
