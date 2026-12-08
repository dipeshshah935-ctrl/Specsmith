import { useMemo, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckSquare,
  Copy,
  Database,
  FileText,
  HelpCircle,
  Layers,
  Server,
  Sparkles,
} from "lucide-react";
import type {
  DatabaseEntity,
  DTOField,
  Feature,
  HTTPMethod,
  Priority,
  ProjectBlueprintState,
} from "../types/blueprint";

interface ArtifactTabsProps {
  state: ProjectBlueprintState;
  selectedIds: string[];
  onToggleSelectId: (id: string) => void;
  onCopyClarificationsToNotes?: (formattedNotes: string) => void;
}

type TabKey = "glossary" | "requirements" | "features" | "database" | "api";

function RevisionCheckbox({
  id,
  selectedIds,
  onToggle,
  hidden = false,
}: {
  id: string;
  selectedIds: string[];
  onToggle: (id: string) => void;
  hidden?: boolean;
}) {
  if (hidden) return null;
  const checked = selectedIds.includes(id);
  return (
    <label className="inline-flex items-center gap-1.5 cursor-pointer select-none rounded-md border border-slate-700 bg-slate-900/80 px-2 py-1 text-xs text-slate-300 hover:border-indigo-500/50">
      <input
        type="checkbox"
        checked={checked}
        onChange={() => onToggle(id)}
        className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-indigo-500 focus:ring-indigo-500"
      />
      <span>Select for Revision</span>
    </label>
  );
}

function CopyCodeBlock({ title, code }: { title: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable in non-HTTPS test context
    }
  };

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/80 px-3 py-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {title}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="max-h-64 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-slate-200">
        {code}
      </pre>
    </div>
  );
}

function buildPostgresDDL(tbl: DatabaseEntity): string {
  const lines: string[] = [];
  for (const col of tbl.columns) {
    const parts = [`  ${col.name} ${col.data_type}`];
    if (col.is_primary_key) parts.push("PRIMARY KEY");
    if (!col.is_nullable && !col.is_primary_key) parts.push("NOT NULL");
    if (col.is_unique && !col.is_primary_key) parts.push("UNIQUE");
    lines.push(parts.join(" "));
  }
  for (const rel of tbl.relationships) {
    lines.push(
      `  FOREIGN KEY (${rel.foreign_key_column}) REFERENCES ${rel.references_entity}(${rel.references_column}) ON DELETE ${rel.on_delete}`
    );
  }
  const createStmt = `CREATE TABLE ${tbl.table_name} (\n${lines.join(",\n")}\n);`;
  const indexStmts = tbl.indexes
    .filter((idx) => idx !== "id")
    .map(
      (idx) =>
        `CREATE INDEX idx_${tbl.table_name}_${idx.replace(/[^a-zA-Z0-9_]/g, "_")} ON ${tbl.table_name} (${idx});`
    );
  return indexStmts.length > 0
    ? `${createStmt}\n\n${indexStmts.join("\n")}`
    : createStmt;
}

