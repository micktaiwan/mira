import { describe, it, expect } from 'vitest'
import {
  DRAG_STEPS,
  clickTargetScript,
  dragDispatchEvents,
  hoverDispatchEvents,
  interpretClickTarget,
  mouseDispatchEvents,
  mouseModifierMask,
  parseClickParams,
  parseDragParams,
  resolveTarget
} from './input-mouse'
import type { ClickPoint, ParsedClick } from './input-mouse'

/** Narrow a parse result to the success side (or fail the test saying why). */
function parsed(result: ParsedClick | { error: string }): ParsedClick {
  if ('error' in result) throw new Error(`expected a target, got error: ${result.error}`)
  return result
}

/** Narrow a click-point result to the error side. */
function pointRefusal(result: ClickPoint | { error: string }): string {
  if (!('error' in result)) throw new Error('expected a refusal, got a point')
  return result.error
}

/** Narrow a parse result to the error side. */
function refusal(result: ParsedClick | { error: string }): string {
  if (!('error' in result)) throw new Error('expected a refusal, got a parsed target')
  return result.error
}

describe('parseClickParams', () => {
  it('takes a selector target, defaulting nth and scroll', () => {
    expect(parseClickParams({ selector: 'button.go' })).toEqual({
      target: { kind: 'selector', value: 'button.go' },
      nth: 1,
      scroll: false,
      modifiers: []
    })
  })

  it('takes a text target, an nth, a scroll and a tabId', () => {
    expect(parseClickParams({ text: 'Settings', nth: 2, scroll: true, tabId: 't1' })).toEqual({
      target: { kind: 'text', value: 'Settings' },
      nth: 2,
      scroll: true,
      modifiers: [],
      tabId: 't1'
    })
  })

  it('takes raw viewport coordinates', () => {
    expect(parsed(parseClickParams({ x: 320, y: 180 })).target).toEqual({
      kind: 'point',
      x: 320,
      y: 180
    })
  })

  it('takes a snapshot ref, and refuses scroll/nth with it', () => {
    expect(parsed(parseClickParams({ ref: 12 })).target).toEqual({ kind: 'ref', ref: 12 })
    expect(parseClickParams({ ref: 0 })).toEqual({
      error: '"ref" must be a positive integer (from snapshot)'
    })
    expect(parseClickParams({ ref: 12, scroll: true })).toHaveProperty('error')
    expect(parseClickParams({ ref: 12, nth: 2 })).toHaveProperty('error')
    expect(parseClickParams({ ref: 12, text: 'Go' })).toEqual({ error: 'one target at a time' })
  })

  it('resolves a ref target through the snapshot script', () => {
    const script = clickTargetScript({ kind: 'ref', ref: 12 }, { nth: 1, scroll: 'auto' })
    expect(script).toContain('const ref = 12;')
    expect(script).toContain('take a new one')
  })

  it('refuses no target, and refuses two', () => {
    expect(parseClickParams({})).toEqual({
      error: 'missing target: "selector", "text", "ref", or "x"/"y"'
    })
    expect(parseClickParams({ selector: 'a', x: 1, y: 2 })).toEqual({
      error: 'one target at a time'
    })
  })

  it('refuses half a point: y alone is not a target', () => {
    expect(refusal(parseClickParams({ x: 10 }))).toMatch(/both be numbers/)
  })

  it('refuses a zero or fractional nth, and an unknown modifier', () => {
    expect(refusal(parseClickParams({ text: 'a', nth: 0 }))).toMatch(/positive integer/)
    expect(refusal(parseClickParams({ text: 'a', nth: 1.5 }))).toMatch(/positive integer/)
    expect(refusal(parseClickParams({ text: 'a', modifiers: ['hyper'] }))).toMatch(
      /invalid "modifiers"/
    )
  })
})

