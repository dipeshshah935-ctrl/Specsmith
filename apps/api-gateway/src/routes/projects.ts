import { randomUUID } from "node:crypto";
import { Router, Request, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { ProjectRecord } from "../models/ProjectRecord.js";
import { ProjectSnapshot } from "../models/ProjectSnapshot.js";
import {
  startOrchestrator,
  startOrchestratorAsync,
  resumeOrchestrator,
  resumeOrchestratorAsync,
  retryOrchestratorAsync,
  openOrchestratorStream,
  exportOrchestrator,
} from "../services/pythonBridge.js";
import { compileExportFromState, type ExportFormat } from "../utils/exportCompilers.js";

export const projectsRouter = Router();

// Optional GATEWAY_API_KEY auth middleware (enforced whenever env var is set)
export function requireGatewayApiKey(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const configuredKey = process.env.GATEWAY_API_KEY;
  if (!configuredKey) {
    return next();
  }

  const headerKey = req.header("x-api-key");
  const authHeader = req.header("authorization");
  const bearerKey = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : undefined;

  if (headerKey !== configuredKey && bearerKey !== configuredKey) {
    res.setHeader("Content-Type", "application/problem+json");
    return res.status(401).json({
      type: "about:blank",
      title: "Unauthorized",
      status: 401,
      detail: "Invalid or missing GATEWAY_API_KEY",
    });
  }

  return next();
}

const mutationRateLimiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000),
  max: Number(process.env.RATE_LIMIT_MAX || 20),
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === "test",
  handler: (_req, res) => {
    res.setHeader("Content-Type", "application/problem+json");
    res.status(429).json({
      type: "about:blank",
      title: "Too Many Requests",
      status: 429,
      detail: "Rate limit exceeded for blueprint generation requests.",
    });
  },
});

projectsRouter.use(requireGatewayApiKey);

const createProjectSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required"),
    user_initial_prompt: z
      .string()
      .trim()
      .min(1, "user_initial_prompt is required")
      .optional(),
    prompt: z.string().trim().min(1, "Prompt is required").optional(),
    userInitialPrompt: z
      .string()
      .trim()
      .min(1, "User initial prompt is required")
      .optional(),
    project_id: z.string().trim().min(1).optional(),
    projectId: z.string().trim().min(1).optional(),
    async: z.boolean().optional(),
  })
  .refine(
    (data) =>
      Boolean(data.user_initial_prompt || data.prompt || data.userInitialPrompt),
    {
      message: "user_initial_prompt is required",
      path: ["user_initial_prompt"],
    }
  );

const reviewProjectSchema = z
  .object({
    action: z.enum([
      "APPROVE",
      "REVISE",
      "ANSWER_CLARIFICATIONS",
      "SKIP_CLARIFICATIONS",
    ]),
    revision_type: z
      .enum(["ARTIFACT_EDIT", "CLARIFICATION_ANSWER"])
      .optional(),
    modified_ids: z.array(z.string()).default([]),
    feedback_notes: z.string().optional(),
    clarification_answers: z
      .array(
        z.object({
          question: z.string(),
          answer: z.string(),
        })
      )
      .optional(),
    force_approve: z.boolean().default(false),
    async: z.boolean().optional(),
  })
  .refine(
    (data) => {
      if (
        data.action === "REVISE" &&
        data.revision_type !== "CLARIFICATION_ANSWER"
      ) {
        return data.modified_ids.length > 0;
      }
      return true;
    },
    {
      message: "modified_ids must not be empty when action is REVISE",
      path: ["modified_ids"],
    }
  );

function isAsyncRequested(req: Request, bodyFlag?: boolean): boolean {
  return req.query.async === "true" || bodyFlag === true;
}

