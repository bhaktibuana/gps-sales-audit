import unittest

from app.main import parse_coordinate_text, parse_overlay_timestamp, select_coordinate_consensus


class CoordinateParserTests(unittest.TestCase):
    def test_geo_tracker_south_east_format(self):
        self.assertEqual(
            parse_coordinate_text("-7.2444S +112.0988E"),
            {"latitude": -7.2444, "longitude": 112.0988},
        )

    def test_decimal_comma_format(self):
        self.assertEqual(
            parse_coordinate_text("-7,1981S +112,0886E"),
            {"latitude": -7.1981, "longitude": 112.0886},
        )

    def test_recovers_ocr_punctuation_substitutions(self):
        self.assertEqual(
            parse_coordinate_text("-7'2950S #12.0164E"),
            {"latitude": -7.2950, "longitude": 12.0164},
        )

    def test_recovers_whitespace_after_decimal_separator(self):
        self.assertEqual(
            parse_coordinate_text("-7. 2950S +112. 0164E"),
            {"latitude": -7.2950, "longitude": 112.0164},
        )

    def test_does_not_invent_missing_latitude_sign_or_longitude_digits(self):
        self.assertIsNone(parse_coordinate_text("7.27778 4112.0141 E"))
        self.assertIsNone(parse_coordinate_text("77277785 +112.0141E"))

    def test_recovers_apostrophe_before_longitude(self):
        self.assertEqual(
            parse_coordinate_text("-7.2950S' +112.0164E"),
            {"latitude": -7.2950, "longitude": 112.0164},
        )

    def test_do_not_accept_latitude_without_hemisphere_or_sign(self):
        self.assertIsNone(parse_coordinate_text("7.1981 +112.0886E"))

    def test_west_and_north_hemispheres(self):
        self.assertEqual(
            parse_coordinate_text("7.1981N 112.0886W"),
            {"latitude": 7.1981, "longitude": -112.0886},
        )


class CoordinateConsensusTests(unittest.TestCase):
    def point(self, lat, lon):
        return {"latitude": lat, "longitude": lon}

    def test_accepts_majority_and_rejects_single_ocr_outlier(self):
        points = [
            self.point(-7.2975, 112.0164),
            self.point(-7.2975, 112.0164),
            self.point(-7.2975, 112.0164),
            self.point(-7.2975, 112.0164),
            self.point(-7.2975, 112.0164),
            self.point(-7.2975, 112.0164),
            self.point(-27.2975, 112.0164),
        ]
        result = select_coordinate_consensus(points)
        self.assertEqual(result["status"], "CONSISTENT_WITH_OUTLIERS")
        self.assertEqual(result["inlier_count"], 6)
        self.assertEqual(result["accepted_coordinate"], {"latitude": -7.2975, "longitude": 112.0164})

    def test_accepts_three_of_four_with_one_digit_ocr_outlier(self):
        result = select_coordinate_consensus([
            self.point(-7.29505, 112.0164),
            self.point(-7.29505, 112.0164),
            self.point(-7.29505, 112.0164),
            self.point(-7.29505, 12.0164),
        ])
        self.assertEqual(result["status"], "CONSISTENT_WITH_OUTLIERS")
        self.assertEqual(result["inlier_count"], 3)
        self.assertEqual(result["accepted_coordinate"], {"latitude": -7.29505, "longitude": 112.0164})

    def test_rejects_all_dispersed_observations(self):
        points = [
            self.point(-7.3254, 112.0090),
            self.point(-7.3154, 112.0190),
            self.point(-7.3054, 112.0290),
            self.point(-7.2954, 112.0390),
        ]
        result = select_coordinate_consensus(points)
        self.assertEqual(result["status"], "INCONSISTENT")
        self.assertIsNone(result["accepted_coordinate"])

    def test_single_observation_is_preserved_as_candidate(self):
        result = select_coordinate_consensus([self.point(-7.2975, 112.0164)])
        self.assertEqual(result["status"], "SINGLE_OBSERVATION_CANDIDATE")
        self.assertEqual(result["accepted_coordinate"], {"latitude": -7.2975, "longitude": 112.0164})

    def test_accepts_two_nearby_observations(self):
        result = select_coordinate_consensus([
            self.point(-7.2975, 112.0164),
            self.point(-7.29751, 112.01641),
        ])
        self.assertEqual(result["status"], "CONSISTENT")
        self.assertIsNotNone(result["accepted_coordinate"])


class TimestampParserTests(unittest.TestCase):
    def test_english_month_timestamp_is_converted_to_wib(self):
        self.assertEqual(
            parse_overlay_timestamp("Sep 2, 2026 13:18:43"),
            "2026-09-02T13:18:43+07:00",
        )

    def test_numeric_date_timestamp(self):
        self.assertEqual(
            parse_overlay_timestamp("02/09/2026 11:11:53"),
            "2026-09-02T11:11:53+07:00",
        )


if __name__ == "__main__":
    unittest.main()
