import unittest
from pathlib import Path

import cv2
import numpy as np

from app.computer_vision import (
    detect_people,
    detect_posters,
    detect_shop_scenes,
    parse_places365_category_line,
    apply_poster_vehicle_context,
    bbox_overlap_ratio_of_candidate,
    _build_evidence_frames,
    _evaluate_poster_reference,
)

ASSET_DIR = Path(__file__).resolve().parents[1] / "assets" / "posters"


class PosterMatchingTests(unittest.TestCase):
    def _frame_with_poster(self, filename: str) -> np.ndarray:
        poster = cv2.imread(str(ASSET_DIR / filename), cv2.IMREAD_COLOR)
        self.assertIsNotNone(poster, f"Poster asset tidak terbaca: {filename}")
        height, width = poster.shape[:2]
        target_width = 320
        target_height = max(80, int(target_width * height / width))
        if target_height > 520:
            target_height = 520
            target_width = int(target_height * width / height)
        poster = cv2.resize(poster, (target_width, target_height), interpolation=cv2.INTER_AREA)
        frame = np.full((720, 1280, 3), 235, dtype=np.uint8)
        frame[100:100 + target_height, 260:260 + target_width] = poster
        return frame

    def test_matches_each_of_three_official_references(self):
        for expected, filename in [
            ("banner_pb", "banner_pb.jpeg"),
            ("poster_pb", "poster_pb.jpeg"),
            ("poster_pl", "poster_pl.jpeg"),
        ]:
            with self.subTest(reference=expected):
                result = detect_posters([(2.0, self._frame_with_poster(filename))])
                self.assertEqual(result["status"], "DETECTED")
                self.assertEqual(result["candidateStatus"], "DETECTED")
                self.assertEqual(result["matchedReference"], expected)
                self.assertIn("2.00", result["candidateTimestamps"])

    def test_single_frame_strong_match_is_detected_without_repetition(self):
        result = detect_posters([(0.0, self._frame_with_poster("poster_pb.jpeg"))])
        self.assertEqual(result["status"], "DETECTED")
        self.assertEqual(result["evidenceRule"], "SINGLE_FRAME_HIGH_CONFIDENCE")
        self.assertEqual(result["matchedReference"], "poster_pb")

    def test_strong_single_frame_match_passes_with_moderate_perspective_ratio(self):
        observation = {
            "inliers": 98,
            "goodMatches": 276,
            "inlierRatio": 0.3551,
            "projectedAreaRatio": 0.34346,
            "appearanceCorrelation": 0.7257,
            "matchScore": 30.82,
            "frameTimeSeconds": 0.0,
        }
        result = _evaluate_poster_reference("poster_pb", [observation])
        self.assertEqual(result["status"], "DETECTED")
        self.assertEqual(result["evidenceRule"], "SINGLE_FRAME_HIGH_CONFIDENCE")

    def test_matches_poster_under_oblique_perspective(self):
        poster = cv2.imread(str(ASSET_DIR / "poster_pl.jpeg"), cv2.IMREAD_COLOR)
        poster = cv2.resize(poster, (260, 520), interpolation=cv2.INTER_AREA)
        frame = np.full((720, 1280, 3), 225, dtype=np.uint8)
        source = np.float32([[0, 0], [259, 0], [259, 519], [0, 519]])
        # Simulate a poster photographed from an oblique camera angle.
        target = np.float32([[390, 110], [590, 145], [550, 640], [365, 600]])
        transform = cv2.getPerspectiveTransform(source, target)
        warped = cv2.warpPerspective(poster, transform, (1280, 720))
        mask = cv2.warpPerspective(np.full((520, 260), 255, dtype=np.uint8), transform, (1280, 720))
        frame[mask > 0] = warped[mask > 0]
        result = detect_posters([(2.0, frame), (3.0, frame.copy())])
        self.assertEqual(result["matchedReference"], "poster_pl")
        self.assertIn(result["status"], {"DETECTED", "REVIEW"})

    def test_blank_frame_does_not_match_poster(self):
        frame = np.full((360, 640, 3), 128, dtype=np.uint8)
        result = detect_posters([(0.0, frame)])
        self.assertEqual(result["status"], "NOT_DETECTED")

    def test_real_shop_poster_is_not_suppressed_by_stronger_truck_banner_match(self):
        poster_pl_frames = [
            (2.0, self._frame_with_poster("poster_pl.jpeg")),
            (3.0, self._frame_with_poster("poster_pl.jpeg")),
        ]
        truck_banner_frame = (6.0, self._frame_with_poster("banner_pb.jpeg"))
        poster = detect_posters(poster_pl_frames + [truck_banner_frame])

        self.assertIn("referenceResults", poster)
        self.assertEqual(poster["referenceResults"]["poster_pl"]["status"], "DETECTED")
        self.assertEqual(poster["referenceResults"]["banner_pb"]["status"], "DETECTED")

        banner_candidate = poster["referenceResults"]["banner_pb"]["topCandidate"]
        truck_box = banner_candidate.get("visibleBoundingBox") or banner_candidate["boundingBox"]
        vehicles = {
            "status": "DETECTED",
            "observations": [{
                "frameTimeSeconds": 6.0,
                "vehicles": [{"class": "truck", "confidence": 0.95, "box": truck_box}],
            }],
        }
        result = apply_poster_vehicle_context(poster, vehicles)

        self.assertEqual(result["status"], "DETECTED")
        self.assertEqual(result["matchedReference"], "poster_pl")
        self.assertEqual(result["referenceResults"]["poster_pl"]["contextValidation"]["status"], "NO_VEHICLE_OVERLAP_DETECTED")
        self.assertEqual(result["referenceResults"]["banner_pb"]["contextValidation"]["status"], "REJECTED_VEHICLE_SURFACE")
        self.assertIn("2.00", result["timestamps"])
        self.assertIn("3.00", result["timestamps"])

        evidence = _build_evidence_frames(
            poster_pl_frames + [truck_banner_frame],
            result,
            {"status": "NOT_DETECTED", "observations": []},
            {"status": "MODEL_UNAVAILABLE"},
            vehicles,
        )
        self.assertTrue(any("poster" in item["categories"] and "poster_pl" in item["posterReferences"] for item in evidence))
        self.assertTrue(any("poster_candidate_vehicle" in item["categories"] and "banner_pb" in item["posterReferences"] for item in evidence))

    def test_evidence_selection_adds_context_frames_for_gpt_review(self):
        frames = [(float(index), np.full((120, 160, 3), index * 10, dtype=np.uint8)) for index in range(12)]
        evidence = _build_evidence_frames(
            frames,
            {"status": "NOT_DETECTED", "referenceResults": {}},
            {"status": "NOT_DETECTED", "observations": []},
            {"status": "MODEL_UNAVAILABLE"},
            {"status": "MODEL_UNAVAILABLE", "observations": []},
        )
        self.assertGreaterEqual(len(evidence), 5)
        self.assertLessEqual(len(evidence), 8)
        self.assertTrue(any("context" in item["categories"] for item in evidence))
        self.assertTrue(all(item.get("imageBase64", "").startswith("/9j/") for item in evidence))


    def test_evidence_selection_preserves_all_detected_categories_under_eight_frame_cap(self):
        frames = [(float(index), np.full((120, 160, 3), index * 10, dtype=np.uint8)) for index in range(12)]
        reference_results = {}
        for index in range(7):
            reference_results[f"poster_ref_{index}"] = {
                "status": "DETECTED",
                "topCandidate": {"frameTimeSeconds": float(index), "confidence": 0.9},
            }
        evidence = _build_evidence_frames(
            frames,
            {"status": "DETECTED", "referenceResults": reference_results},
            {"status": "DETECTED", "observations": [{"frameTimeSeconds": 8.0, "peopleCount": 1, "detections": [{"confidence": 0.95}]}]},
            {"status": "DETECTED", "bestFrameTimeSeconds": 9.0},
            {"status": "DETECTED", "observations": [{"frameTimeSeconds": 10.0, "vehicles": [{"confidence": 0.93}]}]},
        )
        categories = {category for item in evidence for category in item["categories"]}
        self.assertLessEqual(len(evidence), 8)
        self.assertIn("poster", categories)
        self.assertIn("human", categories)
        self.assertIn("shop", categories)
        self.assertIn("vehicle_context", categories)
        self.assertTrue(any("human" in item["categories"] for item in evidence))
        self.assertTrue(any("shop" in item["categories"] for item in evidence))
        self.assertTrue(any("vehicle_context" in item["categories"] for item in evidence))


