# Dataset Import Requirements

EcoGrid accepts user-supplied CSV files through the authenticated Dataset Imports
page. Phase 3A adds the ingestion path; it does not download third-party data.
The legacy import remains scoped to one organization and one source building /
meter per batch. Dataset Imports also provides a resumable multi-file energy
workflow. Each file has an independent EcoGrid building/meter mapping and its
own source identity, units, timezone, hash and file-level validation outcome.

## Source files

| Source | Required files | Optional files | Import granularity and limits |
| --- | --- | --- | --- |
| I-BLEND | Readings CSV with `timestamp`/`time`/`date` and `power_w`/`power`/`active_power`, or a cumulative `energy_kwh`/`cumulative_kwh`/`kwh` column | Building-level occupancy CSV with `timestamp` and `occupancy_count` | Electrical telemetry is normalized to hourly intervals. Instantaneous values must be declared W or kW; cumulative values must be kWh. Occupancy remains building-level and is imported only when provided. |
| BDG2 | Electricity readings CSV, metadata CSV with source building and site identifiers | Weather CSV | Select a source building ID present in both readings and metadata. Electricity values must be declared kWh, Wh or MWh. The importer rejects ambiguous or nonexistent local times and missing/invalid readings; it does not fill gaps. |
| ASHRAE GEPIII | Train readings CSV, building metadata CSV | Weather CSV | Select a source building ID present in both files. Only electricity meter `0` is imported. Electricity values must be kWh, Wh or MWh. Occupancy and operational schedules are not provided by this import path. Ambiguous or nonexistent local times are rejected. |

The importer reports exact column and unit validation errors when a file does not
match its expected source format. The user must provide a correct source
timezone through a source-supported dataset; the application does not guess a
campus timezone from a filename. Source local timestamps are retained alongside
the normalized UTC timestamp.

## I-BLEND profile and automatic mapping

The resumable import page includes an I-BLEND — IIIT Delhi profile. It reads
only up to 64 KiB from each selected file in the browser for header and sample
inspection; the complete data remains in the existing chunked, streaming path.
Filename patterns identify the seven building mains files, the two hostel UPS
files, three individual transformer files, two aggregate files and two
`data_present_status` coverage files. The server also checks the sampled column
names before reporting a mains/UPS mapping as importable. A `power_w` header is
explicitly interpreted as watts; a generic `power` header is interpreted as
watts only when multiple expected electrical telemetry columns are present.
Unix seconds and milliseconds are detected from sampled values in the known
I-BLEND date range. They are parsed as UTC epoch instants. Local wall-clock
timestamps are interpreted once in `Asia/Kolkata` and stored internally in
UTC.

The explicit workspace setup action creates or reuses
`IIIT Delhi — I-BLEND Research Dataset` for the authorized organization admin,
then provisions the seven source buildings, one main feeder per building and
separate UPS feeders for the boys' and girls' hostel. Setup is scoped to this
workspace and never edits ABC University. Existing organization membership is
required to reuse an existing workspace; a platform admin can add their own
membership. The current Prisma schema has no transformer topology/entity, so
transformer sources are recognized but not mapped into ordinary building
meters. Aggregate files are identified as a separate granularity and are not
auto-mapped; users should remove them when importing individual building files.
The coverage-status files remain visible as supporting metadata but their
release-specific schema is not yet parsed or attached to an import batch.

The page shows all selected files in one review table; uncertain mappings,
unknown files and unsupported sources remain visible in expandable details.
Only mapped energy files are staged. The profile prefills the source
attribution used by the existing I-BLEND importer
(`CC-BY-4.0 (IIIT Delhi / ACM BuildSys)`) and the published source link; the
license field remains editable. Verify terms for the exact acquired release
before commercial use because this attribution is not proof of redistribution
rights. Streaming validation still compares timestamp ranges
on mapped meters and identical hashes. It cannot prove record-level equivalence
between aggregate and individual files without ingesting both scopes, so it
warns about that potential overlap and leaves aggregate files out of the import
by default.

## Provenance and quality

Each input file is SHA-256 hashed, including readings, metadata, weather and
occupancy files. The batch records the source label, source URL and license
identifier supplied by the importer, original filename, byte count, timezone,
original unit, preprocessing version, mapping, processing totals, and status.
Readings retain their source external building/meter identifiers and normalized
units. Rejected rows include their source row number and reason; the batch page
provides a CSV report. Inputs are retained in private import storage for
provenance and retry support.

The importer’s license/source labels are attribution metadata, not legal advice
or proof that a user's copy has commercial redistribution rights. Before a
university uploads data, it must confirm the dataset license, access terms,
privacy requirements and attribution obligations for its intended use.

## Lifecycle and retry behavior

New batches move through `UPLOADED`, `VALIDATING`, `PROCESSING`, and then
`COMPLETED`, `COMPLETED_WITH_WARNINGS`, or `FAILED`. Completed imports with the
same file hashes and mappings return the prior batch. A failed batch can be
retried with the same content. Reading writes and rejected-row persistence are
transactional. Unique organization/meter/timestamp keys prevent duplicate
reading records. Database uniqueness collisions are skipped idempotently and
counted in batch `errorLogJson`; they are not included in the rejected-row CSV.
Missing measurements, malformed timestamps, invalid units and ambiguous DST
values are rejected or reported; EcoGrid does not interpolate values or
fabricate occupancy/schedules.

## Current operational limits

