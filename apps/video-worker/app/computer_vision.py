from __future__ import annotations

import base64
import importlib.util
import json
import os
import re
import subprocess
import shutil
import tempfile
import time
import threading
from functools import lru_cache
from pathlib import Path
from typing import Any

import cv2
import numpy as np


DEFAULT_POSTER_DIR = Path(__file__).resolve().parent.parent / "assets" / "posters"
MODEL_DIR = Path(os.getenv("CV_MODELS_DIR", str(Path(__file__).resolve().parent.parent / "models")))
POSTER_DIR = Path(os.getenv("CV_POSTERS_DIR", str(DEFAULT_POSTER_DIR)))
CV_SAMPLE_FPS = max(0.1, float(os.getenv("CV_SAMPLE_FPS", "2")))  # 0.5-second interval
CV_MAX_FRAMES = max(1, min(240, int(os.getenv("CV_MAX_FRAMES", "240"))))
CV_VEHICLE_CONFIDENCE = max(0.10, min(0.95, float(os.getenv("CV_VEHICLE_CONFIDENCE", "0.30"))))
POSTER_VEHICLE_OVERLAP_THRESHOLD = max(0.20, min(0.95, float(os.getenv("POSTER_VEHICLE_OVERLAP_THRESHOLD", "0.50"))))

POSTER_FILES = {
    "banner_pb": "banner_pb.jpeg",
    "poster_pb": "poster_pb.jpeg",
    "poster_pl": "poster_pl.jpeg",
}

# Exact labels from the official Places365 category list after removing its
# alphabetical prefix (e.g. /g/general_store/indoor -> general_store/indoor).
# These are scene hints, not a definitive classifier for a customer's shop.
SHOP_SCENE_TERMS = (
    "bakery/shop",
    "butchers_shop",
    "candy_store",
    "clothing_store",
    "delicatessen",
    "department_store",
    "drugstore",
    "fabric_store",
    "flea_market/indoor",
    "florist_shop/indoor",
    "general_store/indoor",
    "general_store/outdoor",
    "gift_shop",
    "hardware_store",
    "ice_cream_parlor",
    "jewelry_shop",
    "market/indoor",
    "market/outdoor",
    "pet_shop",
    "pharmacy",
    "shoe_shop",
    "shopfront",
    "shopping_mall/indoor",
    "supermarket",
    "toyshop",
)


def parse_places365_category_line(line: str) -> str | None:
    """Return a normalized Places365 label from '/g/general_store/indoor 160'."""
    value = line.strip()
    if not value:
        return None
    match = re.match(r"^/[a-z]/(.+?)\s+\d+$", value, flags=re.IGNORECASE)
    if match:
        return match.group(1).strip()
    # Be tolerant of a category file variant without the alphabetical prefix.
    match = re.match(r"^/?(.+?)\s+\d+$", value)
    return match.group(1).strip(" /") if match else None


def _find_ffmpeg() -> str | None:
    configured = os.getenv("FFMPEG_PATH")
    if configured and Path(configured).is_file():
        return configured
    return shutil.which("ffmpeg")


def _safe_status_path(value: str | None) -> Path | None:
    if not value:
        return None
    path = Path(value)
    return path if path.is_file() else None


def _extract_frames(video_path: str, duration_seconds: float | None) -> tuple[list[Path], Path, float]:
    ffmpeg = _find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError("FFmpeg tidak ditemukan.")

    working = Path(tempfile.mkdtemp(prefix="gps-audit-cv-"))
    duration = max(0.1, float(duration_seconds or 1.0))
    sample_fps = min(CV_SAMPLE_FPS, CV_MAX_FRAMES / duration)
    sample_fps = max(0.05, sample_fps)
    output = working / "frame-%03d.jpg"

    process = subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel", "error",
            "-i", video_path,
            "-vf", f"fps={sample_fps:.8f},scale='min(1280,iw)':-2",
            "-frames:v", str(CV_MAX_FRAMES),
            "-q:v", "3",
            str(output),
        ],
        capture_output=True,
        text=True,
        timeout=max(60, int(duration * 3)),
        check=False,
    )
    if process.returncode != 0:
        raise RuntimeError(process.stderr[-1000:] or "FFmpeg gagal mengekstrak frame Computer Vision.")
    frames = sorted(working.glob("frame-*.jpg"))
    if not frames:
        raise RuntimeError("Tidak ada frame yang berhasil diekstrak dari video.")
    return frames, working, sample_fps


@lru_cache(maxsize=1)
def _poster_reference_features() -> tuple[dict[str, tuple[np.ndarray, list[Any], np.ndarray]], str]:
    if not hasattr(cv2, "SIFT_create"):
        raise RuntimeError("OpenCV build tidak menyediakan SIFT. Gunakan opencv-python-headless versi 4.5 atau lebih baru.")

    sift = cv2.SIFT_create(nfeatures=2600, contrastThreshold=0.018, edgeThreshold=12)
    references: dict[str, tuple[np.ndarray, list[Any], np.ndarray]] = {}
    missing: list[str] = []
    for label, filename in POSTER_FILES.items():
        path = POSTER_DIR / filename
        image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        if image is None:
            missing.append(label)
            continue
        enhanced = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(image)
        keypoints, descriptors = sift.detectAndCompute(enhanced, None)
        if descriptors is None or len(keypoints) < 20:
            missing.append(label)
            continue
        references[label] = (enhanced, keypoints, descriptors)

    if missing:
        raise RuntimeError(f"Referensi poster tidak lengkap/tidak terbaca: {', '.join(missing)}")
    return references, "SIFT + CLAHE + multi-scale local feature matching + homography RANSAC"


def _frame_feature_variants(frame: np.ndarray, sift: Any) -> list[tuple[str, float, list[Any], np.ndarray]]:
    """Extract features at native and enlarged scales to recover small/far posters."""
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    enhanced = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
    variants = []
    for scale in (1.0, 1.5):
        working = enhanced if scale == 1.0 else cv2.resize(
            enhanced, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC
        )
        keypoints, descriptors = sift.detectAndCompute(working, None)
        if descriptors is None or len(keypoints) < 10:
            continue
        if scale != 1.0:
            keypoints = [cv2.KeyPoint(
                kp.pt[0] / scale, kp.pt[1] / scale, kp.size / scale,
                kp.angle, kp.response, kp.octave, kp.class_id,
            ) for kp in keypoints]
        variants.append(("CLAHE", scale, keypoints, descriptors))
    return variants


