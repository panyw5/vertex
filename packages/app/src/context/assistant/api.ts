import type { SessionChannel, SessionPromptData } from "@opencode-ai/sdk/v2/client"
import { UI_LOCALE_HEADER } from "@opencode-ai/core/locale"
import type { ServerConnection } from "@/context/server"
import { authTokenFromCredentials } from "@/utils/server"

export type Binding = Pick<SessionChannel, "advisor" | "profileID" | "model" | "mode"> & { reasoning?: string }
export type AssistantSettings = {
  handoffBudget: number
  maxConcurrent: number
  confirmDispatch: boolean
  notify: boolean
  mute: boolean
  hidden: boolean
}
type Time = { created: number; updated: number }
export type Assistant = {
  id: string
  name: string
  avatar?: unknown
  primary: boolean
  directory: string
  brain?: Binding
  work?: Binding
  standingInstructions: string
  settings: AssistantSettings
  currentSessionID?: string
  generation: number
  status: "unconfigured" | "idle" | "replying" | "waiting"
  time: Time
}
export type AssistantEvent = {
  id: string
  assistantID: string
  seq: number
  kind: "message" | "session_boundary" | "work" | "memory" | "notice"
  sessionID?: string
  messageID?: string
  data: unknown
  time: { created: number }
}
export type AssistantSession = {
  sessionID: string
  generation: number
  startReason: string
  endReason?: string
  timeStarted: number
  timeUpdated?: number
  timeEnded?: number
  current: boolean
  title: string
  preview?: string
}
export type AssistantWork = {
  id: string
  assistantID: string
  kind: "session"
  directory: string
  sessionID?: string
  task: string
  status: "waiting_confirm" | "queued" | "running" | "done" | "failed" | "canceled"
  source: "brain" | "mention" | "user"
  sourceSessionID?: string
  idempotencyKey?: string
  result?: string
  error?: string
  time: Time
}
export type AssistantBusEvent =
  | { type: "assistant.updated"; properties: { assistant: Assistant } }
  | { type: "assistant.deleted"; properties: { id: string } }
  | { type: "assistant.event"; properties: { assistantID: string; event: AssistantEvent } }
  | { type: "assistant.work.updated"; properties: { work: AssistantWork } }

export type AssistantCreate = { name: string; primary?: boolean; persona?: string; brain?: Binding; work?: Binding | "same-as-brain" }
export type AssistantPatch = Partial<Pick<Assistant, "name" | "avatar" | "standingInstructions">> & {
  brain?: Binding | null
  work?: Binding | null
  settings?: Partial<AssistantSettings>
}
export type MemoryFile = { path: string; kind: "persona" | "rules" | "user" | "memory-index" | "memory" | "skill"; size: number; updated: number }
type MemoryContent = { path: string; content: string }
export type TimelinePage = { events: AssistantEvent[]; more: boolean }
export type PromptParts = NonNullable<SessionPromptData["body"]>["parts"]

export class AssistantApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export function createAssistantApi(options: { server: ServerConnection.HttpBase; fetch?: typeof fetch; locale?: () => string }) {
  const { server } = options
  async function request<T>(method: string, path = "", body?: unknown, query?: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(`${server.url.replace(/\/+$/, "")}/assistant${path}`)
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    const headers = new Headers({ Accept: "application/json" })
    if (server.password) headers.set("Authorization", `Basic ${authTokenFromCredentials({ username: server.username, password: server.password })}`)
    if (options.locale) headers.set(UI_LOCALE_HEADER, options.locale())
    if (body !== undefined) headers.set("Content-Type", "application/json")
    const req = new Request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    if (!options.fetch) Object.assign(req, { timeout: false })
    const response = await (options.fetch ?? globalThis.fetch)(req)
    const text = await response.text()
    const json = (() => {
      if (!text) return undefined
      try { return JSON.parse(text) } catch { return undefined }
    })()
    if (!response.ok) {
      const detail = json?.data?.message ?? json?.message
      throw new AssistantApiError(response.status, typeof detail === "string" ? detail : `HTTP ${response.status}`)
    }
    if (json === undefined) throw new AssistantApiError(response.status, "Expected a JSON response")
    return json as T
  }
  const at = (id: string) => `/${encodeURIComponent(id)}`
  const workAt = (id: string, workID: string) => `${at(id)}/work/${encodeURIComponent(workID)}`
  return {
    async list() {
      const data = await request<Assistant[]>("GET")
      if (!Array.isArray(data)) throw new Error("Expected an assistant list")
      return data
    },
    create: (body: AssistantCreate) => request<Assistant>("POST", "", body),
    get: (id: string) => request<Assistant>("GET", at(id)),
    session: (id: string) => request<{ sessionID: string; directory: string }>("POST", `${at(id)}/session`),
    sessions: (id: string) => request<AssistantSession[]>("GET", `${at(id)}/sessions`),
    activate: (id: string, sessionID: string) =>
      request<Assistant>("POST", `${at(id)}/sessions/${encodeURIComponent(sessionID)}/activate`),
    patch: (id: string, body: AssistantPatch) => request<Assistant>("PATCH", at(id), body),
    delete: (id: string) => request<boolean>("DELETE", at(id)),
    timeline: (id: string, before?: number, limit = 50) => request<TimelinePage>("GET", `${at(id)}/timeline`, undefined, { before, limit: Math.min(100, limit) }),
    prompt: (id: string, parts: PromptParts) => request<{ sessionID: string; messageID: string }>("POST", `${at(id)}/prompt`, { parts }),
    stop: (id: string) => request<boolean>("POST", `${at(id)}/stop`),
    rotate: (id: string, reason?: string) => request<Assistant>("POST", `${at(id)}/rotate`, { reason }),
    memory: (id: string) => request<{ files: MemoryFile[] }>("GET", `${at(id)}/memory`),
    readFile: (id: string, path: string) => request<MemoryContent>("GET", `${at(id)}/memory/file`, undefined, { path }),
    saveFile: (id: string, path: string, content: string) => request<MemoryContent>("PUT", `${at(id)}/memory/file`, { path, content }),
    deleteFile: (id: string, path: string) => request<boolean>("DELETE", `${at(id)}/memory/file`, undefined, { path }),
    work: (id: string) => request<AssistantWork[]>("GET", `${at(id)}/work`),
    confirm: (id: string, workID: string) => request<AssistantWork>("POST", `${workAt(id, workID)}/confirm`),
    cancel: (id: string, workID: string) => request<AssistantWork>("POST", `${workAt(id, workID)}/cancel`),
    delegate: (id: string, body: { task: string; directory: string; sourceSessionID?: string }) => request<AssistantWork>("POST", `${at(id)}/delegate`, body),
  }
}
