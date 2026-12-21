// The mouse half of scripted input: the pure translation of "click this" into
// (a) a page-side script that resolves the target to viewport coordinates and
// (b) the CDP `Input.dispatchMouseEvent` payloads to send at those coordinates.
// Sibling of input-keys.ts, and pure for the same reason: the dispatch itself
// lives in profiles.ts, so everything decided here is unit-testable without
// Electron.
//
// Why a real CDP click rather than a hand-built MouseEvent in exec-js: a
// dispatched event carries `isTrusted: false`, and the apps worth automating
// ignore those — or handle only some of the sequence, which is worse, because
// the call answers ok and nothing happens. A CDP click is indistinguishable
// from a physical one, and it goes through the same path press-key already uses.

import type { CdpModifier } from './input-keys'
import { parseRef, refTargetScript } from './page-snapshot/page-snapshot'
import { parseFrameParam, type FrameSpec } from './frame-target'
import { DEEP_DOM } from './deep-dom'

/** One `Input.dispatchMouseEvent` payload. Loosely mirrors the CDP shape. */
export interface CdpMouseEvent {
  type: 'mouseMoved' | 'mousePressed' | 'mouseReleased'
  x: number
  y: number
  button: 'left' | 'right' | 'middle' | 'none'
  clickCount: number
  modifiers: number
  buttons?: number
}

// Same bitmask CDP uses for keyboard modifiers (Alt=1, Ctrl=2, Meta=4, Shift=8).
const MODIFIER_BITS: Record<CdpModifier, number> = { alt: 1, ctrl: 2, meta: 4, shift: 8 }

/** Where to click: a css selector, a piece of visible text, raw viewport
 * coordinates, or a ref from the last `snapshot` of the page. */
export type ClickTarget =
  | { kind: 'selector'; value: string }
  | { kind: 'text'; value: string }
  | { kind: 'point'; x: number; y: number }
  | { kind: 'ref'; ref: number }

export interface ParsedClick {
  target: ClickTarget
  /** 1-based pick among several matches; 1 unless the caller says otherwise. */
  nth: number
  /** Centre the target before clicking even when it is already reachable. An
   * off-screen or covered one is scrolled to on its own, without this. */
  scroll: boolean
  /** How long to wait for the target to be there and reachable;
   * DEFAULT_TARGET_MS when absent. */
  timeoutMs?: number
  modifiers: CdpModifier[]
  tabId?: string
  /** Frame the target lives in (list-frames); absent = top document. A point
   * is then in that frame's own viewport coordinates. */
  frame?: FrameSpec
}

/** Default budget for a target to show up. Nearly half the failed clicks logged
 * over a month were a bare "no match", a click sent before the page had rendered
 * its target; a target that is already there costs no wait. */
export const DEFAULT_TARGET_MS = 2000
/** Past this, waiting for a click target is a job for `wait-for`. */
export const MAX_TARGET_MS = 20000
export const TARGET_POLL_MS = 100

const VALID_MODIFIERS = new Set<CdpModifier>(['alt', 'ctrl', 'meta', 'shift'])

/** Validate the `click` params. One target at a time: with both a selector and
 * a point, whichever we picked would be a coin toss the caller cannot see. */
