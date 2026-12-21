import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

/** Routine reads return metadata; legacy bodies keep an immutable source owner. */
export const handoffMetadataSql = (
  sql: SqlClient.SqlClient,
  payload: Statement.Fragment,
  sourceId: Statement.Fragment,
  header: Statement.Fragment = payload,
) => sql`
  CASE WHEN NOT json_valid(${header}) THEN 'null'
    WHEN json_type(${header}, '$.history') = 'object'
    AND json_type(${header}, '$.historySource') IS NULL THEN
    json_set(json_remove(${payload}, '$.history.messages', '$.summaryText'),
      '$.summaryText', '', '$.history.messages', json('[]'),
      '$.historySource', json_object('id', ${sourceId},
        'itemCount', COALESCE(json_array_length(${payload}, '$.history.messages'), 0)))
    WHEN json_type(${header}, '$.historySource') IS NULL
      AND json_type(${header}, '$.history') IS NULL AND json_type(${header}, '$.summaryText') = 'text'
    THEN json_set(${payload}, '$.summaryText', '', '$.historySource',
      json_object('id', ${sourceId}, 'itemCount', 0, 'summaryOnly', json('true')))
    ELSE ${payload} END
`;

// Keep only what T3 renders before measuring a reference. Runless imports and
// inherited tools carry the actual activity, which Scient retains as inert text.
export const handoffReferenceCasesSql = (
  sql: SqlClient.SqlClient,
  payload: Statement.Fragment,
  viewThreadId: Statement.Fragment,
) => sql`
    WHEN 'dynamic_tool' THEN CASE
      WHEN json_extract(${payload}, '$.runId') IS NOT NULL
        AND json_extract(${payload}, '$.threadId') = ${viewThreadId}
      THEN json_set(json_remove(${payload}, '$.output'), '$.input', NULL)
      ELSE ${payload} END
    WHEN 'web_search' THEN json_set(${payload}, '$.results', json((
      SELECT json_group_array(json_object('url',json_extract(value,'$.url')))
      FROM json_each(${payload}, '$.results') WHERE json_type(value,'$.url') = 'text'
    )))
`;

// json_valid is also false past SQLite's nesting limit; such a row still decodes as it is.
export const turnItemMetadataSql = (sql: SqlClient.SqlClient, payload: Statement.Fragment) => sql`
  CASE WHEN NOT json_valid(${payload}) THEN ${payload}
    WHEN json_extract(${payload}, '$.type') = 'handoff'
    THEN json_remove(${payload}, '$.summary', '$.scientSummaryBody') ELSE ${payload} END
`;

// SQLite inlines a view's expression for each reference. A packed tool is never a handoff,
// so decode it once. An inherited frozen version takes precedence even after a type change.
export const readTurnMetadataSql = (sql: SqlClient.SqlClient) => sql`
  CASE WHEN packed_output THEN payload_json ELSE ${turnItemMetadataSql(sql, sql`payload_json`)} END`;
export const shownTurnMetadataSql = (sql: SqlClient.SqlClient) => sql`
  CASE WHEN frozen.item_json IS NULL AND item.packed_output THEN item.payload_json
  ELSE ${turnItemMetadataSql(sql, sql`COALESCE(frozen.item_json, item.payload_json)`)} END`;

// Recovery must see the same metadata as normal reads. Only this scan may
// translate an invalid frame to a failed schema decode and continue with the next owner.
export const recoveryMetadataSql = (sql: SqlClient.SqlClient, table: string) => {
  if (table === "context_handoffs") {
    const body = sql`CASE WHEN scient_packed IS NULL THEN payload_json ELSE CAST(scient_probe_handoff_v2(scient_packed) AS TEXT) END`;
    return sql`coalesce(${handoffMetadataSql(sql, body, sql`'legacy-projection:' || context_handoff_id`, sql`payload_json`)},'null')`;
  }
  if (table === "turn_items")
    return sql`CASE WHEN scient_packed IS NULL THEN ${turnItemMetadataSql(sql, sql`payload_json`)}
      ELSE coalesce(CAST(scient_probe_v1(scient_packed) AS TEXT),'null') END`;
  return sql`payload_json`;
};
