import { describe, expect, test } from "bun:test"
import { createExtensionCommandHandler, createExtensionCommandPlaceholder } from "./command"
import { createCommandContextRegistry, freezeCommandContext } from "./command-context"
import type { CommandContext } from "./context"

describe("command-context", () => {
  test("returns an empty frozen snapshot outside a session page or when only hidden keep-alive pages exist", () => {
    const registry = createCommandContextRegistry()

    // Outside any session page (home, settings).
    const empty = registry.snapshot()
    expect(empty).toEqual({})
    expect(Object.isFrozen(empty)).toBe(true)

    // Keep-alive hidden session page must not publish.
    const releaseHidden = registry.register({
      active: () => false,
      read: () => ({ directory: "/hidden", sessionID: "ses-hidden", file: { directory: "/hidden", path: "a.ts" } }),
    })
    expect(registry.snapshot()).toEqual({})

    // Active session page publishes alongside a hidden keep-alive page.
    let fileOpen = false
    const releaseActive = registry.register({
      active: () => true,
      read: () => ({
        directory: "/workspace",
        sessionID: "ses-active",
        ...(fileOpen ? { file: { directory: "/workspace", path: "src/main.ts" } } : {}),
      }),
    })

    const withoutFile = registry.snapshot()
    expect(withoutFile).toEqual({ directory: "/workspace", sessionID: "ses-active" })
    expect("file" in withoutFile).toBe(false)
    expect(Object.isFrozen(withoutFile)).toBe(true)

    // Once file preview shows a file tab, `file` is included and frozen too.
    fileOpen = true
    const withFile = registry.snapshot()
    expect(withFile).toEqual({
      directory: "/workspace",
      sessionID: "ses-active",
      file: { directory: "/workspace", path: "src/main.ts" },
    })
    expect(Object.isFrozen(withFile)).toBe(true)
    expect(Object.isFrozen(withFile.file)).toBe(true)

    // Ambiguous multiple active pages fail safe to empty.
    const releaseSecond = registry.register({
      active: () => true,
      read: () => ({ directory: "/other", sessionID: "ses-other" }),
    })
    expect(registry.snapshot()).toEqual({})

    releaseSecond()
    expect(registry.snapshot()).toEqual({
      directory: "/workspace",
      sessionID: "ses-active",
      file: { directory: "/workspace", path: "src/main.ts" },
    })

    // Unmounting active session page clears focus context.
    releaseActive()
    expect(registry.snapshot()).toEqual({})
    releaseHidden()
  })

  test("lazy command placeholder captures and freezes snapshot synchronously before async activation and does not drift on navigation", async () => {
    const registry = createCommandContextRegistry()
    let current: CommandContext = {
      directory: "/repo-a",
      sessionID: "session-a",
      file: { directory: "/repo-a", path: "src/a.ts" },
    }
    let active = true
    const release = registry.register({
      active: () => active,
      read: () => current,
    })

    const activationGate = Promise.withResolvers<void>()
    const received: Array<{ source: unknown; context: CommandContext | undefined }> = []
    let liveRunner: ReturnType<typeof createExtensionCommandHandler> | undefined

    const placeholderOnSelect = createExtensionCommandPlaceholder({
      id: "ext.acme.demo.inspect",
      snapshot: () => registry.snapshot(),
      activate: async () => {
        await activationGate.promise
        liveRunner = createExtensionCommandHandler({
          extensionID: "acme.demo",
          commandID: "inspect",
          title: "Inspect",
          run: (source, context) => {
            received.push({ source, context })
          },
          toast: () => {},
        })
      },
      resolve: () => liveRunner,
    })

    // Trigger command while on /repo-a/session-a with src/a.ts open.
    const pending = placeholderOnSelect("palette")

    // Navigate to a different session and then leave to home while activation is still awaiting.
    current = { directory: "/repo-b", sessionID: "session-b", file: { directory: "/repo-b", path: "src/b.ts" } }
    active = false

    activationGate.resolve()
    await pending

    expect(received).toHaveLength(1)
    expect(received[0]!.source).toBe("palette")
    expect(received[0]!.context).toEqual({
      directory: "/repo-a",
      sessionID: "session-a",
      file: { directory: "/repo-a", path: "src/a.ts" },
    })
    expect(Object.isFrozen(received[0]!.context)).toBe(true)
    expect(Object.isFrozen(received[0]!.context?.file)).toBe(true)
    release()
  })

  test("freezeCommandContext strips empty fields and deeply freezes", () => {
    expect(freezeCommandContext(undefined)).toEqual({})
    const frozen = freezeCommandContext({
      directory: "/workspace",
      sessionID: "",
      file: { directory: "/workspace", path: "" },
    })
    expect(frozen).toEqual({ directory: "/workspace" })
    expect(Object.isFrozen(frozen)).toBe(true)
  })
})
