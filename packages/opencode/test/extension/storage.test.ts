import { expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { dataDirectory, dataPresent } from "../../src/extension/data"
import { purgeRetainedData } from "../../src/extension/install-service"
import { ExtensionRegistry } from "../../src/extension/registry"
import { ExtensionID } from "../../src/extension/schema"
import { ExtensionStorage } from "../../src/extension/storage"
import { tmpdir } from "../fixture/fixture"
import { extensionPackage } from "./fixture"

async function fixture() {
  const id = ExtensionID.make(`test.storage-${randomUUID()}`)
  const data = dataDirectory(id)
  const tmp = await tmpdir({ dispose: () => rm(data, { force: true, recursive: true }) })
  const registry = path.join(tmp.path, "registry.json")
  const root = await extensionPackage(tmp.path, { id })
  await ExtensionRegistry.link(root, undefined, registry)
  return {
    id,
    data,
    root,
    registry,
    dir: tmp.path,
    call: (input: typeof ExtensionStorage.Input.Type) => ExtensionStorage.execute(id, input, registry),
    [Symbol.asyncDispose]: () => tmp[Symbol.asyncDispose](),
  }
}

test("isolates extensions and scopes and resolves directory aliases without storing paths", async () => {
  await using a = await fixture()
  await using b = await fixture()
  const alias = path.join(b.dir, "alias")
  await symlink(a.dir, alias, "dir")
  const key = "../../__proto__"
  expect(await a.call({ op: "get", key })).toEqual({ value: null })
  expect(await dataPresent(a.id)).toBe(false)
  await a.call({ op: "set", key, value: "global" })
  await a.call({ op: "set", key, value: "", directory: a.dir })
  expect(await a.call({ op: "get", key, directory: `${alias}/.` })).toEqual({ value: "" })
  expect(await a.call({ op: "get", key, directory: b.dir })).toEqual({ value: null })
  expect(await a.call({ op: "get", key })).toEqual({ value: "global" })
  expect(await b.call({ op: "get", key })).toEqual({ value: null })
  expect(await readFile(path.join(a.data, "web-storage.v1.json"), "utf8")).not.toContain(a.dir)
  expect(await a.call({ op: "remove", key })).toEqual({ value: null })
  expect(await a.call({ op: "remove", key, directory: a.dir })).toEqual({ value: null })
  expect(await dataPresent(a.id)).toBe(false)
})

test("serializes updates across registry overrides without losing keys", async () => {
  await using f = await fixture()
  const other = path.join(f.dir, "other-registry.json")
  await ExtensionRegistry.link(f.root, undefined, other)
  const entries = Array.from({ length: 12 }, (_, i) => [`key-${i}`, `value-${i}`] as const)
  await Promise.all(
    entries.map(([key, value], i) =>
      ExtensionStorage.execute(f.id, { op: "set", key, value }, i % 2 === 0 ? f.registry : other),
    ),
  )
  for (const [key, value] of entries) expect(await f.call({ op: "get", key })).toEqual({ value })
  const replacement = await extensionPackage(path.join(f.dir, "replacement"), { id: f.id })
  await ExtensionRegistry.link(replacement, undefined, other)
  await expect(ExtensionStorage.execute(f.id, { op: "get", key: "key-0" }, other)).rejects.toBeInstanceOf(
    ExtensionRegistry.ConflictError,
  )
})

test("enforces UTF-8 and aggregate JSON quotas without replacing the last valid snapshot", async () => {
  await using f = await fixture()
  await expect(f.call({ op: "get", key: "é".repeat(129) })).rejects.toBeInstanceOf(ExtensionStorage.InvalidInput)
  const value = "é".repeat(ExtensionStorage.MAX_VALUE_BYTES / 2)
  await expect(f.call({ op: "set", key: "large", value: value + "a" })).rejects.toBeInstanceOf(
    ExtensionStorage.QuotaExceeded,
  )
  for (let i = 0; i < 15; i++) {
    await f.call({ op: "set", key: `key-${i}`, value, directory: i % 2 === 0 ? f.dir : undefined })
  }
  await f.call({ op: "set", key: "small", value: "original" })
  await expect(f.call({ op: "set", key: "small", value })).rejects.toBeInstanceOf(ExtensionStorage.QuotaExceeded)
  expect(await f.call({ op: "get", key: "small" })).toEqual({ value: "original" })
  await f.call({ op: "remove", key: "key-1" })
  expect(await f.call({ op: "set", key: "small", value })).toEqual({ value })
})

test("refuses symbolic links in the extension namespace and at the storage file", async () => {
  await using f = await fixture()
  const outside = path.join(f.dir, "web-storage.v1.json")
  await writeFile(outside, "untouched", { mode: 0o600 })
  await mkdir(path.dirname(f.data), { recursive: true })
  await symlink(f.dir, f.data, "dir")
  const set = () => f.call({ op: "set", key: "key", value: "value" })
  await expect(set()).rejects.toThrow("Unsafe extension storage directory")
  await rm(f.data)
  await mkdir(f.data, { mode: 0o700 })
  await symlink(outside, path.join(f.data, "web-storage.v1.json"))
  await expect(set()).rejects.toThrow()
  expect(await readFile(outside, "utf8")).toBe("untouched")
})

test("preserves storage on default uninstall and deletes it on retained-data purge", async () => {
  await using f = await fixture()
  async function uninstall(purgeData: boolean) {
    const { row } = await ExtensionRegistry.snapshot(f.id, f.registry)
    await ExtensionRegistry.commitRemoval(
      {
        id: f.id,
        expectedRevision: row.revision ?? 0,
        purgeData,
        receipt: {
          id: randomUUID(),
          kind: "uninstall",
          extensionID: f.id,
          tokenHash: "a".repeat(64),
          committedAt: Date.now(),
          cleanupPending: purgeData,
        },
      },
      f.registry,
    )
  }
  await f.call({ op: "set", key: "key", value: "saved" })
  await uninstall(false)
  await expect(f.call({ op: "get", key: "key" })).rejects.toBeInstanceOf(ExtensionRegistry.NotFoundError)
  await ExtensionRegistry.link(f.root, undefined, f.registry)
  expect(await f.call({ op: "get", key: "key" })).toEqual({ value: "saved" })
  await uninstall(true)
  expect(await purgeRetainedData(f.registry, f.id)).toEqual({ cleanupPending: false })
  await ExtensionRegistry.link(f.root, undefined, f.registry)
  expect(await f.call({ op: "get", key: "key" })).toEqual({ value: null })
})
