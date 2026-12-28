import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyPageSleep, CoveredSleep, LINGER_MS, type SleepableView } from './covered-sleep'

describe('CoveredSleep', () => {
  let audible = false
  let apply: ReturnType<typeof vi.fn<() => void>>
  let sleep: CoveredSleep

  beforeEach(() => {
    vi.useFakeTimers()
    audible = false
    apply = vi.fn<() => void>()
    sleep = new CoveredSleep({ audible: () => audible, apply })
  })
  afterEach(() => vi.useRealTimers())

  it('sleeps once covered for the whole linger, not before', () => {
    sleep.cover()
    vi.advanceTimersByTime(LINGER_MS - 1)
    expect(sleep.asleep).toBe(false)
    vi.advanceTimersByTime(1)
    expect(sleep.asleep).toBe(true)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('never sleeps while it can be seen', () => {
    sleep.touch()
    vi.advanceTimersByTime(LINGER_MS * 3)
    expect(sleep.asleep).toBe(false)
    expect(apply).not.toHaveBeenCalled()
  })

  it('wakes at once when uncovered, and stays awake', () => {
    sleep.cover()
    vi.advanceTimersByTime(LINGER_MS)
    sleep.uncover()
    expect(sleep.asleep).toBe(false)
    expect(apply).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(LINGER_MS * 3)
    expect(sleep.asleep).toBe(false)
  })

  it('a quick switch away and back changes nothing', () => {
    sleep.cover()
    vi.advanceTimersByTime(1000)
    sleep.uncover()
    vi.advanceTimersByTime(LINGER_MS * 3)
    expect(apply).not.toHaveBeenCalled()
  })

  it('a script wakes a covered window, which sleeps again after the last command', () => {
    sleep.cover()
    vi.advanceTimersByTime(LINGER_MS)
    sleep.touch()
    expect(sleep.asleep).toBe(false)
    vi.advanceTimersByTime(LINGER_MS - 1)
    sleep.touch()
    vi.advanceTimersByTime(LINGER_MS - 1)
    expect(sleep.asleep).toBe(false)
    vi.advanceTimersByTime(1)
    expect(sleep.asleep).toBe(true)
  })

  it('stays awake while a page plays sound, then sleeps', () => {
    audible = true
    sleep.cover()
    vi.advanceTimersByTime(LINGER_MS * 4)
    expect(sleep.asleep).toBe(false)
    audible = false
    vi.advanceTimersByTime(LINGER_MS)
    expect(sleep.asleep).toBe(true)
  })

  it('never calls back into a closed window', () => {
    sleep.cover()
    sleep.dispose()
    vi.advanceTimersByTime(LINGER_MS * 2)
    expect(apply).not.toHaveBeenCalled()
  })
})

describe('applyPageSleep', () => {
  function fakeView(throttled = false): { view: SleepableView; calls: string[] } {
    const calls: string[] = []
    let state = throttled
    return {
      calls,
      view: {
        setVisible: (v) => void calls.push(`visible ${v}`),
        webContents: {
          getBackgroundThrottling: () => state,
          setBackgroundThrottling: (v) => {
            state = v
            calls.push(`throttling ${v}`)
          },
          capturePage: async () => void calls.push('capture')
        }
      }
    }
  }

  it('allows throttling before hiding, then nudges: any other order keeps painting', () => {
    const { view, calls } = fakeView()
    applyPageSleep(view, true, true)
    expect(calls).toEqual(['throttling true', 'visible false', 'capture'])
  })

  it('leaves a page that is already asleep alone', () => {
    const { view, calls } = fakeView(true)
    applyPageSleep(view, true, true)
    expect(calls).toEqual(['visible false'])
  })

  it('takes throttling off again before showing', () => {
    const { view, calls } = fakeView(true)
    applyPageSleep(view, true, false)
    expect(calls).toEqual(['throttling false', 'visible true'])
  })

  it('awake, only sets visibility, as layout always did', () => {
    const { view, calls } = fakeView()
    applyPageSleep(view, false, false)
    expect(calls).toEqual(['visible false'])
  })

  it('survives a tab closed during the capture', async () => {
    const { view } = fakeView()
    view.webContents.capturePage = () => Promise.reject(new Error('gone'))
    applyPageSleep(view, true, true)
    await Promise.resolve()
  })
})
