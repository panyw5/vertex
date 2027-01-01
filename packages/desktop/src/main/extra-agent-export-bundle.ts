import type { ExtraAgentId, GenericagentConfig, HermesConfig, OpenclawConfig } from "../preload/types"

export const exportAgentIds = ["openclaw", "hermes", "genericagent"] as const

export type ExportConfig = { openclaw: OpenclawConfig; hermes: HermesConfig; genericagent: GenericagentConfig }
export type Transcript = { id: string; title?: string; messages?: unknown[] }
export type AgentExport = { id: ExtraAgentId; note?: string; sessions: Transcript[] }

const REDACTED = "[REDACTED]"

function gatewayOrigin(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return undefined
  try {
    const url = new URL(value)
    if (["ws:", "wss:", "http:", "https:"].includes(url.protocol)) return url.origin
  } catch {}
  return REDACTED
}

export function exportRedactor(secrets: readonly (string | undefined)[]) {
  const literals = [...new Set(secrets.flatMap((value) => (typeof value === "string" && value.trim() ? [value, value.trim()] : [])))].sort(
    (a, b) => b.length - a.length,
  )
  return (text: string) => {
    for (const secret of literals) text = text.replaceAll(secret, REDACTED)
    return text
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED)
      .replace(/\b(?:https?|wss?):\/\/[^\s"'<>]+/gi, (url) => {
        // Remove userinfo and signed URL parameters if a transcript includes a URL.
        return url.replace(/^(\w+:\/\/)[^/?#\s]*@/, `$1${REDACTED}@`).replace(/[?#].*$/, `?${REDACTED}`)
      })
      .replace(/\b(Bearer|Basic)\s+[\w.+/=-]+/gi, `$1 ${REDACTED}`)
      .replace(
        /(\b[\w-]*(?:token|api[_ -]?key|password|secret|authorization)[\w-]*["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;]+)/gi,
        `$1${REDACTED}`,
      )
      .replace(/\b(?:sk-[\w-]{10,}|gh[pousr]_[\w-]{10,}|github_pat_[\w-]{10,}|xox[baprs]-[\w-]{10,})\b/g, REDACTED)
  }
}

export function redactExportConfig(config: ExportConfig, redact = exportRedactor([config.openclaw.token])) {
  const text = (value: unknown) => (typeof value === "string" ? redact(value) : undefined)
  const enabled = (value: unknown) => value === true
  return {
    openclaw: {
      enabled: enabled(config.openclaw.enabled),
      url: text(gatewayOrigin(config.openclaw.url)),
      token: config.openclaw.token ? REDACTED : undefined,
    },
    hermes: {
      enabled: enabled(config.hermes.enabled),
      pythonExecutable: text(config.hermes.pythonExecutable),
      hermesDir: text(config.hermes.hermesDir),
      hermesHome: text(config.hermes.hermesHome),
    },
    genericagent: {
      enabled: enabled(config.genericagent.enabled),
      pythonExecutable: text(config.genericagent.pythonExecutable),
      genericAgentDir: text(config.genericagent.genericAgentDir),
    },
  }
}

function transcriptMessages(input: unknown[], redact: (text: string) => string) {
  return input.flatMap((message) => {
    if (!message || typeof message !== "object" || !("info" in message) || !("parts" in message)) return []
    const { info, parts } = message
    if (!info || typeof info !== "object" || !("role" in info) || !Array.isArray(parts)) return []
    const role = info.role
    if (role !== "user" && role !== "assistant") return []
    const text = parts.flatMap((part: unknown) => {
      if (!part || typeof part !== "object" || !("type" in part) || !("text" in part)) return []
      return part.type === "text" && typeof part.text === "string" ? [redact(part.text)] : []
    })
    if (!text.length) return []
    const time = "time" in info ? info.time : undefined
    const created = time && typeof time === "object" && "created" in time ? time.created : undefined
    return [{ role, created: typeof created === "number" ? created : undefined, text }]
  })
}

export function assembleExportBundle(input: {
  exportedAt: string
  config: ExportConfig
  agents: AgentExport[]
  secrets?: string[]
}) {
  const redact = exportRedactor([input.config.openclaw.token, ...(input.secrets ?? [])])
  const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n"
  const files = [{ name: "config.json", content: json(redactExportConfig(input.config, redact)) }]
  const agents = input.agents.map(({ id, note, sessions }) => {
    const failed = sessions.filter((session) => session.messages === undefined).length
    const filename = sessions.length || !note ? `${id}.json` : undefined
    if (filename) {
      files.push({
        name: filename,
        content: json(sessions.map((session) => ({
          id: redact(session.id),
          title: session.title === undefined ? undefined : redact(session.title),
          ...(session.messages === undefined
            ? { note: "Transcript unavailable" }
            : { messages: transcriptMessages(session.messages, redact) }),
        }))),
      })
    }
    return { id, file: filename, exportedSessions: sessions.length - failed, failedSessions: failed, note }
  })
  files.push({
    name: "manifest.json",
    content: json({
      version: 1,
      exportedAt: input.exportedAt,
      agents,
      notes: [
        "This is a snapshot of saved Vertex integration settings and bridge-visible conversation text, not a restorable backup.",
        "Gateway URLs retain only their origin. Credentials, raw upstream configuration, tool inputs and outputs, reasoning, and attachments are excluded. Transcript redaction is best-effort; review the bundle before sharing it.",
        "OpenClaw exposes up to 50 sessions and requests up to 200 gateway history messages per session. The gateway may return fewer.",
        "Hermes bridge history is in memory only. Sessions lost on an earlier bridge restart cannot be recovered here.",
        "GenericAgent exposes history recognized by its Python shim, plus conversations still held by the live bridge.",
      ],
    }),
  })
  return { files, incomplete: agents.some((agent) => agent.note !== undefined || agent.failedSessions > 0) }
}
