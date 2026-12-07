import pytest
from pydantic import ValidationError
from typing import Set

from app.config import EngineSettings
from app.schemas import (
    DefectSeverity,
    ProjectBlueprintState,
    ValidationStatus,
)
from app.propagator import DAGChangePropagator
from app.agents.req_analyst import run_requirement_analyst
from app.agents.product_arch import run_product_architect
from app.agents.db_arch import run_database_architect
from app.agents.api_arch import run_api_architect
from app.agents.validator_critic import run_validation_gate


class TestEngineSettings:
    def test_settings_rejects_missing_api_key_when_mock_disabled(self):
        """EngineSettings(USE_MOCK_LLM=False, GEMINI_API_KEY=None) must raise ValueError/ValidationError."""
        with pytest.raises((ValueError, ValidationError)):
            EngineSettings(USE_MOCK_LLM=False, GEMINI_API_KEY=None)


class TestAgentPipelines:
    def test_discovery_pipeline_passes_gate_1(self):
        """Verify Discovery pipeline: run_requirement_analyst -> run_product_architect -> run_validation_gate GATE_1."""
        state = ProjectBlueprintState(
            project_id="proj-discovery-01",
            user_initial_prompt="Build a cloud-based project management SaaS platform.",
        )
        state = run_requirement_analyst(state)
        assert len(state.glossary) >= 2
        assert len(state.actors) >= 2
        assert len(state.requirements) >= 2

        state = run_product_architect(state)
        assert len(state.features) >= 2

        state = run_validation_gate(state, gate_name="GATE_1")
        assert len(state.validation_reports) == 1
        report = state.validation_reports[0]
        assert report.gate_name == "GATE_1"
        assert report.status == ValidationStatus.PASSED
        assert report.traceability_coverage_percent == 100.0
        assert len([d for d in report.defects if d.severity == DefectSeverity.BLOCKING]) == 0

    def test_architecture_pipeline_passes_gate_2(self):
        """Verify Architecture pipeline: run_database_architect -> run_api_architect -> run_validation_gate GATE_2."""
        state = ProjectBlueprintState(
            project_id="proj-arch-01",
            user_initial_prompt="Build an enterprise e-commerce checkout platform.",
        )
        state = run_requirement_analyst(state)
        state = run_product_architect(state)
        state = run_database_architect(state)
        assert len(state.database_entities) >= 2

        state = run_api_architect(state)
        assert len(state.endpoints) >= 4

        state = run_validation_gate(state, gate_name="GATE_2")
        assert len(state.validation_reports) == 1
        report = state.validation_reports[0]
        assert report.gate_name == "GATE_2"
        assert report.status == ValidationStatus.PASSED
        assert report.traceability_coverage_percent == 100.0
        assert len([d for d in report.defects if d.severity == DefectSeverity.BLOCKING]) == 0


class TestValidationCriticShortCircuit:
    def test_gate_1_short_circuits_on_blocking_static_defect(self, monkeypatch):
        """Verify Gate 1 short-circuits and never calls Tier 2 LLM when a static BLOCKING defect exists."""
        state = ProjectBlueprintState(
            project_id="proj-sc-01",
            user_initial_prompt="Build a billing system.",
        )
        state = run_requirement_analyst(state)
        state = run_product_architect(state)

        # Inject a blocking defect: invalid actor reference on REQ-01
        state.requirements[0].actor_id = "ACT-99"

        def _raise_on_tier_2(*args, **kwargs):
            raise AssertionError("Tier 2 LLM critic should NOT be called when blocking defects exist!")

        import app.agents.validator_critic as vc_module
        monkeypatch.setattr(vc_module, "invoke_structured_agent", _raise_on_tier_2)

        state = run_validation_gate(state, gate_name="GATE_1")
        assert len(state.validation_reports) == 1
        report = state.validation_reports[0]
        assert report.status == ValidationStatus.FAILED
        blocking_defects = [d for d in report.defects if d.severity == DefectSeverity.BLOCKING]
        assert len(blocking_defects) > 0
        assert any(d.rule_code == "ERR_DANGLING_ACTOR" for d in blocking_defects)

    def test_gate_2_short_circuits_on_blocking_static_defect(self, monkeypatch):
        """Verify Gate 2 short-circuits and never calls Tier 2 LLM when a static BLOCKING defect exists."""
        state = ProjectBlueprintState(
            project_id="proj-sc-02",
            user_initial_prompt="Build an inventory system.",
        )
        state = run_requirement_analyst(state)
        state = run_product_architect(state)
        state = run_database_architect(state)
        state = run_api_architect(state)

        # Inject a blocking defect: remove primary key from TBL-01
        for col in state.database_entities[0].columns:
            col.is_primary_key = False

        def _raise_on_tier_2(*args, **kwargs):
            raise AssertionError("Tier 2 LLM critic should NOT be called when blocking defects exist!")

        import app.agents.validator_critic as vc_module
        monkeypatch.setattr(vc_module, "invoke_structured_agent", _raise_on_tier_2)

        state = run_validation_gate(state, gate_name="GATE_2")
        assert len(state.validation_reports) == 1
        report = state.validation_reports[0]
        assert report.status == ValidationStatus.FAILED
        blocking_defects = [d for d in report.defects if d.severity == DefectSeverity.BLOCKING]
        assert any(d.rule_code == "ERR_MISSING_PRIMARY_KEY" for d in blocking_defects)


