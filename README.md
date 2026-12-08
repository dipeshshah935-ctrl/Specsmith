# Specsmith: Multi-Agent Technical Blueprint Engine

A software-engineering-first multi-agent system that transforms raw product ideas into verified, traceable, versioned technical blueprints (IEEE 830 Requirements, Domain-Driven Product Specs & FSMs, 3NF Database Schemas, and OpenAPI 3.1 REST Contracts).

Built on a **Polyglot MERN + Python AI Stack**:

* **AI Orchestration & Agent Engine (`apps/agent-engine`):** Python 3.11+, FastAPI, LangGraph, Pydantic v2, SSE Streaming
* **API Gateway & Persistence Layer (`apps/api-gateway`):** Node.js, Express, TypeScript, Mongoose (`ProjectRecord` + `ProjectSnapshot`)
* **Interactive Blueprint Studio (`apps/web`):** React 18, Vite, TypeScript, Tailwind CSS, React Flow (`@xyflow/react`)

---

## 1. Architectural Philosophy: "5 Domain Agents + 1 Orchestrator"

### 1.1 Why 5 Domain Agents + 1 Central Orchestrator?

Splitting responsibilities across 8–12 micro-agents introduces context-handoff latency, token bloat, prompt drift, and non-deterministic rollback routing. Specsmith keeps the runtime strictly at **5 Domain Agents + 1 Orchestrator**:

1. **The Orchestrator is the Hub:** Owns the canonical `ProjectBlueprintState`, append-only version history keyed by `(version, current_phase)`, cyclic retry routing, LangGraph `interrupt()` human checkpoints, and DAG blast-radius propagation.
2. **The 5 Agents are Pure Functional Spokes:** Each agent reads only its designated slice of `ProjectBlueprintState` and returns a strictly typed Pydantic v2 output model (`RequirementAnalystOutput`, `ProductArchitectOutput`, `DatabaseArchitectOutput`, `APIArchitectOutput`, `ValidationCriticOutput`). Cross-cutting concerns (RBAC, PII privacy flags, idempotency, business invariants) are embedded directly inside the domain agents.

### 1.2 End-to-End Execution Topology

| Stage | Component | Action Performed | Routing Outcome |
| :--- | :--- | :--- | :--- |
| **Stage 1** | **User Input** | Submits product title and prompt via React Studio. | Initializes `ProjectBlueprintState` (`v1`, `DISCOVERY`). |
| **Stage 2** | **1. Requirement Analyst** | Defines Ubiquitous Language `glossary`, `actors` (`ACT-*`), atomic `requirements` (`REQ-*`), plus `assumptions` and `clarifying_questions`. | Advances to **Product Architect**. |
| **Stage 3** | **2. Product Architect** | Organizes DDD Bounded Contexts (`module_name`), `features` (`FEAT-*` linked to `REQ-*`), `happy_path`, `edge_cases`, and `state_machine` transitions. | Advances to **Validation Gate 1**. |
| **Stage 4** | **5. Validation Agent (Gate 1)** | Runs Tier 1 `DeterministicLinter` (actor links, 100% `MUST_HAVE` coverage, FSM checks) followed by Tier 2 LLM Semantic Critic. | If `FAILED` and `retries < MAX_AUTO_RETRIES`: routes back to **Requirement Analyst** or **Product Architect** with targeted `stale_*` IDs. Otherwise advances to **Human Checkpoint 1**. |
| **Stage 5** | **Human Checkpoint 1** | Pauses graph (`interrupt()`). Reviewer inspects Discovery specs, answers `clarifying_questions`, approves, or selects `ACT-*`/`REQ-*`/`FEAT-*` IDs to revise. | On **Approve**: clears Gate 1 notes (unless cross-phase rollback active) and advances to **Database Architect**. On **Revise**: increments version (`v2`), computes DAG blast radius, and routes to earliest affected agent. |
| **Stage 6** | **3. Database Architect** | Designs 3NF `database_entities` (`TBL-*` linked to `FEAT-*`), columns, `on_delete` foreign keys, `is_pii` flags, and indexes. | Advances to **API Architect**. |
| **Stage 7** | **4. API Architect** | Designs REST `endpoints` (`EP-*` linked to `FEAT-*` & `TBL-*`), HTTP methods, `DTOField[]` schemas, `allowed_actor_ids`, `is_idempotent`, and RFC 7807 `error_codes`. | Advances to **Validation Gate 2**. |
| **Stage 8** | **5. Validation Agent (Gate 2)** | Runs Tier 1 `DeterministicLinter` (PKs, FK targets/columns, unindexed FKs, actor RBAC, orphan endpoints) + Tier 2 LLM Critic. | If `FAILED` and `retries < MAX_AUTO_RETRIES`: routes back to **Database Architect** or **API Architect**. Otherwise advances to **Human Checkpoint 2**. |
| **Stage 9** | **Human Checkpoint 2** | Pauses graph (`interrupt()`). Reviewer inspects full blueprint, interactive `@xyflow/react` DAG, and `VersionDiffModal`. | On **Approve**: marks `COMPLETED` (`human_approved=True`). On **Revise**: computes downstream blast radius and routes back to earliest modified layer. |

