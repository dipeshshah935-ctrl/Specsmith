from typing import Any, Dict, List, Optional, Set
from app.agents.base import invoke_structured_agent
from app.config import EngineSettings
from app.propagator import DAGChangePropagator
from app.schemas import (
    Actor,
    ClarificationQA,
    GlossaryTerm,
    Priority,
    ProjectBlueprintState,
    Requirement,
    RequirementAnalystOutput,
    ValidationDefect,
)

REQUIREMENTS_SYSTEM_PROMPT = """You are a Principal Requirements Engineer adhering strictly to IEEE 830 / ISO 29148 standards.

Given the product concept, domain constraints, clarification_qa, and optional revision notes:
1. Ubiquitous Language: Define canonical domain nouns in the glossary (min length 2).
2. Actors: Identify distinct actors with deterministic IDs (ACT-01, ACT-02...) and summarize permissions.
3. Atomic Requirements: Decompose product capabilities into testable, unambiguous requirements (REQ-01, REQ-02...).
   - Every requirement must link its actor_id to an existing ACT-* identifier.
   - Acceptance criteria must be quantifiable and verifiable (never use vague adjectives like 'fast' or 'intuitive' without measurable limits).
   - If selective revision notes and stale IDs are provided, regenerate only the stale requirements while preserving untouched requirements.
4. Interactive Clarification Interview & Deep Expansion:
   - On an INITIAL run (when `clarification_completed` is False), emit explicit `assumptions` AND 4 to 6 sharp, domain-specific `clarifying_questions` covering auth/roles, pricing/payments, workflow approvals, cancellation/edge rules, and scale/compliance alongside initial draft actors and requirements.
   - When `clarification_completed` is True (or `clarification_qa` contains user answers or `human_feedback_notes` resolves questions), deeply expand and refine the requirements (typically 6–12 comprehensive IEEE 830 requirements covering Identity/Auth, Core Workflows, Payments/Transactions, Notifications, and Admin/Audit), incorporating every user answer and clearing resolved items from `clarifying_questions`.
"""


def _mock_requirement_analyst(payload: Dict[str, Any]) -> RequirementAnalystOutput:
    """Deterministic mock builder for Requirement Analyst adhering to StrictContractModel."""
    stale_reqs: Set[str] = set(payload.get("stale_requirements") or [])
    stale_actors: Set[str] = set(payload.get("stale_actors") or [])
    feedback: Optional[str] = payload.get("human_feedback_notes")

    glossary = [
        GlossaryTerm(
            term="Order",
            definition="A commercial purchase order placed by a customer containing selected items.",
        ),
        GlossaryTerm(
            term="Workspace",
            definition="A shared collaborative environment for organization members and administrative control.",
        ),
    ]

    existing_actors_raw = payload.get("existing_actors") or []
    if existing_actors_raw:
        actors: List[Actor] = [Actor.model_validate(a) for a in existing_actors_raw]
    else:
        actors = [
            Actor(
                id="ACT-01",
                name="Admin",
                description="Organization administrator with full workspace and policy management privileges.",
                permissions_summary=["manage_workspace", "manage_orders", "view_audit_logs"],
            ),
            Actor(
                id="ACT-02",
                name="Customer",
                description="End-user purchasing services and tracking order statuses.",
                permissions_summary=["create_order", "view_order", "cancel_pending_order"],
            ),
        ]

    if feedback and stale_actors:
        revised_actors: List[Actor] = []
        for actor in actors:
            if actor.id in stale_actors:
                revised_actor = actor.model_copy(deep=True)
                revised_actor.description += f" [Revised: {feedback}]"
                revised_actors.append(revised_actor)
            else:
                revised_actors.append(actor)
        actors = revised_actors

    # Reconstruct from existing requirements if present, or use standard defaults
    existing_raw = payload.get("existing_requirements") or []
    if existing_raw:
        requirements: List[Requirement] = [
            Requirement.model_validate(r) for r in existing_raw
        ]
    else:
        requirements = [
            Requirement(
                id="REQ-01",
                actor_id="ACT-02",
                title="Place Order",
                description="Customer can submit an order with selected line items and shipping details.",
                priority=Priority.MUST_HAVE,
                acceptance_criteria=[
                    "Order is persisted with status PENDING",
                    "Confirmation email is dispatched within 5 seconds",
                ],
            ),
            Requirement(
                id="REQ-02",
                actor_id="ACT-01",
                title="Manage Workspace",
                description="Admin can configure workspace settings and member access permissions.",
                priority=Priority.SHOULD_HAVE,
                acceptance_criteria=[
                    "Workspace configuration changes are audited",
                    "Settings take effect immediately upon saving",
                ],
            ),
        ]

    # Apply selective revision feedback to targeted stale requirements
    if feedback and stale_reqs:
        revised_requirements: List[Requirement] = []
        for req in requirements:
            if req.id in stale_reqs:
                revised_req = req.model_copy(deep=True)
                revised_req.description += f" [Revised: {feedback}]"
                revised_req.acceptance_criteria.append(
                    f"Requirement updated: {feedback} [Revised: {feedback}]"
                )
                revised_requirements.append(revised_req)
            else:
                revised_requirements.append(req)
        requirements = revised_requirements

    clarification_completed = bool(payload.get("clarification_completed", False))
    clarification_qa = payload.get("clarification_qa") or []
    has_qa_answers = any(
        isinstance(item, dict) and item.get("answer") for item in clarification_qa
    )

    if feedback or clarification_completed or has_qa_answers:
        resolved_note = feedback or "Clarification interview answers applied"
        assumptions = [f"Resolved per human feedback: {resolved_note}"]
        clarifying_questions: List[str] = []
    else:
        assumptions = [
            "Single-tenant workspace isolation with role-based access control is assumed unless multi-tenancy is specified.",
            "Standard email notification delivery within 5 seconds is assumed for asynchronous order confirmations.",
        ]
        clarifying_questions = [
            "Should Admin and Customer accounts require hardware MFA or TOTP two-factor authentication?",
            "What payment providers, payout schedules, and currency settlement rules must be supported?",
            "Do bookings or orders require manual host/admin approval before payment capture?",
            "What cancellation window and refund fee tiers apply to late cancellations?",
            "Are there regional data residency (GDPR/SOC2) or audit-log retention requirements?",
        ]

    return RequirementAnalystOutput(
        glossary=glossary,
        actors=actors,
        requirements=requirements,
        assumptions=assumptions,
        clarifying_questions=clarifying_questions,
    )


