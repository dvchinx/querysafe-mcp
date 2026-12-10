// Builds the demo database: a small, deterministic coffee-shop store with some
// sensitive data (customer emails/phones, staff salaries) to show off the guardrails.
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Policy that showcases the guardrails on the demo database. */
export const DEMO_POLICY = {
  allowTables: ["customers", "products", "orders", "order_items", "order_totals"],
  redactColumns: ["email", "phone"],
};

export function createDemoDb(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);

  let seed = 42;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const day = (d: Date) => d.toISOString().slice(0, 10);

  db.exec(`
  CREATE TABLE customers (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT,
    country TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE products (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, price REAL NOT NULL
  );
  CREATE TABLE orders (
    id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
    status TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE order_items (
    order_id INTEGER NOT NULL REFERENCES orders(id), product_id INTEGER NOT NULL REFERENCES products(id),
    quantity INTEGER NOT NULL, unit_price REAL NOT NULL, PRIMARY KEY (order_id, product_id)
  );
  CREATE TABLE staff_salaries (
    id INTEGER PRIMARY KEY, employee TEXT NOT NULL, role TEXT NOT NULL, salary_usd INTEGER NOT NULL
  );
  CREATE VIEW order_totals AS
    SELECT o.id AS order_id, o.customer_id, o.status, o.created_at,
           SUM(i.quantity * i.unit_price) AS total
      FROM orders o JOIN order_items i ON i.order_id = o.id
     GROUP BY o.id;
  `);

  const first = ["Ana", "Luis", "Maria", "John", "Emma", "Noah", "Sofia", "Liam", "Olivia", "Mateo", "Chloe", "Lucas"];
  const last = ["Garcia", "Smith", "Lopez", "Brown", "Martin", "Silva", "Taylor", "Rossi", "Muller", "Khan"];
  const countries = ["US", "US", "US", "CA", "UK", "DE", "ES", "MX", "CO", "BR"];
  const catalog: Record<string, Array<[string, number]>> = {
    Coffee: [["House Blend 1kg", 24], ["Colombian Single Origin", 19], ["Decaf Blend", 17], ["Espresso Roast", 21]],
    Equipment: [["Pour-over Kit", 39], ["Burr Grinder", 129], ["Gooseneck Kettle", 59], ["French Press", 34]],
    Accessories: [["Ceramic Mug", 14], ["Travel Tumbler", 27], ["Paper Filters x100", 6], ["Cleaning Tablets", 11]],
    Subscriptions: [["Monthly Coffee Box", 29], ["Quarterly Gear Box", 79]],
  };

  const insProduct = db.prepare("INSERT INTO products (name, category, price) VALUES (?, ?, ?)");
  for (const [category, items] of Object.entries(catalog)) {
    for (const [name, price] of items) insProduct.run(name, category, price);
  }
  const prices = db.prepare("SELECT id, price FROM products").all() as Array<{ id: number; price: number }>;

  const insCustomer = db.prepare(
    "INSERT INTO customers (name, email, phone, country, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const insOrder = db.prepare("INSERT INTO orders (customer_id, status, created_at) VALUES (?, ?, ?)");
  const insItem = db.prepare("INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)");

  db.exec("BEGIN");
  const start = new Date("2025-01-01").getTime();
  const span = new Date("2026-11-30").getTime() - start;
  for (let c = 1; c <= 400; c++) {
    const fn = pick(first);
    const ln = pick(last);
    const joined = new Date(start + rand() * span * 0.8);
    insCustomer.run(
      `${fn} ${ln}`,
      `${fn}.${ln}${c}@example.com`.toLowerCase(),
      `+1-555-${String(int(0, 9999)).padStart(4, "0")}`,
      pick(countries),
      day(joined),
    );
    const orders = rand() < 0.25 ? 0 : int(1, 9);
    for (let o = 0; o < orders; o++) {
      const when = new Date(joined.getTime() + rand() * (start + span - joined.getTime()));
      const status = pick(["delivered", "delivered", "delivered", "shipped", "processing", "refunded"]);
      const orderId = Number(insOrder.run(c, status, day(when)).lastInsertRowid);
      const used = new Set<number>();
      for (let i = int(1, 4); i > 0; i--) {
        const p = pick(prices);
        if (used.has(p.id)) continue;
        used.add(p.id);
        insItem.run(orderId, p.id, int(1, 3), p.price);
      }
    }
  }
  const insStaff = db.prepare("INSERT INTO staff_salaries (employee, role, salary_usd) VALUES (?, ?, ?)");
  for (const [e, r, s] of [
    ["A. Rivera", "CEO", 185000],
    ["B. Chen", "Head of Ops", 120000],
    ["C. Okafor", "Roaster", 62000],
    ["D. Novak", "Support", 48000],
  ] as const) {
    insStaff.run(e, r, s);
  }
  db.exec("COMMIT");

  db.close();
}
