type Data = Record<string, unknown>
type Store = { store: Data }

const marker = "migration.retiredBridges.v1"
const configKeys = ["openclawConfig", "hermesConfig", "genericagentConfig"]
const ids = ["openclaw", "hermes", "genericagent"]
const directories = ids.map((id) => `/${id}`)
const slugs = directories.map((dir) => Buffer.from(dir).toString("base64url"))
const servers = ids.map((id) => `extra-agent:${id}`)
const domains = ids.map((id) => `extra-agent/${id}`)
const scopes = [...directories, ...slugs]

function record(value: unknown): value is Data {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

const directory = (value: unknown) => typeof value === "string" && directories.includes(value)
const server = (value: unknown) => typeof value === "string" && servers.includes(value)
const sessionKey = (key: string) => slugs.includes(key.split("/", 1)[0])
const project = (item: unknown) => record(item) && directory(item.worktree)
const tab = (item: unknown) => record(item) && (directory(item.directory) || server(item.server))

function pruneKeys(data: unknown, matches: (key: string, value: unknown) => boolean) {
  if (!record(data)) return
  for (const [key, value] of Object.entries(data)) {
    if (matches(key, value)) delete data[key]
  }
}

function pruneList(data: Data, key: string, matches: (item: unknown) => boolean) {
  const list = data[key]
  if (Array.isArray(list)) data[key] = list.filter((item) => !matches(item))
}

function pruneServer(data: Data) {
  pruneList(data, "list", (item) => {
    if (!record(item)) return server(item)
    return (
      server(item.key) ||
      (item.type === "http" && typeof item.integration === "string" && ids.includes(item.integration))
    )
  })
  // ServerProvider used bare integration IDs for origins, unlike domain and connection keys.
  const bucket = (key: string) => ids.includes(key) || domains.includes(key) || server(key)
  pruneKeys(data.projects, bucket)
  pruneKeys(data.lastProject, (key, value) => bucket(key) || directory(value))
  if (record(data.projects)) {
    for (const key of Object.keys(data.projects)) pruneList(data.projects, key, project)
  }
}

function pruneLayout(data: Data) {
  if (record(data.sidebar)) pruneKeys(data.sidebar.workspaces, directory)
  if (record(data.sessionBar)) {
    pruneList(data.sessionBar, "all", tab)
    pruneList(data.sessionBar, "drafts", tab)
  }
  pruneKeys(data.sessionTabs, sessionKey)
  pruneKeys(data.sessionView, sessionKey)
}

function prunePage(data: Data) {
  for (const key of ["activeProject", "activeWorkspace"]) {
    if (directory(data[key])) delete data[key]
  }
  pruneKeys(data.lastProjectSession, (key, value) => directory(key) || (record(value) && directory(value.directory)))
  pruneKeys(data.workspaceExpanded, directory)
  pruneKeys(data.workspaceName, directory)
  pruneKeys(data.workspaceOrder, directory)
  if (record(data.workspaceOrder)) {
    for (const key of Object.keys(data.workspaceOrder)) pruneList(data.workspaceOrder, key, directory)
  }
}

function pruneProjects(data: Data) {
  pruneKeys(data.domains, (key) => domains.includes(key))
  if (record(data.domains)) pruneList(data.domains, "opencode", project)
  pruneList(data, "value", project)
}

function pruneNotifications(data: Data) {
  pruneKeys(data.byDomain, (key) => domains.includes(key))
  const notification = (item: unknown) => record(item) && directory(item.directory)
  if (record(data.byDomain)) pruneList(data.byDomain, "opencode", notification)
  pruneList(data, "list", notification)
}

function prunePermissions(data: Data) {
  pruneKeys(data.byDomain, (key) => domains.includes(key))
  const approval = (key: string) => key.includes("/") && sessionKey(key)
  if (record(data.byDomain)) pruneKeys(data.byDomain.opencode, approval)
  pruneKeys(data.autoAccept, approval)
  pruneKeys(data.autoAcceptEdits, approval)
}

function pruneForks(data: Data) {
  // Stable tuple: [domain, directory, session]. Older keys also start with a URL.
  pruneKeys(data.entries, (key) => {
    const parts = parse(key)
    if (!Array.isArray(parts) || (parts.length !== 3 && parts.length !== 4)) return false
    return domains.includes(parts.at(-3)) || directory(parts.at(-2))
  })
}

// Persist.global stores serialized JSON; default.dat holds the versioned fallback keys.
const records: [string[], (value: Data) => void][] = [
  [["server", "server.v3"], pruneServer],
  [["layout", "layout.v6"], pruneLayout],
  [["layout.page", "layout.page.v1"], prunePage],
  [["globalSync.project", "globalSync.project.v1"], pruneProjects],
  [["notification", "notification.v1", "notification.v2"], pruneNotifications],
  [["permission", "permission.v3", "permission.v4"], prunePermissions],
  [["session_history.v1"], (data) => pruneList(data, "entries", tab)],
  [["session.fork.drafts.v1"], pruneForks],
]

// Legacy workspace keys include the route or raw directory and optionally a session ID.
// Return only the fixed key family for logging, never the session ID.
function legacyKey(key: string) {
  if (server(key) || domains.includes(key) || directory(key)) return key
  const scope = scopes.find((dir) => key.startsWith(dir + "/"))
  if (!scope) return
  const suffix = key.slice(scope.length + 1)
  if (/^prompt(?:\/[^/]+)?\.v2$/.test(suffix)) return "prompt.v2"
  const match = /^(file|comments|terminal)(?:\/[^/]+)?\.v1$/.exec(suffix)
  if (match) return `${match[1]}.v1`
}

function pruneApp(store: Store, legacy: boolean) {
  const data = store.store
  const changed = new Set<string>()
  for (const [keys, prune] of records) {
    for (const key of keys) {
      const raw = data[key]
      const value = typeof raw === "string" ? parse(raw) : raw
      if (!record(value)) continue
      const before = JSON.stringify(value)
      prune(value)
      const after = JSON.stringify(value)
      if (before === after) continue
      data[key] = typeof raw === "string" ? after : value
      changed.add(key)
    }
  }
  if (legacy) {
    for (const key of Object.keys(data)) {
      const name = legacyKey(key)
      if (!name) continue
      delete data[key]
      changed.add(name)
    }
  }
  if (changed.size) store.store = data
  return changed
}

export function migrateRetiredBridges(getStore: (name?: string) => Store, log: (line: string) => void) {
  const removed: string[] = []
  const pruned: string[] = []
  let status = "complete"
  try {
    const settings = getStore()
    const data = settings.store
    if (data[marker] === true) {
      status = "already-complete"
      return
    }
    const keys = configKeys.filter((key) => Object.hasOwn(data, key))
    if (keys.length) {
      for (const key of keys) delete data[key]
      settings.store = data
      removed.push(...keys)
    }
    pruned.push(...pruneApp(getStore("opencode.global.dat"), false))
    pruned.push(...pruneApp(getStore("default.dat"), true))
    // Commit last: a failed store write must leave the migration retryable.
    settings.store = { ...data, [marker]: true }
  } catch {
    status = "retry-next-start"
  } finally {
    // Never log persisted values, dynamic session keys, or exceptions containing file contents.
    const app = pruned.length ? ` pruned=${pruned.join(",")}` : ""
    log(`[retired-bridges] migration=${status} removed=${removed.join(",") || "none"}${app}`)
  }
}
