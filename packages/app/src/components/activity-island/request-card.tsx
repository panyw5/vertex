import { createEffect, createMemo, createSignal, Index, onCleanup, Show, untrack } from "solid-js"
import type {
  IslandLabels,
  IslandNote,
  IslandPermissionView,
  IslandQuestionPromptView,
  IslandQuestionView,
  IslandRequestView,
} from "./protocol"
import { formatElapsed } from "./sessions"

export type IslandQuestionDraft = {
  selected: Record<number, string[]>
  custom: Record<number, string>
}

function formatTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => String(values[key] ?? ""))
}

function buildQuestionAnswers(
  questions: readonly IslandQuestionPromptView[],
  selected: Record<number, string[]>,
  custom: Record<number, string>,
): string[][] {
  return questions.map((question, index) => {
    const picked = selected[index] ?? []
    const text = (custom[index] ?? "").trim()
    if (!text) return [...picked]
    if (question.multiple) return picked.includes(text) ? [...picked] : [...picked, text]
    return [text]
  })
}

function CollapseButton(props: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      class="card-collapse-btn"
      title={props.label}
      aria-label={props.label}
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
      <span>{props.label}</span>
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
  item: IslandRequestView
  labels: IslandLabels
  moreCount: number
  holding: boolean
  busy: boolean
  error: string
  askedAt: number
  now: number
  draft?: IslandQuestionDraft
  onDraftChange?: (draft: IslandQuestionDraft) => void
  onCollapse: () => void
  onOpenSession: (directory: string, sessionID: string) => void
  onInteract: () => void
  onDecidePermission: (item: IslandPermissionView, response: "once" | "always" | "reject") => void
  onReplyQuestion: (item: IslandQuestionView, answers: string[][]) => void
  onRejectQuestion: (item: IslandQuestionView) => void
  registerDigitAction: (handler: ((digit: number) => boolean) | undefined) => void
}

function IslandPermissionCardBridge(props: IslandRequestCardProps) {
  const initial = untrack(() => props.item) as IslandPermissionView
  const current = () => (props.item.kind === "permission" ? props.item : initial)
  return (
    <IslandPermissionCard
      item={current()}
      labels={props.labels}
      moreCount={props.moreCount}
      holding={props.holding}
      busy={props.busy}
      error={props.error}
      askedAt={props.askedAt}
      now={props.now}
      onCollapse={props.onCollapse}
      onOpenSession={props.onOpenSession}
      onInteract={props.onInteract}
      onDecide={(response) => props.onDecidePermission(current(), response)}
      registerDigitAction={props.registerDigitAction}
    />
  )
}