def _match_reference_to_frame(
    frame_keypoints: list[Any],
    frame_descriptors: np.ndarray,
    frame: np.ndarray,
    reference: tuple[np.ndarray, list[Any], np.ndarray],
    matcher: Any,
) -> dict[str, Any] | None:
    ref_image, ref_keypoints, ref_descriptors = reference
    pairs = matcher.knnMatch(ref_descriptors, frame_descriptors, k=2)
    good = [first for first, second in pairs if first.distance < 0.72 * second.distance]
    if len(good) < 8:
        return None

    source = np.float32([ref_keypoints[item.queryIdx].pt for item in good]).reshape(-1, 1, 2)
    target = np.float32([frame_keypoints[item.trainIdx].pt for item in good]).reshape(-1, 1, 2)
    homography, mask = cv2.findHomography(source, target, cv2.RANSAC, 5.0)
    if homography is None or mask is None:
        return None

    inliers = int(mask.sum())
    inlier_ratio = inliers / max(1, len(good))
    ref_height, ref_width = ref_image.shape[:2]
    polygon = cv2.perspectiveTransform(
        np.float32([[[0, 0], [ref_width, 0], [ref_width, ref_height], [0, ref_height]]]),
        homography,
    )[0]
    frame_height, frame_width = frame.shape[:2]
    area_ratio = abs(cv2.contourArea(polygon.astype(np.float32))) / max(1, frame_height * frame_width)
    box_x, box_y, box_width, box_height = cv2.boundingRect(polygon.astype(np.float32))
    visible_x1 = max(0, box_x)
    visible_y1 = max(0, box_y)
    visible_x2 = min(frame_width, box_x + box_width)
    visible_y2 = min(frame_height, box_y + box_height)
    visible_box = {
        "x": visible_x1,
        "y": visible_y1,
        "width": max(0, visible_x2 - visible_x1),
        "height": max(0, visible_y2 - visible_y1),
    }
    aspect = box_width / max(1, box_height)
    intersects_frame = (
        box_x + box_width > 0 and box_y + box_height > 0
        and box_x < frame_width and box_y < frame_height
    )
    geometry_valid = (
        0.008 <= area_ratio <= 0.65
        and box_width >= 28 and box_height >= 28
        and 0.25 <= aspect <= 5.8
        and intersects_frame
    )

    # Verify that the full warped reference also resembles the target pixels.
    # Local-feature-only matching can confuse PB and PL artwork because they
    # share logos, gold backgrounds and typography.
    appearance_correlation = -1.0
    if geometry_valid:
        warped_reference = cv2.warpPerspective(ref_image, homography, (frame_width, frame_height))
        mask = np.zeros((frame_height, frame_width), dtype=np.uint8)
        cv2.fillConvexPoly(mask, polygon.astype(np.int32), 255)
        source_pixels = warped_reference[mask > 0].astype(np.float32)
        target_pixels = frame[mask > 0].astype(np.float32)
        if source_pixels.size > 100 and source_pixels.std() > 1e-3 and target_pixels.std() > 1e-3:
            appearance_correlation = float(np.corrcoef(source_pixels, target_pixels)[0, 1])
        else:
            appearance_correlation = -1.0
    appearance_factor = max(0.0, min(1.0, (appearance_correlation - 0.15) / 0.65))
    score = inliers * inlier_ratio * min(1.0, area_ratio / 0.10) * appearance_factor if geometry_valid else 0.0
    return {
        "inliers": inliers,
        "goodMatches": len(good),
        "inlierRatio": round(inlier_ratio, 4),
        "projectedAreaRatio": round(area_ratio, 5),
        "geometryValid": geometry_valid,
        "appearanceCorrelation": round(appearance_correlation, 4),
        "matchScore": round(score, 4),
        "boundingBox": {"x": box_x, "y": box_y, "width": box_width, "height": box_height},
        "visibleBoundingBox": visible_box,
        "frameSize": {"width": frame_width, "height": frame_height},
    }


def _evaluate_poster_reference(reference_name: str, observations: list[dict[str, Any]]) -> dict[str, Any]:
    """Evaluate one poster reference independently so another reference cannot suppress it."""
    observations = sorted(observations, key=lambda item: item["matchScore"], reverse=True)
    qualifying = [
        item for item in observations
        if item["inliers"] >= 12
        and item["inlierRatio"] >= 0.25
        and 0.008 <= item["projectedAreaRatio"] <= 0.65
        and item["appearanceCorrelation"] >= 0.25
    ]
    strongest = qualifying[0] if qualifying else (observations[0] if observations else None)
    if strongest is None:
        return {
            "status": "NOT_DETECTED",
            "candidateStatus": "NOT_DETECTED",
            "matchedReference": reference_name,
            "confidence": 0.0,
            "timestamps": [],
            "candidateTimestamps": [],
            "observations": [],
            "topCandidate": None,
            "reason": "Tidak ada kecocokan visual yang memenuhi ambang kandidat.",
        }

    strongest_is_strong = (
        strongest["inliers"] >= 15
        and strongest["inlierRatio"] >= 0.25
        and 0.010 <= strongest["projectedAreaRatio"] <= 0.65
        and strongest["appearanceCorrelation"] >= 0.30
    )
    repeated_evidence = len(qualifying) >= 2 and strongest["inliers"] >= 12
    # A single frame can be decisive when the geometric and appearance evidence
    # is exceptionally strong. Requiring two sampled frames unconditionally
    # caused obvious posters (e.g. VID-0001: 95 inliers, 0.537 ratio,
    # 0.653 appearance correlation) to be downgraded to REVIEW.
    # One clearly matching frame is enough for visual detection. The former
    # 0.45 inlier-ratio gate rejected real shop posters that had abundant,
    # geometrically consistent matches but were partly occluded or photographed
    # at an angle (for example the 98-inlier VID-0001 candidate).
    single_frame_strong = (
        len(qualifying) == 1
        and strongest["inliers"] >= 25
        and strongest["inlierRatio"] >= 0.30
        and strongest["projectedAreaRatio"] >= 0.015
        and strongest["appearanceCorrelation"] >= 0.55
        and strongest["matchScore"] >= 10.0
    )
    confidence = min(
        0.99,
        0.45 * min(1.0, strongest["inliers"] / 35)
        + 0.30 * strongest["inlierRatio"]
        + 0.25 * min(1.0, strongest["projectedAreaRatio"] / 0.10),
    )
    if strongest_is_strong and (repeated_evidence or single_frame_strong):
        status = "DETECTED"
        reason = None
    elif strongest["inliers"] >= 7:
        status = "REVIEW"
        reason = "Kandidat referensi ini belum memiliki bukti berulang yang cukup; perlu pemeriksaan konteks fisik poster."
    else:
        status = "NOT_DETECTED"
        reason = "Kecocokan fitur tidak memenuhi ambang minimum."

    candidate_timestamps = sorted({f"{item['frameTimeSeconds']:.2f}" for item in qualifying})
    return {
        "status": status,
        "candidateStatus": status,
        "matchedReference": reference_name,
        "confidence": round(confidence, 3),
        "confidenceType": "HEURISTIC_FEATURE_MATCH_SCORE_NOT_CALIBRATED_PROBABILITY",
        "timestamps": candidate_timestamps if status == "DETECTED" else [],
        "candidateTimestamps": candidate_timestamps,
        "observations": sorted(qualifying, key=lambda item: item["frameTimeSeconds"]),
        "topCandidate": strongest,
        "reason": reason,
        "evidenceRule": "REPEATED_FRAMES" if repeated_evidence else ("SINGLE_FRAME_HIGH_CONFIDENCE" if single_frame_strong and status == "DETECTED" else "INSUFFICIENT_EVIDENCE"),
    }


