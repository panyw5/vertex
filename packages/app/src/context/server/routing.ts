import type { ServerConnection } from "../server"
import {
  findRegularServer,
  mainDomain,
  regularServerKey,
  resolveLastRegularServerKey,
  resolveProjectsListKey,
  type DomainId,
} from "./domain"

export { mainDomain, type DomainId } from "./domain"

export const serverKey = regularServerKey

// All workspaces use the selected server, independent of their directory name.
export const domainFromServer = (_conn?: ServerConnection.Any): DomainId => mainDomain
export const domainFromDirectory = (_directory?: string): DomainId => mainDomain
export const domainForEvent = (name: string, emittingDomain: DomainId): DomainId =>
  name === "global" ? emittingDomain : domainFromDirectory(name)

export const firstRegularServer = (servers: readonly ServerConnection.Any[]) =>
  findRegularServer(servers, domainFromServer)

export const firstServerForDomain = (servers: readonly ServerConnection.Any[], domain: DomainId) =>
  domain === mainDomain ? firstRegularServer(servers) : undefined

export const lastRegularServerKey = (servers: readonly ServerConnection.Any[], remembered: ServerConnection.Key) =>
  resolveLastRegularServerKey(servers, remembered, serverKey, domainFromServer)

export function projectBucketForServer(active: string, conn?: ServerConnection.Any) {
  return resolveProjectsListKey({
    active,
    currentKey: conn ? serverKey(conn) : undefined,
  })
}
