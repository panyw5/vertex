// Vertex keeps its data, config, cache, state, and session database apart from
// OpenCode. Desktop channels set VERTEX_APP_DIR (for example "vertex-dev")
// before the sidecar starts so Dev, Beta, and the stable app never share data.
const DEFAULT_APP_DIR = "vertex"
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export const DATABASE_FILE = "vertex.db"

export function appDir(env: NodeJS.ProcessEnv = process.env) {
  const value = env.VERTEX_APP_DIR?.trim()
  return value && SAFE_NAME.test(value) ? value : DEFAULT_APP_DIR
}

export function channelDatabaseFile(channel: string) {
  return `vertex-${channel.replace(/[^a-zA-Z0-9._-]/g, "-")}.db`
}

export * as AppDir from "./app-dir"
