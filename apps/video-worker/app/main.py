from __future__ import annotations

import asyncio
import csv
import io
import json
import os
import re
import shutil
import statistics
import time
import subprocess
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import FastAPI, File, HTTPException, UploadFile
from PIL import Image, ImageEnhance, ImageOps

app = FastAPI(
    title="GPS Sales Audit Video Worker",
    version="0.5.4",
    description="Video metadata, GPS overlay OCR, and timestamp extraction worker.",
)

MAX_VIDEO_BYTES = 250 * 1024 * 1024
MAX_OCR_FRAMES = int(os.getenv("OCR_MAX_FRAMES", "90"))
OCR_SAMPLE_FPS = float(os.getenv("OCR_SAMPLE_FPS", "3"))
OCR_TIMEOUT_SECONDS = int(os.getenv("OCR_TIMEOUT_SECONDS", "12"))
OVERLAY_TIMEZONE = os.getenv("VIDEO_OVERLAY_TIMEZONE", "Asia/Jakarta")

COORDINATE_PATTERN = re.compile(
    r"(?P<lat_sign>[+\-−])?\s*(?P<lat>\d{1,2}[.,]\d{3,8})\s*(?P<lat_hemi>[NS])?"
    r"\s*[,;|:'’#\s]+\s*"
    r"(?P<lon_sign>[+\-−])?\s*(?P<lon>\d{1,3}[.,]\d{3,8})\s*(?P<lon_hemi>[EW])?",
    re.IGNORECASE,
)
MONTH_DATE_PATTERN = re.compile(
    r"\b(?P<month>Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|"
    r"Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
    r"\s+(?P<day>\d{1,2}),?\s+(?P<year>\d{4})\s+"
    r"(?P<hour>\d{1,2}):(?P<minute>\d{2}):(?P<second>\d{2})\b",
    re.IGNORECASE,
)
NUMERIC_DATE_PATTERN = re.compile(
    r"\b(?P<day>\d{1,2})[/-](?P<month>\d{1,2})[/-](?P<year>\d{4})\s+"
    r"(?P<hour>\d{1,2}):(?P<minute>\d{2}):(?P<second>\d{2})\b"
)


def find_binary(env_name: str, binary_name: str) -> str | None:
    configured = os.getenv(env_name)
    if configured and Path(configured).is_file():
        return configured
    return shutil.which(binary_name)


def find_ffprobe() -> str | None:
    return find_binary("FFPROBE_PATH", "ffprobe")


def find_ffmpeg() -> str | None:
    return find_binary("FFMPEG_PATH", "ffmpeg")


def find_tesseract() -> str | None:
    return find_binary("TESSERACT_PATH", "tesseract")


def normalize_tags(tags: dict[str, Any] | None) -> dict[str, str]:
    if not isinstance(tags, dict):
        return {}
    return {str(key).lower(): str(value) for key, value in tags.items() if value is not None}


def parse_iso6709(value: str) -> dict[str, float] | None:
    """Parse QuickTime location such as +07.1234+112.1234+000.000/."""
    match = re.search(
        r"([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?/?",
        value,
    )
    if not match:
        return None
    latitude = float(match.group(1))
    longitude = float(match.group(2))
    if -90 <= latitude <= 90 and -180 <= longitude <= 180:
        return {"latitude": latitude, "longitude": longitude}
    return None


