import type {
  ProblemDetails,
  ProjectBlueprintState,
  ProjectRecord,
} from "../types/blueprint";

export class ApiProblemError extends Error {
  public readonly status: number;
  public readonly problem: ProblemDetails;

  constructor(problem: ProblemDetails) {
    const detailText =
      typeof problem.detail === "string"
        ? problem.detail
        : Array.isArray(problem.detail)
          ? problem.detail.map((d: any) => d?.msg || JSON.stringify(d)).join("; ")
          : problem.title;
    super(detailText || `Request failed with status ${problem.status}`);
    this.name = "ApiProblemError";
    this.status = problem.status;
    this.problem = problem;
  }
}

async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let body: any = null;
    try {
      body = await response.json();
    } catch {
      body = { detail: await response.text() };
    }

    const problem: ProblemDetails = {
      type: body?.type ?? "about:blank",
      title: body?.title ?? (response.statusText || "Request Error"),
      status: body?.status ?? response.status,
      detail: body?.detail ?? body?.title ?? response.statusText,
    };
    throw new ApiProblemError(problem);
  }

  return (await response.json()) as T;
}

export async function listProjects(): Promise<ProjectRecord[]> {
  return requestJson<ProjectRecord[]>("/api/projects");
}

export async function createProjectAsync(
  title: string,
  userInitialPrompt: string
): Promise<ProjectRecord> {
  const result = await requestJson<{
    projectId: string;
    job_status: string;
    project: ProjectRecord;
  }>("/api/projects?async=true", {
    method: "POST",
    body: JSON.stringify({
      title,
      user_initial_prompt: userInitialPrompt,
    }),
  });
  return result.project;
}

export async function getProject(projectId: string): Promise<ProjectRecord> {
  return requestJson<ProjectRecord>(`/api/projects/${encodeURIComponent(projectId)}`);
}

export async function reviewProjectAsync(
  projectId: string,
  payload: {
    action: "APPROVE" | "REVISE" | "ANSWER_CLARIFICATIONS" | "SKIP_CLARIFICATIONS";
    revision_type?: "ARTIFACT_EDIT" | "CLARIFICATION_ANSWER";
    modified_ids?: string[];
    feedback_notes?: string;
    clarification_answers?: Array<{ question: string; answer: string }>;
    force_approve?: boolean;
  }
): Promise<ProjectRecord> {
  await requestJson<{ projectId: string; job_status: string }>(
    `/api/projects/${encodeURIComponent(projectId)}/review?async=true`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
  return getProject(projectId);
}

export async function getProjectVersions(
  projectId: string
): Promise<ProjectBlueprintState[]> {
  return requestJson<ProjectBlueprintState[]>(
    `/api/projects/${encodeURIComponent(projectId)}/versions`
  );
}

export async function retryProjectAsync(
  projectId: string
): Promise<{ projectId: string; job_status: string }> {
  return requestJson<{ projectId: string; job_status: string }>(
    `/api/projects/${encodeURIComponent(projectId)}/retry`,
    { method: "POST" }
  );
}

export type ExportFormat = "sql" | "openapi" | "rtm" | "markdown";

export async function downloadProjectExport(
  projectId: string,
  fmt: ExportFormat,
  filename: string
): Promise<void> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/export/${fmt}`,
    { method: "GET" }
  );

  if (!response.ok) {
    let body: any = null;
    try {
      body = await response.json();
    } catch {
      body = { detail: await response.text() };
    }
    throw new ApiProblemError({
      type: body?.type ?? "about:blank",
      title: body?.title ?? (response.statusText || "Export Error"),
      status: body?.status ?? response.status,
      detail: body?.detail ?? body?.title ?? response.statusText,
    });
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

export interface NodeCompletedEvent {
  node: string;
  phase: string | null;
  timestamp: string;
}

export interface CheckpointReachedEvent {
  active_checkpoint: string | null;
  state: ProjectBlueprintState | null;
  versions: ProjectBlueprintState[];
}

export interface ProjectStreamHandlers {
  onNodeCompleted?: (event: NodeCompletedEvent) => void;
  onCheckpointReached?: (event: CheckpointReachedEvent) => void;
  onError?: (detail: string) => void;
}

export function subscribeProjectStream(
  projectId: string,
  handlers: ProjectStreamHandlers
): () => void {
  const source = new EventSource(
    `/api/projects/${encodeURIComponent(projectId)}/stream`
  );

  let closedByTerminalEvent = false;

  source.addEventListener("node_completed", (event) => {
    try {
      const data = JSON.parse((event as MessageEvent).data) as NodeCompletedEvent;
      handlers.onNodeCompleted?.(data);
    } catch {
      // Ignore malformed chunk
    }
  });

  source.addEventListener("checkpoint_reached", (event) => {
    closedByTerminalEvent = true;
    try {
      const data = JSON.parse((event as MessageEvent).data) as CheckpointReachedEvent;
      handlers.onCheckpointReached?.(data);
    } finally {
      source.close();
    }
  });

  source.addEventListener("error", (event) => {
    const msgEvent = event as MessageEvent;
    if (msgEvent.data) {
      closedByTerminalEvent = true;
      try {
        const parsed = JSON.parse(msgEvent.data) as { detail?: string };
        handlers.onError?.(parsed.detail || "Orchestrator execution failed");
      } catch {
        handlers.onError?.(String(msgEvent.data));
      }
      source.close();
    }
  });

  source.onerror = () => {
    if (!closedByTerminalEvent && source.readyState === EventSource.CLOSED) {
      handlers.onError?.("SSE stream connection closed unexpectedly");
    }
  };

  return () => {
    closedByTerminalEvent = true;
    source.close();
  };
}
