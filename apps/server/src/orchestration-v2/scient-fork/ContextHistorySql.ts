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
