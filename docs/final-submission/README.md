# EcoGrid final submission package

This folder contains the F1–F4 technical report, editable slide deck, implementation notes, diagram sources/exports and a presenter walkthrough. The source repository remains authoritative; this folder explains the implementation as inspected for F5. No application logic or database schema was changed for this package.

## Deliverables

- [Editable project report (DOCX)](EcoGrid_Final_Project_Report.docx).
- [Editable 15-slide presentation (PPTX)](output/EcoGrid_Final_Presentation_Final.pptx).
- Technical chapters: [overview](01-project-overview.md), [architecture](02-architecture.md), [modules and APIs](03-modules-and-api.md), [database and provenance](04-database-and-provenance.md), [algorithms](05-algorithms-and-methodology.md), [testing and results](06-testing-and-results.md), and [limitations/future work](07-limitations-and-future-work.md).
- [References](REFERENCES.md) and [8–12 minute demo walkthrough](demo-walkthrough.md).
- Eight [editable Mermaid sources](diagrams/): `01-overall-architecture.mmd`, `02-component-interaction.mmd`, `03-ingestion-pipeline.mmd`, `04-forecast-anomaly.mmd`, `05-operational-intelligence.mmd`, `06-optimization-digital-twin.mmd`, `07-simulated-telemetry.mmd`, and `08-database-er.mmd`. PNG exports are in [diagrams/rendered](diagrams/rendered/).
- `assets/` contains diagram images used in the report. No genuine application screenshots were present in the repository; the presentation retains conceptual diagrams rather than simulated UI images.

## Source of truth and claims

Implementation descriptions were checked against the current Prisma schema, Express routes, Python service, tests and existing demo documentation. ABC University is fictional and its records are synthetic. The local walkthrough references the repository’s [demo-data guide](../demo-data.md); passwords and `.env` values are deliberately excluded here. Do not interpret solver status `OPTIMAL` as realized savings. Savings are `ESTIMATED_UNVERIFIED`.

## Open the report and presentation

Open the DOCX and PPTX in Microsoft Word/PowerPoint, LibreOffice, or compatible editors. The PPTX uses editable text and shapes. Mermaid files are plain-text editable diagram sources. Screenshots of a live application were unavailable as trustworthy submission assets, so none are fabricated.

## Verification

The report records milestone-specific evidence and its limits. Document package integrity, rendering, slide count and `git diff --check` should be checked when these deliverables are finalized. This documentation task does not rerun application suites or claim new application test results.
