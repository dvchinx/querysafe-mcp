import { appendFileSync } from "node:fs";

export interface AuditEntry {
  tool: string;
  ok: boolean;
  sql?: string;
  table?: string;
  rows?: number;
  truncated?: boolean;
  ms: number;
  error?: string;
}

export type AuditSink = (entry: AuditEntry) => void;

export const noAudit: AuditSink = () => {};

/** Appends one JSON line per tool call. Never throws: auditing must not break queries. */
export function fileAudit(path: string): AuditSink {
  return (entry) => {
    try {
      appendFileSync(path, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
    } catch (err) {
      console.error(`[querysafe] audit log write failed: ${(err as Error).message}`);
    }
  };
}
