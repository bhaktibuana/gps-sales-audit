import {
  BadRequestException,
  Controller,
  Post,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import { ImportsService } from "./imports.service.js";

@Controller("imports")
export class ImportsController {
  constructor(private readonly importsService: ImportsService) {}

  @Post("gps-track")
  @UseInterceptors(
    FileInterceptor("file", {
      storage: memoryStorage(),
      limits: { fileSize: 100 * 1024 * 1024 },
    }),
  )
  async importGpsTrack(@UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException("File KMZ tidak ditemukan.");
    if (!file.originalname.toLowerCase().endsWith(".kmz")) {
      throw new BadRequestException("Format file harus .kmz.");
    }
    return this.importsService.parseKmz(file);
  }

  @Post("customers")
  @UseInterceptors(
    FileInterceptor("file", {
      storage: memoryStorage(),
      limits: { fileSize: 25 * 1024 * 1024 },
    }),
  )
  async importCustomers(@UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException("File XLSX tidak ditemukan.");
    const extension = file.originalname.toLowerCase();
    if (!extension.endsWith(".xlsx") && !extension.endsWith(".xlsm")) {
      throw new BadRequestException("Format file harus .xlsx atau .xlsm.");
    }
    return this.importsService.parseCustomers(file);
  }
}