def extract_gps_metadata(payload: dict[str, Any]) -> dict[str, Any] | None:
    candidates: list[tuple[str, str]] = []
    format_tags = normalize_tags(payload.get("format", {}).get("tags"))
    candidates.extend(format_tags.items())

    for stream in payload.get("streams", []):
        tags = normalize_tags(stream.get("tags"))
        candidates.extend(tags.items())

    known_latitude = None
    known_longitude = None
    source_tags: dict[str, str] = {}

    for key, value in candidates:
        if any(token in key for token in ("location", "gps", "iso6709", "latitude", "longitude")):
            source_tags[key] = value
        if "iso6709" in key or key in {"location", "location-eng"}:
            parsed = parse_iso6709(value)
            if parsed:
                return {
                    **parsed,
                    "source": "VIDEO_METADATA",
                    "metadata_tag": key,
                    "raw_value": value,
                }
        if "latitude" in key:
            try:
                known_latitude = float(value)
            except ValueError:
                pass
        if "longitude" in key:
            try:
                known_longitude = float(value)
            except ValueError:
                pass

    if known_latitude is not None and known_longitude is not None:
        if -90 <= known_latitude <= 90 and -180 <= known_longitude <= 180:
            return {
                "latitude": known_latitude,
                "longitude": known_longitude,
                "source": "VIDEO_METADATA",
                "metadata_tag": "separate latitude/longitude tags",
                "raw_tags": source_tags,
            }

    return None


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    from math import asin, cos, radians, sin, sqrt

    radius_m = 6_371_000
    d_lat = radians(lat2 - lat1)
    d_lon = radians(lon2 - lon1)
    a = sin(d_lat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(d_lon / 2) ** 2
    return 2 * radius_m * asin(sqrt(a))


def select_coordinate_consensus(
    observations: list[dict[str, Any]], radius_m: float = 75.0, minimum_ratio: float = 0.6
) -> dict[str, Any]:
    """Select a dense coordinate cluster instead of letting OCR outliers move the median."""
    if not observations:
        return {"status": "NOT_FOUND", "accepted_coordinate": None, "inlier_count": 0, "outlier_count": 0}

    # Use each observation as a candidate cluster centre, then retain the largest
    # neighbourhood within the configured radius. This is robust when one or more
    # frames misread a minus sign or a digit.
    clusters: list[list[int]] = []
    for index, candidate in enumerate(observations):
        members = [
            other_index
            for other_index, other in enumerate(observations)
            if haversine_m(
                float(candidate["latitude"]), float(candidate["longitude"]),
                float(other["latitude"]), float(other["longitude"]),
            ) <= radius_m
        ]
        clusters.append(members)

    best_members = max(clusters, key=lambda members: (len(members), -members[0]))
    inlier_count = len(best_members)
    outlier_count = len(observations) - inlier_count
    ratio = inlier_count / len(observations)

    for index, item in enumerate(observations):
        item["coordinate_consistent"] = index in best_members

    if len(observations) == 1:
        # Preserve a readable coordinate as a candidate. Verification against
        # GPS track/customer master remains a downstream responsibility.
        status = "SINGLE_OBSERVATION_CANDIDATE"
    elif inlier_count < 2 or ratio < minimum_ratio:
        status = "INCONSISTENT"
    elif outlier_count:
        status = "CONSISTENT_WITH_OUTLIERS"
    else:
        status = "CONSISTENT"

    accepted_coordinate = None
    if status in {"CONSISTENT", "CONSISTENT_WITH_OUTLIERS", "SINGLE_OBSERVATION_CANDIDATE"}:
        inliers = [observations[index] for index in best_members]
        accepted_coordinate = {
            "latitude": round(statistics.median(item["latitude"] for item in inliers), 7),
            "longitude": round(statistics.median(item["longitude"] for item in inliers), 7),
        }
        center_lat = accepted_coordinate["latitude"]
        center_lon = accepted_coordinate["longitude"]
        for item in observations:
            distance = haversine_m(center_lat, center_lon, item["latitude"], item["longitude"])
            item["distance_from_coordinate_median_m"] = round(distance, 2)

    return {
        "status": status,
        "accepted_coordinate": accepted_coordinate,
        "observation_count": len(observations),
        "inlier_count": inlier_count,
        "outlier_count": outlier_count,
        "consensus_ratio": round(ratio, 3),
        "radius_m": radius_m,
    }


def parse_coordinate_text(text: str) -> dict[str, float] | None:
    cleaned = text.replace("−", "-").replace("–", "-").replace("—", "-")
    # Tesseract may insert whitespace immediately after a decimal separator, e.g.
    # "-7. 2950S". Remove only whitespace between a digit, decimal separator,
    # and following digit; do not invent missing signs or digits.
    cleaned = re.sub(r"(?<=\d)([.,])\s+(?=\d)", r"\1", cleaned)
    # Geo Tracker overlays are frequently OCR'd with punctuation substitutions:
    # decimal point -> apostrophe/colon, plus sign -> # or apostrophe.
    cleaned = re.sub(r"(?<=\d)[’'`:] (?=\d)", ".", cleaned)
    cleaned = re.sub(r"(?<=\d)[’'`:](?=\d)", ".", cleaned)
    cleaned = re.sub(r"(?<![A-Za-z0-9])[#＃](?=\s*\d{1,3}[.,'’`]\d)", "+", cleaned)
    cleaned = re.sub(r"(?<![A-Za-z0-9])[’'`](?=\s*\d{1,3}[.,]\d)", "+", cleaned)
    match = COORDINATE_PATTERN.search(cleaned)
    if not match:
        return None

    lat_value = float(match.group("lat").replace(",", "."))
    lon_value = float(match.group("lon").replace(",", "."))
    lat_sign = match.group("lat_sign")
    lon_sign = match.group("lon_sign")
    lat_hemi = (match.group("lat_hemi") or "").upper()
    lon_hemi = (match.group("lon_hemi") or "").upper()

    if lat_hemi == "S":
        latitude = -abs(lat_value)
    elif lat_hemi == "N":
        latitude = abs(lat_value)
    else:
        latitude = -abs(lat_value) if lat_sign in {"-", "−"} else lat_value

    if lon_hemi == "W":
        longitude = -abs(lon_value)
    elif lon_hemi == "E":
        longitude = abs(lon_value)
    else:
        longitude = -abs(lon_value) if lon_sign in {"-", "−"} else lon_value

    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        return None

    # Latitude must carry an explicit sign or hemisphere. This prevents an OCR
    # error that drops the leading minus from turning a southern latitude positive.
    if not (lat_sign or lat_hemi):
        return None

    return {"latitude": latitude, "longitude": longitude}


def parse_overlay_timestamp(text: str) -> str | None:
    month_match = MONTH_DATE_PATTERN.search(text)
    try:
        if month_match:
            month_lookup = {
                "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
                "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
            }
            month_number = month_lookup[month_match.group("month")[:3].lower()]
            parsed = datetime(
                int(month_match.group("year")),
                month_number,
                int(month_match.group("day")),
                int(month_match.group("hour")),
                int(month_match.group("minute")),
                int(month_match.group("second")),
            )
        else:
            numeric_match = NUMERIC_DATE_PATTERN.search(text)
            if not numeric_match:
                return None
            parsed = datetime(
                int(numeric_match.group("year")),
                int(numeric_match.group("month")),
                int(numeric_match.group("day")),
                int(numeric_match.group("hour")),
                int(numeric_match.group("minute")),
                int(numeric_match.group("second")),
            )
        try:
            zone = ZoneInfo(OVERLAY_TIMEZONE)
        except ZoneInfoNotFoundError:
            zone = ZoneInfo("Asia/Jakarta")
        return parsed.replace(tzinfo=zone).isoformat()
    except ValueError:
        return None


def prepare_overlay_crop(frame_path: Path, output_path: Path, crop_variant: int) -> None:
    with Image.open(frame_path) as original:
        image = ImageOps.exif_transpose(original).convert("L")
        width, height = image.size

        if crop_variant == 0:
            # Geo Tracker overlay in the supplied sample videos appears at bottom-right.
            box = (int(width * 0.35), int(height * 0.91), width, height)
            scale = 4
        elif crop_variant == 1:
            box = (int(width * 0.25), int(height * 0.88), width, height)
            scale = 3
        elif crop_variant == 2:
            box = (0, int(height * 0.90), width, height)
            scale = 3
        elif crop_variant == 3:
            # Some overlay layouts move left/up or add address lines below GPS.
            box = (0, int(height * 0.72), width, height)
            scale = 3
        elif crop_variant == 4:
            box = (int(width * 0.20), int(height * 0.68), width, height)
            scale = 4
        else:
            box = (0, int(height * 0.80), int(width * 0.82), height)
            scale = 4

        crop = image.crop(box)
        crop = crop.resize((max(1, crop.width * scale), max(1, crop.height * scale)))
        crop = ImageOps.autocontrast(crop)
        crop = ImageEnhance.Contrast(crop).enhance(2.4)
        crop = ImageEnhance.Sharpness(crop).enhance(2.5)
        crop.save(output_path)


def run_tesseract(image_path: Path, tesseract: str, psm: int = 6) -> tuple[str, float | None]:
    process = subprocess.run(
        [tesseract, str(image_path), "stdout", "-l", "eng", "--psm", str(psm), "tsv"],
        capture_output=True,
        text=True,
        timeout=OCR_TIMEOUT_SECONDS,
        check=False,
    )
    if process.returncode != 0:
        return "", None

    rows = csv.DictReader(io.StringIO(process.stdout), delimiter="\t")
    tokens: list[str] = []
    confidences: list[float] = []
    for row in rows:
        token = (row.get("text") or "").strip()
        if token:
            tokens.append(token)
            try:
                confidence = float(row.get("conf", "-1"))
                if confidence >= 0:
                    confidences.append(confidence)
            except ValueError:
                pass

    mean_confidence = round(statistics.mean(confidences), 1) if confidences else None
    return " ".join(tokens), mean_confidence


def select_timestamp_consensus(observations: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    timed = sorted([item for item in observations if item.get("timestamp")],
                   key=lambda item: float(item.get("frame_time_seconds", 0)))
    if not timed:
        return [], {"status": "NOT_FOUND", "accepted_count": 0, "rejected_count": 0}
    groups: dict[str, list[dict[str, Any]]] = {}
    for item in timed:
        try:
            key = datetime.fromisoformat(item["timestamp"]).date().isoformat()
        except (TypeError, ValueError):
            continue
        groups.setdefault(key, []).append(item)
    if not groups:
        return [], {"status": "INVALID", "accepted_count": 0, "rejected_count": len(timed)}
    ranked = sorted(groups.items(), key=lambda pair: (
        len(pair[1]),
        statistics.mean(float(x.get("timestamp_ocr_confidence_percent") or 0) for x in pair[1]),
        -float(pair[1][0].get("frame_time_seconds", 0))), reverse=True)
    selected_date, candidates = ranked[0]
    accepted: list[dict[str, Any]] = []
    prev_dt: datetime | None = None
    prev_frame: float | None = None
    for item in candidates:
        dt = datetime.fromisoformat(item["timestamp"])
        frame = float(item.get("frame_time_seconds", 0))
        if prev_dt is not None and prev_frame is not None:
            frame_delta = frame - prev_frame
            time_delta = (dt - prev_dt).total_seconds()
            if time_delta < 0 or abs(time_delta - frame_delta) > max(5.0, frame_delta * 2.0):
                continue
        accepted.append(item)
        prev_dt, prev_frame = dt, frame
    required = 1 if len(timed) == 1 else max(2, len(timed) // 2 + 1)
    status = "CONSENSUS" if len(accepted) >= required else "INSUFFICIENT_CONSENSUS"
    if status != "CONSENSUS":
        accepted = []
    return accepted, {
        "status": status,
        "selected_date": selected_date if accepted else None,
        "accepted_count": len(accepted),
        "rejected_count": len(timed) - len(accepted),
        "observed_dates": {key: len(value) for key, value in groups.items()},
        "method": "MAJORITY_DATE_AND_FRAME_TIMELINE",
    }


def timestamp_progression(observations: list[dict[str, Any]]) -> dict[str, Any]:
    timed = [item for item in observations if item.get("timestamp")]
    if len(timed) < 2:
        return {"status": "INSUFFICIENT_OBSERVATIONS", "checked_pairs": 0}

    deltas: list[dict[str, float]] = []
    consistent_pairs = 0
    for previous, current in zip(timed, timed[1:]):
        video_delta = float(current["frame_time_seconds"]) - float(previous["frame_time_seconds"])
        fromiso = datetime.fromisoformat
        overlay_delta = (fromiso(current["timestamp"]) - fromiso(previous["timestamp"])).total_seconds()
        error = abs(overlay_delta - video_delta)
        deltas.append({"video_delta_seconds": round(video_delta, 2), "overlay_delta_seconds": round(overlay_delta, 2), "difference_seconds": round(error, 2)})
        if overlay_delta >= 0 and error <= max(3.0, video_delta * 0.5):
            consistent_pairs += 1

    status = "CONSISTENT" if consistent_pairs == len(deltas) else "INCONSISTENT"
    return {"status": status, "checked_pairs": len(deltas), "consistent_pairs": consistent_pairs, "pairs": deltas[:20]}


def extract_overlay_ocr(video_path: str, duration_seconds: float | None, shared_frame_paths: list[Path] | None = None, shared_sample_fps: float | None = None) -> dict[str, Any]:
    ffmpeg = find_ffmpeg()
    tesseract = find_tesseract()
    if not ffmpeg and not shared_frame_paths:
        return {"status": "UNAVAILABLE", "reason": "FFmpeg tidak ditemukan."}
    if not tesseract:
        return {"status": "UNAVAILABLE", "reason": "Tesseract OCR tidak ditemukan."}

    duration = max(0.1, float(duration_seconds or 1.0))
    sample_fps = max(0.01, float(shared_sample_fps or min(OCR_SAMPLE_FPS, MAX_OCR_FRAMES / duration)))

    with tempfile.TemporaryDirectory(prefix="gps-audit-ocr-") as working_dir:
        working = Path(working_dir)
        if shared_frame_paths:
            # CV owns frame extraction. OCR consumes those exact frames and must not
            # invoke FFmpeg a second time on the normal path.
            frame_paths = list(shared_frame_paths)
            sample_fps = float(shared_sample_fps or sample_fps)
        else:
            frame_pattern = working / "frame-%03d.jpg"
            try:
                process = subprocess.run(
                    [ffmpeg, "-hide_banner", "-loglevel", "error", "-i", video_path,
                     "-vf", f"fps={sample_fps:.8f}", "-frames:v", str(MAX_OCR_FRAMES),
                     "-q:v", "2", str(frame_pattern)],
                    capture_output=True, text=True,
                    timeout=max(60, int(duration * 2)), check=False,
                )
            except subprocess.TimeoutExpired:
                return {"status": "TIMEOUT", "reason": "Ekstraksi frame OCR melewati batas waktu."}
            if process.returncode != 0:
                return {"status": "FAILED", "reason": process.stderr[-1000:] or "FFmpeg gagal mengekstrak frame."}
            frame_paths = sorted(working.glob("frame-*.jpg"))
        if not frame_paths:
            return {"status": "NOT_FOUND", "reason": "Tidak ada frame untuk OCR."}
        # OCR a maximum of 12 temporally distributed CV frames. Preserve the
        # original frame indices so the overlay timestamp timeline remains valid.
        if len(frame_paths) > 12:
            selected_indices = sorted({round(i * (len(frame_paths) - 1) / 11) for i in range(12)})
            selected_frame_paths = [frame_paths[i] for i in selected_indices]
        else:
            selected_frame_paths = frame_paths
        observations: list[dict[str, Any]] = []
        frame_ocr_diagnostics: list[dict[str, Any]] = []
        frames_with_ocr_text = 0
        ocr_attempts_total = 0
        ocr_fallback_frames = 0
        ocr_started = time.perf_counter()

        for index, frame_path in enumerate(selected_frame_paths):
            original_index = frame_paths.index(frame_path)
            frame_time = original_index / sample_fps
            best_coordinate: dict[str, float] | None = None
            best_coordinate_confidence: float | None = None
            best_coordinate_text = ""
            best_timestamp: str | None = None
            best_timestamp_confidence: float | None = None
            best_timestamp_text = ""
            best_raw_text = ""
            best_raw_confidence: float | None = None
            frame_had_text = False

            # Staged OCR: try the two most likely overlay crops with the two most
            # useful segmentation modes first. Expand to the full legacy search only
            # when either coordinate or timestamp is still missing. This preserves
            # the fallback path for difficult overlays while avoiding 24 OCR calls
            # on ordinary frames that can be read early.
            primary_plan = ((0, (6,)), (1, (6, 11)))
            # Keep fallback bounded: two alternate crops, two segmentation modes.
            fallback_plan = ((2, (6, 11)), (3, (6, 11)))
            frame_attempts = 0
            for plan in (primary_plan, fallback_plan):
                if plan is fallback_plan and best_coordinate is not None and best_timestamp is not None:
                    break
                if plan is fallback_plan:
                    ocr_fallback_frames += 1
                for crop_variant, psms in plan:
                    crop_path = working / f"crop-{index:03d}-{crop_variant}.png"
                    try:
                        prepare_overlay_crop(frame_path, crop_path, crop_variant)
                    except OSError:
                        continue
                    for psm in psms:
                        frame_attempts += 1
                        try:
                            text, mean_confidence = run_tesseract(crop_path, tesseract, psm)
                        except (OSError, subprocess.TimeoutExpired):
                            continue
                        if text:
                            frame_had_text = True
                            if not best_raw_text or (mean_confidence or 0) > (best_raw_confidence or 0):
                                best_raw_text = text
                                best_raw_confidence = mean_confidence
                        coordinate = parse_coordinate_text(text)
                        overlay_timestamp = parse_overlay_timestamp(text)
                        if coordinate and (best_coordinate is None or (mean_confidence or 0) > (best_coordinate_confidence or 0)):
                            best_coordinate = coordinate
                            best_coordinate_confidence = mean_confidence
                            best_coordinate_text = text
                        if overlay_timestamp and (best_timestamp is None or (mean_confidence or 0) > (best_timestamp_confidence or 0)):
                            best_timestamp = overlay_timestamp
                            best_timestamp_confidence = mean_confidence
                            best_timestamp_text = text
                    if best_coordinate is not None and best_timestamp is not None:
                        break
            ocr_attempts_total += frame_attempts

            if frame_had_text:
                frames_with_ocr_text += 1
            frame_ocr_diagnostics.append({
                "frame_time_seconds": round(frame_time, 2),
                "raw_text": best_raw_text,
                "ocr_mean_word_confidence_percent": best_raw_confidence,
                "coordinate_parsed": best_coordinate is not None,
                "timestamp_parsed": best_timestamp is not None,
            })

            if best_coordinate or best_timestamp:
                raw_text_parts = [part for part in (best_timestamp_text, best_coordinate_text) if part]
                raw_text = " | ".join(dict.fromkeys(raw_text_parts))
                confidence_values = [value for value in (best_coordinate_confidence, best_timestamp_confidence) if value is not None]
                observation: dict[str, Any] = {
                    "frame_time_seconds": round(frame_time, 2),
                    "raw_text": raw_text,
                    "ocr_mean_word_confidence_percent": round(statistics.mean(confidence_values), 1) if confidence_values else None,
                }
                if best_coordinate:
                    observation.update(best_coordinate)
                if best_timestamp:
                    observation["timestamp"] = best_timestamp
                    observation["timestamp_ocr_confidence_percent"] = best_timestamp_confidence
                observations.append(observation)

            # Stop once three independent CV frames agree on the same coordinate
            # cluster. This prevents repeated OCR on redundant frames.
            coordinate_so_far = [item for item in observations if "latitude" in item and "longitude" in item]
            if len(coordinate_so_far) >= 3:
                latest = coordinate_so_far[-1]
                agreeing = sum(
                    1 for item in coordinate_so_far
                    if haversine_m(latest["latitude"], latest["longitude"], item["latitude"], item["longitude"]) <= 75.0
                )
                timestamp_count = sum(1 for item in observations if item.get("timestamp"))
                if agreeing >= 3 and timestamp_count >= 2:
                    break

        coordinate_observations = [item for item in observations if "latitude" in item and "longitude" in item]
        timestamp_observations = [item for item in observations if item.get("timestamp")]

        if not coordinate_observations and not timestamp_observations:
            return {
                "status": "NOT_FOUND",
                "engine": "Tesseract OCR",
                "sample_fps": round(sample_fps, 4),
                "configured_sample_fps": OCR_SAMPLE_FPS,
                "max_frames": MAX_OCR_FRAMES,
                "duration_seconds_used": round(duration, 3),
                "ocr_attempts": ocr_attempts_total,
                "fallback_frames": ocr_fallback_frames,
                "processing_duration_seconds": round(time.perf_counter() - ocr_started, 3),
                "frames_analyzed": len(frame_ocr_diagnostics),
                "frames_available": len(frame_paths),
                "frame_source": "CV_EXTRACTED_FRAMES" if shared_frame_paths else "OCR_FALLBACK_FFmpeg",
                "frames_with_ocr_text": frames_with_ocr_text,
                "observations": [],
                "frame_ocr_diagnostics": frame_ocr_diagnostics,
                "reason": "Koordinat dan timestamp overlay tidak berhasil dikenali pada area bawah video.",
            }

        coordinate_analysis = select_coordinate_consensus(coordinate_observations)
        consistency_status = coordinate_analysis["status"]
        coordinate_summary = None
        if coordinate_analysis["accepted_coordinate"]:
            coordinate_summary = {
                **coordinate_analysis["accepted_coordinate"],
                "source": "VIDEO_OVERLAY_OCR",
                "observation_count": coordinate_analysis["observation_count"],
                "inlier_count": coordinate_analysis["inlier_count"],
                "outlier_count": coordinate_analysis["outlier_count"],
                "consistency_status": consistency_status,
                "consensus_ratio": coordinate_analysis["consensus_ratio"],
                "consensus_radius_m": coordinate_analysis["radius_m"],
                "max_observed_deviation_m": max(
                    (item.get("distance_from_coordinate_median_m", 0) for item in coordinate_observations),
                    default=0,
                ),
            }

        selected_timestamps, timestamp_selection = select_timestamp_consensus(timestamp_observations)
        timestamp_values = [datetime.fromisoformat(item["timestamp"]) for item in selected_timestamps]
        timestamp_range = None
        if timestamp_values:
            timestamp_range = {
                "first": timestamp_values[0].isoformat(),
                "last": timestamp_values[-1].isoformat(),
            }

        return {
            "status": "FOUND" if coordinate_observations or timestamp_observations else "NOT_FOUND",
            "engine": "Tesseract OCR",
            "timezone": OVERLAY_TIMEZONE,
            "timezone_is_assumption": True,
            "sample_fps": round(sample_fps, 4),
            "configured_sample_fps": OCR_SAMPLE_FPS,
            "max_frames": MAX_OCR_FRAMES,
            "duration_seconds_used": round(duration, 3),
            "ocr_attempts": ocr_attempts_total,
            "fallback_frames": ocr_fallback_frames,
            "processing_duration_seconds": round(time.perf_counter() - ocr_started, 3),
            "frames_analyzed": len(frame_ocr_diagnostics),
            "frames_available": len(frame_paths),
            "frame_source": "CV_EXTRACTED_FRAMES" if shared_frame_paths else "OCR_FALLBACK_FFmpeg",
            "frames_with_ocr_text": frames_with_ocr_text,
            "coordinate": coordinate_summary,
            "coordinate_analysis": coordinate_analysis,
            "timestamp_range": timestamp_range,
            "timestamp_progression": timestamp_progression(selected_timestamps),
            "timestamp_selection": timestamp_selection,
            "observations": observations[:MAX_OCR_FRAMES],
            "frame_ocr_diagnostics": frame_ocr_diagnostics[:MAX_OCR_FRAMES],
        }


@app.get("/health")
def health() -> dict[str, Any]:
    ffprobe = find_ffprobe()
    ffmpeg = find_ffmpeg()
    tesseract = find_tesseract()
    try:
        from .computer_vision import computer_vision_model_status
        cv_status = computer_vision_model_status()
    except Exception as error:
        cv_status = {"opencv_available": False, "error": str(error)}
    return {
        "status": "ok",
        "service": "gps-sales-audit-video-worker",
        "version": "0.5.5",
        "ffprobe_available": ffprobe is not None,
        "ffprobe_path": ffprobe,
        "ffmpeg_available": ffmpeg is not None,
        "ffmpeg_path": ffmpeg,
        "tesseract_available": tesseract is not None,
        "tesseract_path": tesseract,
        "ocr_sample_fps": OCR_SAMPLE_FPS,
        "ocr_max_frames": MAX_OCR_FRAMES,
        "overlay_timezone": OVERLAY_TIMEZONE,
        "computer_vision": cv_status,
    }


@app.post("/computer-vision")
async def computer_vision_video(file: UploadFile = File(...)) -> dict[str, Any]:
    request_started = time.perf_counter()
    upload_started = time.perf_counter()
    filename = file.filename or "uploaded-video.mp4"
    suffix = Path(filename).suffix.lower() or ".mp4"
    allowed = {".mp4", ".mov", ".m4v", ".3gp", ".mkv", ".webm"}
    if suffix not in allowed:
        raise HTTPException(status_code=400, detail=f"Unsupported video extension: {suffix}")

    temp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as temp_file:
            temp_path = temp_file.name
            total_size = 0
            while chunk := await file.read(1024 * 1024):
                total_size += len(chunk)
                if total_size > MAX_VIDEO_BYTES:
                    raise HTTPException(status_code=413, detail="Ukuran video melebihi batas 250 MB.")
                temp_file.write(chunk)

        upload_duration = time.perf_counter() - upload_started
        try:
            from .computer_vision import analyze_video_computer_vision
        except Exception as error:
            raise HTTPException(status_code=503, detail=f"Computer Vision belum siap: {error}") from error

        try:
            def run_shared_frame_ocr(frame_paths: list[Path], sample_fps: float, duration: float | None) -> dict[str, Any]:
                return extract_overlay_ocr(temp_path, duration, frame_paths, sample_fps)
            result = await asyncio.to_thread(analyze_video_computer_vision, temp_path, filename, None, run_shared_frame_ocr)
        except Exception as error:
            raise HTTPException(status_code=422, detail=f"Computer Vision gagal menganalisis video: {error}") from error
        result["sizeBytes"] = total_size
        result["pipelinePerformance"] = {
            "uploadAndTempWriteSeconds": round(upload_duration, 3),
            "computerVisionSeconds": result.get("processingDurationSeconds"),
            "requestTotalSeconds": round(time.perf_counter() - request_started, 3),
            "unaccountedSeconds": round(max(0.0, time.perf_counter() - request_started - upload_duration - float(result.get("processingDurationSeconds") or 0)), 3),
        }
        return result
    finally:
        if temp_path and os.path.exists(temp_path):
            os.unlink(temp_path)
        await file.close()


@app.post("/probe")
async def probe_video(file: UploadFile = File(...), skip_ocr: bool = False) -> dict[str, Any]:
    request_started = time.perf_counter()
    upload_started = time.perf_counter()
    filename = file.filename or "uploaded-video.mp4"
    suffix = Path(filename).suffix.lower() or ".mp4"
    allowed = {".mp4", ".mov", ".m4v", ".3gp", ".mkv", ".webm"}
    if suffix not in allowed:
        raise HTTPException(status_code=400, detail=f"Unsupported video extension: {suffix}")

    ffprobe = find_ffprobe()
    if not ffprobe:
        raise HTTPException(status_code=503, detail="FFprobe tidak ditemukan. Install FFmpeg dan pastikan ffprobe ada di PATH.")

    temp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as temp_file:
            temp_path = temp_file.name
            total_size = 0
            while chunk := await file.read(1024 * 1024):
                total_size += len(chunk)
                if total_size > MAX_VIDEO_BYTES:
                    raise HTTPException(status_code=413, detail="Ukuran video melebihi batas 250 MB.")
                temp_file.write(chunk)

        upload_duration = time.perf_counter() - upload_started
        probe_started = time.perf_counter()
        process = subprocess.run(
            [
                ffprobe,
                "-v", "error",
                "-print_format", "json",
                "-show_format",
                "-show_streams",
                temp_path,
            ],
            capture_output=True,
            text=True,
            timeout=45,
            check=False,
        )
        if process.returncode != 0:
            raise HTTPException(status_code=422, detail=f"FFprobe gagal membaca video: {process.stderr[-1200:]}")

        payload = json.loads(process.stdout)
        video_stream = next((stream for stream in payload.get("streams", []) if stream.get("codec_type") == "video"), {})
        audio_stream = next((stream for stream in payload.get("streams", []) if stream.get("codec_type") == "audio"), None)
        format_info = payload.get("format", {})
        format_tags = normalize_tags(format_info.get("tags"))
        video_tags = normalize_tags(video_stream.get("tags"))
        creation_time = format_tags.get("creation_time") or video_tags.get("creation_time")
        duration_seconds = float(format_info["duration"]) if format_info.get("duration") else None
        gps_metadata = extract_gps_metadata(payload)

        probe_duration = time.perf_counter() - probe_started
        ocr_started = time.perf_counter()
        overlay_ocr: dict[str, Any] | None = None
        final_coordinate: dict[str, Any] | None = gps_metadata
        # If GPS tags are missing, OCR is the coordinate fallback. If recording
        # time is missing, OCR can also recover the visible timestamp overlay.
        if (not gps_metadata or not creation_time) and not skip_ocr:
            overlay_ocr = extract_overlay_ocr(temp_path, duration_seconds)
            if not gps_metadata and overlay_ocr.get("coordinate"):
                final_coordinate = overlay_ocr["coordinate"]

        overlay_timestamp = None
        if overlay_ocr and overlay_ocr.get("timestamp_range"):
            overlay_timestamp = overlay_ocr["timestamp_range"].get("first")

        gps_extraction_status = (
            "FOUND_METADATA" if gps_metadata
            else "FOUND_OVERLAY_OCR" if final_coordinate
            else "NOT_FOUND"
        )
        ocr_duration = time.perf_counter() - ocr_started
        return {
            "filename": filename,
            "size_bytes": total_size,
            "pipeline_performance": {
                "upload_and_temp_write_seconds": round(upload_duration, 3),
                "ffprobe_seconds": round(probe_duration, 3),
                "overlay_ocr_seconds": round(ocr_duration, 3),
                "request_total_seconds": round(time.perf_counter() - request_started, 3),
            },
            "container": format_info.get("format_name"),
            "duration_seconds": duration_seconds,
            "bit_rate": int(format_info["bit_rate"]) if format_info.get("bit_rate", "").isdigit() else None,
            "creation_time": creation_time,
            # The in-frame timestamp marks the actual recording timeline in these
            # Geo Tracker samples; container creation_time can represent mux/finalize time.
            "recording_timestamp": overlay_timestamp or creation_time,
            "recording_timestamp_source": "VIDEO_OVERLAY_OCR" if overlay_timestamp else "VIDEO_METADATA" if creation_time else None,
            "video": {
                "codec": video_stream.get("codec_name"),
                "width": video_stream.get("width"),
                "height": video_stream.get("height"),
                "frame_rate": video_stream.get("avg_frame_rate"),
            },
            "has_audio": audio_stream is not None,
            "gps_metadata": gps_metadata,
            "gps_extraction": {
                "status": gps_extraction_status,
                "source": final_coordinate.get("source") if final_coordinate else None,
                "coordinate": final_coordinate,
                "overlay_ocr": overlay_ocr,
            },
            "metadata_tags": {
                "format": format_tags,
                "video_stream": video_tags,
            },
            "limitations": [
                "Koordinat hasil OCR berasal dari tulisan overlay pada frame, bukan GPS metadata yang diverifikasi secara kriptografis.",
                "Timezone overlay diasumsikan Asia/Jakarta kecuali konfigurasi VIDEO_OVERLAY_TIMEZONE diubah.",
                "Hasil OCR harus dicocokkan dengan Customer Master dan GPS track sebelum kunjungan dinyatakan valid.",
            ],
        }
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=408, detail="FFprobe timeout saat membaca video.")
    except json.JSONDecodeError:
        raise HTTPException(status_code=422, detail="Output FFprobe tidak valid.")
    finally:
        if temp_path and os.path.exists(temp_path):
            os.unlink(temp_path)
        await file.close()