export function parseClickParams(params: unknown): ParsedClick | { error: string } {
  const p = (params ?? {}) as Record<string, unknown>
  const hasPoint = p.x !== undefined || p.y !== undefined
  const hasRef = p.ref !== undefined
  const named = (['selector', 'text'] as const).filter(
    (k) => typeof p[k] === 'string' && (p[k] as string).length > 0
  )
  const count = named.length + (hasPoint ? 1 : 0) + (hasRef ? 1 : 0)
  if (count === 0) {
    return { error: 'missing target: "selector", "text", "ref", or "x"/"y"' }
  }
  if (count > 1) return { error: 'one target at a time' }

  let target: ClickTarget
  if (hasRef) {
    const ref = parseRef(p.ref)
    if (typeof ref !== 'number') return ref
    // Scrolling moves the page the snapshot described, so the ref's freshness
    // check would refuse the click anyway: scroll, snapshot again, then click.
    if (p.scroll === true) {
      return { error: '"scroll" does not apply to a ref: scroll, then snapshot again' }
    }
    if (p.nth !== undefined) return { error: '"nth" does not apply to a ref' }
    target = { kind: 'ref', ref }
  } else if (hasPoint) {
    if (typeof p.x !== 'number' || typeof p.y !== 'number' || !isFinite(p.x) || !isFinite(p.y)) {
      return { error: '"x" and "y" must both be numbers (viewport coordinates)' }
    }
    if (p.x < 0 || p.y < 0) return { error: '"x" and "y" must be inside the viewport' }
    target = { kind: 'point', x: p.x, y: p.y }
  } else {
    target = { kind: named[0], value: p[named[0]] as string }
  }

  let nth = 1
  if (p.nth !== undefined) {
    if (typeof p.nth !== 'number' || !Number.isInteger(p.nth) || p.nth < 1) {
      return { error: '"nth" must be a positive integer (1-based)' }
    }
    nth = p.nth
  }
  if (p.tabId !== undefined && (typeof p.tabId !== 'string' || p.tabId.trim() === '')) {
    return { error: 'invalid "tabId"' }
  }
  const modifiers = (p.modifiers ?? []) as CdpModifier[]
  if (!Array.isArray(modifiers) || modifiers.some((m) => !VALID_MODIFIERS.has(m))) {
    return { error: 'invalid "modifiers" (alt|ctrl|meta|shift)' }
  }

  const frame = parseFrameParam(p.frame)
  if (frame && 'error' in frame) return frame

  if (p.timeoutMs !== undefined) {
    if (typeof p.timeoutMs !== 'number' || !(p.timeoutMs >= 0) || p.timeoutMs > MAX_TARGET_MS) {
      return { error: `"timeoutMs" must be between 0 and ${MAX_TARGET_MS}` }
    }
  }

  const out: ParsedClick = { target, nth, scroll: p.scroll === true, modifiers }
  if (typeof p.timeoutMs === 'number') out.timeoutMs = Math.round(p.timeoutMs)
  if (typeof p.tabId === 'string') out.tabId = p.tabId
  if (frame) out.frame = frame
  return out
}

/** Fold modifier names into the CDP bitmask. */
export function mouseModifierMask(modifiers: readonly CdpModifier[]): number {
  return modifiers.reduce((mask, m) => mask | (MODIFIER_BITS[m] ?? 0), 0)
}

/** The three payloads of one left click at (x, y).
 *
 * `mouseMoved` first, and it is not decoration: menus, dropdowns and anything
 * built on hover only mount their target once the pointer is over it, so a
 * press with no preceding move lands on an element that is not there yet.
 * `buttons: 1` on the release matches what a real device sends while the button
 * is still down. */
export function mouseDispatchEvents(
  x: number,
  y: number,
  opts: { modifiers?: readonly CdpModifier[]; clickCount?: number } = {}
): CdpMouseEvent[] {
  const modifiers = mouseModifierMask(opts.modifiers ?? [])
  const clickCount = opts.clickCount ?? 1
  const at = { x: Math.round(x), y: Math.round(y), modifiers }
  return [
    { type: 'mouseMoved', ...at, button: 'none', clickCount: 0 },
    { type: 'mousePressed', ...at, button: 'left', clickCount, buttons: 1 },
    { type: 'mouseReleased', ...at, button: 'left', clickCount, buttons: 1 }
  ]
}

/** The single payload of a hover: the pointer arrives and stays. */
export function hoverDispatchEvents(
  x: number,
  y: number,
  modifiers: readonly CdpModifier[] = []
): CdpMouseEvent[] {
  return [
    {
      type: 'mouseMoved',
      x: Math.round(x),
      y: Math.round(y),
      button: 'none',
      clickCount: 0,
      modifiers: mouseModifierMask(modifiers)
    }
  ]
}

/** How many moves a drag is cut into. Drag libraries only start past a distance
 * threshold and track the pointer move by move: one jump reads as a click. */
export const DRAG_STEPS = 10

/** The payloads of a left-button drag, split so the caller can check between two
 * moves whether the browser turned it into a native HTML5 drag. */
export function dragDispatchEvents(
  from: { x: number; y: number },
  to: { x: number; y: number },
  modifiers: readonly CdpModifier[] = []
): { press: CdpMouseEvent[]; moves: CdpMouseEvent[]; release: CdpMouseEvent } {
  const [move, press, release] = mouseDispatchEvents(from.x, from.y, { modifiers })
  const moves = Array.from({ length: DRAG_STEPS }, (_, i): CdpMouseEvent => {
    const t = (i + 1) / DRAG_STEPS
    return {
      ...press,
      type: 'mouseMoved',
      clickCount: 0,
      x: Math.round(from.x + (to.x - from.x) * t),
      y: Math.round(from.y + (to.y - from.y) * t)
    }
  })
  return {
    press: [move, press],
    moves,
    release: { ...release, x: Math.round(to.x), y: Math.round(to.y) }
  }
}

