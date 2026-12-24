/// <reference types="node" />
// The real RefereeLedger on Node's own SQLite, so that tests run the statements that run in production.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { RefereeLedger } from "../src/ledger";

export function sqliteLedger() {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query: string, ...args: SQLInputValue[]) {
      // Statements without arguments may be several in one string, as in ensureSchema
      if (args.length === 0 && !/^\s*select/i.test(query)) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  };
  const open = () => new RefereeLedger({ storage: { sql } } as unknown as DurableObjectState);
  let object = open();
  const calls: string[] = [];
  const binding = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: (url: string, init?: RequestInit) => {
        calls.push(new URL(url).pathname);
        return object.fetch(new Request(url, init));
      },
    }),
  } as unknown as DurableObjectNamespace;
  return { binding, db, calls, restart: () => { object = open(); } };
}