def detect_posters(frames: list[tuple[float, np.ndarray]]) -> dict[str, Any]:
    try:
        references, method = _poster_reference_features()
    except Exception as error:
        return {"status": "MODEL_UNAVAILABLE", "matchedReference": None, "confidence": None,
                "method": "SIFT", "timestamps": [], "observations": [], "reason": str(error),
                "referenceResults": {}}

    sift = cv2.SIFT_create(nfeatures=3600, contrastThreshold=0.018, edgeThreshold=12)
    matcher = cv2.BFMatcher(cv2.NORM_L2)
    observations_by_reference: dict[str, list[dict[str, Any]]] = {name: [] for name in references}
    feature_extraction_seconds = 0.0
    reference_matching_seconds = 0.0

    for frame_time, frame in frames:
        feature_started = time.perf_counter()
        variants = _frame_feature_variants(frame, sift)
        feature_extraction_seconds += time.perf_counter() - feature_started
        # Keep only the strongest match per reference/timestamp so scale variants
        # cannot be counted as independent repeated evidence.
        best_by_reference: dict[str, dict[str, Any]] = {}
        gray_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        for variant_name, scale, keypoints, descriptors in variants:
            for reference_name, reference in references.items():
                matching_started = time.perf_counter()
                match = _match_reference_to_frame(keypoints, descriptors, gray_frame, reference, matcher)
                reference_matching_seconds += time.perf_counter() - matching_started
                if not match or not match["geometryValid"] or match["appearanceCorrelation"] < 0.12 or match["matchScore"] <= 0:
                    continue
                candidate = {
                    **match, "reference": reference_name,
                    "frameTimeSeconds": round(frame_time, 2),
                    "featureVariant": variant_name, "featureScale": scale,
                }
                previous = best_by_reference.get(reference_name)
                if previous is None or candidate["matchScore"] > previous["matchScore"]:
                    best_by_reference[reference_name] = candidate
        for reference_name, candidate in best_by_reference.items():
            observations_by_reference[reference_name].append(candidate)

    reference_results = {
        name: _evaluate_poster_reference(name, items)
        for name, items in observations_by_reference.items()
    }
    candidates = [item for item in reference_results.values() if item["status"] in {"DETECTED", "REVIEW"}]
    if not candidates:
        return {
            "status": "NOT_DETECTED", "candidateStatus": "NOT_DETECTED", "matchedReference": None,
            "confidence": 0.0, "method": method, "timestamps": [], "candidateTimestamps": [],
            "observations": [], "referenceResults": reference_results,
            "performance": {
                "featureExtractionSeconds": round(feature_extraction_seconds, 3),
                "referenceMatchingSeconds": round(reference_matching_seconds, 3),
                "framesProcessed": len(frames),
                "referenceComparisons": len(frames) * len(references) * 2,
            },
            "reason": "Tidak ditemukan kecocokan fitur geometris yang cukup dengan ketiga referensi poster pada frame yang disampling.",
        }

    candidates.sort(key=lambda item: (
        item["status"] == "DETECTED",
        len(item.get("candidateTimestamps", [])),
        float((item.get("topCandidate") or {}).get("matchScore", 0.0)),
    ), reverse=True)
    primary = candidates[0]
    return {
        **primary, "method": method, "referenceResults": reference_results,
        "performance": {
            "featureExtractionSeconds": round(feature_extraction_seconds, 3),
            "referenceMatchingSeconds": round(reference_matching_seconds, 3),
            "framesProcessed": len(frames),
            "referenceComparisons": len(frames) * len(references) * 2,
        },
        "candidateReferences": [item["matchedReference"] for item in candidates],
        "secondaryCandidates": [],
        "note": "Pencocokan multi-scale dan CLAHE membantu variasi ukuran, pencahayaan, dan sudut. SIFT tetap menghasilkan kandidat visual; konteks kendaraan dan pemeriksaan AI Reviewer/admin tetap diperlukan.",
    }


COCO_CLASSES = (
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat",
    "traffic light", "fire hydrant", "stop sign", "parking meter", "bench", "bird", "cat",
    "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe", "backpack",
    "umbrella", "handbag", "tie", "suitcase", "frisbee", "skis", "snowboard", "sports ball",
    "kite", "baseball bat", "baseball glove", "skateboard", "surfboard", "tennis racket",
    "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple",
    "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair",
    "couch", "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse", "remote",
    "keyboard", "cell phone", "microwave", "oven", "toaster", "sink", "refrigerator", "book",
    "clock", "vase", "scissors", "teddy bear", "hair drier", "toothbrush",
)
VEHICLE_CLASS_IDS = {2, 3, 5, 7}


class YoloXVehicleDetector:
    """OpenCV Zoo YOLOX-S COCO detector, used only to identify vehicle context."""

    def __init__(self) -> None:
        self.net: Any | None = None
        self.error: str | None = None
        self.lock = threading.Lock()
        self.input_size = 640
        self.strides = [8, 16, 32]
        self.conf_threshold = CV_VEHICLE_CONFIDENCE
        self.nms_threshold = 0.50
        model_path = _safe_status_path(str(MODEL_DIR / "object_detection_yolox_2022nov.onnx"))
        if not model_path:
            self.error = "Model YOLOX vehicle detector belum diunduh. Jalankan scripts/download_cv_models.py --vehicle-only."
            return
        try:
            self.net = cv2.dnn.readNet(str(model_path))
            self.net.setPreferableBackend(cv2.dnn.DNN_BACKEND_OPENCV)
            self.net.setPreferableTarget(cv2.dnn.DNN_TARGET_CPU)
            grids = []
            expanded_strides = []
            for stride in self.strides:
                size = self.input_size // stride
                xv, yv = np.meshgrid(np.arange(size), np.arange(size))
                grid = np.stack((xv, yv), axis=2).reshape(1, -1, 2)
                grids.append(grid)
                expanded_strides.append(np.full((*grid.shape[:2], 1), stride))
            self.grids = np.concatenate(grids, axis=1)
            self.expanded_strides = np.concatenate(expanded_strides, axis=1)
        except Exception as error:
            self.net = None
            self.error = str(error)

    @property
    def available(self) -> bool:
        return self.net is not None

    def detect(self, image: np.ndarray) -> list[dict[str, Any]]:
        if self.net is None:
            return []
        height, width = image.shape[:2]
        ratio = min(self.input_size / height, self.input_size / width)
        resized_width = int(width * ratio)
        resized_height = int(height * ratio)
        rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
        resized = cv2.resize(rgb, (resized_width, resized_height), interpolation=cv2.INTER_LINEAR)
        padded = np.full((self.input_size, self.input_size, 3), 114.0, dtype=np.float32)
        padded[:resized_height, :resized_width] = resized.astype(np.float32)
        blob = np.transpose(padded, (2, 0, 1))[np.newaxis, :, :, :]

        with self.lock:
            self.net.setInput(blob)
            outputs = self.net.forward(self.net.getUnconnectedOutLayersNames())
        if not outputs:
            return []
        detections = np.asarray(outputs[0], dtype=np.float32)
        if detections.ndim == 3:
            detections = detections[0]
        if detections.ndim != 2 or detections.shape[1] < 85 or detections.shape[0] != self.grids.shape[1]:
            raise RuntimeError(f"Output YOLOX tidak sesuai: shape={detections.shape}")
        detections = detections.copy()
        detections[:, :2] = (detections[:, :2] + self.grids[0]) * self.expanded_strides[0]
        detections[:, 2:4] = np.exp(detections[:, 2:4]) * self.expanded_strides[0]

        boxes = detections[:, :4]
        boxes_xyxy = np.empty_like(boxes)
        boxes_xyxy[:, 0] = boxes[:, 0] - boxes[:, 2] / 2.0
        boxes_xyxy[:, 1] = boxes[:, 1] - boxes[:, 3] / 2.0
        boxes_xyxy[:, 2] = boxes[:, 0] + boxes[:, 2] / 2.0
        boxes_xyxy[:, 3] = boxes[:, 1] + boxes[:, 3] / 2.0
        scores = detections[:, 4:5] * detections[:, 5:]
        max_scores = np.amax(scores, axis=1)
        max_scores_idx = np.argmax(scores, axis=1)
        keep = cv2.dnn.NMSBoxesBatched(
            boxes_xyxy.tolist(), max_scores.tolist(), max_scores_idx.tolist(),
            self.conf_threshold, self.nms_threshold,
        )
        if len(keep) == 0:
            return []
        keep_indices = np.asarray(keep).reshape(-1).astype(int)
        results: list[dict[str, Any]] = []
        for index in keep_indices:
            class_id = int(max_scores_idx[index])
            if class_id not in VEHICLE_CLASS_IDS:
                continue
            x1, y1, x2, y2 = boxes_xyxy[index] / ratio
            x1 = max(0, min(width, int(round(float(x1)))))
            y1 = max(0, min(height, int(round(float(y1)))))
            x2 = max(x1, min(width, int(round(float(x2)))))
            y2 = max(y1, min(height, int(round(float(y2)))))
            results.append({
                "class": COCO_CLASSES[class_id],
                "classId": class_id,
                "confidence": round(float(max_scores[index]), 4),
                "box": {"x": x1, "y": y1, "width": x2 - x1, "height": y2 - y1},
            })
        return results


