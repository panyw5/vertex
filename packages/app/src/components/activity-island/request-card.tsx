import { getFilename } from "@opencode-ai/core/util/path"
import type { PermissionRequest, QuestionAnswer, QuestionRequest } from "@opencode-ai/sdk/v2/client"
import { createEffect, createMemo, createSignal, Index, onCleanup, Show, untrack } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { usePermission } from "@/context/permission"
import { domainFromDirectory } from "@/pages/layout/extra-agents"
import {
  consultPermissionNotice,
  consultWriteOnceOnly,
  formatExternalPermissionHint,
  parseExternalPermission,
} from "@/pages/session/composer/session-permission-dock-helpers"
import { questionRequestNotFound } from "@/pages/session/composer/session-question-dock-helpers"
import { questionDrafts } from "@/pages/session/composer/session-question-draft"
import { useQuestionResponse } from "@/pages/session/composer/session-question-response"
import { quickQuestionAnswers } from "../quick-assistant/helpers"
import { formatElapsed, type ActivitySession, type IslandRequestItem } from "./sessions"

export type IslandNote = {
  text: string
  ok: boolean
}

export type IslandQuestionDraft = {
  selected: Record<number, string[]>
  custom: Record<number, string>
}

function CollapseButton(props: { onClick: () => void }) {
  const language = useLanguage()
  return (
    <button
      type="button"
      class="card-collapse-btn"
      title={language.t("island.collapse")}
      aria-label={language.t("island.collapse")}
      onClick={() => props.onClick()}
    >
      <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M2.5 7.5L6 4L9.5 7.5"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <span>{language.t("island.collapse")}</span>
    </button>
  )
}

export function IslandNoteView(props: { note: IslandNote }) {
  return (
    <div class="note-card" data-ok={props.note.ok} role="status">
      <Show
        when={props.note.ok}
        fallback={
          <svg class="note-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M8 2.2L14.2 13.2H1.8L8 2.2ZM8 6.4V9.6M8 11.4V11.6"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        }
      >
        <svg class="note-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M3.2 8.4L6.4 11.6L12.8 4.8"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </Show>
      <span class="note-text">{props.note.text}</span>
    </div>
  )
}

export type IslandRequestCardProps = {
  item: IslandRequestItem
  moreCount: number
  holding: boolean
  askedAt: number
  now: number
  draft?: IslandQuestionDraft
  onDraftChange?: (draft: IslandQuestionDraft) => void
  onCollapse: () => void
  onOpenSession: (session: ActivitySession) => void
  onInteract: () => void
  onResult: (note: IslandNote) => void
  registerDigitAction: (handler: ((digit: number) => boolean) | undefined) => void
}

function IslandPermissionCardBridge(props: IslandRequestCardProps) {
  const initial = untrack(() => props.item) as Extract<IslandRequestItem, { kind: "permission" }>
  const current = () => (props.item.kind === "permission" ? props.item : initial)
  return (
    <IslandPermissionCard
      session={current().session}
      request={current().permission}
      moreCount={props.moreCount}
      holding={props.holding}
      askedAt={props.askedAt}
      now={props.now}
      onCollapse={props.onCollapse}
      onOpenSession={props.onOpenSession}
      onInteract={props.onInteract}
      onResult={props.onResult}
      registerDigitAction={props.registerDigitAction}
    />
  )
}

function IslandQuestionCardBridge(props: IslandRequestCardProps) {
  const initial = untrack(() => props.item) as Extract<IslandRequestItem, { kind: "question" }>
  const current = () => (props.item.kind === "question" ? props.item : initial)
  return (
    <IslandQuestionCard
      session={current().session}
      request={current().question}
      moreCount={props.moreCount}
      holding={props.holding}
      askedAt={props.askedAt}
      now={props.now}
      draft={props.draft}
      onDraftChange={props.onDraftChange}
      onCollapse={props.onCollapse}
      onOpenSession={props.onOpenSession}
      onInteract={props.onInteract}
      onResult={props.onResult}
      registerDigitAction={props.registerDigitAction}
    />
  )
}

