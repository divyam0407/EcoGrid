# IIIT Delhi occupancy forecasting evaluation

Run from a normal macOS Terminal when local PostgreSQL is available:

```sh
cd /path/to/ecogrid/backend
npm run demo:db -- evaluate-occupancy
```

The command uses `backend/scripts/demo-db.ts`, which accepts only the local `ecogrid_db` base configuration and rewrites the child process target to `ecogrid_demo`. The evaluator starts a read-only transaction, checks `current_database()` and `current_user` before any inventory query, and stops unless the database name is exactly `ecogrid_demo`. It selects exactly one organization named IIIT Delhi, queries only its I-BLEND meters, readings and building-level occupancy, and does not query other organizations. No migration, import, seed, write, model registration, or database change is performed.

The backend applies the existing `alignOccupancy` helper to the raw database rows and writes a temporary JSON input under the operating system temporary directory. The Python evaluator removes this file and directory after reporting. If the Python environment is not on `python3`, set `PYTHON_EXECUTABLE` to the project interpreter path before running the command.

The evaluator compares the existing A8 Random Forest configuration with the same Random Forest plus prior-hour occupancy, occupancy delta, and six-hour occupancy mean. Both are evaluated on exactly the same test hours with all required causal occupancy features. Training, validation, and test windows are chronological 70/15/15; final test fits use train plus validation. It reports matched and unmatched coverage, baseline performance on test hours lacking occupancy, per-meter and per-building pooled metrics, pooled meter-interval metrics, low/high retrospective occupancy strata, and four chronological test segments.

Positive improvement percentages mean error decreased: `(baseline error - occupancy model error) / baseline error * 100`. MAPE excludes actual energy values with absolute magnitude at most 0.1 kWh; sMAPE excludes zero-denominator pairs. Overall metrics pool distinct meter-interval errors; they never add readings from main and UPS meters together. The occupancy strata use each meter's training-period median to divide test rows; test-period observed occupancy is only used to label retrospective subgroups, never as a predictor.

This is a retrospective evaluation. Since no future occupancy profile is available, the results alone do not authorize registering or activating an occupancy-aware model as the production forecast default.