export interface ParsedDrag {
  from: ParsedClick
  to: ParsedClick
  modifiers: CdpModifier[]
  tabId?: string
  frame?: FrameSpec
}

/** Validate the `drag` params: `from` and `to` are click targets, the tab, frame
 * and modifiers are named once for both. */
export function parseDragParams(params: unknown): ParsedDrag | { error: string } {
  const p = (params ?? {}) as Record<string, unknown>
  const shared = { tabId: p.tabId, frame: p.frame, modifiers: p.modifiers }
  const ends: ParsedClick[] = []
  for (const key of ['from', 'to'] as const) {
    if (p[key] === null || typeof p[key] !== 'object') {
      return { error: `"${key}" must be a target: {selector} | {text} | {ref} | {x, y}` }
    }
    const end = parseClickParams({ ...(p[key] as object), ...shared })
    if ('error' in end) return { error: `${key}: ${end.error}` }
    ends.push(end)
  }
  const [from, to] = ends
  const out: ParsedDrag = { from, to, modifiers: from.modifiers }
  if (from.tabId) out.tabId = from.tabId
  if (from.frame) out.frame = from.frame
  return out
}

/** What the page-side resolution script answers. */
export interface ClickPoint {
  x: number
  y: number
  /** The page was scrolled to reach it: read it again before dispatching. */
  scrolled?: boolean
  /** How the element reads in a report: its tag plus a scrap of its own text. */
  label: string
}

function literal(value: string): string {
  return JSON.stringify(value)
}

/** When the resolution script may scroll the page: `auto` only for a target that
 * cannot be clicked where it is, `center` always, `none` never. */
export type ScrollMode = 'auto' | 'center' | 'none'

/** The script that resolves a selector/text target to a click point INSIDE the
 * page. It returns a plain object (never throws across the bridge) so the main
 * side can turn a miss into a precise refusal rather than a mystery. A refusal
 * that time may cure (not rendered yet, covered by a closing overlay) says
 * `retry`.
 *
 * Text matching keeps only the DEEPEST element carrying the text: every ancestor
 * up to <body> "contains" the words, and clicking <body> at the centre of a menu
 * item is exactly the kind of near-miss that looks like a success. */
