import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DEMO_POLICY } from "./demo.ts";

export interface Config {
  /** SQLite file path or a postgres:// URL. */
  database: string;
  allowTables?: string[];
  denyColumns: string[];
  redactColumns: string[];
  maxRows: number;
  timeoutMs: number;
  auditLog?: string;
  http: boolean;
  host: string;
  port: number;
  httpToken?: string;
  /** Use (and create if missing) the bundled demo database. */
  demo: boolean;
}

export const USAGE = `Usage: querysafe-mcp <database> [options]
       querysafe-mcp --demo        Try it with a sample coffee-shop database

  <database>                SQLite file path or postgres://user:pass@host/db
                            (or set QUERYSAFE_DATABASE)

Options (each also readable from the env var in brackets):
  --allow-tables a,b        Only these tables are visible        [QUERYSAFE_ALLOW_TABLES]
  --deny-columns t.c,c      Columns that can never be read       [QUERYSAFE_DENY_COLUMNS]
  --redact-columns t.c,c    Columns returned as NULL             [QUERYSAFE_REDACT_COLUMNS]
  --max-rows 200            Max rows returned per query          [QUERYSAFE_MAX_ROWS]
  --timeout-ms 5000         Statement timeout (Postgres)         [QUERYSAFE_TIMEOUT_MS]
  --audit-log path.jsonl    Append every call to a JSONL file    [QUERYSAFE_AUDIT_LOG]
  --http                    Serve Streamable HTTP instead of stdio
  --host 127.0.0.1          HTTP bind address                    [QUERYSAFE_HOST]
  --port 3333               HTTP port                            [QUERYSAFE_PORT]
                            Bearer token for HTTP mode           [QUERYSAFE_HTTP_TOKEN]
  -h, --help                Show this help`;

const list = (v: string | undefined) =>
  v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined;

function int(v: string | undefined, fallback: number, name: string): number {
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer, got "${v}"`);
  return n;
}

export function loadConfig(argv: string[], env: NodeJS.ProcessEnv = process.env): Config | "help" {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      "allow-tables": { type: "string" },
      "deny-columns": { type: "string" },
      "redact-columns": { type: "string" },
      "max-rows": { type: "string" },
      "timeout-ms": { type: "string" },
      "audit-log": { type: "string" },
      http: { type: "boolean" },
      host: { type: "string" },
      port: { type: "string" },
      demo: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return "help";

  const demo = values.demo ?? false;
  const database = positionals[0] ?? env.QUERYSAFE_DATABASE ?? (demo ? join(tmpdir(), "querysafe-demo", "shop.db") : undefined);
  if (!database) throw new Error("Missing <database>. Run with --help for usage, or try --demo.");

  return {
    database,
    allowTables: list(values["allow-tables"] ?? env.QUERYSAFE_ALLOW_TABLES) ?? (demo ? DEMO_POLICY.allowTables : undefined),
    denyColumns: list(values["deny-columns"] ?? env.QUERYSAFE_DENY_COLUMNS) ?? [],
    redactColumns: list(values["redact-columns"] ?? env.QUERYSAFE_REDACT_COLUMNS) ?? (demo ? DEMO_POLICY.redactColumns : []),
    maxRows: int(values["max-rows"] ?? env.QUERYSAFE_MAX_ROWS, 200, "--max-rows"),
    timeoutMs: int(values["timeout-ms"] ?? env.QUERYSAFE_TIMEOUT_MS, 5000, "--timeout-ms"),
    auditLog: values["audit-log"] ?? env.QUERYSAFE_AUDIT_LOG,
    http: values.http ?? false,
    host: values.host ?? env.QUERYSAFE_HOST ?? "127.0.0.1",
    port: int(values.port ?? env.QUERYSAFE_PORT, 3333, "--port"),
    httpToken: env.QUERYSAFE_HTTP_TOKEN || undefined,
    demo,
  };
}

/** Hides the password of a postgres URL for logs. */
export function redactUrl(database: string): string {
  return database.replace(/(postgres(?:ql)?:\/\/[^:/@]+:)[^@]*@/i, "$1****@");
}
