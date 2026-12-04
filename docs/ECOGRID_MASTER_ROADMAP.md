# EcoGrid Master Roadmap

Status reflects code and verification in this repository as of 2 December 2026. “Implemented” does not imply that production data has been loaded or a capability has been validated against a live campus.

| # | Milestone | Status | Dependencies / evidence |
|---|---|---|---|
| 1 | Campus data onboarding | Implemented | Organization-scoped energy, occupancy, weather and Operational Dataset import workflows; isolated integration coverage exists for occupancy. |
| 2 | Academic calendar integration | Implemented; migration/import pending | Date-only I-BLEND storage/import, validation, provenance, duplicate/conflict handling and review are implemented. The five source CSVs are not in the workspace and no calendar rows have been imported. Apply the additive migration, then upload the five files. |
| 3 | Tariff management | Implemented; source data pending | Draft/active configuration, effective dates, local timezone, flat/TOU/slab structures, version overlap checks and optional bill components are implemented. IIIT Delhi has no verified rates/provider bill in this task; enter source-backed values before activating. |
| 4 | Operational Intelligence | Implemented; calendar data pending | Timetable/event and building/room scoped analysis exists. Daily calendar energy and observed building-occupancy comparisons are implemented; results only exist where imported calendar dates overlap readings. |
| 5 | Occupancy forecasting | Experimental | Chronological IIIT Delhi evaluation is complete; occupancy did not show meaningful overall improvement. Keep the baseline production default. |
| 6 | Energy demand forecasting | Implemented baseline | Existing baseline forecasting remains in production. Review real-world evaluation coverage before deployment decisions. |
| 7 | Weather-aware intelligence | Pending integration | Historical station observations exist, but their 2018 dates do not overlap the 2013–2017 energy/occupancy history. No accuracy benefit is established. |
| 8 | Advanced anomaly detection | In progress | Existing anomaly workflows and evidence models exist; expand with validated operational baselines and calibrated confidence. |
| 9 | Financial intelligence | Partial | Dashboard cost summaries, per-meter/day/month estimates, local time-of-use rate selection and coverage disclosure are implemented. Actual bills, full historical tariff coverage and supported billing rules remain prerequisites for actual-cost claims. |
| 10 | Tariff-aware optimization | Partial | The optimizer consumes an explicitly selected active flat/TOU tariff and forecast horizon. Demand billing, slab billing, missing actual tariff schedules and verified IIIT rates remain limitations. |
| 11 | Solar and battery optimization | Partial | Existing solar/battery optimization and scenario workflows are available; validate asset and tariff assumptions before operational use. |
| 12 | Transformer integration | Pending | Requires transformer asset/telemetry sources, electrical topology and safety limits. |
| 13 | Campus digital twin | In progress | Existing scenario and digital-twin flows are assumption-driven; connect verified asset topology and measured operational constraints. |
| 14 | Real-time monitoring | Partial | A labelled synthetic telemetry simulator is present. Real meters and a verified ingestion deployment are required for live monitoring. |
| 15 | Scenario simulation | Implemented prototype | Existing scenario APIs and optimizer support bounded simulation; validate outputs against campus engineering review. |
| 16 | University management dashboard | Partial | Energy, operations, recommendations, calendar comparison and supported energy-charge estimates are visible; actual bill components and calendar data remain pending. |
| 17 | Multi-tenant SaaS readiness | In progress | Tenant-scoped access, memberships, audit logging and subscription foundations exist. Continue security, operational and billing readiness work. |
| 18 | Real-world pilot and commercial deployment | Pending | Requires approved campus tariff/bill data, calendar import, operational review, user acceptance, production monitoring and deployment/security sign-off. |

## Data and decision boundaries

- The I-BLEND daily calendar stores the original date, `working_day` value, `activity` code, source row and source file provenance. `H` and `L` are source labels; neither is interpreted as a holiday or activity meaning.
- The calendar source covers 1 August 2013 through 31 December 2017. Do not use it as future calendar input after 2017; import a future calendar separately.
- IIIT Delhi’s organization timezone is currently UTC in the reported database context. Calendar source dates and Indian tariff periods use Asia/Kolkata explicitly; the global organization timezone is not changed here.
- Historical weather currently does not overlap energy/occupancy history. Weather-aware accuracy claims require overlapping observations and chronological validation.
- The occupancy-aware model remains experimental; no production-default change is warranted by the completed comparison.
- Energy costs are estimates from configured energy rates only. Fixed, demand, duty, surcharge, power-factor and export components are excluded unless a supported calculation is added. A current tariff must not be retroactively presented as an actual historical bill.
- Main and UPS meter readings remain separate. Campus totals must avoid summing feeders until electrical topology confirms whether they overlap.

## Pending guarded database work

The additive Prisma migration for date-only calendar rows and tariff configuration is prepared but not applied. First use the guarded demo status command and verify the live database identity is `ecogrid_demo`; apply only after reviewing all pending migrations and confirming a fresh backup. No database connection, migration, or record write was performed for this milestone.
