import csv
import io
import json
from typing import Any, Dict, List

from app.schemas import DTOField, ProjectBlueprintState


def compile_postgres_ddl(state: ProjectBlueprintState) -> str:
    """Deterministically compile DatabaseEntity list into PostgreSQL DDL."""
    blocks: List[str] = []

    for tbl in state.database_entities:
        lines: List[str] = []
        for col in tbl.columns:
            parts = [f"  {col.name} {col.data_type}"]
            if col.is_primary_key:
                parts.append("PRIMARY KEY")
            if not col.is_nullable and not col.is_primary_key:
                parts.append("NOT NULL")
            elif col.is_nullable and not col.is_primary_key:
                parts.append("NULL")
            if col.is_unique and not col.is_primary_key:
                parts.append("UNIQUE")
            line = " ".join(parts)
            if col.is_pii:
                line += " -- PII"
            lines.append(line)

        for rel in tbl.relationships:
            lines.append(
                f"  FOREIGN KEY ({rel.foreign_key_column}) "
                f"REFERENCES {rel.references_entity}({rel.references_column}) "
                f"ON DELETE {rel.on_delete.value}"
            )

        # Preserve inline "-- PII" comments cleanly after commas
        formatted_lines: List[str] = []
        for idx, line in enumerate(lines):
            is_last = idx == len(lines) - 1
            if "-- PII" in line:
                sql_part, comment_part = line.split(" -- PII", 1)
                comma = "" if is_last else ","
                formatted_lines.append(f"{sql_part}{comma} -- PII{comment_part}")
            else:
                comma = "" if is_last else ","
                formatted_lines.append(f"{line}{comma}")

        create_stmt = (
            f"-- {tbl.id}: {tbl.table_name}\n"
            f"CREATE TABLE IF NOT EXISTS {tbl.table_name} (\n"
            + "\n".join(formatted_lines)
            + "\n);"
        )

        index_stmts: List[str] = []
        pk_cols = {c.name for c in tbl.columns if c.is_primary_key}
        for idx_expr in tbl.indexes:
            cleaned = idx_expr.strip()
            if not cleaned or cleaned in pk_cols:
                continue
            safe_name = (
                cleaned.replace(",", "_")
                .replace(" ", "")
                .replace("(", "")
                .replace(")", "")
            )
            index_stmts.append(
                f"CREATE INDEX IF NOT EXISTS idx_{tbl.table_name}_{safe_name} "
                f"ON {tbl.table_name} ({cleaned});"
            )

        if index_stmts:
            blocks.append(f"{create_stmt}\n" + "\n".join(index_stmts))
        else:
            blocks.append(create_stmt)

    return "\n\n".join(blocks)


def _dto_fields_to_json_schema(fields: List[DTOField]) -> Dict[str, Any]:
    properties: Dict[str, Any] = {}
    required: List[str] = []
    for f in fields:
        prop: Dict[str, Any] = {"type": f.field_type}
        if f.description:
            prop["description"] = f.description
        properties[f.name] = prop
        if f.required:
            required.append(f.name)

    schema: Dict[str, Any] = {"type": "object", "properties": properties}
    if required:
        schema["required"] = required
    return schema


def _try_parse_json(raw: str | None) -> Any:
    if not raw or not raw.strip():
        return None
    try:
        return json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None


