import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, GitCompare, X } from "lucide-react";
import type { ProjectBlueprintState } from "../types/blueprint";

interface VersionDiffModalProps {
  versions: ProjectBlueprintState[];
  onClose: () => void;
}

type DiffStatus = "ADDED" | "MODIFIED" | "PRESERVED" | "REMOVED";

interface DiffRow {
  id: string;
  layer: "Requirement" | "Feature" | "Table" | "Endpoint";
  title: string;
  status: DiffStatus;
  before: unknown;
  after: unknown;
}

function statusBadge(status: DiffStatus) {
  switch (status) {
    case "ADDED":
      return "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30";
    case "MODIFIED":
      return "bg-amber-500/15 text-amber-300 ring-amber-500/30";
    case "REMOVED":
      return "bg-rose-500/15 text-rose-300 ring-rose-500/30";
    case "PRESERVED":
      return "bg-slate-800 text-slate-300 ring-slate-700";
  }
}

export function VersionDiffModal({ versions, onClose }: VersionDiffModalProps) {
  const sortedVersions = useMemo(
    () => [...versions].sort((a, b) => a.version - b.version),
    [versions]
  );

  const [versionANum, setVersionANum] = useState<number>(
    sortedVersions[0]?.version ?? 1
  );
  const [versionBNum, setVersionBNum] = useState<number>(
    sortedVersions[sortedVersions.length - 1]?.version ?? 1
  );
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const stateA = sortedVersions.find((v) => v.version === versionANum);
  const stateB = sortedVersions.find((v) => v.version === versionBNum);

  const rows = useMemo<DiffRow[]>(() => {
    if (!stateA || !stateB) return [];

    const result: DiffRow[] = [];

    const compareLayer = <T extends { id: string }>(
      layer: DiffRow["layer"],
      itemsA: T[],
      itemsB: T[],
      getTitle: (item: T) => string
    ) => {
      const mapA = new Map(itemsA.map((i) => [i.id, i]));
      const mapB = new Map(itemsB.map((i) => [i.id, i]));
      const allIds = Array.from(new Set([...mapA.keys(), ...mapB.keys()])).sort();

      for (const id of allIds) {
        const a = mapA.get(id);
        const b = mapB.get(id);
        if (!a && b) {
          result.push({
            id,
            layer,
            title: getTitle(b),
            status: "ADDED",
            before: null,
            after: b,
          });
        } else if (a && !b) {
          result.push({
            id,
            layer,
            title: getTitle(a),
            status: "REMOVED",
            before: a,
            after: null,
          });
        } else if (a && b) {
          const same = JSON.stringify(a) === JSON.stringify(b);
          result.push({
            id,
            layer,
            title: getTitle(b),
            status: same ? "PRESERVED" : "MODIFIED",
            before: a,
            after: b,
          });
        }
      }
    };

    compareLayer(
      "Requirement",
      stateA.requirements ?? [],
      stateB.requirements ?? [],
      (r) => r.title
    );
    compareLayer(
      "Feature",
      stateA.features ?? [],
      stateB.features ?? [],
      (f) => f.name
    );
    compareLayer(
      "Table",
      stateA.database_entities ?? [],
      stateB.database_entities ?? [],
      (t) => t.table_name
    );
    compareLayer(
      "Endpoint",
      stateA.endpoints ?? [],
      stateB.endpoints ?? [],
      (e) => `${e.http_method} ${e.path}`
    );

    return result;
  }, [stateA, stateB]);

  const counts = useMemo(() => {
    return {
      added: rows.filter((r) => r.status === "ADDED").length,
      modified: rows.filter((r) => r.status === "MODIFIED").length,
      preserved: rows.filter((r) => r.status === "PRESERVED").length,
    };
  }, [rows]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <GitCompare className="h-5 w-5 text-indigo-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Blueprint Version Diff
              </h2>
              <p className="text-xs text-slate-400">
                Inspect selective DAG regeneration across immutable snapshots
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Version selectors & summary */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 bg-slate-950/60 px-5 py-3 text-xs">
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-slate-300">
              <span>Base:</span>
              <select
                value={versionANum}
                onChange={(e) => setVersionANum(Number(e.target.value))}
                className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-100"
              >
                {sortedVersions.map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version} ({v.current_phase})
                  </option>
                ))}
              </select>
            </label>

            <span className="text-slate-500">vs</span>

            <label className="flex items-center gap-2 text-slate-300">
              <span>Target:</span>
              <select
                value={versionBNum}
                onChange={(e) => setVersionBNum(Number(e.target.value))}
                className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-100"
              >
                {sortedVersions.map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version} ({v.current_phase})
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex items-center gap-2">
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-emerald-300 font-medium">
              {counts.added} Added
            </span>
            <span className="rounded bg-amber-500/15 px-2 py-0.5 text-amber-300 font-medium">
              {counts.modified} Modified
            </span>
            <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300 font-medium">
              {counts.preserved} Preserved
            </span>
          </div>
        </div>

        {/* Diff rows */}
        <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
          {rows.length === 0 ? (
            <p className="text-xs text-slate-500">
              No artifacts available to compare.
            </p>
          ) : (
            rows.map((row) => {
              const isModified = row.status === "MODIFIED";
              const isExpanded = Boolean(expandedIds[row.id]);
              return (
                <div
                  key={`${row.layer}-${row.id}`}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 overflow-hidden"
                >
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isModified ? (
                        <button
                          type="button"
                          onClick={() => toggleExpand(row.id)}
                          className="text-slate-400 hover:text-slate-200"
                        >
                          {isExpanded ? (
                            <ChevronDown className="h-4 w-4" />
                          ) : (
                            <ChevronRight className="h-4 w-4" />
                          )}
                        </button>
                      ) : (
                        <span className="w-4" />
                      )}
                      <span className="font-mono font-semibold text-indigo-300">
                        {row.id}
                      </span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                        {row.layer}
                      </span>
                      <span className="text-slate-200 truncate">{row.title}</span>
                    </div>

                    <span
                      className={`shrink-0 rounded px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${statusBadge(
                        row.status
                      )}`}
                    >
                      {row.status === "PRESERVED"
                        ? "Preserved / Untouched"
                        : row.status}
                    </span>
                  </div>

                  {isModified && isExpanded && (
                    <div className="grid gap-3 border-t border-slate-800 bg-slate-950 p-3 md:grid-cols-2 text-[11px]">
                      <div>
                        <div className="mb-1 font-semibold text-rose-300">
                          v{versionANum} (Before)
                        </div>
                        <pre className="max-h-60 overflow-auto rounded border border-slate-800 bg-slate-900/80 p-2 font-mono text-slate-300">
                          {JSON.stringify(row.before, null, 2)}
                        </pre>
                      </div>
                      <div>
                        <div className="mb-1 font-semibold text-emerald-300">
                          v{versionBNum} (After)
                        </div>
                        <pre className="max-h-60 overflow-auto rounded border border-slate-800 bg-slate-900/80 p-2 font-mono text-slate-300">
                          {JSON.stringify(row.after, null, 2)}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
