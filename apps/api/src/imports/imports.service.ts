import { BadRequestException, Injectable } from "@nestjs/common";
import AdmZip from "adm-zip";
import ExcelJS from "exceljs";
import type {
  CustomerMasterJson,
  CustomerRecord,
  GpsPoint,
  GpsTrack,
  GpsTrackJson,
} from "@gps-audit/contracts";

type UploadFile = Express.Multer.File;

const AGENT_TYPES = new Set(["A", "S", "WS"]);

@Injectable()
export class ImportsService {
  parseKmz(file: UploadFile) {
    let zip: AdmZip;
    try {
      zip = new AdmZip(file.buffer);
    } catch {
      throw new BadRequestException("File KMZ tidak dapat dibuka atau rusak.");
    }

    const kmlEntries = zip.getEntries().filter((entry) =>
      entry.entryName.toLowerCase().endsWith(".kml"),
    );
    if (kmlEntries.length === 0) {
      throw new BadRequestException("Tidak ditemukan file KML di dalam KMZ.");
    }

    const tracks: GpsTrack[] = [];
    for (const entry of kmlEntries) {
      const xml = entry.getData().toString("utf8");
      const parsed = this.extractTracksFromKml(xml, entry.entryName);
      tracks.push(...parsed);
    }

    const pointCount = tracks.reduce((sum, track) => sum + track.points.length, 0);
    if (pointCount === 0) {
      throw new BadRequestException(
        "KML berhasil dibaca, tetapi tidak ditemukan titik track GPS yang dikenali. Format KML ini perlu diperiksa.",
      );
    }

    const timestamps = tracks
      .flatMap((track) => track.points.map((point) => point.timestamp))
      .filter((value): value is string => Boolean(value))
      .sort((left, right) => Date.parse(left) - Date.parse(right));

    const data: GpsTrackJson = {
      schemaVersion: "1.0.0",
      source: { filename: file.originalname, format: "KMZ" },
      generatedAt: new Date().toISOString(),
      summary: {
        trackCount: tracks.length,
        pointCount,
        firstTimestamp: timestamps[0] ?? null,
        lastTimestamp: timestamps[timestamps.length - 1] ?? null,
      },
      tracks,
    };

    return {
      filename: `${this.safeBaseName(file.originalname)}.gps-track.json`,
      summary: data.summary,
      data,
    };
  }

  async parseCustomers(file: UploadFile) {
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(
        Buffer.from(file.buffer) as unknown as Parameters<typeof workbook.xlsx.load>[0],
      );
    } catch {
      throw new BadRequestException("File Excel tidak dapat dibaca.");
    }

    const worksheet = workbook.worksheets[0];
    if (!worksheet) throw new BadRequestException("Workbook tidak memiliki worksheet.");

    let headerRowNumber = 0;
    let headerMap = new Map<string, number>();
    for (let rowNumber = 1; rowNumber <= Math.min(worksheet.rowCount, 20); rowNumber += 1) {
      const candidate = worksheet.getRow(rowNumber);
      const headers = new Map<string, number>();
      candidate.eachCell({ includeEmpty: false }, (cell, column) => {
        headers.set(this.normalizeHeader(cell.text || String(cell.value ?? "")), column);
      });
      if (this.findHeader(headers, ["kodepelanggan", "kode", "code", "customercode"])) {
        headerRowNumber = rowNumber;
        headerMap = headers;
        break;
      }
    }

    if (headerRowNumber === 0) {
      throw new BadRequestException(
        "Header kode pelanggan tidak ditemukan. Gunakan kolom Kode Pelanggan / Kode / Code.",
      );
    }

    const codeColumn = this.findHeader(headerMap, ["kodepelanggan", "kode", "code", "customercode"]);
    const typeColumn = this.findHeader(headerMap, ["jenis", "tipe", "type", "customertype"]);
    const nameColumn = this.findHeader(headerMap, ["namatoko/pemilik", "namatoko", "nama", "name", "customername", "pemilik"]);
    const latColumn = this.findHeader(headerMap, ["latitude", "lat"]);
    const lonColumn = this.findHeader(headerMap, ["longitude", "lon", "lng", "long"]);
    const latLongColumn = this.findHeader(headerMap, ["latlong", "koordinat", "coordinates", "lokasi"]);

    if (!codeColumn || !typeColumn || (!latLongColumn && (!latColumn || !lonColumn))) {
      throw new BadRequestException(
        "Kolom wajib belum lengkap. Dibutuhkan Jenis/Type dan Latitude + Longitude, atau satu kolom LatLong.",
      );
    }

