import { afterEach, expect, it, vi } from 'vitest'
import { TabUpdates } from './tab-updates'

afterEach(() => {
  vi.useRealTimers()
})

it('coalesces repeated events while an active load jumps the queue only for its tab', () => {
  vi.useFakeTimers()
  const updates = new TabUpdates(120)
  const sent: string[][] = []
  const send = (ids: Set<string>): void => {
    sent.push([...ids])
  }
  for (const id of ['a', 'b', 'b', 'c']) updates.queue(id, false, send)
  updates.queue('a', true, send)
  expect(sent).toEqual([['a']])
  vi.advanceTimersByTime(120)
  expect(sent).toEqual([['a'], ['b', 'c']])
  updates.queue('b', false, send)
  updates.clear()
  vi.runAllTimers()
  expect(sent).toHaveLength(2)
})
