import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { app, dialog, type BrowserWindow } from "electron"
import type { ExtraAgentExportResult, ExtraAgentId } from "../preload/types"
import { assembleExportBundle, exportAgentIds, type AgentExport, type Transcript } from "./extra-agent-export-bundle"
import { runningExtraAgentUrl } from "./extra-agents"
import { write as writeLog } from "./logging"
import { getGenericagentConfig, getHermesConfig, getOpenclawConfig } from "./native"

const log = (message: string, level: "info" | "warn" | "error" = "info") =>
  writeLog("extra-agent-export", message, undefined, level)

async function readArray(url: URL, deadline: AbortSignal): Promise<unknown[]> {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.any([deadline, AbortSignal.timeout(20_000)]),
  })
  if (!response.ok) throw new Error("Bridge request failed")
  const data: unknown = await response.json()
  if (!Array.isArray(data)) throw new Error("Unexpected bridge response")
  return data
}

async function collectAgent(id: ExtraAgentId, url?: string): Promise<AgentExport> {
  log(`Reading ${id} history`)
  if (!url) {
    log(`Skipped ${id}: no running bridge for the saved settings`, "warn")
    return { id, note: "No running bridge for the saved settings. Enable the integration, then try exporting again.", sessions: [] }
  }
  const deadline = AbortSignal.timeout(120_000)
  const query = id === "genericagent" ? "?export=1" : ""
  const listUrl = new URL(`/session${query}`, url)
  let sessions: Transcript[]
  try {
    sessions = (await readArray(listUrl, deadline)).map((session) => {
      if (!session || typeof session !== "object" || !("id" in session) || typeof session.id !== "string" || !session.id) {
        throw new Error("Invalid bridge session")
      }
      return { id: session.id, title: "title" in session && typeof session.title === "string" ? session.title : undefined }
    })
  } catch {
    log(`Skipped ${id}: session list unavailable`, "warn")
    return { id, note: "Could not read the session list. Check the bridge and its upstream connection.", sessions: [] }
  }

  log(`Reading ${id} transcripts (sessions=${sessions.length})`)
  for (let index = 0; index < sessions.length && !deadline.aborted; index += 4) {
    await Promise.all(
      sessions.slice(index, index + 4).map(async (session) => {
        try {
          const path = `/session/${encodeURIComponent(session.id)}/message${query}`
          const messages = await readArray(new URL(path, url), deadline)
          if (!messages.every((item) => item && typeof item === "object" && "info" in item && "parts" in item)) {
            throw new Error("Invalid bridge transcript")
          }
          session.messages = messages
        } catch {
          // Never log upstream errors, session IDs, or response bodies.
        }
      }),
    )
  }
  const failed = sessions.filter((session) => !session.messages).length
  log(`Finished ${id} transcripts (read=${sessions.length - failed}, unavailable=${failed})`, failed ? "warn" : "info")
  const note = id === "openclaw" && sessions.length >= 50
    ? "The session list reached the bridge limit of 50. Older sessions may be missing."
    : undefined
  return { id, note, sessions }
}

let exporting = false

export async function exportExtraAgentData(window: BrowserWindow): Promise<ExtraAgentExportResult | null> {
  if (exporting) return null
  exporting = true
  let path: string | undefined
  try {
    log("Opening export directory picker")
    const selection = await dialog.showOpenDialog(window, {
      title: "Choose where to save extra agent data",
      defaultPath: app.getPath("downloads"),
      properties: ["openDirectory", "createDirectory"],
    })
    if (selection.canceled || !selection.filePaths[0]) {
      log("Export canceled")
      return null
    }

    log("Reading saved integration settings")
    const config = { openclaw: getOpenclawConfig(), hermes: getHermesConfig(), genericagent: getGenericagentConfig() }
    const agents = await Promise.all(exportAgentIds.map((id) => collectAgent(id, runningExtraAgentUrl(id))))
    log("Assembling redacted export bundle")
    const exportedAt = new Date().toISOString()
    const secrets = Object.entries(process.env).flatMap(([key, value]) =>
      value && /(?:API_?KEY|TOKEN|PASSWORD|SECRET)$/i.test(key) ? [value] : [],
    )
    const bundle = assembleExportBundle({ config, agents, exportedAt, secrets })

    log("Writing export bundle")
    path = await mkdtemp(join(selection.filePaths[0], `vertex-extra-agents-export-${exportedAt.replace(/[:.]/g, "-")}-`))
    for (const file of bundle.files) {
      await writeFile(join(path, file.name), file.content, { encoding: "utf8", mode: 0o600, flag: "wx" })
    }
    log(`Export bundle saved (incomplete=${bundle.incomplete})`)
    return { path, incomplete: bundle.incomplete }
  } catch {
    log("Export failed", "error")
    if (path) {
      await rm(path, { recursive: true, force: true }).catch(() => log("Could not remove unfinished export", "warn"))
    }
    throw new Error("Could not export extra agent data")
  } finally {
    exporting = false
  }
}
