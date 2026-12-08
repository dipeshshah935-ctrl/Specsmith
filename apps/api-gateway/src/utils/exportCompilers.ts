export type ExportFormat = "sql" | "openapi" | "rtm" | "markdown";

export function compileSqlFromState(state: Record<string, any>): string {
  const entities = Array.isArray(state?.database_entities)
    ? state.database_entities
    : [];
  const blocks: string[] = [];

  for (const tbl of entities) {
    const cols = Array.isArray(tbl.columns) ? tbl.columns : [];
    const rels = Array.isArray(tbl.relationships) ? tbl.relationships : [];
    const indexes = Array.isArray(tbl.indexes) ? tbl.indexes : [];
    const lines: string[] = [];

    for (const col of cols) {
      const parts = [`  ${col.name} ${col.data_type}`];
      if (col.is_primary_key) parts.push("PRIMARY KEY");
      if (!col.is_nullable && !col.is_primary_key) parts.push("NOT NULL");
      else if (col.is_nullable && !col.is_primary_key) parts.push("NULL");
      if (col.is_unique && !col.is_primary_key) parts.push("UNIQUE");
      lines.push(parts.join(" ") + (col.is_pii ? " -- PII" : ""));
    }

    for (const rel of rels) {
      lines.push(
        `  FOREIGN KEY (${rel.foreign_key_column}) REFERENCES ${rel.references_entity}(${rel.references_column}) ON DELETE ${rel.on_delete || "RESTRICT"}`
      );
    }

    const formattedLines = lines.map((line, idx) => {
      const comma = idx === lines.length - 1 ? "" : ",";
      if (line.includes(" -- PII")) {
        const [sqlPart, commentPart] = line.split(" -- PII", 2);
        return `${sqlPart}${comma} -- PII${commentPart}`;
      }
      return `${line}${comma}`;
    });

    const createStmt = `-- ${tbl.id}: ${tbl.table_name}\nCREATE TABLE IF NOT EXISTS ${tbl.table_name} (\n${formattedLines.join("\n")}\n);`;
    const pkCols = new Set(cols.filter((c: any) => c.is_primary_key).map((c: any) => c.name));
    const idxStmts = indexes
      .map((i: string) => String(i).trim())
      .filter((i: string) => i && !pkCols.has(i))
      .map((i: string) => {
        const safe = i.replace(/[^a-zA-Z0-9_]/g, "_");
        return `CREATE INDEX IF NOT EXISTS idx_${tbl.table_name}_${safe} ON ${tbl.table_name} (${i});`;
      });

    blocks.push(idxStmts.length > 0 ? `${createStmt}\n${idxStmts.join("\n")}` : createStmt);
  }

  return blocks.join("\n\n");
}

export function compileOpenApiFromState(
  state: Record<string, any>,
  projectId: string
): string {
  const endpoints = Array.isArray(state?.endpoints) ? state.endpoints : [];
  const paths: Record<string, Record<string, any>> = {};

  for (const ep of endpoints) {
    const method = String(ep.http_method || "GET").toLowerCase();
    const responses: Record<string, any> = {
      "200": {
        description: `Successful response for ${ep.id}`,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: Object.fromEntries(
                (ep.response_dto_schema || []).map((f: any) => [
                  f.name,
                  { type: f.field_type, description: f.description || "" },
                ])
              ),
            },
          },
        },
      },
    };
    for (const code of ep.error_codes || []) {
      responses[String(code)] = {
        description: `RFC 7807 Problem Details (${code})`,
      };
    }

    const op: Record<string, any> = {
      operationId: ep.id,
      summary: ep.summary,
      "x-allowed-actors": ep.allowed_actor_ids || [],
      "x-idempotent": Boolean(ep.is_idempotent),
      responses,
    };
    if (Array.isArray(ep.request_dto_schema) && ep.request_dto_schema.length > 0) {
      op.requestBody = {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: Object.fromEntries(
                ep.request_dto_schema.map((f: any) => [
                  f.name,
                  { type: f.field_type, description: f.description || "" },
                ])
              ),
            },
          },
        },
      };
    }
    paths[ep.path] = paths[ep.path] || {};
    paths[ep.path][method] = op;
  }

  return JSON.stringify(
    {
      openapi: "3.1.0",
      info: {
        title: `Specsmith Blueprint API (${projectId})`,
        version: `v${state?.version ?? 1}.0.0`,
        description: state?.user_initial_prompt ?? "",
      },
      paths,
    },
    null,
    2
  );
}

