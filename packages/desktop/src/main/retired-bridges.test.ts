import { expect, test } from "bun:test"
import { migrateRetiredBridges } from "./retired-bridges"

type Data = Record<string, unknown>
const json = JSON.stringify
const slug = (dir: string) => Buffer.from(dir).toString("base64url")

function profile(settings: Data = {}, global: Data = {}, legacy: Data = {}) {
  const files: Record<string, Data> = {
    "opencode.settings": settings,
    "opencode.global.dat": global,
    "default.dat": legacy,
  }
  const writes: string[] = []
  const logs: string[] = []
  function run(fail?: string) {
    migrateRetiredBridges(
      (name = "opencode.settings") => ({
        get store() {
          return structuredClone(files[name])
        },
        set store(value) {
          if (name === fail) throw new Error("sensitive store contents")
          files[name] = value
          writes.push(name)
        },
      }),
      (line) => logs.push(line),
    )
  }
  return { files, writes, logs, run }
}

test("removes only the three settings, reports names without values and skips a completed profile", () => {
  const keep = {
    codexConfig: { enabled: true, path: "/hermes" },
    claudeConfig: { enabled: true },
    openclawConfigBackup: "secret",
    defaultServerUrl: "http://localhost:18789",
    "remote-access.enabled": true,
  }
  const p = profile({ ...keep, openclawConfig: { token: "secret" }, hermesConfig: null, genericagentConfig: false })
  p.run()
  expect(p.files["opencode.settings"]).toEqual({ ...keep, "migration.retiredBridges.v1": true })
  expect(p.logs).toEqual([
    "[retired-bridges] migration=complete removed=openclawConfig,hermesConfig,genericagentConfig",
  ])
  const writes = [...p.writes]
  p.run()
  expect(p.writes).toEqual(writes)
  expect(p.logs[1]).toContain("already-complete")
})

test("cleans both server stores including bare origins while retaining normal projects, hosts and lookalikes", () => {
  const list = [
    "https://hermes.example",
    { type: "http", displayName: "OpenClaw", http: { url: "http://localhost:18789" } },
    { type: "http", integration: "other" },
  ]
  const local = [{ worktree: "/hermes/sub" }, { worktree: "/src/openclaw" }, { worktree: "/Hermes" }]
  const projects = { local, "ssh:hermes": local, "extra-agent/other": local }
  const data = json({
    list: [
      ...list,
      "extra-agent:openclaw",
      { type: "http", integration: "genericagent", http: { password: "secret" } },
    ],
    projects: {
      ...projects,
      local: [...local, { worktree: "/genericagent", expanded: true }],
      hermes: [],
      "extra-agent:openclaw": [],
      "extra-agent/genericagent": [],
    },
    lastProject: { local: "/hermes", openclaw: "/openclaw", "ssh:hermes": "/src/hermes" },
    note: "/openclaw",
  })
  const p = profile({}, { server: data }, { "server.v3": data })
  p.run()
  const expected = { list, projects, lastProject: { "ssh:hermes": "/src/hermes" }, note: "/openclaw" }
  expect(JSON.parse(String(p.files["opencode.global.dat"].server))).toEqual(expected)
  expect(JSON.parse(String(p.files["default.dat"]["server.v3"]))).toEqual(expected)
  expect(p.logs[0]).toContain("pruned=server,server.v3")
  expect(p.logs.join()).not.toContain("secret")
})

