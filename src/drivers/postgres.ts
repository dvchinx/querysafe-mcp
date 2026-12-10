import pg from "pg";
import { cleanSql, enforcePolicyStatically, parseSelect, QueryRejected } from "../guard.ts";
import { bareName, type Policy } from "../policy.ts";
import type { ColumnInfo, Driver, QueryResult, TableInfo } from "./types.ts";

/**
 * Postgres driver. Defense in depth:
 *  1. the query must parse as exactly one SELECT, and table/column rules are checked
 *     on the parsed query (redacted columns are blocked: Postgres can't null them for us),
 *  2. it runs inside a READ ONLY transaction with a statement timeout, then rolls back,
 *  3. you should still connect with a read-only role (see README): the database's own
 *     privileges are the strongest guarantee.
 */
export class PostgresDriver implements Driver {
  readonly dialect = "postgresql" as const;
  private readonly pool: pg.Pool;

  private readonly policy: Policy;
  private readonly maxRows: number;
  private readonly timeoutMs: number;

  constructor(url: string, policy: Policy, maxRows: number, timeoutMs: number) {
    this.policy = policy;
    this.maxRows = maxRows;
    this.timeoutMs = timeoutMs;
    this.pool = new pg.Pool({ connectionString: url, max: 4 });
  }

  async listTables(): Promise<string[]> {
    const { rows } = await this.pool.query<{ name: string }>(
      `SELECT CASE WHEN table_schema = 'public' THEN table_name ELSE table_schema || '.' || table_name END AS name
         FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        ORDER BY 1`,
    );
    return rows.map((r) => r.name).filter((t) => this.policy.isTableAllowed(t));
  }

  async describeTable(table: string): Promise<TableInfo> {
    const name = (await this.listTables()).find((t) => t.toLowerCase() === table.toLowerCase());
    if (!name) throw new QueryRejected(`Table "${table}" does not exist or is not available to this agent.`);
    const [schema, rel] = name.includes(".") ? name.split(".", 2) : ["public", name];

    const { rows } = await this.pool.query<{ column_name: string; data_type: string; is_nullable: string; pk: boolean }>(
      `SELECT c.column_name, c.data_type, c.is_nullable,
              EXISTS (SELECT 1 FROM information_schema.key_column_usage k
                        JOIN information_schema.table_constraints tc
                          ON tc.constraint_name = k.constraint_name AND tc.table_schema = k.table_schema
                       WHERE tc.constraint_type = 'PRIMARY KEY' AND k.table_schema = c.table_schema
                         AND k.table_name = c.table_name AND k.column_name = c.column_name) AS pk
         FROM information_schema.columns c
        WHERE c.table_schema = $1 AND c.table_name = $2
        ORDER BY c.ordinal_position`,
      [schema, rel],
    );
    const columns: ColumnInfo[] = [];
    for (const c of rows) {
      const access = this.policy.columnAccess(name, c.column_name);
      if (access === "deny") continue;
      columns.push({
        name: c.column_name,
        type: c.data_type,
        nullable: c.is_nullable === "YES",
        primaryKey: c.pk,
        access,
      });
    }
    const est = await this.pool.query<{ n: string }>(
      "SELECT reltuples::bigint AS n FROM pg_class WHERE oid = to_regclass($1)",
      [`"${schema}"."${rel}"`],
    );
    const n = est.rows[0] ? Number(est.rows[0].n) : -1;
    return { name, columns, rowCount: n >= 0 ? n : null };
  }

  async query(sql: string): Promise<QueryResult> {
    const parsed = parseSelect(sql, "postgresql", true)!;
    enforcePolicyStatically(parsed, this.policy, sql, await this.columnsOf(parsed.tables));

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      await client.query(`SET LOCAL statement_timeout = ${Math.floor(this.timeoutMs)}`);
      const res = await client.query({
        text: `SELECT * FROM (${cleanSql(sql)}) AS querysafe_q LIMIT ${this.maxRows + 1}`,
        rowMode: "array",
      });
      const columns = res.fields.map((f) => f.name);
      const truncated = res.rows.length > this.maxRows;
      const rows = (res.rows as unknown[][]).slice(0, this.maxRows).map((r) =>
        Object.fromEntries(columns.map((c, i) => [c, jsonSafe(r[i])])),
      );
      return { columns, rows, truncated };
    } catch (err) {
      const msg = (err as Error).message;
      if (/read-only transaction|permission denied|statement timeout/i.test(msg)) {
        throw new QueryRejected(`Blocked: ${msg}`);
      }
      throw err;
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  }

  /** Column names of the given tables, keyed by bare lowercase table name. */
  private async columnsOf(tables: string[]): Promise<Map<string, string[]>> {
    const names = [...new Set(tables.map(bareName))];
    const map = new Map<string, string[]>();
    if (!names.length) return map;
    const { rows } = await this.pool.query<{ t: string; c: string }>(
      `SELECT lower(table_name) AS t, column_name AS c FROM information_schema.columns
        WHERE lower(table_name) = ANY($1) AND table_schema NOT IN ('pg_catalog', 'information_schema')`,
      [names],
    );
    for (const { t, c } of rows) map.set(t, [...(map.get(t) ?? []), c]);
    return map;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

function jsonSafe(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (Buffer.isBuffer(v)) return `<${v.byteLength} bytes>`;
  return v;
}
