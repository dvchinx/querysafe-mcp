import { constants, DatabaseSync } from "node:sqlite";
import { cleanSql, parseSelect, QueryRejected } from "../guard.ts";
import type { Policy } from "../policy.ts";
import type { ColumnInfo, Driver, QueryResult, TableInfo } from "./types.ts";

const ALLOWED_ACTIONS = new Set([
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_RECURSIVE,
]);

/**
 * SQLite driver. Rules are enforced inside the engine through SQLite's authorizer,
 * so they hold no matter how the query is written (aliases, subqueries, CTEs, views):
 *  - the file is opened read-only,
 *  - only SELECT/READ/FUNCTION/RECURSIVE actions are authorized (no PRAGMA, ATTACH, writes),
 *  - reads of non-allowed tables or denied columns abort the query,
 *  - reads of redacted columns return NULL.
 */
export class SqliteDriver implements Driver {
  readonly dialect = "sqlite" as const;
  private readonly guarded: DatabaseSync;
  /** Separate connection without the authorizer, used only for schema introspection. */
  private readonly meta: DatabaseSync;

  private readonly policy: Policy;
  private readonly maxRows: number;

  constructor(path: string, policy: Policy, maxRows: number) {
    this.policy = policy;
    this.maxRows = maxRows;
    this.meta = new DatabaseSync(path, { readOnly: true });
    this.guarded = new DatabaseSync(path, { readOnly: true });
    this.guarded.setAuthorizer((action, arg1, arg2) => this.authorize(action, arg1, arg2));
  }

  private authorize(action: number, table: string | null, column: string | null): number {
    if (!ALLOWED_ACTIONS.has(action)) return constants.SQLITE_DENY;
    if (action !== constants.SQLITE_READ || !table) return constants.SQLITE_OK;
    // With an allowlist, internal tables (sqlite_schema...) are hidden too, so the agent
    // can't discover tables it isn't allowed to see.
    if (!this.policy.isTableAllowed(table)) return constants.SQLITE_DENY;
    switch (this.policy.columnAccess(table, column ?? "")) {
      case "deny":
        return constants.SQLITE_DENY;
      case "redact":
        return constants.SQLITE_IGNORE;
      default:
        return constants.SQLITE_OK;
    }
  }

  async listTables(): Promise<string[]> {
    const rows = this.meta
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    return rows.map((r) => r.name).filter((t) => this.policy.isTableAllowed(t));
  }

  async describeTable(table: string): Promise<TableInfo> {
    const name = (await this.listTables()).find((t) => t.toLowerCase() === table.toLowerCase());
    if (!name) throw new QueryRejected(`Table "${table}" does not exist or is not available to this agent.`);

    const pragma = this.meta.prepare("SELECT * FROM pragma_table_info(?)").all(name) as Array<{
      name: string;
      type: string;
      notnull: number;
      pk: number;
    }>;
    const columns: ColumnInfo[] = [];
    for (const c of pragma) {
      const access = this.policy.columnAccess(name, c.name);
      if (access === "deny") continue;
      columns.push({ name: c.name, type: c.type || "ANY", nullable: c.notnull === 0, primaryKey: c.pk > 0, access });
    }
    const quoted = `"${name.replace(/"/g, '""')}"`;
    const { n } = this.meta.prepare(`SELECT COUNT(*) AS n FROM ${quoted}`).get() as { n: number };
    return { name, columns, rowCount: Number(n) };
  }

  async query(sql: string): Promise<QueryResult> {
    // Friendly early errors; the authorizer is the real guarantee.
    parseSelect(sql, "sqlite", false);

    let stmt;
    try {
      stmt = this.guarded.prepare(cleanSql(sql));
    } catch (err) {
      throw toRejection(err);
    }
    const columns = stmt.columns().map((c) => c.name);
    const rows: Record<string, unknown>[] = [];
    let truncated = false;
    try {
      for (const row of stmt.iterate()) {
        if (rows.length === this.maxRows) {
          truncated = true;
          break;
        }
        rows.push(normalize(row as Record<string, unknown>));
      }
    } catch (err) {
      throw toRejection(err);
    }
    return { columns, rows, truncated };
  }

  async close(): Promise<void> {
    this.guarded.close();
    this.meta.close();
  }
}

function toRejection(err: unknown): Error {
  const msg = (err as Error).message ?? String(err);
  if (/prohibited|not authorized/i.test(msg)) {
    return new QueryRejected("The query reads a table or column this agent is not allowed to access.");
  }
  if (/readonly|read-only/i.test(msg)) return new QueryRejected("The database is read-only.");
  return err as Error;
}

/** Makes rows JSON-safe (BigInt and binary values). */
function normalize(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === "bigint") out[k] = Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
    else if (v instanceof Uint8Array) out[k] = `<${v.byteLength} bytes>`;
    else out[k] = v;
  }
  return out;
}
