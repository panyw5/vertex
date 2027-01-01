import { randomUUID } from "node:crypto"
import { execFile } from "node:child_process"
import { constants as fsConstants } from "node:fs"
import {
  access,
  chmod,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { promisify } from "node:util"
import { app, shell } from "electron"
import {
  ANTIGRAVITY_CONFIG_KEY,
  CLAUDE_CONFIG_KEY,
  CLINE_CONFIG_KEY,
  CODEX_CONFIG_KEY,
  CUSTOM_EDITOR_PATH_KEY,
  DEFAULT_EDITOR_KEY,
  DEVIN_CONFIG_KEY,
  DROID_CONFIG_KEY,
  DSH_CONFIG_KEY,
  GROK_CONFIG_KEY,
  KIRO_CONFIG_KEY,
  VIBE_CONFIG_KEY,
  CODEBUDDY_CONFIG_KEY,
  COPILOT_CONFIG_KEY,
  OPENCODE_CONFIG_KEY,
  PI_CONFIG_KEY,
  QODER_CONFIG_KEY,
} from "./constants"
import { getStore } from "./store"
import type {
  ConfigFile,
  ConfigTreeItem,
  ConfigWorkspace,
  CliAgentConfig,
  CliAgentID,
} from "../preload/types"
import {
  CLI_COMMAND,
  cliInstallDirectory,
  configRoot,
  keepDroppedPathAsDirectory,
  resolveDesktopPath,
  tempMarkdownAttachmentPath,
} from "./native-path"
import { deployCli } from "./cli-deploy"

const execFileAsync = promisify(execFile)
const TEXT_FILE_LIMIT = 2 * 1024 * 1024
const allowedRoots = new Set<string>()

type OpenEditor = {
  macos?: string
  command: string
  args: (path: string) => string[]
}

const editors: Record<string, OpenEditor> = {
  vscode: { macos: "Visual Studio Code", command: "code", args: (path) => [path] },
  code: { macos: "Visual Studio Code", command: "code", args: (path) => [path] },
  cursor: { macos: "Cursor", command: "cursor", args: (path) => [path] },
  sublime: { macos: "Sublime Text", command: "subl", args: (path) => [path] },
  "sublime-text": { macos: "Sublime Text", command: "subl", args: (path) => [path] },
  zed: { macos: "Zed", command: "zed", args: (path) => [path] },
  textmate: { macos: "TextMate", command: "mate", args: (path) => [path] },
  antigravity: { macos: "Antigravity", command: "antigravity", args: (path) => [path] },
  xcode: { macos: "Xcode", command: "xed", args: (path) => [path] },
  "android-studio": { macos: "Android Studio", command: "studio", args: (path) => [path] },
  wezterm: { macos: "WezTerm", command: "wezterm", args: (path) => ["start", "--cwd", path] },
  ghostty: { macos: "Ghostty", command: "ghostty", args: (path) => ["--working-directory", path] },
}

export function registerAllowedRoot(path: string | null | undefined) {
  if (!path) return
  const resolved = resolveDesktopPath(path)
  allowedRoots.add(resolved)
}

export function getConfigRoot() {
  return configRoot()
}

export async function installCli() {
  const source = await bundledCliPath()
  const targetDir = cliInstallDirectory()
  const target = join(targetDir, process.platform === "win32" ? `${CLI_COMMAND}.exe` : CLI_COMMAND)
  await mkdir(targetDir, { recursive: true })
  await deployCli({ source, target })
  if (process.platform !== "win32") await chmod(target, 0o755)
  return target
}

export async function openInFinder(path: string) {
  const target = resolveDesktopPath(path)
  const info = await stat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (process.platform === "darwin" && info && !info.isDirectory()) {
    shell.showItemInFolder(target)
    return
  }
  const result = await shell.openPath(info?.isDirectory() ? target : dirname(target))
  if (result) throw new Error(result)
}

export async function openInEditor(editor: string, path: string) {
  const target = resolveDesktopPath(path)
  const custom = getStore().get(CUSTOM_EDITOR_PATH_KEY)
  if (editor === "custom" && typeof custom === "string" && custom.trim()) {
    await execFileAsync(custom, [target])
    return
  }

  const key = editor.toLowerCase()
  const entry = editors[key] ?? { command: editor, args: (input: string) => [input] }
  if (process.platform === "darwin" && key === "wezterm") {
    await openInWezTerm(target)
    return
  }
  if (process.platform === "darwin" && entry.macos) {
    await execFileAsync("open", ["-a", entry.macos, target])
    return
  }
  await execFileAsync(entry.command, entry.args(target))
}

async function openInWezTerm(path: string) {
  const script = `
on run argv
  set targetPath to item 1 of argv

  tell application "System Events"
    set weztermRunning to (name of processes) contains "wezterm-gui"
  end tell

  if not weztermRunning then
    tell application "WezTerm" to launch
    delay 2
  end if

  tell application "WezTerm" to activate
  do shell script "/Applications/WezTerm.app/Contents/MacOS/wezterm cli spawn --cwd " & quoted form of targetPath
end run
`
  await execFileAsync("osascript", ["-e", script, path])
}

export function getCustomEditorPath() {
  const value = getStore().get(CUSTOM_EDITOR_PATH_KEY)
  return typeof value === "string" ? value : null
}

export function setCustomEditorPath(path: string | null) {
  if (path?.trim()) getStore().set(CUSTOM_EDITOR_PATH_KEY, path)
  else getStore().delete(CUSTOM_EDITOR_PATH_KEY)
}

export function getDefaultEditor() {
  const value = getStore().get(DEFAULT_EDITOR_KEY)
  return typeof value === "string" ? value : null
}

export function setDefaultEditor(editor: string | null) {
  if (editor?.trim()) getStore().set(DEFAULT_EDITOR_KEY, editor)
  else getStore().delete(DEFAULT_EDITOR_KEY)
}

export async function filterDirectories(paths: string[]) {
  const result: string[] = []
  for (const path of paths) {
    const resolved = resolveDesktopPath(path)
    // Prefer the real path so macOS /tmp vs /private/tmp (and other symlinks)
    // cannot open the same folder as two distinct rail projects.
    const canonical = await realpath(resolved).catch(() => resolved)
    const info = await stat(canonical).catch((error) => {
      console.debug(
        `[drag-drop] filter stat failed path=${canonical} err=${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    })
    if (keepDroppedPathAsDirectory(info)) {
      registerAllowedRoot(canonical)
      if (canonical !== resolved) {
        console.debug(`[drag-drop] filter canonicalized path=${resolved} -> ${canonical}`)
      }
      result.push(canonical)
      continue
    }
    console.debug(`[drag-drop] filter skip path=${canonical} dir=${!!info?.isDirectory()} file=${!!info?.isFile()}`)
  }
  console.debug(`[drag-drop] filter result in=${paths.length} dirs=${result.length}`)
  return result
}

export async function listLocalDirectory(path: string) {
  const root = resolveDesktopPath(path)
  registerAllowedRoot(root)
  registerAllowedRoot(dirname(root))
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      path: join(root, entry.name),
      kind: "directory" as const,
    }))
}

export async function listConfigFiles(directory?: string | null): Promise<ConfigFile[]> {
  const files: ConfigFile[] = []
  const configRoot = getConfigRoot()
  registerAllowedRoot(configRoot)
  for (const ext of ["jsonc", "json"]) {
    files.push(
      await configFile(
        `global-opencode-${ext}`,
        `opencode.${ext}`,
        join(configRoot, `opencode.${ext}`),
        "global",
        "config",
      ),
    )
  }
  files.push(await configFile("global-config-json", "config.json", join(configRoot, "config.json"), "global", "config"))
  files.push(await configFile("global-agents-md", "AGENTS.md", join(configRoot, "AGENTS.md"), "global", "agents"))

  if (directory) {
    const root = resolve(directory)
    registerAllowedRoot(root)
    registerAllowedRoot(join(root, ".opencode"))
    for (const ext of ["jsonc", "json"]) {
      files.push(
        await configFile(
          `project-opencode-${ext}`,
          `opencode.${ext}`,
          join(root, `opencode.${ext}`),
          "project",
          "config",
        ),
      )
      files.push(
        await configFile(
          `project-dir-opencode-${ext}`,
          `.opencode/opencode.${ext}`,
          join(root, ".opencode", `opencode.${ext}`),
          "project",
          "config",
        ),
      )
    }
  }
  return files
}

export async function getConfigWorkspace(): Promise<ConfigWorkspace> {
  const configRoot = getConfigRoot()
  registerAllowedRoot(configRoot)
  const agents = await collectWorkspaceFiles([join(configRoot, "agent"), join(configRoot, "agents")], [".md", ".mdx"])
  const plugins = await collectWorkspaceFiles(
    [join(configRoot, "plugin"), join(configRoot, "plugins")],
    [".ts", ".js", ".mjs", ".cjs", ".mts", ".cts"],
  )
  return {
    configRoot,
    agentsRoot: join(configRoot, "agents"),
    skillsRoot: join(configRoot, "skills"),
    pluginsRoot: join(configRoot, "plugins"),
    agentsMdPath: join(configRoot, "AGENTS.md"),
    agents,
    plugins,
  }
}

export async function listConfigDirectory(path: string): Promise<ConfigTreeItem[]> {
  const root = assertAllowedLocalPath(path)
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  return entries.map((entry) => ({
    path: join(root, entry.name),
    kind: entry.isDirectory() ? ("directory" as const) : ("file" as const),
  }))
}

export async function readLocalFile(path: string) {
  const target = assertAllowedLocalPath(path)
  const info = await stat(target).catch(() => undefined)
  if (!info?.isFile()) return null
  if (info.size > TEXT_FILE_LIMIT) throw new Error(`File is too large to read: ${target}`)
  return readFile(target, "utf8")
}

export async function statLocalFile(path: string) {
  const target = assertAllowedLocalPath(path)
  const info = await stat(target).catch(() => undefined)
  if (!info?.isFile()) return null
  return { size: info.size }
}

export async function writeLocalFile(path: string, content: string) {
  const target = assertAllowedLocalPath(path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content, "utf8")
}

export async function createLocalFile(path: string, content: string) {
  const target = assertAllowedLocalPath(path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content, { encoding: "utf8", flag: "wx" })
}

export async function deleteLocalFile(path: string) {
  const target = assertAllowedLocalPath(path)
  await unlink(target)
}

export async function renameLocalFile(oldPath: string, newPath: string) {
  const src = assertAllowedLocalPath(oldPath)
  const dest = assertAllowedLocalPath(newPath)
  await mkdir(dirname(dest), { recursive: true })
  await rename(src, dest)
}

export async function createTempMarkdownAttachment(
  directory: string,
  content: string,
  extension?: string,
): Promise<string> {
  const root = resolveDesktopPath(directory)
  registerAllowedRoot(root)
  const targetDir = join(root, ".opencode", "tmp", "attachments")
  registerAllowedRoot(targetDir)
  await mkdir(targetDir, { recursive: true })

  const target = tempMarkdownAttachmentPath(root, { id: randomUUID().slice(0, 8), now: new Date(), extension })
  await writeFile(target, content, { encoding: "utf8", flag: "wx" })
  return target
}

const cliAgentConfigKeys: Record<CliAgentID, string> = {
  pi: PI_CONFIG_KEY,
  codex: CODEX_CONFIG_KEY,
  claude: CLAUDE_CONFIG_KEY,
  grok: GROK_CONFIG_KEY,
  dsh: DSH_CONFIG_KEY,
  cline: CLINE_CONFIG_KEY,
  droid: DROID_CONFIG_KEY,
  qoder: QODER_CONFIG_KEY,
  antigravity: ANTIGRAVITY_CONFIG_KEY,
  devin: DEVIN_CONFIG_KEY,
  kiro: KIRO_CONFIG_KEY,
  vibe: VIBE_CONFIG_KEY,
  codebuddy: CODEBUDDY_CONFIG_KEY,
  copilot: COPILOT_CONFIG_KEY,
  opencode: OPENCODE_CONFIG_KEY,
}

export function getCliAgentConfig(id: CliAgentID): CliAgentConfig {
  return parseStoreObject<CliAgentConfig>(cliAgentConfigKeys[id], { enabled: false })
}

export function setCliAgentConfig(id: CliAgentID, config: CliAgentConfig) {
  getStore().set(cliAgentConfigKeys[id], config)
}

export async function bundledCliPath() {
  const exe = process.platform === "win32" ? "opencode.exe" : "opencode"
  // app.getAppPath() is packages/desktop under electron-vite dev; process.cwd()
  // is wherever the Electron binary was spawned from, which is unreliable.
  const devDist = join(app.getAppPath(), "..", "opencode", "dist", distName(), "bin", exe)
  const sidecars = [
    join(process.resourcesPath, "sidecars", cliName()),
    join(app.getAppPath(), "resources", "sidecars", cliName()),
    join(process.cwd(), "resources", "sidecars", cliName()),
  ]
  // In dev the freshest binary lives in packages/opencode/dist; the copied
  // resources/sidecars artifact is only refreshed by predev and would shadow
  // newer manual builds. Packaged builds only have the resourcesPath copy.
  const candidates = app.isPackaged ? sidecars : [devDist, ...sidecars]
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate
  }
  throw new Error("Bundled opencode CLI was not found")
}

function cliName() {
  const suffix = nativeTarget()
  return process.platform === "win32" ? `opencode-cli-${suffix}.exe` : `opencode-cli-${suffix}`
}

function nativeTarget() {
  if (process.platform === "darwin") return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin"
  if (process.platform === "win32")
    return process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc"
  if (process.platform === "linux")
    return process.arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu"
  throw new Error(`Unsupported platform: ${process.platform}/${process.arch}`)
}

function distName() {
  if (process.platform === "darwin")
    return process.arch === "arm64" ? "opencode-darwin-arm64" : "opencode-darwin-x64-baseline"
  if (process.platform === "win32")
    return process.arch === "arm64" ? "opencode-windows-arm64" : "opencode-windows-x64-baseline"
  if (process.platform === "linux")
    return process.arch === "arm64" ? "opencode-linux-arm64" : "opencode-linux-x64-baseline"
  return "opencode"
}

async function configFile(id: string, label: string, path: string, scope: string, kind: string): Promise<ConfigFile> {
  return {
    id,
    label,
    path,
    scope,
    kind,
    exists: await exists(path),
  }
}

async function collectWorkspaceFiles(roots: string[], extensions: string[]) {
  const output: ConfigWorkspace["agents"] = []
  for (const root of roots) {
    registerAllowedRoot(root)
    const entries = await walkFiles(root, extensions)
    output.push(...entries.map((path) => ({ name: basename(path).replace(/\.[^.]+$/, ""), path, kind: "file" })))
  }
  return output.sort((a, b) => a.name.localeCompare(b.name))
}

async function walkFiles(root: string, extensions: string[]): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const output: string[] = []
  for (const entry of entries) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) {
      output.push(...(await walkFiles(path, extensions)))
      continue
    }
    if (extensions.some((ext) => entry.name.toLowerCase().endsWith(ext))) output.push(path)
  }
  return output
}

function assertAllowedLocalPath(path: string) {
  if (!path || !isAbsolute(path)) throw new Error("Expected an absolute path")
  const target = resolve(path)
  const roots = [homedir(), app.getPath("userData"), process.cwd(), ...allowedRoots].map((root) => resolve(root))
  if (roots.some((root) => isInside(target, root))) return target
  throw new Error(`Path is outside allowed desktop roots: ${target}`)
}

function isInside(path: string, root: string) {
  const rel = relative(root, path)
  return rel === "" || (!!rel && !rel.startsWith("..") && !isAbsolute(rel))
}

async function exists(path: string) {
  return access(path, fsConstants.F_OK)
    .then(() => true)
    .catch(() => false)
}

function parseStoreObject<T extends object>(key: string, fallback: T): T {
  const value = getStore().get(key)
  if (!value || typeof value !== "object" || Array.isArray(value)) return fallback
  return { ...fallback, ...value } as T
}
