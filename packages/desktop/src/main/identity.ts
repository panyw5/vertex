// Single source for how each Vertex desktop channel identifies itself to the OS.
// Shared by the Electron main process and electron-builder, so it must stay
// free of Electron imports.
export type Channel = "dev" | "beta" | "prod"

export type Identity = {
  appId: string
  name: string
  dataDir: string
  protocol: string
  packageName: string
}

export const IDENTITIES: Record<Channel, Identity> = {
  dev: {
    appId: "io.github.panyw5.vertex.dev",
    name: "Vertex Dev",
    dataDir: "vertex-dev",
    protocol: "vertex-dev",
    packageName: "vertex-dev",
  },
  beta: {
    appId: "io.github.panyw5.vertex.beta",
    name: "Vertex Beta",
    dataDir: "vertex-beta",
    protocol: "vertex",
    packageName: "vertex-beta",
  },
  prod: {
    appId: "io.github.panyw5.vertex",
    name: "Vertex",
    dataDir: "vertex",
    protocol: "vertex",
    packageName: "vertex",
  },
}

export const RELEASE_REPOSITORY = { owner: "panyw5", repo: "vertex" } as const

export function parseChannel(raw: string | undefined): Channel {
  return raw === "dev" || raw === "beta" || raw === "prod" ? raw : "dev"
}
