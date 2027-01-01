import { describe, expect, test } from "bun:test"
import { isOtherServerBucket, isServerBucket, projectsKey, resolveServerList, ServerConnection } from "./server"
import {
  domainFromServer,
  firstServerForDomain,
  lastRegularServerKey,
  mainDomain,
  projectBucketForServer,
} from "./server/routing"

describe("resolveServerList", () => {
  test("lets startup auth_token credentials override a persisted same-url server", () => {
    const list = resolveServerList({
      stored: [{ url: "https://server.example.test" }],
      props: [
        {
          type: "http",
          authToken: true,
          http: {
            url: "https://server.example.test",
            username: "opencode",
            password: "secret",
          },
        },
      ],
    })

    expect(list).toHaveLength(1)
    expect(list[0]?.type).toBe("http")
    expect(list[0]?.http).toEqual({
      url: "https://server.example.test",
      username: "opencode",
      password: "secret",
    })
    expect(list[0]?.type === "http" ? list[0].authToken : false).toBe(true)
    expect(ServerConnection.key(list[0]!) as string).toBe("https://server.example.test")
  })

  test("uses stable keys for extra-agent connections across port changes", () => {
    const first = ServerConnection.key({
      type: "http",
      integration: "genericagent",
      http: { url: "http://127.0.0.1:40101" },
    })
    const next = ServerConnection.key({
      type: "http",
      integration: "genericagent",
      http: { url: "http://127.0.0.1:40102" },
    })

    expect(first as string).toBe("extra-agent:genericagent")
    expect(next).toBe(first)
  })

  test("keeps persisted credentials when startup has no auth_token", () => {
    const list = resolveServerList({
      stored: [
        {
          url: "https://server.example.test",
          username: "opencode",
          password: "saved",
        },
      ],
      props: [{ type: "http", http: { url: "https://server.example.test" } }],
    })

    expect(list).toHaveLength(1)
    expect(list[0]?.type).toBe("http")
    expect(list[0]?.http).toEqual({
      url: "https://server.example.test",
      username: "opencode",
      password: "saved",
    })
    expect(list[0]?.type === "http" ? list[0].authToken : true).toBeUndefined()
  })
})

describe("projectBucketForServer", () => {
  test("collapses local sidecar and loopback urls onto the same bucket", () => {
    expect(projectsKey("sidecar")).toBe("local")
    expect(projectsKey("http://127.0.0.1:4096")).toBe("local")
    expect(projectsKey("http://localhost:4096")).toBe("local")
  })

  test("prefers the resolved current connection over a stale active key", () => {
    expect(
      projectBucketForServer("https://stale.example.test", {
        type: "sidecar",
        variant: "base",
        http: { url: "http://127.0.0.1:4000" },
      }),
    ).toBe("local")
  })

  test("uses extra-agent integration as the list key while browsing that domain", () => {
    expect(
      projectBucketForServer("extra-agent:openclaw", {
        type: "http",
        integration: "openclaw",
        http: { url: "http://localhost:4000" },
      }),
    ).toBe("openclaw")
  })

  test("falls back to active when current is missing", () => {
    expect(projectBucketForServer("sidecar")).toBe("local")
    expect(projectBucketForServer("https://remote.example.test")).toBe("https://remote.example.test")
  })
})

describe("domain connection selection", () => {
  test("a bridge and an SSH proxy on the same URL keep distinct keys, buckets, and domains", () => {
    const http = { url: "http://127.0.0.1:4000" }
    const ssh = { type: "ssh", host: "me@host", http } satisfies ServerConnection.Ssh
    const bridge = { type: "http", integration: "hermes", http } satisfies ServerConnection.Http
    const list = resolveServerList({ props: [bridge, ssh], stored: [] })
    expect(list).toEqual([bridge, ssh])
    expect(projectBucketForServer("", ssh)).toBe("ssh:me@host")
    expect(projectBucketForServer("", bridge)).toBe("hermes")
    expect(firstServerForDomain(list, mainDomain)).toBe(ssh)
    expect(firstServerForDomain(list, domainFromServer(bridge))).toBe(bridge)
    expect(lastRegularServerKey(list, ServerConnection.key(bridge))).toBe(ServerConnection.key(ssh))
  })
})

describe("server bucket isolation", () => {
  test("only this machine and SSH hosts count as server buckets", () => {
    expect(isServerBucket("local")).toBe(true)
    expect(isServerBucket("ssh:me@box")).toBe(true)
    expect(isServerBucket("genericagent")).toBe(false)
    expect(isServerBucket("http://remote:4096")).toBe(false)
    expect(isOtherServerBucket("ssh:me@box", new Set(["local"]))).toBe(true)
    expect(isOtherServerBucket("local", new Set(["local"]))).toBe(false)
    expect(isOtherServerBucket("genericagent", new Set(["local"]))).toBe(false)
  })
})
