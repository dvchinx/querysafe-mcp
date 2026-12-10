// Creates demo/shop.db for local development (npm run seed).
import { DatabaseSync } from "node:sqlite";
import { createDemoDb } from "../src/demo.ts";

const path = process.argv[2] ?? "demo/shop.db";
createDemoDb(path);
const db = new DatabaseSync(path, { readOnly: true });
const counts = db
  .prepare(
    "SELECT (SELECT COUNT(*) FROM products) AS products, (SELECT COUNT(*) FROM customers) AS customers, (SELECT COUNT(*) FROM orders) AS orders, (SELECT COUNT(*) FROM order_items) AS items",
  )
  .get();
db.close();
console.log(`Created ${path}:`, counts);
