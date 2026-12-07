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
        """POST /orchestrator/start-async returns 202 and GET /stream emits node_completed + checkpoint_reached."""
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

        node_events = [data for name, data in frames if name == "node_completed"]
        completed_nodes = {e["node"] for e in node_events}
        assert "requirement_analyst" in completed_nodes
        assert "product_architect" in completed_nodes
        assert "validation_gate_1" in completed_nodes

        cp_event = frames[-1][1]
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

        # Drain Gate 1 stream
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
