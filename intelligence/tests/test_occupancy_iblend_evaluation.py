import unittest
import numpy as np
import pandas as pd

from intelligence.scripts.evaluate_occupancy_iblend import aggregate, compare_meter, metrics


class OccupancyEvaluationRunnerTests(unittest.TestCase):
    def fixture(self):
        stamps = pd.date_range("2016-01-01", periods=24 * 45, freq="h", tz="UTC")
        rows = []
        for index, stamp in enumerate(stamps):
            people = None if index % 31 == 0 else 5 + (index % 12)
            rows.append({"timestamp": stamp.isoformat(), "consumption_kwh": 20 + 2 * np.sin(index / 24) + (people or 0) * .15,
                         "interval_minutes": 60, "quality_status": "VALIDATED", "occupancy_count": people,
                         "occupancy_timestamp": (stamp - pd.Timedelta(minutes=5)).isoformat() if people is not None else None,
                         "occupancy_age_ms": 300000 if people is not None else None,
                         "occupancy_match": "PREVIOUS" if people is not None else "UNMATCHED"})
        return {"meter_id": "meter-main", "meter_name": "Main", "building_id": "building-a", "building_name": "ACB",
                "data_source": "IBLEND_REAL_WORLD", "timezone": "Asia/Kolkata", "readings": rows}

    def test_zero_actual_metrics_use_smape_and_exclude_unstable_mape_rows(self):
        result = metrics(np.asarray([0, 1, 2]), np.asarray([0, 2, 1]))
        self.assertEqual(result["n"], 3)
        self.assertEqual(result["mape_n"], 2)
        self.assertAlmostEqual(result["smape"], 200 / 3)

    def test_matched_models_use_identical_test_rows_and_report_missingness_and_splits(self):
        result = compare_meter(self.fixture())
        self.assertTrue(result["available"])
        baseline_n = result["matched_test_metrics"]["baseline"]["n"]
        aware_n = result["matched_test_metrics"]["occupancy_aware"]["n"]
        self.assertEqual(baseline_n, aware_n)
        self.assertGreater(result["split_rows"]["test_unmatched_occupancy"], 0)
        self.assertGreater(result["split_rows"]["occupancy_train"], 0)
        self.assertLess(result["periods"]["train"][1], result["periods"]["validation"][0])
        self.assertLess(result["periods"]["validation"][1], result["periods"]["test"][0])
        self.assertEqual(len(result["chronological_test_segments"]), 4)

    def test_aggregation_pools_meter_interval_errors_without_summing_meter_energy(self):
        first = compare_meter(self.fixture())
        second_input = self.fixture()
        second_input.update(meter_id="meter-ups", meter_name="UPS")
        second = compare_meter(second_input)
        summary = aggregate([first, second])
        self.assertEqual(summary["overall_pooled_meter_interval_rows"]["matched_test_rows"], first["matched_test_metrics"]["baseline"]["n"] * 2)
        self.assertEqual(summary["meters_with_occupancy_mae_improvement"] + summary["meters_with_occupancy_mae_deterioration_or_tie"], 2)
        self.assertEqual(summary["per_building_pooled_meter_interval_rows"][0]["meter_count"], 2)


if __name__ == "__main__":
    unittest.main()
