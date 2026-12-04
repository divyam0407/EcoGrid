"""Read-only offline evaluation of baseline vs occupancy Random Forest models.

Input is a JSON file exported by the guarded backend runner after its read-only
identity check. Rows are already aligned using EcoGrid's TypeScript as-of helper.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestRegressor

from intelligence.app.core.forecasting.preprocessing import OCCUPANCY_FEATURES, make_supervised, prepare_hourly


def metrics(actual: np.ndarray, predicted: np.ndarray) -> dict[str, Any]:
    actual = np.asarray(actual, dtype=float)
    predicted = np.asarray(predicted, dtype=float)
    mask = np.isfinite(actual) & np.isfinite(predicted)
    y, p = actual[mask], predicted[mask]
    if not len(y):
        return {"n": 0, "mae": None, "rmse": None, "mape": None, "smape": None, "wape": None}
    error = np.abs(y - p)
    mape_mask = np.abs(y) > 0.1
    smape_denom = np.abs(y) + np.abs(p)
    smape_mask = smape_denom > 1e-8
    return {
        "n": int(len(y)), "mae": float(error.mean()), "rmse": float(np.sqrt(np.mean((y - p) ** 2))),
        "mape": float(np.mean(error[mape_mask] / np.abs(y[mape_mask])) * 100) if mape_mask.any() else None,
        "mape_n": int(mape_mask.sum()),
        "smape": float(np.mean(2 * error[smape_mask] / smape_denom[smape_mask]) * 100) if smape_mask.any() else None,
        "wape": float(error.sum() / np.abs(y).sum() * 100) if np.abs(y).sum() > 1e-8 else None,
    }


def model() -> RandomForestRegressor:
    # Same Random Forest architecture and fixed settings as A8 forecasting.
    return RandomForestRegressor(n_estimators=160, max_depth=14, min_samples_leaf=2, n_jobs=-1, random_state=42)


def compare_meter(item: dict[str, Any]) -> dict[str, Any]:
    raw = item["readings"]
    hourly, quality = prepare_hourly(raw, item.get("timezone") or "Asia/Kolkata")
    usable, features = make_supervised(hourly)
    if len(usable) < 300:
        return {"meter_id": item["meter_id"], "meter_name": item["meter_name"], "building_id": item["building_id"],
                "building_name": item["building_name"], "available": False, "reason": "Fewer than 300 usable hourly target rows.",
                "quality": quality, "usable_hourly_rows": len(usable)}
    n = len(usable)
    train_end, validation_end = int(n * .70), int(n * .85)
    train, validation, test = usable.iloc[:train_end], usable.iloc[train_end:validation_end], usable.iloc[validation_end:]
    occupancy_complete = usable[OCCUPANCY_FEATURES].notna().all(axis=1) if all(c in usable for c in OCCUPANCY_FEATURES) else pd.Series(False, index=usable.index)
    occ_train = train.loc[occupancy_complete.loc[train.index]]
    occ_validation = validation.loc[occupancy_complete.loc[validation.index]]
    occ_test = test.loc[occupancy_complete.loc[test.index]]
    if len(occ_train) < 30 or len(occ_validation) == 0 or len(occ_test) == 0:
        return {"meter_id": item["meter_id"], "meter_name": item["meter_name"], "building_id": item["building_id"],
                "building_name": item["building_name"], "available": False, "reason": "Insufficient complete causal occupancy rows in one or more chronological partitions.",
                "quality": quality, "usable_hourly_rows": n, "split_rows": {"train": len(train), "validation": len(validation), "test": len(test)},
                "occupancy_split_rows": {"train": len(occ_train), "validation": len(occ_validation), "test": len(occ_test)}}

    # Tune-free matched evaluation. The baseline can train on every energy row;
    # both models are scored on exactly the occupancy-complete test index.
    baseline_validation_model = model().fit(train[features], train.consumption_kwh)
    occupancy_features = [*features, *OCCUPANCY_FEATURES]
    occupancy_validation_model = model().fit(occ_train[occupancy_features], occ_train.consumption_kwh)
    baseline_validation = baseline_validation_model.predict(occ_validation[features])
    occupancy_validation = occupancy_validation_model.predict(occ_validation[occupancy_features])

    fit_rows = pd.concat([train, validation])
    fit_occ_rows = pd.concat([occ_train, occ_validation])
    baseline_final = model().fit(fit_rows[features], fit_rows.consumption_kwh)
    occupancy_final = model().fit(fit_occ_rows[occupancy_features], fit_occ_rows.consumption_kwh)
    baseline_test = baseline_final.predict(occ_test[features])
    occupancy_test = occupancy_final.predict(occ_test[occupancy_features])
    actual_test = occ_test.consumption_kwh.to_numpy(dtype=float)

    baseline_full_test = None
    unmatched_test = test.loc[~occupancy_complete.loc[test.index]]
    if len(unmatched_test):
        baseline_full_test = metrics(unmatched_test.consumption_kwh.to_numpy(), baseline_final.predict(unmatched_test[features]))
    matched_baseline_metrics = metrics(actual_test, baseline_test) if len(occ_test) else None
    unmatched_delta_percent = None
    if matched_baseline_metrics and baseline_full_test and baseline_full_test["mae"] > 1e-12:
        unmatched_delta_percent = (matched_baseline_metrics["mae"] - baseline_full_test["mae"]) / baseline_full_test["mae"] * 100
    train_occupancy = train.loc[occupancy_complete.loc[train.index], "occupancy_count"].dropna()
    occupancy_threshold = float(train_occupancy.median()) if len(train_occupancy) else None
    if occupancy_threshold is not None:
        low_mask = occ_test.occupancy_count < occupancy_threshold
        high_mask = ~low_mask
        strata = {
            "low_occupancy_below_training_median": {
                "threshold_people": occupancy_threshold, "baseline": metrics(actual_test[low_mask], baseline_test[low_mask]),
                "occupancy_aware": metrics(actual_test[low_mask], occupancy_test[low_mask])},
            "high_occupancy_at_or_above_training_median": {
                "threshold_people": occupancy_threshold, "baseline": metrics(actual_test[high_mask], baseline_test[high_mask]),
                "occupancy_aware": metrics(actual_test[high_mask], occupancy_test[high_mask])},
        }
    else:
        strata = None

    periods = []
    period_groups = np.array_split(np.arange(len(occ_test)), min(4, len(occ_test)))
    for part_index, positions in enumerate(period_groups, 1):
        if not len(positions):
            continue
        periods.append({"test_segment": part_index,
                        "start": str(occ_test.timestamp.iloc[positions[0]]), "end": str(occ_test.timestamp.iloc[positions[-1]]),
                        "baseline": metrics(actual_test[positions], baseline_test[positions]),
                        "occupancy_aware": metrics(actual_test[positions], occupancy_test[positions])})

    def uplift(base, aware):
        return None if not base or base <= 1e-12 or aware is None else (base - aware) / base * 100

    source_matched = sum(1 for row in raw if row.get("occupancy_match") in ("EXACT", "PREVIOUS") and row.get("occupancy_count") is not None)
    source_total = len(raw)
    return {
        "available": True, "meter_id": item["meter_id"], "meter_name": item["meter_name"],
        "building_id": item["building_id"], "building_name": item["building_name"], "data_source": item["data_source"],
        "timezone": item.get("timezone") or "Asia/Kolkata", "quality": quality,
        "usable_hourly_rows": n,
        "split_rows": {"baseline_train": len(train), "baseline_validation": len(validation), "baseline_test": len(test),
                       "occupancy_train": len(occ_train), "occupancy_validation": len(occ_validation), "occupancy_test_matched": len(occ_test),
                       "test_unmatched_occupancy": len(unmatched_test)},
        "periods": {"train": [str(train.timestamp.iloc[0]), str(train.timestamp.iloc[-1])],
                    "validation": [str(validation.timestamp.iloc[0]), str(validation.timestamp.iloc[-1])],
                    "test": [str(test.timestamp.iloc[0]), str(test.timestamp.iloc[-1])]},
        "source_observation_coverage": {"energy_observations": source_total, "matched_causal_occupancy": source_matched,
             "unmatched_or_stale": source_total - source_matched, "matched_percent": source_matched / source_total * 100 if source_total else None,
             "tolerance_minutes": 10},
        "matched_test_metrics": {"baseline": metrics(actual_test, baseline_test), "occupancy_aware": metrics(actual_test, occupancy_test),
             "mae_improvement_percent": uplift(metrics(actual_test, baseline_test)["mae"], metrics(actual_test, occupancy_test)["mae"]),
             "rmse_improvement_percent": uplift(metrics(actual_test, baseline_test)["rmse"], metrics(actual_test, occupancy_test)["rmse"]),
             "smape_improvement_percent": uplift(metrics(actual_test, baseline_test)["smape"], metrics(actual_test, occupancy_test)["smape"])},
        "matched_validation_metrics": {"baseline": metrics(occ_validation.consumption_kwh.to_numpy(), baseline_validation),
             "occupancy_aware": metrics(occ_validation.consumption_kwh.to_numpy(), occupancy_validation)},
        "baseline_unmatched_test_metrics": baseline_full_test,
        "missing_occupancy_comparison": {"matched_test_baseline_mae": matched_baseline_metrics["mae"] if matched_baseline_metrics else None,
             "unmatched_test_baseline_mae": baseline_full_test["mae"] if baseline_full_test else None,
             "matched_minus_unmatched_mae_percent_of_unmatched": unmatched_delta_percent,
             "interpretation": "Descriptive subgroup comparison only; occupancy missingness may not be random."},
        "occupancy_strata": strata, "chronological_test_segments": periods,
        "_pool": {"actual": actual_test.tolist(), "baseline": baseline_test.tolist(), "occupancy_aware": occupancy_test.tolist(),
                  "low": (occ_test.occupancy_count < occupancy_threshold).tolist() if occupancy_threshold is not None else [],
                  "threshold": occupancy_threshold, "baseline_train_rows": len(train), "baseline_validation_rows": len(validation),
                  "baseline_test_rows": len(test), "occupancy_train_rows": len(occ_train),
                  "occupancy_validation_rows": len(occ_validation), "occupancy_test_rows": len(occ_test)},
    }


def aggregate(items: list[dict[str, Any]]) -> dict[str, Any]:
    """Pool meter-interval errors; readings are never summed across meters."""
    actual = np.asarray([v for item in items for v in item["_pool"]["actual"]], dtype=float)
    baseline = np.asarray([v for item in items for v in item["_pool"]["baseline"]], dtype=float)
    aware = np.asarray([v for item in items for v in item["_pool"]["occupancy_aware"]], dtype=float)
    base_metrics, aware_metrics = metrics(actual, baseline), metrics(actual, aware)
    improvement = lambda base, new: None if base is None or base <= 1e-12 or new is None else (base - new) / base * 100
    low_actual, low_base, low_aware, high_actual, high_base, high_aware = [], [], [], [], [], []
    by_building: dict[tuple[str, str], list[dict[str, list[float]]]] = {}
    for item in items:
        key = (item["building_id"], item["building_name"])
        by_building.setdefault(key, []).append(item["_pool"])
        part = item["_pool"]
        if part["low"]:
            for idx, is_low in enumerate(part["low"]):
                target = (low_actual, low_base, low_aware) if is_low else (high_actual, high_base, high_aware)
                target[0].append(part["actual"][idx]); target[1].append(part["baseline"][idx]); target[2].append(part["occupancy_aware"][idx])
    buildings = []
    for (building_id, building_name), groups in by_building.items():
        ay = np.asarray([v for group in groups for v in group["actual"]]); bp = np.asarray([v for group in groups for v in group["baseline"]]); op = np.asarray([v for group in groups for v in group["occupancy_aware"]])
        bm, om = metrics(ay, bp), metrics(ay, op)
        buildings.append({"building_id": building_id, "building_name": building_name, "meter_count": sum(1 for i in items if i["building_id"] == building_id),
                          "matched_test_rows": bm["n"], "baseline": bm, "occupancy_aware": om,
                          "baseline_train_rows": sum(g["baseline_train_rows"] for g in groups),
                          "occupancy_train_rows": sum(g["occupancy_train_rows"] for g in groups),
                          "mae_improvement_percent": improvement(bm["mae"], om["mae"]),
                          "rmse_improvement_percent": improvement(bm["rmse"], om["rmse"])})
    buildings.sort(key=lambda v: v["mae_improvement_percent"] if v["mae_improvement_percent"] is not None else -float("inf"), reverse=True)
    return {"overall_pooled_meter_interval_rows": {"matched_test_rows": base_metrics["n"], "baseline": base_metrics, "occupancy_aware": aware_metrics,
             "mae_improvement_percent": improvement(base_metrics["mae"], aware_metrics["mae"]),
             "rmse_improvement_percent": improvement(base_metrics["rmse"], aware_metrics["rmse"]),
             "smape_improvement_percent": improvement(base_metrics["smape"], aware_metrics["smape"])},
            "pooled_usable_rows": {name: sum(item["_pool"][name] for item in items) for name in (
                "baseline_train_rows", "baseline_validation_rows", "baseline_test_rows", "occupancy_train_rows", "occupancy_validation_rows", "occupancy_test_rows")},
            "per_building_pooled_meter_interval_rows": buildings,
            "occupancy_strata_pooled": {
                "low_occupancy": {"baseline": metrics(np.asarray(low_actual), np.asarray(low_base)), "occupancy_aware": metrics(np.asarray(low_actual), np.asarray(low_aware))},
                "high_occupancy": {"baseline": metrics(np.asarray(high_actual), np.asarray(high_base)), "occupancy_aware": metrics(np.asarray(high_actual), np.asarray(high_aware))},
                "definition": "Per-meter low/high split uses that meter's training-period median occupancy; pooling retains distinct meter intervals."},
            "meters_with_occupancy_mae_improvement": sum(1 for item in items if item["matched_test_metrics"]["mae_improvement_percent"] > 0),
            "meters_with_occupancy_mae_deterioration_or_tie": sum(1 for item in items if item["matched_test_metrics"]["mae_improvement_percent"] <= 0)}


def evaluate(data: dict[str, Any]) -> dict[str, Any]:
    results = [compare_meter(item) for item in data["meters"]]
    valid = [item for item in results if item.get("available")]
    summary = aggregate(valid) if valid else {"overall_pooled_meter_interval_rows": None, "per_building_pooled_meter_interval_rows": [], "reason": "No meter has sufficient matched chronological data."}
    for item in results:
        item.pop("_pool", None)
    return {"database": "ecogrid_demo", "organization": data["organization"], "summary": summary,
            "methodology": {"model": "RandomForestRegressor(n_estimators=160,max_depth=14,min_samples_leaf=2,random_state=42)",
                "split": "chronological 70/15/15; validation reports before final refit; final test refit on train+validation",
                "equivalent_test": "both models scored on identical hourly test rows with all causal occupancy features available",
                "occupancy": "existing EcoGrid as-of alignment; building and tenant scoped; latest valid sample at/before energy timestamp; max age 10 minutes; no interpolation",
                "aggregation": "pooled meter-interval metrics; do not sum main/UPS or different meter energy",
                "occupancy_strata": "low/high labels use test-hour observed occupancy only for retrospective slicing; each meter's threshold is its training-period median. These labels are not model inputs",
                "future_profile": "retrospective evaluation only; no future occupancy profile is asserted or used for deployment"},
            "deployment_recommendation": {"status": "DO_NOT_DEPLOY_AS_OPERATIONAL_DEFAULT", "reason": "Future occupancy profiles are unavailable. Retrospective accuracy comparison alone does not provide known-ahead occupancy inputs for a deployable future forecast."},
            "meters": results}


if __name__ == "__main__":
    payload = json.loads(Path(sys.argv[1]).read_text())
    print(json.dumps(evaluate(payload), allow_nan=False))