def compile_openapi_31(state: ProjectBlueprintState) -> Dict[str, Any]:
    """Deterministically compile EndpointSpec list into an OpenAPI 3.1.0 dictionary."""
    paths: Dict[str, Dict[str, Any]] = {}

    for ep in state.endpoints:
        method = ep.http_method.value.lower()
        responses: Dict[str, Any] = {}

        resp_media: Dict[str, Any] = {
            "schema": _dto_fields_to_json_schema(ep.response_dto_schema)
        }
        parsed_resp_example = _try_parse_json(ep.response_example_json)
        if parsed_resp_example is not None:
            resp_media["example"] = parsed_resp_example

        responses["200"] = {
            "description": f"Successful response for {ep.id}",
            "content": {"application/json": resp_media},
        }

        for code in ep.error_codes:
            responses[str(code)] = {
                "description": f"RFC 7807 Problem Details ({code})",
                "content": {
                    "application/problem+json": {
                        "schema": {"$ref": "#/components/schemas/ProblemDetails"}
                    }
                },
            }

        operation: Dict[str, Any] = {
            "operationId": ep.id,
            "summary": ep.summary,
            "x-allowed-actors": list(ep.allowed_actor_ids),
            "x-idempotent": ep.is_idempotent,
            "responses": responses,
        }

        if ep.request_dto_schema:
            req_media: Dict[str, Any] = {
                "schema": _dto_fields_to_json_schema(ep.request_dto_schema)
            }
            parsed_req_example = _try_parse_json(ep.request_example_json)
            if parsed_req_example is not None:
                req_media["example"] = parsed_req_example
            operation["requestBody"] = {
                "required": True,
                "content": {"application/json": req_media},
            }

        paths.setdefault(ep.path, {})[method] = operation

    return {
        "openapi": "3.1.0",
        "info": {
            "title": f"Specsmith Blueprint API ({state.project_id})",
            "version": f"v{state.version}.0.0",
            "description": state.user_initial_prompt,
        },
        "paths": paths,
        "components": {
            "schemas": {
                "ProblemDetails": {
                    "type": "object",
                    "required": ["type", "title", "status", "detail"],
                    "properties": {
                        "type": {"type": "string"},
                        "title": {"type": "string"},
                        "status": {"type": "integer"},
                        "detail": {"type": "string"},
                    },
                }
            }
        },
    }


def compile_rtm_csv(state: ProjectBlueprintState) -> str:
    """Deterministically compile a Requirements Traceability Matrix CSV."""
    output = io.StringIO()
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow([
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
    ])

    actor_map = {a.id: a for a in state.actors}
    feats_by_req: Dict[str, List[Any]] = {}
    for feat in state.features:
        for uid in feat.upstream_ids:
            feats_by_req.setdefault(uid, []).append(feat)

    tables_by_feat: Dict[str, List[Any]] = {}
    for tbl in state.database_entities:
        for uid in tbl.upstream_ids:
            tables_by_feat.setdefault(uid, []).append(tbl)

    eps_by_upstream: Dict[str, List[Any]] = {}
    for ep in state.endpoints:
        for uid in ep.upstream_ids:
            eps_by_upstream.setdefault(uid, []).append(ep)

    for req in state.requirements:
        actor = actor_map.get(req.actor_id)
        actor_name = actor.name if actor else ""
        linked_feats = feats_by_req.get(req.id, [])

        if not linked_feats:
            writer.writerow([
                req.actor_id,
                actor_name,
                req.id,
                req.priority.value,
                "",
                "",
                "",
                "",
                "",
                "",
                "",
            ])
            continue

        for feat in linked_feats:
            linked_tables = tables_by_feat.get(feat.id, [])
            if not linked_tables:
                feat_eps = eps_by_upstream.get(feat.id, [])
                if not feat_eps:
                    writer.writerow([
                        req.actor_id,
                        actor_name,
                        req.id,
                        req.priority.value,
                        feat.id,
                        feat.module_name,
                        "",
                        "",
                        "",
                        "",
                        "",
                    ])
                else:
                    for ep in feat_eps:
                        writer.writerow([
                            req.actor_id,
                            actor_name,
                            req.id,
                            req.priority.value,
                            feat.id,
                            feat.module_name,
                            "",
                            "",
                            ep.id,
                            ep.http_method.value,
                            ep.path,
                        ])
                continue

            for tbl in linked_tables:
                seen_ep_ids = set()
                linked_eps = []
                for ep in eps_by_upstream.get(tbl.id, []) + eps_by_upstream.get(feat.id, []):
                    if ep.id not in seen_ep_ids and (
                        tbl.id in ep.upstream_ids or feat.id in ep.upstream_ids
                    ):
                        seen_ep_ids.add(ep.id)
                        linked_eps.append(ep)

                if not linked_eps:
                    writer.writerow([
                        req.actor_id,
                        actor_name,
                        req.id,
                        req.priority.value,
                        feat.id,
                        feat.module_name,
                        tbl.id,
                        tbl.table_name,
                        "",
                        "",
                        "",
                    ])
                else:
                    for ep in linked_eps:
                        writer.writerow([
                            req.actor_id,
                            actor_name,
                            req.id,
                            req.priority.value,
                            feat.id,
                            feat.module_name,
                            tbl.id,
                            tbl.table_name,
                            ep.id,
                            ep.http_method.value,
                            ep.path,
                        ])

    return output.getvalue()


