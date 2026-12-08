import { describe, it, expect } from "vitest";
import { computeClientBlastRadius } from "./blastRadius";
import type { ProjectBlueprintState } from "../types/blueprint";

function buildFixtureState(): ProjectBlueprintState {
  return {
    project_id: "proj-blast-test",
    version: 1,
    current_phase: "GATE_2_REVIEW",
    created_at: "2026-12-08T00:00:00Z",
    user_initial_prompt: "Build an e-commerce platform",
    glossary: [],
    actors: [
      { id: "ACT-01", name: "Customer", description: "Buyer", permissions_summary: ["order:create"] },
      { id: "ACT-02", name: "Admin", description: "Operator", permissions_summary: ["catalog:edit"] },
    ],
    requirements: [
      {
        id: "REQ-01",
        actor_id: "ACT-01",
        title: "Create Order",
        description: "Customer creates an order",
        priority: "MUST_HAVE",
        acceptance_criteria: ["Persisted as PENDING"],
      },
      {
        id: "REQ-02",
        actor_id: "ACT-02",
        title: "Manage Catalog",
        description: "Admin updates products",
        priority: "SHOULD_HAVE",
        acceptance_criteria: ["Catalog updated"],
      },
    ],
    assumptions: [],
    clarifying_questions: [],
    clarification_qa: [],
    clarification_completed: false,
    features: [
      {
        id: "FEAT-01",
        upstream_ids: ["REQ-01"],
        module_name: "Orders",
        name: "Order Checkout",
        description: "Order flow",
        happy_path: ["Submit order"],
        edge_cases: ["Out of stock"],
      },
      {
        id: "FEAT-02",
        upstream_ids: ["REQ-02"],
        module_name: "Catalog",
        name: "Catalog Management",
        description: "Catalog flow",
        happy_path: ["Save item"],
        edge_cases: ["Duplicate SKU"],
      },
    ],
    database_entities: [
      {
        id: "TBL-01",
        upstream_ids: ["FEAT-01"],
        table_name: "orders",
        columns: [
          { name: "id", data_type: "UUID", is_primary_key: true, is_nullable: false, is_unique: true, is_pii: false },
        ],
        relationships: [],
        indexes: ["idx_orders_id"],
      },
      {
        id: "TBL-02",
        upstream_ids: ["FEAT-02"],
        table_name: "order_items",
        columns: [
          { name: "id", data_type: "UUID", is_primary_key: true, is_nullable: false, is_unique: true, is_pii: false },
          { name: "order_id", data_type: "UUID", is_primary_key: false, is_nullable: false, is_unique: false, is_pii: false },
        ],
        relationships: [
          {
            foreign_key_column: "order_id",
            references_entity: "orders",
            references_column: "id",
            on_delete: "CASCADE",
          },
        ],
        indexes: ["idx_order_items_order_id"],
      },
      {
        id: "TBL-03",
        upstream_ids: ["FEAT-02"],
        table_name: "products",
        columns: [
          { name: "id", data_type: "UUID", is_primary_key: true, is_nullable: false, is_unique: true, is_pii: false },
        ],
        relationships: [],
        indexes: ["idx_products_id"],
      },
    ],
    endpoints: [
      {
        id: "EP-01",
        upstream_ids: ["FEAT-01", "TBL-01"],
        http_method: "POST",
        path: "/api/v1/orders",
        summary: "Create order",
        allowed_actor_ids: ["ACT-01"],
        is_idempotent: false,
        request_dto_schema: null,
        response_dto_schema: [],
        error_codes: [400, 401],
      },
      {
        id: "EP-02",
        upstream_ids: ["FEAT-02", "TBL-02"],
        http_method: "GET",
        path: "/api/v1/order-items",
        summary: "List order items",
        allowed_actor_ids: ["ACT-01"],
        is_idempotent: true,
        request_dto_schema: null,
        response_dto_schema: [],
        error_codes: [401],
      },
      {
        id: "EP-03",
        upstream_ids: ["FEAT-02", "TBL-03"],
        http_method: "GET",
        path: "/api/v1/products",
        summary: "List products",
        allowed_actor_ids: ["ACT-02"],
        is_idempotent: true,
        request_dto_schema: null,
        response_dto_schema: [],
        error_codes: [401],
      },
    ],
    validation_reports: [],
    human_approved: false,
    human_feedback_notes: null,
  };
}

describe("computeClientBlastRadius", () => {
  it("propagates ACT-01 -> REQ-01 -> FEAT-01 -> TBL-01 -> transitive FK TBL-02 -> EP-01/EP-02 while isolating unrelated branch", () => {
    const state = buildFixtureState();
    const blast = computeClientBlastRadius(state, new Set(["ACT-01"]));

    expect(Array.from(blast.staleRequirements)).toEqual(["REQ-01"]);
    expect(Array.from(blast.staleFeatures)).toEqual(["FEAT-01"]);
    expect(Array.from(blast.staleTables).sort()).toEqual(["TBL-01", "TBL-02"]);
    expect(Array.from(blast.staleEndpoints).sort()).toEqual(["EP-01", "EP-02"]);

    // Unrelated catalog branch (REQ-02, FEAT-02, TBL-03, EP-03) stays untouched
    expect(blast.allStaleIds.has("REQ-02")).toBe(false);
    expect(blast.allStaleIds.has("FEAT-02")).toBe(false);
    expect(blast.allStaleIds.has("TBL-03")).toBe(false);
    expect(blast.allStaleIds.has("EP-03")).toBe(false);
  });

  it("returns empty sets when modifiedIds is empty", () => {
    const state = buildFixtureState();
    const blast = computeClientBlastRadius(state, new Set());
    expect(blast.allStaleIds.size).toBe(0);
  });
});
