import type { ColumnAccess } from "../policy.ts";

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  /** "redact" columns are visible in the schema but always read as NULL (or are blocked). */
  access: Exclude<ColumnAccess, "deny">;
}

export interface TableInfo {
  name: string;
  columns: ColumnInfo[];
  rowCount: number | null;
}

export interface QueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  /** True when more rows existed than the configured limit. */
  truncated: boolean;
}

export interface Driver {
  readonly dialect: "sqlite" | "postgresql";
  /** Tables visible under the policy. */
  listTables(): Promise<string[]>;
  /** Throws QueryRejected for tables outside the policy. Denied columns are omitted. */
  describeTable(table: string): Promise<TableInfo>;
  /** Runs one read-only SELECT under the policy. Throws QueryRejected on violations. */
  query(sql: string): Promise<QueryResult>;
  close(): Promise<void>;
}