    const customers: CustomerRecord[] = [];
    const warnings: string[] = [];
    let invalidRows = 0;
    const seenCodes = new Set<string>();
    let duplicateCodes = 0;

    for (let rowNumber = headerRowNumber + 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
      const row = worksheet.getRow(rowNumber);
      const codeCell = row.getCell(codeColumn);
      const type = this.readCellText(row.getCell(typeColumn)).toUpperCase();
      if (!type && !this.readCellText(codeCell)) continue;

      const code = this.readCodeCell(codeCell);
      const name = nameColumn ? this.readCellText(row.getCell(nameColumn)) : "";
      let latitude: number | null = null;
      let longitude: number | null = null;

      if (latLongColumn) {
        const pair = this.parseLatLong(this.readCellText(row.getCell(latLongColumn)));
        latitude = pair?.latitude ?? null;
        longitude = pair?.longitude ?? null;
      }
      if ((latitude === null || longitude === null) && latColumn && lonColumn) {
        latitude = this.toNumber(this.readCellText(row.getCell(latColumn)));
        longitude = this.toNumber(this.readCellText(row.getCell(lonColumn)));
      }

      if (!code || !type || latitude === null || longitude === null ||
          latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        invalidRows += 1;
        warnings.push(`Baris ${rowNumber}: kode, tipe, atau koordinat tidak valid.`);
        continue;
      }

      if (seenCodes.has(code)) duplicateCodes += 1;
      seenCodes.add(code);

      customers.push({
        code,
        type,
        name,
        latitude,
        longitude,
        sourceRow: rowNumber,
      });
    }

    if (customers.length === 0) {
      throw new BadRequestException("Tidak ada baris pelanggan valid yang dapat diimpor.");
    }

    const agents = customers.filter((customer) => AGENT_TYPES.has(customer.type)).length;
    const data: CustomerMasterJson = {
      schemaVersion: "1.0.0",
      source: {
        filename: file.originalname,
        format: "XLSX",
        worksheet: worksheet.name,
      },
      generatedAt: new Date().toISOString(),
      summary: {
        total: customers.length,
        agents,
        stores: customers.length - agents,
        invalidRows,
        duplicateCodes,
      },
      customers,
      warnings,
    };

