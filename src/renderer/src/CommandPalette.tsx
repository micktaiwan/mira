import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react'
import { revealRow, ROW_HEIGHT, visibleRows } from './palette-window'
import {
  buildPaletteList,
  goToEntry,
  initialCaret,
  type PaletteEntry,
  type PaletteMode
} from './palette-list'

interface Props {
  /** Dismiss the palette (Esc, backdrop click, or after a pick). The parent tells
   * main to close, which re-shows the web view (main owns the open state). */
  onClose: () => void
  /** Where the palette was opened from — decides the default pick target. */
  mode: PaletteMode
  /** Seed text (what was typed in the URL bar, empty for Cmd+K). */
  initialQuery: string
  /** Caret position in `initialQuery` (where the user was typing in the URL bar),
   * or null to start at the end (Cmd+K). */
  initialCaretPos: number | null
}

/** Leading glyph per group — pure decoration; the color accent comes from CSS
 * keyed on the row's data-group attribute. */
const GROUP_ICONS: Record<PaletteEntry['group'], string> = {
  Skills: '✦',
  Commands: '⌘',
  Tabs: '▢',
  Bookmarks: '★',
  History: '↺',
  Profiles: '◉'
}

/** The command palette: a searchable overlay listing runnable actions and
 * navigation targets. Picking one runs its registry command on the same bus as
 * the toolbar and socket.
 *
 * Two modes share this surface (see CLAUDE.md "tout pilotable"): 'launcher' (Cmd+K)
 * lists everything and opens picked pages in a NEW tab; 'address' (typed in the URL
 * bar) lists only navigation targets and opens picks in the CURRENT tab. Both lead
 * with a "go to / search" row for what you typed. Cmd+Enter runs that row from any
 * selection in launcher mode and flips the target in address mode; Cmd+click flips
 * the target in both. Which rows show up in
 * which order is buildPaletteList's job (palette-list.ts).
 *
 * The parent mounts this only while open, so its state starts fresh each opening. */
function CommandPalette({
  onClose,
  mode,
  initialQuery,
  initialCaretPos
}: Props): React.JSX.Element {
  const [entries, setEntries] = useState<PaletteEntry[]>([])
  const [query, setQuery] = useState(initialQuery)
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [height, setHeight] = useState(() => Math.ceil(window.innerHeight * 0.6))

  // Focus the input SYNCHRONOUSLY on mount (before the browser paints), caret where
  // the user was typing in the URL bar (or at the end for Cmd+K). useLayoutEffect (not rAF) is what
  // makes the address-bar handoff lossless: the palette input takes over keystrokes
  // the instant it mounts, before the next key can land in the address bar behind it.
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    const caret = initialCaret(el.value, initialCaretPos)
    el.setSelectionRange(caret, caret)
    // Mount-only: the caret is seeded once per opening, like the query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Fetch the current entries once per opening (tabs / favorites / history change).
  useEffect(() => {
    void (async () => {
      const res = (await window.mira.command('list-palette')) as {
        ok: boolean
        entries?: PaletteEntry[]
      }
      if (res.ok) setEntries(res.entries ?? [])
    })()
  }, [])

  const filtered = useMemo(() => buildPaletteList(entries, query, mode), [entries, query, mode])

  // Clamp the selection at read time so a shrinking list never leaves it out of
  // range (avoids a setState-in-effect just to re-clamp).
  const active = filtered.length ? Math.min(selected, filtered.length - 1) : 0

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height))
    observer.observe(list)
    return () => observer.disconnect()
  }, [])

  const { start, end } = visibleRows(filtered.length, scrollTop, height)
  const select = (index: number): void => {
    setSelected(index)
    const list = listRef.current
    if (!list) return
    const top = revealRow(index, list.scrollTop, height)
    if (top !== list.scrollTop) list.scrollTop = top
    setScrollTop(list.scrollTop)
  }

  // Run a pick. `forceNewTab` (Cmd held) flips the mode's default target. A
  // navigable row (url set) goes through `navigate` (which normalizes and can open
  // a new tab); a plain row just runs its command.
  const runEntry = (entry: PaletteEntry, forceNewTab: boolean): void => {
    // Close first (re-shows the web view), then run so a navigate / select-tab
    // lands on a visible view. A skill is fire-and-forget: run-skill opens the
    // right pane and streams its own loading → result there (see SkillPane).
    onClose()
    if (entry.command === 'run-skill') {
      void window.mira.command('run-skill', entry.params)
    } else if (entry.url !== undefined) {
      const defaultNewTab = mode === 'launcher'
      const useNewTab = forceNewTab ? !defaultNewTab : defaultNewTab
      void window.mira.command('navigate', { url: entry.url, newTab: useNewTab })
    } else {
      void window.mira.command(entry.command, entry.params)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      select(Math.max(0, Math.min(active + 1, filtered.length - 1)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      select(Math.max(active - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      // Launcher: Cmd+Enter is the web-search shortcut, whatever row is selected.
      if (mode === 'launcher' && e.metaKey) {
        if (query.trim() !== '') runEntry(goToEntry(query), false)
        return
      }
      const entry = filtered[active]
      // Address mode: Cmd+Enter opens in the opposite target (new tab ↔ current tab).
      if (entry) runEntry(entry, e.metaKey)
    }
  }

  const placeholder =
    mode === 'address' ? 'Search or enter address' : 'Type a command, tab, or favorite…'

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      {/* Stop the box's own mousedown from bubbling to the backdrop (which closes). */}
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          type="text"
          placeholder={placeholder}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            select(0)
          }}
          onKeyDown={onKeyDown}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
        />
        <div
          ref={listRef}
          className="palette-list"
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          {filtered.length === 0 ? (
            <div className="palette-empty">No matches</div>
          ) : (
            <div
              style={{
                paddingTop: start * ROW_HEIGHT,
                paddingBottom: (filtered.length - end) * ROW_HEIGHT
              }}
            >
              {filtered.slice(start, end).map((entry, offset) => (
                <button
                  key={entry.id}
                  style={{ height: ROW_HEIGHT }}
                  type="button"
                  className={`palette-row${start + offset === active ? ' selected' : ''}`}
                  data-group={entry.group.toLowerCase()}
                  // Hover selects, so mouse and keyboard share one highlight.
                  onMouseMove={() => setSelected(start + offset)}
                  onClick={(e) => runEntry(entry, e.metaKey)}
                >
                  <span className="palette-icon" aria-hidden="true">
                    {entry.id === 'address:go' ? '↵' : GROUP_ICONS[entry.group]}
                  </span>
                  <span className="palette-row-main">
                    <span className="palette-title">{entry.title}</span>
                    {entry.subtitle && <span className="palette-subtitle">{entry.subtitle}</span>}
                  </span>
                  {entry.shortcut && <span className="palette-shortcut">{entry.shortcut}</span>}
                  <span className="palette-group-tag">
                    {entry.id === 'address:go' ? '↵' : entry.group}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default memo(CommandPalette)
