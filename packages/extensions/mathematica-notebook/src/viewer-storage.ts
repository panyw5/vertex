import type { ExtensionContext } from "@opencode-ai/extension-kit/web"

// Optional capabilities so this bundle also runs on hosts predating them.
type StorageContext = Partial<Pick<ExtensionContext, "storage" | "signal">>

export const preferenceKeys = {
  font: "oc-nb-font-scale",
  spacing: "oc-nb-line-height",
  wrap: "oc-nb-wrap",
}

export function readNumber(min: number, max: number) {
  return (raw: string) => {
    const value = Number(raw)
    return value >= min && value <= max ? value : undefined
  }
}

export function readWrap(raw: string) {
  return raw === "1" ? true : raw === "0" ? false : undefined
}

type Folds = Record<number, boolean>

export function readFolds(revision: string) {
  return (raw: string): Folds | undefined => {
    try {
      const record = JSON.parse(raw)
      if (record?.revision !== revision) return
      const folds = record.folds
      if (!folds || typeof folds !== "object" || Array.isArray(folds)) return
      if (Object.entries(folds).some(([key, value]) => !/^(0|[1-9]\d*)$/.test(key) || typeof value !== "boolean"))
        return
      return folds
    } catch {}
  }
}

type LegacyStore = Pick<Storage, "getItem" | "setItem" | "removeItem">

export function createViewerStorage(
  { storage, signal }: StorageContext,
  warn: (message: string) => void,
  legacy: () => LegacyStore = () => globalThis.localStorage,
) {
  // Serialize migration and user writes per scope/key, including across viewer
  // remounts. Inactive keys retain neither promises nor per-file state.
  const pending = new Map<string, Promise<void>>()
  const enqueue = (id: string, op: () => Promise<void>) => {
    const job = (pending.get(id) ?? Promise.resolve()).then(op).catch(() => {
      if (!signal?.aborted) warn("Notebook storage operation failed")
    })
    pending.set(id, job)
    return job.finally(() => {
      if (pending.get(id) === job) pending.delete(id)
    })
  }

  const entry = (legacyKey: string, directory?: string) => {
    const id = JSON.stringify([directory, legacyKey])
    const store = () => (directory === undefined ? storage!.global : storage!.workspace(directory))
    // The host limits key length. Keep long and non-ASCII paths out of host keys.
    let workspaceKey: Promise<string> | undefined
    const key = () =>
      directory === undefined
        ? legacyKey
        : (workspaceKey ??= crypto.subtle.digest("SHA-256", new TextEncoder().encode(legacyKey)).then((digest) => {
            const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
            return `fold:${hex}`
          }))
    let edited = false
    const readLegacy = () => {
      try {
        return legacy().getItem(legacyKey)
      } catch {
        return null
      }
    }
    return {
      load<T>(decode: (raw: string) => T | undefined, apply: (value: T) => void, current: () => boolean) {
        const active = () => !edited && !signal?.aborted && current()
        const applyRaw = (raw: string | null) => {
          if (raw === null || !active()) return false
          const value = decode(raw)
          if (value === undefined) return false
          apply(value)
          return true
        }
        if (!storage) {
          applyRaw(readLegacy())
          return Promise.resolve()
        }
        return enqueue(id, async () => {
          if (!active()) return
          const storageKey = await key()
          if (!active()) return
          const target = store()
          const raw = await target.get(storageKey)
          if (!active()) return
          // Only a confirmed miss permits migration. A failed get or an
          // existing (even invalid) host value must never be overwritten here.
          if (raw !== null) {
            applyRaw(raw)
            return
          }
          const old = readLegacy()
          if (old === null || !applyRaw(old) || !active()) return
          await target.set(storageKey, old)
          try {
            // Preserve a legacy value that another client changed meanwhile.
            if (readLegacy() === old) legacy().removeItem(legacyKey)
          } catch {}
        })
      },
      write(raw: string) {
        edited = true
        if (signal?.aborted) return Promise.resolve()
        if (storage) {
          return enqueue(id, async () => {
            if (signal?.aborted) return
            const storageKey = await key()
            if (!signal?.aborted) await store().set(storageKey, raw)
          })
        }
        try {
          legacy().setItem(legacyKey, raw)
        } catch {}
        return Promise.resolve()
      },
    }
  }
  return {
    preference: (key: string) => entry(key),
    folds: (directory: string, path: string) => entry(`oc-nb-fold:${path}`, directory),
  }
}