class TestSelectiveRegeneration:
    def test_selective_regeneration_across_all_4_agents(self):
        """Modify REQ-01 via create_next_version_snapshot, re-run all 4 agents with blast_radius,

        and verify REQ-01/FEAT-01/TBL-01/EP-01 reflect the revision while REQ-02 and FEAT-02 are preserved.
        """
        # 1. Initial generation of complete blueprint (v1)
        v1_state = ProjectBlueprintState(
            project_id="proj-selective-01",
            user_initial_prompt="Build a SaaS platform.",
        )
        v1_state = run_requirement_analyst(v1_state)
        v1_state = run_product_architect(v1_state)
        v1_state = run_database_architect(v1_state)
        v1_state = run_api_architect(v1_state)

        req02_original_desc = next(r.description for r in v1_state.requirements if r.id == "REQ-02")
        feat02_original_desc = next(f.description for f in v1_state.features if f.id == "FEAT-02")

        # 2. Create version snapshot (v2) modifying REQ-01
        modified_ids: Set[str] = {"REQ-01"}
        human_notes = "Add express checkout and fraud verification"
        v2_state, blast = DAGChangePropagator.create_next_version_snapshot(
            v1_state, modified_ids=modified_ids, human_notes=human_notes
        )

        assert v2_state.version == 2
        assert "REQ-01" in blast["stale_requirements"]
        assert "FEAT-01" in blast["stale_features"]
        assert "TBL-01" in blast["stale_tables"]
        assert len(blast["stale_endpoints"]) > 0

        # 3. Re-run all 4 domain agents with selective blast radius
        v2_state = run_requirement_analyst(v2_state, blast_radius=blast)
        v2_state = run_product_architect(v2_state, blast_radius=blast)
        v2_state = run_database_architect(v2_state, blast_radius=blast)
        v2_state = run_api_architect(v2_state, blast_radius=blast)

        # 4. Verify REQ-01 was revised, REQ-02 was preserved untouched
        req01 = next(r for r in v2_state.requirements if r.id == "REQ-01")
        req02 = next(r for r in v2_state.requirements if r.id == "REQ-02")
        assert f"[Revised: {human_notes}]" in req01.description
        assert req02.description == req02_original_desc

        # 5. Verify FEAT-01 was revised, FEAT-02 was preserved untouched
        feat01 = next(f for f in v2_state.features if f.id == "FEAT-01")
        feat02 = next(f for f in v2_state.features if f.id == "FEAT-02")
        assert f"[Revised: {human_notes}]" in feat01.description
        assert feat02.description == feat02_original_desc

        # 6. Verify TBL-01 reflects revision (has revised_notes column)
        tbl01 = next(t for t in v2_state.database_entities if t.id == "TBL-01")
        assert any(c.name == "revised_notes" for c in tbl01.columns)

        # 7. Verify stale endpoints reflect revision
        revised_eps = [e for e in v2_state.endpoints if f"[Revised: {human_notes}]" in e.summary]
        assert len(revised_eps) > 0
        assert any(e.id == "EP-01" for e in revised_eps)


