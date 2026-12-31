import { describe, expect, test } from "bun:test"
import { mountPopupPortalContainer } from "./popup-portal"

function createFakePopup() {
  let closed = false
  const mount = document.createElement("div")
  const popup = {
    get closed() {
      return closed
    },
    document,
  }
  return {
    popup,
    mount,
    markClosed() {
      closed = true
    },
  }
}

describe("mountPopupPortalContainer", () => {
  test("mounts into popup body and removes container on cleanup when popup is open", () => {
    const { popup, mount } = createFakePopup()
    const handle = mountPopupPortalContainer(popup, mount)
    expect(handle).toBeDefined()
    expect(mount.contains(handle!.container)).toBe(true)

    handle!.cleanup()
    expect(mount.contains(handle!.container)).toBe(false)
  })

  test("skips mount when popup is already closed", () => {
    const { popup, mount, markClosed } = createFakePopup()
    markClosed()
    expect(mountPopupPortalContainer(popup, mount)).toBeUndefined()
    expect(mount.childNodes.length).toBe(0)
  })

  test("skips removeChild without throwing when popup closes before cleanup", () => {
    const { popup, mount, markClosed } = createFakePopup()
    const handle = mountPopupPortalContainer(popup, mount)!
    markClosed()
    mount.removeChild = (() => {
      throw { name: "NotFoundError", message: "cross-realm DOMException" }
    }) as typeof mount.removeChild

    expect(() => handle.cleanup()).not.toThrow()
  })

  test("skips removeChild without throwing when container is already detached", () => {
    const { popup, mount } = createFakePopup()
    const handle = mountPopupPortalContainer(popup, mount)!
    mount.innerHTML = ""
    mount.removeChild = (() => {
      throw { name: "NotFoundError", message: "cross-realm DOMException" }
    }) as typeof mount.removeChild

    expect(() => handle.cleanup()).not.toThrow()
  })

  test("swallows cross-realm removeChild errors even if popup reports open", () => {
    const { popup, mount } = createFakePopup()
    const handle = mountPopupPortalContainer(popup, mount)!
    mount.removeChild = (() => {
      throw { name: "NotFoundError", message: "cross-realm DOMException" }
    }) as typeof mount.removeChild

    expect(() => handle.cleanup()).not.toThrow()
  })
})
