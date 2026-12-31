import type { RecentProjectTask, ScheduledTask } from "@opencode-ai/sdk/v2/client"
import { Icon, type IconName } from "@opencode-ai/ui/icon"
import { DateTime } from "luxon"
import { createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"

const ACTIVITY_DAYS = 14
const ACTIVITY_LIMIT = 500
const DAY = 24 * 60 * 60 * 1000

function startOfDay(value: number) {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function StatCard(props: {
  kind: string
  icon: IconName
  title: string
  value: JSX.Element
  unit?: string
  footer: JSX.Element
  children?: JSX.Element
}) {
  return (
    <article class="home-stat" data-kind={props.kind}>
      <header class="home-stat-header">
        <Icon name={props.icon} size="small" class="home-stat-icon" />
        <span class="truncate">{props.title}</span>
      </header>
      <div class="home-stat-value">
        <span class="tabular-nums">{props.value}</span>
        <Show when={props.unit}>
          <span class="home-stat-unit">{props.unit}</span>
        </Show>
      </div>
      <div class="home-stat-visual">{props.children}</div>
      <footer class="home-stat-footer">{props.footer}</footer>
    </article>
  )
}

export default function HomeOverview(props: {
  projectTasks: RecentProjectTask[]
  tasks: ScheduledTask[]
  permission: number
  question: number
  relativeTime: (value: number) => string
}) {
  const sdk = useGlobalSDK()
  const language = useLanguage()
  const [updates, setUpdates] = createSignal<number[]>([])

  async function loadActivity() {
    const start = startOfDay(Date.now()) - (ACTIVITY_DAYS - 1) * DAY
    console.debug(`[home-overview] activity-load-start start=${start} limit=${ACTIVITY_LIMIT}`)
    try {
      const result = await sdk.client.experimental.session.list({ roots: true, start, limit: ACTIVITY_LIMIT })
      const times = (result.data ?? []).map((session) => session.time.updated ?? session.time.created)
      setUpdates(times)
      console.debug(`[home-overview] activity-load-end count=${times.length}`)
    } catch (error) {
      console.error("[home-overview] activity-load-failed", error)
    }
  }

  onMount(() => {
    void loadActivity()
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = sdk.listenAll((event) => {
      if (!["session.created", "session.updated", "session.deleted"].includes(event.details.type)) return
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        void loadActivity()
      }, 1000)
    })
    onCleanup(() => {
      if (timer) clearTimeout(timer)
      stop()
    })
  })

  const days = createMemo(() => {
    const today = startOfDay(Date.now())
    const counts = Array.from({ length: ACTIVITY_DAYS }, (_, index) => ({
      at: today - (ACTIVITY_DAYS - 1 - index) * DAY,
      count: 0,
    }))
    for (const time of updates()) {
      const index = ACTIVITY_DAYS - 1 - Math.round((today - startOfDay(time)) / DAY)
      if (index >= 0 && index < ACTIVITY_DAYS) counts[index].count++
    }
    return counts
  })
  const peak = createMemo(() => Math.max(1, ...days().map((day) => day.count)))
  const today = createMemo(() => days().at(-1)?.count ?? 0)

  const inProgress = createMemo(() => props.projectTasks.filter((task) => task.status === "in_progress").length)
  const todos = createMemo(() =>
    props.projectTasks.reduce(
      (sum, task) => ({
        completed: sum.completed + task.progress.completed,
        total: sum.total + task.progress.total,
      }),
      { completed: 0, total: 0 },
    ),
  )
  const statusMix = createMemo(() => {
    const total = Math.max(1, props.projectTasks.length)
    const count = (status: string) => props.projectTasks.filter((task) => task.status === status).length
    return [
      { status: "in_progress", share: (count("in_progress") / total) * 100 },
      { status: "open", share: (count("open") / total) * 100 },
      { status: "done", share: (count("done") / total) * 100 },
    ]
  })

  const next = createMemo(() => props.tasks.at(0))
  const timeline = createMemo(() => {
    const now = Date.now()
    const horizon = 24 * 60 * 60 * 1000
    return props.tasks
      .filter((task) => task.nextRunAt && task.nextRunAt - now <= horizon)
      .map((task) => ({ id: task.id, offset: Math.max(0, Math.min(100, ((task.nextRunAt! - now) / horizon) * 100)) }))
  })

  const attention = createMemo(() => props.permission + props.question)

  return (
    <section class="home-overview" aria-label={language.t("home.title")}>
      <StatCard
        kind="sessions"
        icon="speech-bubble"
        title={language.t("home.overview.sessions")}
        value={today()}
        unit={language.t("home.overview.sessions.today")}
        footer={language.t("home.overview.sessions.recent", { count: updates().length })}
      >
        <div class="home-stat-bars" aria-hidden="true">
          <For each={days()}>
            {(day, index) => (
              <span
                class="home-stat-bar"
                data-today={index() === ACTIVITY_DAYS - 1 ? "" : undefined}
                title={`${DateTime.fromMillis(day.at).setLocale(language.intl()).toLocaleString({ month: "short", day: "numeric" })} · ${day.count}`}
                style={{ height: `${day.count === 0 ? 6 : Math.max(14, (day.count / peak()) * 100)}%` }}
              />
            )}
          </For>
        </div>
      </StatCard>

      <StatCard
        kind="project-tasks"
        icon="checklist"
        title={language.t("home.overview.projectTasks")}
        value={inProgress()}
        unit={language.t("home.overview.projectTasks.inProgress")}
        footer={
          todos().total > 0
            ? language.t("home.overview.projectTasks.todos", todos())
            : language.t("home.overview.projectTasks.none")
        }
      >
        <div class="home-stat-mix" aria-hidden="true">
          <For each={statusMix()}>
            {(part) => <span data-status={part.status} style={{ width: `${part.share}%` }} />}
          </For>
        </div>
        <div class="home-stat-legend" aria-hidden="true">
          <span data-status="in_progress">{language.t("projectTask.status.inProgress")}</span>
          <span data-status="open">{language.t("projectTask.status.open")}</span>
          <span data-status="done">{language.t("projectTask.status.done")}</span>
        </div>
      </StatCard>

      <StatCard
        kind="scheduled"
        icon="clock"
        title={language.t("home.overview.scheduled")}
        value={props.tasks.length}
        unit={language.t("home.overview.scheduled.upcoming")}
        footer={
          <Show when={next()} fallback={language.t("home.overview.scheduled.none")}>
            {(task) => (
              <span class="truncate" title={task().name}>
                {language.t("home.overview.scheduled.next", { time: props.relativeTime(task().nextRunAt!) })}
              </span>
            )}
          </Show>
        }
      >
        <div class="home-stat-timeline" aria-hidden="true">
          <For each={timeline()}>{(item) => <span style={{ left: `${item.offset}%` }} />}</For>
        </div>
      </StatCard>

      <StatCard
        kind="attention"
        icon={attention() > 0 ? "warning" : "circle-check"}
        title={language.t("home.overview.attention")}
        value={attention()}
        unit={language.t("home.overview.attention.unit")}
        footer={
          attention() > 0
            ? language.t("home.overview.attention.detail", { permission: props.permission, question: props.question })
            : language.t("home.overview.attention.clear")
        }
      >
        <div class="home-stat-dots" data-active={attention() > 0 ? "" : undefined} aria-hidden="true">
          <For each={Array.from({ length: 12 }, (_, index) => index)}>
            {(index) => <span data-on={index < attention() ? "" : undefined} />}
          </For>
        </div>
      </StatCard>
    </section>
  )
}
