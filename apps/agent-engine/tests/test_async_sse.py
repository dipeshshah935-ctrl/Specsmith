import json
from typing import Dict, List, Tuple

import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture
def client():
    return TestClient(app)


def _parse_sse_frames(raw_text: str) -> List[Tuple[str, Dict]]:
    """Parse raw text/event-stream body into (event_name, json_data) tuples."""
    frames: List[Tuple[str, Dict]] = []
    for block in raw_text.strip().split("\n\n"):
        if not block.strip() or block.strip().startswith(":"):
            continue
        event_name = ""
        data_lines: List[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line[len("event:") :].strip()
            elif line.startswith("data:"):
                data_lines.append(line[len("data:") :].strip())
        if event_name and data_lines:
            frames.append((event_name, json.loads("\n".join(data_lines))))
    return frames


class TestAsyncOrchestratorSSE:
    def test_start_async_returns_202_and_streams_to_gate_1(self, client):
        """POST /orchestrator/start-async pauses at CLARIFICATION_INTERVIEW, then ANSWER_CLARIFICATIONS streams to GATE_1_REVIEW."""
        res_start = client.post(
            "/orchestrator/start-async",
            json={"user_initial_prompt": "Build an Airbnb for coworking desk rentals"},
        )
        assert res_start.status_code == 202, res_start.text
        body = res_start.json()
        pid = body["project_id"]
        assert body["job_status"] == "RUNNING"

        with client.stream("GET", f"/orchestrator/{pid}/stream") as stream_res:
            assert stream_res.status_code == 200
            assert "text/event-stream" in stream_res.headers["content-type"]
            raw_sse = "".join(stream_res.iter_text())

        frames = _parse_sse_frames(raw_sse)
        event_names = [name for name, _ in frames]
        assert "node_completed" in event_names
        assert event_names[-1] == "checkpoint_reached"
        assert frames[-1][1]["active_checkpoint"] == "CLARIFICATION_INTERVIEW"

        # Answer clarifications asynchronously -> streams through ProductArchitect & Gate 1
        res_clarify = client.post(
            f"/orchestrator/{pid}/resume-async",
            json={
                "action": "ANSWER_CLARIFICATIONS",
                "feedback_notes": "Use Stripe payments and hourly booking slots.",
            },
        )
        assert res_clarify.status_code == 202

        with client.stream("GET", f"/orchestrator/{pid}/stream") as s_gate1:
            frames_g1 = _parse_sse_frames("".join(s_gate1.iter_text()))

        node_events = [data for name, data in frames_g1 if name == "node_completed"]
        completed_nodes = {e["node"] for e in node_events}
        assert "requirement_analyst" in completed_nodes
        assert "product_architect" in completed_nodes
        assert "validation_gate_1" in completed_nodes

        cp_event = frames_g1[-1][1]
        assert cp_event["active_checkpoint"] == "GATE_1_REVIEW"
        assert cp_event["state"]["project_id"] == pid
        assert len(cp_event["versions"]) >= 1

    def test_resume_async_streams_to_gate_2_and_completion(self, client):
        """POST /orchestrator/{pid}/resume-async returns 202 and streams through Architecture to COMPLETED."""
        res_start = client.post(
            "/orchestrator/start-async",
            json={"user_initial_prompt": "Build a multi-tenant SaaS billing platform"},
        )
        assert res_start.status_code == 202
        pid = res_start.json()["project_id"]

        # Drain Clarification Interview stream
        with client.stream("GET", f"/orchestrator/{pid}/stream") as s0:
            frames_0 = _parse_sse_frames("".join(s0.iter_text()))
        assert frames_0[-1][1]["active_checkpoint"] == "CLARIFICATION_INTERVIEW"

        # Skip clarifications asynchronously -> Gate 1
        res_skip = client.post(
            f"/orchestrator/{pid}/resume-async",
            json={"action": "SKIP_CLARIFICATIONS"},
        )
        assert res_skip.status_code == 202

        with client.stream("GET", f"/orchestrator/{pid}/stream") as s1:
            frames_1 = _parse_sse_frames("".join(s1.iter_text()))
        assert frames_1[-1][1]["active_checkpoint"] == "GATE_1_REVIEW"

        # Approve Gate 1 asynchronously
        res_resume_1 = client.post(
            f"/orchestrator/{pid}/resume-async",
            json={"action": "APPROVE"},
        )
        assert res_resume_1.status_code == 202
        assert res_resume_1.json()["job_status"] == "RUNNING"

        with client.stream("GET", f"/orchestrator/{pid}/stream") as s2:
            frames_2 = _parse_sse_frames("".join(s2.iter_text()))
        assert frames_2[-1][0] == "checkpoint_reached"
        assert frames_2[-1][1]["active_checkpoint"] == "GATE_2_REVIEW"
        completed_arch_nodes = {d["node"] for n, d in frames_2 if n == "node_completed"}
        assert "database_architect" in completed_arch_nodes
        assert "api_architect" in completed_arch_nodes

        # Approve Gate 2 asynchronously
        res_resume_2 = client.post(
            f"/orchestrator/{pid}/resume-async",
            json={"action": "APPROVE"},
        )
        assert res_resume_2.status_code == 202

        with client.stream("GET", f"/orchestrator/{pid}/stream") as s3:
            frames_3 = _parse_sse_frames("".join(s3.iter_text()))
        assert frames_3[-1][0] == "checkpoint_reached"
        assert frames_3[-1][1]["active_checkpoint"] is None
        assert frames_3[-1][1]["state"]["current_phase"] == "COMPLETED"

    def test_stream_unknown_project_returns_404(self, client):
        """GET /orchestrator/{unknown}/stream returns RFC 7807 404."""
        res = client.get("/orchestrator/nonexistent-sse-id/stream")
        assert res.status_code == 404
        assert res.json()["status"] == 404

    def test_generic_500_returns_rfc7807_problem_json(self, monkeypatch):
        """Unhandled exceptions return HTTP 500 with application/problem+json RFC 7807 body."""
        import app.main as main_module

        def boom():
            raise RuntimeError("secret database password leaked")

        monkeypatch.setattr(main_module, "get_graph", boom)
        error_client = TestClient(app, raise_server_exceptions=False)
        res = error_client.get("/orchestrator/any-id/state")
        assert res.status_code == 500
        assert "application/problem+json" in res.headers["content-type"]
        body = res.json()
        assert body["type"] == "about:blank"
        assert body["status"] == 500
        assert body["title"] == "Internal Server Error"
        assert "secret database password" not in str(body["detail"])

    def test_health_degraded_on_config_error(self, client, monkeypatch):
        """GET /health returns 200 degraded when EngineSettings raises ValueError."""
        import app.main as main_module

        def bad_settings():
            raise ValueError("GEMINI_API_KEY is required when USE_MOCK_LLM=False")

        monkeypatch.setattr(main_module, "get_settings", bad_settings)
        res = client.get("/health")
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "degraded"
        assert "GEMINI_API_KEY" in body["config_error"]

    def test_concurrent_resume_returns_409_when_running(self, client):
        """POST /resume-async returns 409 Conflict if project job is already RUNNING."""
        import app.main as main_module

        res_start = client.post(
            "/orchestrator/start",
            json={"user_initial_prompt": "Build a ticketing system."},
        )
        assert res_start.status_code == 201
        pid = res_start.json()["project_id"]

        with main_module._registry_lock:
            main_module.job_statuses[pid] = "RUNNING"
        try:
            res_conflict = client.post(
                f"/orchestrator/{pid}/resume-async",
                json={"action": "APPROVE"},
            )
            assert res_conflict.status_code == 409
            assert "currently running" in res_conflict.json()["detail"]
        finally:
            with main_module._registry_lock:
                main_module.job_statuses.pop(pid, None)

    def test_stream_on_sync_started_project_emits_checkpoint_and_closes(self, client):
        """GET /stream on a synchronously started project immediately emits checkpoint_reached and closes."""
        res_start = client.post(
            "/orchestrator/start",
            json={"user_initial_prompt": "Build a fleet tracking system."},
        )
        assert res_start.status_code == 201
        pid = res_start.json()["project_id"]

        with client.stream("GET", f"/orchestrator/{pid}/stream") as stream_res:
            assert stream_res.status_code == 200
            raw_sse = "".join(stream_res.iter_text())

        frames = _parse_sse_frames(raw_sse)
        assert len(frames) == 1
        assert frames[0][0] == "checkpoint_reached"
        assert frames[0][1]["active_checkpoint"] == "CLARIFICATION_INTERVIEW"
        assert frames[0][1]["state"]["project_id"] == pid

    def test_retry_recovers_failed_job_and_sanitizes_sse_error(self, client, monkeypatch):
        """FAILED job emits sanitized SSE error and POST /retry recovers and completes to checkpoint."""
        import app.orchestrator as orch_module

        orig_req = orch_module.run_requirement_analyst
        calls = {"count": 0}

        def flaky_req_analyst(state, *args, **kwargs):
            calls["count"] += 1
            if calls["count"] == 1:
                raise RuntimeError("sensitive internal stacktrace token-123")
            return orig_req(state, *args, **kwargs)

        monkeypatch.setattr(orch_module, "run_requirement_analyst", flaky_req_analyst)

        res_start = client.post(
            "/orchestrator/start-async",
            json={"user_initial_prompt": "Build a telehealth booking app."},
        )
        assert res_start.status_code == 202
        pid = res_start.json()["project_id"]

        with client.stream("GET", f"/orchestrator/{pid}/stream") as s1:
            frames_1 = _parse_sse_frames("".join(s1.iter_text()))
        assert frames_1[-1][0] == "error"
        assert "sensitive internal stacktrace" not in frames_1[-1][1]["detail"]

        # Retry the FAILED job
        res_retry = client.post(f"/orchestrator/{pid}/retry")
        assert res_retry.status_code == 202
        assert res_retry.json()["job_status"] == "RUNNING"

        with client.stream("GET", f"/orchestrator/{pid}/stream") as s2:
            frames_2 = _parse_sse_frames("".join(s2.iter_text()))
        assert frames_2[-1][0] == "checkpoint_reached"
        assert frames_2[-1][1]["active_checkpoint"] == "CLARIFICATION_INTERVIEW"

        # Retrying a non-FAILED job returns 409
        res_retry_409 = client.post(f"/orchestrator/{pid}/retry")
        assert res_retry_409.status_code == 409

