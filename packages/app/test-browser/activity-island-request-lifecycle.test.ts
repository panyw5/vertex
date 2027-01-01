import { describe, expect, test } from "bun:test"
import { createEffect, createMemo, createRoot, createSignal, For, onCleanup, Show, untrack } from "solid-js"
import { activityRequests, activitySessions, type IslandRequestItem } from "../src/components/activity-island/sessions"

function createPermissionSource(permissionID?: string, questionID?: string) {
  return {
    scope: "local",
    directory: "/repo",
    state: {
      session_status: { ses_1: { type: "busy" as const } },
      session: [{ id: "ses_1", title: "Test Session", time: { created: 1, updated: 2 } }],
      permission: {
        ses_1: permissionID
          ? [
              {
                id: permissionID,
                sessionID: "ses_1",
                permission: "external_directory",
                patterns: ["codex:/repo/worktree"],
                metadata: {},
                always: [],
              },
            ]
          : [],
      },
      question: {
        ses_1: questionID ? [{ id: questionID, sessionID: "ses_1", questions: [] }] : [],
      },
    },
  }
}

describe("activity island reactive lifecycle", () => {
  test("unmounts permission card cleanly without throwing Stale read from <Show> or aborting sibling effects", () => {
    const events: string[] = []
    const siblingStates: (string | undefined)[] = []

    const { setSource, dispose } = createRoot((stop) => {
      const [source, setSource] = createSignal(createPermissionSource("per_1"))
      const sessions = createMemo(() => activitySessions([source()], () => false))
      const requests = createMemo(() => activityRequests(sessions()))
      const currentRequest = createMemo(() => requests()[0])
      const currentRequestKey = createMemo(() => currentRequest()?.key)

      // Sibling effect simulating SessionTabPermissionCapsule / SessionPermissionDock clearing on finish.
      createEffect(() => {
        siblingStates.push(currentRequest()?.requestID)
      })

      // Mirrors compiled JSX for <Show when={currentRequestKey()} keyed> with initial snapshot fallback.
      const rendered = Show({
        get when() {
          return currentRequestKey()
        },
        keyed: true,
        children: (key: string) => {
          const initial = untrack(currentRequest)
          if (!initial) return null
          const item = () => {
            const current = currentRequest()
            return current?.key === key ? current : initial
          }
          if (item().kind === "permission") {
            const permissionInitial = untrack(item) as Extract<IslandRequestItem, { kind: "permission" }>
            const currentPermission = () => {
              const value = item()
              return value.kind === "permission" ? value : permissionInitial
            }
            const requestID = currentPermission().permission.id
            events.push(`mount:${requestID}`)
            onCleanup(() => {
              events.push(`unmount:${requestID}:${currentPermission().permission.id}`)
            })
          }
          return key
        },
      })

      createEffect(() => {
        ;(rendered as unknown as () => unknown)()
      })

      return { setSource, dispose: stop }
    })

    expect(events).toEqual(["mount:per_1"])
    expect(siblingStates).toEqual(["per_1"])

    // Simulate interactions.finish removing the permission synchronously.
    expect(() => setSource(createPermissionSource(undefined))).not.toThrow()
    expect(events).toEqual(["mount:per_1", "unmount:per_1:per_1"])
    expect(siblingStates).toEqual(["per_1", undefined])

    dispose()
  })

  test("switches cleanly from permission to question without reading undefined permission during teardown", () => {
    const lifecycle: string[] = []

    const { setSource, dispose } = createRoot((stop) => {
      const [source, setSource] = createSignal(createPermissionSource("per_1"))
      const sessions = createMemo(() => activitySessions([source()], () => false))
      const requests = createMemo(() => activityRequests(sessions()))
      const currentRequest = createMemo(() => requests()[0])
      const currentRequestKey = createMemo(() => currentRequest()?.key)

      const rendered = Show({
        get when() {
          return currentRequestKey()
        },
        keyed: true,
        children: (key: string) => {
          const initial = untrack(currentRequest)
          if (!initial) return null
          const item = () => {
            const current = currentRequest()
            return current?.key === key ? current : initial
          }
          if (initial.kind === "permission") {
            const currentPermission = () => {
              const value = item()
              return value.kind === "permission" ? value : initial
            }
            const requestID = currentPermission().permission.id
            lifecycle.push(`mount:permission:${requestID}`)
            onCleanup(() => {
              lifecycle.push(`unmount:permission:${currentPermission().permission.id}`)
            })
          } else {
            const currentQuestion = () => {
              const value = item()
              return value.kind === "question" ? value : initial
            }
            const requestID = currentQuestion().question.id
            lifecycle.push(`mount:question:${requestID}`)
            onCleanup(() => {
              lifecycle.push(`unmount:question:${currentQuestion().question.id}`)
            })
          }
          return key
        },
      })

      createEffect(() => {
        ;(rendered as unknown as () => unknown)()
      })

      return { setSource, dispose: stop }
    })

    expect(lifecycle).toEqual(["mount:permission:per_1"])

    expect(() => setSource(createPermissionSource(undefined, "que_1"))).not.toThrow()
    expect(lifecycle).toEqual(["mount:permission:per_1", "unmount:permission:per_1", "mount:question:que_1"])

    expect(() => setSource(createPermissionSource(undefined, undefined))).not.toThrow()
    expect(lifecycle).toEqual([
      "mount:permission:per_1",
      "unmount:permission:per_1",
      "mount:question:que_1",
      "unmount:question:que_1",
    ])

    dispose()
  })

  test("removes session rows from For cleanly when sessionMap drops the key", () => {
    const seen: string[] = []

    const { setSource, dispose } = createRoot((stop) => {
      const [source, setSource] = createSignal(createPermissionSource("per_1"))
      const sessions = createMemo(() => activitySessions([source()], () => false))
      const sessionMap = createMemo(() => new Map(sessions().map((session) => [session.key, session])))
      const sessionKeys = createMemo(() => sessions().map((session) => session.key))

      const rendered = For({
        get each() {
          return sessionKeys()
        },
        children: (key: string) => {
          const initial = untrack(() => sessionMap().get(key))
          if (!initial) return null
          const item = () => sessionMap().get(key) ?? initial
          seen.push(`mount:${item().id}`)
          onCleanup(() => {
            seen.push(`unmount:${item().id}`)
          })
          return key
        },
      })

      createEffect(() => {
        ;(rendered as unknown as () => unknown)()
      })

      return { setSource, dispose: stop }
    })

    expect(seen).toEqual(["mount:ses_1"])

    expect(() =>
      setSource({
        scope: "local",
        directory: "/repo",
        state: {
          session_status: { ses_1: { type: "idle" } },
          session: [{ id: "ses_1", title: "Test Session", time: { created: 1, updated: 3 } }],
          permission: { ses_1: [] },
          question: { ses_1: [] },
        },
      }),
    ).not.toThrow()
    expect(seen).toEqual(["mount:ses_1", "unmount:ses_1"])

    dispose()
  })

  test("unmounts virtual timeline row cleanly when virtualItemByKey drops the key", () => {
    const sizes: number[] = []
    const lifecycle: string[] = []

    const { setMap, dispose } = createRoot((stop) => {
      const [map, setMap] = createSignal(new Map<string, { key: string; start: number; size: number }>([
        ["row_1", { key: "row_1", start: 0, size: 120 }],
      ]))
      const liveItem = createMemo(() => map().get("row_1"))

      const rendered = Show({
        get when() {
          return liveItem() ? "row_1" : undefined
        },
        keyed: true,
        children: (key: string) => {
          const initial = untrack(liveItem)
          if (!initial) return null
          const item = createMemo(() => map().get(key) ?? initial)
          lifecycle.push(`mount:${key}`)
          createEffect(() => {
            sizes.push(item().size)
          })
          onCleanup(() => {
            lifecycle.push(`unmount:${key}:${item().size}`)
          })
          return key
        },
      })

      createEffect(() => {
        ;(rendered as unknown as () => unknown)()
      })

      return { setMap, dispose: stop }
    })

    expect(lifecycle).toEqual(["mount:row_1"])
    expect(sizes).toEqual([120])

    expect(() => setMap(new Map())).not.toThrow()
    expect(lifecycle).toEqual(["mount:row_1", "unmount:row_1:120"])

    dispose()
  })
})
