import json
import os
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command
from pydantic import ValidationError

from app.config import EngineSettings
from app.orchestrator import build_orchestrator_graph
from app.schemas import DefectSeverity, ProjectBlueprintState, ValidationStatus

# Capture shell USE_MOCK_LLM before conftest.py's autouse mock_llm_env fixture overrides it.
_SHELL_USE_MOCK_LLM = os.environ.get("USE_MOCK_LLM", "").strip().lower() == "true"
_ENV_FILE = Path(__file__).resolve().parents[1] / ".env"
_REPO_ROOT = Path(__file__).resolve().parents[3]


def _load_live_settings() -> Optional[EngineSettings]:
    """Return EngineSettings(USE_MOCK_LLM=False) if GEMINI_API_KEY is available, else None."""
    if _SHELL_USE_MOCK_LLM:
        return None
    try:
        if _ENV_FILE.exists():
            return EngineSettings(USE_MOCK_LLM=False, _env_file=_ENV_FILE)
        return EngineSettings(USE_MOCK_LLM=False)
    except (ValueError, ValidationError):
        return None


def _compile_sql_ddl(state: ProjectBlueprintState) -> str:
    """Compile DatabaseEntity list into PostgreSQL CREATE TABLE statements."""
    statements: List[str] = []
    for tbl in state.database_entities:
        col_lines: List[str] = []
        for col in tbl.columns:
            parts = [f"  {col.name} {col.data_type}"]
            if col.is_primary_key:
                parts.append("PRIMARY KEY")
            if not col.is_nullable and not col.is_primary_key:
                parts.append("NOT NULL")
            if col.is_unique and not col.is_primary_key:
                parts.append("UNIQUE")
            col_lines.append(" ".join(parts))

        for rel in tbl.relationships:
            col_lines.append(
                f"  FOREIGN KEY ({rel.foreign_key_column}) "
                f"REFERENCES {rel.references_entity}({rel.references_column}) "
                f"ON DELETE {rel.on_delete.value}"
            )

        stmt = f"CREATE TABLE {tbl.table_name} (\n" + ",\n".join(col_lines) + "\n);"
        statements.append(stmt)
    return "\n\n".join(statements)


def _compile_openapi(state: ProjectBlueprintState) -> Dict[str, Any]:
    """Compile EndpointSpec list into an OpenAPI 3.1 paths skeleton."""
    paths: Dict[str, Dict[str, Any]] = {}
    for ep in state.endpoints:
        method = ep.http_method.value.lower()
        op: Dict[str, Any] = {
            "operationId": ep.id,
            "summary": ep.summary,
            "x-allowed-actors": ep.allowed_actor_ids,
            "x-idempotent": ep.is_idempotent,
            "responses": {
                "200": {
                    "description": "Success",
                    "content": {
                        "application/json": {
                            "schema": {
                                "type": "object",
                                "properties": {
                                    f.name: {"type": f.field_type, "description": f.description}
                                    for f in ep.response_dto_schema
                                },
                            }
                        }
                    },
                }
            },
        }
        if ep.request_dto_schema:
            op["requestBody"] = {
                "required": True,
                "content": {
                    "application/json": {
                        "schema": {
                            "type": "object",
                            "properties": {
                                f.name: {"type": f.field_type, "description": f.description}
                                for f in ep.request_dto_schema
                            },
                            "required": [f.name for f in ep.request_dto_schema if f.required],
                        }
                    }
                },
            }
        paths.setdefault(ep.path, {})[method] = op

    return {
        "openapi": "3.1.0",
        "info": {"title": "Specsmith Generated API", "version": f"v{state.version}"},
        "paths": paths,
    }


