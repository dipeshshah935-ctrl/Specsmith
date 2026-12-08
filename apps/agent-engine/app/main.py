import asyncio
import json
import logging
import threading
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional, Tuple

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from langgraph.types import Command
from pydantic import BaseModel, Field

from app.config import EngineSettings
from app.exporters import (
    compile_blueprint_markdown,
    compile_openapi_31,
    compile_postgres_ddl,
    compile_rtm_csv,
)
from app.orchestrator import build_orchestrator_graph
from app.schemas import ProjectBlueprintState, ProjectPhase, ValidationStatus

logger = logging.getLogger(__name__)

# Global compiled orchestrator graph instance
orchestrator_graph = None

# In-memory async job registry, per-project locks, and SSE event broadcaster
JobStatus = Literal["RUNNING", "PAUSED_AT_CHECKPOINT", "COMPLETED", "FAILED"]
job_statuses: Dict[str, JobStatus] = {}
project_events: Dict[str, List[Tuple[str, Dict[str, Any]]]] = {}
project_subscribers: Dict[str, List[Tuple[asyncio.AbstractEventLoop, asyncio.Queue]]] = {}
last_graph_inputs: Dict[str, Any] = {}
_project_locks: Dict[str, threading.Lock] = {}
_registry_lock = threading.Lock()


def _get_project_lock(project_id: str) -> threading.Lock:
    """Return a per-project threading.Lock, creating it atomically if needed."""
    with _registry_lock:
        lock = _project_locks.get(project_id)
        if lock is None:
            lock = threading.Lock()
            _project_locks[project_id] = lock
        return lock


def get_settings() -> EngineSettings:
    """Obtain EngineSettings."""
    return EngineSettings()


def get_graph():
    """Lazily initialize or retrieve the global compiled orchestrator graph."""
    global orchestrator_graph
    if orchestrator_graph is None:
        orchestrator_graph = build_orchestrator_graph()
    return orchestrator_graph


def _get_active_checkpoint(state_snapshot) -> Optional[str]:
    """Inspect pending interrupts to determine current active human checkpoint phase."""
    if not state_snapshot or not state_snapshot.tasks:
        return None
    for task in state_snapshot.tasks:
        if task.interrupts:
            val = task.interrupts[0].value
            if isinstance(val, dict):
                return val.get("phase") or val.get("checkpoint")
    return None


def _format_sse(event_name: str, data: Dict[str, Any]) -> str:
    """Serialize an SSE frame with event name and JSON payload."""
    return f"event: {event_name}\ndata: {json.dumps(data, default=str)}\n\n"


def _publish_event(project_id: str, event_name: str, data: Dict[str, Any]) -> None:
    """Record event in per-project buffer and notify all active async SSE subscribers."""
    with _registry_lock:
        project_events.setdefault(project_id, []).append((event_name, data))
        subscribers = list(project_subscribers.get(project_id, []))

    for loop, queue in subscribers:
        if not loop.is_closed():
            loop.call_soon_threadsafe(queue.put_nowait, (event_name, data))