    return {
      filename: `${this.safeBaseName(file.originalname)}.data-pelanggan.json`,
      summary: data.summary,
      data,
    };
  }

  private extractTracksFromKml(xml: string, sourceName: string): GpsTrack[] {
    const tracks: GpsTrack[] = [];
    const trackPattern = /<(?:[\w.-]+:)?Track\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?Track\s*>/gi;
    let match: RegExpExecArray | null;
    let trackIndex = 0;

    while ((match = trackPattern.exec(xml)) !== null) {
      trackIndex += 1;
      const block = match[1];
      const times = this.captureTags(block, "when");
      const coords = this.captureTags(block, "coord");
      const arrays = this.extractSimpleArrayData(block);
      const points: GpsPoint[] = [];

      coords.forEach((coordinate, index) => {
        const numbers = coordinate.trim().split(/[\s,]+/).map(Number);
        if (numbers.length < 2 || !Number.isFinite(numbers[0]) || !Number.isFinite(numbers[1])) return;
        const [longitude, latitude, altitude] = numbers;
        if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return;
        points.push({
          timestamp: times[index] ? this.decodeXml(times[index]) : null,
          latitude,
          longitude,
          altitude: Number.isFinite(altitude) ? altitude : null,
          sourceIndex: points.length,
          speedMps: this.arrayNumber(arrays, "speed", index),
          courseRad: this.arrayNumber(arrays, "course", index),
          horizontalAccuracyM: this.arrayNumber(arrays, "accuracy", index),
          verticalAccuracyM: this.arrayNumber(arrays, "verticalaccuracy", index),
          speedAccuracyMps: this.arrayNumber(arrays, "speedaccuracy", index),
          courseAccuracyDegrees: this.arrayNumber(arrays, "courseaccuracy", index),
          timezoneOffsetSeconds: this.arrayNumber(arrays, "tzoffset", index),
          sourceCode: this.arrayNumber(arrays, "source", index),
          satellitesUsed: this.arrayNumber(arrays, "satellitesused", index),
          satellitesVisible: this.arrayNumber(arrays, "satellitesvisible", index),
          hdop: this.arrayNumber(arrays, "hdop", index),
          fixQuality: this.arrayNumber(arrays, "fixquality", index),
          mockLocation: this.arrayBoolean(arrays, "mock", index),
          sourceDevice: arrays.get("sourcedevice")?.[index] ?? null,
        });
      });

      if (points.length > 0) {
        tracks.push({
          id: `${sourceName.replace(/[^a-z0-9]/gi, "-")}-track-${trackIndex}`,
          name: this.findTrackName(xml, trackIndex) ?? `Track ${trackIndex}`,
          points,
        });
      }
    }

    // Fallback for KML documents that use LineString coordinates instead of gx:Track.
    if (tracks.length === 0) {
      const linePattern = /<(?:[\w.-]+:)?LineString\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?LineString\s*>/gi;
      let lineMatch: RegExpExecArray | null;
      while ((lineMatch = linePattern.exec(xml)) !== null) {
        const coordinates = this.captureTags(lineMatch[1], "coordinates")[0];
        if (!coordinates) continue;
        const points: GpsPoint[] = coordinates.trim().split(/\s+/).flatMap((tuple, index) => {
          const [longitude, latitude, altitude] = tuple.split(",").map(Number);
          if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
              latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return [];
          return [{
            timestamp: null,
            latitude,
            longitude,
            altitude: Number.isFinite(altitude) ? altitude : null,
            sourceIndex: index,
          }];
        });
        if (points.length > 0) {
          tracks.push({
            id: `${sourceName.replace(/[^a-z0-9]/gi, "-")}-linestring-${tracks.length + 1}`,
            name: `LineString ${tracks.length + 1}`,
            points,
          });
        }
      }
    }

    return tracks;
  }


  private extractSimpleArrayData(block: string): Map<string, string[]> {
    const arrays = new Map<string, string[]>();
    const pattern = /<(?:[\w.-]+:)?SimpleArrayData\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?SimpleArrayData\s*>/gi;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(block)) !== null) {
      const nameMatch = match[1].match(/\bname=["']([^"']+)["']/i);
      if (!nameMatch) continue;
      const name = nameMatch[1].toLowerCase();
      arrays.set(name, this.captureTags(match[2], "value").map((value) => this.decodeXml(value)));
    }
    return arrays;
  }

  private arrayNumber(arrays: Map<string, string[]>, name: string, index: number): number | null {
    const value = arrays.get(name)?.[index];
    if (value === undefined || value.trim() === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private arrayBoolean(arrays: Map<string, string[]>, name: string, index: number): boolean | null {
    const value = arrays.get(name)?.[index]?.trim().toLowerCase();
    if (value === undefined || value === "") return null;
    if (["1", "true", "yes"].includes(value)) return true;
    if (["0", "false", "no"].includes(value)) return false;
    return null;
  }

  private captureTags(source: string, tag: string): string[] {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`<(?:[\\w.-]+:)?${escaped}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${escaped}\\s*>`, "gi");
    return [...source.matchAll(pattern)].map((item) => item[1].trim());
  }

  private findTrackName(xml: string, _index: number): string | null {
    // Geo Tracker KML usually stores the recording name at Document level;
    // the first Placemark names are stop annotations, not the GPS track name.
    const documentName = this.captureTags(xml, "name")[0];
    return documentName ? this.decodeXml(documentName) : null;
  }

  private parseLatLong(value: string): { latitude: number; longitude: number } | null {
    const match = value.match(/(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)/);
    if (!match) return null;
    const latitude = Number(match[1].replace(",", "."));
    const longitude = Number(match[2].replace(",", "."));
    return Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null;
  }

  private toNumber(value: string): number | null {
    if (!value) return null;
    const parsed = Number(value.replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
  }

  private readCellText(cell: ExcelJS.Cell): string {
    if (cell.value === null || cell.value === undefined) return "";
    if (typeof cell.value === "object" && "text" in cell.value) {
      return String(cell.value.text ?? "").trim();
    }
    if (typeof cell.value === "object" && "result" in cell.value) {
      return String(cell.value.result ?? "").trim();
    }
    return String(cell.text || cell.value).trim();
  }

  private readCodeCell(cell: ExcelJS.Cell): string {
    const raw = this.readCellText(cell);
    if (!raw) return "";
    if (typeof cell.value === "number" && /^0+$/.test(cell.numFmt ?? "")) {
      return String(cell.value).padStart(cell.numFmt.length, "0");
    }
    return raw.replace(/\s+/g, "");
  }

  private normalizeHeader(value: string): string {
    return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
  }

  private findHeader(headers: Map<string, number>, aliases: string[]): number | undefined {
    for (const alias of aliases) {
      const found = headers.get(this.normalizeHeader(alias));
      if (found) return found;
    }
    return undefined;
  }

  private safeBaseName(filename: string): string {
    return filename.replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]/gi, "-").toLowerCase();
  }

  private decodeXml(value: string): string {
    return value
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'");
  }
}
