import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  Download,
  FolderGit2,
  GitCompare,
  Layers,
  Network,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import {
  createProjectAsync,
  downloadProjectExport,
  getProject,
  getProjectVersions,
  listProjects,
  reviewProjectAsync,
  subscribeProjectStream,
  type ExportFormat,
} from "../api/projectsApi";
import type { ProjectBlueprintState, ProjectRecord } from "../types/blueprint";
import { ArtifactTabs } from "../components/ArtifactTabs";
import { CheckpointDrawer } from "../components/CheckpointDrawer";
import { ClarificationInterview } from "../components/ClarificationInterview";
import { PhaseStepper } from "../components/PhaseStepper";
import { TraceabilityGraph } from "../components/TraceabilityGraph";
import { ValidationBanner } from "../components/ValidationBanner";
import { VersionDiffModal } from "../components/VersionDiffModal";

function normalizeBlueprintState(
  raw: Partial<ProjectBlueprintState> | undefined,
  fallbackProjectId: string,
  fallbackPrompt: string
): ProjectBlueprintState {
  return {
    project_id: raw?.project_id ?? fallbackProjectId,
    version: raw?.version ?? 1,
    current_phase: raw?.current_phase ?? "DISCOVERY",
    created_at: raw?.created_at ?? new Date().toISOString(),
    user_initial_prompt: raw?.user_initial_prompt ?? fallbackPrompt,
    glossary: raw?.glossary ?? [],
    actors: raw?.actors ?? [],
    requirements: raw?.requirements ?? [],
    assumptions: raw?.assumptions ?? [],
    clarifying_questions: raw?.clarifying_questions ?? [],
    clarification_qa: raw?.clarification_qa ?? [],
    clarification_completed: raw?.clarification_completed ?? false,
    features: raw?.features ?? [],
    database_entities: raw?.database_entities ?? [],
    endpoints: raw?.endpoints ?? [],
    validation_reports: raw?.validation_reports ?? [],
    human_approved: raw?.human_approved ?? false,
    human_feedback_notes: raw?.human_feedback_notes ?? null,
  };
}