function formatJsonString(raw: string | null | undefined, fallback: string): string {
  if (!raw || !raw.trim()) return fallback;
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function priorityBadge(priority: Priority) {
  switch (priority) {
    case "MUST_HAVE":
      return "bg-rose-500/15 text-rose-300 ring-rose-500/30";
    case "SHOULD_HAVE":
      return "bg-amber-500/15 text-amber-300 ring-amber-500/30";
    case "COULD_HAVE":
      return "bg-slate-700/50 text-slate-300 ring-slate-600";
  }
}

function httpMethodBadge(method: HTTPMethod) {
  switch (method) {
    case "GET":
      return "bg-sky-500/15 text-sky-300 ring-sky-500/30";
    case "POST":
      return "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30";
    case "PUT":
    case "PATCH":
      return "bg-amber-500/15 text-amber-300 ring-amber-500/30";
    case "DELETE":
      return "bg-rose-500/15 text-rose-300 ring-rose-500/30";
  }
}

function DTOTable({ title, fields }: { title: string; fields: DTOField[] }) {
  if (!fields || fields.length === 0) return null;
  return (
    <div className="mt-3">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
        {title}
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-800">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-900/90 text-slate-400">
            <tr>
              <th className="px-3 py-1.5 font-medium">Field</th>
              <th className="px-3 py-1.5 font-medium">Type</th>
              <th className="px-3 py-1.5 font-medium">Required</th>
              <th className="px-3 py-1.5 font-medium">Description</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80 bg-slate-950/40">
            {fields.map((f) => (
              <tr key={f.name}>
                <td className="px-3 py-1.5 font-mono text-slate-200">{f.name}</td>
                <td className="px-3 py-1.5 font-mono text-indigo-300">
                  {f.field_type}
                </td>
                <td className="px-3 py-1.5">
                  {f.required ? (
                    <span className="text-rose-300 font-medium">Yes</span>
                  ) : (
                    <span className="text-slate-500">Optional</span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-slate-400">{f.description || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ArtifactTabs({
  state,
  selectedIds,
  onToggleSelectId,
  onCopyClarificationsToNotes,
}: ArtifactTabsProps) {
  const [activeTab, setActiveTab] = useState<TabKey>("glossary");
  const isCompleted = state.current_phase === "COMPLETED";

  const featuresByModule = useMemo(() => {
    const groups: Record<string, Feature[]> = {};
    for (const feat of state.features) {
      const mod = feat.module_name || "General";
      if (!groups[mod]) groups[mod] = [];
      groups[mod].push(feat);
    }
    return groups;
  }, [state.features]);

  const tabs: { key: TabKey; label: string; count: number; icon: JSX.Element }[] = [
    {
      key: "glossary",
      label: "Glossary, Actors & Clarifications",
      count: state.actors.length + state.glossary.length,
      icon: <BookOpen className="h-4 w-4" />,
    },
    {
      key: "requirements",
      label: "Requirements (IEEE 830)",
      count: state.requirements.length,
      icon: <FileText className="h-4 w-4" />,
    },
    {
      key: "features",
      label: "Product Features (DDD & FSM)",
      count: state.features.length,
      icon: <Layers className="h-4 w-4" />,
    },
    {
      key: "database",
      label: "Database Schema (3NF)",
      count: state.database_entities.length,
      icon: <Database className="h-4 w-4" />,
    },
    {
      key: "api",
      label: "API Contracts (OpenAPI 3.1)",
      count: state.endpoints.length,
      icon: <Server className="h-4 w-4" />,
    },
  ];

  const handleCopyClarifications = () => {
    if (!onCopyClarificationsToNotes) return;
    const lines: string[] = [];
    if (state.clarifying_questions.length > 0) {
      lines.push("Clarifications:");
      state.clarifying_questions.forEach((q, idx) => {
        lines.push(`${idx + 1}. ${q}\nAnswer: `);
      });
    }
    if (state.assumptions.length > 0) {
      lines.push("Assumptions confirmed/adjusted:");
      state.assumptions.forEach((a) => lines.push(`- ${a}`));
    }
    onCopyClarificationsToNotes(lines.join("\n"));
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
      <div className="flex flex-wrap border-b border-slate-800 bg-slate-950/60 px-2 pt-2 gap-1">
        {tabs.map((tab) => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`inline-flex items-center gap-2 rounded-t-lg px-3.5 py-2.5 text-xs font-medium transition-colors ${
                active
                  ? "bg-slate-900 text-indigo-300 border-t border-x border-slate-800"
                  : "text-slate-400 hover:text-slate-200 hover:bg-slate-900/40"
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      <div className="p-4 space-y-6">
        {/* TAB 1: GLOSSARY, ACTORS & CLARIFICATIONS */}
        {activeTab === "glossary" && (
          <div className="space-y-6">
            {(state.assumptions.length > 0 || state.clarifying_questions.length > 0) && (
              <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-indigo-200">
                    <HelpCircle className="h-4 w-4 text-indigo-400" />
                    <span>Assumptions &amp; Clarifying Questions</span>
                  </div>
                  {onCopyClarificationsToNotes && (
                    <button
                      type="button"
                      onClick={handleCopyClarifications}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600/20 px-3 py-1.5 text-xs font-medium text-indigo-200 ring-1 ring-inset ring-indigo-500/40 hover:bg-indigo-600/30"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Answer in Revision Notes
                    </button>
                  )}
                </div>

                {state.assumptions.length > 0 && (
                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                      Explicit Assumptions
                    </h4>
                    <ul className="list-disc list-inside space-y-1 text-xs text-slate-300">
                      {state.assumptions.map((assumption, idx) => (
                        <li key={idx}>{assumption}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {state.clarifying_questions.length > 0 && (
                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-amber-300/90 mb-1.5">
                      Targeted Clarifying Questions
                    </h4>
                    <ol className="list-decimal list-inside space-y-1 text-xs text-amber-100">
                      {state.clarifying_questions.map((question, idx) => (
                        <li key={idx}>{question}</li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>
            )}

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                Domain Actors ({state.actors.length})
              </h3>
              {state.actors.length === 0 ? (
                <p className="text-xs text-slate-500">No actors generated yet.</p>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {state.actors.map((actor) => (
                    <div
                      key={actor.id}
                      className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="font-mono text-xs font-semibold text-indigo-300">
                            {actor.id}
                          </span>
                          <h4 className="text-sm font-semibold text-slate-100">
                            {actor.name}
                          </h4>
                        </div>
                        <RevisionCheckbox
                          id={actor.id}
                          selectedIds={selectedIds}
                          onToggle={onToggleSelectId}
                          hidden={isCompleted}
                        />
                      </div>
                      <p className="text-xs text-slate-300">{actor.description}</p>
                      {actor.permissions_summary.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {actor.permissions_summary.map((perm) => (
                            <span
                              key={perm}
                              className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                            >
                              {perm}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                Ubiquitous Language Glossary ({state.glossary.length})
              </h3>
              {state.glossary.length === 0 ? (
                <p className="text-xs text-slate-500">No glossary terms yet.</p>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {state.glossary.map((entry) => (
                    <div
                      key={entry.term}
                      className="rounded-lg border border-slate-800 bg-slate-950/40 p-3"
                    >
                      <div className="text-xs font-semibold text-emerald-300">
                        {entry.term}
                      </div>
                      <p className="text-xs text-slate-300 mt-1">{entry.definition}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: REQUIREMENTS (IEEE 830) */}
        {activeTab === "requirements" && (
          <div className="space-y-3">
            {state.requirements.length === 0 ? (
              <p className="text-xs text-slate-500">No requirements generated yet.</p>
            ) : (
              state.requirements.map((req) => (
                <div
                  key={req.id}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-indigo-300">
                        {req.id}
                      </span>
                      <span
                        className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${priorityBadge(
                          req.priority
                        )}`}
                      >
                        {req.priority}
                      </span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                        Actor: {req.actor_id}
                      </span>
                      <h4 className="text-sm font-semibold text-slate-100">
                        {req.title}
                      </h4>
                    </div>
                    <RevisionCheckbox
                      id={req.id}
                      selectedIds={selectedIds}
                      onToggle={onToggleSelectId}
                      hidden={isCompleted}
                    />
                  </div>
                  <p className="text-xs text-slate-300">{req.description}</p>
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                      Acceptance Criteria
                    </div>
                    <ol className="list-decimal list-inside space-y-1 text-xs text-slate-300">
                      {req.acceptance_criteria.map((ac, idx) => (
                        <li key={idx}>{ac}</li>
                      ))}
                    </ol>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 3: PRODUCT FEATURES (DDD & FSM) */}
        {activeTab === "features" && (
          <div className="space-y-6">
            {state.features.length === 0 ? (
              <p className="text-xs text-slate-500">No product features generated yet.</p>
            ) : (
              Object.entries(featuresByModule).map(([moduleName, feats]) => (
                <div key={moduleName} className="space-y-3">
                  <div className="flex items-center gap-2 border-b border-slate-800 pb-1.5">
                    <CheckSquare className="h-4 w-4 text-indigo-400" />
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-indigo-300">
                      Bounded Context: {moduleName}
                    </h3>
                  </div>
                  <div className="grid gap-3">
                    {feats.map((feat) => (
                      <div
                        key={feat.id}
                        className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-indigo-300">
                              {feat.id}
                            </span>
                            <h4 className="text-sm font-semibold text-slate-100">
                              {feat.name}
                            </h4>
                            <div className="flex flex-wrap gap-1">
                              {feat.upstream_ids.map((uid) => (
                                <span
                                  key={uid}
                                  className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300"
                                >
                                  {uid}
                                </span>
                              ))}
                            </div>
                          </div>
                          <RevisionCheckbox
                            id={feat.id}
                            selectedIds={selectedIds}
                            onToggle={onToggleSelectId}
                            hidden={isCompleted}
                          />
                        </div>

                        <p className="text-xs text-slate-300">{feat.description}</p>

                        <div className="grid gap-3 md:grid-cols-2">
                          <div>
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                              Happy Path
                            </div>
                            <ol className="list-decimal list-inside space-y-1 text-xs text-slate-300">
                              {feat.happy_path.map((step, idx) => (
                                <li key={idx}>{step}</li>
                              ))}
                            </ol>
                          </div>
                          <div>
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
                              Edge Cases
                            </div>
                            {feat.edge_cases.length === 0 ? (
                              <p className="text-xs text-slate-500">None specified</p>
                            ) : (
                              <ul className="list-disc list-inside space-y-1 text-xs text-amber-200/90">
                                {feat.edge_cases.map((ec, idx) => (
                                  <li key={idx}>{ec}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>

                        {feat.state_machine && feat.state_machine.length > 0 && (
                          <div>
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                              Finite State Machine
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {feat.state_machine.map((tr, idx) => (
                                <div
                                  key={idx}
                                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200"
                                >
                                  <span className="font-mono text-slate-300">
                                    {tr.from_state}
                                  </span>
                                  <ArrowRight className="h-3 w-3 text-indigo-400" />
                                  <span className="font-mono text-emerald-300">
                                    {tr.to_state}
                                  </span>
                                  <span className="text-slate-400">
                                    on <span className="font-mono text-amber-300">{tr.trigger_action}</span>
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 4: DATABASE SCHEMA (3NF) */}
        {activeTab === "database" && (
          <div className="space-y-4">
            {state.database_entities.length === 0 ? (
              <p className="text-xs text-slate-500">
                Database entities will appear after Gate 1 approval.
              </p>
            ) : (
              state.database_entities.map((tbl) => (
                <div
                  key={tbl.id}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-indigo-300">
                        {tbl.id}
                      </span>
                      <span className="font-mono text-sm font-semibold text-slate-100">
                        {tbl.table_name}
                      </span>
                      {tbl.upstream_ids.map((uid) => (
                        <span
                          key={uid}
                          className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[11px] text-emerald-300"
                        >
                          {uid}
                        </span>
                      ))}
                    </div>
                    <RevisionCheckbox
                      id={tbl.id}
                      selectedIds={selectedIds}
                      onToggle={onToggleSelectId}
                      hidden={isCompleted}
                    />
                  </div>

                  <div className="overflow-x-auto rounded-lg border border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-900/90 text-slate-400">
                        <tr>
                          <th className="px-3 py-1.5 font-medium">Column</th>
                          <th className="px-3 py-1.5 font-medium">Data Type</th>
                          <th className="px-3 py-1.5 font-medium">Constraints</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80 bg-slate-950/40">
                        {tbl.columns.map((col) => (
                          <tr key={col.name}>
                            <td className="px-3 py-1.5 font-mono text-slate-200">
                              {col.name}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-cyan-300">
                              {col.data_type}
                            </td>
                            <td className="px-3 py-1.5">
                              <div className="flex flex-wrap gap-1">
                                {col.is_primary_key && (
                                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                                    PK
                                  </span>
                                )}
                                {col.is_unique && (
                                  <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300">
                                    UNIQUE
                                  </span>
                                )}
                                {col.is_nullable && (
                                  <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                                    NULLABLE
                                  </span>
                                )}
                                {col.is_pii && (
                                  <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                                    PII
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {tbl.relationships.length > 0 && (
                    <div className="flex flex-wrap gap-2 text-xs">
                      <span className="text-slate-400 font-medium">FKs:</span>
                      {tbl.relationships.map((rel, idx) => (
                        <span
                          key={idx}
                          className="rounded bg-slate-900 border border-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                        >
                          {rel.foreign_key_column} -&gt; {rel.references_entity}.
                          {rel.references_column} ({rel.on_delete})
                        </span>
                      ))}
                    </div>
                  )}

                  {tbl.indexes.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 text-xs">
                      <span className="text-slate-400 font-medium">Indexes:</span>
                      {tbl.indexes.map((idxName) => (
                        <span
                          key={idxName}
                          className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                        >
                          {idxName}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="pt-2 space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
                      Storage Format: SQL DDL &amp; Sample JSON
                    </div>
                    <div className="grid gap-3 lg:grid-cols-2">
                      <CopyCodeBlock
                        title="PostgreSQL DDL"
                        code={buildPostgresDDL(tbl)}
                      />
                      <CopyCodeBlock
                        title="Sample Stored Record (JSON)"
                        code={formatJsonString(
                          tbl.sample_document_json,
                          "{\n  \"note\": \"No sample document provided\"\n}"
                        )}
                      />
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 5: API CONTRACTS (OpenAPI 3.1) */}
        {activeTab === "api" && (
          <div className="space-y-4">
            {state.endpoints.length === 0 ? (
              <p className="text-xs text-slate-500">
                API endpoints will appear after Gate 1 approval.
              </p>
            ) : (
              state.endpoints.map((ep) => (
                <div
                  key={ep.id}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-indigo-300">
                        {ep.id}
                      </span>
                      <span
                        className={`inline-flex items-center rounded px-2 py-0.5 font-mono text-[11px] font-semibold ring-1 ring-inset ${httpMethodBadge(
                          ep.http_method
                        )}`}
                      >
                        {ep.http_method}
                      </span>
                      <span className="font-mono text-xs font-semibold text-slate-100">
                        {ep.path}
                      </span>
                      {ep.is_idempotent && (
                        <span className="rounded bg-teal-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-teal-300 ring-1 ring-inset ring-teal-500/30">
                          IDEMPOTENT
                        </span>
                      )}
                    </div>
                    <RevisionCheckbox
                      id={ep.id}
                      selectedIds={selectedIds}
                      onToggle={onToggleSelectId}
                      hidden={isCompleted}
                    />
                  </div>

                  <p className="text-xs text-slate-300">{ep.summary}</p>

                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="text-slate-400">Actors:</span>
                    {ep.allowed_actor_ids.map((aid) => (
                      <span
                        key={aid}
                        className="rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-cyan-300"
                      >
                        {aid}
                      </span>
                    ))}
                    <span className="text-slate-400 ml-2">Upstream:</span>
                    {ep.upstream_ids.map((uid) => (
                      <span
                        key={uid}
                        className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-emerald-300"
                      >
                        {uid}
                      </span>
                    ))}
                    <span className="text-slate-400 ml-2">Errors:</span>
                    {ep.error_codes.map((code) => (
                      <span
                        key={code}
                        className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-slate-300"
                      >
                        {code}
                      </span>
                    ))}
                  </div>

                  <DTOTable
                    title="Request DTO Schema"
                    fields={ep.request_dto_schema ?? []}
                  />
                  <DTOTable
                    title="Response DTO Schema"
                    fields={ep.response_dto_schema}
                  />

                  {(ep.request_example_json || ep.response_example_json) && (
                    <div className="grid gap-3 pt-2 lg:grid-cols-2">
                      {ep.request_example_json && (
                        <CopyCodeBlock
                          title="Request JSON Payload"
                          code={formatJsonString(ep.request_example_json, "{}")}
                        />
                      )}
                      {ep.response_example_json && (
                        <CopyCodeBlock
                          title="Response JSON Payload"
                          code={formatJsonString(ep.response_example_json, "{}")}
                        />
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
