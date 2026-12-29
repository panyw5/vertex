import type { Chart } from "./chart-data"

type Domain = readonly [min: number, max: number]
type Axis = { domain: Domain; ticks: number[] }

// 1–2–2.5–5 steps, with the exact endpoints as a fallback near floating-point limits.
export function niceAxis(min: number, max: number, intervals: number): Axis {
  const magnitude = Math.max(Math.abs(min), Math.abs(max))
  const factor = magnitude > 1e300 || (magnitude > 0 && magnitude < 1e-290) ? magnitude : 1
  let lo = min / factor
  let hi = max / factor
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.1 || 1
    lo -= pad
    hi += pad
  }

  const rough = (hi - lo) / Math.max(1, intervals)
  const power = 10 ** Math.floor(Math.log10(rough))
  const unit = [1, 2, 2.5, 5, 10].find((value) => value >= rough / power) ?? 10
  const step = unit * power
  const start = Math.floor(lo / step)
  const end = Math.ceil(hi / step)
  const fallback = (): Axis => ({ domain: [min, max], ticks: min === max ? [min] : [min, max] })
  if (Math.max(Math.abs(start), Math.abs(end)) >= 1e13 || !(end - start >= 1 && end - start <= 20)) return fallback()

  const ticks: number[] = []
  for (let i = start; i <= end; i++) {
    const tick = Number((i * step).toPrecision(15)) * factor
    if (Number.isFinite(tick) && tick !== ticks.at(-1)) ticks.push(tick)
  }
  if (!ticks.length) return fallback()
  const domain = [Math.min(min, ticks[0]), Math.max(max, ticks.at(-1)!)] as const
  return { domain, ticks }
}

export function mapLinear(value: number, [min, max]: Domain, from: number, to: number): number {
  if (min === max) return (from + to) / 2
  const span = max - min
  // The difference can overflow for opposite extremes, even when both endpoints are finite.
  const ratio = Number.isFinite(span) ? (value - min) / span : (value / 2 - min / 2) / (max / 2 - min / 2)
  return from + ratio * (to - from)
}

export function formatTicks(ticks: number[]): string[] {
  for (const precision of [6, 10, 15]) {
    const labels = ticks.map((value) => String(Number(value.toPrecision(precision))))
    if (new Set(labels).size === ticks.length) return labels
  }
  return ticks.map(String)
}

// Keep category order (including duplicate labels). Grouped bars always use bands.
export function createChartScales(
  chart: Chart,
  bounds: { left: number; right: number; top: number; bottom: number },
  xIntervals: number,
) {
  const { left, right, top, bottom } = bounds
  const yValues = chart.series.flatMap((series) => series.data)
  if (chart.type === "bar") yValues.push(0)
  const yAxis = niceAxis(Math.min(...yValues), Math.max(...yValues), 4)
  const y = (value: number) => mapLinear(value, yAxis.domain, bottom, top)
  const yLabels = formatTicks(yAxis.ticks)
  const yTicks = yAxis.ticks.map((value, index) => ({ label: yLabels[index], position: y(value), zero: value === 0 }))
  const zero = y(0)
  const slot = (right - left) / chart.x.length
  const bar = (point: number, series: number, value: number) => {
    const group = slot * 0.78
    const width = group / chart.series.length
    const valueY = y(value)
    return {
      x: left + point * slot + (slot - group) / 2 + series * width,
      y: Math.min(zero, valueY),
      width: width * 0.9,
      height: Math.abs(zero - valueY),
    }
  }

  const values = chart.x
  if (chart.type !== "bar" && values.every((value): value is number => typeof value === "number")) {
    const axis = niceAxis(Math.min(...values), Math.max(...values), xIntervals)
    const map = (value: number) => mapLinear(value, axis.domain, left, right)
    const labels = formatTicks(axis.ticks)
    return {
      x: (index: number) => map(values[index]),
      y,
      bar,
      yTicks,
      xTicks: axis.ticks.map((value, index) => ({ label: labels[index], position: map(value) })),
    }
  }

  const x = (index: number) => left + (index + 0.5) * slot
  const last = chart.x.length - 1
  const count = Math.min(last, xIntervals)
  const xTicks = Array.from({ length: count + 1 }, (_, i) => {
    const index = count === 0 ? 0 : Math.round((i * last) / count)
    return { label: String(chart.x[index]), position: x(index) }
  })
  return { x, y, bar, xTicks, yTicks }
}