function IslandQuestionCardBridge(props: IslandRequestCardProps) {
  const initial = untrack(() => props.item) as IslandQuestionView
  const current = () => (props.item.kind === "question" ? props.item : initial)
  return (
    <IslandQuestionCard
      item={current()}
      labels={props.labels}
      moreCount={props.moreCount}
      holding={props.holding}
      busy={props.busy}
      error={props.error}
      askedAt={props.askedAt}
      now={props.now}
      draft={props.draft}
      onDraftChange={props.onDraftChange}
      onCollapse={props.onCollapse}
      onOpenSession={props.onOpenSession}
      onInteract={props.onInteract}
      onReply={(answers) => props.onReplyQuestion(current(), answers)}
      onReject={() => props.onRejectQuestion(current())}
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
  item: IslandPermissionView
  labels: IslandLabels
  moreCount: number
  holding: boolean
  busy: boolean
  error: string
  askedAt: number
  now: number
  onCollapse: () => void
  onOpenSession: (directory: string, sessionID: string) => void
  onInteract: () => void
  onDecide: (response: "once" | "always" | "reject") => void
  registerDigitAction: (handler: ((digit: number) => boolean) | undefined) => void
}) {
  const responding = () => props.busy || props.item.responding
  const waited = () => formatTemplate(props.labels.waitedTemplate, { time: formatElapsed(Math.max(0, props.now - props.askedAt)) })
  const moreWaiting = () => formatTemplate(props.labels.moreWaitingTemplate, { count: props.moreCount })

  const decide = (response: "once" | "always" | "reject") => {
    if (props.holding || responding()) return
    props.onInteract()
    props.onDecide(response)
  }

  createEffect(() => {
    props.registerDigitAction((digit) => {
      if (props.holding || responding()) return false
      if (digit === 1) {
        decide("reject")
        return true
      }
      if (digit === 2) {
        decide("once")
        return true
      }
      if (digit === 3 && props.item.canAllowAlways) {
        decide("always")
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
          <div class="card-session">{props.item.sessionTitle}</div>
          <div class="card-sub">{props.item.subtitle}</div>
        </div>
        <div class="card-head-right">
          <span class="card-waited">{waited()}</span>
          <CollapseButton label={props.labels.collapse} onClick={props.onCollapse} />
        </div>
      </div>

      <div class="card-title-wrap">
        <div class="card-title">{props.item.title}</div>
      </div>

      <Show when={props.item.consultNotice} keyed>
        {(notice) => <div class="card-hint">{notice}</div>}
      </Show>

      <Show when={props.item.codeLines.length > 0}>
        <pre class="card-code" dir="ltr">
          {props.item.codeLines.join("\n")}
        </pre>
      </Show>

      <Show when={props.error}>
        <div class="card-error">{props.error}</div>
      </Show>

      <div class="card-footer">
        <div class="card-links">
          <Show when={props.moreCount > 0}>
            <span class="card-more">{moreWaiting()}</span>
            <span class="card-dot">·</span>
          </Show>
          <button
            type="button"
            class="card-link"
            onClick={() => props.onOpenSession(props.item.directory, props.item.sessionID)}
          >
            {props.labels.openInApp} ↗
          </button>
        </div>

        <div class="card-actions">
          <button
            type="button"
            class="act-btn act-deny"
            disabled={props.holding || responding()}
            onClick={() => decide("reject")}
          >
            <svg width="9" height="9" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path d="M1.5 1.5L8.5 8.5M8.5 1.5L1.5 8.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
            </svg>
            <span>{props.labels.deny}</span>
          </button>

          <button
            type="button"
            class="act-btn act-once"
            disabled={props.holding || responding()}
            onClick={() => decide("once")}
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
            <span>{props.labels.allowOnce}</span>
          </button>

          <Show when={props.item.canAllowAlways}>
            <button
              type="button"
              class="act-btn act-always"
              disabled={props.holding || responding()}
              onClick={() => decide("always")}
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
              <span>{props.labels.allowAlways}</span>
            </button>
          </Show>
        </div>
      </div>
    </div>
  )
}

function IslandQuestionCard(props: {
  item: IslandQuestionView
  labels: IslandLabels
  moreCount: number
  holding: boolean
  busy: boolean
  error: string
  askedAt: number
  now: number
  draft?: IslandQuestionDraft
  onDraftChange?: (draft: IslandQuestionDraft) => void
  onCollapse: () => void
  onOpenSession: (directory: string, sessionID: string) => void
  onInteract: () => void
  onReply: (answers: string[][]) => void
  onReject: () => void
  registerDigitAction: (handler: ((digit: number) => boolean) | undefined) => void
}) {
  const initialDraft = props.draft
  const [selected, setSelected] = createSignal<Record<number, string[]>>(
    initialDraft
      ? Object.fromEntries(Object.entries(initialDraft.selected).map(([k, v]) => [Number(k), [...v]]))
      : {},
  )
  const [custom, setCustom] = createSignal<Record<number, string>>(initialDraft ? { ...initialDraft.custom } : {})
  const [localError, setLocalError] = createSignal("")

  const sending = () => props.busy || props.item.responding
  const displayError = () => localError() || props.error

  const saveDraft = (nextSelected: Record<number, string[]>, nextCustom: Record<number, string>) => {
    props.onDraftChange?.({
      selected: Object.fromEntries(Object.entries(nextSelected).map(([k, v]) => [Number(k), [...v]])),
      custom: { ...nextCustom },
    })
  }

  const questions = createMemo(() => props.item.questions, undefined, {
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
  })

  const isQuickSingle = createMemo(() => questions().length === 1 && questions()[0]?.multiple !== true)
  const waited = () => formatTemplate(props.labels.waitedTemplate, { time: formatElapsed(Math.max(0, props.now - props.askedAt)) })
  const moreWaiting = () => formatTemplate(props.labels.moreWaitingTemplate, { count: props.moreCount })

  const pickOption = (index: number, label: string) => {
    if (props.holding || sending()) return
    props.onInteract()
    setLocalError("")
    const q = questions()[index]
    if (isQuickSingle() && !(custom()[0] ?? "").trim()) {
      const next = { 0: [label] }
      setSelected(next)
      saveDraft(next, custom())
      props.onReply([[label]])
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
    const answers = buildQuestionAnswers(questions(), selected(), custom())
    if (answers.some((a) => a.length === 0)) {
      setLocalError(props.labels.requestFailed)
      return
    }
    setLocalError("")
    props.onReply(answers)
  }

  const hasCustomInput = () => Object.values(custom()).some((v) => v.trim().length > 0)

  createEffect(() => {
    props.registerDigitAction((digit) => {
      if (props.holding || sending()) return false
      const option = questions()[0]?.options[digit - 1]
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
          <div class="card-session">{props.item.sessionTitle}</div>
          <div class="card-sub">{props.item.subtitle}</div>
        </div>
        <div class="card-head-right">
          <span class="card-waited">{waited()}</span>
          <CollapseButton label={props.labels.collapse} onClick={props.onCollapse} />
        </div>
      </div>

      <div class="card-title-wrap">
        <div class="card-title">{props.labels.questionTitle}</div>
      </div>

      <Show when={displayError()}>
        <div class="card-error">{displayError()}</div>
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
                  placeholder={props.labels.customReply}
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
            <span class="card-more">{moreWaiting()}</span>
            <span class="card-dot">·</span>
          </Show>
          <button
            type="button"
            class="card-link"
            onClick={() => props.onOpenSession(props.item.directory, props.item.sessionID)}
          >
            {props.labels.openInApp} ↗
          </button>
        </div>

        <div class="card-actions">
          <button
            type="button"
            class="act-btn act-ghost"
            disabled={props.holding || sending()}
            onClick={() => {
              props.onInteract()
              props.onReject()
            }}
          >
            {props.labels.dismiss}
          </button>
          <Show when={!isQuickSingle() || hasCustomInput()}>
            <button
              type="button"
              class="act-btn act-once"
              disabled={props.holding || sending()}
              onClick={submit}
            >
              {props.labels.submit}
            </button>
          </Show>
        </div>
      </div>
    </div>
  )
}