@pytest.mark.live_llm
def test_live_gemini_full_pipeline(monkeypatch):
    """Run the full cyclic orchestrator with live Gemini and save compiled example blueprint."""
    live_settings = _load_live_settings()
    if live_settings is None or not live_settings.GEMINI_API_KEY:
        pytest.skip("Skipped live_llm test: USE_MOCK_LLM=true or GEMINI_API_KEY is unset.")

    monkeypatch.setenv("USE_MOCK_LLM", "false")
    monkeypatch.setenv("GEMINI_API_KEY", live_settings.GEMINI_API_KEY)
    monkeypatch.setenv("GEMINI_MODEL", live_settings.GEMINI_MODEL)

    graph = build_orchestrator_graph(checkpointer=MemorySaver())
    pid = "live-coworking-01"
    config = {"configurable": {"thread_id": pid}}

    initial_blueprint = ProjectBlueprintState(
        project_id=pid,
        user_initial_prompt="Build an Airbnb for coworking desk rentals",
    )

    try:
        # Phase 1a: Initial RequirementAnalyst -> pauses at CLARIFICATION_INTERVIEW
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

        # Skip clarifications -> ProductArchitect -> Gate 1
        graph.invoke(
            Command(resume={"action": "SKIP_CLARIFICATIONS"}),
            config=config,
        )

        # Approve Checkpoint 1 -> Phase 2: Architecture -> Gate 2
        graph.invoke(
            Command(resume={"action": "APPROVE", "force_approve": False}),
            config=config,
        )

        snapshot = graph.get_state(config)
        validated = ProjectBlueprintState.model_validate(snapshot.values["blueprint"])
    except ValidationError as exc:
        print(f"\n[LIVE LLM SCHEMA ERROR]\n{exc}")
        raise

    assert len(validated.requirements) > 0, "Expected at least 1 Requirement"
    assert len(validated.features) > 0, "Expected at least 1 Feature"
    assert len(validated.database_entities) > 0, "Expected at least 1 DatabaseEntity"
    assert len(validated.endpoints) > 0, "Expected at least 1 EndpointSpec"

    gate_1_reports = [r for r in validated.validation_reports if r.gate_name == "GATE_1"]
    gate_2_reports = [r for r in validated.validation_reports if r.gate_name == "GATE_2"]
    assert gate_1_reports and gate_2_reports

    gate_1 = gate_1_reports[-1]
    gate_2 = gate_2_reports[-1]

    print(
        f"\n[LIVE LLM METRICS] "
        f"REQs={len(validated.requirements)}, FEATs={len(validated.features)}, "
        f"TBLs={len(validated.database_entities)}, EPs={len(validated.endpoints)}"
    )
    print(
        f"[LIVE LLM COVERAGE] "
        f"Gate 1={gate_1.traceability_coverage_percent:.1f}% ({gate_1.status.value}), "
        f"Gate 2={gate_2.traceability_coverage_percent:.1f}% ({gate_2.status.value})"
    )

    for report in (gate_1, gate_2):
        blocking = [d for d in report.defects if d.severity == DefectSeverity.BLOCKING]
        if blocking:
            print(f"\n[LIVE LLM {report.gate_name} BLOCKING DEFECTS ({len(blocking)})]")
            for defect in blocking:
                print(
                    f"  - [{defect.rule_code}] {defect.target_agent} "
                    f"({defect.target_item_id}): {defect.message}"
                )

    assert gate_1.traceability_coverage_percent > 0.0
    assert gate_2.traceability_coverage_percent > 0.0
    assert gate_1.status in (ValidationStatus.PASSED, ValidationStatus.WARNINGS)
    assert gate_2.status in (ValidationStatus.PASSED, ValidationStatus.WARNINGS)

    example_path = _REPO_ROOT / "examples" / "deskspace_blueprint.json"
    example_path.parent.mkdir(parents=True, exist_ok=True)
    artifact_bundle = {
        "blueprint": validated.model_dump(mode="json"),
        "compiled_sql": _compile_sql_ddl(validated),
        "compiled_openapi": _compile_openapi(validated),
    }
    example_path.write_text(json.dumps(artifact_bundle, indent=2), encoding="utf-8")
