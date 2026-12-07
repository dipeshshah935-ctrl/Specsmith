import { useState } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ShieldAlert,
} from "lucide-react";
import type { ValidationReport, ValidationStatus } from "../types/blueprint";

interface ValidationBannerProps {
  reports: ValidationReport[];
}

function getStatusStyles(status: ValidationStatus) {
  switch (status) {
    case "PASSED":
      return {
        container: "border-emerald-500/30 bg-emerald-950/20",
        badge: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
        bar: "bg-emerald-500",
        icon: <CheckCircle2 className="h-4 w-4 text-emerald-400" />,
      };
    case "WARNINGS":
      return {
        container: "border-amber-500/30 bg-amber-950/20",
        badge: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
        bar: "bg-amber-500",
        icon: <AlertTriangle className="h-4 w-4 text-amber-400" />,
      };
    case "FAILED":
      return {
        container: "border-rose-500/40 bg-rose-950/25",
        badge: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
        bar: "bg-rose-500",
        icon: <AlertOctagon className="h-4 w-4 text-rose-400" />,
      };
  }
}

export function ValidationBanner({ reports }: ValidationBannerProps) {
  const [expanded, setExpanded] = useState(true);

  if (!reports || reports.length === 0) {
    return null;
  }

  const latest = reports[reports.length - 1];
  const styles = getStatusStyles(latest.status);
  const coverage = Math.min(
    100,
    Math.max(0, Math.round(latest.traceability_coverage_percent))
  );

  return (
    <div className={`rounded-xl border p-4 ${styles.container}`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          {styles.icon}
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-slate-100">
                Validation Gate: {latest.gate_name}
              </span>
              <span
                className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${styles.badge}`}
              >
                {latest.status}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              {latest.defects.length === 0
                ? "All static & semantic rules passed."
                : `${latest.defects.length} defect(s) reported`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-4 min-w-[220px]">
          <div className="flex-1">
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="text-slate-400">Traceability Coverage</span>
              <span className="font-semibold text-slate-200">{coverage}%</span>
            </div>
            <div className="h-2 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full transition-all ${styles.bar}`}
                style={{ width: `${coverage}%` }}
              />
            </div>
          </div>

          {latest.defects.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              {expanded ? (
                <>
                  Hide <ChevronUp className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  Details <ChevronDown className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {expanded && latest.defects.length > 0 && (
        <div className="mt-4 grid gap-2.5">
          {latest.defects.map((defect, index) => {
            const isBlocking = defect.severity === "BLOCKING";
            return (
              <div
                key={`${defect.rule_code}-${defect.target_item_id ?? index}-${index}`}
                className={`rounded-lg border p-3 text-xs ${
                  isBlocking
                    ? "border-rose-500/30 bg-rose-950/30"
                    : "border-amber-500/30 bg-amber-950/20"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 mb-1.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold ${
                      isBlocking
                        ? "bg-rose-500/20 text-rose-300"
                        : "bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    <ShieldAlert className="h-3 w-3" />
                    {defect.severity}
                  </span>
                  <span className="font-mono font-semibold text-slate-200">
                    {defect.rule_code}
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                    {defect.target_agent}
                  </span>
                  {defect.target_item_id && (
                    <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-indigo-300">
                      {defect.target_item_id}
                    </span>
                  )}
                </div>
                <p className="text-slate-200">{defect.message}</p>
                <p className="text-slate-400 mt-1">
                  <span className="font-medium text-slate-300">Suggested Fix:</span>{" "}
                  {defect.suggested_fix}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
