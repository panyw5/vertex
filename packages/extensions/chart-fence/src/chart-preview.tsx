import type { CodeFenceProps } from "@opencode-ai/extension-kit/web"
import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { chartTypeNames, parseChart, type Chart } from "./chart-data"
import { createChartScales } from "./chart-scale"

const dashes = [undefined, "6 3", "2 3", "8 3 2 3", "10 4", "4 2 1 2", "1 2", "5 2 5 4"]
const marks = [
  "M-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0Z",
  "M-3-3H3V3H-3Z",
  "M0-4L4 0L0 4L-4 0Z",
  "M0-4L4 3H-4Z",
  "M0 4L4-3H-4Z",
  "M-3-1H-1V-3H1V-1H3V1H1V3H-1V1H-3Z",
  "M-4 0L-2-3H2L4 0L2 3H-2Z",
  "M-3-2H3L0 4ZM-3 2H3L0-4Z",
]

function textWidth(text: string) {
  let width = 0
  for (const char of text) width += char.charCodeAt(0) < 128 ? 7 : 13
  return width
}

function fitText(text: string, width: number) {
  if (textWidth(text) <= width) return text
  let label = ""
  let left = width - 13
  for (const char of text) {
    left -= textWidth(char)
    if (left < 0) return label + "…"
    label += char
  }
  return label
}

export function ChartPreview(props: CodeFenceProps) {
  const result = createMemo(() => parseChart(props.code))
  const chart = () => {
    const parsed = result()
    return parsed.ok ? parsed.chart : undefined
  }
  const error = () => {
    const parsed = result()
    return parsed.ok ? undefined : parsed.error
  }
  return (
    <Show
      when={chart()}
      fallback={
        <div class="chart-fence chart-fence-error" role="status">
          <strong>暂时无法预览图表</strong>
          <div>{error()}</div>
          <div class="chart-fence-hint">切到「源码」查看原文，修正 JSON 后再预览。</div>
        </div>
      }
    >
      {(value) => <ChartCard chart={value()} reportError={(error) => props.reportError(error)} />}
    </Show>
  )
}

