import { afterEach, expect, it, vi } from 'vitest'
import { panelDrag } from './panel-resize'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('coalesces drag events and never repeats the final width', () => {
  const frames = new Map<number, () => void>()
  const send = vi.fn()
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
    frames.set(1, cb)
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const drag = panelDrag(240, send)
  drag.move(241)
  drag.move(300)
  expect(send).not.toHaveBeenCalled()
  frames.get(1)?.()
  frames.clear()
  drag.move(300)
  drag.move(320)
  drag.finish()
  drag.finish()
  expect(frames.size).toBe(0)
  expect(send.mock.calls).toEqual([[300], [320]])
})