def compile_blueprint_markdown(state: ProjectBlueprintState) -> str:
    """Deterministically compile a complete, self-contained BLUEPRINT.md specification."""
    lines: List[str] = [
        f"# Architecture Blueprint — `{state.project_id}` (v{state.version})",
        "",
        f"**Phase:** `{state.current_phase.value}`  ",
        f"**Initial Concept:** {state.user_initial_prompt}",
        "",
    ]

    if state.assumptions:
        lines.append("## 1. Working Assumptions")
        for item in state.assumptions:
            lines.append(f"- {item}")
        lines.append("")

    if state.clarification_qa:
        lines.append("## 2. Clarification Interview Q&A")
        for idx, qa in enumerate(state.clarification_qa, start=1):
            lines.append(f"{idx}. **Q:** {qa.question}")
            lines.append(f"   **A:** {qa.answer or '_Unanswered_'}")
        lines.append("")

    lines.append("## 3. Domain Actors & Ubiquitous Language")
    if state.actors:
        for actor in state.actors:
            perms = ", ".join(actor.permissions_summary) or "none"
            lines.append(f"- **`{actor.id}` {actor.name}:** {actor.description} _(Permissions: {perms})_")
    if state.glossary:
        lines.append("")
        lines.append("### Glossary")
        for g in state.glossary:
            lines.append(f"- **{g.term}:** {g.definition}")
    lines.append("")

    lines.append("## 4. IEEE 830 Requirements")
    for req in state.requirements:
        lines.append(f"### `{req.id}` — {req.title} (`{req.priority.value}`, Actor: `{req.actor_id}`)")
        lines.append(req.description)
        lines.append("**Acceptance Criteria:**")
        for ac in req.acceptance_criteria:
            lines.append(f"- {ac}")
        lines.append("")

    lines.append("## 5. Product Features & Finite State Machines (DDD)")
    for feat in state.features:
        up = ", ".join(feat.upstream_ids)
        lines.append(f"### `{feat.id}` — {feat.name} (Module: `{feat.module_name}`, Upstream: `{up}`)")
        lines.append(feat.description)
        lines.append("**Happy Path:**")
        for idx, step in enumerate(feat.happy_path, start=1):
            lines.append(f"{idx}. {step}")
        if feat.edge_cases:
            lines.append("**Edge Cases:**")
            for ec in feat.edge_cases:
                lines.append(f"- {ec}")
        if feat.state_machine:
            lines.append("**State Machine Transitions:**")
            for tr in feat.state_machine:
                guard = f" [guard: {tr.guard_condition}]" if tr.guard_condition else ""
                lines.append(f"- `{tr.from_state}` -> `{tr.to_state}` on `{tr.trigger_action}`{guard}")
        lines.append("")

    lines.append("## 6. Database Schema (PostgreSQL 3NF DDL)")
    lines.append("```sql")
    lines.append(compile_postgres_ddl(state))
    lines.append("```")
    lines.append("")

    lines.append("## 7. REST API Contracts (OpenAPI 3.1)")
    for ep in state.endpoints:
        actors = ", ".join(ep.allowed_actor_ids)
        up = ", ".join(ep.upstream_ids)
        lines.append(f"### `{ep.id}` `{ep.http_method.value} {ep.path}`")
        lines.append(f"{ep.summary}  ")
        lines.append(f"**Allowed Actors:** `{actors}` | **Upstream:** `{up}` | **Idempotent:** `{ep.is_idempotent}`")
        if ep.request_example_json:
            lines.append("**Request Example:**")
            lines.append("```json")
            lines.append(ep.request_example_json)
            lines.append("```")
        if ep.response_example_json:
            lines.append("**Response Example:**")
            lines.append("```json")
            lines.append(ep.response_example_json)
            lines.append("```")
        lines.append("")

    return "\n".join(lines)
