import "reflect-metadata";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { NestFactory } from "@nestjs/core";
import { json, urlencoded } from "express";
import { getAppStorageRoot, getProjectRoot } from "./videos/video-batch.paths.js";

// Load the root .env before importing AppModule because queue and worker
// services read their configuration during module evaluation/initialization.
const envPath = join(getProjectRoot(), ".env");
if (existsSync(envPath)) {
  const nodeProcess = process as NodeJS.Process & { loadEnvFile?: (path?: string) => void };
  try {
    nodeProcess.loadEnvFile?.(envPath);
  } catch (error) {
    console.warn(`Tidak dapat membaca .env di ${envPath}:`, error);
  }
}

async function bootstrap() {
  // Dynamic import ensures .env is loaded before environment-dependent
  // providers (for example BullMQ and video batch limits) are initialized.
  const { AppModule } = await import("./app.module.js");
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  // gps-track.json may contain thousands of points, so the audit endpoint needs
  // a larger JSON body limit than Express' small default.
  app.use(json({ limit: "50mb" }));
  app.use(urlencoded({ extended: true, limit: "50mb" }));
  app.setGlobalPrefix("api");
  app.enableCors({
    origin: process.env.WEB_ORIGIN?.split(",") ?? ["http://localhost:5173"],
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  });
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, "0.0.0.0");
  console.log(`GPS Sales Audit API listening on http://localhost:${port}/api`);
  console.log(`Application storage: ${getAppStorageRoot()}`);
}

void bootstrap();
