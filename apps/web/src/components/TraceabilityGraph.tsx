import { useMemo, useState } from "react";
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { ProjectBlueprintState } from "../types/blueprint";
import { computeClientBlastRadius } from "../utils/blastRadius";

interface TraceabilityGraphProps {
  state: ProjectBlueprintState;
  selectedModifiedIds: string[];
  onToggleSelectId: (id: string) => void;
}

const COL_X = {
  REQ: 40,
  FEAT: 340,
  TBL: 640,
  EP: 940,
} as const;

const ROW_START_Y = 40;
const ROW_GAP_Y = 112;

export function TraceabilityGraph({
  state,
  selectedModifiedIds,
  onToggleSelectId,
}: TraceabilityGraphProps) {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const selectedSet = useMemo(
    () => new Set(selectedModifiedIds),
    [selectedModifiedIds]
  );

  const previewIds = useMemo(
    () =>
      new Set([
        ...selectedModifiedIds,
        ...(hoveredNodeId ? [hoveredNodeId] : []),
      ]),
    [selectedModifiedIds, hoveredNodeId]
  );

  const blast = useMemo(
    () => computeClientBlastRadius(state, previewIds),
    [state, previewIds]
  );

  const { nodes, edges } = useMemo(() => {
    const reqs = state.requirements ?? [];
    const feats = state.features ?? [];
    const tables = state.database_entities ?? [];
    const endpoints = state.endpoints ?? [];

    const builtNodes: Node[] = [];
    const nodeIdSet = new Set<string>();

    const getNodeStyle = (id: string, baseAccent: string): React.CSSProperties => {
      const isSelected = selectedSet.has(id);
      const isDownstreamStale = blast.allStaleIds.has(id) && !previewIds.has(id);
      const isHovered = hoveredNodeId === id;

      if (isSelected) {
        return {
          width: 230,
          borderRadius: 10,
          padding: "10px 12px",
          background: "#0f172a",
          color: "#f8fafc",
          border: "2px solid #6366f1",
          boxShadow: "0 0 0 3px rgba(99, 102, 241, 0.35)",
          cursor: "pointer",
          fontSize: 12,
        };
      }

      if (isDownstreamStale) {
        return {
          width: 230,
          borderRadius: 10,
          padding: "10px 12px",
          background: "#1c1308",
          color: "#fef3c7",
          border: "2px solid #f59e0b",
          boxShadow: "0 0 16px rgba(245, 158, 11, 0.45)",
          cursor: "pointer",
          fontSize: 12,
        };
      }

      if (isHovered) {
        return {
          width: 230,
          borderRadius: 10,
          padding: "10px 12px",
          background: "#111827",
          color: "#f8fafc",
          border: "2px solid #38bdf8",
          boxShadow: "0 0 12px rgba(56, 189, 248, 0.35)",
          cursor: "pointer",
          fontSize: 12,
        };
      }

      return {
        width: 230,
        borderRadius: 10,
        padding: "10px 12px",
        background: "#0f172a",
        color: "#e2e8f0",
        border: `1px solid ${baseAccent}`,
        cursor: "pointer",
        fontSize: 12,
      };
    };

    const addNode = (
      id: string,
      x: number,
      idx: number,
      layerTag: string,
      title: string,
      subtitle: string,
      accent: string
    ) => {
      nodeIdSet.add(id);
      builtNodes.push({
        id,
        position: { x, y: ROW_START_Y + idx * ROW_GAP_Y },
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
        style: getNodeStyle(id, accent),
        data: {
          label: (
            <div className="text-left space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-bold text-indigo-300">
                  {id}
                </span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
                  {layerTag}
                </span>
              </div>
              <div className="font-semibold text-slate-100 truncate">{title}</div>
              <div className="text-[11px] text-slate-400 truncate">{subtitle}</div>
            </div>
          ),
        },
      });
    };

    reqs.forEach((req, idx) =>
      addNode(
        req.id,
        COL_X.REQ,
        idx,
        req.priority,
        req.title,
        `Actor: ${req.actor_id}`,
        "#334155"
      )
    );

    feats.forEach((feat, idx) =>
      addNode(
        feat.id,
        COL_X.FEAT,
        idx,
        feat.module_name,
        feat.name,
        `${feat.upstream_ids.length} upstream req(s)`,
        "#334155"
      )
    );

    tables.forEach((tbl, idx) =>
      addNode(
        tbl.id,
        COL_X.TBL,
        idx,
        "3NF Table",
        tbl.table_name,
        `${tbl.columns.length} cols · ${tbl.relationships.length} FKs`,
        "#334155"
      )
    );

    endpoints.forEach((ep, idx) =>
      addNode(
        ep.id,
        COL_X.EP,
        idx,
        ep.http_method,
        ep.path,
        ep.summary,
        "#334155"
      )
    );

    const builtEdges: Edge[] = [];
    const addTraceEdge = (source: string, target: string) => {
      if (!nodeIdSet.has(source) || !nodeIdSet.has(target)) return;
      const isStaleEdge =
        blast.allStaleIds.has(source) || blast.allStaleIds.has(target);
      builtEdges.push({
        id: `trace:${source}->${target}`,
        source,
        target,
        animated: isStaleEdge,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: isStaleEdge ? "#f59e0b" : "#64748b",
        },
        style: {
          stroke: isStaleEdge ? "#f59e0b" : "#475569",
          strokeWidth: isStaleEdge ? 2.2 : 1.4,
        },
      });
    };

    for (const feat of feats) {
      for (const uid of feat.upstream_ids ?? []) {
        addTraceEdge(uid, feat.id);
      }
    }

    for (const tbl of tables) {
      for (const uid of tbl.upstream_ids ?? []) {
        addTraceEdge(uid, tbl.id);
      }
    }

    for (const ep of endpoints) {
      for (const uid of ep.upstream_ids ?? []) {
        addTraceEdge(uid, ep.id);
      }
    }

    // Foreign-key edges between TBL-* nodes (referenced table -> dependent table)
    const tableByName = new Map(tables.map((t) => [t.table_name, t]));
    for (const tbl of tables) {
      for (const rel of tbl.relationships ?? []) {
        const refTable = tableByName.get(rel.references_entity);
        if (refTable && refTable.id !== tbl.id) {
          const isStaleEdge =
            blast.allStaleIds.has(refTable.id) || blast.allStaleIds.has(tbl.id);
          builtEdges.push({
            id: `fk:${refTable.id}->${tbl.id}:${rel.foreign_key_column}`,
            source: refTable.id,
            target: tbl.id,
            label: `FK: ${rel.foreign_key_column}`,
            labelStyle: { fill: "#94a3b8", fontSize: 10 },
            labelBgStyle: { fill: "#0f172a", fillOpacity: 0.85 },
            animated: isStaleEdge,
            markerEnd: {
              type: MarkerType.ArrowClosed,
              color: isStaleEdge ? "#f59e0b" : "#38bdf8",
            },
            style: {
              stroke: isStaleEdge ? "#f59e0b" : "#38bdf8",
              strokeWidth: isStaleEdge ? 2 : 1.4,
              strokeDasharray: "5 4",
            },
          });
        }
      }
    }

    return { nodes: builtNodes, edges: builtEdges };
  }, [state, selectedSet, previewIds, blast, hoveredNodeId]);

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-2.5 text-xs">
        <div className="font-semibold text-slate-200">
          Live Traceability &amp; Blast-Radius DAG
        </div>
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm border-2 border-indigo-500 bg-slate-950" />
            Selected ({selectedModifiedIds.length})
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm border-2 border-amber-500 bg-amber-950" />
            Downstream Blast Radius
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-4 border-t-2 border-dashed border-sky-400" />
            Foreign Key
          </span>
          <span className="text-slate-500">
            Hover to preview · Click node to toggle selection
          </span>
        </div>
      </div>

      <div className="h-[520px] w-full bg-slate-950">
        {nodes.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-slate-500">
            DAG nodes will appear as soon as Requirements are generated.
          </div>
        ) : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            fitView
            fitViewOptions={{ padding: 0.18 }}
            onNodeClick={(_event, node) => onToggleSelectId(node.id)}
            onNodeMouseEnter={(_event, node) => setHoveredNodeId(node.id)}
            onNodeMouseLeave={() => setHoveredNodeId(null)}
            proOptions={{ hideAttribution: true }}
          >
            <Background color="#1e293b" gap={18} />
            <Controls className="!bg-slate-900 !border-slate-700 !text-slate-200" />
            <MiniMap
              nodeColor={(node) => {
                if (selectedSet.has(node.id)) return "#6366f1";
                if (blast.allStaleIds.has(node.id)) return "#f59e0b";
                return "#334155";
              }}
              maskColor="rgba(2, 6, 23, 0.75)"
              className="!bg-slate-900 !border-slate-800"
            />
          </ReactFlow>
        )}
      </div>
    </div>
  );
}
