export type ChartType = "line" | "scatter" | "bar"
export type Chart = {
  type: ChartType
  title?: string
  x: number[] | string[]
  series: { name: string; data: number[] }[]
  xLabel?: string
  yLabel?: string
}

export const chartTypeNames: Record<ChartType, string> = { line: "折线图", scatter: "散点图", bar: "柱状图" }
export const maxPoints = 2_000

type ParseResult = { ok: true; chart: Chart } | { ok: false; error: string }

function problem(field: string, instruction: string): ParseResult {
  return { ok: false, error: `${field}：${instruction}` }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

export function parseChart(code: string): ParseResult {
  if (code.length > 100_000) return problem("JSON", "请将代码块缩短到 100,000 个字符以内。")

  let raw: unknown
  try {
    raw = JSON.parse(code)
  } catch {
    return problem("JSON", "请输入有效的 JSON 对象：键名和字符串使用双引号，去掉注释和末尾多余的逗号。")
  }

  if (!isRecord(raw)) return problem("JSON", "最外层应是包含 type、x 和 series 的对象。")
  const { type, x, series } = raw
  if (type !== "line" && type !== "scatter" && type !== "bar")
    return problem("type", '请选择 "line"（折线）、"scatter"（散点）或 "bar"（柱状）。')
  if (!Array.isArray(x) || x.length === 0) return problem("x", "请提供非空的数值数组或字符串数组。")
  if (!Array.isArray(series) || series.length < 1 || series.length > 8)
    return problem("series", "请提供包含 1 至 8 条系列的数组。")
  if (x.length * series.length > maxPoints)
    return problem(
      "series",
      `当前共有 ${x.length * series.length} 个点；请减少 x 的长度或系列数量，合计最多 2,000 个点。`,
    )

  const numericX = typeof x[0] === "number"
  for (const [index, entry] of x.entries()) {
    if (numericX ? !isFiniteNumber(entry) : typeof entry !== "string")
      return problem(`x[${index}]`, "请使用有限数值或字符串，并让 x 中的值保持同一类型。")
  }

  const validatedSeries: Chart["series"] = []
  for (const [index, entry] of series.entries()) {
    const field = `series[${index}]`
    if (!isRecord(entry)) return problem(field, "请提供包含 name 和 data 的对象。")
    const { name, data } = entry
    if (typeof name !== "string" || !name.trim()) return problem(`${field}.name`, "请输入非空的系列名称。")
    if (!Array.isArray(data) || data.length !== x.length)
      return problem(`${field}.data`, `请提供含 ${x.length} 个数值的数组，与 x 的长度一致。`)
    const invalid = data.findIndex((value) => !isFiniteNumber(value))
    if (invalid !== -1) return problem(`${field}.data[${invalid}]`, "请输入有限数值，例如 1.25；不要加引号。")
    validatedSeries.push({ name, data })
  }

  const chart: Chart = { type, x, series: validatedSeries }
  for (const key of ["title", "xLabel", "yLabel"] as const) {
    const value = raw[key]
    if (value === undefined) continue
    if (typeof value !== "string") return problem(key, "请使用双引号包裹文字，或删除这个可选字段。")
    chart[key] = value.trim() || undefined
  }
  return { ok: true, chart }
}
