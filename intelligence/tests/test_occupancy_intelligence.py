import unittest
from datetime import datetime, timedelta, timezone

from intelligence.app.core.anomaly_detection.statistical import AnomalyDetectionEngine


class OccupancyAnomalyTests(unittest.TestCase):
    def readings(self, current_occupancy, current_energy):
        start = datetime(2024, 1, 1, 10, tzinfo=timezone.utc)  # Monday 10:00 UTC
        rows = []
        for week in range(8):
            stamp = start + timedelta(days=7 * week)
            people, energy = (2, 3) if week < 4 else (80, 40)
            rows.append({"timestamp": stamp.isoformat(), "consumption_kwh": energy, "meter_id": "meter-a", "building_id": "building-a",
                         "quality_status": "MEASURED", "occupancy_count": people, "occupancy_match": "EXACT",
                         "occupancy_timestamp": stamp.isoformat(), "occupancy_age_ms": 0})
        target = start + timedelta(days=7 * 8)
        rows.append({"timestamp": target.isoformat(), "consumption_kwh": current_energy, "meter_id": "meter-a", "building_id": "building-a",
                     "quality_status": "MEASURED", "occupancy_count": current_occupancy, "occupancy_match": "PREVIOUS",
                     "occupancy_timestamp": (target - timedelta(minutes=5)).isoformat(), "occupancy_age_ms": 300000})
        return rows

    def test_flags_high_energy_against_comparable_low_occupancy_history(self):
        result = AnomalyDetectionEngine("robust", sensitivity=2, timezone="UTC").detect(self.readings(2, 15))
        target = [item for item in result if item["timestamp"].startswith("2024-02-26")]
        self.assertEqual(len(target), 1)
        self.assertTrue(target[0]["occupancy_context"]["conditioned_baseline"])
        self.assertEqual(target[0]["occupancy_context"]["baseline_occupancy_count"], 2)
        self.assertIn("comparable at occupancy 2", target[0]["description"])

    def test_zero_occupancy_is_compared_without_division(self):
        rows = self.readings(0, 15)
        for row in rows[:-1]:
            if row["occupancy_count"] == 2:
                row["occupancy_count"] = 0
                row["consumption_kwh"] = 3
        result = AnomalyDetectionEngine("robust", sensitivity=2, timezone="UTC").detect(rows)
        target = [item for item in result if item["timestamp"].startswith("2024-02-26")]
        self.assertEqual(len(target), 1)
        self.assertEqual(target[0]["occupancy_context"]["occupancy_count"], 0)
        self.assertTrue(target[0]["occupancy_context"]["conditioned_baseline"])

    def test_missing_occupancy_is_explicit_and_does_not_invent_value(self):
        rows = self.readings(2, 15)
        for row in rows:
            row["occupancy_count"] = None
            row["occupancy_match"] = "UNMATCHED"
        for row in rows[:-1]:
            row["consumption_kwh"] = 10
        result = AnomalyDetectionEngine("robust", sensitivity=2, timezone="UTC").detect(rows)
        target = [item for item in result if item["timestamp"].startswith("2024-02-26")]
        self.assertEqual(len(target), 1)
        self.assertEqual(target[0]["occupancy_context"]["status"], "OCCUPANCY_UNAVAILABLE")
        self.assertIsNone(target[0]["occupancy_context"]["occupancy_count"])


if __name__ == "__main__":
    unittest.main()
