import { expect, mock, test } from "bun:test"
import { watchLocale, type LocaleContext } from "../src/host-locale"

test("uses the host snapshot and tracks locale changes until viewer cleanup", () => {
  const off = mock(() => {})
  const fallback = mock(() => off)
  let notify!: Parameters<NonNullable<LocaleContext["host"]>["onChange"]>[0]
  const locales: string[] = []
  const stop = watchLocale(
    {
      host: {
        snapshot: () => ({ locale: "zh-Hant", theme: "dark" }),
        onChange(listener) {
          notify = listener
          return off
        },
      },
    },
    (locale) => locales.push(locale),
    fallback,
  )
  notify({ locale: "en", theme: "light" })
  stop()
  stop()
  notify({ locale: "zh", theme: "dark" })
  expect(locales).toEqual(["zh-Hant", "en"])
  expect(off).toHaveBeenCalledTimes(1)
  expect(fallback).not.toHaveBeenCalled()
})

test("old hosts fall back to document locale and disconnect on abort", () => {
  const controller = new AbortController()
  const locales: string[] = []
  const off = mock(() => {})
  let notify!: (locale: string) => void
  const stop = watchLocale({ signal: controller.signal }, (locale) => locales.push(locale), (publish) => {
    notify = publish
    publish("en")
    return off
  })
  notify("zh-CN")
  controller.abort()
  notify("zh-TW")
  stop()
  expect(locales).toEqual(["en", "zh-CN"])
  expect(off).toHaveBeenCalledTimes(1)
  const legacy = mock(() => off)
  watchLocale({ signal: controller.signal }, () => {}, legacy)()
  expect(legacy).not.toHaveBeenCalled()
})

test("abort during the first host publication releases the subscription once", () => {
  const controller = new AbortController()
  const off = mock(() => {})
  const stop = watchLocale(
    {
      signal: controller.signal,
      host: {
        snapshot: () => ({ locale: "en", theme: "dark" }),
        onChange: () => off,
      },
    },
    () => controller.abort(),
  )
  stop()
  expect(off).toHaveBeenCalledTimes(1)
})