class PosterContextGuardTests(unittest.TestCase):
    def _poster_candidate(self):
        return {
            "status": "REVIEW",
            "candidateStatus": "REVIEW",
            "matchedReference": "banner_pb",
            "timestamps": ["6.00"],
            "candidateTimestamps": ["6.00"],
            "observations": [{
                "frameTimeSeconds": 6.0,
                "inliers": 10,
                "inlierRatio": 0.30,
                "projectedAreaRatio": 0.03,
                "appearanceCorrelation": 0.20,
                "matchScore": 1.0,
                "frameSize": {"width": 540, "height": 960},
                "visibleBoundingBox": {"x": 381, "y": 321, "width": 159, "height": 373},
                "boundingBox": {"x": 381, "y": 321, "width": 733, "height": 373},
            }],
            "topCandidate": {
                "frameTimeSeconds": 6.0, "inliers": 10, "inlierRatio": 0.30,
                "projectedAreaRatio": 0.03, "appearanceCorrelation": 0.20, "matchScore": 1.0,
            },
            "confidence": 0.55,
        }

    def test_candidate_overlapping_truck_is_not_accepted(self):
        poster = self._poster_candidate()
        vehicles = {
            "status": "DETECTED",
            "observations": [{
                "frameTimeSeconds": 6.0,
                "vehicles": [{
                    "class": "truck", "confidence": 0.91,
                    "box": {"x": 300, "y": 150, "width": 240, "height": 520},
                }],
            }],
        }
        result = apply_poster_vehicle_context(poster, vehicles)
        self.assertEqual(result["status"], "REVIEW")
        self.assertEqual(result["contextValidation"]["status"], "REJECTED_VEHICLE_SURFACE")
        self.assertEqual(result["contextValidation"]["reasonCode"], "POSTER_CANDIDATE_OVERLAPS_VEHICLE")
        self.assertEqual(result["timestamps"], [])
        self.assertIn("6.00", result["candidateTimestamps"])

    def test_candidate_requires_vehicle_model_availability(self):
        result = apply_poster_vehicle_context(
            self._poster_candidate(),
            {"status": "MODEL_UNAVAILABLE", "observations": []},
        )
        self.assertEqual(result["status"], "REVIEW")
        self.assertEqual(result["contextValidation"]["reasonCode"], "VEHICLE_CONTEXT_MODEL_UNAVAILABLE")

    def test_single_frame_weak_candidate_remains_review_even_without_vehicle_overlap(self):
        result = apply_poster_vehicle_context(
            self._poster_candidate(),
            {"status": "NOT_DETECTED", "observations": []},
        )
        self.assertEqual(result["status"], "REVIEW")
        self.assertEqual(result["contextValidation"]["reasonCode"], "POSTER_MATCH_NOT_REPEATED")

    def test_bbox_overlap_uses_visible_candidate_area(self):
        overlap = bbox_overlap_ratio_of_candidate(
            {"x": 381, "y": 321, "width": 159, "height": 373},
            {"x": 300, "y": 150, "width": 240, "height": 520},
        )
        self.assertGreaterEqual(overlap, 0.80)


