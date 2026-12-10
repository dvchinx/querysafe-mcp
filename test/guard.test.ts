import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { enforcePolicyStatically, parseSelect, QueryRejected } from "../src/guard.ts";
import { Policy } from "../src/policy.ts";
import { fixturePolicy } from "./helpers.ts";

const policy = new Policy(fixturePolicy);
const schema = new Map([
  ["customers", ["id", "name", "email", "password_hash", "country"]],
  ["orders", ["id", "customer_id", "total"]],
]);
const check = (sql: string) => enforcePolicyStatically(parseSelect(sql, "postgresql", true)!, policy, sql, schema);
const rejects = (sql: string) => assert.throws(() => check(sql), QueryRejected, sql);

describe("static guard (Postgres)", () => {
  it("accepts plain and CTE selects on allowed tables", () => {
    check("SELECT name, country FROM customers;");
    check("WITH t AS (SELECT customer_id, SUM(total) s FROM orders GROUP BY 1) SELECT c.name, t.s FROM t JOIN customers c ON c.id = t.customer_id");
  });

  it("rejects anything that is not exactly one SELECT", () => {
    rejects("UPDATE orders SET total = 0");
    rejects("DELETE FROM orders");
    rejects("SELECT 1; SELECT 2");
    rejects("DROP TABLE orders");
    rejects("this is not sql");
  });

  it("rejects tables outside the allowlist", () => {
    rejects("SELECT * FROM secrets");
    rejects("SELECT name FROM customers WHERE id IN (SELECT id FROM secrets)");
  });

  it("rejects denied and redacted columns anywhere in the query", () => {
    rejects("SELECT password_hash FROM customers");
    rejects("SELECT email AS e FROM customers");
    rejects("SELECT name FROM customers WHERE email LIKE '%@example.com'");
  });

  it("rejects SELECT * on tables with protected columns, but not elsewhere", () => {
    rejects("SELECT * FROM customers");
    check("SELECT * FROM orders");
  });

  it("is conservative with SELECT * when the schema is unknown", () => {
    const sql = "SELECT * FROM orders";
    assert.throws(() => enforcePolicyStatically(parseSelect(sql, "postgresql", true)!, policy, sql), QueryRejected);
  });

  it("rejects dangerous server functions", () => {
    rejects("SELECT pg_read_file('/etc/passwd')");
    rejects("SELECT pg_sleep(100)");
  });
});