- The legacy multipart endpoint remains capped at 100 MB per file and four
  fields/files per request. The resumable endpoint bypasses this legacy Multer
  cap: it accepts sequential 8 MiB binary chunks by default and streams CSV rows
  through bounded parser and database batches.
- Resumable defaults are 2,000,000,000 bytes per file (below PostgreSQL's
  signed 32-bit `ImportFile.sizeBytes` limit), 8,000,000,000 bytes per batch,
  32 files, 500 database rows per insert, and a 24-hour abandoned-session TTL.
  Operators may tune `IMPORT_CHUNK_BYTES`, `IMPORT_MAX_FILE_BYTES`,
  `IMPORT_MAX_BATCH_BYTES`, `IMPORT_MAX_FILES`, `IMPORT_DB_BATCH_ROWS`, and
  `IMPORT_MAX_CSV_LINE_BYTES` in the backend environment. The server checks
  organization storage allowance and local filesystem free space before
  staging. CSV physical lines default to a 1 MiB maximum to bound parser memory.
- Resumable storage uses a private `resumable/` directory beneath
  `IMPORT_STORAGE_DIR`; keep it on a disk volume with sufficient capacity and
  backup/retention controls. An interrupted chunk is not accepted; the API
  reports the last accepted byte offset. The browser hashes each chunk and the
  backend verifies it before appending; final SHA-256 is computed by streaming
  the completed file.
- A resumable batch requires a separate mapping for each file: building, meter,
  timestamp and value columns, IANA timezone, unit, source building/meter IDs,
  license and source URL, and measurement semantics. Source identifiers are
  configured per file; identifier-column-driven mapping within one wide CSV is
  not implemented. The app checks that every meter and
  building belong to the signed-in organization and that they match. Source
  external IDs are retained in the batch mapping and reading provenance.
- The streaming path currently accepts interval energy (`kWh`, `Wh`, `MWh`)
  explicitly averaged interval power (`W`, `kW`) with an operator-declared
  interval; and I-BLEND instantaneous power (`W`, `kW`) integrated by the
  trapezoidal rule into local-hour buckets. I-BLEND integration skips segments
  longer than 15 minutes, flags partial/gapped hourly coverage, and never fills
  gaps. Cumulative meter counters, wide multi-building column mapping,
  occupancy/weather sidecars and per-row source-ID lookup are not part of this
  first streaming endpoint.
- Validation reads each file in a stream, reports row counts, missing/invalid
  rows, duplicate/out-of-order timestamps, column errors, sample values,
  timestamp coverage and SHA-256. Timestamp ranges overlapping on the same
  meter and identical file hashes are presented as warnings that require an
  explicit operator acknowledgement.
  UTC-offset timestamps are accepted directly. Local timestamps require the
  configured timezone; ambiguous and nonexistent DST wall times are rejected.
  Files must be chronological; this avoids buffering/sorting the full file.
- Confirmed reading/rejection writes happen in a bounded-memory Prisma
  transaction. A failed transaction records a failed batch and commits no
  partial reading/rejection rows. The database unique key and `skipDuplicates`
  make same-meter/same-timestamp collisions idempotent across retries/imports;
  database duplicate collisions are counted separately from rejected rows.
  Confirmation rechecks the meter's organization/building association.
- The resumable API is authenticated and organization-scoped. Session metadata
  is bound to both user and organization, UUID paths are server-generated, and
  client filenames are stored only as display metadata. Expired sessions are
  removed only from the dedicated staging directory when a new session starts;
  corrupt/unrecognized files are left for operator inspection.
- No reverse-proxy configuration is present in this repository. A deployed
  ingress/load balancer must permit request bodies of at least one chunk
  (default 8 MiB), allow the longer total processing window, and preserve
  authenticated `PUT` requests; its independent body/time limits can still
  reject uploads.
- BDG2 and ASHRAE multi-building files should be uploaded one selected source
  building at a time.
- The final confirmation currently runs as one synchronous API request and
  one long-running database transaction (up to one hour). It streams rows and
  inserts bounded chunks, but a process restart rolls back an active database
  transaction; durable background-job recovery and live per-file row progress
  remain follow-up work before production-scale imports.
- The current importer metadata uses source/attribution labels embedded in the
  existing importers. Verify those terms against the exact dataset release
  before commercial use.
- Independent historical weather imports use the `WEATHER_OBSERVATIONS`
  dataset type and the organization-scoped `WeatherObservation` table. Each
  row retains its campus/station key, UTC instant, original timestamp/timezone,
  raw and normalized variable values/units, source row, batch, and hashed
  `ImportFile` provenance. Weather variables currently supported are
  temperature, relative humidity, precipitation, wind speed, wind direction,
  and solar radiation; unit conversion is explicit and unsupported units are
  rejected. No local I-BLEND weather source file was available for verification,
  so I-BLEND-specific recognition remains pending.
- Forecasting or analysis consumers can read historical weather through the
  authenticated organization-scoped `GET /api/imports/weather/observations`
  endpoint with optional `from`, `to`, `stationId`, `variable`, `limit`, and
  `cursor` query parameters. This exposes observed records only; forecast
  models are unchanged and no accuracy benefit is implied.
- Forecasts are scoped to a selected source and require at least 48 readings.
  Reported error metrics use a chronological holdout split and are not evidence
  of commercial accuracy or energy savings. Confidence ranges are indicative
  and not calibrated.