def _run_graph_stream_worker(project_id: str, graph_input: Any, config: Dict[str, Any]) -> None:
    """Execute graph.stream in a background thread and broadcast SSE events."""
    graph = get_graph()
    try:
        for chunk in graph.stream(graph_input, config=config, stream_mode="updates"):
            if not isinstance(chunk, dict):
                continue
            for node_name, node_update in chunk.items():
                if node_name == "__interrupt__":
                    continue
                phase = None
                if isinstance(node_update, dict) and isinstance(node_update.get("blueprint"), dict):
                    phase = node_update["blueprint"].get("current_phase")
                _publish_event(
                    project_id,
                    "node_completed",
                    {
                        "node": node_name,
                        "phase": phase,
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    },
                )

        snapshot = graph.get_state(config)
        values = snapshot.values or {}
        active_cp = _get_active_checkpoint(snapshot)

        with _registry_lock:
            job_statuses[project_id] = "PAUSED_AT_CHECKPOINT" if active_cp else "COMPLETED"

        _publish_event(
            project_id,
            "checkpoint_reached",
            {
                "active_checkpoint": active_cp,
                "state": values.get("blueprint"),
                "versions": values.get("version_history", []),
            },
        )
    except Exception:
        logger.exception("Orchestrator worker failed for project %s", project_id)
        with _registry_lock:
            job_statuses[project_id] = "FAILED"
        _publish_event(
            project_id,
            "error",
            {"detail": "Orchestrator execution failed. Check server logs for details."},
        )


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Lifespan context manager initializing the LangGraph state machine on startup."""
    global orchestrator_graph
    orchestrator_graph = build_orchestrator_graph()
    yield


app = FastAPI(
    title="Specsmith Blueprint Orchestrator Engine",
    description="Multi-Agent Technical Blueprint Engine API powered by LangGraph, FastAPI, and Pydantic v2.",
    version="1.0.0",
    lifespan=lifespan,
)

# 1. CORS Middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:4000", "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# 2. RFC 7807 Problem Details Exception Handlers
@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "type": "about:blank",
            "title": exc.detail if isinstance(exc.detail, str) else "HTTP Error",
            "status": exc.status_code,
            "detail": exc.detail,
        },
        headers={"Content-Type": "application/problem+json"},
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={
            "type": "about:blank",
            "title": "Unprocessable Entity",
            "status": status.HTTP_422_UNPROCESSABLE_ENTITY,
            "detail": exc.errors(),
        },
        headers={"Content-Type": "application/problem+json"},
    )


@app.exception_handler(Exception)
async def generic_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled exception while processing %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "type": "about:blank",
            "title": "Internal Server Error",
            "status": status.HTTP_500_INTERNAL_SERVER_ERROR,
            "detail": "An unexpected internal error occurred.",
        },
        headers={"Content-Type": "application/problem+json"},
    )


# =====================================================================
# REQUEST & RESPONSE DTOs
# =====================================================================


class StartProjectRequest(BaseModel):
    project_id: Optional[str] = None
    user_initial_prompt: str = Field(min_length=1)


class ResumeProjectRequest(BaseModel):
    action: Literal["APPROVE", "REVISE", "ANSWER_CLARIFICATIONS", "SKIP_CLARIFICATIONS"]
    revision_type: Optional[Literal["ARTIFACT_EDIT", "CLARIFICATION_ANSWER"]] = None
    modified_ids: List[str] = Field(default_factory=list)
    feedback_notes: Optional[str] = None
    clarification_answers: Optional[List[Dict[str, str]]] = None
    force_approve: bool = False


# =====================================================================
# ENDPOINTS
# =====================================================================


@app.get("/health")
def health_check() -> Dict[str, Any]:
    """Health check endpoint indicating config, mock mode, and optional MongoDB status."""
    try:
        settings = get_settings()
    except ValueError as exc:
        return {"status": "degraded", "config_error": str(exc)}

    response: Dict[str, Any] = {"status": "ok", "mock_llm": settings.USE_MOCK_LLM}
    if settings.MONGODB_URI:
        try:
            from pymongo import MongoClient

            client = MongoClient(settings.MONGODB_URI, serverSelectionTimeoutMS=2000)
            client.admin.command("ping")
            response["mongodb"] = "ok"
        except Exception as exc:
            logger.warning("MongoDB health ping failed: %s", exc)
            response["status"] = "degraded"
            response["mongodb"] = "unreachable"
    return response


def _validate_start_request(request: StartProjectRequest, graph) -> str:
    if request.project_id:
        pid = request.project_id
        existing_config = {"configurable": {"thread_id": pid}}
        existing_snapshot = graph.get_state(existing_config)
        if (existing_snapshot and existing_snapshot.values) or job_statuses.get(pid) == "RUNNING":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Project '{pid}' already exists.",
            )
        return pid
    return str(uuid.uuid4())


def _validate_resume_request(project_id: str, request: ResumeProjectRequest, graph) -> Dict[str, Any]:
    if job_statuses.get(project_id) == "RUNNING":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Project '{project_id}' is currently running.",
        )

    config = {"configurable": {"thread_id": project_id}}
    state_snapshot = graph.get_state(config)

    if not state_snapshot.values:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Project '{project_id}' not found.",
        )

    active_cp = _get_active_checkpoint(state_snapshot)
    if active_cp is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Project '{project_id}' is not currently paused at a human checkpoint.",
        )

    curr_bp = state_snapshot.values.get("blueprint", {})
    if curr_bp.get("current_phase") in ("COMPLETED", ProjectPhase.COMPLETED.value):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Project workflow is already COMPLETED.",
        )

    if request.action == "ANSWER_CLARIFICATIONS":
        has_answers = bool(
            request.clarification_answers
            and any(
                isinstance(a, dict) and (a.get("answer") or "").strip()
                for a in request.clarification_answers
            )
        )
        has_feedback = bool(request.feedback_notes and request.feedback_notes.strip())
        if not has_answers and not has_feedback:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="clarification_answers or feedback_notes must be provided when action is ANSWER_CLARIFICATIONS.",
            )

    if request.action == "REVISE" and len(request.modified_ids) == 0:
        has_clarifying_questions = len(curr_bp.get("clarifying_questions") or []) > 0
        has_feedback = bool(request.feedback_notes and request.feedback_notes.strip())
        is_clarification_answer = (
            request.revision_type == "CLARIFICATION_ANSWER"
            and has_clarifying_questions
            and has_feedback
        )
        if not is_clarification_answer:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="modified_ids cannot be empty when action is REVISE.",
            )

    reports = curr_bp.get("validation_reports") or []
    latest_report = reports[-1] if reports else None
    if request.action == "APPROVE" and latest_report:
        rep_status = latest_report.get("status")
        if rep_status in (ValidationStatus.FAILED.value, ValidationStatus.FAILED) and not request.force_approve:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Validation gate failed with blocking defects. Defects must be revised or approved with force_approve=True.",
            )

    return config


@app.post("/orchestrator/start", status_code=status.HTTP_201_CREATED)
def start_project(request: StartProjectRequest) -> Dict[str, Any]:
    """Start a new project blueprint generation workflow, advancing until Checkpoint 1."""
    graph = get_graph()
    pid = request.project_id or str(uuid.uuid4())
    project_lock = _get_project_lock(pid)

    with project_lock:
        if request.project_id:
            existing_config = {"configurable": {"thread_id": pid}}
            existing_snapshot = graph.get_state(existing_config)
            if (existing_snapshot and existing_snapshot.values) or job_statuses.get(pid) == "RUNNING":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Project '{pid}' already exists.",
                )

        config = {"configurable": {"thread_id": pid}}
        initial_blueprint = ProjectBlueprintState(
            project_id=pid,
            user_initial_prompt=request.user_initial_prompt,
        )

        graph.invoke(
            {
                "blueprint": initial_blueprint.model_dump(mode="json"),
                "gate_1_retries": 0,
                "gate_2_retries": 0,
                "blast_radius": None,
                "version_history": [],
            },
            config=config,
        )

        state_snapshot = graph.get_state(config)
        values = state_snapshot.values or {}
        active_cp = _get_active_checkpoint(state_snapshot) or "GATE_1_REVIEW"

    return {
        "project_id": pid,
        "active_checkpoint": active_cp,
        "state": values.get("blueprint"),
        "versions": values.get("version_history", []),
    }


@app.post("/orchestrator/start-async", status_code=status.HTTP_202_ACCEPTED)
def start_project_async(request: StartProjectRequest) -> Dict[str, Any]:
    """Start a new project workflow asynchronously and return 202 Accepted immediately."""
    graph = get_graph()
    pid = request.project_id or str(uuid.uuid4())
    project_lock = _get_project_lock(pid)

    with project_lock:
        if request.project_id:
            existing_config = {"configurable": {"thread_id": pid}}
            existing_snapshot = graph.get_state(existing_config)
            if (existing_snapshot and existing_snapshot.values) or job_statuses.get(pid) == "RUNNING":
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Project '{pid}' already exists.",
                )

        config = {"configurable": {"thread_id": pid}}
        initial_blueprint = ProjectBlueprintState(
            project_id=pid,
            user_initial_prompt=request.user_initial_prompt,
        )
        graph_input = {
            "blueprint": initial_blueprint.model_dump(mode="json"),
            "gate_1_retries": 0,
            "gate_2_retries": 0,
            "blast_radius": None,
            "version_history": [],
        }

        with _registry_lock:
            job_statuses[pid] = "RUNNING"
            project_events[pid] = []
            last_graph_inputs[pid] = graph_input

    worker = threading.Thread(
        target=_run_graph_stream_worker,
        args=(pid, graph_input, config),
        daemon=True,
    )
    worker.start()

    return {"project_id": pid, "job_status": "RUNNING"}


@app.post("/orchestrator/{project_id}/resume")
def resume_project(project_id: str, request: ResumeProjectRequest) -> Dict[str, Any]:
    """Resume execution from an active human checkpoint with APPROVE or REVISE."""
    graph = get_graph()
    project_lock = _get_project_lock(project_id)

    with project_lock:
        config = _validate_resume_request(project_id, request, graph)
        resume_payload = {
            "action": request.action,
            "revision_type": request.revision_type,
            "modified_ids": request.modified_ids,
            "feedback_notes": request.feedback_notes,
            "clarification_answers": request.clarification_answers,
            "force_approve": request.force_approve,
        }

        graph.invoke(Command(resume=resume_payload), config=config)

        new_snapshot = graph.get_state(config)
        new_values = new_snapshot.values or {}
        new_active_cp = _get_active_checkpoint(new_snapshot)

    return {
        "project_id": project_id,
        "active_checkpoint": new_active_cp,
        "state": new_values.get("blueprint"),
        "versions": new_values.get("version_history", []),
    }


@app.post("/orchestrator/{project_id}/resume-async", status_code=status.HTTP_202_ACCEPTED)
def resume_project_async(project_id: str, request: ResumeProjectRequest) -> Dict[str, Any]:
    """Resume execution from an active checkpoint asynchronously and return 202 Accepted."""
    graph = get_graph()
    project_lock = _get_project_lock(project_id)

    with project_lock:
        config = _validate_resume_request(project_id, request, graph)
        resume_payload = {
            "action": request.action,
            "revision_type": request.revision_type,
            "modified_ids": request.modified_ids,
            "feedback_notes": request.feedback_notes,
            "clarification_answers": request.clarification_answers,
            "force_approve": request.force_approve,
        }
        graph_input = Command(resume=resume_payload)

        with _registry_lock:
            job_statuses[project_id] = "RUNNING"
            project_events[project_id] = []
            last_graph_inputs[project_id] = graph_input

    worker = threading.Thread(
        target=_run_graph_stream_worker,
        args=(project_id, graph_input, config),
        daemon=True,
    )
    worker.start()

    return {"project_id": project_id, "job_status": "RUNNING"}


@app.post("/orchestrator/{project_id}/retry", status_code=status.HTTP_202_ACCEPTED)
def retry_failed_project(project_id: str) -> Dict[str, Any]:
    """Recover a project job in FAILED status by resetting it and re-running from last checkpoint."""
    graph = get_graph()
    project_lock = _get_project_lock(project_id)
    config = {"configurable": {"thread_id": project_id}}

    with project_lock:
        with _registry_lock:
            current_status = job_statuses.get(project_id)
            stored_input = last_graph_inputs.get(project_id)

        if current_status is None:
            snapshot = graph.get_state(config)
            if not snapshot.values:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Project '{project_id}' not found.",
                )
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Project '{project_id}' is not in FAILED status.",
            )

        if current_status != "FAILED":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Project '{project_id}' is in '{current_status}' status and cannot be retried.",
            )

        with _registry_lock:
            job_statuses[project_id] = "RUNNING"
            project_events[project_id] = []

    worker = threading.Thread(
        target=_run_graph_stream_worker,
        args=(project_id, stored_input, config),
        daemon=True,
    )
    worker.start()

    return {"project_id": project_id, "job_status": "RUNNING"}


@app.get("/orchestrator/{project_id}/stream")
async def stream_project_events(project_id: str, request: Request) -> StreamingResponse:
    """Stream real-time node_completed, checkpoint_reached, and error SSE events."""
    graph = get_graph()
    config = {"configurable": {"thread_id": project_id}}

    with _registry_lock:
        has_job = project_id in job_statuses

    if not has_job:
        snapshot = graph.get_state(config)
        if not snapshot.values:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Project '{project_id}' not found.",
            )

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue = asyncio.Queue()

    with _registry_lock:
        buffered_events = list(project_events.get(project_id, []))
        current_status = job_statuses.get(project_id)
        project_subscribers.setdefault(project_id, []).append((loop, queue))

    async def event_generator():
        try:
            # Replay any buffered events from the current run first
            for ev_name, ev_data in buffered_events:
                yield _format_sse(ev_name, ev_data)
                if ev_name in ("checkpoint_reached", "error"):
                    return

            # If sync-started, restarted, or already paused/completed without a buffered terminal event
            if current_status is None or current_status in ("PAUSED_AT_CHECKPOINT", "COMPLETED"):
                snapshot = graph.get_state(config)
                values = snapshot.values or {}
                yield _format_sse(
                    "checkpoint_reached",
                    {
                        "active_checkpoint": _get_active_checkpoint(snapshot),
                        "state": values.get("blueprint"),
                        "versions": values.get("version_history", []),
                    },
                )
                return

            if current_status == "FAILED":
                yield _format_sse(
                    "error",
                    {"detail": "Orchestrator execution failed. Check server logs for details."},
                )
                return

            while True:
                if await request.is_disconnected():
                    break
                try:
                    ev_name, ev_data = await asyncio.wait_for(queue.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    # Keepalive comment to prevent idle proxy disconnects
                    yield ": keepalive\n\n"
                    continue

                yield _format_sse(ev_name, ev_data)
                if ev_name in ("checkpoint_reached", "error"):
                    break
        finally:
            with _registry_lock:
                subs = project_subscribers.get(project_id, [])
                project_subscribers[project_id] = [
                    item for item in subs if item[1] is not queue
                ]

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/orchestrator/{project_id}/state")
def get_project_state(project_id: str) -> Dict[str, Any]:
    """Retrieve the current blueprint state and active checkpoint for a project."""
    graph = get_graph()
    config = {"configurable": {"thread_id": project_id}}
    state_snapshot = graph.get_state(config)

    if not state_snapshot.values:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Project '{project_id}' not found.",
        )

    return {
        "project_id": project_id,
        "active_checkpoint": _get_active_checkpoint(state_snapshot),
        "state": state_snapshot.values.get("blueprint"),
    }


@app.get("/orchestrator/{project_id}/versions")
def get_project_versions(project_id: str) -> List[Dict[str, Any]]:
    """Retrieve the complete version snapshot history for side-by-side diffing."""
    graph = get_graph()
    config = {"configurable": {"thread_id": project_id}}
    state_snapshot = graph.get_state(config)

    if not state_snapshot.values:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Project '{project_id}' not found.",
        )

    return state_snapshot.values.get("version_history", [])


@app.get("/orchestrator/{project_id}/export/{fmt}")
def export_project_blueprint(
    project_id: str,
    fmt: Literal["sql", "openapi", "rtm", "markdown"],
):
    """Deterministically export the project blueprint in SQL, OpenAPI 3.1, RTM CSV, or Markdown."""
    graph = get_graph()
    config = {"configurable": {"thread_id": project_id}}
    state_snapshot = graph.get_state(config)

    if not state_snapshot.values or not state_snapshot.values.get("blueprint"):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Project '{project_id}' not found.",
        )

    bp = ProjectBlueprintState.model_validate(state_snapshot.values["blueprint"])
    if not bp.database_entities and not bp.endpoints:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Architecture artifacts (database_entities / endpoints) are not generated yet.",
        )

    if fmt == "sql":
        return Response(
            content=compile_postgres_ddl(bp),
            media_type="text/plain; charset=utf-8",
        )
    if fmt == "openapi":
        return JSONResponse(content=compile_openapi_31(bp))
    if fmt == "rtm":
        return Response(
            content=compile_rtm_csv(bp),
            media_type="text/csv; charset=utf-8",
        )
    return Response(
        content=compile_blueprint_markdown(bp),
        media_type="text/markdown; charset=utf-8",
    )
