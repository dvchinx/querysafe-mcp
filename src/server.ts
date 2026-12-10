import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { type AuditEntry, type AuditSink, noAudit } from "./audit.ts";
import type { Driver, TableInfo } from "./drivers/types.ts";
import { QueryRejected } from "./guard.ts";

export const VERSION = "0.1.0";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export interface ServerDeps {
  driver: Driver;
  maxRows: number;
  audit?: AuditSink;
}

export function createServer({ driver, maxRows, audit = noAudit }: ServerDeps): McpServer {
  const server = new McpServer(
    { name: "querysafe-mcp", version: VERSION },
    {
      instructions:
        `Read-only access to a ${driver.dialect === "sqlite" ? "SQLite" : "PostgreSQL"} database under a ` +
        `safety policy. Start with list_tables and describe_table, then use run_query with a single SELECT. ` +
        `Results are capped at ${maxRows} rows: aggregate (COUNT, SUM, GROUP BY) instead of fetching raw rows ` +
        `when answering questions about totals or trends.`,
    },
  );

  /** Runs a tool body with timing, auditing and agent-friendly errors. */
  async function guarded(
    entry: Omit<AuditEntry, "ok" | "ms">,
    body: () => Promise<{ result: CallToolResult; rows?: number; truncated?: boolean }>,
  ): Promise<CallToolResult> {
    const start = performance.now();
    try {
      const { result, rows, truncated } = await body();
      audit({ ...entry, ok: true, rows, truncated, ms: Math.round(performance.now() - start) });
      return result;
    } catch (err) {
      const message = (err as Error).message;
      audit({ ...entry, ok: false, error: message, ms: Math.round(performance.now() - start) });
      const prefix = err instanceof QueryRejected ? "Rejected by policy" : "Query failed";
      return { isError: true, content: [{ type: "text", text: `${prefix}: ${message}` }] };
    }
  }

  server.registerTool(
    "list_tables",
    {
      title: "List tables",
      description: "List the tables and views this agent is allowed to query.",
      annotations: READ_ONLY,
    },
    () =>
      guarded({ tool: "list_tables" }, async () => {
        const tables = await driver.listTables();
        return {
          rows: tables.length,
          result: {
            content: [{ type: "text", text: tables.length ? tables.join("\n") : "(no tables available)" }],
            structuredContent: { tables },
          },
        };
      }),
  );

  server.registerTool(
    "describe_table",
    {
      title: "Describe table",
      description:
        "Show a table's columns, types, primary key and approximate row count. Protected columns are omitted or marked.",
      inputSchema: { table: z.string().min(1).describe("Table name, as returned by list_tables") },
      annotations: READ_ONLY,
    },
    ({ table }) =>
      guarded({ tool: "describe_table", table }, async () => {
        const info = await driver.describeTable(table);
        return {
          result: {
            content: [{ type: "text", text: formatTable(info, driver.dialect) }],
            structuredContent: { ...info },
          },
        };
      }),
  );

  server.registerTool(
    "run_query",
    {
      title: "Run read-only SQL",
      description:
        `Run ONE read-only SELECT (CTEs allowed) and get the rows back as JSON. ` +
        `Writes, DDL, PRAGMA/ATTACH and multiple statements are rejected. At most ${maxRows} rows are returned; ` +
        `"truncated": true means there were more, so refine the query or aggregate.`,
      inputSchema: { sql: z.string().min(1).describe("A single SELECT statement") },
      annotations: READ_ONLY,
    },
    ({ sql }) =>
      guarded({ tool: "run_query", sql }, async () => {
        const res = await driver.query(sql);
        const payload = { rowCount: res.rows.length, truncated: res.truncated, columns: res.columns, rows: res.rows };
        return {
          rows: res.rows.length,
          truncated: res.truncated,
          result: {
            content: [{ type: "text", text: JSON.stringify(payload) }],
            structuredContent: payload,
          },
        };
      }),
  );

  server.registerResource(
    "schema",
    "querysafe://schema",
    {
      title: "Database schema",
      description: "Every table available to the agent, with its columns.",
      mimeType: "text/markdown",
    },
    async (uri) => {
      const tables = await driver.listTables();
      const parts = await Promise.all(tables.map(async (t) => formatTable(await driver.describeTable(t), driver.dialect)));
      return {
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: `# Schema\n\n${parts.join("\n\n")}` }],
      };
    },
  );

  server.registerPrompt(
    "analyze-data",
    {
      title: "Answer a question with the database",
      description: "Explore the schema and answer a business question with read-only SQL.",
      argsSchema: { question: z.string().describe("The question to answer") },
    },
    ({ question }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Answer this question using the database tools: "${question}".\n` +
              `1. Call list_tables, then describe_table for the relevant tables.\n` +
              `2. Write the smallest SELECT that answers it, preferring aggregates.\n` +
              `3. Reply with the answer first, then the SQL you used and any caveats (e.g. truncated results).`,
          },
        },
      ],
    }),
  );

  return server;
}

function formatTable(info: TableInfo, dialect: Driver["dialect"]): string {
  const redactNote = dialect === "sqlite" ? "redacted: always NULL" : "protected: cannot be queried";
  const lines = info.columns.map((c) => {
    const flags = [c.primaryKey ? "PK" : "", c.nullable ? "" : "NOT NULL", c.access === "redact" ? redactNote : ""]
      .filter(Boolean)
      .join(", ");
    return `- ${c.name} ${c.type}${flags ? ` (${flags})` : ""}`;
  });
  const count = info.rowCount === null ? "unknown" : `~${info.rowCount}`;
  return `## ${info.name}\nRows: ${count}\n${lines.join("\n")}`;
}
