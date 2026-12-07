import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  HelpCircle,
  RotateCcw,
  X,
} from "lucide-react";
import type { ProjectBlueprintState } from "../types/blueprint";
import { computeClientBlastRadius } from "../utils/blastRadius";

interface CheckpointDrawerProps {
  state: ProjectBlueprintState;
  activeCheckpoint: string | null;
  modifiedIds: string[];
  feedbackNotes: string;
  isRunning?: boolean;
  onChangeFeedbackNotes: (notes: string) => void;
  onRemoveModifiedId: (id: string) => void;
  onClearModifiedIds: () => void;
  onSubmitRevision: (payload: {
    action: "REVISE";
    modified_ids: string[];
    feedback_notes: string;
  }) => void;
  onApprove: (payload: { action: "APPROVE"; force_approve: boolean }) => void;
}

export function CheckpointDrawer({
  state,
  activeCheckpoint,
  modifiedIds,
  feedbackNotes,
  isRunning = false,
  onChangeFeedbackNotes,
  onRemoveModifiedId,
  onClearModifiedIds,
  onSubmitRevision,
  onApprove,
}: CheckpointDrawerProps) {
  const [forceApprove, setForceApprove] = useState(false);

  const checkpointName =
    activeCheckpoint === "GATE_1_REVIEW" || activeCheckpoint === "GATE_2_REVIEW"
      ? activeCheckpoint
      : state.current_phase === "GATE_1_REVIEW" ||
          state.current_phase === "GATE_2_REVIEW"
        ? state.current_phase
        : null;

  const blast = useMemo(
    () => computeClientBlastRadius(state, new Set(modifiedIds)),
    [state, modifiedIds]
  );

  if (!checkpointName) {
    return null;
  }

  const latestReport =
    state.validation_reports.length > 0
      ? state.validation_reports[state.validation_reports.length - 1]
      : null;
  const gateFailed = latestReport?.status === "FAILED";
  const nextVersion = state.version + 1;

  return (
    <div className="rounded-xl border border-amber-500/40 bg-slate-900/90 p-5 shadow-xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-amber-400 animate-pulse" />
            <h3 className="text-sm font-semibold text-slate-100">
              Human Review Checkpoint: {checkpointName}
            </h3>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Approve to advance, or select artifacts above to trigger selective regeneration (v{nextVersion}).
          </p>
        </div>

        <div className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/30 bg-indigo-950/30 px-3 py-1.5 text-xs text-indigo-200">
          <GitBranch className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
          <span>
            Blast Radius: <strong>{blast.staleRequirements.size}</strong> Requirements,{" "}
            <strong>{blast.staleFeatures.size}</strong> Features,{" "}
            <strong>{blast.staleTables.size}</strong> Tables,{" "}
            <strong>{blast.staleEndpoints.size}</strong> Endpoints will be selectively regenerated
          </span>
        </div>
      </div>

      {checkpointName === "GATE_1_REVIEW" &&
        state.clarifying_questions.length > 0 && (
          <div className="flex items-start gap-2.5 rounded-lg border border-indigo-500/30 bg-indigo-950/25 p-3 text-xs text-indigo-200">
            <HelpCircle className="h-4 w-4 text-indigo-400 shrink-0 mt-0.5" />
            <span>
              <strong>Clarifying Questions Pending:</strong> You can select{" "}
              <code className="font-mono text-indigo-300">REQ-*</code> items in the tabs
              and answer the clarifying questions in the feedback notes below before submitting a revision.
            </span>
          </div>
        )}

      {/* Selected modified IDs chips */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-300">
            Selected Artifacts for Revision ({modifiedIds.length})
          </span>
          {modifiedIds.length > 0 && (
            <button
              type="button"
              onClick={onClearModifiedIds}
              className="text-[11px] text-slate-400 hover:text-slate-200 underline"
            >
              Clear selection
            </button>
          )}
        </div>

        {modifiedIds.length === 0 ? (
          <p className="text-xs text-slate-500 italic">
            No items selected. Use &ldquo;Select for Revision&rdquo; checkboxes on any ACT-*, REQ-*, FEAT-*, TBL-*, or EP-* card.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {modifiedIds.map((id) => (
              <span
                key={id}
                className="inline-flex items-center gap-1 rounded-md bg-indigo-500/20 px-2 py-1 font-mono text-xs font-medium text-indigo-200 ring-1 ring-inset ring-indigo-500/40"
              >
                {id}
                <button
                  type="button"
                  onClick={() => onRemoveModifiedId(id)}
                  aria-label={`Remove ${id}`}
                  className="text-indigo-300 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Feedback notes */}
      <div className="space-y-1.5">
        <label
          htmlFor="checkpoint-feedback-notes"
          className="block text-xs font-medium text-slate-300"
        >
          Revision Feedback &amp; Clarification Answers
        </label>
        <textarea
          id="checkpoint-feedback-notes"
          rows={3}
          value={feedbackNotes}
          onChange={(e) => onChangeFeedbackNotes(e.target.value)}
          placeholder="Describe requested changes or answer clarifying questions..."
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
        />
      </div>

      {gateFailed && (
        <label className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-950/25 p-3 text-xs text-rose-200 cursor-pointer">
          <input
            type="checkbox"
            checked={forceApprove}
            onChange={(e) => setForceApprove(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 rounded border-rose-500/60 bg-slate-950 text-rose-500 focus:ring-rose-500"
          />
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
            <span>
              <strong>Force Approve (Override Blocking Defects):</strong> Validation gate reported FAILED. Check this to approve anyway.
            </span>
          </span>
        </label>
      )}

      {/* Action buttons */}
      <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
        <button
          type="button"
          disabled={modifiedIds.length === 0 || isRunning}
          onClick={() =>
            onSubmitRevision({
              action: "REVISE",
              modified_ids: modifiedIds,
              feedback_notes: feedbackNotes,
            })
          }
          className="inline-flex items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Submit Selective Revision (v{nextVersion})
        </button>

        <button
          type="button"
          disabled={isRunning || (gateFailed && !forceApprove)}
          onClick={() =>
            onApprove({
              action: "APPROVE",
              force_approve: forceApprove,
            })
          }
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          Approve Checkpoint &amp; Continue
        </button>
      </div>
    </div>
  );
}