def run_requirement_analyst(
    state: ProjectBlueprintState,
    blast_radius: Optional[Dict[str, Set[str]]] = None,
    retry_defects: Optional[List[ValidationDefect]] = None,
    settings: Optional[EngineSettings] = None,
) -> ProjectBlueprintState:
    """Execute Agent 1 (Requirement Analyst) with strict Read Contract isolation and selective merging."""
    stale_reqs: Set[str] = set((blast_radius or {}).get("stale_requirements", set()))
    stale_actors: Set[str] = set((blast_radius or {}).get("stale_actors", set()))
    is_selective = bool(stale_reqs or stale_actors)

    # STRICT READ CONTRACT: Extract ONLY allowed fields.
    # Never read features, database_entities, or endpoints.
    user_payload: Dict[str, Any] = {
        "user_initial_prompt": state.user_initial_prompt,
        "human_feedback_notes": state.human_feedback_notes,
        "existing_glossary": [g.model_dump() for g in state.glossary],
        "existing_actors": [a.model_dump() for a in state.actors],
        "existing_requirements": [r.model_dump() for r in state.requirements],
        "existing_assumptions": list(state.assumptions),
        "existing_clarifying_questions": list(state.clarifying_questions),
        "clarification_qa": [qa.model_dump() for qa in state.clarification_qa],
        "clarification_completed": state.clarification_completed,
        "stale_actors": sorted(list(stale_actors)),
        "stale_requirements": sorted(list(stale_reqs)),
        "retry_defects": [
            d.model_dump()
            for d in (retry_defects or [])
            if d.target_agent == "RequirementAnalyst"
        ],
    }

    output: RequirementAnalystOutput = invoke_structured_agent(
        schema_cls=RequirementAnalystOutput,
        system_prompt=REQUIREMENTS_SYSTEM_PROMPT,
        user_payload=user_payload,
        mock_builder=_mock_requirement_analyst,
        settings=settings,
    )

    # Immutable update on cloned state
    new_state = state.model_copy(deep=True)

    if new_state.glossary and is_selective:
        glossary_map = {g.term: g for g in new_state.glossary}
        for g in output.glossary:
            glossary_map[g.term] = g
        new_state.glossary = list(glossary_map.values())
    elif output.glossary:
        new_state.glossary = output.glossary

    if new_state.actors and is_selective:
        stale_actor_ids: Set[str] = {
            a for a in (stale_reqs | stale_actors) if a.startswith("ACT-")
        }
        new_state.actors = DAGChangePropagator.merge_regenerated_slice(
            existing_items=new_state.actors,
            new_items=output.actors,
            stale_ids=stale_actor_ids,
        )
    elif output.actors:
        new_state.actors = output.actors

    # SELECTIVE MERGE: Merge requirements if state already has items and stale_requirements are present
    if new_state.requirements and stale_reqs:
        new_state.requirements = DAGChangePropagator.merge_regenerated_slice(
            existing_items=new_state.requirements,
            new_items=output.requirements,
            stale_ids=stale_reqs,
        )
    else:
        new_state.requirements = output.requirements

    new_state.assumptions = output.assumptions
    new_state.clarifying_questions = output.clarifying_questions
    if not state.clarification_completed:
        new_state.clarification_qa = [
            ClarificationQA(question=q) for q in output.clarifying_questions
        ]

    return new_state

