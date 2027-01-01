import { pathIdentityKey } from "@opencode-ai/core/util/path"
import { mainDomain, type DomainId } from "./domain"

// Persisted routing identifiers. Keep these independent of the sidebar descriptors.
export const legacyExtraAgentRoutes = {
  openclaw: { directory: "/openclaw", sessionListFailedTitleKey: "toast.session.listFailed.openclaw.title" },
  hermes: { directory: "/hermes", sessionListFailedTitleKey: "toast.session.listFailed.hermes.title" },
  genericagent: { directory: "/genericagent", sessionListFailedTitleKey: "toast.session.listFailed.genericagent.title" },
} as const

export type ExtraAgentId = string
type RegisteredId = keyof typeof legacyExtraAgentRoutes
export type LegacyIntegrationFields = { integration?: ExtraAgentId }
type IntegratedConnection = LegacyIntegrationFields & { type: string }

export const extraAgentIds: readonly string[] = Object.keys(legacyExtraAgentRoutes)

export const isExtraAgentIntegration = (value?: string): value is RegisteredId =>
  !!value && extraAgentIds.includes(value)

const domainPrefix = "extra-agent/"
export type LegacyDomainId = `${typeof domainPrefix}${string}`
export const extraAgentDomain = (id: ExtraAgentId): LegacyDomainId => `${domainPrefix}${id}`

export const domainFromIntegration = (value?: string): DomainId =>
  isExtraAgentIntegration(value) ? extraAgentDomain(value) : mainDomain

export const legacyServerDomain = (conn?: LegacyIntegrationFields) => domainFromIntegration(conn?.integration)

export const extraAgentIdFromDomain = (value?: string) => {
  if (!value?.startsWith(domainPrefix)) return undefined
  const id = value.slice(domainPrefix.length)
  return isExtraAgentIntegration(id) ? id : undefined
}

export const isExtraAgentDomain = (value?: string): value is LegacyDomainId => !!extraAgentIdFromDomain(value)

export const extraAgentConnection = <T extends LegacyIntegrationFields>(servers: readonly T[], id: ExtraAgentId) =>
  servers.find((server) => server.integration === id)

export const legacyConnectionInDomain = <T extends LegacyIntegrationFields>(servers: readonly T[], domain: DomainId) =>
  domain.startsWith(domainPrefix) ? extraAgentConnection(servers, domain.slice(domainPrefix.length)) : undefined

export const legacyServerKey = (conn: IntegratedConnection) =>
  conn.type === "http" && isExtraAgentIntegration(conn.integration) ? `extra-agent:${conn.integration}` : undefined

export const legacyProjectBucket = (conn?: LegacyIntegrationFields) => {
  const id = conn?.integration
  return isExtraAgentIntegration(id) ? id : undefined
}

const directoryKeys = extraAgentIds.filter(isExtraAgentIntegration).map(
  (id) => [pathIdentityKey(legacyExtraAgentRoutes[id].directory), id] as const,
)

/** Domain routing recognises exact workspace identities, not descendants. */
export function legacyWorkspaceBucket(directory?: string) {
  if (!directory) return undefined
  const key = pathIdentityKey(directory)
  return directoryKeys.find(([root]) => root === key)?.[1]
}

/** Path persistence has always treated raw descendants (but not aliases) as virtual too. */
export function isLegacyVirtualPath(directory?: string) {
  if (!directory) return false
  return Object.values(legacyExtraAgentRoutes).some(({ directory: root }) =>
    directory === root || directory.startsWith(`${root}/`),
  )
}

export function legacySessionListFailedTitleKey(conn?: LegacyIntegrationFields) {
  const id = legacyProjectBucket(conn)
  return id ? legacyExtraAgentRoutes[id].sessionListFailedTitleKey : undefined
}

export const extraAgentActive = (
  id: ExtraAgentId,
  input?: { directory?: string; integration?: string; pathname?: string },
) => {
  if (input?.integration !== id || legacyWorkspaceBucket(input.directory) !== id) return false
  return !!input.pathname?.match(/\/session(?:\/|$)/)
}