class TestPreFrontendHardening:
    def test_req_analyst_preserves_untouched_actors_and_glossary_on_selective_revision(self, monkeypatch):
        """Selective revision merges actors via DAGChangePropagator and glossary by term name."""
        from app.schemas import Actor, GlossaryTerm, Priority, Requirement, RequirementAnalystOutput
        import app.agents.req_analyst as req_module

        state = ProjectBlueprintState(
            project_id="proj-merge-01",
            user_initial_prompt="Build a multi-tenant platform.",
            glossary=[
                GlossaryTerm(term="Workspace", definition="Original workspace definition."),
                GlossaryTerm(term="Invoice", definition="Preserved billing record."),
            ],
            actors=[
                Actor(id="ACT-01", name="Admin", description="Original Admin"),
                Actor(id="ACT-03", name="Auditor", description="Preserved Auditor"),
            ],
            requirements=[
                Requirement(
                    id="REQ-01",
                    actor_id="ACT-01",
                    title="Old Req",
                    description="Old description",
                    priority=Priority.MUST_HAVE,
                    acceptance_criteria=["Old AC"],
                )
            ],
        )

        # Simulated LLM output omits ACT-03 and Invoice, updates Workspace, adds Ledger
        mock_output = RequirementAnalystOutput(
            glossary=[
                GlossaryTerm(term="Workspace", definition="Updated workspace definition."),
                GlossaryTerm(term="Ledger", definition="New financial ledger."),
            ],
            actors=[
                Actor(id="ACT-01", name="Admin", description="Updated Admin"),
                Actor(id="ACT-02", name="Member", description="New Member"),
            ],
            requirements=[
                Requirement(
                    id="REQ-01",
                    actor_id="ACT-01",
                    title="Updated Req",
                    description="Updated description",
                    priority=Priority.MUST_HAVE,
                    acceptance_criteria=["Updated AC"],
                )
            ],
            assumptions=["Resolved assumption"],
            clarifying_questions=[],
        )

        monkeypatch.setattr(req_module, "invoke_structured_agent", lambda **kwargs: mock_output)

        updated = run_requirement_analyst(
            state,
            blast_radius={"stale_requirements": {"REQ-01", "ACT-01"}},
        )

        actor_map = {a.id: a for a in updated.actors}
        assert set(actor_map.keys()) == {"ACT-01", "ACT-02", "ACT-03"}
        assert actor_map["ACT-01"].description == "Updated Admin"
        assert actor_map["ACT-03"].description == "Preserved Auditor"

        glossary_map = {g.term: g for g in updated.glossary}
        assert set(glossary_map.keys()) == {"Workspace", "Invoice", "Ledger"}
        assert glossary_map["Workspace"].definition == "Updated workspace definition."
        assert glossary_map["Invoice"].definition == "Preserved billing record."

    def test_clarification_loop_emits_and_resolves_questions(self):
        """Initial run emits assumptions and clarifying_questions; human_feedback_notes resolves them."""
        state = ProjectBlueprintState(
            project_id="proj-clarify-01",
            user_initial_prompt="Build an e-commerce app.",
        )
        v1 = run_requirement_analyst(state)
        assert len(v1.assumptions) >= 1
        assert len(v1.clarifying_questions) >= 2

        v1.human_feedback_notes = "Use Stripe for payments and enforce TOTP MFA."
        v2 = run_requirement_analyst(v1, blast_radius={"stale_requirements": {"REQ-01"}})
        assert v2.clarifying_questions == []
        assert any("Stripe" in a for a in v2.assumptions)

    def test_base_backoff_on_429_and_validation_retry(self, monkeypatch):
        """Verify 429/503 exponential backoff + jitter and 1 self-healing ValidationError/None retry."""
        from app.agents.base import invoke_structured_agent
        from app.schemas import RequirementAnalystOutput
        import app.agents.base as base_module

        sleep_calls = []
        monkeypatch.setattr(base_module.time, "sleep", lambda d: sleep_calls.append(d))

        attempts = {"count": 0}

        class FakeStructuredLLM:
            def invoke(self, messages):
                attempts["count"] += 1
                if attempts["count"] == 1:
                    raise RuntimeError("429 ResourceExhausted: rate limit exceeded")
                if attempts["count"] == 2:
                    raise RuntimeError("503 Service Unavailable")
                if attempts["count"] == 3:
                    return None  # triggers 1 self-healing retry
                return RequirementAnalystOutput(assumptions=["ok"])

        class FakeChatModel:
            def __init__(self, **kwargs):
                pass

            def with_structured_output(self, schema_cls):
                return FakeStructuredLLM()

        monkeypatch.setattr(base_module, "ChatGoogleGenerativeAI", FakeChatModel)

        live_settings = EngineSettings(USE_MOCK_LLM=False, GEMINI_API_KEY="fake-key")
        res = invoke_structured_agent(
            schema_cls=RequirementAnalystOutput,
            system_prompt="test",
            user_payload={"k": "v"},
            mock_builder=lambda p: RequirementAnalystOutput(),
            settings=live_settings,
        )
        assert res.assumptions == ["ok"]
        assert attempts["count"] == 4
        assert len(sleep_calls) == 2
        assert 1.0 <= sleep_calls[0] <= 1.5
        assert 2.0 <= sleep_calls[1] <= 2.5

    def test_orchestrator_nodes_consume_blast_radius_keys(self):
        """Each agent node clears its own consumed key from blast_radius after running."""
        from app.orchestrator import (
            requirement_analyst_node,
            product_architect_node,
            database_architect_node,
            api_architect_node,
        )

        bp = ProjectBlueprintState(
            project_id="proj-orch-blast",
            user_initial_prompt="Build a SaaS platform.",
        )
        bp = run_requirement_analyst(bp)
        bp = run_product_architect(bp)
        bp = run_database_architect(bp)
        bp = run_api_architect(bp)

        graph_state = {
            "blueprint": bp.model_dump(mode="json"),
            "gate_1_retries": 0,
            "gate_2_retries": 0,
            "blast_radius": {
                "stale_requirements": ["REQ-01"],
                "stale_features": ["FEAT-01"],
                "stale_tables": ["TBL-01"],
                "stale_endpoints": ["EP-01"],
            },
            "version_history": [],
        }

        out1 = requirement_analyst_node(graph_state)
        assert "stale_requirements" not in out1["blast_radius"]
        assert "stale_features" in out1["blast_radius"]

        graph_state.update(out1)
        out2 = product_architect_node(graph_state)
        assert "stale_features" not in out2["blast_radius"]
        assert "stale_tables" in out2["blast_radius"]

        graph_state.update(out2)
        out3 = database_architect_node(graph_state)
        assert "stale_tables" not in out3["blast_radius"]
        assert "stale_endpoints" in out3["blast_radius"]

        graph_state.update(out3)
        out4 = api_architect_node(graph_state)
        assert out4["blast_radius"] is None


