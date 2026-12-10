import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { SqliteDriver } from "../src/drivers/sqlite.ts";
import { QueryRejected } from "../src/guard.ts";
import { Policy } from "../src/policy.ts";
import { fixturePolicy, makeFixtureDb } from "./helpers.ts";

describe("SqliteDriver guardrails", () => {
  let driver: SqliteDriver;
  before(() => {
    driver = new SqliteDriver(makeFixtureDb(), new Policy(fixturePolicy), 2);
  });
  after(() => driver.close());

  const rejects = (sql: string) => assert.rejects(driver.query(sql), QueryRejected, sql);

  it("answers allowed queries", async () => {
    const res = await driver.query("SELECT country, COUNT(*) AS n FROM customers GROUP BY country ORDER BY country");
    assert.deepEqual(res.rows, [
      { country: "CO", n: 1 },
      { country: "US", n: 1 },
    ]);
  });

  it("lists only allowed tables", async () => {
    assert.deepEqual(await driver.listTables(), ["big_orders", "customers", "orders"]);
  });

  it("blocks tables outside the allowlist, however they are referenced", async () => {
    await rejects("SELECT * FROM secrets");
    await rejects("SELECT c.name FROM customers c WHERE EXISTS (SELECT 1 FROM secrets)");
    await rejects("WITH s AS (SELECT api_key FROM secrets) SELECT * FROM s");
    await rejects("SELECT name FROM sqlite_schema");
  });

  it("blocks denied columns, including through aliases and expressions", async () => {
    await rejects("SELECT password_hash FROM customers");
    await rejects("SELECT upper(password_hash) AS x FROM customers");
    await rejects("SELECT name FROM customers WHERE password_hash = 'hash1'");
    await rejects("SELECT * FROM customers");
  });

  it("returns redacted columns as NULL even when aliased", async () => {
    const res = await driver.query("SELECT name, email AS contact, lower(email) AS e FROM customers WHERE id = 1");
    assert.deepEqual(res.rows, [{ name: "Ana", contact: null, e: null }]);
  });

  it("rejects writes, DDL, PRAGMA, ATTACH and multiple statements", async () => {
    await rejects("DELETE FROM orders");
    await rejects("UPDATE orders SET total = 0");
    await rejects("INSERT INTO orders VALUES (9, 1, 1)");
    await rejects("DROP TABLE orders");
    await rejects("PRAGMA table_info(secrets)");
    await rejects("ATTACH DATABASE '/tmp/x.db' AS x");
    await rejects("SELECT 1; DELETE FROM orders");
    const res = await driver.query("SELECT COUNT(*) AS n FROM orders");
    assert.equal(res.rows[0]?.n, 3, "data is untouched");
  });

  it("caps rows and reports truncation", async () => {
    const res = await driver.query("SELECT id FROM orders ORDER BY id");
    assert.equal(res.rows.length, 2);
    assert.equal(res.truncated, true);
  });

  it("describes tables without denied columns and marks redacted ones", async () => {
    const info = await driver.describeTable("customers");
    assert.deepEqual(
      info.columns.map((c) => [c.name, c.access]),
      [
        ["id", "allow"],
        ["name", "allow"],
        ["email", "redact"],
        ["country", "allow"],
      ],
    );
    await assert.rejects(driver.describeTable("secrets"), QueryRejected);
  });

  it("works through views of allowed tables", async () => {
    const res = await driver.query("SELECT id FROM big_orders ORDER BY id");
    assert.deepEqual(res.rows, [{ id: 2 }, { id: 3 }]);
  });
});
