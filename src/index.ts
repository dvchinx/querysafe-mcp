#!/usr/bin/env node
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { fileAudit } from "./audit.ts";
import { type Config, loadConfig, redactUrl, USAGE } from "./config.ts";
import { createDemoDb } from "./demo.ts";
import { PostgresDriver } from "./drivers/postgres.ts";
import { SqliteDriver } from "./drivers/sqlite.ts";
import type { Driver } from "./drivers/types.ts";
import { Policy } from "./policy.ts";
import { createServer, VERSION } from "./server.ts";

// stdout belongs to the MCP protocol in stdio mode, so all logs go to stderr.
const log = (msg: string) => console.error(`[querysafe] ${msg}`);

function createDriver(cfg: Config, policy: Policy): Driver {
  if (/^postgres(ql)?:\/\//i.test(cfg.database)) {
    return new PostgresDriver(cfg.database, policy, cfg.maxRows, cfg.timeoutMs);
  }
  if (!existsSync(cfg.database)) throw new Error(`SQLite file not found: ${cfg.database}`);
  return new SqliteDriver(cfg.database, policy, cfg.maxRows);
}

function tokenMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.replace(/^Bearer\s+/i, "") ?? "");
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function serveHttp(cfg: Config, makeServer: () => ReturnType<typeof createServer>): Promise<void> {
  const loopback = ["127.0.0.1", "localhost", "::1"].includes(cfg.host);
  if (!loopback && !cfg.httpToken) {
    throw new Error("Refusing to listen on a non-loopback address without QUERYSAFE_HTTP_TOKEN.");
  }

  const http = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, version: VERSION }));
      return;
    }
    if (!req.url?.startsWith("/mcp")) {
      res.writeHead(404).end();
      return;
    }
    if (cfg.httpToken && !tokenMatches(req.headers.authorization, cfg.httpToken)) {
      res.writeHead(401, { "www-authenticate": "Bearer" }).end();
      return;
    }
    // Stateless mode: a fresh server/transport pair per request; the DB driver is shared.
    const server = makeServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      log(`HTTP request failed: ${(err as Error).message}`);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });

  await new Promise<void>((resolve) => http.listen(cfg.port, cfg.host, resolve));
  log(`listening on http://${cfg.host}:${cfg.port}/mcp${cfg.httpToken ? " (bearer token required)" : ""}`);
}

async function main(): Promise<void> {
  const cfg = loadConfig(process.argv.slice(2));
  if (cfg === "help") {
    console.error(USAGE);
    return;
  }
  if (cfg.demo && !existsSync(cfg.database)) {
    createDemoDb(cfg.database);
    log(`created demo database at ${cfg.database}`);
  }
  const policy = new Policy(cfg);
  const driver = createDriver(cfg, policy);
  const audit = cfg.auditLog ? fileAudit(cfg.auditLog) : undefined;
  const makeServer = () => createServer({ driver, maxRows: cfg.maxRows, audit });

  log(`v${VERSION} · ${driver.dialect} · ${redactUrl(cfg.database)} · ${policy.describe()} · max ${cfg.maxRows} rows`);

  const shutdown = async () => {
    await driver.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  if (cfg.http) {
    await serveHttp(cfg, makeServer);
  } else {
    await makeServer().connect(new StdioServerTransport());
  }
}

main().catch((err) => {
  log((err as Error).message);
  process.exit(1);
});
