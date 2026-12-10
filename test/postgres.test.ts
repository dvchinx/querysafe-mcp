// Integration tests against a real Postgres. Skipped unless QUERYSAFE_TEST_PG_URL is set.
// See CONTRIBUTING notes in README for the docker one-liner and fixture SQL.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PostgresDriver } from "../src/drivers/postgres.ts";
import { QueryRejected } from "../src/guard.ts";
import { Policy } from "../src/policy.ts";
import { fixturePolicy } from "./helpers.ts";

const url = process.env.QUERYSAFE_TEST_PG_URL;

describe("PostgresDriver guardrails", { skip: !url && "set QUERYSAFE_TEST_PG_URL to run" }, () => {
  let driver: PostgresDriver;
  before(() => {
    driver = new PostgresDriver(url!, new Policy({ ...fixturePolicy, allowTables: ["customers", "orders"] }), 2, 1000);
  });
  after(() => driver.close());

  const rejects = (sql: string) => assert.rejects(driver.query(sql), QueryRejected, sql);

  it("answers allowed queries", async () => {
    const res = await driver.query("SELECT country, COUNT(*)::int AS n FROM customers GROUP BY country ORDER BY country");
    assert.deepEqual(res.rows, [
      { country: "CO", n: 1 },
      { country: "US", n: 1 },
    ]);
  });

  it("allows SELECT * on tables without protected columns and caps rows", async () => {
    const res = await driver.query("SELECT * FROM orders ORDER BY id");
    assert.deepEqual(res.columns, ["id", "customer_id", "total"]);
    assert.equal(res.rows.length, 2);
    assert.equal(res.truncated, true);
  });

  it("blocks writes, other tables, protected columns and dangerous functions", async () => {
    await rejects("DELETE FROM orders");
    await rejects("SELECT * FROM secrets");
    await rejects("SELECT * FROM customers");
    await rejects("SELECT email FROM customers");
    await rejects("SELECT pg_read_file('/etc/passwd')");
  });

  it("enforces the statement timeout", async () => {
    await rejects("SELECT COUNT(*) FROM generate_series(1, 100000000) a, generate_series(1, 10) b");
  });

  it("lists and describes only what the policy allows", async () => {
    assert.deepEqual(await driver.listTables(), ["customers", "orders"]);
    const info = await driver.describeTable("customers");
    assert.deepEqual(
      info.columns.map((c) => c.name),
      ["id", "name", "email", "country"],
    );
  });
});
