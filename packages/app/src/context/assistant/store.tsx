import { createContext, createEffect, createMemo, on, onCleanup, useContext, type ParentProps } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { ServerConnection, useServer } from "@/context/server"
import { mainDomain } from "@/context/server/routing"
import { createSdkForServer } from "@/utils/server"
import { createAssistantApi, type Assistant, type AssistantBusEvent, type AssistantSession, type AssistantWork } from "./api"
import { mergeWork, updateAssistants } from "./reducers"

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
  const [histories, setHistories] = createStore<Record<string, AssistantSession[] | undefined>>({})
  let inflight: AssistantBusEvent[] | undefined
  let version = 0
  const apply: Listener = (event) => {
    if (event.type === "assistant.deleted") setHistories(event.properties.id, undefined)
    if (event.type === "assistant.updated" || event.type === "assistant.deleted") {
      inflight?.push(event)
      setState("list", (list) => reconcile(updateAssistants(list, event))(list))
    }
    for (const listener of listeners) listener(event)
  }
  const loadRoster = async () => {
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
  createEffect(on(api, () => {
    setHistories(reconcile({}))
    setState("list", [])
    void loadRoster()
    onCleanup(() => { version++; inflight = undefined })
  }))
  onCleanup(sdk.listenAll(({ domain, details }) => {
    if (domain !== mainDomain || !api()) return
    if (busTypes.has(details.type)) apply(details as unknown as AssistantBusEvent)
  }))
  return {
    state, api, sessionClient, retryRoster: loadRoster, apply,
    histories,
    rememberSessions(id: string, items: AssistantSession[]) {
      setHistories(id, reconcile(items, { key: "sessionID" }))
    },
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

export function useAssistantWork(id: string, api: ReturnType<typeof createAssistantApi>) {
  const store = useAssistants()
  const [state, setState] = createStore({ items: [] as AssistantWork[], loading: true, error: undefined as unknown })
  let disposed = false
  onCleanup(() => { disposed = true })
  onCleanup(store.listen((event) => {
    if (event.type === "assistant.work.updated" && event.properties.work.assistantID === id) {
      setState("items", (list) => reconcile(mergeWork(list, [event.properties.work]))(list))
    }
  }))
  const load = async () => {
    setState({ loading: true, error: undefined })
    try {
      const items = await api.work(id)
      if (!disposed) setState("items", (list) => reconcile(mergeWork(items, list))(list))
    } catch (error) {
      if (!disposed) setState("error", error)
    } finally {
      if (!disposed) setState("loading", false)
    }
  }
  void load()
  return { state, load }
}
