import { createEffect, createMemo, For, on, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useLocation, useParams } from "@solidjs/router"
import { useSessionTabs } from "@/context/session-tabs"
import { Button } from "@opencode-ai/ui/button"
import { Select } from "@opencode-ai/ui/select"
import { Tag } from "@opencode-ai/ui/tag"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { useAssistants } from "@/context/assistant/store"
import type { Assistant, createAssistantApi } from "@/context/assistant/api"
import { SessionGroupHeader, SessionRow, SessionSearchBar } from "../layout/sidebar-items"
import { GROUP_LABEL_KEYS, sessionGroupBoundaries } from "../layout/helpers"
import { createSessionListPagination } from "../layout/session-list-pagination"
import type { TaskSort } from "../layout/task-sort"
import { AssistantError, useAction } from "./controls"
import { sessionRows } from "./session-list"

export function AssistantSessions(props: {
  assistant: Assistant
  api: ReturnType<typeof createAssistantApi>
  onOpen: () => void
}) {
  const { t, locale } = useLanguage()
  const notification = useNotification()
  const store = useAssistants()
  const params = useParams()
  const location = useLocation()
  const tabs = useSessionTabs()
  const action = useAction()
  const [filters, setFilters] = createStore({ query: "", sort: "recent" as TaskSort })
  const sortOptions: TaskSort[] = ["recent", "created"]
  const { limit, loadMore } = createSessionListPagination(() => props.assistant.id)
  const [history, setHistory] = createStore({ loading: true, error: undefined as unknown })
  const items = () => store.histories[props.assistant.id] ?? []
  let request = 0
  onCleanup(() => { request++ })
  const load = async () => {
    const token = ++request
    const { api, assistant: { id } } = props
    setHistory({ loading: true, error: undefined })
    try {
      const items = await api.sessions(id)
      if (token !== request || store.api() !== api) return
      store.rememberSessions(id, items)
      console.debug("[assistant-sessions] loaded", id, items.length)
    } catch (error) {
      if (token === request) setHistory("error", error)
    } finally {
      if (token === request) setHistory("loading", false)
    }
  }
  createEffect(on([() => props.assistant.currentSessionID, () => props.assistant.status === "idle"],
    ([, idle], previous) => { if (idle || !previous) void load() }))
  const rows = createMemo(() => sessionRows(items(), filters.query, filters.sort))
  const visible = createMemo(() => (filters.query.trim() ? rows() : rows().slice(0, limit())))
  const groups = createMemo(() => sessionGroupBoundaries(visible(), Date.now()))
  const canRotate = () => !action.state.busy && props.assistant.status === "idle"
  const open = (id: string) => {
    props.onOpen()
    return tabs.activate({ type: "session", directory: props.assistant.directory, id })
  }
  const rotate = () => {
    if (!canRotate()) return
    const { api, assistant } = props
    const viewed = location.pathname
    void action.run(async (active) => {
      console.debug("[assistant-sessions] new", assistant.id)
      const updated = await api.rotate(assistant.id)
      if (store.api() !== api) return
      store.apply({ type: "assistant.updated", properties: { assistant: updated } })
      if (!active() || location.pathname !== viewed || !updated.currentSessionID) return
      await open(updated.currentSessionID)
    })
  }
  const activate = (sessionID: string) =>
    void action.run(async (active) => {
      const { api, assistant } = props
      const viewed = params.id
      if (assistant.status !== "idle") return
      console.debug("[assistant-sessions] activate", sessionID)
      const updated = await api.activate(assistant.id, sessionID)
      if (store.api() !== api) return
      store.apply({ type: "assistant.updated", properties: { assistant: updated } })
      console.debug("[assistant-sessions] activated", sessionID)
      if (active() && params.id === viewed) await open(sessionID)
    })

  return (
    <>
      <div class="mb-2 flex items-center gap-2">
        <div class="min-w-0 flex-1">
          <SessionSearchBar
            surface
            value={() => filters.query}
            placeholder={t("sidebar.search.placeholder")}
            onInput={(value) => {
              console.debug("[assistant-sessions] search", value.length)
              setFilters("query", value)
            }}
          />
        </div>
        <Select
          triggerProps={{
            "aria-label": t("assistant.sortSessions"),
            // The field trigger defaults to the base font; match the compact search bar next to it.
            style: { "font-size": "var(--font-size-small)", width: "auto" },
          }}
          triggerClass="shrink-0"
          triggerVariant="field"
          size="small"
          options={sortOptions}
          current={filters.sort}
          label={(value) => t(value === "recent" ? "assistant.updated" : "task.sort.created")}
          onSelect={(value) => {
            if (!value) return
            console.debug("[assistant-sessions] sort", value)
            setFilters("sort", value)
          }}
        />
      </div>
      <Button type="button" variant="ghost" icon="plus" class="mb-1 w-full justify-start rounded-lg text-text-weak" onClick={rotate} disabled={!canRotate()}>
        {t("assistant.newSession")}
      </Button>
      <Show when={action.state.error}>
        <AssistantError error={action.state.error} />
      </Show>
      <Show when={history.loading && !items().length}>
        <p role="status">{t("assistant.loading")}</p>
      </Show>
      <Show when={history.error}>
        {(error) => <AssistantError error={error()} retry={load} />}
      </Show>
      <Show when={!history.loading && !history.error && !rows().length}>
        <p class="p-2">{t(filters.query.trim() ? "prompt.session.noResults" : "assistant.emptySessionHistory")}</p>
      </Show>
      <For each={visible()}>
        {(item) => {
          const timestamp = new Date(item.time.updated)
          const current = () => item.id === props.assistant.currentSessionID
          const active = () => item.id === params.id
          const warm = () => !active() && tabs.prefetch?.({ directory: props.assistant.directory, id: item.id })
          return (
            <>
              <Show when={groups().get(item.id)}>
                {(group) => <SessionGroupHeader label={t(GROUP_LABEL_KEYS[group()])} />}
              </Show>
              <div
                 class="group flex min-w-0 items-center gap-2 rounded-lg pl-2 pr-3 py-1 transition-colors hover:bg-surface-raised-base-hover [&:has(:focus-visible)]:bg-surface-raised-base-hover"
                 classList={{ "bg-surface-raised-base-active": active() }}
              >
                <div class="min-w-0 flex-1 [&_a>div]:min-w-0">
                  <SessionRow
                    session={{
                      id: item.id,
                      directory: props.assistant.directory,
                      channel: props.assistant.brain,
                      title:
                        (item.title === props.assistant.name ? item.preview : item.title) ||
                        item.preview ||
                        t("assistant.sessionGeneration", { generation: item.generation }),
                    }}
                    warmFocus={warm}
                    warmPress={warm}
                    active={active()}
                    isWorking={() => current() && props.assistant.status === "replying"}
                    hasPermissions={() => current() && props.assistant.status === "waiting"}
                    hasError={() => notification.session.unseenHasError(item.id)}
                    unseenCount={() => notification.session.unseenCount(item.id)}
                    onOpen={(event) => {
                      event.preventDefault()
                      void open(item.id)
                    }}
                  />
                </div>
                <Show
                  when={current()}
                  fallback={
                    <Button
                      class="hidden group-hover:flex group-focus-within:flex [@media(hover:none)]:flex"
                      size="small"
                      variant="ghost"
                      disabled={action.state.busy || props.assistant.status !== "idle"}
                      onClick={() => activate(item.id)}
                    >
                      {t("assistant.activateSession")}
                    </Button>
                  }
                >
                  <Tag class="shrink-0 rounded-full!">{t("assistant.currentSession")}</Tag>
                </Show>
                <time
                  class="shrink-0 whitespace-nowrap text-12-regular tabular-nums text-text-weak"
                  dateTime={timestamp.toISOString()}
                  classList={{ "group-hover:hidden group-focus-within:hidden": !current() }}
                  title={timestamp.toLocaleString(locale())}
                >
                  {timestamp.toDateString() === new Date().toDateString()
                    ? timestamp.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
                     : timestamp.toLocaleDateString(locale(), { month: "short", day: "numeric" })}
                </time>
              </div>
            </>
          )
        }}
      </For>
      <Show when={visible().length < rows().length}>
        <Button variant="ghost" size="small" onClick={() => void loadMore()}>
          {t("common.loadMore")}
        </Button>
      </Show>
    </>
  )
}
