import { Router, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { ProjectRecord } from "../models/ProjectRecord.js";
import {
  startOrchestrator,
  startOrchestratorAsync,
  resumeOrchestrator,
  resumeOrchestratorAsync,
  openOrchestratorStream,
} from "../services/pythonBridge.js";

export const projectsRouter = Router();

const createProjectSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required"),
    user_initial_prompt: z.string().trim().min(1, "user_initial_prompt is required").optional(),
    prompt: z.string().trim().min(1, "Prompt is required").optional(),
    userInitialPrompt: z.string().trim().min(1, "User initial prompt is required").optional(),
    project_id: z.string().trim().min(1).optional(),
    projectId: z.string().trim().min(1).optional(),
    async: z.boolean().optional(),
  })
  .refine((data) => Boolean(data.user_initial_prompt || data.prompt || data.userInitialPrompt), {
    message: "user_initial_prompt is required",
    path: ["user_initial_prompt"],
  });

const reviewProjectSchema = z
  .object({
    action: z.enum(["APPROVE", "REVISE"]),
    modified_ids: z.array(z.string()).default([]),
    feedback_notes: z.string().optional(),
    force_approve: z.boolean().default(false),
    async: z.boolean().optional(),
  })
  .refine(
    (data) => {
      if (data.action === "REVISE") {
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

// GET /api/projects - list all projects
projectsRouter.get("/", async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const projects = await ProjectRecord.find().sort({ updatedAt: -1 });
    res.json(projects);
  } catch (error) {
    next(error);
  }
});

// POST /api/projects - initialize project with Python engine (sync or async)
projectsRouter.post("/", async (req: Request, res: Response, next: NextFunction) => {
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
    const projectId = parsed.data.project_id || parsed.data.projectId;

    if (isAsyncRequested(req, parsed.data.async)) {
      const asyncResult = await startOrchestratorAsync(prompt, projectId);

      const project = await ProjectRecord.create({
        projectId: asyncResult.project_id,
        title,
        userInitialPrompt: prompt,
        currentPhase: "DISCOVERY",
        currentVersion: 1,
        activeCheckpoint: null,
        latestState: {
          project_id: asyncResult.project_id,
          user_initial_prompt: prompt,
          current_phase: "DISCOVERY",
          version: 1,
        },
        versions: [],
      });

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
      latestState: pythonResult.state,
      versions: pythonResult.versions ?? [],
    });

    return res.status(201).json(project);
  } catch (error) {
    next(error);
  }
});

// GET /api/projects/:id - get single project
projectsRouter.get("/:id", async (req: Request, res: Response, next: NextFunction) => {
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
});

// POST /api/projects/:id/review - submit review action to Python engine (sync or async)
projectsRouter.post("/:id/review", async (req: Request, res: Response, next: NextFunction) => {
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
      const asyncResult = await resumeOrchestratorAsync(req.params.id, parsed.data);
      return res.status(202).json({
        projectId: req.params.id,
        job_status: asyncResult.job_status,
      });
    }

    const pythonResult = await resumeOrchestrator(req.params.id, parsed.data);

    project.latestState = pythonResult.state;
    project.currentPhase = (pythonResult.state?.current_phase as string) ?? project.currentPhase;
    project.currentVersion = (pythonResult.state?.version as number) ?? project.currentVersion;
    project.activeCheckpoint = pythonResult.active_checkpoint;
    project.versions = pythonResult.versions ?? project.versions;

    await project.save();

    return res.json(project);
  } catch (error) {
    next(error);
  }
});

// GET /api/projects/:id/stream - proxy SSE stream from Python engine and persist checkpoint updates
projectsRouter.get("/:id/stream", async (req: Request, res: Response, next: NextFunction) => {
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

    const upstreamResponse = await openOrchestratorStream(req.params.id, abortController.signal);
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

    const processFrame = async (rawFrame: string) => {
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

      if (eventName === "checkpoint_reached" && dataLines.length > 0) {
        try {
          const payload = JSON.parse(dataLines.join("\n"));
          await ProjectRecord.findOneAndUpdate(
            { projectId: req.params.id },
            {
              latestState: payload.state ?? project.latestState,
              currentPhase: (payload.state?.current_phase as string) ?? project.currentPhase,
              currentVersion: (payload.state?.version as number) ?? project.currentVersion,
              activeCheckpoint: payload.active_checkpoint ?? null,
              versions: payload.versions ?? project.versions,
            },
            { new: true }
          );
        } catch {
          // Ignore malformed JSON in checkpoint payload without breaking the stream
        }
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        const chunkText = decoder.decode(value, { stream: true });
        res.write(chunkText);

        buffer += chunkText;
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          if (frame.trim()) {
            await processFrame(frame);
          }
        }
      }

      if (buffer.trim()) {
        await processFrame(buffer);
      }
    } finally {
      reader.releaseLock();
      res.end();
    }
  } catch (error) {
    next(error);
  }
});

// GET /api/projects/:id/versions - get snapshots for project
projectsRouter.get("/:id/versions", async (req: Request, res: Response, next: NextFunction) => {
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
    return res.json(project.versions ?? []);
  } catch (error) {
    next(error);
  }
});
