export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: unknown;
}

export class GatewayHttpError extends Error {
  public status: number;
  public problemDetails: ProblemDetails;

  constructor(status: number, problemDetails: ProblemDetails) {
    super(typeof problemDetails.detail === "string" ? problemDetails.detail : problemDetails.title);
    this.name = "GatewayHttpError";
    this.status = status;
    this.problemDetails = problemDetails;
  }
}

export interface PythonStartResponse {
  project_id: string;
  active_checkpoint: string | null;
  state: Record<string, unknown>;
  versions: Array<Record<string, unknown>>;
}

export interface PythonResumeResponse {
  project_id: string;
  active_checkpoint: string | null;
  state: Record<string, unknown>;
  versions: Array<Record<string, unknown>>;
}

export interface PythonStateResponse {
  project_id: string;
  active_checkpoint: string | null;
  state: Record<string, unknown>;
}

export interface PythonResumeRequest {
  action: "APPROVE" | "REVISE" | "ANSWER_CLARIFICATIONS" | "SKIP_CLARIFICATIONS";
  revision_type?: "ARTIFACT_EDIT" | "CLARIFICATION_ANSWER";
  modified_ids?: string[];
  feedback_notes?: string;
  clarification_answers?: Array<{ question: string; answer: string }>;
  force_approve?: boolean;
}

export interface PythonAsyncJobResponse {
  project_id: string;
  job_status: "RUNNING" | "PAUSED_AT_CHECKPOINT" | "COMPLETED" | "FAILED";
}

function getBaseUrl(): string {
  return process.env.PYTHON_ENGINE_URL || "http://127.0.0.1:8000";
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  timeoutMs: number = 120_000
): Promise<T> {
  const url = `${getBaseUrl()}${path}`;
  const headers = {
    "Content-Type": "application/json",
    ...options.headers,
  };

  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err: unknown) {
    const error = err as Error;
    if (error.name === "TimeoutError") {
      throw new GatewayHttpError(504, {
        type: "about:blank",
        title: "Gateway Timeout",
        status: 504,
        detail: `Python engine request timed out after ${Math.round(timeoutMs / 1000)} seconds`,
      });
    }
    throw new GatewayHttpError(503, {
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      detail: `Unable to connect to Python engine at ${getBaseUrl()}: ${error.message}`,
    });
  }

  if (!response.ok) {
    let errorBody: any;
    try {
      errorBody = await response.json();
    } catch {
      errorBody = { detail: await response.text() };
    }

    const problemDetails: ProblemDetails = {
      type: errorBody?.type ?? "about:blank",
      title: errorBody?.title ?? (response.statusText || "Python Engine Error"),
      status: response.status,
      detail: errorBody?.detail ?? errorBody?.title ?? "An error occurred in Python engine",
    };
    throw new GatewayHttpError(response.status, problemDetails);
  }

  return (await response.json()) as T;
}

export async function startOrchestrator(
  userInitialPrompt: string,
  projectId?: string
): Promise<PythonStartResponse> {
  return await request<PythonStartResponse>("/orchestrator/start", {
    method: "POST",
    body: JSON.stringify({
      user_initial_prompt: userInitialPrompt,
      project_id: projectId,
    }),
  });
}

export async function resumeOrchestrator(
  projectId: string,
  payload: PythonResumeRequest
): Promise<PythonResumeResponse> {
  const encodedId = encodeURIComponent(projectId);
  return await request<PythonResumeResponse>(`/orchestrator/${encodedId}/resume`, {
    method: "POST",
    body: JSON.stringify({
      action: payload.action,
      revision_type: payload.revision_type,
      modified_ids: payload.modified_ids ?? [],
      feedback_notes: payload.feedback_notes,
      clarification_answers: payload.clarification_answers,
      force_approve: payload.force_approve ?? false,
    }),
  });
}