test("prunes only routed layout fields, encoded session keys, history and scoped draft tuples", () => {
  const normal = { directory: "/repo", title: "/openclaw", id: "a" }
  const retired = { directory: "/openclaw", id: "b" }
  const sessions = { [slug("/openclaw") + "/b"]: {}, [slug("/repo") + "/a"]: {} }
  const kept = { [slug("/repo") + "/a"]: {} }
  const drafts = { [json(["opencode", "/repo", "a"])]: ["extra-agent:hermes"] }
  const p = profile(
    {},
    {
      layout: json({
        sidebar: { workspaces: { "/hermes": true, "/repo": false } },
        sessionBar: { all: [normal, retired], drafts: [{ directory: "/repo", server: "extra-agent:hermes" }] },
        sessionTabs: sessions,
        sessionView: sessions,
      }),
      "session_history.v1": json({ entries: [normal, retired] }),
      "session.fork.drafts.v1": json({
        entries: {
          ...drafts,
          [json(["extra-agent/hermes", "/hermes", "b"])]: [],
          [json(["url", "extra-agent/openclaw", "/openclaw", "c"])]: [],
        },
      }),
    },
    {
      "layout.page.v1": json({
        activeProject: "/genericagent",
        activeWorkspace: "/repo",
        lastProjectSession: { "/repo": normal, "/openclaw": retired, "/old": retired },
        workspaceOrder: { "/repo": ["/repo", "/openclaw"], "/hermes": [] },
        workspaceName: { "/repo": "/hermes", "/hermes": "old" },
      }),
    },
  )
  p.run()
  const global = p.files["opencode.global.dat"]
  expect(JSON.parse(String(global.layout))).toEqual({
    sidebar: { workspaces: { "/repo": false } },
    sessionBar: { all: [normal], drafts: [] },
    sessionTabs: kept,
    sessionView: kept,
  })
  expect(global["session_history.v1"]).toBe(json({ entries: [normal] }))
  expect(global["session.fork.drafts.v1"]).toBe(json({ entries: drafts }))
  expect(JSON.parse(String(p.files["default.dat"]["layout.page.v1"]))).toEqual({
    activeWorkspace: "/repo",
    lastProjectSession: { "/repo": normal },
    workspaceOrder: { "/repo": ["/repo"] },
    workspaceName: { "/repo": "/hermes" },
  })
})

test("removes domain buckets, exact pseudo-projects and scoped approvals without matching payloads", () => {
  const project = { worktree: "/src/hermes", name: "genericagent" }
  const note = { directory: "/repo", metadata: { directory: "/openclaw" } }
  const approvals = { normal: "user", [slug("/repo") + "/*"]: "auto-all" }
  const old = { "extra-agent/hermes": [] }
  const p = profile(
    {},
    {
      "globalSync.project": json({ domains: { ...old, opencode: [project, { worktree: "/hermes" }] } }),
      notification: json({ byDomain: { ...old, opencode: [note, { directory: "/genericagent" }] } }),
      permission: json({ byDomain: { ...old, opencode: { ...approvals, [slug("/openclaw") + "/*"]: true } } }),
    },
    {
      "globalSync.project.v1": json({ value: [project, { worktree: "/openclaw" }] }),
      "notification.v2": json({ list: [note, { directory: "/hermes" }] }),
      "permission.v3": json({ autoAcceptEdits: { ...approvals, [slug("/hermes") + "/b"]: true } }),
    },
  )
  p.run()
  expect(p.files["opencode.global.dat"]).toEqual({
    "globalSync.project": json({ domains: { opencode: [project] } }),
    notification: json({ byDomain: { opencode: [note] } }),
    permission: json({ byDomain: { opencode: approvals } }),
  })
  expect(p.files["default.dat"]).toEqual({
    "globalSync.project.v1": json({ value: [project] }),
    "notification.v2": json({ list: [note] }),
    "permission.v3": json({ autoAcceptEdits: approvals }),
  })
})

test("does not rewrite malformed or unrelated data, arbitrary values or similar path prefixes", () => {
  const keep = {
    "server.v3": "{broken",
    "layout.v6": '  { "sessionBar": null } ',
    "prompt-history": json(["/hermes", "extra-agent:openclaw"]),
    "/genericagent/project/prompt.v2": "keep",
    "/openclaw/notes": "keep",
    "extra-agent:other": "keep",
    "extra-agent/hermes-other": "keep",
    "quick-assistant.v1": json({ directory: "/hermes" }),
  }
  const p = profile(
    {},
    {},
    {
      ...keep,
      "/hermes": "old",
      "/genericagent/prompt/secret.v2": "old",
      [slug("/openclaw") + "/terminal.v1"]: "old",
      "extra-agent:hermes": "old",
      "extra-agent/openclaw": "old",
    },
  )
  p.run()
  expect(p.files["default.dat"]).toEqual(keep)
  expect(p.logs[0]).toContain("prompt.v2")
  expect(p.logs.join()).not.toContain("secret")
})

test("failed writes do not mark completion or log exceptions, and the next start retries", () => {
  const p = profile({ openclawConfig: "secret" }, {}, { "extra-agent:hermes": "secret" })
  p.run("default.dat")
  expect(p.files["opencode.settings"]).toEqual({})
  expect(p.logs).toEqual(["[retired-bridges] migration=retry-next-start removed=openclawConfig"])
  p.run()
  expect(p.files["default.dat"]).toEqual({})
  expect(p.logs[1]).toContain("migration=complete")
})