export async function persistCheckpointSnapshot(
  projectId: string,
  payload: {
    active_checkpoint?: string | null;
    state?: Record<string, unknown> | null;
    versions?: Array<Record<string, unknown>>;
  }
) {
  const state = payload.state ?? undefined;
  const activeCheckpoint = payload.active_checkpoint ?? null;
  const currentPhase = (state?.current_phase as string) ?? undefined;
  const currentVersion = (state?.version as number) ?? undefined;
  const jobStatus = activeCheckpoint ? "PAUSED_AT_CHECKPOINT" : "COMPLETED";

  const updateFields: Record<string, unknown> = {
    activeCheckpoint,
    jobStatus,
  };
  if (state !== undefined) updateFields.latestState = state;
  if (currentPhase !== undefined) updateFields.currentPhase = currentPhase;
  if (currentVersion !== undefined) updateFields.currentVersion = currentVersion;

  await ProjectRecord.findOneAndUpdate({ projectId }, updateFields, {
    new: true,
  });

  const snapshotsToUpsert =
    Array.isArray(payload.versions) && payload.versions.length > 0
      ? payload.versions
      : state
        ? [state]
        : [];

  for (const snap of snapshotsToUpsert) {
    const version = Number(snap?.version ?? currentVersion ?? 1);
    const phase = String(snap?.current_phase ?? currentPhase ?? "DISCOVERY");
    await ProjectSnapshot.findOneAndUpdate(
      { projectId, version, phase },
      { projectId, version, phase, state: snap },
      { upsert: true, new: true }
    );
  }
}

function parseSseFrame(rawFrame: string): {
  eventName: string;
  dataText: string;
} {
  const lines = rawFrame.split(/\r?\n/);
  let eventName = "";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
  }

  return { eventName, dataText: dataLines.join("\n") };
}

