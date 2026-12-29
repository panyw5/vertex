import type { ExtensionBridge } from "./api"

type Snapshot = Readonly<{ locale: string; theme: string }>
type Listener = (snapshot: Snapshot) => void

export function createHostServices(
  read: () => Snapshot,
  bridge: Pick<ExtensionBridge, "storage">,
  connection: () => unknown,
) {
  const listeners = new Set<Listener>()
  const snapshot = () => Object.freeze({ ...read() })
  function publish(next: Snapshot) {
    const value = Object.freeze({ ...next })
    for (const notify of [...listeners]) {
      if (listeners.has(notify)) notify(value)
    }
  }
  function bind(id: string, signal: AbortSignal) {
    const client = connection()
    const current = () => !signal.aborted && client === connection()
    function check() {
      if (!current()) throw new DOMException("Extension is no longer active", "AbortError")
    }
    function onChange(listener: Listener) {
      check()
      const failed = () => console.warn(`[extension-host] host listener failed id=${id}`)
      const notify = (value: Snapshot) => {
        if (!current()) return
        try {
          void Promise.resolve(listener(value)).catch(failed)
        } catch {
          failed()
        }
      }
      const off = () => {
        listeners.delete(notify)
        signal.removeEventListener("abort", off)
      }
      listeners.add(notify)
      signal.addEventListener("abort", off, { once: true })
      return off
    }
    function store(directory?: string) {
      async function request(op: "get" | "set" | "remove", key: string, value?: string) {
        check()
        const result = await bridge.storage(id, { op, key, value, directory }, signal)
        check()
        return result
      }
      return {
        get: (key: string) => request("get", key),
        async set(key: string, value: string) {
          await request("set", key, value)
        },
        async remove(key: string) {
          await request("remove", key)
        },
      }
    }
    return {
      host: {
        snapshot: () => {
          check()
          return snapshot()
        },
        onChange,
      },
      storage: {
        global: store(),
        workspace(directory: string) {
          check()
          if (!directory?.trim()) throw new Error("A workspace directory is required")
          return store(directory)
        },
      },
    }
  }
  return { bind, publish }
}

export type HostServices = ReturnType<typeof createHostServices>["bind"]
