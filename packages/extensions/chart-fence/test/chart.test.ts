import { describe, expect, test } from "bun:test"
import { parseChart, type Chart } from "../src/chart-data"
import { createChartScales, formatTicks, mapLinear, niceAxis } from "../src/chart-scale"

const sample = { type: "line", x: [0, 1], series: [{ name: "读数", data: [2, 3] }] } satisfies Chart
const parse = (fields: object = {}) => parseChart(JSON.stringify({ ...sample, ...fields }))

describe("JSON 图表", () => {
  test("支持三种图表、数值或文本横轴以及可选说明", () => {
    expect(parse()).toEqual({ ok: true, chart: sample })
    const fields = { type: "bar" as const, x: ["甲", "乙"], title: "对比", xLabel: "样本", yLabel: "得分" }
    expect(parse(fields)).toEqual({ ok: true, chart: { ...sample, ...fields } })
    expect(parse({ type: "scatter" }).ok).toBe(true)
  })

  test("合计可用满 2,000 点，超出时显示如何缩减", () => {
    const x = Array.from({ length: 250 }, (_, i) => i)
    const series = Array.from({ length: 8 }, (_, i) => ({ name: String(i), data: x }))
    expect(parse({ x, series }).ok).toBe(true)
    expect(parse({ x: [...x, 250], series })).toEqual({
      ok: false,
      error: "series：当前共有 2008 个点；请减少 x 的长度或系列数量，合计最多 2,000 个点。",
    })
  })

  test("语法错误提供修复建议，不执行输入", () => {
    expect(parseChart('{"x": [1],}')).toEqual({
      ok: false,
      error: "JSON：请输入有效的 JSON 对象：键名和字符串使用双引号，去掉注释和末尾多余的逗号。",
    })
    expect(parseChart("throw new Error() ").ok).toBe(false)
    expect(parseChart("null")).toEqual({ ok: false, error: expect.stringContaining("最外层") })
    expect(parseChart(" ".repeat(100_001))).toEqual({ ok: false, error: expect.stringContaining("100,000") })
  })

  test.each([
    [{ type: "pie" }, 'type：请选择 "line"'],
    [{ x: [] }, "x：请提供非空"],
    [{ x: [0, "乙"] }, "x[1]：请使用有限数值或字符串"],
    [{ series: [] }, "series：请提供包含 1 至 8 条"],
    [{ series: Array(9).fill(sample.series[0]) }, "series：请提供包含 1 至 8 条"],
    [{ series: [null] }, "series[0]：请提供包含 name 和 data"],
    [{ series: [{ name: " ", data: [0, 1] }] }, "series[0].name：请输入非空"],
    [{ series: [{ name: "读数", data: [0] }] }, "series[0].data：请提供含 2 个数值"],
    [{ series: [{ name: "读数", data: [0, "1"] }] }, "series[0].data[1]：请输入有限数值"],
    [{ title: 1 }, "title：请使用双引号"],
    [{ xLabel: false }, "xLabel：请使用双引号"],
    [{ yLabel: null }, "yLabel：请使用双引号"],
  ])("校验错误定位到字段：%j", (fields, message) => {
    expect(parse(fields)).toEqual({ ok: false, error: expect.stringContaining(message) })
  })

  test("拒绝 JSON 合法但超出有限浮点数范围的值", () => {
    const source = JSON.stringify(sample)
    expect(parseChart(source.replace("[0,1]", "[0,1e999]"))).toEqual({
      ok: false,
      error: expect.stringContaining("x[1]"),
    })
    expect(parseChart(source.replace("[2,3]", "[2,-1e999]"))).toEqual({
      ok: false,
      error: expect.stringContaining("series[0].data[1]"),
    })
  })
})

describe("刻度与坐标", () => {
  test("普通刻度覆盖数据，并取易读的间距", () => {
    expect(niceAxis(0.018, 1, 4)).toEqual({ domain: [0, 1], ticks: [0, 0.25, 0.5, 0.75, 1] })
    expect(niceAxis(-2.2, 2.1, 4)).toEqual({ domain: [-4, 4], ticks: [-4, -2, 0, 2, 4] })
    expect(niceAxis(0, 0, 4).ticks).toContain(0)
    expect(niceAxis(100, 100, 4).domain).toEqual([90, 110])
  })

  test("极端值仍有有限坐标，相邻刻度标签保持不同", () => {
    const largest = Number.MAX_VALUE
    expect(mapLinear(0, [-largest, largest], 100, 0)).toBe(50)
    expect(mapLinear(largest, [-largest, largest], 100, 0)).toBe(0)
    expect(mapLinear(3, [3, 3], 10, 20)).toBe(15)
    for (const [min, max] of [
      [-largest, largest],
      [largest, largest],
      [0, Number.MIN_VALUE],
      [1, 1 + Number.EPSILON],
    ]) {
      const axis = niceAxis(min, max, 4)
      expect(axis.ticks.length).toBeGreaterThan(0)
      expect(axis.ticks.every((tick) => Number.isFinite(mapLinear(tick, axis.domain, 0, 100)))).toBe(true)
      expect(new Set(formatTicks(axis.ticks)).size).toBe(axis.ticks.length)
    }
  })

  const bounds = { left: 0, right: 100, top: 10, bottom: 110 }

  test("数值横轴保留间距，纵轴向上增长", () => {
    const scales = createChartScales(
      { type: "scatter", x: [0, 2, 10], series: [{ name: "A", data: [0, 1, 2] }] },
      bounds,
      4,
    )
    expect([scales.x(0), scales.x(1), scales.x(2)]).toEqual([0, 20, 100])
    expect([scales.y(0), scales.y(1), scales.y(2)]).toEqual([110, 60, 10])
  })

  test("分类标签保留重复项；单一分类居中", () => {
    const scales = createChartScales({ ...sample, x: ["甲", "甲"] }, bounds, 4)
    expect(scales.xTicks).toEqual([
      { label: "甲", position: 25 },
      { label: "甲", position: 75 },
    ])
    expect(createChartScales({ type: "line", x: ["甲"], series: [{ name: "A", data: [0] }] }, bounds, 1).x(0)).toBe(50)
  })

  test("柱状图按横轴分组并从零线向正负两侧绘制", () => {
    const chart: Chart = {
      type: "bar",
      x: [10, 1000],
      series: [
        { name: "A", data: [4, -4] },
        { name: "B", data: [-4, 4] },
      ],
    }
    const scales = createChartScales(chart, bounds, 4)
    expect([scales.x(0), scales.x(1), scales.y(0)]).toEqual([25, 75, 60])
    const positive = scales.bar(0, 0, 4)
    const negative = scales.bar(0, 1, -4)
    expect(positive.x + positive.width).toBeLessThan(negative.x)
    expect(positive.y + positive.height).toBe(60)
    expect(negative.y).toBe(60)
    expect(negative.height).toBe(50)
    const positiveOnly = createChartScales({ ...sample, type: "bar" }, bounds, 4)
    expect(positiveOnly.y(0)).toBe(110)
  })
})
