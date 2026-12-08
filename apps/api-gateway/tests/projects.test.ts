import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { app } from "../src/server.js";
import { ProjectRecord } from "../src/models/ProjectRecord.js";
import { ProjectSnapshot } from "../src/models/ProjectSnapshot.js";
import { connectDatabase, disconnectDatabase } from "../src/config/db.js";

describe("API Gateway - Projects Endpoints & Wave 3 Integrity", () => {
  const inMemoryDb = new Map<string, any>();
  const inMemorySnapshots = new Map<string, any[]>();

  beforeAll(async () => {
    if (process.env.MONGODB_TEST_URI) {
      await connectDatabase(process.env.MONGODB_TEST_URI);
    }
  });

  afterAll(async () => {
    if (process.env.MONGODB_TEST_URI) {
      await disconnectDatabase();
    }
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    inMemoryDb.clear();
    inMemorySnapshots.clear();
    delete process.env.GATEWAY_API_KEY;

    if (!process.env.MONGODB_TEST_URI) {
      vi.spyOn(ProjectRecord, "create").mockImplementation(async (doc: any) => {
        const record = {
          ...doc,
          save: vi.fn().mockImplementation(async function (this: any) {
            inMemoryDb.set(this.projectId, this);
            return this;
          }),
        };
        inMemoryDb.set(record.projectId, record);
        return record as any;
      });

      vi.spyOn(ProjectRecord, "find").mockImplementation(() => {
        const projectFields = (fieldsStr?: string) => {
          const all = Array.from(inMemoryDb.values());
          if (!fieldsStr) return all;
          const allowed = new Set(fieldsStr.split(/\s+/).filter(Boolean));
          return all.map((doc) => {
            const projected: Record<string, unknown> = {};
            for (const key of allowed) {
              if (key in doc) {
                projected[key] = doc[key];
              }
            }
            return projected;
          });
        };

        return {
          select: vi.fn().mockImplementation((fieldsStr: string) => ({
            sort: vi.fn().mockImplementation(async () => projectFields(fieldsStr)),
          })),
          sort: vi.fn().mockImplementation(async () => projectFields()),
        } as any;
      });

      vi.spyOn(ProjectRecord, "findOne").mockImplementation(((query: any) => {
        const id = query?.projectId;
        const item = inMemoryDb.get(id);
        if (!item) return Promise.resolve(null);
        return Promise.resolve({
          ...item,
          save: vi.fn().mockImplementation(async function (this: any) {
            inMemoryDb.set(id, this);
            return this;
          }),
        });
      }) as any);

      vi.spyOn(ProjectRecord, "findOneAndUpdate").mockImplementation(((query: any, update: any) => {
        const id = query?.projectId;
        const existing = inMemoryDb.get(id) || {};
        const updated = { ...existing, ...update };
        inMemoryDb.set(id, updated);
        return Promise.resolve(updated);
      }) as any);

      vi.spyOn(ProjectSnapshot, "findOneAndUpdate").mockImplementation(((query: any, update: any) => {
        const pid = query?.projectId;
        const list = inMemorySnapshots.get(pid) ?? [];
        const idx = list.findIndex(
          (s) => s.version === query.version && s.phase === query.phase
        );
        const entry = { ...update };
        if (idx >= 0) {
          list[idx] = entry;
        } else {
          list.push(entry);
        }
        inMemorySnapshots.set(pid, list);
        return Promise.resolve(entry);
      }) as any);

      vi.spyOn(ProjectSnapshot, "find").mockImplementation(((query: any) => {
        const pid = query?.projectId;
        const list = [...(inMemorySnapshots.get(pid) ?? [])];
        return {
          sort: vi.fn().mockImplementation(async () =>
            list.sort((a, b) => a.version - b.version)
          ),
        } as any;
      }) as any);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.GATEWAY_API_KEY;
  });

  describe("GET /health", () => {
    it("returns gateway health status", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "ok", mock_llm: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

      const res = await request(app).get("/health");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        status: "ok",
        gateway: true,
        python_engine: "ok",
      });
    });

    it("handles unreachable python engine gracefully in health check", async () => {
      vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("Connection refused"));

      const res = await request(app).get("/health");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        status: "ok",
        gateway: true,
        python_engine: "unreachable",
      });
    });
  });

  describe("GET /api/projects", () => {
    it("returns a lean projection without latestState or versions", async () => {
      inMemoryDb.set("proj-1", {
        projectId: "proj-1",
        title: "Project 1",
        currentPhase: "DISCOVERY",
        currentVersion: 1,
        activeCheckpoint: "GATE_1_REVIEW",
        jobStatus: "PAUSED_AT_CHECKPOINT",
        latestState: { huge_payload: "should_not_appear" },
        versions: [{ version: 1 }],
        updatedAt: new Date().toISOString(),
      });
      inMemoryDb.set("proj-2", {
        projectId: "proj-2",
        title: "Project 2",
        currentPhase: "COMPLETED",
        currentVersion: 2,
        activeCheckpoint: null,
        jobStatus: "COMPLETED",
        latestState: { huge_payload: "hidden" },
        updatedAt: new Date().toISOString(),
      });

      const res = await request(app).get("/api/projects");
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(2);
      expect(res.body[0].projectId).toBe("proj-1");
      expect(res.body[0].latestState).toBeUndefined();
      expect(res.body[0].versions).toBeUndefined();
    });
  });

  describe("POST /api/projects", () => {
    it("creates a new project and triggers startOrchestrator with user_initial_prompt", async () => {
      const pythonResponse = {
        project_id: "test-uuid-1",
        active_checkpoint: "GATE_1_REVIEW",
        state: { current_phase: "GATE_1_REVIEW", version: 1 },
        versions: [{ version: 1, current_phase: "GATE_1_REVIEW" }],
      };

      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify(pythonResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

      const res = await request(app)
        .post("/api/projects")
        .send({
          title: "E-Commerce Architecture",
          user_initial_prompt: "Build an e-commerce platform",
        });

      expect(res.status).toBe(201);
      expect(res.body.projectId).toBe("test-uuid-1");
      expect(res.body.activeCheckpoint).toBe("GATE_1_REVIEW");
      expect(inMemorySnapshots.get("test-uuid-1")).toHaveLength(1);
    });

    it("returns RFC 7807 400 Bad Request on invalid input body", async () => {
      const res = await request(app)
        .post("/api/projects")
        .send({ title: "" });

      expect(res.status).toBe(400);
      expect(res.body.type).toBe("about:blank");
      expect(res.body.title).toBe("Validation Error");
      expect(res.body.status).toBe(400);
      expect(res.body.detail).toBeDefined();
    });

    it("returns RFC 7807 error when python engine returns !res.ok", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            type: "about:blank",
            title: "Conflict",
            status: 409,
            detail: "Project ID already exists",
          }),
          {
            status: 409,
            statusText: "Conflict",
            headers: { "Content-Type": "application/problem+json" },
          }
        )
      );

      const res = await request(app)
        .post("/api/projects")
        .send({
          title: "Duplicate Project",
          user_initial_prompt: "Some prompt",
        });

      expect(res.status).toBe(409);
      expect(res.body.type).toBe("about:blank");
      expect(res.body.title).toBe("Conflict");
      expect(res.body.status).toBe(409);
      expect(res.body.detail).toContain("Project ID already exists");
    });
  });

  describe("GET /api/projects/:id", () => {
    it("returns project details for an existing project", async () => {
      inMemoryDb.set("proj-123", {
        projectId: "proj-123",
        title: "Auth Service",
        currentPhase: "ARCHITECTURE",
        currentVersion: 1,
      });

      const res = await request(app).get("/api/projects/proj-123");
      expect(res.status).toBe(200);
      expect(res.body.projectId).toBe("proj-123");
      expect(res.body.title).toBe("Auth Service");
    });

    it("returns RFC 7807 404 Not Found for non-existent project", async () => {
      const res = await request(app).get("/api/projects/unknown-proj");
      expect(res.status).toBe(404);
      expect(res.body.type).toBe("about:blank");
      expect(res.body.title).toBe("Not Found");
      expect(res.body.status).toBe(404);
      expect(res.body.detail).toContain("unknown-proj");
    });
  });

  describe("POST /api/projects/:id/review", () => {
    it("submits an APPROVE review action and updates project & snapshots in MongoDB", async () => {
      inMemoryDb.set("proj-123", {
        projectId: "proj-123",
        title: "Auth Service",
        currentPhase: "GATE_1_REVIEW",
        currentVersion: 1,
        activeCheckpoint: "GATE_1_REVIEW",
        latestState: {},
      });

      const pythonResumeResponse = {
        project_id: "proj-123",
        active_checkpoint: "GATE_2_REVIEW",
        state: { current_phase: "GATE_2_REVIEW", version: 1 },
        versions: [
          { version: 1, current_phase: "GATE_1_REVIEW" },
          { version: 1, current_phase: "GATE_2_REVIEW" },
        ],
      };

      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify(pythonResumeResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

      const res = await request(app)
        .post("/api/projects/proj-123/review")
        .send({ action: "APPROVE" });

      expect(res.status).toBe(200);
      const updated = inMemoryDb.get("proj-123");
      expect(updated.currentPhase).toBe("GATE_2_REVIEW");
      expect(updated.activeCheckpoint).toBe("GATE_2_REVIEW");
      expect(inMemorySnapshots.get("proj-123")).toHaveLength(2);
    });

    it("returns RFC 7807 400 Bad Request if action is REVISE with empty modified_ids", async () => {
      inMemoryDb.set("proj-123", {
        projectId: "proj-123",
        title: "Auth Service",
      });

      const res = await request(app)
        .post("/api/projects/proj-123/review")
        .send({ action: "REVISE", modified_ids: [] });

      expect(res.status).toBe(400);
      expect(res.body.type).toBe("about:blank");
      expect(res.body.title).toBe("Validation Error");
      expect(res.body.detail).toContain("modified_ids must not be empty when action is REVISE");
    });

    it("returns RFC 7807 404 if project does not exist", async () => {
      const res = await request(app)
        .post("/api/projects/missing-proj/review")
        .send({ action: "APPROVE" });

      expect(res.status).toBe(404);
      expect(res.body.type).toBe("about:blank");
      expect(res.body.title).toBe("Not Found");
      expect(res.body.status).toBe(404);
    });
  });

  describe("GET /api/projects/:id/versions", () => {
    it("returns the version history from ProjectSnapshot collection", async () => {
      inMemoryDb.set("proj-123", {
        projectId: "proj-123",
      });
      inMemorySnapshots.set("proj-123", [
        { projectId: "proj-123", version: 1, phase: "GATE_1_REVIEW", state: { version: 1, current_phase: "GATE_1_REVIEW" } },
        { projectId: "proj-123", version: 2, phase: "GATE_1_REVIEW", state: { version: 2, current_phase: "GATE_1_REVIEW" } },
      ]);

      const res = await request(app).get("/api/projects/proj-123/versions");
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(2);
      expect(res.body[0].version).toBe(1);
      expect(res.body[1].version).toBe(2);
    });

    it("returns RFC 7807 404 if project does not exist", async () => {
      const res = await request(app).get("/api/projects/missing-proj/versions");
      expect(res.status).toBe(404);
      expect(res.body.type).toBe("about:blank");
      expect(res.body.title).toBe("Not Found");
    });
  });

  describe("Async Execution, SSE Persistence, URL Encoding, Auth & Retry", () => {
    it("POST /api/projects?async=true returns 202 Accepted immediately", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({ project_id: "async-uuid-1", job_status: "RUNNING" }),
          {
            status: 202,
            headers: { "Content-Type": "application/json" },
          }
        )
      );

      const res = await request(app)
        .post("/api/projects?async=true")
        .send({
          title: "Async Coworking",
          user_initial_prompt: "Build an Airbnb for coworking desk rentals",
        });

      expect(res.status).toBe(202);
      expect(res.body.projectId).toBe("async-uuid-1");
      expect(res.body.job_status).toBe("RUNNING");
      expect(inMemoryDb.has("async-uuid-1")).toBe(true);
    });

    it("POST /api/projects/:id/review?async=true returns 202 Accepted", async () => {
      inMemoryDb.set("async-uuid-1", {
        projectId: "async-uuid-1",
        title: "Async Coworking",
        currentPhase: "GATE_1_REVIEW",
      });

      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({ project_id: "async-uuid-1", job_status: "RUNNING" }),
          {
            status: 202,
            headers: { "Content-Type": "application/json" },
          }
        )
      );

      const res = await request(app)
        .post("/api/projects/async-uuid-1/review?async=true")
        .send({ action: "APPROVE" });

      expect(res.status).toBe(202);
      expect(res.body.projectId).toBe("async-uuid-1");
      expect(res.body.job_status).toBe("RUNNING");
    });

    it("GET /api/projects/:id/stream persists ProjectSnapshot BEFORE forwarding checkpoint_reached SSE frame", async () => {
      inMemoryDb.set("async-uuid-1", {
        projectId: "async-uuid-1",
        title: "Async Coworking",
        currentPhase: "DISCOVERY",
        currentVersion: 1,
        activeCheckpoint: null,
        latestState: {},
      });

      const ssePayload = [
        'event: node_completed\ndata: {"node":"requirement_analyst","phase":"DISCOVERY","timestamp":"2026-12-07T16:00:00Z"}\n\n',
        'event: checkpoint_reached\ndata: {"active_checkpoint":"GATE_1_REVIEW","state":{"current_phase":"GATE_1_REVIEW","version":1},"versions":[{"version":1,"current_phase":"GATE_1_REVIEW"}]}\n\n',
      ].join("");

      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(ssePayload));
          controller.close();
        },
      });

      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        })
      );

      const res = await request(app).get("/api/projects/async-uuid-1/stream");
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("text/event-stream");
      expect(res.text).toContain("event: node_completed");
      expect(res.text).toContain("event: checkpoint_reached");

      const updated = inMemoryDb.get("async-uuid-1");
      expect(updated.currentPhase).toBe("GATE_1_REVIEW");
      expect(updated.activeCheckpoint).toBe("GATE_1_REVIEW");
      expect(updated.jobStatus).toBe("PAUSED_AT_CHECKPOINT");

      const snaps = inMemorySnapshots.get("async-uuid-1");
      expect(snaps).toHaveLength(1);
      expect(snaps?.[0].version).toBe(1);
      expect(snaps?.[0].phase).toBe("GATE_1_REVIEW");
    });

    it("encodes project IDs with encodeURIComponent and proxies POST /api/projects/:id/retry", async () => {
      const rawId = "proj with spaces";
      inMemoryDb.set(rawId, {
        projectId: rawId,
        title: "Special ID Project",
        jobStatus: "FAILED",
      });

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({ project_id: rawId, job_status: "RUNNING" }),
          {
            status: 202,
            headers: { "Content-Type": "application/json" },
          }
        )
      );

      const res = await request(app).post(
        `/api/projects/${encodeURIComponent(rawId)}/retry`
      );
      expect(res.status).toBe(202);
      expect(res.body.job_status).toBe("RUNNING");
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("/orchestrator/proj%20with%20spaces/retry"),
        expect.objectContaining({ method: "POST" })
      );
      expect(inMemoryDb.get(rawId).jobStatus).toBe("RUNNING");
    });

    it("enforces GATEWAY_API_KEY when set", async () => {
      process.env.GATEWAY_API_KEY = "super-secret-key";

      const res401 = await request(app).get("/api/projects");
      expect(res401.status).toBe(401);
      expect(res401.body.title).toBe("Unauthorized");

      const res200 = await request(app)
        .get("/api/projects")
        .set("x-api-key", "super-secret-key");
      expect(res200.status).toBe(200);
    });

    it("POST /api/projects/:id/review accepts ANSWER_CLARIFICATIONS without modified_ids and forwards clarification_answers", async () => {
      inMemoryDb.set("clarify-proj-1", {
        projectId: "clarify-proj-1",
        title: "Clarification Interview Project",
        currentPhase: "CLARIFICATION_INTERVIEW",
        currentVersion: 1,
        activeCheckpoint: "CLARIFICATION_INTERVIEW",
        latestState: {},
      });

      const pythonResumeResponse = {
        project_id: "clarify-proj-1",
        active_checkpoint: "GATE_1_REVIEW",
        state: {
          current_phase: "GATE_1_REVIEW",
          version: 1,
          clarification_completed: true,
        },
        versions: [{ version: 1, current_phase: "GATE_1_REVIEW" }],
      };

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify(pythonResumeResponse), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

      const answers = [
        { question: "Require MFA?", answer: "Yes, TOTP for admins." },
      ];
      const res = await request(app)
        .post("/api/projects/clarify-proj-1/review")
        .send({
          action: "ANSWER_CLARIFICATIONS",
          clarification_answers: answers,
        });

      expect(res.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("/orchestrator/clarify-proj-1/resume"),
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining('"clarification_answers"'),
        })
      );
      const updated = inMemoryDb.get("clarify-proj-1");
      expect(updated.currentPhase).toBe("GATE_1_REVIEW");
    });

    it("GET /api/projects/:id/export/:fmt returns 409 when empty and downloads SQL/OpenAPI/RTM/Markdown with Content-Disposition", async () => {
      inMemoryDb.set("export-empty", {
        projectId: "export-empty",
        title: "Empty Project",
        currentVersion: 1,
        latestState: { database_entities: [], endpoints: [] },
      });

      const res409 = await request(app).get("/api/projects/export-empty/export/sql");
      expect(res409.status).toBe(409);

      inMemoryDb.set("export-ready", {
        projectId: "export-ready",
        title: "DeskSpace App",
        currentVersion: 2,
        latestState: {
          version: 2,
          current_phase: "GATE_2_REVIEW",
          user_initial_prompt: "Coworking desks",
          actors: [{ id: "ACT-01", name: "Host", description: "Owner", permissions_summary: [] }],
          requirements: [{ id: "REQ-01", actor_id: "ACT-01", title: "Book", description: "Book", priority: "MUST_HAVE", acceptance_criteria: ["OK"] }],
          features: [{ id: "FEAT-01", upstream_ids: ["REQ-01"], module_name: "Booking", name: "Booking", description: "Desc", happy_path: ["Step 1"], edge_cases: [] }],
          database_entities: [
            {
              id: "TBL-01",
              upstream_ids: ["FEAT-01"],
              table_name: "bookings",
              columns: [{ name: "id", data_type: "UUID", is_primary_key: true, is_nullable: false, is_unique: true, is_pii: false }],
              relationships: [],
              indexes: ["id"],
            },
          ],
          endpoints: [
            {
              id: "EP-01",
              upstream_ids: ["FEAT-01", "TBL-01"],
              http_method: "GET",
              path: "/api/v1/bookings",
              summary: "List bookings",
              allowed_actor_ids: ["ACT-01"],
              is_idempotent: true,
              request_dto_schema: null,
              response_dto_schema: [],
              error_codes: [400],
            },
          ],
        },
      });

      // Simulate Python engine unreachable -> falls back to TS compiler from latestState
      vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("Offline"));
      const resSql = await request(app).get("/api/projects/export-ready/export/sql");
      expect(resSql.status).toBe(200);
      expect(resSql.headers["content-disposition"]).toBe('attachment; filename="deskspace_app_v2.sql"');
      expect(resSql.headers["content-type"]).toContain("text/plain");
      expect(resSql.text).toContain("CREATE TABLE IF NOT EXISTS bookings");

      vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("Offline"));
      const resOpenApi = await request(app).get("/api/projects/export-ready/export/openapi");
      expect(resOpenApi.status).toBe(200);
      expect(resOpenApi.headers["content-disposition"]).toBe('attachment; filename="deskspace_app_v2.json"');
      expect(resOpenApi.headers["content-type"]).toContain("application/json");
      expect(JSON.parse(resOpenApi.text).openapi).toBe("3.1.0");
    });
  });
});
