import type { ProjectBlueprintState } from "../types/blueprint";

export interface ClientBlastRadius {
  staleRequirements: Set<string>;
  staleFeatures: Set<string>;
  staleTables: Set<string>;
  staleEndpoints: Set<string>;
  allStaleIds: Set<string>;
}

/**
 * Mirrors Python DAGChangePropagator.compute_blast_radius in TypeScript:
 * ACT -> REQ -> FEAT -> TBL (with transitive FK loop) -> EP
 */
export function computeClientBlastRadius(
  state: ProjectBlueprintState,
  modifiedIds: Set<string>
): ClientBlastRadius {
  const staleRequirements = new Set<string>();
  const staleFeatures = new Set<string>();
  const staleTables = new Set<string>();
  const staleEndpoints = new Set<string>();

  if (modifiedIds.size === 0) {
    return {
      staleRequirements,
      staleFeatures,
      staleTables,
      staleEndpoints,
      allStaleIds: new Set<string>(),
    };
  }

  // Layer 1: Requirements triggered by modified Actor IDs or directly modified REQ IDs
  for (const req of state.requirements) {
    if (modifiedIds.has(req.id) || modifiedIds.has(req.actor_id)) {
      staleRequirements.add(req.id);
    }
  }

  // Layer 2: Features affected by modified feature IDs or upstream stale requirements
  const reqTriggers = new Set<string>([...modifiedIds, ...staleRequirements]);
  for (const feat of state.features) {
    if (
      modifiedIds.has(feat.id) ||
      feat.upstream_ids.some((uid) => reqTriggers.has(uid))
    ) {
      staleFeatures.add(feat.id);
    }
  }

  // Layer 3: Database entities directly modified or upstreamed by stale features
  const l2Triggers = new Set<string>([...modifiedIds, ...staleFeatures]);
  for (const tbl of state.database_entities) {
    if (
      modifiedIds.has(tbl.id) ||
      tbl.upstream_ids.some((uid) => l2Triggers.has(uid))
    ) {
      staleTables.add(tbl.id);
    }
  }

  // Transitive foreign-key table dependencies
  let changed = true;
  while (changed) {
    changed = false;
    const staleTableNames = new Set<string>();
    for (const tbl of state.database_entities) {
      if (staleTables.has(tbl.id)) {
        staleTableNames.add(tbl.table_name);
      }
    }

    for (const tbl of state.database_entities) {
      if (!staleTables.has(tbl.id)) {
        const hasFkToStale = tbl.relationships.some((rel) =>
          staleTableNames.has(rel.references_entity)
        );
        if (hasFkToStale) {
          staleTables.add(tbl.id);
          changed = true;
        }
      }
    }
  }

  // Layer 4: Endpoints affected by modified endpoints, stale features/tables, or modified actors
  const l3Triggers = new Set<string>([...l2Triggers, ...staleTables]);
  for (const ep of state.endpoints) {
    const endpointAffected =
      modifiedIds.has(ep.id) ||
      ep.upstream_ids.some((uid) => l3Triggers.has(uid)) ||
      ep.allowed_actor_ids.some((actId) => modifiedIds.has(actId));
    if (endpointAffected) {
      staleEndpoints.add(ep.id);
    }
  }

  const allStaleIds = new Set<string>([
    ...modifiedIds,
    ...staleRequirements,
    ...staleFeatures,
    ...staleTables,
    ...staleEndpoints,
  ]);

  return {
    staleRequirements,
    staleFeatures,
    staleTables,
    staleEndpoints,
    allStaleIds,
  };
}
