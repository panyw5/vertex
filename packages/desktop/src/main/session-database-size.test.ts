import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sessionDatabaseSize } from "./session-database-size"

test("measures the local session database and its SQLite side files", async () => {
  const root = await mkdtemp(join(tmpdir(), "vertex-session-db-size-"))
  try {
    // An OpenCode database next to Vertex data is never counted as Vertex's.
    await mkdir(join(root, "opencode"))
    await writeFile(join(root, "opencode", "opencode.db"), Buffer.alloc(8192))
    expect(await sessionDatabaseSize(root, undefined, "vertex")).toBe(0)

    const data = join(root, "vertex")
    await mkdir(data)
    await Promise.all([
      writeFile(join(data, "vertex.db"), Buffer.alloc(4096)),
      writeFile(join(data, "vertex.db-wal"), Buffer.alloc(2048)),
      writeFile(join(data, "vertex.db-shm"), Buffer.alloc(1024)),
      writeFile(join(data, "custom.db"), Buffer.alloc(512)),
      writeFile(join(root, "absolute.db"), Buffer.alloc(256)),
    ])

    expect(await sessionDatabaseSize(root, undefined, "vertex")).toBe(7168)
    expect(await sessionDatabaseSize(root, "custom.db", "vertex")).toBe(512)
    expect(await sessionDatabaseSize(root, join(root, "absolute.db"), "vertex")).toBe(256)
    expect(await sessionDatabaseSize(root, ":memory:", "vertex")).toBe(0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
