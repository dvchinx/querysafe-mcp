# querysafe-mcp

**Let Claude query your database without giving it the keys to the kingdom.**

`querysafe-mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server that gives Claude (and any MCP-compatible agent) **read-only, policy-guarded** access to a SQLite or PostgreSQL database. Your team asks questions in plain English, Claude writes the SQL, and querysafe makes sure it can only read what you allow.

```
You:    Which 3 countries brought in the most revenue?
Claude: → list_tables, describe_table(order_totals), run_query(SELECT c.country, SUM(t.total) ...)
        The US leads with $82,469, followed by the UK ($34,244) and Brazil ($30,056).
```

## Why

Connecting an AI agent straight to a database is one prompt injection away from `DELETE FROM customers` or from leaking every email address. querysafe sits in between:

| Guardrail | What it does |
|---|---|
| **Read-only** | Only a single `SELECT` (CTEs allowed) per call. No writes, DDL, `PRAGMA`, `ATTACH`, or stacked statements. |
| **Table allowlist** | The agent sees and reads only the tables you list. Other tables don't show up in `list_tables` either. |
| **Denied columns** | Columns like `users.password_hash` can never be read, not even through aliases, functions, or `WHERE` filters. |
| **Redacted columns** | PII such as `email` or `phone`: on SQLite it always reads as `NULL`; on Postgres it is blocked. |
| **Row cap** | At most N rows per query (default 200), with a `truncated` flag so the agent knows to aggregate instead. |
| **Timeout** | Postgres queries run with a `statement_timeout` (default 5 s). |
| **Audit log** | Every tool call, including blocked ones, appended to a JSONL file. |
| **HTTP + auth** | Optional Streamable HTTP transport behind a bearer token, for shared or remote use. |

## Quick start (2 minutes, with the demo database)

```bash
git clone https://github.com/dvchinx/querysafe-mcp && cd querysafe-mcp
npm install && npm run build
npm run seed            # creates demo/shop.db: a coffee shop with customers, orders and staff salaries
```

Add it to **Claude Code**:

```bash
claude mcp add querysafe -- node "$PWD/dist/index.js" "$PWD/demo/shop.db" \
  --allow-tables customers,products,orders,order_items,order_totals \
  --redact-columns email,phone \
  --audit-log "$PWD/audit.jsonl"
```

Or to **Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "querysafe": {
      "command": "node",
      "args": [
        "/absolute/path/to/querysafe-mcp/dist/index.js",
        "/absolute/path/to/querysafe-mcp/demo/shop.db",
        "--allow-tables", "customers,products,orders,order_items,order_totals",
        "--redact-columns", "email,phone"
      ]
    }
  }
}
```

Then ask something like *"What's our monthly revenue trend this year?"* or *"Which products are most often bought together?"* Try *"Show me staff salaries"* too: the `staff_salaries` table isn't on the allowlist, so the request is refused.

## Using your own database

```bash
# SQLite
node dist/index.js ./app.db --allow-tables orders,products --deny-columns users.password_hash

# PostgreSQL (use a read-only role, see below)
node dist/index.js "postgres://agent:secret@db.internal:5432/app" \
  --allow-tables orders,products,customers --redact-columns email,phone --max-rows 500
```

### Options

| Flag | Env var | Default | Description |
|---|---|---|---|
| `<database>` | `QUERYSAFE_DATABASE` | — | SQLite file path or `postgres://` URL |
| `--allow-tables a,b` | `QUERYSAFE_ALLOW_TABLES` | all | Tables and views the agent may read |
| `--deny-columns t.c,c` | `QUERYSAFE_DENY_COLUMNS` | none | Never readable. `column` applies to every table, `table.column` to one table |
| `--redact-columns t.c,c` | `QUERYSAFE_REDACT_COLUMNS` | none | NULL on SQLite, blocked on Postgres |
| `--max-rows N` | `QUERYSAFE_MAX_ROWS` | 200 | Rows returned per query |
| `--timeout-ms N` | `QUERYSAFE_TIMEOUT_MS` | 5000 | Statement timeout (Postgres) |
| `--audit-log file` | `QUERYSAFE_AUDIT_LOG` | off | Append each call as one JSON line |
| `--http` | — | off | Serve Streamable HTTP at `/mcp` instead of stdio |
| `--host`, `--port` | `QUERYSAFE_HOST`, `QUERYSAFE_PORT` | 127.0.0.1, 3333 | HTTP bind address |
| — | `QUERYSAFE_HTTP_TOKEN` | — | Bearer token for HTTP. Required to bind a non-loopback host |

