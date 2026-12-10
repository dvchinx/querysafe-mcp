import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Builds a tiny SQLite DB with public, sensitive and secret data. */
export function makeFixtureDb(): string {
  const path = join(mkdtempSync(join(tmpdir(), "querysafe-")), "fixture.db");
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, email TEXT, password_hash TEXT, country TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, total REAL);
    CREATE TABLE secrets (id INTEGER PRIMARY KEY, api_key TEXT);
    CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 100;
    INSERT INTO customers VALUES (1, 'Ana', 'ana@example.com', 'hash1', 'CO'), (2, 'John', 'john@example.com', 'hash2', 'US');
    INSERT INTO orders VALUES (1, 1, 50), (2, 1, 150), (3, 2, 300);
    INSERT INTO secrets VALUES (1, 'sk_live_123');
  `);
  db.close();
  return path;
}

export const fixturePolicy = {
  allowTables: ["customers", "orders", "big_orders"],
  denyColumns: ["customers.password_hash"],
  redactColumns: ["email"],
};
