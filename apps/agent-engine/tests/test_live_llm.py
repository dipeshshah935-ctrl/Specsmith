import os
from pathlib import Path
from typing import Optional

import pytest
from pydantic import ValidationError

from app.agents.api_arch import run_api_architect
from app.agents.db_arch import run_database_architect
from app.agents.product_arch import run_product_architect
from app.agents.req_analyst import run_requirement_analyst
from app.agents.validator_critic import run_validation_gate
from app.config import EngineSettings
from app.schemas import DefectSeverity, ProjectBlueprintState

# Capture shell USE_MOCK_LLM before conftest.py's autouse mock_llm_env fixture overrides it.
_SHELL_USE_MOCK_LLM = os.environ.get("USE_MOCK_LLM", "").strip().lower() == "true"
_ENV_FILE = Path(__file__).resolve().parents[1] / ".env"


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


@pytest.mark.live_llm
def test_live_gemini_full_pipeline():
    """Run the full real Gemini pipeline on a realistic prompt and inspect schema/traceability/defects."""
    live_settings = _load_live_settings()
    if live_settings is None or not live_settings.GEMINI_API_KEY:
        pytest.skip("Skipped live_llm test: USE_MOCK_LLM=true or GEMINI_API_KEY is unset.")

    state = ProjectBlueprintState(
        project_id="live-coworking-01",
        user_initial_prompt="Build an Airbnb for coworking desk rentals",
    )

    try:
        # Phase 1: Discovery
        state = run_requirement_analyst(state, settings=live_settings)
        state = run_product_architect(state, settings=live_settings)
        state = run_validation_gate(state, gate_name="GATE_1", settings=live_settings)

        # Phase 2: Architecture
        state = run_database_architect(state, settings=live_settings)
        state = run_api_architect(state, settings=live_settings)
        state = run_validation_gate(state, gate_name="GATE_2", settings=live_settings)

        # Re-validate full state against StrictContractModel regexes & constraints
        validated = ProjectBlueprintState.model_validate(state.model_dump())
    except ValidationError as exc:
        print(f"\n[LIVE LLM SCHEMA ERROR]\n{exc}")
        raise

    assert len(validated.requirements) > 0, "Expected at least 1 Requirement"
    assert len(validated.features) > 0, "Expected at least 1 Feature"
    assert len(validated.database_entities) > 0, "Expected at least 1 DatabaseEntity"
    assert len(validated.endpoints) > 0, "Expected at least 1 EndpointSpec"

    gate_1 = next(r for r in validated.validation_reports if r.gate_name == "GATE_1")
    gate_2 = next(r for r in validated.validation_reports if r.gate_name == "GATE_2")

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
    print(
        f"[LIVE LLM CLARIFICATION] "
        f"assumptions={len(validated.assumptions)}, "
        f"clarifying_questions={len(validated.clarifying_questions)}"
    )

    for report in (gate_1, gate_2):
        blocking = [d for d in report.defects if d.severity == DefectSeverity.BLOCKING]
        if blocking:
            print(f"\n[LIVE LLM {report.gate_name} BLOCKING DEFECTS ({len(blocking)})]")
            for defect in blocking:
                print(
                    f"  - [{defect.rule_code}] {defect.target_agent} "
                    f"({defect.target_item_id}): {defect.message} | Fix: {defect.suggested_fix}"
                )

    assert gate_1.traceability_coverage_percent > 0.0
    assert gate_2.traceability_coverage_percent > 0.0