---

## 2. Implemented Monorepo Structure

```text
Specsmith/
├── README.md
├── docker-compose.yml                       # MongoDB + FastAPI + Express + Vite stack
├── .env.example                             # Root environment template
├── examples/                                # Live-generated blueprint + SQL/OpenAPI outputs
└── apps/
    ├── agent-engine/                        # PYTHON 3.11+ SERVICE (Port 8000)
    │   ├── .env.example
    │   ├── pyproject.toml                   # FastAPI, LangGraph, Pydantic v2, PyMongo, Pytest
    │   ├── app/
    │   │   ├── config.py                    # EngineSettings (USE_MOCK_LLM, GEMINI_API_KEY, MONGODB_URI)
    │   │   ├── schemas.py                   # Canonical ProjectBlueprintState, DTOField, ValidationDefect
    │   │   ├── linter.py                    # Tier 1 DeterministicLinter (Gate 1 & Gate 2 static checks)
    │   │   ├── propagator.py                # DAGChangePropagator (BFS blast-radius & filtered slice merge)
    │   │   ├── orchestrator.py              # LangGraph StateGraph, append-only snapshots, interrupt() nodes
    │   │   ├── main.py                      # FastAPI sync/async endpoints, SSE /stream, /retry, RFC 7807 handlers
    │   │   └── agents/
    │   │       ├── base.py                  # Structured output invoker + 429/503 backoff + self-healing retry
    │   │       ├── req_analyst.py           # Agent 1: Requirement Analyst + Clarification Loop
    │   │       ├── product_arch.py          # Agent 2: Product Architect
    │   │       ├── db_arch.py               # Agent 3: Database Architect
    │   │       ├── api_arch.py              # Agent 4: API Architect
    │   │       └── validator_critic.py      # Agent 5: Hybrid Validation Gate (Linter -> LLM Critic)
    │   └── tests/
    │       ├── conftest.py                  # Default USE_MOCK_LLM=true fixture for offline CI
    │       ├── test_core_logic.py           # 46 tests: schemas, linter, propagator, untouched-item filtering
    │       ├── test_agents.py               # 10 tests: pipelines, short-circuit, backoff, clarification loop
    │       ├── test_async_sse.py            # 8 tests: 202 async, SSE stream, /retry, 409 lock, 500 RFC 7807
    │       ├── test_orchestrator_flow.py    # 9 tests: E2E flows, cross-phase rollback, circuit breaker
    │       └── test_live_llm.py             # @pytest.mark.live_llm end-to-end Gemini verification
    │
    ├── api-gateway/                         # NODE.JS + EXPRESS SERVICE (Port 4000)
    │   ├── .env.example
    │   ├── package.json                     # Express, Mongoose, Zod, express-rate-limit, Vitest, Supertest
    │   ├── tsconfig.json
    │   ├── src/
    │   │   ├── index.ts                     # Server bootstrap (connectDatabase + listen)
    │   │   ├── server.ts                    # Express app, CORS, /health, RFC 7807 error middleware
    │   │   ├── config/db.ts                 # Mongoose connection requiring MONGODB_URI
    │   │   ├── models/
    │   │   │   ├── ProjectRecord.ts         # Current project metadata, jobStatus, and latestState
    │   │   │   └── ProjectSnapshot.ts       # Append-only snapshots indexed by { projectId, version, phase }
    │   │   ├── services/pythonBridge.ts     # URL-encoded HTTP + SSE client talking to FastAPI
    │   │   └── routes/projects.ts           # REST & SSE proxy routes, GATEWAY_API_KEY auth, rate limiting
    │   └── tests/
    │       └── projects.test.ts             # 18 Vitest + Supertest tests (lean list, snapshots, SSE, auth)
    │
    └── web/                                 # REACT + VITE STUDIO (Port 5173)
        ├── package.json                     # React 18, @xyflow/react, Tailwind CSS, Vitest, Testing Library
        ├── tsconfig.json
        ├── vite.config.ts                   # Proxies /api -> API Gateway
        ├── vitest.config.ts
        └── src/
            ├── types/blueprint.ts           # TypeScript mirror of ProjectBlueprintState & DTOField
            ├── api/projectsApi.ts           # Fetch + EventSource SSE client + RFC 7807 ApiProblemError
            ├── utils/
            │   ├── blastRadius.ts           # Client-side mirror of DAGChangePropagator
            │   └── blastRadius.test.ts      # Unit tests for transitive FK & branch isolation
            ├── pages/ProjectWorkspace.tsx   # Main Studio workspace, sidebar, SSE stream wiring
            └── components/
                ├── PhaseStepper.tsx         # 5-stage stepper + live SSE node indicator
                ├── ArtifactTabs.tsx         # 5 artifact tabs + Clarifications callout + Select checkboxes
                ├── ValidationBanner.tsx     # RTM coverage bar + expandable BLOCKING/WARNING defects
                ├── CheckpointDrawer.tsx     # Review actions, blast-radius summary, force_approve
                ├── CheckpointDrawer.test.tsx# Component tests for approve, revise, and force_approve
                ├── TraceabilityGraph.tsx    # @xyflow/react 4-column DAG with hover/click blast glow
                └── VersionDiffModal.tsx     # Side-by-side snapshot diff (Added/Modified/Preserved)
```

