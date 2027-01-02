// The right-click menu shown over web page content. Per trap #3 in
// .claude/rules/main-native-gotchas.md, a menu drawn over the WebContentsView must be a NATIVE menu (a CSS
// popover would be hidden behind that native layer). So the popup itself is thin
// and native (in profiles.ts); the decision of WHICH items to show for a given
// right-click — a link? a text selection? an editable field? — is this pure,
// testable function.
//
// Mira actions (back / forward / reload / open-in-new-tab) are emitted as
// `command` items so they route through the same registry bus as the toolbar and
// the socket (the "tout pilotable" principle). Clipboard actions have no registry
// command and are emitted as `role` items, which the popup runs on the
// right-clicked view itself (not the window's first responder).

/** What the right-click landed on, distilled from Electron's ContextMenuParams
 * plus the target view's history state. */
export interface PageContext {
  /** The href of a right-clicked link, or '' when not on a link. */
  linkURL: string
  /** The currently selected text, or '' when nothing is selected. */
  selectionText: string
  /** Whether the right-click was inside an editable field (input / textarea). */
  isEditable: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** The kind of media under the cursor, from Electron's ContextMenuParams
   * (`none` when not on media). Only image / audio / video get a download item. */
  mediaType: string
  /** The media element's source URL, or '' when none. A `blob:` (or empty) video
   * src means a streamed video with no downloadable file — it needs yt-dlp. */
  srcURL: string
  /** The misspelled word under the cursor, or '' when there is none. */
  misspelledWord: string
  /** The spellchecker's replacements for `misspelledWord`, best first. */
  dictionarySuggestions: string[]
}

/** One entry of the resolved menu. `command` routes through the registry;
 * `role` is a native clipboard action; `separator` is a divider. */
export type PageMenuItem =
  | { type: 'separator' }
  | {
      type: 'command'
      command: string
      params?: Record<string, unknown>
      label: string
      enabled: boolean
    }
  | { type: 'role'; role: 'cut' | 'copy' | 'paste' | 'selectAll'; label: string }
  // A streamed video (blob:/MSE, no file URL): its download needs the precise
  // permalink resolved in-page at the click point, so the popup (not this pure
  // function) does the resolving and routes to `download-video-url`.
  | { type: 'download-stream'; label: string }
  // Chrome-style "Inspect": open the docked DevTools Elements panel and select
  // the right-clicked element. Needs the click coordinates (params.x/y), which
  // only the popup has, so like `download-stream` this pure function just emits
  // the intent and the popup resolves it against the live webContents.
  | { type: 'inspect-element'; label: string }
  // Replace the misspelled word under the cursor. Like a `role`, it edits the
  // right-clicked view itself, so the popup runs it there.
  | { type: 'spelling'; replacement: string; label: string }
  // Greyed, inert entry (a misspelled word with no suggestion).
  | { type: 'disabled'; label: string }

/** The spelling group for a misspelled word: one entry per suggestion (or a
 * greyed placeholder when the dictionary has none), then "Add to Dictionary".
 * Empty off a misspelling. */
function buildSpellingItems(word: string, suggestions: string[]): PageMenuItem[] {
  if (!word) return []
  const fixes: PageMenuItem[] =
    suggestions.length > 0
      ? suggestions.map((s) => ({ type: 'spelling', replacement: s, label: s }))
      : [{ type: 'disabled', label: 'No Spelling Suggestions' }]
  return [
    ...fixes,
    { type: 'separator' },
    {
      type: 'command',
      command: 'add-to-dictionary',
      params: { word },
      label: 'Add to Dictionary',
      enabled: true
    }
  ]
}

/** Decide the menu for a right-click. Spelling suggestions come first when on a
 * misspelled word. Always offers navigation (back / forward / reload); adds a
 * link group when on a link, and a clipboard group when in an editable field or
 * over a text selection. Groups are separated by dividers. */