@lru_cache(maxsize=1)
def _vehicle_detector() -> YoloXVehicleDetector:
    return YoloXVehicleDetector()


def detect_vehicles(frames: list[tuple[float, np.ndarray]]) -> dict[str, Any]:
    detector = _vehicle_detector()
    if not detector.available:
        return {
            "status": "MODEL_UNAVAILABLE",
            "method": "OPENCV_ZOO_YOLOX_COCO",
            "confidence": None,
            "timestamps": [],
            "observations": [],
            "reason": detector.error,
        }
    observations: list[dict[str, Any]] = []
    max_confidence = 0.0
    for frame_time, frame in frames:
        detections = detector.detect(frame)
        if detections:
            max_confidence = max(max_confidence, max(item["confidence"] for item in detections))
            observations.append({
                "frameTimeSeconds": round(frame_time, 2),
                "vehicles": detections[:20],
            })
    return {
        "status": "DETECTED" if observations else "NOT_DETECTED",
        "method": "OPENCV_ZOO_YOLOX_COCO",
        "confidence": round(max_confidence, 3) if observations else None,
        "confidenceType": "YOLOX_COCO_DETECTOR_SCORE_NOT_CALIBRATED_PROBABILITY",
        "vehicleClasses": ["car", "motorcycle", "bus", "truck"],
        "timestamps": [f"{item['frameTimeSeconds']:.2f}" for item in observations],
        "observations": observations,
        "modelError": None,
    }


def _visible_candidate_box(candidate: dict[str, Any], frame_size: dict[str, Any] | None = None) -> dict[str, int] | None:
    box = candidate.get("visibleBoundingBox") or candidate.get("boundingBox")
    if not isinstance(box, dict):
        return None
    x = int(box.get("x", 0)); y = int(box.get("y", 0))
    width = int(box.get("width", 0)); height = int(box.get("height", 0))
    if frame_size:
        max_width = int(frame_size.get("width", 0)); max_height = int(frame_size.get("height", 0))
        x1 = max(0, x); y1 = max(0, y)
        x2 = min(max_width, x + width) if max_width > 0 else x + width
        y2 = min(max_height, y + height) if max_height > 0 else y + height
        x, y, width, height = x1, y1, max(0, x2 - x1), max(0, y2 - y1)
    if width <= 0 or height <= 0:
        return None
    return {"x": x, "y": y, "width": width, "height": height}


def bbox_overlap_ratio_of_candidate(candidate_box: dict[str, Any], vehicle_box: dict[str, Any]) -> float:
    """Intersection area divided by visible candidate area (0..1)."""
    cx1 = int(candidate_box["x"]); cy1 = int(candidate_box["y"])
    cx2 = cx1 + int(candidate_box["width"]); cy2 = cy1 + int(candidate_box["height"])
    vx1 = int(vehicle_box["x"]); vy1 = int(vehicle_box["y"])
    vx2 = vx1 + int(vehicle_box["width"]); vy2 = vy1 + int(vehicle_box["height"])
    intersection_width = max(0, min(cx2, vx2) - max(cx1, vx1))
    intersection_height = max(0, min(cy2, vy2) - max(cy1, vy1))
    candidate_area = max(1, int(candidate_box["width"]) * int(candidate_box["height"]))
    return round((intersection_width * intersection_height) / candidate_area, 4)


