// Scrolling a page on purpose: the pure half of the `scroll` command.
//
// Why a command when exec-js can call scrollBy: the part that scrolls is often not
// the window but a pane inside it (a mail list, a chat, a table). `window.scrollBy`
// then answers ok and moves nothing. This script finds the box that really
// scrolls, moves it, and reports by how much, so "reached the end" is a fact
// rather than a guess.

import type { ClickTarget } from './input-mouse'
import { parseRef } from './page-snapshot/page-snapshot'
import { parseFrameParam, type FrameSpec } from './frame-target'
import { DEEP_DOM } from './deep-dom'

export const SCROLL_DIRECTIONS = ['up', 'down', 'left', 'right', 'top', 'bottom'] as const
export type ScrollDirection = (typeof SCROLL_DIRECTIONS)[number]

export interface ParsedScroll {
  /** Absent: bring the target into view. */
  direction?: ScrollDirection
  /** Pixels; absent = most of one screen of the box being scrolled. */
  amount?: number
  /** Scroll the box AROUND this; absent = the page's main scrolling box. */
  target?: ClickTarget
  tabId?: string
  frame?: FrameSpec
}

/** Validate the `scroll` params: a direction, a target, or both. */
export function parseScrollParams(params: unknown): ParsedScroll | { error: string } {
  const p = (params ?? {}) as Record<string, unknown>
  const out: ParsedScroll = {}
  if (p.direction !== undefined) {
    if (!(SCROLL_DIRECTIONS as readonly unknown[]).includes(p.direction)) {
      return { error: `"direction" must be one of ${SCROLL_DIRECTIONS.join(', ')}` }
    }
    out.direction = p.direction as ScrollDirection
  }
  if (p.amount !== undefined) {
    if (typeof p.amount !== 'number' || !isFinite(p.amount) || p.amount <= 0) {
      return { error: '"amount" must be a positive number of pixels' }
    }
    if (!out.direction || out.direction === 'top' || out.direction === 'bottom') {
      return { error: '"amount" goes with up, down, left or right' }
    }
    out.amount = p.amount
  }
  const hasPoint = p.x !== undefined || p.y !== undefined
  const named = (['selector', 'text'] as const).filter((k) => p[k] !== undefined)
  if (named.length + (hasPoint ? 1 : 0) + (p.ref !== undefined ? 1 : 0) > 1) {
    return { error: 'one target at a time' }
  }
  if (p.ref !== undefined) {
    const ref = parseRef(p.ref)
    if (typeof ref !== 'number') return ref
    out.target = { kind: 'ref', ref }
  } else if (hasPoint) {
    if (typeof p.x !== 'number' || typeof p.y !== 'number' || !isFinite(p.x) || !isFinite(p.y)) {
      return { error: '"x" and "y" must both be numbers (viewport coordinates)' }
    }
    if (!out.direction) return { error: 'a point needs a "direction"' }
    out.target = { kind: 'point', x: p.x, y: p.y }
  } else if (named.length === 1) {
    const value = p[named[0]]
    if (typeof value !== 'string' || value === '') {
      return { error: `"${named[0]}" must be a non-empty string` }
    }
    out.target = { kind: named[0], value }
  }
  if (!out.direction && !out.target) {
    return { error: 'missing "direction" (up, down, left, right, top, bottom) or a target' }
  }
  if (p.tabId !== undefined) {
    if (typeof p.tabId !== 'string' || p.tabId.trim() === '') return { error: 'invalid "tabId"' }
    out.tabId = p.tabId
  }
  const frame = parseFrameParam(p.frame)
  if (frame && 'error' in frame) return frame
  if (frame) out.frame = frame
  return out
}

function targetExpression(target: ClickTarget | undefined): string {
  if (!target) return 'null'
  switch (target.kind) {
    case 'ref':
      return `(window.__jevFast && window.__jevFast.nodes.get(${target.ref})) || null`
    case 'point':
      return `deepHit(${target.x}, ${target.y})`
    case 'selector':
      return `deepAll(${JSON.stringify(target.value)})[0] || null`
    case 'text':
      return (
        'deepestOf(deepElements().filter((e) => e.getClientRects().length > 0 &&' +
        ` typeof e.innerText === 'string' && e.innerText.includes(${JSON.stringify(target.value)})))[0] || null`
      )
  }
}

/** The script that scrolls and reports what moved. */
export function scrollScript(s: ParsedScroll): string {
  return `(() => {${DEEP_DOM}
  const dir = ${JSON.stringify(s.direction ?? null)};
  const el = ${targetExpression(s.target)};
  if (${s.target ? 'true' : 'false'} && !el) return { ok: false, reason: 'no match' };
  const root = document.scrollingElement || document.documentElement;
  const horizontal = dir === 'left' || dir === 'right';
  const size = (b) => horizontal ? [b.scrollWidth, b.clientWidth] : [b.scrollHeight, b.clientHeight];
  const scrolls = (b) => {
    const [full, seen] = size(b);
    if (full <= seen + 1 || seen === 0) return false;
    const style = getComputedStyle(b);
    const overflow = horizontal ? style.overflowX : style.overflowY;
    return b === root ? overflow !== 'hidden' : /auto|scroll|overlay/.test(overflow);
  };
  let box = null;
  for (let n = el; n && !box; n = deepParent(n)) if (n.nodeType === 1 && scrolls(n)) box = n;
  if (!box && !el) {
    // No target: the window when it scrolls, else the biggest box that does.
    if (scrolls(root)) box = root;
    else {
      let best = 0;
      for (const b of deepAll('*')) {
        const area = b.clientWidth * b.clientHeight;
        if (area > best && scrolls(b)) { best = area; box = b; }
      }
    }
  }
  box = box || root;
  const x0 = box.scrollLeft, y0 = box.scrollTop;
  let moved = null;
  if (dir === null) {
    const before = el.getBoundingClientRect();
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const after = el.getBoundingClientRect();
    moved = { x: Math.round(before.left - after.left), y: Math.round(before.top - after.top) };
  } else {
    const step = ${s.amount ?? 'null'} ?? Math.round(size(box)[1] * 0.8);
    const to = {
      up: { top: y0 - step }, down: { top: y0 + step },
      left: { left: x0 - step }, right: { left: x0 + step },
      top: { top: 0 }, bottom: { top: box.scrollHeight }
    }[dir];
    box.scrollTo({ ...to, behavior: 'instant' });
    moved = { x: Math.round(box.scrollLeft - x0), y: Math.round(box.scrollTop - y0) };
  }
  return {
    ok: true, moved,
    box: box === root ? 'page' : '<' + box.tagName.toLowerCase() + (box.id ? '#' + box.id : '') + '>',
    y: Math.round(box.scrollTop), height: box.scrollHeight,
    atTop: box.scrollTop <= 1,
    atBottom: box.scrollTop + box.clientHeight >= box.scrollHeight - 2
  };
})()`
}

export interface ScrollReport {
  moved: { x: number; y: number }
  /** What scrolled: `page`, or the inner box's tag. */
  box: string
  y: number
  height: number
  atTop: boolean
  atBottom: boolean
}

/** Read back what scrollScript answered. */
export function interpretScroll(raw: unknown): ScrollReport | { error: string } {
  if (raw === null || typeof raw !== 'object') {
    return { error: `could not scroll (page returned ${JSON.stringify(raw)})` }
  }
  const { ok, reason, ...report } = raw as Record<string, unknown>
  if (ok !== true) return { error: typeof reason === 'string' ? reason : 'could not scroll' }
  return report as unknown as ScrollReport
}