function startBackgroundPersistenceListener(projectId: string) {
  if (
    process.env.NODE_ENV === "test" &&
    process.env.ENABLE_TEST_BG_LISTENER !== "true"
  ) {
    return;
  }

  void (async () => {
    try {
      const upstream = await openOrchestratorStream(projectId);
      if (!upstream.body) return;

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            if (!frame.trim()) continue;
            const { eventName, dataText } = parseSseFrame(frame);
            if (eventName === "checkpoint_reached" && dataText) {
              const payload = JSON.parse(dataText);
              await persistCheckpointSnapshot(projectId, payload);
            } else if (eventName === "error") {
              await ProjectRecord.findOneAndUpdate(
                { projectId },
                { jobStatus: "FAILED" },
                { new: true }
              );
            }
          }
        }
        if (buffer.trim()) {
          const { eventName, dataText } = parseSseFrame(buffer);
          if (eventName === "checkpoint_reached" && dataText) {
            await persistCheckpointSnapshot(projectId, JSON.parse(dataText));
          } else if (eventName === "error") {
            await ProjectRecord.findOneAndUpdate(
              { projectId },
              { jobStatus: "FAILED" },
              { new: true }
            );
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch {
      // Non-fatal: browser SSE proxy or retry endpoint can still sync state
    }
  })();
}

// GET /api/projects - list all projects (lean projection)
projectsRouter.get(
  "/",
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const projects = await ProjectRecord.find()
        .select(
          "projectId title currentPhase currentVersion activeCheckpoint jobStatus updatedAt"
        )
        .sort({ updatedAt: -1 });
      res.json(projects);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/projects - initialize project with Python engine (sync or async)
projectsRouter.post(
  "/",
  mutationRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createProjectSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          type: "about:blank",
          title: "Validation Error",
          status: 400,
          detail: parsed.error.issues.map((i) => i.message).join(", "),
        });
      }

      const title = parsed.data.title;
      const prompt = (parsed.data.user_initial_prompt ||
        parsed.data.prompt ||
        parsed.data.userInitialPrompt) as string;
      const requestedId = parsed.data.project_id || parsed.data.projectId;
      const projectId = requestedId || randomUUID();

      // Reserve/check uniqueness in MongoDB BEFORE triggering Python engine
      if (requestedId) {
        const existing = await ProjectRecord.findOne({ projectId });
        if (existing) {
          return res.status(409).json({
            type: "about:blank",
            title: "Conflict",
            status: 409,
            detail: `Project with ID '${projectId}' already exists`,
          });
        }
      }

      if (isAsyncRequested(req, parsed.data.async)) {
        const asyncResult = await startOrchestratorAsync(prompt, projectId);

        const project = await ProjectRecord.create({
          projectId: asyncResult.project_id,
          title,
          userInitialPrompt: prompt,
          currentPhase: "DISCOVERY",
          currentVersion: 1,
          activeCheckpoint: null,
          jobStatus: "RUNNING",
          latestState: {
            project_id: asyncResult.project_id,
            user_initial_prompt: prompt,
            current_phase: "DISCOVERY",
            version: 1,
          },
        });

        startBackgroundPersistenceListener(asyncResult.project_id);

        return res.status(202).json({
          projectId: project.projectId,
          job_status: asyncResult.job_status,
          project,
        });
      }

      const pythonResult = await startOrchestrator(prompt, projectId);

      const project = await ProjectRecord.create({
        projectId: pythonResult.project_id,
        title,
        userInitialPrompt: prompt,
        currentPhase: pythonResult.state?.current_phase ?? "DISCOVERY",
        currentVersion: pythonResult.state?.version ?? 1,
        activeCheckpoint: pythonResult.active_checkpoint,
        jobStatus: pythonResult.active_checkpoint
          ? "PAUSED_AT_CHECKPOINT"
          : "COMPLETED",
        latestState: pythonResult.state,
      });

      await persistCheckpointSnapshot(pythonResult.project_id, pythonResult);

      return res.status(201).json(project);
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/projects/:id - get single project
projectsRouter.get(
  "/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const project = await ProjectRecord.findOne({ projectId: req.params.id });
      if (!project) {
        return res.status(404).json({
          type: "about:blank",
          title: "Not Found",
          status: 404,
          detail: `Project with ID '${req.params.id}' was not found`,
        });
      }
      return res.json(project);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/projects/:id/review - submit review action to Python engine (sync or async)
projectsRouter.post(
  "/:id/review",
  mutationRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const project = await ProjectRecord.findOne({ projectId: req.params.id });
      if (!project) {
        return res.status(404).json({
          type: "about:blank",
          title: "Not Found",
          status: 404,
          detail: `Project with ID '${req.params.id}' was not found`,
        });
      }

      const parsed = reviewProjectSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          type: "about:blank",
          title: "Validation Error",
          status: 400,
          detail: parsed.error.issues.map((i) => i.message).join(", "),
        });
      }

      if (isAsyncRequested(req, parsed.data.async)) {
        const asyncResult = await resumeOrchestratorAsync(
          req.params.id,
          parsed.data
        );
        await ProjectRecord.findOneAndUpdate(
          { projectId: req.params.id },
          { jobStatus: "RUNNING" },
          { new: true }
        );
        startBackgroundPersistenceListener(req.params.id);

        return res.status(202).json({
          projectId: req.params.id,
          job_status: asyncResult.job_status,
        });
      }

      const pythonResult = await resumeOrchestrator(req.params.id, parsed.data);

      await persistCheckpointSnapshot(req.params.id, pythonResult);

      const updated = await ProjectRecord.findOne({ projectId: req.params.id });
      return res.json(updated ?? project);
    } catch (error) {
      next(error);
    }
  }
);

