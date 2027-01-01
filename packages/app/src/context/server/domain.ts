/** The ordinary runtime domain follows the selected regular connection. A domain is not a server key. */
export const mainDomain = "opencode" as const
export type DomainId = typeof mainDomain | `${string}/${string}`

export type ServerKey = string & { _brand: "Key" }
export const makeServerKey = (value: string) => value as ServerKey

type ConnectionIdentity =
  | { type: "http"; http: { url: string } }
  | { type: "sidecar"; variant: "base" }
  | { type: "sidecar"; variant: "wsl"; distro: string }
  | { type: "ssh"; host: string }

export function regularServerKey(conn: ConnectionIdentity): ServerKey {
  switch (conn.type) {
    case "http":
      return makeServerKey(conn.http.url)
    case "sidecar":
      return makeServerKey(conn.variant === "wsl" ? `wsl:${conn.distro}` : "sidecar")
    case "ssh":
      return makeServerKey(`ssh:${conn.host}`)
  }
}

export function hostnameFromUrl(input: string) {
  try {
    const normalized = /^https?:\/\//.test(input) ? input : `http://${input}`
    return new URL(normalized).hostname
  } catch {
    return undefined
  }
}

export function isLocalHost(url: string) {
  const host = hostnameFromUrl(url)
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" ? "local" : undefined
}

export const isSshServerBucket = (key: string) => key.startsWith("ssh:")

/** Project buckets protected from cross-host alias cleanup. */
export const isServerBucket = (key: string) => key === "local" || isSshServerBucket(key)
export const isOtherServerBucket = (key: string, own: ReadonlySet<string>) => isServerBucket(key) && !own.has(key)

export function projectsKey(key: string) {
  if (!key) return ""
  if (key === "sidecar" || isLocalHost(key)) return "local"
  return key
}

export function resolveProjectsListKey(input: { active: string; currentKey?: string; bucketOverride?: string }) {
  return input.bucketOverride ?? projectsKey(input.currentKey || input.active)
}

export function findRegularServer<T>(servers: readonly T[], domainOf: (server: T) => DomainId) {
  return servers.find((server) => domainOf(server) === mainDomain)
}

/** Keep a remembered key if its connection is temporarily absent (e.g. an SSH tunnel is down). */
export function resolveLastRegularServerKey<T>(
  servers: readonly T[],
  remembered: ServerKey,
  keyOf: (server: T) => ServerKey,
  domainOf: (server: T) => DomainId,
) {
  const previous = servers.find((server) => keyOf(server) === remembered)
  if (!previous || domainOf(previous) === mainDomain) return remembered
  const fallback = findRegularServer(servers, domainOf)
  return fallback === undefined ? undefined : keyOf(fallback)
}
