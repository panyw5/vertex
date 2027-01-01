import { createContext, createEffect, createMemo, onCleanup, useContext, type ParentProps } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { ServerConnection, useServer } from "@/context/server"
import { mainDomain } from "@/context/server/routing"
import { createSdkForServer } from "@/utils/server"
import { createAssistantApi, type Assistant, type AssistantBusEvent, type AssistantEvent, type AssistantWork } from "./api"
import { mergeTimeline, mergeWork, updateAssistants } from "./reducers"

type Listener = (event: AssistantBusEvent) => void
const busTypes = new Set(["assistant.updated", "assistant.deleted", "assistant.event", "assistant.work.updated"])

function createAssistantStore() {
  const server = useServer()
  const sdk = useGlobalSDK()
  const platform = usePlatform()
  const language = useLanguage()
  const connection = createMemo(() => {
    const regular = server.regularKey
    const conn = server.list.find((candidate) => ServerConnection.key(candidate) === regular) ?? server.currentFor(mainDomain)
    if (!conn || server.domainFor(ServerConnection.key(conn)) !== mainDomain) return
    return conn.http
  })
  const options = () => ({ fetch: platform.fetch, locale: language.locale })
  const api = createMemo(() => {
    const http = connection()
    return http && createAssistantApi({ server: http, ...options() })
  })
  const sessionClient = (directory?: string) => {
    const http = connection()
    if (!http) throw new Error(language.t("assistant.unavailable"))
    return createSdkForServer({ server: http, ...options(), directory, throwOnError: true })
  }

  const [state, setState] = createStore<{ list: Assistant[]; loading: boolean; error?: unknown }>({ list: [], loading: true })
  const listeners = new Set<Listener>()
  let inflight: AssistantBusEvent[] | undefined
  let version = 0
  const apply: Listener = (event) => {
    if (event.type === "assistant.updated" || event.type === "assistant.deleted") {
      inflight?.push(event)
      setState("list", (list) => reconcile(updateAssistants(list, event))(list))
    }
    for (const listener of listeners) listener(event)
  }
  const refresh = async () => {
    const client = api()
    const request = ++version
    const events: AssistantBusEvent[] = []
    inflight = events
    setState({ loading: true, error: undefined })
    try {
      if (!client) throw new Error(language.t("assistant.unavailable"))
      const list = await client.list()
      if (request === version) setState("list", reconcile(events.reduce(updateAssistants, list)))
    } catch (error) {
      if (request === version) setState("error", error)
    } finally {
      if (request === version) {
        inflight = undefined
        setState("loading", false)
      }
    }
  }
  createEffect(() => {
    api()
    setState("list", [])
    void refresh()
    onCleanup(() => { version++; inflight = undefined })
  })
  onCleanup(sdk.listenAll(({ domain, details }) => {
    if (domain !== mainDomain || !api()) return
    if (busTypes.has(details.type)) apply(details as unknown as AssistantBusEvent)
  }))
  const onReload = () => { void refresh() }
  window.addEventListener("opencode:backend-reloaded", onReload)
  onCleanup(() => window.removeEventListener("opencode:backend-reloaded", onReload))
  return {
    state, api, sessionClient, refresh, apply,
    listen(listener: Listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

const Context = createContext<ReturnType<typeof createAssistantStore>>()

export function AssistantProvider(props: ParentProps) {
  return <Context.Provider value={createAssistantStore()}>{props.children}</Context.Provider>
}

export function useAssistants() {
  const store = useContext(Context)
  if (!store) throw new Error("AssistantProvider is missing")
  return store
}

// The page owns this cache. A keyed mount keeps cursors, drafts and in-flight
// results isolated when switching either assistants or regular servers.
export function useAssistantPage(id: string, api: ReturnType<typeof createAssistantApi>) {
  const store = useAssistants()
  const [state, setState] = createStore({
    selected: undefined as Assistant | undefined,
    deleted: false,
    events: [] as AssistantEvent[],
    work: [] as AssistantWork[],
    more: false,
    loading: true,
    timelineLoading: true,
    workLoading: true,
    error: undefined as unknown,
    timelineError: undefined as unknown,
    workError: undefined as unknown,
  })
  let cursor: number | undefined
  let selectedRevision = 0
  let disposed = false
  onCleanup(() => { disposed = true })
  onCleanup(store.listen((event) => {
    if (event.type === "assistant.updated" && event.properties.assistant.id === id) {
      const assistant = event.properties.assistant
      if (state.selected && state.selected.time.updated > assistant.time.updated) return
      selectedRevision++
      setState({ selected: assistant, error: undefined })
    }
    if (event.type === "assistant.deleted" && event.properties.id === id) {
      selectedRevision++
      setState({ deleted: true, selected: undefined })
    }
    if (event.type === "assistant.event" && event.properties.assistantID === id) {
      setState("events", (list) => reconcile(mergeTimeline(list, [event.properties.event]))(list))
    }
    if (event.type === "assistant.work.updated" && event.properties.work.assistantID === id) {
      setState("work", (list) => reconcile(mergeWork(list, [event.properties.work]))(list))
    }
  }))

  const load = async () => {
    const revision = selectedRevision
    setState({ loading: true, error: undefined })
    try {
      const selected = await api.get(id)
      if (!disposed && revision === selectedRevision) setState("selected", selected)
    } catch (error) {
      if (!disposed && revision === selectedRevision) setState("error", error)
    } finally {
      if (!disposed) setState("loading", false)
    }
  }
  let timelineRequest = 0
  const timeline = async (older = false) => {
    const request = ++timelineRequest
    setState({ timelineLoading: true, timelineError: undefined })
    try {
      const page = await api.timeline(id, older ? cursor : undefined)
      if (disposed) return
      // Keep the oldest fetched cursor even when refreshing the newest page.
      const first = page.events[0]?.seq
      if (older || cursor === undefined) setState("more", page.more && first !== undefined)
      if (first !== undefined) cursor = Math.min(cursor ?? first, first)
      setState("events", (list) => reconcile(mergeTimeline(list, page.events))(list))
    } catch (error) {
      if (!disposed && request === timelineRequest) setState("timelineError", error)
    } finally {
      if (!disposed && request === timelineRequest) setState("timelineLoading", false)
    }
  }
  const work = async () => {
    setState({ workLoading: true, workError: undefined })
    try {
      const items = await api.work(id)
      if (!disposed) setState("work", (list) => reconcile(mergeWork(items, list))(list))
    } catch (error) {
      if (!disposed) setState("workError", error)
    } finally {
      if (!disposed) setState("workLoading", false)
    }
  }
  void load()
  void timeline()
  void work()
  return { state, load, timeline, work }
}
