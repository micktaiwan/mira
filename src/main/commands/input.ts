// Input domain: synthesize a REAL keypress inside a tab's page. This is the
// keyboard counterpart to exec-js — it lets a socket/MCP caller (or an agent)
// drive keyboard-only UIs: archive a Kondo/Superhuman thread with 'e', move with
// j/k, dismiss with Escape. A synthetic DOM KeyboardEvent (isTrusted:false) does
// not reliably trigger those handlers; a CDP-injected key does. See input-keys.ts
// for why, and for the pure name→payload translation.

import { type CommandMap, fail } from './registry'
import type { CommandContext } from './context'
import type { CdpModifier } from '../input-keys'
import { parseClickParams, parseDragParams, type ParsedClick, type ParsedDrag } from '../input-mouse'
import { interpretScroll, parseScrollParams, scrollScript } from '../page-scroll'

/** Input capability slice. */
export interface InputContext {
  /** Click a tab's page for real (CDP mouse events), at a target resolved inside
   * that page. Same tab resolution, visibility guard and errors as pressKeyInTab
   * — a click that lands on a hidden tab is swallowed by Chromium, so it must
   * fail loudly rather than answer ok. Resolves with where it clicked. */
  clickInTab: (click: ParsedClick) => Promise<{ x: number; y: number; target: string }>
  /** Move the pointer over a target and leave it there (CDP), so hover menus and
   * tooltips open. Same resolution and errors as clickInTab. */
  hoverInTab: (target: ParsedClick) => Promise<{ x: number; y: number; target: string }>
  /** Press on one target, move to another, release. `native` tells whether the
   * page started an HTML5 drag (dragstart/drop) or followed the pointer itself. */
  dragInTab: (drag: ParsedDrag) => Promise<{ from: string; to: string; native: boolean }>
  /** Send a real keypress (keyDown+keyUp) to a tab's page. With a `tabId`, the
   * tab is looked up across ALL windows (ids are UUIDs); without one, the target
   * window's active tab. `modifiers` hold ctrl/meta/alt/shift for the press.
   * Throws on an unknown/asleep tab, the Settings tab, or no active web page
   * (same resolution errors as exec-js). */
  pressKeyInTab: (key: string, tabId?: string, modifiers?: CdpModifier[]) => Promise<void>
}

const VALID_MODIFIERS = new Set<CdpModifier>(['alt', 'ctrl', 'meta', 'shift'])

export interface PressKeyParams {
  /** KeyboardEvent.key style name: 'e', 'Enter', 'ArrowDown', ' ', … */
  key: string
  /** Optional target tab (from list-tabs); defaults to the active tab. */
  tabId?: string
  /** Modifiers held during the press. */
  modifiers?: CdpModifier[]
}

export const inputCommands: CommandMap<CommandContext> = {
  'press-key': async (ctx, params) => {
    const { key, tabId, modifiers } = (params ?? {}) as Partial<PressKeyParams>
    if (typeof key !== 'string' || key.length === 0) {
      return { ok: false, error: 'missing "key"' }
    }
    if (tabId !== undefined && (typeof tabId !== 'string' || tabId.trim() === '')) {
      return { ok: false, error: 'invalid "tabId"' }
    }
    if (modifiers !== undefined) {
      if (!Array.isArray(modifiers) || modifiers.some((m) => !VALID_MODIFIERS.has(m))) {
        return { ok: false, error: 'invalid "modifiers" (alt|ctrl|meta|shift)' }
      }
    }
    try {
      await ctx.pressKeyInTab(key, tabId, modifiers)
      return { ok: true, result: { key } }
    } catch (error) {
      return fail(error)
    }
  },

  click: async (ctx, params) => {
    const parsed = parseClickParams(params)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    try {
      const { x, y, target } = await ctx.clickInTab(parsed)
      return { ok: true, x, y, target }
    } catch (error) {
      return fail(error)
    }
  },

  hover: async (ctx, params) => {
    const parsed = parseClickParams(params)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    try {
      const { x, y, target } = await ctx.hoverInTab(parsed)
      return { ok: true, x, y, target }
    } catch (error) {
      return fail(error)
    }
  },

  drag: async (ctx, params) => {
    const parsed = parseDragParams(params)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    try {
      return { ok: true, ...(await ctx.dragInTab(parsed)) }
    } catch (error) {
      return fail(error)
    }
  },

  // In-page, not a CDP wheel: it needs no pointer, and it can say how far it went.
  scroll: async (ctx, params) => {
    const parsed = parseScrollParams(params)
    if ('error' in parsed) return { ok: false, error: parsed.error }
    try {
      const script = scrollScript(parsed)
      const raw = parsed.frame
        ? await ctx.execJsInTab(script, parsed.tabId, parsed.frame)
        : await ctx.execJsInTab(script, parsed.tabId)
      const report = interpretScroll(raw)
      if ('error' in report) return { ok: false, error: report.error }
      return { ok: true, ...report }
    } catch (error) {
      return fail(error)
    }
  }
}
