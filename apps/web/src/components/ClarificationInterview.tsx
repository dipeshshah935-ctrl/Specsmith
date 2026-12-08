import { useEffect, useState } from "react";
import { FastForward, HelpCircle, MessageSquarePlus, Send } from "lucide-react";
import type { ProjectBlueprintState } from "../types/blueprint";

interface ClarificationInterviewProps {
  state: ProjectBlueprintState;
  activeCheckpoint: string | null;
  isRunning?: boolean;
  onSubmitAnswers: (payload: {
    action: "ANSWER_CLARIFICATIONS";
    clarification_answers: Array<{ question: string; answer: string }>;
    feedback_notes?: string;
  }) => void;
  onSkipInterview: (payload: { action: "SKIP_CLARIFICATIONS" }) => void;
}

export function ClarificationInterview({
  state,
  activeCheckpoint,
  isRunning = false,
  onSubmitAnswers,
  onSkipInterview,
}: ClarificationInterviewProps) {
  const isInterviewPhase =
    activeCheckpoint === "CLARIFICATION_INTERVIEW" ||
    state.current_phase === "CLARIFICATION_INTERVIEW";

  const questions =
    state.clarification_qa.length > 0
      ? state.clarification_qa.map((qa) => ({
          question: qa.question,
          answer: qa.answer ?? "",
        }))
      : state.clarifying_questions.map((q) => ({ question: q, answer: "" }));

  const [answers, setAnswers] = useState<string[]>(() =>
    questions.map((q) => q.answer)
  );
  const [extraNotes, setExtraNotes] = useState<string>("");

  useEffect(() => {
    setAnswers(questions.map((q) => q.answer));
  }, [state.project_id, state.version, state.clarification_qa.length, state.clarifying_questions.length]);

  if (!isInterviewPhase) {
    return null;
  }

  const hasAnyInput =
    answers.some((a) => a.trim().length > 0) || extraNotes.trim().length > 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasAnyInput || isRunning) return;

    const formattedAnswers = questions.map((item, idx) => ({
      question: item.question,
      answer: (answers[idx] ?? "").trim(),
    }));

    onSubmitAnswers({
      action: "ANSWER_CLARIFICATIONS",
      clarification_answers: formattedAnswers,
      feedback_notes: extraNotes.trim() || undefined,
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-2xl border border-indigo-500/40 bg-slate-900/90 p-5 shadow-xl space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-indigo-400 animate-pulse" />
            <h3 className="text-base font-semibold text-slate-100">
              Interactive Clarification Interview
            </h3>
          </div>
          <p className="text-xs text-slate-400">
            Answer these targeted architectural questions so RequirementAnalyst can expand your blueprint with full Auth, Core Workflows, Payments, and Admin specs.
          </p>
        </div>

        <button
          type="button"
          disabled={isRunning}
          onClick={() => onSkipInterview({ action: "SKIP_CLARIFICATIONS" })}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40 transition-colors"
        >
          <FastForward className="h-3.5 w-3.5 text-slate-400" />
          Skip Interview &amp; Auto-Design
        </button>
      </div>

      {state.assumptions.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-1.5">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Current Working Assumptions
          </div>
          <ul className="list-disc list-inside space-y-1 text-xs text-slate-300">
            {state.assumptions.map((assumption, idx) => (
              <li key={idx}>{assumption}</li>
            ))}
          </ul>
        </div>
      )}

      {questions.length === 0 ? (
        <p className="text-xs text-slate-400">
          No clarifying questions were raised. You can add extra guidance below or skip straight to Product Architecture.
        </p>
      ) : (
        <div className="grid gap-3.5 md:grid-cols-2">
          {questions.map((item, idx) => (
            <div
              key={`${idx}-${item.question}`}
              className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2"
            >
              <label
                htmlFor={`clarify-q-${idx}`}
                className="flex items-start gap-2 text-xs font-medium text-indigo-200"
              >
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 font-mono text-[11px] font-bold text-indigo-300">
                  {idx + 1}
                </span>
                <span className="leading-relaxed">{item.question}</span>
              </label>
              <textarea
                id={`clarify-q-${idx}`}
                rows={2}
                value={answers[idx] ?? ""}
                onChange={(e) => {
                  const next = [...answers];
                  next[idx] = e.target.value;
                  setAnswers(next);
                }}
                placeholder="Type your answer or requirement constraint..."
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
              />
            </div>
          ))}
        </div>
      )}

      <div className="space-y-1.5">
        <label
          htmlFor="clarify-extra-notes"
          className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
        >
          <MessageSquarePlus className="h-3.5 w-3.5 text-indigo-400" />
          Additional Domain Constraints or Preferences (Optional)
        </label>
        <textarea
          id="clarify-extra-notes"
          rows={2}
          value={extraNotes}
          onChange={(e) => setExtraNotes(e.target.value)}
          placeholder="Any extra SLAs, compliance rules, or integrations..."
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
          <HelpCircle className="h-3.5 w-3.5 text-indigo-400" />
          Submitting answers triggers RequirementAnalyst expansion before Gate 1 Review.
        </span>

        <button
          type="submit"
          disabled={!hasAnyInput || isRunning}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <Send className="h-3.5 w-3.5" />
          Submit Answers &amp; Build Full Blueprint
        </button>
      </div>
    </form>
  );
}
