import { describe, expect, test } from "bun:test"
import {
  isOtherServerBucket,
  mainDomain,
  projectsKey,
  regularServerKey,
  resolveLastRegularServerKey,
  resolveProjectsListKey,
} from "./domain"

describe("regular server routing", () => {
  test("keeps connection identity separate from the project bucket", () => {
    const sidecar = regularServerKey({ type: "sidecar", variant: "base" })
    const ssh = regularServerKey({ type: "ssh", host: "me@host" })
    const wsl = regularServerKey({ type: "sidecar", variant: "wsl", distro: "Ubuntu" })
    const loopback = regularServerKey({ type: "http", http: { url: "http://[::1]:4000" } })
    const remote = regularServerKey({ type: "http", http: { url: "https://server.example.test" } })
    const keys = [sidecar, ssh, wsl, loopback, remote]
    expect<string[]>(keys).toEqual([
      "sidecar",
      "ssh:me@host",
      "wsl:Ubuntu",
      "http://[::1]:4000",
      "https://server.example.test",
    ])
    expect(keys.map(projectsKey)).toEqual(["local", ssh, wsl, "local", remote])
  })

  test("prefers the resolved connection and protects other server buckets from alias cleanup", () => {
    expect(resolveProjectsListKey({ active: "sidecar", currentKey: "ssh:me@host" })).toBe("ssh:me@host")
    expect(resolveProjectsListKey({ active: "sidecar", currentKey: "ssh:me@host", bucketOverride: "workspace" })).toBe(
      "workspace",
    )
    expect(isOtherServerBucket("ssh:me@host", new Set(["local"]))).toBe(true)
    expect(isOtherServerBucket("local", new Set(["local"]))).toBe(false)
  })

  test("retains a remembered regular or absent key, and falls back only for a known non-regular key", () => {
    const sidecar = { key: regularServerKey({ type: "sidecar", variant: "base" }), domain: mainDomain }
    const ssh = { key: regularServerKey({ type: "ssh", host: "me@host" }), domain: mainDomain }
    const other = {
      key: regularServerKey({ type: "http", http: { url: "https://workspace.test" } }),
      domain: "workspace/preview" as const,
    }
    const pick = (servers: (typeof sidecar | typeof other)[], remembered: typeof sidecar.key) =>
      resolveLastRegularServerKey(servers, remembered, (server) => server.key, (server) => server.domain)
    expect(pick([other, sidecar, ssh], ssh.key)).toBe(ssh.key)
    expect(pick([other, sidecar], ssh.key)).toBe(ssh.key)
    expect(pick([other, sidecar, ssh], other.key)).toBe(sidecar.key)
    expect(pick([other], other.key)).toBeUndefined()
  })
})