// POST /api/projects/:id/retry - recover a FAILED job from its last checkpoint
projectsRouter.post(
  "/:id/retry",
  mutationRateLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const project = await ProjectRecord.findOne({ projectId: req.params.id });
      if (!project) {
        return res.status(404).json({
          type: "about:blank",
          title: "Not Found",
          status: 404,
          detail: `Project with ID '${req.params.id}' was not found`,
        });
      }

      const retryResult = await retryOrchestratorAsync(req.params.id);
      await ProjectRecord.findOneAndUpdate(
        { projectId: req.params.id },
        { jobStatus: "RUNNING" },
        { new: true }
      );
      startBackgroundPersistenceListener(req.params.id);

      return res.status(202).json({
        projectId: req.params.id,
        job_status: retryResult.job_status,
      });
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/projects/:id/stream - proxy SSE stream and persist checkpoint updates BEFORE forwarding frame
projectsRouter.get(
  "/:id/stream",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const project = await ProjectRecord.findOne({ projectId: req.params.id });
      if (!project) {
        return res.status(404).json({
          type: "about:blank",
          title: "Not Found",
          status: 404,
          detail: `Project with ID '${req.params.id}' was not found`,
        });
      }

      const abortController = new AbortController();
      req.on("close", () => {
        abortController.abort();
      });

      const upstreamResponse = await openOrchestratorStream(
        req.params.id,
        abortController.signal
      );
      if (!upstreamResponse.body) {
        return res.status(502).json({
          type: "about:blank",
          title: "Bad Gateway",
          status: 502,
          detail: "Upstream Python engine returned an empty stream body",
        });
      }

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders?.();

      const reader = upstreamResponse.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const handleAndForwardFrame = async (rawFrame: string) => {
        const { eventName, dataText } = parseSseFrame(rawFrame);

        if (eventName === "checkpoint_reached" && dataText) {
          try {
            const payload = JSON.parse(dataText);
            await persistCheckpointSnapshot(req.params.id, payload);
          } catch {
            // Ignore malformed JSON without breaking the stream
          }
        } else if (eventName === "error") {
          await ProjectRecord.findOneAndUpdate(
            { projectId: req.params.id },
            { jobStatus: "FAILED" },
            { new: true }
          );
        }

        res.write(`${rawFrame}\n\n`);
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            if (frame.trim()) {
              await handleAndForwardFrame(frame);
            }
          }
        }

        if (buffer.trim()) {
          await handleAndForwardFrame(buffer);
        }
      } finally {
        reader.releaseLock();
        res.end();
      }
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/projects/:id/versions - get snapshots from ProjectSnapshot collection
projectsRouter.get(
  "/:id/versions",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const project = await ProjectRecord.findOne({ projectId: req.params.id });
      if (!project) {
        return res.status(404).json({
          type: "about:blank",
          title: "Not Found",
          status: 404,
          detail: `Project with ID '${req.params.id}' was not found`,
        });
      }

      const snapshots = await ProjectSnapshot.find({
        projectId: req.params.id,
      }).sort({ version: 1, createdAt: 1 });

      return res.json(snapshots.map((s) => s.state));
    } catch (error) {
      next(error);
    }
  }
);

const exportFormatSchema = z.enum(["sql", "openapi", "rtm", "markdown"]);

const EXPORT_META: Record<ExportFormat, { ext: string; mime: string }> = {
  sql: { ext: "sql", mime: "text/plain; charset=utf-8" },
  openapi: { ext: "json", mime: "application/json; charset=utf-8" },
  rtm: { ext: "csv", mime: "text/csv; charset=utf-8" },
  markdown: { ext: "md", mime: "text/markdown; charset=utf-8" },
};

// GET /api/projects/:id/export/:fmt - export blueprint in sql, openapi, rtm, or markdown
projectsRouter.get(
  "/:id/export/:fmt",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsedFmt = exportFormatSchema.safeParse(req.params.fmt);
      if (!parsedFmt.success) {
        return res.status(400).json({
          type: "about:blank",
          title: "Validation Error",
          status: 400,
          detail: "Export format must be one of: sql, openapi, rtm, markdown",
        });
      }

      const project = await ProjectRecord.findOne({ projectId: req.params.id });
      if (!project) {
        return res.status(404).json({
          type: "about:blank",
          title: "Not Found",
          status: 404,
          detail: `Project with ID '${req.params.id}' was not found`,
        });
      }

      const state = (project.latestState ?? {}) as Record<string, any>;
      const tables = Array.isArray(state.database_entities)
        ? state.database_entities
        : [];
      const endpoints = Array.isArray(state.endpoints) ? state.endpoints : [];

      if (tables.length === 0 && endpoints.length === 0) {
        return res.status(409).json({
          type: "about:blank",
          title: "Conflict",
          status: 409,
          detail:
            "Architecture artifacts (database_entities / endpoints) are not generated yet.",
        });
      }

      const fmt = parsedFmt.data;
      const meta = EXPORT_META[fmt];
      const safeTitle =
        project.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "") || "blueprint";
      const filename = `${safeTitle}_v${project.currentVersion}.${meta.ext}`;

      let content: string;
      try {
        content = await exportOrchestrator(req.params.id, fmt);
      } catch {
        content = compileExportFromState(state, fmt, project.projectId);
      }

      res.setHeader("Content-Type", meta.mime);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename}"`
      );
      return res.send(content);
    } catch (error) {
      next(error);
    }
  }
);