def _apply_single_poster_vehicle_context(poster: dict[str, Any], vehicles: dict[str, Any]) -> dict[str, Any]:
    """Apply vehicle guard to one independently evaluated poster reference."""
    if poster.get("status") not in {"DETECTED", "REVIEW"}:
        poster["contextValidation"] = {"status": "NOT_APPLICABLE", "reasonCode": None}
        return poster

    candidate_status = poster.get("candidateStatus", poster.get("status"))
    poster["candidateStatus"] = candidate_status
    candidate_timestamps = list(poster.get("candidateTimestamps") or poster.get("timestamps") or [])
    poster["candidateTimestamps"] = candidate_timestamps

    if vehicles.get("status") == "MODEL_UNAVAILABLE":
        poster["status"] = "REVIEW"
        poster["timestamps"] = []
        poster["contextValidation"] = {
            "status": "UNVERIFIED",
            "reasonCode": "VEHICLE_CONTEXT_MODEL_UNAVAILABLE",
            "reason": "Kandidat poster belum dapat diterima karena model pemeriksa kendaraan belum tersedia.",
        }
        poster["reason"] = poster["contextValidation"]["reason"]
        return poster
    if vehicles.get("status") == "MODEL_ERROR":
        poster["status"] = "REVIEW"
        poster["timestamps"] = []
        poster["contextValidation"] = {
            "status": "UNVERIFIED",
            "reasonCode": "VEHICLE_CONTEXT_MODEL_ERROR",
            "reason": "Pemeriksaan konteks kendaraan gagal; poster tidak dapat dinyatakan valid otomatis.",
        }
        poster["reason"] = poster["contextValidation"]["reason"]
        return poster

    vehicle_by_time = {
        round(float(item.get("frameTimeSeconds", -1)), 2): item.get("vehicles", [])
        for item in vehicles.get("observations", [])
    }
    hits: list[dict[str, Any]] = []
    for observation in poster.get("observations", []):
        timestamp = round(float(observation.get("frameTimeSeconds", -1)), 2)
        frame_size = observation.get("frameSize")
        candidate_box = _visible_candidate_box(observation, frame_size)
        if not candidate_box:
            continue
        for vehicle in vehicle_by_time.get(timestamp, []):
            overlap = bbox_overlap_ratio_of_candidate(candidate_box, vehicle.get("box", {}))
            observation.setdefault("vehicleContext", []).append({
                "class": vehicle.get("class"),
                "confidence": vehicle.get("confidence"),
                "overlapRatioOfCandidate": overlap,
            })
            if overlap >= POSTER_VEHICLE_OVERLAP_THRESHOLD:
                hits.append({
                    "frameTimeSeconds": timestamp,
                    "vehicleClass": vehicle.get("class"),
                    "vehicleConfidence": vehicle.get("confidence"),
                    "overlapRatioOfCandidate": overlap,
                    "posterBox": candidate_box,
                    "vehicleBox": vehicle.get("box"),
                })

    if hits:
        strongest_hit = max(hits, key=lambda item: item["overlapRatioOfCandidate"])
        poster["status"] = "REVIEW"
        poster["timestamps"] = []
        poster["contextValidation"] = {
            "status": "REJECTED_VEHICLE_SURFACE",
            "reasonCode": "POSTER_CANDIDATE_OVERLAPS_VEHICLE",
            "threshold": POSTER_VEHICLE_OVERLAP_THRESHOLD,
            "vehicleMatches": hits,
            "reason": f"Kandidat {poster.get('matchedReference') or 'poster'} bertumpang tindih dengan objek kendaraan ({strongest_hit['vehicleClass']}); kemungkinan stiker/livery kendaraan, bukan poster yang dipasang di toko.",
        }
        poster["reason"] = poster["contextValidation"]["reason"]
        return poster

    if len(candidate_timestamps) < 2 and poster.get("status") != "DETECTED":
        poster["status"] = "REVIEW"
        poster["timestamps"] = []
        poster["contextValidation"] = {
            "status": "SINGLE_FRAME_CANDIDATE",
            "reasonCode": "POSTER_MATCH_NOT_REPEATED",
            "reason": "Kandidat satu frame belum memenuhi ambang bukti visual tunggal yang sangat kuat; perlu pemeriksaan lanjutan.",
        }
        poster["reason"] = poster["contextValidation"]["reason"]
        return poster

    poster["contextValidation"] = {
        "status": "NO_VEHICLE_OVERLAP_DETECTED",
        "reasonCode": None,
        "checkedVehicleFrames": len(vehicles.get("observations", [])),
        "reason": "Tidak ditemukan overlap dengan kendaraan pada frame kandidat. Ini tetap hanya bukti awal; pemasangan di area toko harus dikonfirmasi AI Reviewer/admin.",
    }
    poster["status"] = "DETECTED" if candidate_status == "DETECTED" else "REVIEW"
    poster["timestamps"] = candidate_timestamps if poster["status"] == "DETECTED" else []
    return poster


def apply_poster_vehicle_context(poster: dict[str, Any], vehicles: dict[str, Any]) -> dict[str, Any]:
    """Apply vehicle guard independently to every reference, then aggregate results."""
    reference_results = poster.get("referenceResults")
    if not isinstance(reference_results, dict) or not reference_results:
        return _apply_single_poster_vehicle_context(poster, vehicles)

    checked = {
        name: _apply_single_poster_vehicle_context(dict(result), vehicles)
        for name, result in reference_results.items()
    }
    accepted = [item for item in checked.values() if item.get("status") == "DETECTED"]
    review = [item for item in checked.values() if item.get("status") == "REVIEW"]

    def ranking(item: dict[str, Any]) -> tuple[int, int, float]:
        return (
            1 if item.get("status") == "DETECTED" else 0,
            len(item.get("timestamps") or item.get("candidateTimestamps") or []),
            float((item.get("topCandidate") or {}).get("matchScore", 0.0)),
        )

    primary_pool = accepted if accepted else review
    primary = max(primary_pool, key=ranking) if primary_pool else None
    if primary is None:
        result = dict(poster)
        result["status"] = "NOT_DETECTED"
        result["referenceResults"] = checked
        result["secondaryCandidates"] = []
        return result

    secondary = [
        {
            "matchedReference": item.get("matchedReference"),
            "status": item.get("status"),
            "candidateTimestamps": item.get("candidateTimestamps", []),
            "contextValidation": item.get("contextValidation"),
            "reason": item.get("reason"),
        }
        for item in checked.values() if item is not primary
        and item.get("status") in {"DETECTED", "REVIEW"}
    ]
    result = {
        **primary,
        "referenceResults": checked,
        "candidateReferences": [
            name for name, item in checked.items() if item.get("status") in {"DETECTED", "REVIEW"}
        ],
        "secondaryCandidates": secondary,
        "aggregateStatus": "DETECTED" if accepted else "REVIEW",
    }
    if accepted and review:
        result["note"] = (
            f"Poster {primary.get('matchedReference')} memiliki bukti berulang dan tidak overlap kendaraan. "
            "Kandidat referensi lain tetap dicatat terpisah; sebagian dapat berupa branding kendaraan dan tidak membatalkan poster toko yang valid."
        )
    return result


class MediaPipePersonDetector:
    def __init__(self) -> None:
        self.detector: Any | None = None
        self.error: str | None = None
        self.lock = threading.Lock()
        model_path = _safe_status_path(str(MODEL_DIR / "person_detection_mediapipe_2023mar.onnx"))
        helper_path = _safe_status_path(str(MODEL_DIR / "mp_persondet.py"))
        if not model_path or not helper_path:
            self.error = "Model MediaPipe person detector belum diunduh. Jalankan scripts/download_cv_models.py."
            return
        try:
            spec = importlib.util.spec_from_file_location("gps_audit_mp_persondet", helper_path)
            if spec is None or spec.loader is None:
                raise RuntimeError("Helper person detector tidak dapat dimuat.")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            self.detector = module.MPPersonDet(str(model_path), scoreThreshold=0.55)
        except Exception as error:
            self.error = str(error)

    @property
    def available(self) -> bool:
        return self.detector is not None

    def detect(self, image: np.ndarray) -> list[dict[str, Any]]:
        if not self.detector:
            return []
        with self.lock:
            results = self.detector.infer(image)
        detections: list[dict[str, Any]] = []
        for row in results:
            x1, y1, x2, y2 = [float(value) for value in row[:4]]
            confidence = float(row[12])
            if confidence < 0.55:
                continue
            detections.append({
                "confidence": round(confidence, 4),
                "box": {
                    "x": max(0, int(x1)), "y": max(0, int(y1)),
                    "width": max(0, int(x2 - x1)), "height": max(0, int(y2 - y1)),
                },
            })
        return detections