---

## 3. Canonical Data Contract (`apps/agent-engine/app/schemas.py`)

### 3.1 Enums
* **`ProjectPhase`:** `DISCOVERY` | `GATE_1_REVIEW` | `ARCHITECTURE` | `GATE_2_REVIEW` | `COMPLETED`
* **`Priority`:** `MUST_HAVE` | `SHOULD_HAVE` | `COULD_HAVE`
* **`ValidationStatus`:** `PASSED` | `FAILED` | `WARNINGS`
* **`DefectSeverity`:** `BLOCKING` | `WARNING`
* **`HTTPMethod`:** `GET` | `POST` | `PUT` | `PATCH` | `DELETE`
* **`OnDeleteAction`:** `RESTRICT` | `CASCADE` | `SET NULL`

### 3.2 Entity Schemas
* **`GlossaryTerm`:** `term`, `definition`
* **`Actor` (`ACT-\d{2,4}`):** `id`, `name`, `description`, `permissions_summary: List[str]`
* **`Requirement` (`REQ-\d{2,4}`):** `id`, `actor_id`, `title`, `description`, `priority`, `acceptance_criteria: List[str]`
* **`Feature` (`FEAT-\d{2,4}`):** `id`, `upstream_ids: List[str]` (`REQ-*`), `module_name`, `name`, `description`, `happy_path`, `edge_cases`, `state_machine: Optional[List[StateTransition]]`
* **`DatabaseEntity` (`TBL-\d{2,4}`):** `id`, `upstream_ids: List[str]` (`FEAT-*`), `table_name`, `columns: List[ColumnDefinition]`, `relationships: List[EntityRelationship]`, `indexes: List[str]`
* **`DTOField`:** `name`, `field_type`, `required`, `description`
* **`EndpointSpec` (`EP-\d{2,4}`):** `id`, `upstream_ids: List[str]` (`FEAT-*`, `TBL-*`), `http_method`, `path`, `summary`, `allowed_actor_ids`, `is_idempotent`, `request_dto_schema: Optional[List[DTOField]]`, `response_dto_schema: List[DTOField]`, `error_codes: List[int]`
* **`ValidationDefect`:** `rule_code`, `severity`, `target_agent` (`Literal["RequirementAnalyst", "ProductArchitect", "DatabaseArchitect", "APIArchitect"]`), `target_item_id`, `message`, `suggested_fix`
* **`ProjectBlueprintState`:** Root state containing all artifact arrays plus `assumptions: List[str]`, `clarifying_questions: List[str]`, `human_approved: bool`, `forced_approval: bool`, and `human_feedback_notes: Optional[str]`.