export function ProjectWorkspace() {
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectRecord | null>(null);
  const [viewMode, setViewMode] = useState<"specs" | "dag">("specs");
  const [selectedModifiedIds, setSelectedModifiedIds] = useState<string[]>([]);
  const [feedbackNotes, setFeedbackNotes] = useState<string>("");
  const [showDiffModal, setShowDiffModal] = useState<boolean>(false);
  const [showExportMenu, setShowExportMenu] = useState<boolean>(false);

  // New Blueprint form state
  const [titleInput, setTitleInput] = useState<string>("");
  const [promptInput, setPromptInput] = useState<string>("");

  // Async SSE & Error state
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [liveNode, setLiveNode] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const streamCleanupRef = useRef<(() => void) | null>(null);

  const closeActiveStream = useCallback(() => {
    if (streamCleanupRef.current) {
      streamCleanupRef.current();
      streamCleanupRef.current = null;
    }
  }, []);

  const refreshProjectsList = useCallback(async () => {
    try {
      const list = await listProjects();
      setProjects(list);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void refreshProjectsList();
    return () => {
      closeActiveStream();
    };
  }, [refreshProjectsList, closeActiveStream]);

  const startSseSubscription = useCallback(
    (projectId: string) => {
      closeActiveStream();
      setIsRunning(true);
      setLiveNode(null);

      streamCleanupRef.current = subscribeProjectStream(projectId, {
        onNodeCompleted: (ev) => {
          setLiveNode(ev.node);
        },
        onCheckpointReached: async (ev) => {
          setIsRunning(false);
          setLiveNode(null);
          setActiveProject((prev) => {
            if (!prev || prev.projectId !== projectId) return prev;
            const nextState = ev.state ?? prev.latestState;
            return {
              ...prev,
              activeCheckpoint: ev.active_checkpoint,
              currentPhase: nextState?.current_phase ?? prev.currentPhase,
              currentVersion: nextState?.version ?? prev.currentVersion,
              latestState: nextState,
              versions: ev.versions ?? prev.versions,
            };
          });

          try {
            const [synced, syncedVersions] = await Promise.all([
              getProject(projectId),
              getProjectVersions(projectId),
            ]);
            setActiveProject({ ...synced, versions: syncedVersions });
            await refreshProjectsList();
          } catch {
            // Checkpoint SSE payload already updated local UI state
          }
        },
        onError: (detail) => {
          setIsRunning(false);
          setLiveNode(null);
          setErrorBanner(detail);
        },
      });
    },
    [closeActiveStream, refreshProjectsList]
  );

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!titleInput.trim() || !promptInput.trim()) return;
    setErrorBanner(null);

    try {
      const created = await createProjectAsync(
        titleInput.trim(),
        promptInput.trim()
      );
      setTitleInput("");
      setPromptInput("");
      setSelectedModifiedIds([]);
      setFeedbackNotes("");
      setActiveProject(created);
      await refreshProjectsList();
      startSseSubscription(created.projectId);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleSelectProject = async (projectId: string) => {
    closeActiveStream();
    setIsRunning(false);
    setLiveNode(null);
    setErrorBanner(null);
    setSelectedModifiedIds([]);
    setFeedbackNotes("");

    try {
      const [loaded, loadedVersions] = await Promise.all([
        getProject(projectId),
        getProjectVersions(projectId),
      ]);
      setActiveProject({ ...loaded, versions: loadedVersions });
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleRefreshActive = async () => {
    if (!activeProject) return;
    setErrorBanner(null);
    try {
      const [loaded, loadedVersions] = await Promise.all([
        getProject(activeProject.projectId),
        getProjectVersions(activeProject.projectId),
      ]);
      setActiveProject({ ...loaded, versions: loadedVersions });
      await refreshProjectsList();
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleToggleSelectId = useCallback((id: string) => {
    setSelectedModifiedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }, []);

  const handleApproveCheckpoint = async (payload: {
    action: "APPROVE";
    force_approve: boolean;
  }) => {
    if (!activeProject) return;
    setErrorBanner(null);
    try {
      await reviewProjectAsync(activeProject.projectId, payload);
      setSelectedModifiedIds([]);
      setFeedbackNotes("");
      startSseSubscription(activeProject.projectId);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleSubmitRevision = async (payload: {
    action: "REVISE";
    modified_ids: string[];
    feedback_notes: string;
  }) => {
    if (!activeProject) return;
    setErrorBanner(null);
    try {
      await reviewProjectAsync(activeProject.projectId, payload);
      setSelectedModifiedIds([]);
      setFeedbackNotes("");
      startSseSubscription(activeProject.projectId);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleSubmitClarifications = async (payload: {
    action: "ANSWER_CLARIFICATIONS";
    clarification_answers: Array<{ question: string; answer: string }>;
    feedback_notes?: string;
  }) => {
    if (!activeProject) return;
    setErrorBanner(null);
    try {
      await reviewProjectAsync(activeProject.projectId, payload);
      startSseSubscription(activeProject.projectId);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const handleSkipClarifications = async (payload: {
    action: "SKIP_CLARIFICATIONS";
  }) => {
    if (!activeProject) return;
    setErrorBanner(null);
    try {
      await reviewProjectAsync(activeProject.projectId, payload);
      startSseSubscription(activeProject.projectId);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  const normalizedState = useMemo(() => {
    if (!activeProject) return null;
    return normalizeBlueprintState(
      activeProject.latestState,
      activeProject.projectId,
      activeProject.userInitialPrompt ?? ""
    );
  }, [activeProject]);

  const versions = activeProject?.versions ?? [];
  const canExport =
    Boolean(normalizedState) &&
    ((normalizedState?.database_entities.length ?? 0) > 0 ||
      (normalizedState?.endpoints.length ?? 0) > 0);

  const handleExport = async (fmt: ExportFormat, filename: string) => {
    if (!activeProject) return;
    setShowExportMenu(false);
    setErrorBanner(null);
    try {
      await downloadProjectExport(activeProject.projectId, fmt, filename);
    } catch (err) {
      setErrorBanner((err as Error).message);
    }
  };

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      {/* Left Sidebar */}
      <aside className="w-80 shrink-0 border-r border-slate-800 bg-slate-900/60 p-4 flex flex-col gap-5">
        <div className="flex items-center gap-2.5 border-b border-slate-800 pb-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <FolderGit2 className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-slate-100">
              Specsmith Studio
            </h1>
            <p className="text-[11px] text-slate-400">
              Multi-Agent Blueprint Engine
            </p>
          </div>
        </div>

        {/* New Blueprint Form */}
        <form
          onSubmit={handleCreateProject}
          className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3"
        >
          <div className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <Plus className="h-3.5 w-3.5 text-indigo-400" />
            New Blueprint
          </div>
          <input
            type="text"
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            placeholder="Project Title (e.g. DeskSpace)"
            required
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
          />
          <textarea
            rows={3}
            value={promptInput}
            onChange={(e) => setPromptInput(e.target.value)}
            placeholder="Describe your system concept..."
            required
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={isRunning}
            className="w-full rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40 transition-colors"
          >
            Generate Blueprint
          </button>
        </form>

        {/* Saved Projects List */}
        <div className="flex-1 overflow-y-auto space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Saved Projects ({projects.length})
          </div>
          {projects.length === 0 ? (
            <p className="text-xs text-slate-500">No projects yet.</p>
          ) : (
            <div className="space-y-1.5">
              {projects.map((proj) => {
                const isSelected = activeProject?.projectId === proj.projectId;
                return (
                  <button
                    key={proj.projectId}
                    type="button"
                    onClick={() => void handleSelectProject(proj.projectId)}
                    className={`w-full rounded-lg border p-2.5 text-left transition-colors ${
                      isSelected
                        ? "border-indigo-500/60 bg-indigo-500/15"
                        : "border-slate-800 bg-slate-950/40 hover:bg-slate-900"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-100 truncate">
                        {proj.title}
                      </span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-indigo-300">
                        v{proj.currentVersion}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                      <span className="truncate">{proj.currentPhase}</span>
                      {proj.activeCheckpoint && (
                        <span className="text-amber-300 font-medium">Review</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Main Studio Content */}
      <main className="flex-1 min-w-0 p-6 space-y-5 overflow-y-auto">
        {errorBanner && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="rounded p-1 text-rose-300 hover:bg-rose-900/40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {!activeProject || !normalizedState ? (
          <div className="flex h-[75vh] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/20 text-center p-8">
            <Layers className="h-10 w-10 text-indigo-400 mb-3" />
            <h2 className="text-base font-semibold text-slate-200">
              Select or Create a Blueprint
            </h2>
            <p className="mt-1 max-w-md text-xs text-slate-400">
              Start a new multi-agent architecture run from the left sidebar or select an existing project to inspect specs, traceability DAG, and version diffs.
            </p>
          </div>
        ) : (
          <>
            {/* Studio Header */}
            <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-slate-100 truncate">
                  {activeProject.title}
                </h2>
                <p className="text-xs text-slate-400 truncate max-w-2xl">
                  {activeProject.userInitialPrompt}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode("specs")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      viewMode === "specs"
                        ? "bg-indigo-600 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    Structured Specs
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("dag")}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      viewMode === "dag"
                        ? "bg-indigo-600 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Network className="h-3.5 w-3.5" />
                    Traceability DAG
                  </button>
                </div>

                <button
                  type="button"
                  disabled={versions.length < 2}
                  onClick={() => setShowDiffModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <GitCompare className="h-3.5 w-3.5 text-indigo-400" />
                  Compare Versions ({versions.length})
                </button>

                <button
                  type="button"
                  onClick={() => void handleRefreshActive()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </button>

                <div className="relative">
                  <button
                    type="button"
                    disabled={!canExport}
                    onClick={() => setShowExportMenu((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export Blueprint
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>

                  {showExportMenu && canExport && (
                    <div className="absolute right-0 z-30 mt-1.5 w-64 rounded-xl border border-slate-700 bg-slate-900 p-1.5 shadow-2xl">
                      <button
                        type="button"
                        onClick={() => void handleExport("sql", "schema.sql")}
                        className="w-full rounded-lg px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                      >
                        PostgreSQL Schema (schema.sql)
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExport("openapi", "openapi.json")}
                        className="w-full rounded-lg px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                      >
                        OpenAPI 3.1 Spec (openapi.json)
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExport("rtm", "rtm.csv")}
                        className="w-full rounded-lg px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                      >
                        Traceability Matrix (rtm.csv)
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExport("markdown", "BLUEPRINT.md")}
                        className="w-full rounded-lg px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                      >
                        Full Architecture Spec (BLUEPRINT.md)
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </header>

            <PhaseStepper
              currentPhase={normalizedState.current_phase}
              version={normalizedState.version}
              activeCheckpoint={activeProject.activeCheckpoint}
              isRunning={isRunning}
              liveNode={liveNode}
            />

            <ValidationBanner reports={normalizedState.validation_reports} />

            <ClarificationInterview
              state={normalizedState}
              activeCheckpoint={activeProject.activeCheckpoint}
              isRunning={isRunning}
              onSubmitAnswers={handleSubmitClarifications}
              onSkipInterview={handleSkipClarifications}
            />

            {viewMode === "specs" ? (
              <ArtifactTabs
                state={normalizedState}
                selectedIds={selectedModifiedIds}
                onToggleSelectId={handleToggleSelectId}
                onCopyClarificationsToNotes={(notes) => setFeedbackNotes(notes)}
              />
            ) : (
              <TraceabilityGraph
                state={normalizedState}
                selectedModifiedIds={selectedModifiedIds}
                onToggleSelectId={handleToggleSelectId}
              />
            )}

            <CheckpointDrawer
              state={normalizedState}
              activeCheckpoint={activeProject.activeCheckpoint}
              modifiedIds={selectedModifiedIds}
              feedbackNotes={feedbackNotes}
              isRunning={isRunning}
              onChangeFeedbackNotes={setFeedbackNotes}
              onRemoveModifiedId={(id) =>
                setSelectedModifiedIds((prev) => prev.filter((item) => item !== id))
              }
              onClearModifiedIds={() => setSelectedModifiedIds([])}
              onSubmitRevision={handleSubmitRevision}
              onApprove={handleApproveCheckpoint}
            />
          </>
        )}
      </main>

      {showDiffModal && versions.length >= 2 && (
        <VersionDiffModal
          versions={versions}
          onClose={() => setShowDiffModal(false)}
        />
      )}
    </div>
  );
}