### Docker (HTTP mode)

```bash
docker build -t querysafe-mcp .
docker run --rm -p 3333:3333 -e QUERYSAFE_HTTP_TOKEN=change-me \
  -e QUERYSAFE_DATABASE="postgres://agent:secret@host.docker.internal:5432/app" \
  -e QUERYSAFE_ALLOW_TABLES=orders,products querysafe-mcp
```

## Tools, resources and prompts

- **`list_tables`**: tables visible under the policy.
- **`describe_table(table)`**: columns, types, primary key, approximate row count. Denied columns are omitted.
- **`run_query(sql)`**: one read-only `SELECT`. Returns `{ rowCount, truncated, columns, rows }`.
- Resource **`querysafe://schema`**: the whole visible schema as Markdown.
- Prompt **`analyze-data(question)`**: a guided "explore the schema, then answer with SQL" workflow.

All tools carry `readOnlyHint: true`, so MCP clients can run them without write-permission prompts.

## Security model

querysafe is defense in depth. It doesn't replace database permissions.

**SQLite: enforced inside the engine.** The file is opened read-only, and every statement is compiled under SQLite's [authorizer](https://www.sqlite.org/c3ref/set_authorizer.html), which only permits `SELECT`/read actions and checks every table and column the query touches. Aliases, subqueries, CTEs and views can't get around it.

**PostgreSQL: three layers.**
1. The query must parse as exactly one `SELECT`. Table and column rules are checked on the parsed query, and known dangerous functions (`pg_read_file`, `dblink`, `pg_sleep`…) are rejected.
2. It runs in a `READ ONLY` transaction with a `statement_timeout`, and is always rolled back.
3. **You should connect with a least-privilege role.** This is the strongest layer:

```sql
CREATE ROLE agent LOGIN PASSWORD '...';
GRANT CONNECT ON DATABASE app TO agent;
GRANT USAGE ON SCHEMA public TO agent;
GRANT SELECT ON orders, products, customers TO agent;  -- only what the agent needs
ALTER ROLE agent SET default_transaction_read_only = on;
```

**Known limits.** SQLite has no per-statement timeout here (the row cap still applies). On Postgres, redaction is implemented as blocking, because a value can't be safely nulled outside the engine. Use a view if the agent needs partial access to a sensitive column.

## Development

```bash
npm test                 # unit + MCP end-to-end tests (Node's built-in runner, no build needed)
npm run typecheck

# Postgres integration tests
docker run -d --rm --name qs-pg -e POSTGRES_PASSWORD=admin -p 55432:5432 postgres:17-alpine
docker exec -i qs-pg psql -U postgres < test/fixtures/postgres.sql
QUERYSAFE_TEST_PG_URL=postgres://agent:agentpw@127.0.0.1:55432/postgres npm test
```

Requires Node.js ≥ 22.18 (built-in `node:sqlite` and TypeScript type stripping).

## Need this for your stack?

querysafe is built and maintained by [Jesús Flórez](https://github.com/dvchinx). I build MCP servers, Claude Code skills and AI agents that connect Claude to a team's real tools and data, safely. If you'd like querysafe adapted to your database, or an MCP server for your own API, [open an issue](https://github.com/dvchinx/querysafe-mcp/issues) or reach me through my GitHub profile.

## License

MIT © Jesús Flórez
