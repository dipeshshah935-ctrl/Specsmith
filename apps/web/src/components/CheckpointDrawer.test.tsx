import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { CheckpointDrawer } from "./CheckpointDrawer";
import type { ProjectBlueprintState } from "../types/blueprint";

afterEach(() => {
  cleanup();
});

function makeState(
  overrides: Partial<ProjectBlueprintState> = {}
): ProjectBlueprintState {
  return {
    project_id: "proj-drawer-1",
    version: 1,
    current_phase: "GATE_1_REVIEW",
    created_at: "2026-12-08T00:00:00Z",
    user_initial_prompt: "Build a desk rental marketplace",
    glossary: [],
    actors: [{ id: "ACT-01", name: "Host", description: "Desk owner", permissions_summary: [] }],
    requirements: [
      {
        id: "REQ-01",
        actor_id: "ACT-01",
        title: "List Desk",
        description: "Host lists desk",
        priority: "MUST_HAVE",
        acceptance_criteria: ["Desk visible"],
      },
    ],
    assumptions: [],
    clarifying_questions: [],
    clarification_qa: [],
    clarification_completed: true,
    features: [
      {
        id: "FEAT-01",
        upstream_ids: ["REQ-01"],
        module_name: "Listings",
        name: "Desk Listing",
        description: "Listing workflow",
        happy_path: ["Publish"],
        edge_cases: [],
      },
    ],
    database_entities: [],
    endpoints: [],
    validation_reports: [
      {
        gate_name: "GATE_1",
        status: "PASSED",
        defects: [],
        traceability_coverage_percent: 100,
      },
    ],
    human_approved: false,
    human_feedback_notes: null,
    ...overrides,
  };
}

describe("CheckpointDrawer", () => {
  it("disables Submit Selective Revision when modifiedIds is empty and calls onApprove on Approve click", () => {
    const onApprove = vi.fn();
    const onSubmitRevision = vi.fn();

    render(
      <CheckpointDrawer
        state={makeState()}
        activeCheckpoint="GATE_1_REVIEW"
        modifiedIds={[]}
        feedbackNotes=""
        onChangeFeedbackNotes={vi.fn()}
        onRemoveModifiedId={vi.fn()}
        onClearModifiedIds={vi.fn()}
        onSubmitRevision={onSubmitRevision}
        onApprove={onApprove}
      />
    );

    const reviseBtn = screen.getByRole("button", {
      name: /Submit Selective Revision \(v2\)/i,
    });
    expect(reviseBtn).toBeDisabled();

    const approveBtn = screen.getByRole("button", {
      name: /Approve Checkpoint & Continue/i,
    });
    expect(approveBtn).toBeEnabled();
    fireEvent.click(approveBtn);
    expect(onApprove).toHaveBeenCalledWith({
      action: "APPROVE",
      force_approve: false,
    });
  });

  it("displays blast-radius preview counts and submits revision when modifiedIds is non-empty", () => {
    const onSubmitRevision = vi.fn();

    render(
      <CheckpointDrawer
        state={makeState()}
        activeCheckpoint="GATE_1_REVIEW"
        modifiedIds={["REQ-01"]}
        feedbackNotes="Add hourly pricing"
        onChangeFeedbackNotes={vi.fn()}
        onRemoveModifiedId={vi.fn()}
        onClearModifiedIds={vi.fn()}
        onSubmitRevision={onSubmitRevision}
        onApprove={vi.fn()}
      />
    );

    expect(screen.getByText(/Blast Radius:/i)).toHaveTextContent(
      "Blast Radius: 1 Requirements, 1 Features, 0 Tables, 0 Endpoints will be selectively regenerated"
    );

    const reviseBtn = screen.getByRole("button", {
      name: /Submit Selective Revision \(v2\)/i,
    });
    expect(reviseBtn).toBeEnabled();
    fireEvent.click(reviseBtn);
    expect(onSubmitRevision).toHaveBeenCalledWith({
      action: "REVISE",
      modified_ids: ["REQ-01"],
      feedback_notes: "Add hourly pricing",
    });
  });

  it("requires force_approve toggle to enable Approve when latest validation gate FAILED", () => {
    const onApprove = vi.fn();
    const failedState = makeState({
      validation_reports: [
        {
          gate_name: "GATE_1",
          status: "FAILED",
          defects: [
            {
              rule_code: "ERR_ORPHAN_REQUIREMENT",
              severity: "BLOCKING",
              target_agent: "ProductArchitect",
              target_item_id: "REQ-01",
              message: "Orphan requirement",
              suggested_fix: "Link REQ-01",
            },
          ],
          traceability_coverage_percent: 0,
        },
      ],
    });

    render(
      <CheckpointDrawer
        state={failedState}
        activeCheckpoint="GATE_1_REVIEW"
        modifiedIds={[]}
        feedbackNotes=""
        onChangeFeedbackNotes={vi.fn()}
        onRemoveModifiedId={vi.fn()}
        onClearModifiedIds={vi.fn()}
        onSubmitRevision={vi.fn()}
        onApprove={onApprove}
      />
    );

    const approveBtn = screen.getByRole("button", {
      name: /Approve Checkpoint & Continue/i,
    });
    expect(approveBtn).toBeDisabled();

    const forceCheckbox = screen.getByRole("checkbox");
    fireEvent.click(forceCheckbox);
    expect(approveBtn).toBeEnabled();

    fireEvent.click(approveBtn);
    expect(onApprove).toHaveBeenCalledWith({
      action: "APPROVE",
      force_approve: true,
    });
  });
});