describe('mouseDispatchEvents', () => {
  it('moves, presses and releases at the same rounded point', () => {
    const evs = mouseDispatchEvents(10.4, 20.6)
    expect(evs.map((e) => e.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased'])
    expect(evs.every((e) => e.x === 10 && e.y === 21)).toBe(true)
  })

  it('moves before pressing, because hover-mounted targets do not exist yet otherwise', () => {
    const [move, down, up] = mouseDispatchEvents(5, 5)
    expect(move.button).toBe('none')
    expect(move.clickCount).toBe(0)
    expect(down.button).toBe('left')
    expect(down.clickCount).toBe(1)
    expect(down.buttons).toBe(1)
    expect(up.type).toBe('mouseReleased')
  })

  it('carries modifiers as the CDP bitmask', () => {
    expect(mouseModifierMask(['meta', 'shift'])).toBe(12)
    expect(mouseDispatchEvents(1, 1, { modifiers: ['meta'] })[1].modifiers).toBe(4)
  })
})

describe('clickTargetScript', () => {
  it('queries the selector and injects it as a literal', () => {
    const js = clickTargetScript(
      { kind: 'selector', value: 'a[href="/x"]' },
      {
        nth: 1,
        scroll: 'auto'
      }
    )
    expect(js).toContain('deepAll("a[href=\\"/x\\"]")')
    expect(js).toContain('const nth = 1')
    expect(js).toContain('const mode = "auto"')
  })

  it('keeps only the deepest element carrying the text', () => {
    // Every ancestor up to <body> "contains" the words; clicking <body> at the
    // centre of a menu item is the near-miss that reads as a success.
    const js = clickTargetScript({ kind: 'text', value: 'Settings' }, { nth: 1, scroll: 'auto' })
    expect(js).toContain('deepestOf(all)')
    expect(js).toContain('innerText')
  })

  it('prefers an element whose whole text is the needle over one that only contains it', () => {
    const js = clickTargetScript({ kind: 'text', value: 'Add' }, { nth: 1, scroll: 'auto' })
    expect(js).toContain('.trim() === needle.trim()')
  })

  it('matches an input submit/button/reset by its value, which innerText does not carry', () => {
    // A Microsoft sign-in "Sign in" is <input type=submit value="Sign in">: no innerText.
    const js = clickTargetScript({ kind: 'text', value: 'Sign in' }, { nth: 1, scroll: 'auto' })
    expect(js).toContain("el.tagName === 'INPUT'")
    expect(js).toContain('submit|button|reset')
    expect(js).toContain('el.value')
  })

  it('checks visibility, viewport bounds and what actually sits at the point', () => {
    const js = clickTargetScript({ kind: 'selector', value: '.go' }, { nth: 2, scroll: 'center' })
    expect(js).toContain('getComputedStyle')
    expect(js).toContain('outside the viewport')
    expect(js).toContain('elementFromPoint')
    expect(js).toContain('scrollIntoView')
    expect(js).toContain('const nth = 2')
  })
})

describe('interpretClickTarget', () => {
  it('reads back a resolved point', () => {
    expect(interpretClickTarget({ ok: true, x: 12, y: 34, label: '<button> "Go"' })).toEqual({
      x: 12,
      y: 34,
      label: '<button> "Go"'
    })
  })

  it('passes the page-side reason through, so the caller knows what failed', () => {
    expect(interpretClickTarget({ ok: false, reason: 'no match' })).toEqual({ error: 'no match' })
    expect(
      interpretClickTarget({ ok: false, reason: 'the target is covered by <div> at that point' })
    ).toEqual({ error: 'the target is covered by <div> at that point' })
  })

  it('refuses a malformed answer rather than clicking at 0,0', () => {
    expect(pointRefusal(interpretClickTarget(null))).toMatch(/could not resolve/)
    expect(pointRefusal(interpretClickTarget('nope'))).toMatch(/could not resolve/)
    expect(pointRefusal(interpretClickTarget({ ok: true }))).toMatch(/no coordinates/)
  })
})

describe('resolveTarget', () => {
  /** A clock that only advances when the code sleeps. */
  const fakeClock = (): { now: () => number; sleep: (ms: number) => Promise<void> } => {
    let t = 0
    return {
      now: () => t,
      sleep: async (ms) => {
        t += ms
      }
    }
  }
  const missing = { ok: false, retry: true, reason: 'no match' }

  it('waits for a target the page has not rendered yet', async () => {
    let probes = 0
    const probe = async (): Promise<unknown> =>
      ++probes < 4 ? missing : { ok: true, x: 1, y: 2, label: '<a>' }
    expect(await resolveTarget(probe, 2000, fakeClock())).toEqual({ x: 1, y: 2, label: '<a>' })
    expect(probes).toBe(4)
  })

  it('gives the page-side reason once the time is up', async () => {
    const clock = fakeClock()
    expect(await resolveTarget(async () => missing, 500, clock)).toEqual({ error: 'no match' })
    expect(clock.now()).toBe(500)
  })

  it('fails at once on a refusal that waiting cannot cure (a stale ref)', async () => {
    let probes = 0
    const probe = async (): Promise<unknown> => {
      probes++
      return { ok: false, reason: 'the page changed since the snapshot: take a new one' }
    }
    expect(await resolveTarget(probe, 2000, fakeClock())).toHaveProperty('error')
    expect(probes).toBe(1)
  })
})

describe('hover and drag', () => {
  it('hovers with a move and nothing else', () => {
    expect(hoverDispatchEvents(3.6, 4.2, ['shift'])).toEqual([
      { type: 'mouseMoved', x: 4, y: 4, button: 'none', clickCount: 0, modifiers: 8 }
    ])
  })

  it('drags in small moves with the button held, and releases at the end point', () => {
    const { press, moves, release } = dragDispatchEvents({ x: 0, y: 0 }, { x: 100, y: 50 })
    expect(press.map((e) => e.type)).toEqual(['mouseMoved', 'mousePressed'])
    expect(moves).toHaveLength(DRAG_STEPS)
    expect(moves.every((e) => e.type === 'mouseMoved' && e.buttons === 1)).toBe(true)
    expect(moves[0]).toMatchObject({ x: 10, y: 5 })
    expect(moves.at(-1)).toMatchObject({ x: 100, y: 50 })
    expect(release).toMatchObject({ type: 'mouseReleased', x: 100, y: 50 })
  })

  it('reads both ends, with the tab and frame named once', () => {
    expect(
      parseDragParams({ from: { text: 'Card' }, to: { x: 5, y: 6 }, tabId: 't1', frame: 1 })
    ).toMatchObject({
      from: { target: { kind: 'text', value: 'Card' }, tabId: 't1' },
      to: { target: { kind: 'point', x: 5, y: 6 }, tabId: 't1' },
      tabId: 't1'
    })
    expect(parseDragParams({ from: { text: 'Card' } })).toHaveProperty('error')
    expect(parseDragParams({ from: {}, to: { x: 1, y: 1 } })).toEqual({
      error: 'from: missing target: "selector", "text", "ref", or "x"/"y"'
    })
  })

  it('bounds the wait for a target', () => {
    expect(parsed(parseClickParams({ text: 'a', timeoutMs: 0 })).timeoutMs).toBe(0)
    expect(parseClickParams({ text: 'a', timeoutMs: 60000 })).toHaveProperty('error')
  })
})