export async function getOrchestratorState(projectId: string): Promise<PythonStateResponse> {
  const encodedId = encodeURIComponent(projectId);
  return await request<PythonStateResponse>(`/orchestrator/${encodedId}/state`, {
    method: "GET",
  });
}

export async function getOrchestratorVersions(projectId: string): Promise<Array<Record<string, unknown>>> {
  const encodedId = encodeURIComponent(projectId);
  return await request<Array<Record<string, unknown>>>(`/orchestrator/${encodedId}/versions`, {
    method: "GET",
  });
}

export async function startOrchestratorAsync(
  userInitialPrompt: string,
  projectId?: string
): Promise<PythonAsyncJobResponse> {
  return await request<PythonAsyncJobResponse>(
    "/orchestrator/start-async",
    {
      method: "POST",
      body: JSON.stringify({
        user_initial_prompt: userInitialPrompt,
        project_id: projectId,
      }),
    },
    10_000
  );
}

export async function resumeOrchestratorAsync(
  projectId: string,
  payload: PythonResumeRequest
): Promise<PythonAsyncJobResponse> {
  const encodedId = encodeURIComponent(projectId);
  return await request<PythonAsyncJobResponse>(
    `/orchestrator/${encodedId}/resume-async`,
    {
      method: "POST",
      body: JSON.stringify({
        action: payload.action,
        revision_type: payload.revision_type,
        modified_ids: payload.modified_ids ?? [],
        feedback_notes: payload.feedback_notes,
        clarification_answers: payload.clarification_answers,
        force_approve: payload.force_approve ?? false,
      }),
    },
    10_000
  );
}

export async function retryOrchestratorAsync(
  projectId: string
): Promise<PythonAsyncJobResponse> {
  const encodedId = encodeURIComponent(projectId);
  return await request<PythonAsyncJobResponse>(
    `/orchestrator/${encodedId}/retry`,
    {
      method: "POST",
    },
    10_000
  );
}

export async function openOrchestratorStream(
  projectId: string,
  signal?: AbortSignal
): Promise<Response> {
  const encodedId = encodeURIComponent(projectId);
  const url = `${getBaseUrl()}/orchestrator/${encodedId}/stream`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "text/event-stream",
      },
      signal,
    });
  } catch (err: unknown) {
    const error = err as Error;
    throw new GatewayHttpError(503, {
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      detail: `Unable to connect to Python engine stream at ${getBaseUrl()}: ${error.message}`,
    });
  }

  if (!response.ok) {
    let errorBody: any;
    try {
      errorBody = await response.json();
    } catch {
      errorBody = { detail: await response.text() };
    }
    throw new GatewayHttpError(response.status, {
      type: errorBody?.type ?? "about:blank",
      title: errorBody?.title ?? (response.statusText || "Python Engine Error"),
      status: response.status,
      detail: errorBody?.detail ?? errorBody?.title ?? "Stream error in Python engine",
    });
  }

  return response;
}

export async function checkHealth(): Promise<{ status: string; mock_llm?: boolean }> {
  return await request<{ status: string; mock_llm?: boolean }>("/health", {
    method: "GET",
  });
}

export async function exportOrchestrator(
  projectId: string,
  fmt: "sql" | "openapi" | "rtm" | "markdown"
): Promise<string> {
  const encodedId = encodeURIComponent(projectId);
  const url = `${getBaseUrl()}/orchestrator/${encodedId}/export/${fmt}`;
  const response = await fetch(url, {
    method: "GET",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new GatewayHttpError(response.status, {
      type: "about:blank",
      title: "Export Error",
      status: response.status,
      detail: await response.text(),
    });
  }
  return await response.text();
}

// Backward-compatibility class & instance
export class PythonBridgeService {
  startProject = startOrchestrator;
  resumeProject = resumeOrchestrator;
  getProjectState = getOrchestratorState;
  getProjectVersions = getOrchestratorVersions;
  checkHealth = checkHealth;
}

export const pythonBridge = new PythonBridgeService();
