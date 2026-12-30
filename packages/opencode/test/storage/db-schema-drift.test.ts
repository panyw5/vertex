import { Database as BunDatabase } from "bun:sqlite"
import { beforeEach, describe, expect } from "bun:test"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { Effect } from "effect"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Database } from "../../src/storage/db"
import { it } from "../lib/effect"

beforeEach(() => {
  Database.close()
})

const tables = (db: BunDatabase) =>
  (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name)
const indexes = (db: BunDatabase) =>
  (db.query("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((row) => row.name)
const columns = (db: BunDatabase, table: string) =>
  (db.query(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((row) => row.name)

function withDatabase(run: (dbPath: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), "opencode-db-drift-"))
  const dbPath = path.join(dir, "opencode.db")
  const previous = Flag.OPENCODE_DB
  try {
    Flag.OPENCODE_DB = dbPath
    run(dbPath)
  } finally {
    Database.close()
    Flag.OPENCODE_DB = previous
    rmSync(dir, { recursive: true, force: true })
  }
}

// Simulates the official CLI opening the shared database: it records its own
// migration names and reshapes tables this build depends on.
function damage(dbPath: string, statements: string[]) {
  const raw = new BunDatabase(dbPath)
  raw.run("PRAGMA foreign_keys = OFF")
  raw.run(
    "INSERT INTO __drizzle_migrations (hash, created_at, name, applied_at) VALUES ('', 1798000000000, '20261228052453_tool_state', '2026-12-30T14:40:50.000Z')",
  )
  for (const statement of statements) raw.run(statement)
  raw.close()
}

describe("Database.Client foreign schema drift repair", () => {
  it.effect("restores dropped tables, empty rebuilt tables, and their indexes", () =>
    Effect.sync(() =>
      withDatabase((dbPath) => {
        Database.Client({ disableChannelDb: true })
        Database.close()

        const before = new BunDatabase(dbPath, { readonly: true })
        const expectedWorkspace = columns(before, "workspace")
        const expectedIndexes = indexes(before)
        before.close()

        damage(dbPath, [
          "DROP TABLE session_input",
          "DROP TABLE workspace",
          "CREATE TABLE workspace (id text PRIMARY KEY, provider text, binding text, created_at integer, last_used_at integer)",
        ])

        Database.Client({ disableChannelDb: true })
        Database.close()

        const after = new BunDatabase(dbPath, { readonly: true })
        expect(tables(after)).toContain("session_input")
        expect(columns(after, "workspace")).toEqual(expectedWorkspace)
        expect(indexes(after).toSorted()).toEqual(expectedIndexes.toSorted())
        after.close()
      }),
    ),
  )

  it.effect("leaves an incompatible table that still holds rows untouched", () =>
    Effect.sync(() =>
      withDatabase((dbPath) => {
        Database.Client({ disableChannelDb: true })
        Database.close()

        damage(dbPath, [
          "DROP TABLE workspace",
          "CREATE TABLE workspace (id text PRIMARY KEY, provider text)",
          "INSERT INTO workspace (id, provider) VALUES ('wrk_upstream', 'local')",
        ])

        Database.Client({ disableChannelDb: true })
        Database.close()

        const after = new BunDatabase(dbPath, { readonly: true })
        expect(columns(after, "workspace")).toEqual(["id", "provider"])
        expect(after.query("SELECT id FROM workspace").all()).toEqual([{ id: "wrk_upstream" }])
        after.close()
      }),
    ),
  )

  it.effect("skips the check when the ledger only holds this build's migrations", () =>
    Effect.sync(() =>
      withDatabase((dbPath) => {
        Database.Client({ disableChannelDb: true })
        Database.close()

        const raw = new BunDatabase(dbPath)
        raw.run("DROP TABLE workspace")
        raw.run("CREATE TABLE workspace (id text PRIMARY KEY, provider text)")
        raw.close()

        Database.Client({ disableChannelDb: true })
        Database.close()

        const after = new BunDatabase(dbPath, { readonly: true })
        expect(columns(after, "workspace")).toEqual(["id", "provider"])
        after.close()
      }),
    ),
  )
})
