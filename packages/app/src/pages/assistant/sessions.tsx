import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { Button } from "@opencode-ai/ui/button"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { useAssistants } from "@/context/assistant/store"
import type { Assistant, createAssistantApi } from "@/context/assistant/api"
import { SessionGroupHeader, SessionRow, SessionSearchBar } from "../layout/sidebar-items"
import { GROUP_LABEL_KEYS, sessionGroupBoundaries } from "../layout/helpers"
import { createSessionListPagination } from "../layout/session-list-pagination"
import type { TaskSort } from "../layout/task-sort"
import { AssistantError, useAction } from "./controls"
import { assistantSessionHref, sessionRows } from "./session-list"

export function AssistantSessions(props: {
  assistant: Assistant
  api: ReturnType<typeof createAssistantApi>
  onOpen: () => void
}) {
  const { t, locale } = useLanguage()
  const notification = useNotification()
  const store = useAssistants()
  const params = useParams()
  const navigate = useNavigate()
  const action = useAction()
  const [query, setQuery] = createSignal("")
  const [sort, setSort] = createSignal<TaskSort>("recent")
  const { limit, loadMore } = createSessionListPagination(() => props.assistant.id)
  const [history, { refetch }] = createResource(
    () => [props.assistant.id, props.assistant.currentSessionID, props.assistant.status === "idle"] as const,
    async ([id]) => {
      try {
        const items = await props.api.sessions(id)
        console.debug("[assistant-sessions] loaded", id, items.length)
        return { items, error: undefined }
      } catch (error) {
        console.debug("[assistant-sessions] load failed", id, error)
        return { items: [], error }
      }
    },
  )
  const rows = createMemo(() => sessionRows(history.latest?.items ?? [], query(), sort()))
  const visible = createMemo(() => (query().trim() ? rows() : rows().slice(0, limit())))
  const groups = createMemo(() => sessionGroupBoundaries(visible(), Date.now()))
  const activate = (sessionID: string) =>
    void action.run(async () => {
      const { api, assistant } = props
      const viewed = params.id
      if (assistant.status !== "idle") return
      console.debug("[assistant-sessions] activate", sessionID)
      const updated = await api.activate(assistant.id, sessionID)
      if (store.api() !== api) return
      store.apply({ type: "assistant.updated", properties: { assistant: updated } })
      console.debug("[assistant-sessions] activated", sessionID)
      if (params.id !== viewed) return
      props.onOpen()
      navigate(assistantSessionHref({ directory: updated.directory, sessionID }))
    })

  return (
    <>
      <div class="flex items-center gap-1">
        <div class="min-w-0 flex-1 [&_input]:min-w-0">
          <SessionSearchBar
            value={query}
            placeholder={t("sidebar.search.placeholder")}
            onInput={(value) => {
              console.debug("[assistant-sessions] search", value.length)
              setQuery(value)
            }}
          />
        </div>
        <select
          class="max-w-28 bg-transparent text-text-base"
          aria-label={t("assistant.sortSessions")}
          value={sort()}
          onChange={(event) => {
            const value = event.currentTarget.value === "created" ? "created" : "recent"
            console.debug("[assistant-sessions] sort", value)
            setSort(value)
          }}
        >
          <option value="recent">{t("assistant.updated")}</option>
          <option value="created">{t("task.sort.created")}</option>
        </select>
      </div>
      <Show when={action.state.error}>
        <AssistantError error={action.state.error} />
      </Show>
      <Show when={history.loading && !history.latest}>
        <p role="status">{t("assistant.loading")}</p>
      </Show>
      <Show when={history.latest?.error}>
        {(error) => <AssistantError error={error()} retry={() => void refetch()} />}
      </Show>
      <Show when={!history.loading && !history.latest?.error && !rows().length}>
        <p class="p-2">{t(query().trim() ? "prompt.session.noResults" : "assistant.emptySessionHistory")}</p>
      </Show>
      <For each={visible()}>
        {(item) => {
          const timestamp = new Date(item.time.updated)
          const current = () => item.id === props.assistant.currentSessionID
          const active = () => item.id === params.id
          return (
            <>
              <Show when={groups().get(item.id)}>
                {(group) => <SessionGroupHeader label={t(GROUP_LABEL_KEYS[group()])} />}
              </Show>
              <div
                class="group flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 hover:bg-surface-raised-base"
                classList={{ "bg-surface-inset-base": active() }}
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
                    href={assistantSessionHref({ directory: props.assistant.directory, sessionID: item.id })}
                    active={active()}
                    isWorking={() => current() && props.assistant.status === "replying"}
                    hasPermissions={() => current() && props.assistant.status === "waiting"}
                    hasError={() => notification.session.unseenHasError(item.id)}
                    unseenCount={() => notification.session.unseenCount(item.id)}
                    onOpen={() => {
                      console.debug("[assistant-sessions] open", item.id)
                      props.onOpen()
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
                  <span class="rounded bg-surface-base px-1.5">{t("assistant.currentSession")}</span>
                </Show>
                <time
                  classList={{ "group-hover:hidden group-focus-within:hidden": !current() }}
                  title={timestamp.toLocaleString(locale())}
                >
                  {timestamp.toDateString() === new Date().toDateString()
                    ? timestamp.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
                    : timestamp.toLocaleDateString(locale(), { month: "numeric", day: "numeric" })}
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