export function IslandRequestCard(props: IslandRequestCardProps) {
  return (
    <Show when={props.item.kind === "permission"} fallback={<IslandQuestionCardBridge {...props} />}>
      <IslandPermissionCardBridge {...props} />
    </Show>
  )
}

function IslandPermissionCard(props: {
  session: ActivitySession
  request: PermissionRequest
  moreCount: number
  holding: boolean
  askedAt: number
  now: number
  onCollapse: () => void
  onOpenSession: (session: ActivitySession) => void
  onInteract: () => void
  onResult: (note: IslandNote) => void
  registerDigitAction: (handler: ((digit: number) => boolean) | undefined) => void
}) {
  const language = useLanguage()
  const manager = usePermission()
  const [error, setError] = createSignal("")
  const requestID = props.request.id
  const sessionID = props.session.id
  console.debug(`[activity-island] permission card mounted id=${requestID} session=${sessionID}`)
  onCleanup(() => {
    console.debug(`[activity-island] permission card unmounted id=${requestID} session=${sessionID}`)
  })

  const responding = () => manager.replyState(props.request, props.session.directory) === "responding"
  const external = createMemo(() => parseExternalPermission(props.request))
  const writeOnceOnly = () => consultWriteOnceOnly(props.request)
  const consultNotice = () => consultPermissionNotice(props.request)
  const canAllowAlways = () => !external() && !writeOnceOnly()

  const toolDescription = () => {
    const key = `settings.permissions.tool.${props.request.permission}.description`
    const value = language.t(key as Parameters<typeof language.t>[0])
    return value === key ? "" : value
  }

  const browserAction = () => {
    if (!props.request.permission.startsWith("browser_")) return ""
    const action = props.request.metadata?.action
    if (typeof action !== "string") return ""
    const key = `session.permission.browser.action.${action}`
    const value = language.t(key as Parameters<typeof language.t>[0])
    return value === key ? "" : value
  }

  const requestTitle = createMemo(() => {
    const ext = external()
    if (ext) return formatExternalPermissionHint(ext) || props.request.permission
    return [toolDescription(), browserAction()].filter(Boolean).join(" · ") || props.request.permission
  })

  const codeLines = createMemo(() => {
    const ext = external()
    if (ext) {
      const list = [...(ext.command ? [ext.command] : []), ...ext.locations]
      if (list.length > 0) return list
      if (ext.rawInput != null) return [String(ext.rawInput)]
      if (ext.description) return [ext.description]
      return []
    }
    return props.request.patterns
  })

  const subtitle = createMemo(() => {
    const project = getFilename(props.session.directory) || props.session.directory
    return [project, props.request.permission].filter(Boolean).join(" · ")
  })

  const waited = () => formatElapsed(Math.max(0, props.now - props.askedAt))

  const decide = async (response: "once" | "always" | "reject") => {
    if (props.holding || responding()) return
    props.onInteract()
    setError("")
    const snapshot = { ...props.request }
    const directory = props.session.directory
    console.debug(`[activity-island] permission respond id=${snapshot.id} session=${snapshot.sessionID} response=${response}`)
    try {
      await manager.respond({
        directory,
        sessionID: snapshot.sessionID,
        permissionID: snapshot.id,
        response,
      })
      console.debug(`[activity-island] permission respond settled id=${snapshot.id} response=${response}`)
      props.onResult({
        ok: true,
        text: response === "reject" ? language.t("island.denied") : language.t("island.approved"),
      })
    } catch (err) {
      console.error(`[activity-island] permission respond failed id=${snapshot.id}`, err)
      const message = err instanceof Error ? err.message : language.t("common.requestFailed")
      setError(message)
      props.onResult({ ok: false, text: message })
    }
  }

  createEffect(() => {
    props.registerDigitAction((digit) => {
      if (props.holding || responding()) return false
      if (digit === 1) {
        void decide("reject")
        return true
      }
      if (digit === 2) {
        void decide("once")
        return true
      }
      if (digit === 3 && canAllowAlways()) {
        void decide("always")
        return true
      }
      return false
    })
  })
  onCleanup(() => props.registerDigitAction(undefined))

  return (
    <div class="request-card" data-holding={props.holding} data-responding={responding()}>
      <div class="card-head">
        <div class="card-meta">
          <div class="card-session">{props.session.title}</div>
          <div class="card-sub">{subtitle()}</div>
        </div>
        <div class="card-head-right">
          <span class="card-waited">{language.t("island.waited", { time: waited() })}</span>
          <CollapseButton onClick={props.onCollapse} />
        </div>
      </div>

      <div class="card-title-wrap">
        <div class="card-title">{requestTitle()}</div>
      </div>

      <Show when={consultNotice()}>
        {(notice) => <div class="card-hint">{language.t(notice())}</div>}
      </Show>

      <Show when={codeLines().length > 0}>
        <pre class="card-code" dir="ltr">
          {codeLines().join("\n")}
        </pre>
      </Show>

      <Show when={error()}>
        <div class="card-error">{error()}</div>
      </Show>

      <div class="card-footer">
        <div class="card-links">
          <Show when={props.moreCount > 0}>
            <span class="card-more">{language.t("island.moreWaiting", { count: props.moreCount })}</span>
            <span class="card-dot">·</span>
          </Show>
          <button
            type="button"
            class="card-link"
            onClick={() => props.onOpenSession(props.session)}
          >
            {language.t("island.openInApp")} ↗
          </button>
        </div>

        <div class="card-actions">
          <button
            type="button"
            class="act-btn act-deny"
            disabled={props.holding || responding()}
            onClick={() => void decide("reject")}
          >
            <svg width="9" height="9" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
            </svg>
            <span>{language.t("ui.permission.deny")}</span>
          </button>

          <button
            type="button"
            class="act-btn act-once"
            disabled={props.holding || responding()}
            onClick={() => void decide("once")}
          >
            <svg width="10" height="9" viewBox="0 0 11 9" fill="none" aria-hidden="true">
              <path
                d="M1.2 4.8L4.1 7.7L9.8 1.4"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span>{language.t("ui.permission.allowOnce")}</span>
          </button>

          <Show when={canAllowAlways()}>
            <button
              type="button"
              class="act-btn act-always"
              disabled={props.holding || responding()}
              onClick={() => void decide("always")}
            >
              <svg width="14" height="9" viewBox="0 0 15 9" fill="none" aria-hidden="true">
                <path
                  d="M1.2 4.8L3.8 7.5L8.6 1.5M6.2 7.5L7.4 7.5L13.6 1.5"
                  stroke="currentColor"
                  stroke-width="1.7"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
              <span>{language.t("ui.permission.allowAlways")}</span>
            </button>
          </Show>
        </div>
      </div>
    </div>
  )
}

