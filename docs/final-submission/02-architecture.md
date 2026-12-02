# 2. System architecture

## Runtime components

- **Frontend:** React + TypeScript + Vite. It provides authenticated navigation, campus dashboards, operational views, import workflows, forecasts, anomaly/recommendation pages, resource configuration and Digital Twin screens. Charts use Recharts.
- **Application API:** Node.js + Express + TypeScript, mounted under `/api/v1`. It authenticates requests, checks active organization membership and roles, applies entitlements on selected operations, validates application inputs and owns persistence/workflow orchestration.
- **Persistence:** PostgreSQL accessed through Prisma ORM. Tenant-bearing entities carry `organizationId`; APIs scope reads/writes to the authenticated organization. UTC timestamps are canonical for readings and forecasts; campus-local timezone drives calendar interpretation and display.
- **Intelligence service:** Python FastAPI. It implements preprocessing, chronological forecasting, statistical anomaly detection, operational correlation, solar-shape calculations and digital-twin/optimization endpoints. Backend-to-service calls use configured URLs and service authentication where applicable.
- **Optimization:** `scipy.optimize.milp` with SciPy’s HiGHS backend solves the mixed-integer linear program. It enforces configured energy, battery and grid constraints.
- **Forecast worker:** Backend worker handles model-training jobs and persists model lifecycle status and provenance; model artifacts are outside the relational schema and referenced by artifact path/hash.

## Request and data flow

React sends requests to the Express API with the user session and active organization. Express performs authentication and authorization, loads organization-scoped data from PostgreSQL through Prisma, and calls FastAPI for analytical work. FastAPI returns forecasts, anomaly evidence, operational results or optimization output to Express; Express validates and persists applicable records through Prisma before responding to React. The forecast worker polls and claims queued model records, calls FastAPI training, and persists lifecycle, provenance and artifact references. FastAPI stores model files in the configured external artifact directory. Imports enter through multipart upload to Express, are hashed and validated, then normalized and persisted with batch/file/rejection records. The demo telemetry path uses the same authenticated API and database, but its source is marked `SYNTHETIC_DEMO` / `SIMULATED_LIVE_TELEMETRY`.

## Operational boundaries

The F4 demo runs a dedicated intelligence service on port 8001 with an explicitly configured model-artifact directory and a guarded `ecogrid_demo` database wrapper. This local demo startup is not a production deployment architecture. The application does not claim external cloud storage, transactional email, payment processing, distributed workers, or managed backups as part of the demonstration.

See [the overall architecture](diagrams/01-overall-architecture.mmd), [the component sequence](diagrams/02-component-interaction.mmd), and the corresponding PNG exports in `diagrams/rendered/`.
