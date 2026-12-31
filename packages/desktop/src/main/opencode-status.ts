import { execFile } from "node:child_process"
import { access, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { promisify } from "node:util"
import type { CliAgentConfig, CliAgentDetail, CliAgentInfo, CliAgentTest } from "../preload/types"
import { resolveDesktopPath } from "./native-path"

const execFileAsync = promisify(execFile)

export const OPENCODE_SOURCE_URL = "https://opencode.ai"

export function defaultOpencodeHome() {
  const env = process.env.OPENCODE_CONFIG_DIR?.trim()
  return env ? resolveDesktopPath(env) : join(homedir(), ".config", "opencode")
}

export function resolveOpencodeHome(config?: CliAgentConfig) {
  const override = config?.configHome?.trim()
  return override ? resolveDesktopPath(override) : defaultOpencodeHome()
}

export async function resolveOpencodeBinary(config?: CliAgentConfig): Promise<string | undefined> {
  const override = config?.binaryPath?.trim()
  if (override) {
    if (isAbsolute(override) || override.includes("/") || override.includes("\\")) return resolveDesktopPath(override)
    return (await whichCommand(override)) ?? override
  }
  return whichCommand(process.platform === "win32" ? "opencode.exe" : "opencode")
}

async function resolveOpencodeConfigFile(configHome: string) {
  const jsonc = join(configHome, "opencode.jsonc")
  if (await exists(jsonc)) return { path: jsonc, exists: true }
  const json = join(configHome, "opencode.json")
  if (await exists(json)) return { path: json, exists: true }
  return { path: json, exists: false }
}

export async function getOpencodeInfo(config?: CliAgentConfig): Promise<CliAgentInfo> {
  const configHome = resolveOpencodeHome(config)
  const resolvedConfig = await resolveOpencodeConfigFile(configHome)
  const info: CliAgentInfo = {
    sourceUrl: OPENCODE_SOURCE_URL,
    installed: false,
    configHome,
    configPath: resolvedConfig.path,
    configExists: resolvedConfig.exists,
    checkedAt: Date.now(),
  }
  try {
    const binaryPath = await resolveOpencodeBinary(config)
    info.binaryPath = binaryPath
    if (binaryPath) {
      info.version = await commandVersion(binaryPath, configHome)
      info.installed = !!info.version || (await exists(binaryPath))
    }
    const details = resolvedConfig.exists ? parseOpencodeSettings(await readFile(resolvedConfig.path, "utf8")) : []
    if (details.length) info.details = details
  } catch (error) {
    info.error = error instanceof Error ? error.message : String(error)
  }
  return info
}

/** Reads only display-safe keys from opencode.json / opencode.jsonc. */
export function parseOpencodeSettings(text: string): CliAgentDetail[] {
  const settings = parseObject(text)
  const details: CliAgentDetail[] = []
  if (typeof settings?.model === "string" && settings.model.trim())
    details.push({ label: "Model", value: settings.model.trim() })
  return details
}

export async function testOpencodeConfig(config: CliAgentConfig): Promise<CliAgentTest> {
  const info = await getOpencodeInfo(config)
  const logs = [
    `Config home: ${info.configHome ?? "-"}`,
    `Config: ${info.configPath ?? "-"} (${info.configExists ? "found" : "missing"})`,
    `Binary: ${info.binaryPath ?? "not found"}`,
    `Version: ${info.version ?? "unknown"}`,
    `Installed: ${info.installed ? "yes" : "no"}`,
    ...(info.details ?? []).map((detail) => `${detail.label}: ${detail.value}`),
  ]
  if (info.error) logs.push(`Probe error: ${info.error}`)
  if (!info.installed) return { ok: false, logs: [...logs, "OpenCode CLI is not installed or not on PATH."] }
  if (!info.version)
    return { ok: false, logs: [...logs, "OpenCode binary was found but `--version` returned no output."] }
  return { ok: true, logs: [...logs, "OpenCode CLI probe succeeded."] }
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(text)
    return value && typeof value === "object" && !Array.isArray(value) ? value : undefined
  } catch {
    const match = text.match(/"model"\s*:\s*"([^"\r\n]+)"/)
    return match?.[1] ? { model: match[1] } : undefined
  }
}

async function commandVersion(command: string, home: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, OPENCODE_CONFIG_DIR: home }
  delete env.OPENCODE_SERVER_PASSWORD
  delete env.OPENCODE_CONFIG_CONTENT
  delete env.OPENCODE_EXTERNAL_AGENTS
  const result = await execFileAsync(command, ["--version"], {
    timeout: 5000,
    windowsHide: true,
    env,
  }).catch(() => undefined)
  const text = result?.stdout?.trim() || result?.stderr?.trim()
  return text?.split(/\r?\n/)[0]
}

async function whichCommand(command: string) {
  const checker = process.platform === "win32" ? "where" : "which"
  const result = await execFileAsync(checker, [command], { timeout: 3000, windowsHide: true, env: process.env }).catch(
    () => undefined,
  )
  return result?.stdout?.trim().split(/\r?\n/)[0] || undefined
}

async function exists(path: string) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
