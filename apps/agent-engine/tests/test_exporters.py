import csv
import io
import json

import pytest
from fastapi.testclient import TestClient

from app.agents.api_arch import run_api_architect
from app.agents.db_arch import run_database_architect
from app.agents.product_arch import run_product_architect
from app.agents.req_analyst import run_requirement_analyst
from app.exporters import (
    compile_blueprint_markdown,
    compile_openapi_31,
    compile_postgres_ddl,
    compile_rtm_csv,
)
from app.main import app
from app.schemas import ClarificationQA, ProjectBlueprintState


@pytest.fixture
def full_blueprint() -> ProjectBlueprintState:
    state = ProjectBlueprintState(
        project_id="proj-export-01",
        user_initial_prompt="Build a coworking desk rental marketplace",
    )
    state = run_requirement_analyst(state)
    state.clarification_completed = True
    state.clarification_qa = [
        ClarificationQA(question="Require MFA?", answer="Yes, TOTP for hosts.")
    ]
    state = run_product_architect(state)
    state = run_database_architect(state)
    state = run_api_architect(state)
    return state


class TestDeterministicExporters:
    def test_compile_postgres_ddl_emits_tables_pii_fk_and_indexes(
        self, full_blueprint: ProjectBlueprintState
    ):
        ddl = compile_postgres_ddl(full_blueprint)
        assert "CREATE TABLE IF NOT EXISTS orders" in ddl
        assert "CREATE TABLE IF NOT EXISTS order_items" in ddl
        assert "-- PII" in ddl
        assert "FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE" in ddl
        assert "CREATE INDEX IF NOT EXISTS" in ddl

    def test_compile_openapi_31_emits_paths_dtos_examples_and_problem_details(
        self, full_blueprint: ProjectBlueprintState
    ):
        spec = compile_openapi_31(full_blueprint)
        assert spec["openapi"] == "3.1.0"
        assert "ProblemDetails" in spec["components"]["schemas"]
        assert "/api/v1/orders" in spec["paths"]
        post_op = spec["paths"]["/api/v1/orders"]["post"]
        assert post_op["operationId"] == "EP-01"
        assert post_op["x-idempotent"] is True
        assert "requestBody" in post_op
        assert "example" in post_op["requestBody"]["content"]["application/json"]
        assert "200" in post_op["responses"]
        assert "400" in post_op["responses"]

    def test_compile_rtm_csv_traces_actor_to_endpoint(
        self, full_blueprint: ProjectBlueprintState
    ):
        csv_text = compile_rtm_csv(full_blueprint)
        rows = list(csv.reader(io.StringIO(csv_text)))
        assert rows[0] == [
            "Actor_ID",
            "Actor_Name",
            "Req_ID",
            "Req_Priority",
            "Feature_ID",
            "Module",
            "Table_ID",
            "Table_Name",
            "Endpoint_ID",
            "HTTP_Method",
            "Path",
        ]
        assert len(rows) > 1
        assert any("REQ-01" in r and "EP-01" in r for r in rows[1:])

    def test_compile_blueprint_markdown_contains_all_sections(
        self, full_blueprint: ProjectBlueprintState
    ):
        md = compile_blueprint_markdown(full_blueprint)
        assert "# Architecture Blueprint" in md
        assert "## 2. Clarification Interview Q&A" in md
        assert "Yes, TOTP for hosts." in md
        assert "## 6. Database Schema (PostgreSQL 3NF DDL)" in md
        assert "CREATE TABLE IF NOT EXISTS orders" in md
        assert "## 7. REST API Contracts (OpenAPI 3.1)" in md


class TestExportEndpoints:
    def test_export_endpoint_returns_all_formats_and_handles_errors(self):
        client = TestClient(app)

        # 404 for unknown project
        res_404 = client.get("/orchestrator/nonexistent-export/export/sql")
        assert res_404.status_code == 404

        # Start project -> pauses at CLARIFICATION_INTERVIEW (no tables/endpoints yet -> 409)
        res_start = client.post(
            "/orchestrator/start",
            json={"user_initial_prompt": "Build an online bookstore."},
        )
        pid = res_start.json()["project_id"]
        res_409 = client.get(f"/orchestrator/{pid}/export/sql")
        assert res_409.status_code == 409

        # Advance to Gate 2 so DB & API are populated
        client.post(f"/orchestrator/{pid}/resume", json={"action": "SKIP_CLARIFICATIONS"})
        client.post(f"/orchestrator/{pid}/resume", json={"action": "APPROVE"})

        res_sql = client.get(f"/orchestrator/{pid}/export/sql")
        assert res_sql.status_code == 200
        assert "CREATE TABLE IF NOT EXISTS" in res_sql.text

        res_openapi = client.get(f"/orchestrator/{pid}/export/openapi")
        assert res_openapi.status_code == 200
        assert res_openapi.json()["openapi"] == "3.1.0"

        res_rtm = client.get(f"/orchestrator/{pid}/export/rtm")
        assert res_rtm.status_code == 200
        assert "text/csv" in res_rtm.headers["content-type"]
        assert "Actor_ID,Actor_Name,Req_ID" in res_rtm.text

        res_md = client.get(f"/orchestrator/{pid}/export/markdown")
        assert res_md.status_code == 200
        assert "text/markdown" in res_md.headers["content-type"]
        assert "# Architecture Blueprint" in res_md.text