function ChartCard(props: { chart: Chart; reportError: CodeFenceProps["reportError"] }) {
  let plot!: SVGSVGElement
  const [width, setWidth] = createSignal(320)
  onMount(() => {
    let frame = 0
    const guard = (run: () => void) => {
      try {
        run()
      } catch (error) {
        props.reportError(error)
      }
    }
    const observer = new ResizeObserver(([entry]) => {
      guard(() => {
        cancelAnimationFrame(frame)
        if (!entry || entry.contentRect.width <= 0) return
        const next = Math.max(120, Math.floor(entry.contentRect.width))
        if (next === width()) return
        // Updating the viewBox can also change the observed SVG height.
        frame = requestAnimationFrame(() => guard(() => setWidth(next)))
      })
    })
    observer.observe(plot)
    onCleanup(() => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    })
  })

  const kind = () => chartTypeNames[props.chart.type]
  const points = () => props.chart.x.length * props.chart.series.length
  const summary = () => {
    const { title, xLabel, yLabel, series } = props.chart
    return [
      title,
      `${kind()}，${series.length} 条系列，共 ${points()} 个点`,
      xLabel && `横轴：${xLabel}`,
      yLabel && `纵轴：${yLabel}`,
      `系列：${series.map(({ name }) => name).join("、")}`,
    ]
      .filter(Boolean)
      .join("。")
  }

  const layout = createMemo(() => {
    const w = width()
    const height = Math.min(258, Math.max(172, Math.round(w * 0.46)))
    const top = props.chart.yLabel ? 27 : 11
    const bottom = height - (props.chart.xLabel ? 44 : 24)
    const left = Math.min(84, Math.round(w * 0.28))
    const right = w - 12
    const scales = createChartScales(
      props.chart,
      { left, right, top, bottom },
      Math.min(8, Math.max(2, Math.floor((right - left) / 78))),
    )
    // Pack labels into the available width without removing the associated grid marks.
    let previousRight = 0
    const xTicks = scales.xTicks.map((tick) => {
      const label = fitText(tick.label, Math.min(100, (right - left) * 0.55))
      const half = textWidth(label) / 2
      const center = Math.max(half + 2, Math.min(w - half - 2, tick.position))
      const visible = center - half >= previousRight + 4
      if (visible) previousRight = center + half
      return { ...tick, shortLabel: label, center, visible }
    })
    return { height, top, bottom, left, right, scales, xTicks }
  })

  return (
    <figure class="chart-fence">
      <figcaption class="chart-fence-heading">
        <strong title={props.chart.title}>{props.chart.title ?? kind()}</strong>
        <span>
          {props.chart.title ? `${kind()} / ` : ""}
          {points()} 点
        </span>
      </figcaption>
      <svg
        ref={plot}
        class="chart-fence-plot"
        role="img"
        aria-label={summary()}
        viewBox={`0 0 ${width()} ${layout().height}`}
        style={{ height: `${layout().height}px` }}
      >
        <Show when={props.chart.yLabel}>
          {(label) => (
            <text class="chart-fence-axis-label" x={layout().left} y={12}>
              <title>{label()}</title>
              {fitText(label(), layout().right - layout().left)}
            </text>
          )}
        </Show>
        <Show when={props.chart.xLabel}>
          {(label) => (
            <text
              class="chart-fence-axis-label"
              x={(layout().right + layout().left) / 2}
              y={layout().height - 7}
              text-anchor="middle"
            >
              <title>{label()}</title>
              {fitText(label(), layout().right - layout().left)}
            </text>
          )}
        </Show>
        <For each={layout().scales.yTicks}>
          {(tick) => (
            <g>
              <line
                class={tick.zero ? "chart-fence-axis" : "chart-fence-grid"}
                x1={layout().left - 4}
                x2={layout().right}
                y1={tick.position}
                y2={tick.position}
              />
              <text class="chart-fence-tick" x={layout().left - 7} y={tick.position} dy=".33em" text-anchor="end">
                <title>{tick.label}</title>
                {fitText(tick.label, layout().left - 8)}
              </text>
            </g>
          )}
        </For>
        <For each={layout().xTicks}>
          {(tick) => (
            <g>
              <line
                class="chart-fence-grid"
                x1={tick.position}
                x2={tick.position}
                y1={layout().top}
                y2={layout().bottom + 4}
              />
              <Show when={tick.visible}>
                <text class="chart-fence-tick" x={tick.center} y={layout().bottom + 16} text-anchor="middle">
                  <title>{tick.label === "" ? "空字符串" : tick.label}</title>
                  {tick.shortLabel}
                </text>
              </Show>
            </g>
          )}
        </For>
        <path
          class="chart-fence-axis"
          fill="none"
          d={`M${layout().left} ${layout().top}V${layout().bottom}H${layout().right}`}
        />
        <For each={props.chart.series}>
          {(series, index) => {
            const scales = () => layout().scales
            return (
              <g class={`chart-fence-series-${index()}`}>
                <Show
                  when={props.chart.type === "bar"}
                  fallback={
                    <>
                      <Show when={props.chart.type === "line" && series.data.length > 1}>
                        <polyline
                          class="chart-fence-trace"
                          stroke-dasharray={dashes[index()]}
                          points={series.data.map((value, i) => `${scales().x(i)},${scales().y(value)}`).join(" ")}
                        />
                      </Show>
                      <Show when={props.chart.type === "scatter" || series.data.length <= 20}>
                        <For each={series.data}>
                          {(value, i) => (
                            <path
                              fill="currentColor"
                              d={marks[index()]}
                              transform={`translate(${scales().x(i())} ${scales().y(value)})`}
                            />
                          )}
                        </For>
                      </Show>
                    </>
                  }
                >
                  <For each={series.data}>
                    {(value, i) => {
                      const bar = createMemo(() => scales().bar(i(), index(), value))
                      return (
                        <rect fill="currentColor" x={bar().x} y={bar().y} width={bar().width} height={bar().height} />
                      )
                    }}
                  </For>
                </Show>
              </g>
            )
          }}
        </For>
      </svg>
      <ul class="chart-fence-legend" aria-label="图例">
        <For each={props.chart.series}>
          {(series, index) => (
            <li title={series.name}>
              <svg
                class={`chart-fence-series-${index()}`}
                width="22"
                height="12"
                viewBox="0 0 22 12"
                aria-hidden="true"
              >
                <Show
                  when={props.chart.type === "bar"}
                  fallback={
                    <>
                      <Show when={props.chart.type === "line"}>
                        <path class="chart-fence-trace" stroke-dasharray={dashes[index()]} d="M1 6H21" />
                      </Show>
                      <Show when={props.chart.type === "scatter" || series.data.length <= 20}>
                        <path fill="currentColor" d={marks[index()]} transform="translate(11 6)" />
                      </Show>
                    </>
                  }
                >
                  <rect fill="currentColor" x="7" y="2" width="8" height="8" />
                </Show>
              </svg>
              <span>{series.name}</span>
            </li>
          )}
        </For>
      </ul>
    </figure>
  )
}