export function buildPageMenu(ctx: PageContext): PageMenuItem[] {
  const spelling = buildSpellingItems(ctx.misspelledWord, ctx.dictionarySuggestions)
  const items: PageMenuItem[] = [
    ...spelling,
    ...(spelling.length > 0 ? [{ type: 'separator' } as const] : []),
    { type: 'command', command: 'back', label: 'Back', enabled: ctx.canGoBack },
    { type: 'command', command: 'forward', label: 'Forward', enabled: ctx.canGoForward },
    { type: 'command', command: 'reload', label: 'Reload', enabled: true }
  ]

  // Download the media under the cursor directly, without opening the gallery. A
  // real file URL (image/audio, or a plain-file video) downloads via the fetch
  // path; a streamed video (blob:/MSE) has no file, so it routes to yt-dlp.
  const mediaItem = buildMediaItem(ctx.mediaType, ctx.srcURL)
  if (mediaItem) items.push({ type: 'separator' }, mediaItem)

  // Chrome-style "Open Image in New Tab": same `new-tab` command as a link.
  if (ctx.mediaType === 'image' && ctx.srcURL) {
    items.push({
      type: 'command',
      command: 'new-tab',
      params: { url: ctx.srcURL },
      label: 'Open Image in New Tab',
      enabled: true
    })
  }

  if (ctx.linkURL) {
    items.push(
      { type: 'separator' },
      {
        type: 'command',
        command: 'new-tab',
        params: { url: ctx.linkURL },
        label: 'Open Link in New Tab',
        enabled: true
      },
      {
        type: 'command',
        command: 'copy-text',
        params: { text: ctx.linkURL },
        label: 'Copy Link Address',
        enabled: true
      }
    )
  }

  if (ctx.isEditable) {
    items.push(
      { type: 'separator' },
      { type: 'role', role: 'cut', label: 'Cut' },
      { type: 'role', role: 'copy', label: 'Copy' },
      { type: 'role', role: 'paste', label: 'Paste' },
      { type: 'role', role: 'selectAll', label: 'Select All' }
    )
  } else if (ctx.selectionText) {
    items.push({ type: 'separator' }, { type: 'role', role: 'copy', label: 'Copy' })
  }

  // Always last, Chrome-style: inspect the element under the cursor.
  items.push({ type: 'separator' }, { type: 'inspect-element', label: 'Inspect Element' })

  return items
}

/** Page script returning the src of the first `<img>` stacked under viewport
 * point (x, y), or '' when none. Chromium reports `mediaType: 'none'` when a
 * transparent overlay sits on top of the image (a common anti-save trick), so
 * the right-click menu falls back to this: `elementsFromPoint` sees through the
 * overlay to the image below. */
export function imageUnderPointSource(x: number, y: number): string {
  return `(function () {
    try {
      var els = document.elementsFromPoint(${Math.round(x)}, ${Math.round(y)});
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el.tagName === 'IMG' && (el.currentSrc || el.src)) return el.currentSrc || el.src;
      }
    } catch (e) {}
    return '';
  })();`
}

/** Whether a right-click's media needs the in-page image probe: only when
 * Chromium found no media at all under the cursor. Pure. */
export function needsImageProbe(mediaType: string): boolean {
  return mediaType === 'none' || mediaType === ''
}

/** The single "Download <media>" item for a right-click on media, or null when
 * the cursor is not on downloadable media. An image or audio with a source URL,
 * and a video with a real (non-blob) file URL, download directly; a video with a
 * blob:/empty src is streamed (MSE/HLS) and gets the yt-dlp `download-stream`
 * item instead. Pure. */
export function buildMediaItem(mediaType: string, srcURL: string): PageMenuItem | null {
  if (mediaType === 'image' && srcURL) {
    return {
      type: 'command',
      command: 'download-media',
      params: { url: srcURL },
      label: 'Download Image',
      enabled: true
    }
  }
  if (mediaType === 'audio' && srcURL) {
    return {
      type: 'command',
      command: 'download-media',
      params: { url: srcURL },
      label: 'Download Audio',
      enabled: true
    }
  }
  if (mediaType === 'video') {
    const streamed = !srcURL || srcURL.startsWith('blob:')
    if (streamed) return { type: 'download-stream', label: 'Download Video' }
    return {
      type: 'command',
      command: 'download-media',
      params: { url: srcURL },
      label: 'Download Video',
      enabled: true
    }
  }
  return null
}
