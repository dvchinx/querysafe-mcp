-- Fixture for test/postgres.test.ts. Load with:
--   docker exec -i qs-pg psql -U postgres < test/fixtures/postgres.sql
CREATE TABLE customers (id int primary key, name text, email text, password_hash text, country text);
CREATE TABLE orders (id int primary key, customer_id int, total numeric);
CREATE TABLE secrets (id int primary key, api_key text);
INSERT INTO customers VALUES (1,'Ana','ana@example.com','h1','CO'),(2,'John','john@example.com','h2','US');
INSERT INTO orders VALUES (1,1,50),(2,1,150),(3,2,300);
INSERT INTO secrets VALUES (1,'sk_live_123');
CREATE ROLE agent LOGIN PASSWORD 'agentpw';
GRANT SELECT ON customers, orders TO agent;