class HOGPersonFallback:
    def __init__(self) -> None:
        self.detector = cv2.HOGDescriptor()
        self.detector.setSVMDetector(cv2.HOGDescriptor_getDefaultPeopleDetector())

    def detect(self, image: np.ndarray) -> list[dict[str, Any]]:
        height, width = image.shape[:2]
        scale = min(1.0, 640 / max(width, height))
        working = cv2.resize(image, (int(width * scale), int(height * scale))) if scale < 1 else image
        boxes, weights = self.detector.detectMultiScale(
            working,
            winStride=(8, 8),
            padding=(8, 8),
            scale=1.05,
        )
        detections: list[dict[str, Any]] = []
        for (x, y, box_width, box_height), weight in zip(boxes, weights):
            x1 = max(0, min(width, int(x / scale)))
            y1 = max(0, min(height, int(y / scale)))
            x2 = max(x1, min(width, int((x + box_width) / scale)))
            y2 = max(y1, min(height, int((y + box_height) / scale)))
            detections.append({
                "modelScore": round(float(weight), 4),
                "box": {
                    "x": x1, "y": y1,
                    "width": x2 - x1, "height": y2 - y1,
                },
            })
        return detections


@lru_cache(maxsize=1)
def _person_detector() -> MediaPipePersonDetector:
    return MediaPipePersonDetector()


@lru_cache(maxsize=1)
def _hog_person_fallback() -> HOGPersonFallback:
    return HOGPersonFallback()


def detect_people(frames: list[tuple[float, np.ndarray]]) -> dict[str, Any]:
    person_detector = _person_detector()
    method = "MEDIAPIPE_PERSON_DETECTOR" if person_detector.available else "OPENCV_HOG_FALLBACK"
    fallback = _hog_person_fallback() if not person_detector.available else None
    observations: list[dict[str, Any]] = []
    max_people = 0
    max_confidence = 0.0
    max_model_score = 0.0

    for frame_time, frame in frames:
        try:
            detections = person_detector.detect(frame) if person_detector.available else fallback.detect(frame)  # type: ignore[union-attr]
        except Exception as error:
            return {"status": "MODEL_ERROR", "method": method, "confidence": None, "timestamps": [],
                    "maxPeopleObserved": None, "observations": [], "reason": str(error)}
        if detections:
            max_people = max(max_people, len(detections))
            if person_detector.available:
                max_confidence = max(max_confidence, max(item["confidence"] for item in detections))
            else:
                max_model_score = max(max_model_score, max(item["modelScore"] for item in detections))
            observations.append({
                "frameTimeSeconds": round(frame_time, 2),
                "peopleCount": len(detections),
                "detections": detections[:10],
            })

    if person_detector.available:
        status = "DETECTED" if observations else "NOT_DETECTED"
    else:
        # HOG is only a fallback candidate generator; it is not reliable enough
        # to mark a visit as passing/failing person detection.
        status = "REVIEW" if observations else "INCONCLUSIVE"

    return {
        "status": status,
        "method": method,
        "confidence": round(max_confidence, 3) if person_detector.available and observations else None,
        "modelScore": round(max_model_score, 3) if not person_detector.available and observations else None,
        "confidenceType": "MEDIAPIPE_MODEL_SCORE_NOT_CALIBRATED_PROBABILITY" if person_detector.available else "HOG_SVM_DECISION_MARGIN_NOT_A_PROBABILITY",
        "timestamps": [f"{item['frameTimeSeconds']:.2f}" for item in observations],
        "maxPeopleObserved": max_people if observations else 0,
        "observations": observations,
        "limitations": [] if person_detector.available else [
            "Model MediaPipe belum tersedia; HOG fallback hanya andal untuk sebagian pose/full-body.",
            "Tidak adanya deteksi pada HOG fallback tidak dapat dianggap bukti bahwa manusia tidak ada.",
        ],
        "modelError": person_detector.error if not person_detector.available else None,
    }


class Places365ShopClassifier:
    def __init__(self) -> None:
        self.net: Any | None = None
        self.lock = threading.Lock()
        self.labels: list[str] = []
        self.error: str | None = None
        proto = _safe_status_path(str(MODEL_DIR / "deploy_googlenet_places365.prototxt"))
        weights = _safe_status_path(str(MODEL_DIR / "googlenet_places365.caffemodel"))
        categories = _safe_status_path(str(MODEL_DIR / "categories_places365.txt"))
        if not proto or not weights or not categories:
            self.error = "Model Places365 belum diunduh. Jalankan scripts/download_cv_models.py."
            return
        try:
            self.net = cv2.dnn.readNetFromCaffe(str(proto), str(weights))
            for line in categories.read_text(encoding="utf-8").splitlines():
                label = parse_places365_category_line(line)
                if label:
                    self.labels.append(label)
            if len(self.labels) != 365:
                raise RuntimeError(f"Kategori Places365 tidak lengkap: {len(self.labels)}/365.")
        except Exception as error:
            self.net = None
            self.error = str(error)

    @property
    def available(self) -> bool:
        return self.net is not None

    def classify(self, image: np.ndarray) -> list[dict[str, Any]]:
        if not self.net:
            return []
        blob = cv2.dnn.blobFromImage(
            image,
            scalefactor=1.0,
            size=(224, 224),
            mean=(104.0, 117.0, 123.0),
            swapRB=False,
            crop=True,
        )
        with self.lock:
            self.net.setInput(blob)
            output = self.net.forward().reshape(-1).astype(np.float64)
        if output.size != len(self.labels):
            raise RuntimeError(f"Output Places365 tidak sesuai: {output.size} kategori.")
        # Some published Caffe builds already expose softmax probabilities;
        # only apply softmax when the vector does not look like probabilities.
        if np.all(output >= 0) and 0.90 <= float(output.sum()) <= 1.10:
            probabilities = output / max(float(output.sum()), 1e-12)
        else:
            shifted = output - np.max(output)
            probabilities = np.exp(shifted)
            probabilities /= max(float(probabilities.sum()), 1e-12)
        top_indices = np.argsort(probabilities)[-5:][::-1]
        return [
            {"label": self.labels[int(index)], "score": round(float(probabilities[index]), 5)}
            for index in top_indices
        ]


@lru_cache(maxsize=1)
def _shop_classifier() -> Places365ShopClassifier:
    return Places365ShopClassifier()


