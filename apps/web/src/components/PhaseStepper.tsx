import { Activity, CheckCircle2, CircleDot, PauseCircle } from "lucide-react";
import type { ProjectPhase } from "../types/blueprint";

interface PhaseStepperProps {
  currentPhase: ProjectPhase | string;
  version: number;
  activeCheckpoint: string | null;
  isRunning?: boolean;
  liveNode?: string | null;
}

const STAGES: { key: ProjectPhase; label: string }[] = [
  { key: "CLARIFICATION_INTERVIEW", label: "Clarify Idea" },
  { key: "DISCOVERY", label: "Discovery" },
  { key: "GATE_1_REVIEW", label: "Gate 1 Review" },
  { key: "ARCHITECTURE", label: "Architecture" },
  { key: "GATE_2_REVIEW", label: "Gate 2 Review" },
  { key: "COMPLETED", label: "Completed" },
];

export function PhaseStepper({
  currentPhase,
  version,
  activeCheckpoint,
  isRunning = false,
  liveNode = null,
}: PhaseStepperProps) {
  const currentIdx = Math.max(
    0,
    STAGES.findIndex((s) => s.key === currentPhase)
  );

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center rounded-md bg-indigo-500/15 px-2.5 py-1 text-xs font-semibold text-indigo-300 ring-1 ring-inset ring-indigo-500/30">
            v{version}
          </span>

          {activeCheckpoint ? (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-300 ring-1 ring-inset ring-amber-500/30">
              <PauseCircle className="h-3.5 w-3.5" />
              Checkpoint: {activeCheckpoint}
            </span>
          ) : currentPhase === "COMPLETED" ? (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-300 ring-1 ring-inset ring-emerald-500/30">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Approved &amp; Completed
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-300">
              Phase: {currentPhase}
            </span>
          )}
        </div>

        {isRunning && (
          <div className="inline-flex items-center gap-2 rounded-full bg-cyan-500/15 px-3 py-1 text-xs font-medium text-cyan-300 ring-1 ring-inset ring-cyan-500/30">
            <Activity className="h-3.5 w-3.5 animate-pulse" />
            <span>
              Running: {liveNode ? liveNode : "orchestrator"}...
            </span>
          </div>
        )}
      </div>

      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {STAGES.map((stage, idx) => {
          const isCompleted =
            currentPhase === "COMPLETED" ? true : idx < currentIdx;
          const isCurrent =
            currentPhase !== "COMPLETED" && idx === currentIdx;

          return (
            <li
              key={stage.key}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                isCompleted
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : isCurrent
                    ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200"
                    : "border-slate-800 bg-slate-950/50 text-slate-500"
              }`}
            >
              {isCompleted ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              ) : isCurrent ? (
                <CircleDot className="h-4 w-4 shrink-0 text-indigo-400" />
              ) : (
                <span className="h-2 w-2 shrink-0 rounded-full bg-slate-700 mx-1" />
              )}
              <span className="truncate">{stage.label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
