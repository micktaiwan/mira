// When a window's pages stop painting because nobody can see them.
//
// Chromium's own version of this is switched off (chromium-switches.ts, and
// `backgroundThrottling: false` on every tab): it dropped scripted input. The
// price was that a page behind another app kept painting at the display's full
// rate. Measured 2026-12-28, window fully covered by Kova: 121 frames/s, two
// pulsing 9 px dots costing 19 % of a core in the page and 35 % in the GPU process.
//
// So Mira does it itself, one window at a time: covered and left alone for
// LINGER_MS, its pages sleep; uncovered, or reached by a script, they wake.
//
// `covered` comes from the window's 'hide' / 'show' events, which Electron emits
// on macOS occlusion changes. `window.isVisible()` is NOT that signal: it still
// answers true for a covered window (measured on Electron 44, same day).
//
// This file is the decision, pure and tested. The native calls are below it, in
// applyPageSleep, behind an interface a test can fake.

/** How long a covered window stays awake after it was covered, or after the last
 * scripted command. Long enough that a series of commands, with an agent
 * thinking in between, runs against one page state rather than a page that keeps
 * being told it is hidden, then visible. */
export const LINGER_MS = 30_000

export interface CoveredSleepDeps {
  /** A page of this window is playing sound: a call, a video being listened to. */
  audible: () => boolean
  /** Re-apply the window's layout, which reads `asleep`. */
  apply: () => void
}

export class CoveredSleep {
  private isCovered = false
  private isAsleep = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: CoveredSleepDeps) {}

  get covered(): boolean {
    return this.isCovered
  }

  get asleep(): boolean {
    return this.isAsleep
  }

  /** The window was covered, minimized, or left on another Space. */
  cover(): void {
    this.isCovered = true
    this.restart()
  }

  /** Some part of the window can be seen again. */
  uncover(): void {
    this.isCovered = false
    this.stop()
    this.wake()
  }

  /** A script is about to use one of this window's pages. */
  touch(): void {
    if (!this.isCovered) return
    this.restart()
    this.wake()
  }

  /** The window is gone: never call back into it. */
  dispose(): void {
    this.isCovered = false
    this.stop()
  }

  private wake(): void {
    if (!this.isAsleep) return
    this.isAsleep = false
    this.deps.apply()
  }

  private restart(): void {
    this.stop()
    this.timer = setTimeout(() => {
      this.timer = null
      // Sound means someone is listening: look again later.
      if (this.deps.audible()) return this.restart()
      if (this.isAsleep) return
      this.isAsleep = true
      this.deps.apply()
    }, LINGER_MS)
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}

/** The slice of a WebContentsView this needs. */
export interface SleepableView {
  setVisible: (visible: boolean) => void
  webContents: {
    getBackgroundThrottling: () => boolean
    setBackgroundThrottling: (allowed: boolean) => void
    capturePage: (rect: { x: number; y: number; width: number; height: number }) => Promise<unknown>
  }
}

/** Show or hide a tab's view, asleep or not.
 *
 * The order is the whole point, each step measured on Electron 44:
 *   - throttling is allowed BEFORE hiding. The other way round the page reads
 *     `hidden` and keeps painting (5 out of 5).
 *   - then a one-pixel capture. In a covered window, a page a script had woken
 *     did not go back to sleep without it (8 out of 8 kept painting). A capture
 *     makes Chromium show the page and hide it again when it ends, which is the
 *     transition it was missing. */
export function applyPageSleep(view: SleepableView, shown: boolean, asleep: boolean): void {
  const wc = view.webContents
  if (!asleep) {
    if (wc.getBackgroundThrottling()) wc.setBackgroundThrottling(false)
    view.setVisible(shown)
    return
  }
  // Not on screen in its window, or already asleep: nothing more to stop.
  if (!shown || wc.getBackgroundThrottling()) {
    view.setVisible(false)
    return
  }
  wc.setBackgroundThrottling(true)
  view.setVisible(false)
  // Closing the tab mid-capture rejects; there is nothing left to put to sleep.
  wc.capturePage({ x: 0, y: 0, width: 1, height: 1 }).catch(() => {})
}
