export type SqlQuery = { sql: string; params: (string | number)[] };

/**
 * Rows the query selects: one chatroom, or the daemon-scoped rows that carry no
 * `chatroomId` metadata. One named union keeps "both scopes at once" out of the
 * type, so a caller cannot pick a winner by accident. Omit `scope` for all rows.
 */
export type LogScope = { kind: 'chatroom'; chatroomId: string } | { kind: 'daemon' };

export type LogFilter = {
  source?: string | undefined;
  scope?: LogScope | undefined;
  role?: string | undefined;
  harness?: string | undefined;
  fromTimestamp?: number | undefined;
  toTimestamp?: number | undefined;
};

export const clampLogLimit = (n = 100) => Math.max(1, Math.min(1000, Math.floor(n)));

type FilterPart = { clause: string; params: (string | number)[] };

function combineFilters(parts: FilterPart[]): FilterPart {
  return {
    clause: parts
      .map((part) => part.clause)
      .filter(Boolean)
      .join(' '),
    params: parts.flatMap((part) => part.params),
  };
}

function harnessFilter(harness?: string): FilterPart {
  return harness
    ? {
        clause: "AND (json_extract(metadata_json, '$.harness') = ? OR source = ?)",
        params: [harness, `harness:${harness}`],
      }
    : { clause: '', params: [] };
}

function scopeFilter(scope?: LogScope): FilterPart {
  if (scope === undefined) return { clause: '', params: [] };
  if (scope.kind === 'chatroom')
    return {
      clause: "AND json_extract(metadata_json, '$.chatroomId') = ?",
      params: [scope.chatroomId],
    };
  return { clause: "AND json_extract(metadata_json, '$.chatroomId') IS NULL", params: [] };
}

function identityFilter(input: LogFilter): FilterPart {
  const conditions: FilterPart[] = [];
  if (input.source) conditions.push({ clause: 'AND source = ?', params: [input.source] });
  conditions.push(scopeFilter(input.scope));
  if (input.role)
    conditions.push({
      clause: "AND json_extract(metadata_json, '$.role') = ?",
      params: [input.role],
    });
  conditions.push(harnessFilter(input.harness));
  return combineFilters(conditions);
}

function rangeFilter(input: LogFilter): FilterPart {
  const conditions: FilterPart[] = [];
  if (input.fromTimestamp !== undefined)
    conditions.push({ clause: 'AND timestamp >= ?', params: [input.fromTimestamp] });
  if (input.toTimestamp !== undefined)
    conditions.push({ clause: 'AND timestamp <= ?', params: [input.toTimestamp] });
  return combineFilters(conditions);
}

function metadataFilter(input: LogFilter): FilterPart {
  return combineFilters([identityFilter(input), rangeFilter(input)]);
}

export function buildAfterIdQuery(
  input: LogFilter & { afterId?: number | undefined; limit?: number | undefined }
): SqlQuery {
  const filter = metadataFilter(input);
  return {
    sql: `SELECT * FROM log_entries WHERE ${['id > ?', filter.clause].filter(Boolean).join(' ')} ORDER BY id ASC LIMIT ?`,
    params: [input.afterId ?? 0, ...filter.params, clampLogLimit(input.limit)],
  };
}

export function buildHistoryQuery(
  input: LogFilter & { beforeId?: number | undefined; limit?: number | undefined }
): SqlQuery {
  const filter = metadataFilter(input);
  const before = input.beforeId ? 'AND id < ?' : '';
  return {
    sql: `SELECT * FROM log_entries WHERE ${['1=1', before, filter.clause]
      .filter(Boolean)
      .join(' ')} ORDER BY id DESC LIMIT ?`,
    params: [
      ...(input.beforeId ? [input.beforeId] : []),
      ...filter.params,
      clampLogLimit(input.limit),
    ],
  };
}

export function buildDimensionQueries(
  chatroomId: string,
  range: { fromTimestamp: number; toTimestamp: number },
  limit?: number | undefined
): { roles: SqlQuery; harnesses: SqlQuery; sources: SqlQuery } {
  const windowCte =
    'WITH w AS MATERIALIZED (SELECT metadata_json, source FROM log_entries ' +
    "WHERE json_extract(metadata_json, '$.chatroomId') = ? AND timestamp >= ? AND timestamp <= ?)";
  const params = [chatroomId, range.fromTimestamp, range.toTimestamp, clampLogLimit(limit)];
  return {
    roles: {
      sql: `${windowCte} SELECT DISTINCT json_extract(metadata_json, '$.role') AS v FROM w WHERE json_extract(metadata_json, '$.role') IS NOT NULL ORDER BY v LIMIT ?`,
      params,
    },
    harnesses: {
      sql: `${windowCte} SELECT DISTINCT json_extract(metadata_json, '$.harness') AS v FROM w WHERE json_extract(metadata_json, '$.harness') IS NOT NULL ORDER BY v LIMIT ?`,
      params,
    },
    sources: {
      sql: `${windowCte} SELECT DISTINCT substr(source, 9) AS v FROM w WHERE source LIKE 'harness:%' ORDER BY v LIMIT ?`,
      params,
    },
  };
}
