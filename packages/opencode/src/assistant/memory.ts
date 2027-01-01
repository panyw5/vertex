import { execFile } from "node:child_process"
import { constants } from "node:fs"
import * as fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import * as Log from "@opencode-ai/core/util/log"
import type { MemoryListing } from "./schema"

const log = Log.create({ service: "assistant.memory" })
export const maxSize = 512 * 1024
const templates = {
  "SOUL.md": "# Persona\n\nYou are a personal assistant.\n",
  "AGENTS.md":
    "# Operating rules\n\nKeep important durable context in memory. Respect the user's dispatch confirmations.\n",
  "MEMORY.md": "# Memory index\n\nLink durable notes in memory/ here.\n",
  "USER.md": "# User\n\nRecord the user's preferences here.\n",
} as const
const kinds = { "SOUL.md": "persona", "AGENTS.md": "rules", "MEMORY.md": "memory-index", "USER.md": "user" } as const
function kind(file: string): (typeof MemoryListing.Type.files)[number]["kind"] | undefined {
  if (Object.hasOwn(kinds, file)) return kinds[file as keyof typeof kinds]
  if (file.startsWith("memory/")) return "memory"
  if (file.startsWith("skills/")) return "skill"
}
export class InvalidPath extends Error {}
export const missing = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
const stat = (file: string) =>
  fs.lstat(file).catch((error) => {
    if (!missing(error)) throw error
  })

async function checked(root: string, file: string, create = false) {
  const parts = file.split("/")
  if (
    !kind(file) ||
    path.isAbsolute(file) ||
    /[\\:\0]/.test(file) ||
    parts.some((p) => !p || [".", "..", ".git"].includes(p.toLowerCase()))
  ) {
    throw new InvalidPath("Invalid assistant memory path")
  }
  if (!(await stat(root))?.isDirectory()) throw new InvalidPath("Invalid assistant memory directory")
  let target = root
  for (const [i, p] of parts.entries()) {
    target = path.join(target, p)
    const info = await stat(target)
    const last = i === parts.length - 1
    if (!info && create && !last)
      await fs.mkdir(target).catch((error) => {
        if (error?.code !== "EEXIST") throw error
      })
    const actual = info ?? (create && !last ? await fs.lstat(target) : undefined)
    if (actual && !(last ? actual.isFile() : actual.isDirectory()))
      throw new InvalidPath("Memory paths must be regular files and directories")
  }
  return target
}

export async function read(root: string, file: string) {
  const handle = await fs.open(
    await checked(root, file),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > maxSize) throw new InvalidPath("Memory files must be at most 512 KiB")
    const bytes = Buffer.alloc(maxSize + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    if (bytesRead > maxSize) throw new InvalidPath("Memory files must be at most 512 KiB")
    return { path: file, content: bytes.toString("utf8", 0, bytesRead) }
  } finally {
    await handle.close()
  }
}

export async function write(root: string, file: string, content: string) {
  if (Buffer.byteLength(content) > maxSize) throw new InvalidPath("Memory files must be at most 512 KiB")
  const target = await checked(root, file, true)
  const temp = path.join(path.dirname(target), `.assistant-${randomUUID()}.tmp`)
  await fs.writeFile(temp, content, { flag: "wx", mode: 0o600 })
  try {
    await fs.rename(temp, await checked(root, file))
  } finally {
    await fs.rm(temp, { force: true })
  }
  log.info("file written", { assistantID: path.basename(root), path: file })
  return { path: file, content }
}

export async function remove(root: string, file: string) {
  await fs.unlink(await checked(root, file))
  log.info("file deleted", { assistantID: path.basename(root), path: file })
  return true
}

export async function list(root: string): Promise<typeof MemoryListing.Type> {
  const files: Array<(typeof MemoryListing.Type.files)[number]> = []
  if (!(await stat(root))?.isDirectory()) throw new InvalidPath("Invalid assistant memory directory")
  async function walk(dir: string) {
    for (const entry of await fs.readdir(path.join(root, dir), { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue
      const file = dir ? `${dir}/${entry.name}` : entry.name
      if (entry.isDirectory() && (dir || file === "memory" || file === "skills")) await walk(file)
      if (!entry.isFile()) continue
      const type = kind(file)
      if (!type) continue
      const info = await fs.lstat(await checked(root, file))
      files.push({ path: file, kind: type, size: info.size, updated: info.mtimeMs })
    }
  }
  await walk("")
  return { files: files.sort((a, b) => a.path.localeCompare(b.path)) }
}

const git = (cwd: string, ...args: string[]) =>
  new Promise<string>((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
    execFile(
      "git",
      ["--no-pager", "-c", "core.hooksPath=/dev/null", ...args],
      {
        cwd,
        env: {
          ...env,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_AUTHOR_NAME: "Vertex Assistant",
          GIT_AUTHOR_EMAIL: "assistant@vertex.local",
          GIT_COMMITTER_NAME: "Vertex Assistant",
          GIT_COMMITTER_EMAIL: "assistant@vertex.local",
        },
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    )
  })

// Use plumbing rather than running commit hooks. This repository is local only.
export async function commit(root: string, reason: "Initialize memory" | "Update assistant memory") {
  try {
    if (!(await stat(root))?.isDirectory()) throw new InvalidPath("Invalid assistant memory directory")
    const metadata = await stat(path.join(root, ".git"))
    if (metadata && !metadata.isDirectory()) throw new InvalidPath("Invalid memory git directory")
    if (!metadata) await git(root, "init", "--template=")
    await git(root, "add", "-u", "--", "SOUL.md", "AGENTS.md", "MEMORY.md", "USER.md", "memory", "skills")
    const { files } = await list(root)
    for (const file of files) if (file.size <= maxSize) await git(root, "--literal-pathspecs", "add", "--", file.path)
    const tree = await git(root, "write-tree")
    const parent = await git(root, "rev-parse", "--verify", "HEAD").catch(() => undefined)
    if (parent && tree === (await git(root, "rev-parse", "HEAD^{tree}"))) return
    const id = await git(root, "commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", reason)
    await git(root, "update-ref", "HEAD", id, parent ?? "0".repeat(40))
    log.info("memory committed", { assistantID: path.basename(root), commit: id, reason })
    return id
  } catch (error) {
    log.warn("memory retained without commit", {
      assistantID: path.basename(root),
      reason: missing(error) ? "git-unavailable" : "git-failed",
    })
  }
}

export async function init(root: string, primary: boolean, persona?: string) {
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  if (!(await stat(root))?.isDirectory()) throw new InvalidPath("Invalid assistant memory directory")
  for (const dir of ["memory", "skills"]) await fs.mkdir(path.join(root, dir), { recursive: true })
  for (const [file, content] of Object.entries(templates)) {
    if (file === "USER.md" && !primary) continue
    if (!(await stat(path.join(root, file))))
      await write(root, file, file === "SOUL.md" ? (persona ?? content) : content)
  }
  await commit(root, "Initialize memory")
}
