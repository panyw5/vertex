import { expect, test } from "bun:test"
import * as fs from "node:fs/promises"
import path from "node:path"
import * as Memory from "@/assistant/memory"
import { tmpdir } from "../fixture/fixture"

test("creates templates and snapshots changes without including unrelated files", async () => {
  await using tmp = await tmpdir()
  await Memory.init(tmp.path, true, "# My persona")
  expect((await Memory.list(tmp.path)).files.map((x) => x.path)).toEqual([
    "AGENTS.md",
    "MEMORY.md",
    "SOUL.md",
    "USER.md",
  ])
  expect((await Memory.read(tmp.path, "SOUL.md")).content).toBe("# My persona")
  await Memory.write(tmp.path, "memory/nested/note.md", "remember me")
  await fs.writeFile(path.join(tmp.path, "unrelated"), "ignore me")
  expect(await Memory.commit(tmp.path, "Update assistant memory")).toBeTruthy()
  expect(await Memory.commit(tmp.path, "Update assistant memory")).toBeUndefined()
  const log = Bun.spawnSync(["git", "--no-pager", "log", "-2", "--format=%an <%ae>", "--name-only"], { cwd: tmp.path })
  expect(log.stdout.toString()).toContain("Vertex Assistant <assistant@vertex.local>")
  expect(log.stdout.toString()).toContain("memory/nested/note.md")
  expect(log.stdout.toString()).not.toContain("unrelated")
  expect(await Memory.remove(tmp.path, "memory/nested/note.md")).toBe(true)
  expect(await Memory.commit(tmp.path, "Update assistant memory")).toBeTruthy()
})

test("rejects traversal, symlinks and oversized files", async () => {
  await using tmp = await tmpdir()
  await using outside = await tmpdir()
  await Memory.init(tmp.path, false)
  await fs.writeFile(path.join(outside.path, "secret"), "untouched")
  await fs.symlink(outside.path, path.join(tmp.path, "memory", "escape"))
  await fs.symlink(path.join(outside.path, "secret"), path.join(tmp.path, "memory", "secret"))
  for (const file of [
    "memory/../AGENTS.md",
    "/etc/passwd",
    "memory/escape/secret",
    "memory/secret",
    "memory/.git/config",
  ]) {
    await expect(Memory.read(tmp.path, file)).rejects.toBeInstanceOf(Memory.InvalidPath)
    await expect(Memory.write(tmp.path, file, "no")).rejects.toBeInstanceOf(Memory.InvalidPath)
    await expect(Memory.remove(tmp.path, file)).rejects.toBeInstanceOf(Memory.InvalidPath)
  }
  await expect(Memory.write(tmp.path, "memory/note.md", "ñ".repeat(Memory.maxSize))).rejects.toThrow("512 KiB")
  expect(await fs.readFile(path.join(outside.path, "secret"), "utf8")).toBe("untouched")
})