### 3.3 LangGraph State (`apps/agent-engine/app/orchestrator.py`)
```python
class OrchestratorGraphState(TypedDict):
    blueprint: dict
    gate_1_retries: int
    gate_2_retries: int
    blast_radius: Optional[Dict[str, List[str]]]
    version_history: List[dict]
```

---

## 4. API Contracts (FastAPI & Express Gateway)

### FastAPI Agent Engine (`:8000`)
* `GET /health` — Returns `{ "status": "ok" | "degraded", "mock_llm": bool, "mongodb"?: "ok" | "unreachable" }`.
* `POST /orchestrator/start` & `POST /orchestrator/start-async` (`202 Accepted`) — Starts a new project run (`thread_id = project_id`).
* `POST /orchestrator/{project_id}/resume` & `POST /orchestrator/{project_id}/resume-async` (`202 Accepted`) — Resumes a paused checkpoint with `APPROVE` or `REVISE` (`revision_type`: `"ARTIFACT_EDIT"` | `"CLARIFICATION_ANSWER"`).
* `POST /orchestrator/{project_id}/retry` (`202 Accepted`) — Recovers a `FAILED` job from its last LangGraph checkpoint.
* `GET /orchestrator/{project_id}/stream` — Server-Sent Events (`text/event-stream`) emitting `node_completed`, `checkpoint_reached`, and sanitized `error` frames.
* `GET /orchestrator/{project_id}/state` & `GET /orchestrator/{project_id}/versions` — Inspect current state and append-only snapshot history.

### Express API Gateway (`:4000`)
* `GET /api/projects` — Lean projection (`projectId`, `title`, `currentPhase`, `currentVersion`, `activeCheckpoint`, `jobStatus`, `updatedAt`).
* `POST /api/projects` (`?async=true` supported) — Reserves `projectId` in MongoDB, triggers FastAPI, and starts background SSE snapshot persistence.
* `GET /api/projects/:id` — Returns full `ProjectRecord` from MongoDB.
* `POST /api/projects/:id/review` (`?async=true` supported) — Forwards checkpoint approval/revision to FastAPI.
* `POST /api/projects/:id/retry` — Recovers a `FAILED` job via FastAPI `/retry`.
* `GET /api/projects/:id/stream` — Proxies FastAPI SSE frames and persists `ProjectRecord` + `ProjectSnapshot` updates **before** forwarding `checkpoint_reached`.
* `GET /api/projects/:id/versions` — Queries `ProjectSnapshot` sorted by `{ version: 1, createdAt: 1 }`.

---

## 5. Local Setup, Running & Testing

### Option A: Docker Compose
```bash
cp .env.example .env
docker compose up --build
```
Services:
* **Web Studio:** http://localhost:5173
* **API Gateway:** http://localhost:4000/health
* **Agent Engine:** http://localhost:8000/health
* **MongoDB:** `localhost:27017`

### Option B: Manual Local Development

1. **Agent Engine (Python):**
   ```powershell
   cd apps/agent-engine
   cp .env.example .env   # Add GEMINI_API_KEY or set USE_MOCK_LLM=true
   .\.venv\Scripts\uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```
2. **API Gateway (Node.js):**
   ```powershell
   cd apps/api-gateway
   cp .env.example .env
   npm install
   npm run dev
   ```
3. **Web Studio (React + Vite):**
   ```powershell
   cd apps/web
   npm install
   npm run dev
   ```

### Running All Automated Tests

* **Python Agent Engine (73 offline unit & integration tests):**
  ```powershell
  cd apps/agent-engine
  .\.venv\Scripts\pytest -m "not live_llm" -v
  ```
* **Python Live Gemini Pipeline Test (optional, requires `GEMINI_API_KEY`):**
  ```powershell
  cd apps/agent-engine
  .\.venv\Scripts\pytest tests/test_live_llm.py -v -s -m live_llm
  ```
* **Node API Gateway (TypeScript check + 18 Vitest/Supertest tests):**
  ```powershell
  cd apps/api-gateway
  npx tsc --noEmit
  npm test
  ```
* **React Web Studio (TypeScript check + 5 Vitest tests + Vite production build):**
  ```powershell
  cd apps/web
  npx tsc --noEmit
  npm test
  npm run build
  ```