export function compileRtmCsvFromState(state: Record<string, any>): string {
  const header =
    "Actor_ID,Actor_Name,Req_ID,Req_Priority,Feature_ID,Module,Table_ID,Table_Name,Endpoint_ID,HTTP_Method,Path";
  const rows = [header];
  const actorMap = new Map<string, any>(
    (state?.actors || []).map((a: any) => [a.id, a])
  );
  const escapeCsv = (val: unknown) => {
    const s = String(val ?? "");
    return s.includes(",") || s.includes('"') || s.includes("\n")
      ? `"${s.replace(/"/g, '""')}"`
      : s;
  };

  for (const req of state?.requirements || []) {
    const actorName = actorMap.get(req.actor_id)?.name ?? "";
    const feats = (state?.features || []).filter((f: any) =>
      (f.upstream_ids || []).includes(req.id)
    );
    if (feats.length === 0) {
      rows.push(
        [req.actor_id, actorName, req.id, req.priority, "", "", "", "", "", "", ""]
          .map(escapeCsv)
          .join(",")
      );
      continue;
    }
    for (const feat of feats) {
      const tbls = (state?.database_entities || []).filter((t: any) =>
        (t.upstream_ids || []).includes(feat.id)
      );
      if (tbls.length === 0) {
        rows.push(
          [req.actor_id, actorName, req.id, req.priority, feat.id, feat.module_name, "", "", "", "", ""]
            .map(escapeCsv)
            .join(",")
        );
        continue;
      }
      for (const tbl of tbls) {
        const eps = (state?.endpoints || []).filter(
          (ep: any) =>
            (ep.upstream_ids || []).includes(tbl.id) ||
            (ep.upstream_ids || []).includes(feat.id)
        );
        if (eps.length === 0) {
          rows.push(
            [
              req.actor_id,
              actorName,
              req.id,
              req.priority,
              feat.id,
              feat.module_name,
              tbl.id,
              tbl.table_name,
              "",
              "",
              "",
            ]
              .map(escapeCsv)
              .join(",")
          );
        } else {
          for (const ep of eps) {
            rows.push(
              [
                req.actor_id,
                actorName,
                req.id,
                req.priority,
                feat.id,
                feat.module_name,
                tbl.id,
                tbl.table_name,
                ep.id,
                ep.http_method,
                ep.path,
              ]
                .map(escapeCsv)
                .join(",")
            );
          }
        }
      }
    }
  }
  return rows.join("\n") + "\n";
}

export function compileMarkdownFromState(
  state: Record<string, any>,
  projectId: string
): string {
  const lines = [
    `# Architecture Blueprint — \`${projectId}\` (v${state?.version ?? 1})`,
    "",
    `**Phase:** \`${state?.current_phase ?? "DISCOVERY"}\``,
    `**Initial Concept:** ${state?.user_initial_prompt ?? ""}`,
    "",
    "## Database Schema (PostgreSQL DDL)",
    "```sql",
    compileSqlFromState(state),
    "```",
    "",
    "## REST API Endpoints",
  ];
  for (const ep of state?.endpoints || []) {
    lines.push(`- \`${ep.id}\` **${ep.http_method} ${ep.path}** — ${ep.summary}`);
  }
  return lines.join("\n");
}

export function compileExportFromState(
  state: Record<string, any>,
  fmt: ExportFormat,
  projectId: string
): string {
  switch (fmt) {
    case "sql":
      return compileSqlFromState(state);
    case "openapi":
      return compileOpenApiFromState(state, projectId);
    case "rtm":
      return compileRtmCsvFromState(state);
    case "markdown":
      return compileMarkdownFromState(state, projectId);
  }
}
