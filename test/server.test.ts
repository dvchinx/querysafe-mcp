import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AuditEntry } from "../src/audit.ts";
import { SqliteDriver } from "../src/drivers/sqlite.ts";
import { Policy } from "../src/policy.ts";
import { createServer } from "../src/server.ts";
import { fixturePolicy, makeFixtureDb } from "./helpers.ts";

describe("MCP server end to end", () => {
  const audit: AuditEntry[] = [];
  let client: Client;
  let driver: SqliteDriver;

  before(async () => {
    const policy = new Policy(fixturePolicy);
    driver = new SqliteDriver(makeFixtureDb(), policy, 50);
    const server = createServer({ driver, maxRows: 50, audit: (e) => audit.push(e) });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test", version: "1.0.0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  });
  after(async () => {
    await client.close();
    await driver.close();
  });

  it("exposes three read-only tools", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["describe_table", "list_tables", "run_query"]);
    assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
  });

  it("runs a query and returns structured rows", async () => {
    const res = await client.callTool({ name: "run_query", arguments: { sql: "SELECT SUM(total) AS revenue FROM orders" } });
    assert.equal(res.isError, undefined);
    assert.deepEqual((res.structuredContent as { rows: unknown[] }).rows, [{ revenue: 500 }]);
  });

  it("turns policy violations into tool errors the agent can read", async () => {
    const res = await client.callTool({ name: "run_query", arguments: { sql: "SELECT * FROM secrets" } });
    assert.equal(res.isError, true);
    const text = (res.content as Array<{ text: string }>)[0]?.text ?? "";
    assert.match(text, /^Rejected by policy/);
    assert.doesNotMatch(text, /sk_live/);
  });

  it("audits every call", () => {
    const last = audit.at(-1);
    assert.equal(last?.tool, "run_query");
    assert.equal(last?.ok, false);
    assert.equal(last?.sql, "SELECT * FROM secrets");
  });

  it("serves the schema resource without protected columns", async () => {
    const res = await client.readResource({ uri: "querysafe://schema" });
    const text = (res.contents[0] as { text: string }).text;
    assert.match(text, /## customers/);
    assert.doesNotMatch(text, /password_hash|secrets/);
  });
});
