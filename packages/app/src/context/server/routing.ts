import type { ServerConnection } from "../server"
import {
  findRegularServer,
  mainDomain,
  makeServerKey,
  regularServerKey,
  resolveLastRegularServerKey,
  resolveProjectsListKey,
  type DomainId,
} from "./domain"
import {
  domainFromIntegration,
  isLegacyVirtualPath,
  legacyConnectionInDomain,
  legacyProjectBucket,
  legacyServerDomain,
  legacyServerKey,
  legacySessionListFailedTitleKey,
  legacyWorkspaceBucket,
} from "./legacy-extra-agent"

export { mainDomain, type DomainId } from "./domain"

// Bind the current compatibility policy here; callers only deal with routing identities.
export function serverKey(conn: ServerConnection.Any) {
  const override = legacyServerKey(conn)
  return override ? makeServerKey(override) : regularServerKey(conn)
}

export const domainFromServer = legacyServerDomain
export const workspaceBucketOverride = legacyWorkspaceBucket
export const domainFromDirectory = (directory?: string): DomainId =>
  domainFromIntegration(workspaceBucketOverride(directory))
export const domainForEvent = (name: string, emittingDomain: DomainId): DomainId =>
  name === "global" ? emittingDomain : domainFromDirectory(name)
export const isVirtualWorkspacePath = isLegacyVirtualPath
export const sessionListFailedTitleKey = legacySessionListFailedTitleKey

export const firstRegularServer = (servers: readonly ServerConnection.Any[]) =>
  findRegularServer(servers, domainFromServer)

export const firstServerForDomain = (servers: readonly ServerConnection.Any[], domain: DomainId) =>
  domain === mainDomain ? firstRegularServer(servers) : legacyConnectionInDomain(servers, domain)

export const lastRegularServerKey = (servers: readonly ServerConnection.Any[], remembered: ServerConnection.Key) =>
  resolveLastRegularServerKey(servers, remembered, serverKey, domainFromServer)

export function projectBucketForServer(active: string, conn?: ServerConnection.Any) {
  return resolveProjectsListKey({
    active,
    currentKey: conn ? serverKey(conn) : undefined,
    bucketOverride: legacyProjectBucket(conn),
  })
}