def detect_shop_scenes(frames: list[tuple[float, np.ndarray]]) -> dict[str, Any]:
    classifier = _shop_classifier()
    if not classifier.available:
        return {
            "status": "MODEL_UNAVAILABLE",
            "method": "PLACES365_SCENE_CLASSIFIER",
            "confidence": None,
            "timestamps": [],
            "observations": [],
            "reason": classifier.error,
        }

    observations: list[dict[str, Any]] = []
    for frame_time, frame in frames:
        top_scenes = classifier.classify(frame)
        shop_scenes = [item for item in top_scenes if item["label"] in SHOP_SCENE_TERMS]
        shop_score = max((item["score"] for item in shop_scenes), default=0.0)
        observations.append({
            "frameTimeSeconds": round(frame_time, 2),
            "shopSceneScore": round(shop_score, 5),
            "topScenes": top_scenes,
            "shopSceneCandidates": shop_scenes,
        })

    best = max(observations, key=lambda item: item["shopSceneScore"], default=None)
    max_score = float(best["shopSceneScore"]) if best else 0.0
    # Places365 is scene classification evidence only; its raw softmax is not calibrated.
    status = "DETECTED" if max_score >= 0.18 else "REVIEW" if max_score >= 0.05 else "NOT_DETECTED"
    return {
        "status": status,
        "method": "PLACES365_GOOGLENET_SCENE_CLASSIFIER",
        "confidence": round(max_score, 3),
        "confidenceType": "PLACES365_SOFTMAX_SCORE_NOT_CALIBRATED_PROBABILITY",
        "timestamps": [f"{item['frameTimeSeconds']:.2f}" for item in observations if item["shopSceneScore"] >= 0.12],
        "observations": observations,
        "bestFrameTimeSeconds": best["frameTimeSeconds"] if best else None,
        "note": "Scene classification adalah indikasi lingkungan; bukan bukti final bahwa tempat tersebut merupakan toko pelanggan. Skor softmax bukan probabilitas akurasi yang terkalibrasi.",
    }


def computer_vision_model_status() -> dict[str, Any]:
    person_model = _safe_status_path(str(MODEL_DIR / "person_detection_mediapipe_2023mar.onnx"))
    person_helper = _safe_status_path(str(MODEL_DIR / "mp_persondet.py"))
    places_proto = _safe_status_path(str(MODEL_DIR / "deploy_googlenet_places365.prototxt"))
    places_weights = _safe_status_path(str(MODEL_DIR / "googlenet_places365.caffemodel"))
    places_categories = _safe_status_path(str(MODEL_DIR / "categories_places365.txt"))
    vehicle_model = _safe_status_path(str(MODEL_DIR / "object_detection_yolox_2022nov.onnx"))
    vehicle_license = _safe_status_path(str(MODEL_DIR / "OPENCV_ZOO_YOLOX_LICENSE.txt"))
    vehicle_detector = _vehicle_detector()
    return {
        "opencv_available": True,
        "sift_available": hasattr(cv2, "SIFT_create"),
        "posterReferencesAvailable": all((POSTER_DIR / filename).is_file() for filename in POSTER_FILES.values()),
        "personModelAvailable": bool(person_model and person_helper),
        "shopModelAvailable": bool(places_proto and places_weights and places_categories),
        "vehicleModelAvailable": vehicle_detector.available,
        "vehicleModelError": vehicle_detector.error,
        "personModelFiles": {
            "onnx": bool(person_model),
            "helper": bool(person_helper),
        },
        "shopModelFiles": {
            "prototxt": bool(places_proto),
            "weights": bool(places_weights),
            "categories": bool(places_categories),
        },
        "vehicleModelFiles": {
            "onnx": bool(vehicle_model),
            "license": bool(vehicle_license),
        },
        "modelsDirectory": str(MODEL_DIR),
        "posterDirectory": str(POSTER_DIR),
    }


def analyze_video_computer_vision(video_path: str, filename: str, duration_seconds: float | None = None, ocr_callback: Any | None = None) -> dict[str, Any]:
    started = time.perf_counter()
    frames: list[tuple[float, np.ndarray]] = []
    working: Path | None = None
    try:
        if duration_seconds is None:
            duration_seconds = _probe_duration(video_path)
        stage_times: dict[str, float] = {}
        stage_started = time.perf_counter()
        frame_paths, working, sample_fps = _extract_frames(video_path, duration_seconds)
        stage_times["frame_extraction"] = round(time.perf_counter() - stage_started, 3)

        stage_started = time.perf_counter()
        for index, frame_path in enumerate(frame_paths):
            image = cv2.imread(str(frame_path), cv2.IMREAD_COLOR)
            if image is not None:
                frames.append((round(index / sample_fps, 2), image))
        if not frames:
            raise RuntimeError("Frame hasil ekstraksi tidak dapat dibaca OpenCV.")
        stage_times["frame_loading"] = round(time.perf_counter() - stage_started, 3)

        stage_started = time.perf_counter()
        poster = detect_posters(frames)
        stage_times["poster_detection"] = round(time.perf_counter() - stage_started, 3)
        stage_started = time.perf_counter()
        human = detect_people(frames)
        stage_times["human_detection"] = round(time.perf_counter() - stage_started, 3)
        stage_started = time.perf_counter()
        shop = detect_shop_scenes(frames)
        stage_times["shop_detection"] = round(time.perf_counter() - stage_started, 3)
        stage_started = time.perf_counter()
        vehicles = detect_vehicles(frames)
        stage_times["vehicle_detection"] = round(time.perf_counter() - stage_started, 3)
        stage_started = time.perf_counter()
        poster = apply_poster_vehicle_context(poster, vehicles)
        evidence_frames = _build_evidence_frames(frames, poster, human, shop, vehicles)
        stage_times["evidence_building"] = round(time.perf_counter() - stage_started, 3)

        overlay_ocr = None
        if ocr_callback is not None:
            stage_started = time.perf_counter()
            overlay_ocr = ocr_callback(frame_paths, sample_fps, duration_seconds)
            stage_times["overlay_ocr"] = round(time.perf_counter() - stage_started, 3)
        return {
            "schemaVersion": "1.0.0",
            "filename": filename,
            "processedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "frameSampling": {
                "sampleFps": round(sample_fps, 4),
                "maxFrames": CV_MAX_FRAMES,
                "framesAnalyzed": len(frames),
                "frameTimestampsSeconds": [item[0] for item in frames],
            },
            "poster": poster,
            "human": human,
            "shop": shop,
            "vehicles": vehicles,
            "evidenceFrames": evidence_frames,
            "overlayOcr": overlay_ocr,
            "modelStatus": computer_vision_model_status(),
            "processingDurationSeconds": round(time.perf_counter() - started, 3),
            "processingBreakdownSeconds": stage_times,
            "decisionNote": "Identitas poster ditentukan dari pencocokan referensi visual multi-scale. Bukti satu frame dengan geometri dan kemiripan tampilan yang sangat kuat dapat DETECTED; kandidat lemah tetap REVIEW. Kandidat yang overlap kendaraan tetap ditolak sebagai permukaan kendaraan. Status poster tidak menggantikan validasi lokasi/pelanggan.",
        }
    finally:
        if working:
            import shutil
            shutil.rmtree(working, ignore_errors=True)



