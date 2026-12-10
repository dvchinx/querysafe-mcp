import sqlParser from "node-sql-parser";
import { bareName, type Policy } from "./policy.ts";

const parser = new sqlParser.Parser();

export type Dialect = "sqlite" | "postgresql";

/** A query the policy refused. Its message is safe to show to the agent. */
export class QueryRejected extends Error {
  override name = "QueryRejected";
}

export interface ParsedSelect {
  /** Real tables read by the query (CTE names removed). */
  tables: string[];
  /** Column references as [table | null, column]; column "*" means a star select. */
  columns: Array<[string | null, string]>;
}

/** Removes trailing semicolons/whitespace so a single statement isn't mistaken for two. */
export function cleanSql(sql: string): string {
  return sql.trim().replace(/;+\s*$/, "").trim();
}

/**
 * Parses `sql` and verifies it is exactly one SELECT (CTEs allowed).
 * Throws QueryRejected otherwise. Returns null when `strict` is false and the
 * parser doesn't understand the dialect-specific syntax (the engine guard still applies).
 */
export function parseSelect(sql: string, dialect: Dialect, strict: boolean): ParsedSelect | null {
  const text = cleanSql(sql);
  if (!text) throw new QueryRejected("Empty query.");

  let ast;
  try {
    ast = parser.astify(text, { database: dialect });
  } catch {
    if (strict) {
      throw new QueryRejected(
        "Could not parse the query. Only a single read-only SELECT statement is accepted.",
      );
    }
    return null;
  }

  const statements = Array.isArray(ast) ? ast : [ast];
  if (statements.length !== 1) {
    throw new QueryRejected("Send exactly one statement per call.");
  }
  const stmt = statements[0] as { type?: string; with?: Array<{ name: { value?: string } | string }> | null };
  if (stmt.type !== "select") {
    throw new QueryRejected(`Only read-only SELECT queries are allowed (got ${String(stmt.type).toUpperCase()}).`);
  }

  const cteNames = new Set(
    (stmt.with ?? []).map((w) => bareName(typeof w.name === "string" ? w.name : (w.name.value ?? ""))),
  );

  const tables = new Set<string>();
  for (const entry of parser.tableList(text, { database: dialect })) {
    const [kind, , table] = entry.split("::");
    if (kind !== "select") throw new QueryRejected("Only read-only SELECT queries are allowed.");
    if (table && !cteNames.has(bareName(table))) tables.add(table);
  }

  const columns: Array<[string | null, string]> = parser
    .columnList(text, { database: dialect })
    .map((entry) => {
      const [, table, column] = entry.split("::");
      return [table && table !== "null" ? table : null, column === "(.*)" ? "*" : (column ?? "")];
    });

  return { tables: [...tables], columns };
}

const DANGEROUS_PG_FUNCTIONS =
  /\b(pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|lo_import|lo_export|lo_get|dblink\w*|pg_terminate_backend|pg_cancel_backend|set_config|pg_reload_conf|pg_rotate_logfile|pg_sleep\w*|query_to_xml\w*|xpath)\s*\(/i;

/**
 * Policy check for engines that can't enforce table/column rules themselves (Postgres).
 * Redacted columns are treated as denied: without engine support, a value can leak
 * through aliases, expressions or WHERE filters, so blocking is the only safe option.
 */
export function enforcePolicyStatically(
  parsed: ParsedSelect,
  policy: Policy,
  sql: string,
  /** Known columns per table (bare lowercase name). Lets "SELECT *" through when it is provably safe. */
  schema?: Map<string, string[]>,
): void {
  const fn = DANGEROUS_PG_FUNCTIONS.exec(sql);
  if (fn) throw new QueryRejected(`Function ${fn[1]} is not allowed.`);

  for (const table of parsed.tables) {
    if (!policy.isTableAllowed(table)) {
      throw new QueryRejected(`Table "${bareName(table)}" is not available to this agent.`);
    }
  }

  const blocked = (table: string, column: string) => policy.columnAccess(table, column) !== "allow";
  for (const [table, column] of parsed.columns) {
    const candidates = table ? [table] : parsed.tables;
    if (column === "*") {
      // "*" is fine only if we know the table's columns and none is protected.
      const unsafe = (t: string) => {
        const cols = schema?.get(bareName(t));
        return cols ? cols.some((c) => blocked(t, c)) : policy.hasColumnRulesFor(t);
      };
      if (candidates.some(unsafe)) {
        throw new QueryRejected(
          "SELECT * is not allowed on tables with protected columns. List the columns explicitly.",
        );
      }
      continue;
    }
    const hit = candidates.find((t) => blocked(t, column));
    if (hit) throw new QueryRejected(`Column "${bareName(hit)}.${column}" is protected.`);
  }
}