export function clickTargetScript(
  target: Exclude<ClickTarget, { kind: 'point' }>,
  opts: { nth: number; scroll: ScrollMode }
): string {
  if (target.kind === 'ref') return refTargetScript(target.ref, 'click')
  const v = literal(target.value)
  const collect =
    target.kind === 'selector'
      ? `deepAll(${v})`
      : `(() => {
          const needle = ${v}
          // An <input type=submit|button|reset> shows its label through value, not innerText.
          const all = deepElements().filter((el) => {
            if (el.tagName === 'INPUT' && /^(submit|button|reset)$/i.test(el.type)) return (el.value || '').includes(needle)
            const t = el.innerText
            return typeof t === 'string' && t.includes(needle)
          })
          const deepest = deepestOf(all)
          // An element whose whole text IS the needle beats one that merely contains it:
          // --text 'Add' must hit the "Add" button, not an earlier "Add verification".
          const exact = deepest.filter((el) => (el.tagName === 'INPUT' ? el.value || '' : el.innerText).trim() === needle.trim())
          return exact.length > 0 ? exact : deepest
        })()`
  return `(() => {${DEEP_DOM}
  const nth = ${opts.nth}
  const mode = ${literal(opts.scroll)}
  const els = ${collect}
  const shown = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return false
    const style = getComputedStyle(el)
    return style.visibility !== 'hidden' && style.display !== 'none'
  }
  let visible = els.filter(shown)
  ${
    target.kind === 'text'
      ? `const wanted = ${v}.trim().toLowerCase()
  const names = (el) => [el.getAttribute('aria-label'), el.getAttribute('title')].map((n) => (n || '').trim().toLowerCase())
  if (visible.length === 0) {
    // An icon button has no text: its name is in aria-label/title. Taken only when
    // the whole name matches and a single element carries it.
    const byName = deepAll('[aria-label],[title]').filter((el) => names(el).includes(wanted) && shown(el))
    if (byName.length === 1) visible = byName
  }`
      : ''
  }
  if (visible.length === 0) {
    if (els.length > 0) return { ok: false, retry: true, reason: 'found ' + els.length + ' match(es), none visible' }
    ${
      target.kind === 'text'
        ? `const named = deepAll('[aria-label],[title]').find((el) => names(el).some((n) => n.includes(wanted)))
    if (named) return { ok: false, retry: true, reason: 'no match in visible text, but <' + named.tagName.toLowerCase() + '> carries it in aria-label/title: use --selector (or a snap ref)' }`
        : ''
    }
    // A hidden page (background tab) may not have rendered lazy content (infinite scroll,
    // 'Load more' buttons): say so instead of a bare 'no match'.
    return { ok: false, retry: true, reason: document.hidden ? 'no match, and the page is hidden: lazy-loaded content (a Load more button) may not be rendered in a background tab; redo it in the session window (mira nav <url>)' : 'no match (--text matches one element: a label split across elements or with unusual separators needs a shorter fragment from a single element)' }
  }
  if (nth > visible.length) {
    return { ok: false, retry: true, reason: 'asked for match ' + nth + ' of ' + visible.length }
  }
  const el = visible[nth - 1]
  const look = () => {
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    const w = window.innerWidth
    const h = window.innerHeight
    if (x < 0 || y < 0 || x > w || y > h) {
      return { x, y, reason: 'the target is outside the viewport (at ' + Math.round(x) + ',' + Math.round(y) + ' of ' + w + '×' + h + ')' }
    }
    // What the page actually gets clicked on at that point. When it is neither the
    // target nor one of its children, something covers it (a modal, a sticky bar)
    // and the click would go to that instead.
    const hit = deepHit(x, y)
    if (hit && !deepReaches(el, hit) && !deepContains(hit, el)) {
      const cover = (hit.innerText || '').trim().slice(0, 30)
      return { x, y, reason: 'the target is covered by <' + hit.tagName.toLowerCase() + '>' + (cover ? ' ' + JSON.stringify(cover) : '') + ' at that point (click the cover instead with --text on its label, or use --at ' + Math.round(x) + ',' + Math.round(y) + ' to hit what sits there)' }
    }
    return { x, y }
  }
  let at = look()
  let scrolled = false
  if (mode === 'center' || (mode === 'auto' && at.reason)) {
    const before = el.getBoundingClientRect()
    // behavior 'instant': a page with CSS scroll-behavior: smooth would otherwise animate and leave the rect off-screen.
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const after = el.getBoundingClientRect()
    scrolled = before.left !== after.left || before.top !== after.top
    at = look()
  }
  if (at.reason) return { ok: false, retry: true, reason: at.reason + (mode === 'none' ? '' : ', even after scrolling to it') }
  const own = (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40)
  return { ok: true, x: at.x, y: at.y, scrolled, label: '<' + el.tagName.toLowerCase() + '>' + (own ? ' ' + JSON.stringify(own) : ''), matches: visible.length }
})()`
}

/** Resolve a target, giving it until `timeoutMs` to appear. `probe` runs the
 * resolution script once; only a refusal marked `retry` is asked again, so a
 * stale ref fails at once. Returns the last refusal when time runs out. */
export async function resolveTarget(
  probe: () => Promise<unknown>,
  timeoutMs: number,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> } = {
    now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms))
  }
): Promise<ClickPoint | { error: string }> {
  const deadline = clock.now() + timeoutMs
  for (;;) {
    const raw = await probe()
    const found = interpretClickTarget(raw)
    const retry = (raw as { retry?: unknown } | null)?.retry === true
    if (!('error' in found) || !retry || clock.now() >= deadline) return found
    await clock.sleep(TARGET_POLL_MS)
  }
}

/** Read back what the resolution script answered. Anything that is not a clean
 * point is turned into an Error message the caller can act on. */
export function interpretClickTarget(raw: unknown): ClickPoint | { error: string } {
  if (raw === null || typeof raw !== 'object') {
    return { error: `could not resolve the click target (page returned ${JSON.stringify(raw)})` }
  }
  const r = raw as Record<string, unknown>
  if (r.ok !== true) {
    return { error: typeof r.reason === 'string' ? r.reason : 'could not resolve the click target' }
  }
  if (typeof r.x !== 'number' || typeof r.y !== 'number') {
    return { error: 'the page returned no coordinates for the click target' }
  }
  return {
    x: r.x,
    y: r.y,
    label: typeof r.label === 'string' ? r.label : 'element',
    ...(r.scrolled === true ? { scrolled: true } : {})
  }
}