def _build_evidence_frames(
    frames: list[tuple[float, np.ndarray]],
    poster: dict[str, Any],
    human: dict[str, Any],
    shop: dict[str, Any],
    vehicles: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    selected: dict[float, set[str]] = {}
    selected_poster_references: dict[float, set[str]] = {}

    reference_results = poster.get("referenceResults")
    if isinstance(reference_results, dict) and reference_results:
        for reference_name, poster_result in reference_results.items():
            top_poster = poster_result.get("topCandidate")
            if not isinstance(top_poster, dict) or poster_result.get("status") not in {"DETECTED", "REVIEW"}:
                continue
            timestamp = round(float(top_poster.get("frameTimeSeconds", 0.0)), 2)
            context_status = (poster_result.get("contextValidation") or {}).get("status")
            category = "poster_candidate_vehicle" if context_status == "REJECTED_VEHICLE_SURFACE" else (
                "poster" if poster_result.get("status") == "DETECTED" else "poster_candidate_review"
            )
            selected.setdefault(timestamp, set()).add(category)
            selected_poster_references.setdefault(timestamp, set()).add(reference_name)
    else:
        top_poster = poster.get("topCandidate")
        if isinstance(top_poster, dict) and poster.get("candidateStatus") in {"DETECTED", "REVIEW", "MATCHED"}:
            timestamp = round(float(top_poster.get("frameTimeSeconds", 0.0)), 2)
            context_status = (poster.get("contextValidation") or {}).get("status")
            category = "poster_candidate_vehicle" if context_status == "REJECTED_VEHICLE_SURFACE" else (
                "poster_candidate_review" if poster.get("status") == "REVIEW" else "poster"
            )
            selected.setdefault(timestamp, set()).add(category)
            if poster.get("matchedReference"):
                selected_poster_references.setdefault(timestamp, set()).add(str(poster["matchedReference"]))

    human_observations = human.get("observations") or []
    if human_observations:
        best_human = max(
            human_observations,
            key=lambda item: (
                int(item.get("peopleCount", 0)),
                max((float(detection.get("confidence", detection.get("modelScore", 0.0))) for detection in item.get("detections", [])), default=0.0),
            ),
        )
        timestamp = round(float(best_human.get("frameTimeSeconds", 0.0)), 2)
        selected.setdefault(timestamp, set()).add("human")

    if shop.get("bestFrameTimeSeconds") is not None and shop.get("status") in {"DETECTED", "REVIEW"}:
        timestamp = round(float(shop["bestFrameTimeSeconds"]), 2)
        selected.setdefault(timestamp, set()).add("shop")

    if vehicles and vehicles.get("observations"):
        best_vehicle = max(
            vehicles["observations"],
            key=lambda item: max((float(v.get("confidence", 0)) for v in item.get("vehicles", [])), default=0.0),
        )
        timestamp = round(float(best_vehicle["frameTimeSeconds"]), 2)
        selected.setdefault(timestamp, set()).add("vehicle_context")

    # GPT Evidence Reviewer needs context beyond detector-triggered frames.
    # Ensure at least five representative frames where the video is long enough,
    # using evenly spaced samples while preserving every high-value CV frame.
    frame_times = [round(timestamp, 2) for timestamp, _image in frames]
    target_minimum = min(5, len(frame_times))
    if len(selected) < target_minimum and frame_times:
        fractions = (0.0, 0.25, 0.50, 0.75, 1.0)
        for fraction in fractions:
            if len(selected) >= target_minimum:
                break
            target_index = round(fraction * (len(frame_times) - 1))
            candidates_by_distance = sorted(
                frame_times,
                key=lambda value: (abs(value - frame_times[target_index]), value),
            )
            for candidate_time in candidates_by_distance:
                if candidate_time not in selected:
                    selected.setdefault(candidate_time, set()).add("context")
                    break

    # Keep category coverage before filling spare slots. A long list of poster
    # candidates must not crowd out the only human, shop, or vehicle frame.
    selected_times = sorted(selected)
    if len(selected_times) > 8:
        category_priority = (
            ("poster", "poster_candidate_review", "poster_candidate_vehicle"),
            ("shop",),
            ("human",),
            ("vehicle_context",),
        )
        chosen: list[float] = []
        for accepted_categories in category_priority:
            candidates = [
                timestamp for timestamp in selected_times
                if timestamp not in chosen
                and any(category in selected[timestamp] for category in accepted_categories)
            ]
            if candidates:
                # Prefer a confirmed poster over an ambiguous/vehicle-surface
                # candidate; other categories have one semantic priority each.
                def category_score(timestamp: float) -> tuple[int, float]:
                    categories = selected[timestamp]
                    score = 0
                    if "poster" in categories:
                        score += 30
                    if "shop" in categories:
                        score += 20
                    if "human" in categories:
                        score += 20
                    if "vehicle_context" in categories:
                        score += 20
                    if "poster_candidate_review" in categories:
                        score += 10
                    if "poster_candidate_vehicle" in categories:
                        score += 5
                    return (-score, timestamp)
                chosen.append(sorted(candidates, key=category_score)[0])

        # Fill remaining slots with the strongest detector evidence, then context.
        remaining = [timestamp for timestamp in selected_times if timestamp not in chosen]
        remaining.sort(key=lambda timestamp: (
            0 if "poster" in selected[timestamp] else
            1 if "poster_candidate_review" in selected[timestamp] else
            2 if "poster_candidate_vehicle" in selected[timestamp] else
            3 if "context" not in selected[timestamp] else 4,
            timestamp,
        ))
        chosen.extend(remaining[: max(0, 8 - len(chosen))])
        selected = {timestamp: selected[timestamp] for timestamp in sorted(chosen[:8])}

    frame_lookup = {round(timestamp, 2): image for timestamp, image in frames}
    evidence: list[dict[str, Any]] = []
    for timestamp, categories in sorted(selected.items()):
        image = frame_lookup.get(timestamp)
        if image is None:
            continue
        height, width = image.shape[:2]
        # Keep evidence frames crisp enough for small poster lettering and logos.
        scale = min(1.0, 1280 / max(width, height))
        thumbnail = cv2.resize(image, (int(width * scale), int(height * scale)), interpolation=cv2.INTER_AREA) if scale < 1 else image
        encoded_ok, encoded = cv2.imencode(".jpg", thumbnail, [cv2.IMWRITE_JPEG_QUALITY, 86])
        if not encoded_ok:
            continue
        evidence.append({
            "frameTimeSeconds": timestamp,
            "categories": sorted(categories),
            "posterReferences": sorted(selected_poster_references.get(timestamp, set())),
            "width": int(thumbnail.shape[1]),
            "height": int(thumbnail.shape[0]),
            "mimeType": "image/jpeg",
            "imageBase64": base64.b64encode(encoded.tobytes()).decode("ascii"),
        })
    return evidence[:8]

def _probe_duration(video_path: str) -> float | None:
    ffmpeg = _find_ffmpeg()
    ffprobe = os.getenv("FFPROBE_PATH") or shutil.which("ffprobe")
    if not ffprobe:
        return None
    process = subprocess.run(
        [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", video_path],
        capture_output=True, text=True, timeout=15, check=False,
    )
    try:
        return float(process.stdout.strip()) if process.returncode == 0 else None
    except ValueError:
        return None