function IslandQuestionCard(props: {
  session: ActivitySession
  request: QuestionRequest
  moreCount: number
  holding: boolean
  askedAt: number
  now: number
  draft?: IslandQuestionDraft
  onDraftChange?: (draft: IslandQuestionDraft) => void
  onCollapse: () => void
  onOpenSession: (session: ActivitySession) => void
  onInteract: () => void
  onResult: (note: IslandNote) => void
  registerDigitAction: (handler: ((digit: number) => boolean) | undefined) => void
}) {
  const language = useLanguage()
  const sdk = useGlobalSDK()
  const initialDraft = props.draft
  const [selected, setSelected] = createSignal<Record<number, string[]>>(
    initialDraft
      ? Object.fromEntries(Object.entries(initialDraft.selected).map(([k, v]) => [Number(k), [...v]]))
      : {},
  )
  const [custom, setCustom] = createSignal<Record<number, string>>(initialDraft ? { ...initialDraft.custom } : {})
  const [sending, setSending] = createSignal(false)
  const [error, setError] = createSignal("")

  const directory = props.session.directory
  const { id: requestID, sessionID } = props.request
  const response = useQuestionResponse().capture(directory, props.request)
  const { submission } = questionDrafts.open(response.key)

  const restored = Boolean(
    initialDraft && (Object.keys(initialDraft.selected).length > 0 || Object.keys(initialDraft.custom).length > 0),
  )
  console.debug(`[activity-island] question card mounted id=${requestID} session=${sessionID} restoredDraft=${restored}`)
  onCleanup(() => {
    console.debug(`[activity-island] question card unmounted id=${requestID}`)
  })

  const saveDraft = (nextSelected: Record<number, string[]>, nextCustom: Record<number, string>) => {
    props.onDraftChange?.({
      selected: Object.fromEntries(Object.entries(nextSelected).map(([k, v]) => [Number(k), [...v]])),
      custom: { ...nextCustom },
    })
  }

  // Stabilize questions/options across question.updated reconciliation so DOM nodes and focus never flicker.
  const questions = createMemo(
    () =>
      props.request.questions.map((q) => ({
        question: q.question,
        multiple: q.multiple === true,
        custom: (q as typeof q & { custom?: boolean }).custom !== false,
        options: (q.options ?? []).map((opt) => ({
          label: opt.label,
          description: opt.description ?? "",
        })),
      })),
    undefined,
    {
      equals: (a, b) =>
        a.length === b.length &&
        a.every(
          (x, i) =>
            x.question === b[i]?.question &&
            x.multiple === b[i]?.multiple &&
            x.custom === b[i]?.custom &&
            x.options.length === b[i]?.options.length &&
            x.options.every(
              (o, j) => o.label === b[i]?.options[j]?.label && o.description === b[i]?.options[j]?.description,
            ),
        ),
    },
  )

  // Single-question single-select allows Kettu-style one-click / single-digit answering.
  const isQuickSingle = createMemo(() => questions().length === 1 && questions()[0]?.multiple !== true)

  const subtitle = createMemo(() => getFilename(props.session.directory) || props.session.directory)
  const waited = () => formatElapsed(Math.max(0, props.now - props.askedAt))

  const send = async (answers?: QuestionAnswer[]) => {
    if (!response.current() || sending() || !submission.acquire()) return
    const action = answers ? "reply" : "reject"
    console.debug(`[activity-island] question ${action} request=${requestID} session=${sessionID}`)
    setSending(true)
    setError("")
    try {
      const client = sdk.forDomain(domainFromDirectory(directory)).createClient({ directory, throwOnError: true })
      if (answers) await client.question.reply({ requestID, answers })
      else await client.question.reject({ requestID })
      response.finish()
      props.onDraftChange?.({ selected: {}, custom: {} })
      props.onResult({
        ok: true,
        text: answers ? language.t("island.submitted") : language.t("island.dismissed"),
      })
    } catch (err) {
      console.error(`[activity-island] question ${action} failed request=${requestID}`, err)
      if (questionRequestNotFound(err, requestID)) {
        response.finish(true)
        props.onDraftChange?.({ selected: {}, custom: {} })
        props.onResult({ ok: true, text: language.t("island.submitted") })
      } else {
        submission.release()
        const message = err instanceof Error ? err.message : language.t("common.requestFailed")
        setError(message)
      }
    } finally {
      setSending(false)
    }
  }

  const pickOption = (index: number, label: string) => {
    if (props.holding || sending()) return
    props.onInteract()
    setError("")
    const q = questions()[index]
    if (isQuickSingle() && !(custom()[0] ?? "").trim()) {
      const next = { 0: [label] }
      setSelected(next)
      saveDraft(next, custom())
      void send([[label]])
      return
    }
    const current = selected()[index] ?? []
    if (q?.multiple === true) {
      const nextList = current.includes(label) ? current.filter((x) => x !== label) : [...current, label]
      const next = { ...selected(), [index]: nextList }
      setSelected(next)
      saveDraft(next, custom())
      return
    }
    const next = { ...selected(), [index]: [label] }
    setSelected(next)
    saveDraft(next, custom())
  }

  const submit = () => {
    if (props.holding || sending()) return
    props.onInteract()
    const answers = quickQuestionAnswers(props.request.questions, selected(), custom())
    if (answers.some((a) => a.length === 0)) {
      setError(language.t("common.requestFailed"))
      return
    }
    void send(answers)
  }

  const hasCustomInput = () => Object.values(custom()).some((v) => v.trim().length > 0)

  createEffect(() => {
    props.registerDigitAction((digit) => {
      if (props.holding || sending()) return false
      const first = questions()[0]
      const option = first?.options[digit - 1]
      if (!option) return false
      pickOption(0, option.label)
      return true
    })
  })
  onCleanup(() => props.registerDigitAction(undefined))

  return (
    <div class="request-card" data-holding={props.holding} data-responding={sending()}>
      <div class="card-head">
        <div class="card-meta">
          <div class="card-session">{props.session.title}</div>
          <div class="card-sub">{subtitle()}</div>
        </div>
        <div class="card-head-right">
          <span class="card-waited">{language.t("island.waited", { time: waited() })}</span>
          <CollapseButton onClick={props.onCollapse} />
        </div>
      </div>

      <div class="card-title-wrap">
        <div class="card-title">{language.t("notification.question.title")}</div>
      </div>

      <Show when={error()}>
        <div class="card-error">{error()}</div>
      </Show>

      <div class="question-list">
        <Index each={questions()}>
          {(item, qIndex) => (
            <div class="question-block">
              <div class="question-text">{item().question}</div>
              <Show when={item().options.length > 0}>
                <div class="option-rows">
                  <Index each={item().options}>
                    {(option, oIndex) => {
                      const picked = () => (selected()[qIndex] ?? []).includes(option().label)
                      return (
                        <button
                          type="button"
                          class="option-row"
                          aria-pressed={picked()}
                          disabled={props.holding || sending()}
                          onClick={() => pickOption(qIndex, option().label)}
                        >
                          <Show when={qIndex === 0 && oIndex < 9}>
                            <span class="option-key">{oIndex + 1}</span>
                          </Show>
                          <span class="option-copy">
                            <span class="option-label">{option().label}</span>
                            <Show when={option().description}>
                              <span class="option-desc">{option().description}</span>
                            </Show>
                          </span>
                          <Show when={picked()}>
                            <span class="option-check" aria-hidden="true">
                              <svg width="11" height="10" viewBox="0 0 11 9" fill="none">
                                <path
                                  d="M1.2 4.8L4.1 7.7L9.8 1.4"
                                  stroke="currentColor"
                                  stroke-width="1.8"
                                  stroke-linecap="round"
                                  stroke-linejoin="round"
                                />
                              </svg>
                            </span>
                          </Show>
                        </button>
                      )
                    }}
                  </Index>
                </div>
              </Show>
              <Show when={item().custom}>
                <textarea
                  class="question-input"
                  rows={2}
                  placeholder={language.t("island.customReply")}
                  value={custom()[qIndex] ?? ""}
                  disabled={props.holding || sending()}
                  onFocus={() => props.onInteract()}
                  onInput={(event) => {
                    props.onInteract()
                    const next = { ...custom(), [qIndex]: event.currentTarget.value }
                    setCustom(next)
                    saveDraft(selected(), next)
                  }}
                />
              </Show>
            </div>
          )}
        </Index>
      </div>

      <div class="card-footer">
        <div class="card-links">
          <Show when={props.moreCount > 0}>
            <span class="card-more">{language.t("island.moreWaiting", { count: props.moreCount })}</span>
            <span class="card-dot">·</span>
          </Show>
          <button
            type="button"
            class="card-link"
            onClick={() => props.onOpenSession(props.session)}
          >
            {language.t("island.openInApp")} ↗
          </button>
        </div>

        <div class="card-actions">
          <button
            type="button"
            class="act-btn act-ghost"
            disabled={props.holding || sending()}
            onClick={() => {
              props.onInteract()
              void send()
            }}
          >
            {language.t("ui.common.dismiss")}
          </button>
          <Show when={!isQuickSingle() || hasCustomInput()}>
            <button
              type="button"
              class="act-btn act-once"
              disabled={props.holding || sending()}
              onClick={submit}
            >
              {language.t("ui.common.submit")}
            </button>
          </Show>
        </div>
      </div>
    </div>
  )
}
