import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { lstat, open, realpath, rename, stat, unlink } from "node:fs/promises"
import { Schema } from "effect"
import { Flock } from "@opencode-ai/core/util/flock"
import { dataDirectory, provisionData } from "./data"
import { ExtensionLeases } from "./leases"
import { privateDirectory } from "./paths"
import { ExtensionRegistry, sourceIdentity, ConflictError } from "./registry"
import type { ExtensionID, RegistryRow } from "./schema"

export const MAX_VALUE_BYTES = 64 * 1024
export const MAX_STORAGE_BYTES = 1024 * 1024
const MAX_KEY_BYTES = 256
const MAX_DIRECTORY_BYTES = 4096
const digest = (value: string) => createHash("sha256").update(value).digest("hex")

export const Input = Schema.Struct({
  op: Schema.Literals(["get", "set", "remove"]),
  key: Schema.String,
  value: Schema.optional(Schema.String),
  directory: Schema.optional(Schema.String),
}).annotate({ identifier: "ExtensionStorageInput" })

const File = Schema.Struct({
  version: Schema.Literal(1),
  // Development links have no data ownership record. Bind the KV file to
  // their source so another registry or a relink cannot read the old values.
  link: Schema.NullOr(Schema.String),
  scopes: Schema.Array(Schema.Tuple([Schema.String, Schema.Array(Schema.Tuple([Schema.String, Schema.String]))])),
})

export class InvalidInput extends Error {}
export class QuotaExceeded extends Error {
  constructor(
    readonly maxBytes: number,
    message: string,
  ) {
    super(message)
  }
}

async function scopeFor(directory: string | undefined) {
  if (directory === undefined) return "global"
  if (!path.isAbsolute(directory) || directory.includes("\0") || Buffer.byteLength(directory) > MAX_DIRECTORY_BYTES) {
    throw new InvalidInput("Expected an absolute directory path of at most 4096 UTF-8 bytes")
  }
  const resolved = await realpath(directory).catch(() => undefined)
  if (!resolved || !(await stat(resolved).catch(() => undefined))?.isDirectory()) {
    throw new InvalidInput("Expected an existing directory on the server")
  }
  return digest(resolved)
}

function missing(error: NodeJS.ErrnoException) {
  if (error.code !== "ENOENT") throw error
  return undefined
}

async function checkDirectory(directory: string) {
  const info = await lstat(directory).catch(missing)
  if (!info) return false
  if (!info.isDirectory() || info.mode & 0o022 || (process.getuid && process.getuid() !== info.uid)) {
    throw new Error("Unsafe extension storage directory")
  }
  return true
}

async function read(file: string) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(missing)
  if (!handle) return
  try {
    const info = await handle.stat()
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size > MAX_STORAGE_BYTES ||
      info.mode & 0o077 ||
      (process.getuid && process.getuid() !== info.uid)
    )
      throw new Error("Unsafe extension storage file")
    const bytes = Buffer.alloc(info.size + 1)
    let size = 0
    while (size < bytes.length) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, size)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size !== info.size) throw new Error("Extension storage file changed while reading")
    try {
      return Schema.decodeUnknownSync(File)(JSON.parse(bytes.subarray(0, size).toString("utf8")))
    } catch {
      throw new Error("Invalid extension storage file")
    }
  } finally {
    await handle.close()
  }
}

async function write(file: string, contents: string) {
  const directory = await privateDirectory(path.dirname(file))
  const temp = path.join(directory, `.web-storage-${randomUUID()}.tmp`)
  const handle = await open(temp, "wx", 0o600)
  try {
    try {
      await handle.writeFile(contents)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temp, file)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

export async function execute(id: ExtensionID, input: typeof Input.Type, registry = ExtensionRegistry.registryFile()) {
  if (!input.key || Buffer.byteLength(input.key) > MAX_KEY_BYTES) {
    throw new InvalidInput("Expected a key of 1–256 UTF-8 bytes")
  }
  if (input.op === "set" && input.value === undefined) throw new InvalidInput("set requires a string value")
  if (input.op !== "set" && input.value !== undefined) throw new InvalidInput("Only set accepts a value")
  if (input.value !== undefined && Buffer.byteLength(input.value) > MAX_VALUE_BYTES) {
    throw new QuotaExceeded(MAX_VALUE_BYTES, "Extension storage value exceeds 64 KiB")
  }
  const scope = await scopeFor(input.directory)
  const directory = dataDirectory(id)
  const file = path.join(directory, "web-storage.v1.json")
  const locks = await privateDirectory(path.join(path.dirname(path.dirname(directory)), "web-storage-locks"))
  await checkDirectory(locks)

  const access = async (row: RegistryRow) => {
    await provisionData({ ...row, id })
    const parent = path.dirname(directory)
    const exists = (await checkDirectory(parent)) && (await checkDirectory(directory))
    if (exists) await privateDirectory(directory)
    const stored = exists ? await read(file) : undefined
    const link = row.source.type === "path" ? digest(JSON.stringify([row.name, sourceIdentity(row.source)])) : null
    if (stored && stored.link !== link) throw new ConflictError("Extension storage belongs to a different source")
    const scopes = new Map(stored?.scopes.map(([name, entries]) => [name, new Map(entries)]))
    const entries = scopes.get(scope) ?? new Map<string, string>()
    if (input.value === undefined) {
      if (input.op === "get") return { value: entries.get(input.key) ?? null }
      if (!entries.delete(input.key)) return { value: null }
    } else entries.set(input.key, input.value)

    if (entries.size === 0) scopes.delete(scope)
    else scopes.set(scope, entries)
    if (scopes.size === 0) await unlink(file)
    else {
      const contents = JSON.stringify({
        version: 1,
        link,
        scopes: Array.from(scopes, ([name, keys]) => [name, [...keys]]),
      })
      if (Buffer.byteLength(contents) > MAX_STORAGE_BYTES) {
        throw new QuotaExceeded(MAX_STORAGE_BYTES, "Extension storage exceeds 1 MiB across all scopes")
      }
      await write(file, contents)
    }
    return { value: input.value ?? null }
  }

  // Use a global namespace lock (registry overrides share data), then pin the
  // data against purge before entering the registry transaction.
  return Flock.withLock(
    `extension-storage:${file}`,
    async () => {
      await using lease = await ExtensionLeases.acquireData(registry, id)
      return await ExtensionRegistry.withEnabledRow(id, access, registry)
    },
    { dir: locks, baseDelayMs: 5, maxDelayMs: 50 },
  )
}

export * as ExtensionStorage from "./storage"
