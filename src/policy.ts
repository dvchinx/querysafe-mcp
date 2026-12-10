export type ColumnAccess = "allow" | "deny" | "redact";

export interface PolicyOptions {
  /** Tables the agent may read. `undefined` means every table. */
  allowTables?: string[];
  /** Columns that can never be read. Format: `table.column` or `column` (any table). */
  denyColumns?: string[];
  /** Columns whose values are replaced with NULL. Same format as `denyColumns`. */
  redactColumns?: string[];
}

const norm = (s: string) => s.trim().toLowerCase();

/** Strips a schema prefix and quotes: `"public"."Orders"` -> `orders`. */
export function bareName(name: string): string {
  const parts = name.split(".");
  return norm((parts[parts.length - 1] ?? name).replace(/^["`[]|["`\]]$/g, ""));
}

export class Policy {
  private readonly allow?: Set<string>;
  private readonly deny: string[];
  private readonly redact: string[];

  constructor(opts: PolicyOptions = {}) {
    this.allow = opts.allowTables?.length ? new Set(opts.allowTables.map(bareName)) : undefined;
    this.deny = (opts.denyColumns ?? []).map(norm).filter(Boolean);
    this.redact = (opts.redactColumns ?? []).map(norm).filter(Boolean);
  }

  get restrictsTables(): boolean {
    return this.allow !== undefined;
  }

  isTableAllowed(table: string): boolean {
    return this.allow === undefined || this.allow.has(bareName(table));
  }

  columnAccess(table: string, column: string): ColumnAccess {
    const t = bareName(table);
    const c = norm(column);
    const hit = (rules: string[]) => rules.some((r) => r === c || r === `${t}.${c}`);
    if (hit(this.deny)) return "deny";
    if (hit(this.redact)) return "redact";
    return "allow";
  }

  /** True if any deny/redact rule could apply to a column of `table`. */
  hasColumnRulesFor(table: string): boolean {
    const t = bareName(table);
    return [...this.deny, ...this.redact].some((r) => !r.includes(".") || r.startsWith(`${t}.`));
  }

  describe(): string {
    return [
      `tables: ${this.allow ? [...this.allow].join(", ") : "all"}`,
      `denied columns: ${this.deny.join(", ") || "none"}`,
      `redacted columns: ${this.redact.join(", ") || "none"}`,
    ].join("; ");
  }
}