class Places365CategoryTests(unittest.TestCase):
    def test_normalizes_official_places365_prefix(self):
        self.assertEqual(parse_places365_category_line("/g/general_store/indoor 160"), "general_store/indoor")
        self.assertEqual(parse_places365_category_line("/s/shopfront 301"), "shopfront")
        self.assertEqual(parse_places365_category_line("/m/market/outdoor 223"), "market/outdoor")

    def test_ignores_blank_or_invalid_category_lines(self):
        self.assertIsNone(parse_places365_category_line(""))
        self.assertIsNone(parse_places365_category_line("not a category"))


class FallbackStatusTests(unittest.TestCase):
    def test_person_fallback_never_marks_missing_model_as_detected(self):
        frame = np.zeros((360, 640, 3), dtype=np.uint8)
        result = detect_people([(0.0, frame)])
        if result["method"] == "OPENCV_HOG_FALLBACK":
            self.assertIn(result["status"], {"REVIEW", "INCONCLUSIVE"})

    def test_shop_model_reports_unavailable_when_weights_missing(self):
        result = detect_shop_scenes([(0.0, np.zeros((360, 640, 3), dtype=np.uint8))])
        if result["status"] == "MODEL_UNAVAILABLE":
            self.assertIn("Places365", result["reason"])


if __name__ == "__main__":
    unittest.main()
