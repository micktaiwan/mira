import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import Sidebar, { type TabInfo } from './Sidebar'
import StatusBar from './StatusBar'
import Settings from './Settings'
import CommandPalette from './CommandPalette'
import SkillPane, { type ChatOptions } from './SkillPane'
import ResizeHandle from './ResizeHandle'
import ExtensionActions from './features/extensions/ExtensionActions'
import FindBar from './features/find/FindBar'
import MediaGallery from './features/media/MediaGallery'
import { ReloadSpinner } from './features/loading/ReloadSpinner'
import { WakingSpinner } from './features/loading/WakingSpinner'
import { useRevealTab } from './features/reveal-tab/useRevealTab'
import { useNavButton } from './features/nav-history/useNavButton'
import TerminalPane from './features/terminal/TerminalPane'
import { applyTheme, initialTheme } from './features/profile-theme/profile-theme'
import { bookmarkIndex, mergeRows, shouldSyncAddressBar } from './tab-display'
import type { BookmarkNode, SkillPaneState, TabFolder } from '../../preload/index.d'

// Panel width bounds — must match SIDEBAR_WIDTH / SKILL_PANE_WIDTH in
// src/main/settings-store.ts (main clamps to the same range authoritatively).
const SIDEBAR_MIN = 160
const SIDEBAR_MAX = 480
const PANE_MIN = 260
const PANE_MAX = 720

/** Thin wrapper around the command bus; every command returns { ok, ... }. */
async function run(name: string, params?: unknown): Promise<Record<string, unknown>> {
  return (await window.mira.command(name, params)) as Record<string, unknown>
}

/** The active tab's URL, or '' when there is no active tab. */
function activeUrlOf(tabs: TabInfo[], activeId: string | null): string {
  return tabs.find((t) => t.id === activeId)?.url ?? ''
}

function App(): React.JSX.Element {
  // The address bar mirrors the active tab's URL; `url` is what it shows (the
  // page URL, or the user's edit while the field is focused).
  const [url, setUrl] = useState('')
  const addressInputRef = useRef<HTMLInputElement>(null)
  // Always-fresh copy of the active tab's URL, so the focus/blur handlers can
  // read it without depending on React's async state.
  const activeUrlRef = useRef('')
  // Last activeId we synced the bar to. A change means a different tab is now
  // active (select / close / open), so the bar must resync even if focused —
  // otherwise closing a tab leaves the old URL in the field until it blurs.
  const syncedActiveIdRef = useRef<string | null>(null)
  // The chrome holds no tab state of its own: main pushes the strip, we render
  // it, and every action is a command back to the registry (CLAUDE.md).
  const [tabs, setTabs] = useState<TabInfo[]>([])
  const backButton = useNavButton('back')
  const forwardButton = useNavButton('forward')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [panelCollapsed, setPanelCollapsed] = useState(false)
  // Tab folders (metadata). Main owns them (per window, persisted); they ride the
  // tabs-changed push, and each tab carries its folderId so the sidebar groups.
  const [folders, setFolders] = useState<TabFolder[]>([])
  // The tab folder whose name field is open in the sidebar (null = none). Held
  // here, not in the Sidebar, so main's "edit this folder" push (an interactive
  // folder create) can open it directly — the sidebar's double-click sets it too.
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null)
  // Zen (focus) mode (Cmd+Shift+H): main hides the toolbar + status bar + both
  // panels together. The flag rides the tabs-changed push (a chrome layout bit).
  const [chromeHidden, setChromeHidden] = useState(false)
  // Favorites are global (app-wide) and rendered in the native Bookmarks menu.
  // The chrome keeps the tree only to drive the address-bar star; main pushes it.
  const [bookmarks, setBookmarks] = useState<BookmarkNode[]>([])
  // The command palette. Main owns the state (it hides the web view so the overlay
  // is visible over what would otherwise be the page) and pushes changes; the
  // chrome renders the overlay to match. `mode` is 'launcher' (Cmd+K) or 'address'
  // (opened by typing in the URL bar), and `query` seeds its input.
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [paletteMode, setPaletteMode] = useState<'launcher' | 'address'>('launcher')
  const [paletteQuery, setPaletteQuery] = useState('')
  // Caret position in the seeded query when opened from the URL bar, so an edit in
  // the middle of a url keeps its place; null (Cmd+K) puts it at the end.
  const [paletteCaret, setPaletteCaret] = useState<number | null>(null)
  // The right-side skill pane (a skill's AI result). Main owns it (it shrinks the
  // web view to make room) and pushes state; the chrome renders SkillPane to match.
  const [skillPane, setSkillPane] = useState<SkillPaneState>({
    open: false,
    title: '',
    status: 'idle',
    messages: []
  })
  // The chat's options (model / MCP), driven from the bar beside Send. Seeded from
  // the persisted llm config on mount; a change persists via set-chat-options.
  const [chatOptions, setChatOptionsState] = useState<ChatOptions>({
    provider: 'claude-cli',
    model: '',
    loadMcp: false
  })
  // The find-in-page bar (Cmd+F). It lives in the toolbar row (never over the
  // page — the WebContentsView would hide it). `findFocusSeq` bumps on every
  // find-open push so Cmd+F re-focuses the input even when already open.
  const [findOpen, setFindOpen] = useState(false)
  const [findFocusSeq, setFindFocusSeq] = useState(0)
  // The fullscreen media gallery (Cmd+Alt+Shift+M). Main owns it (it hides the
  // active web view so the overlay is visible) and pushes the open state here.
  const [mediaGalleryOpen, setMediaGalleryOpen] = useState(false)
  // The Cmd+scroll page-zoom gesture (optical magnifier), off by default — it
  // fires too easily while scrolling with Cmd held. Armed on demand from the
  // toolbar toggle beside the address bar; seeded from settings on mount.
  const [magnifierEnabled, setMagnifierEnabled] = useState(false)

  // Paint the chrome with this window's profile theme: seeded from the chrome
  // URL (?theme=…) before first paint, repainted live when it changes in
  // Settings or over the socket.
  useEffect(() => {
    applyTheme(initialTheme())
    return window.mira.onProfileThemeChanged(applyTheme)
  }, [])

  // Mirror the active tab's URL into the bar, unless the user is editing it.
  const syncAddressBar = (nextTabs: TabInfo[], nextActiveId: string | null): void => {
    const active = activeUrlOf(nextTabs, nextActiveId)
    activeUrlRef.current = active
    // The active tab changed (select / close / open): resync unconditionally, so a
    // stale URL never lingers in the bar while it happens to hold focus. Only for a
    // same-tab push (live title/favicon) do we keep the field's edits untouched.
    const tabChanged = nextActiveId !== syncedActiveIdRef.current
    syncedActiveIdRef.current = nextActiveId
    // "Editing" means the chrome genuinely holds focus AND the bar is the active
    // element — not just that it's activeElement. A WebContentsView is a native
    // layer, not a DOM node: clicking into the page (e.g. a YouTube video, which
    // then navigates in-page) steals OS focus without firing a DOM blur, so
    // document.activeElement stays the address input. Without the hasFocus() gate
    // that stale focus would wrongly suppress the URL sync, and the bar would keep
    // showing the old page after every same-tab (SPA) navigation.
    const barFocused = document.hasFocus() && document.activeElement === addressInputRef.current
    if (shouldSyncAddressBar(tabChanged, barFocused)) setUrl(active)
  }

  useEffect(() => {
    let alive = true
    let rows: TabInfo[] | undefined
    let active: string | null = null
    const pending = new Map<string, TabInfo>()
    const apply = (incoming: TabInfo[], id: string | null, patch: boolean): void => {
      const next = mergeRows(rows ?? [], incoming, patch)
      if (next === rows && id === active) return
      rows = next
      active = id
      setTabs(next)
      setActiveId(id)
      syncAddressBar(next, id)
    }
    const unsubscribe = window.mira.onTabsChanged((state) => {
      if ('changed' in state) {
        if (rows) apply(state.changed, active, true)
        else for (const row of state.changed) pending.set(row.id, row)
        return
      }
      pending.clear()
      apply(state.tabs, state.activeId, false)
      setPanelCollapsed(state.panelCollapsed)
      setChromeHidden(state.chromeHidden)
      setFolders(state.folders)
    })
    // A structural push wins over a late mount reply. During a chrome reload
    // page updates may arrive first, so replay them over the initial strip.
    void Promise.all([run('list-tabs'), run('list-tab-folders')]).then(([res, fres]) => {
      if (!alive || rows || !res.ok) return
      const initial = (res.tabs as TabInfo[]) ?? []
      apply(
        mergeRows(initial, [...pending.values()], true),
        (res.activeId as string | null) ?? null,
        false
      )
      pending.clear()
      setPanelCollapsed(Boolean(res.panelCollapsed))
      if (fres.ok) setFolders((fres.folders as TabFolder[]) ?? [])
    })
    return () => {
      alive = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    const load = async (): Promise<void> => {
      const res = await run('list-bookmarks')
      if (res.ok) setBookmarks((res.tree as BookmarkNode[]) ?? [])
    }
    void load()
    // Main pushes on every add / remove / move (from this window, the Cmd+D menu,
    // or another window — favorites are global), so the star stays live.
    return window.mira.onBookmarksChanged((state) => setBookmarks(state.tree))
  }, [])

  useEffect(() => {
    // Main toggles the palette (Cmd+K flips it, a pick/Esc closes it) and pushes
    // the new visibility here, plus the mode + seeded query when opening.
    return window.mira.onTogglePalette((state) => {
      setPaletteOpen(state.open)
      if (state.open) {
        setPaletteMode(state.mode)
        setPaletteQuery(state.query)
        // Main's push carries no caret. A URL-bar opening has already mounted the
        // palette with its caret (seeded once on mount), so clearing it here only
        // affects the next opening: Cmd+K then starts at the end.
        setPaletteCaret(null)
      }
    })
  }, [])

  // Dismiss the palette: optimistically hide it, then tell main to close so it
  // re-shows the web view (main owns the state, keeping the view in sync).
  const closePalette = useCallback((): void => {
    setPaletteOpen(false)
    void window.mira.command('toggle-palette', { open: false })
  }, [])

  useEffect(() => {
    // Main asks for the find bar (Cmd+F / find-open): show it, and bump the seq
    // so an already-open bar re-focuses its input.
    return window.mira.onFindOpen(() => {
      setFindOpen(true)
      setFindFocusSeq((n) => n + 1)
    })
  }, [])

  useEffect(() => {
    // Main toggles the media gallery (the shortcut / socket) and pushes the new
    // visibility here; it also hides/shows the web view to match.
    return window.mira.onMediaGallery((state) => setMediaGalleryOpen(state.open))
  }, [])

  // Close the gallery: optimistically hide it, then tell main (which restores the
  // web view). Main owns the state, keeping the view in sync.
  const closeMediaGallery = useCallback((): void => {
    setMediaGalleryOpen(false)
    void window.mira.command('close-media-gallery')
  }, [])

  // Close the find bar: hide it and end the search (clears the page highlights).
  const closeFindBar = useCallback((): void => {
    setFindOpen(false)
    void window.mira.command('find-stop', { action: 'clearSelection' })
  }, [])

  useEffect(() => {
    // Load any pane already open (survives a chrome reload) and then track pushes.
    const load = async (): Promise<void> => {
      const res = await run('get-skill-pane')
      if (res.ok && res.pane) setSkillPane(res.pane as SkillPaneState)
    }
    void load()
    // Main pushes the pane state as a skill runs (loading → done/error) and when
    // it closes; main also shrinks the web view to match, so we just render it.
    return window.mira.onSkillPane((state) => setSkillPane(state as SkillPaneState))
  }, [])

  // Close the pane: optimistically hide it, then tell main (which restores the web
  // view to full width). Main owns the state, keeping the view in sync.
  const closeSkillPane = useCallback((): void => {
    setSkillPane((prev) => ({ ...prev, open: false }))
    void window.mira.command('close-skill-pane')
  }, [])

  // Toggle the pane from the toolbar — always available, even with no result yet
  // (it then shows just the prompt box). Optimistic, then tell main (it owns the
  // state + the web-view width).
  const toggleSkillPane = useCallback((): void => {
    setSkillPane((prev) => ({ ...prev, open: !prev.open }))
    void window.mira.command('toggle-skill-pane')
  }, [])

  // Run a free prompt typed in the pane as the next chat turn. Optimistically
  // append the user turn and show loading; main pushes the real thread back
  // (loading with the turn, then the answer, or an error). `withScreenshot` (📷)
  // asks main to attach a picture of the current page to this turn.
  const runPrompt = useCallback((prompt: string, withScreenshot = false): void => {
    setSkillPane((prev) => ({
      ...prev,
      open: true,
      status: 'loading',
      title: prev.title || prompt,
      messages: [...prev.messages, { role: 'user', text: prompt }]
    }))
    void window.mira.command('run-prompt', { prompt, withScreenshot })
  }, [])

  // Clear the conversation (Clear chat button). Optimistically empty it, then tell
  // main (which owns the retained thread).
  const clearChat = useCallback((): void => {
    setSkillPane((prev) => ({ ...prev, status: 'idle', messages: [], error: undefined }))
    void window.mira.command('clear-chat')
  }, [])

  // Copy the latest answer to the clipboard (Copy button). Main owns the thread
  // and does the clipboard write, so the chrome just fires the command.
  const copyChat = useCallback((): void => {
    void window.mira.command('copy-chat')
  }, [])

  // Change a chat option (model / MCP). Optimistically reflect it, then persist —
  // main merges it into the llm config, so the next run-prompt uses the choice.
  const setChatOptions = useCallback((patch: { model?: string; loadMcp?: boolean }): void => {
    setChatOptionsState((prev) => ({ ...prev, ...patch }))
    void window.mira.command('set-chat-options', patch)
  }, [])

  // Widths live in CSS during a drag. Changes from the socket and other
  // windows follow the same authoritative settings as the native views.
  useEffect(() => {
    let alive = true
    let receivedWidths = false
    const applyWidths = (sidebarWidth: number, skillPaneWidth: number): void => {
      const style = document.documentElement.style
      style.setProperty('--sidebar-width', sidebarWidth + 'px')
      style.setProperty('--skill-pane-width', skillPaneWidth + 'px')
    }
    const unsubscribe = window.mira.onPanelWidths?.((widths) => {
      receivedWidths = true
      applyWidths(widths.sidebarWidth, widths.skillPaneWidth)
    })
    void (async () => {
      const res = await run('get-settings')
      if (!alive || !res.ok) return
      if (
        !receivedWidths &&
        typeof res.sidebarWidth === 'number' &&
        typeof res.skillPaneWidth === 'number'
      ) {
        applyWidths(res.sidebarWidth, res.skillPaneWidth)
      }
      setMagnifierEnabled(res.magnifierEnabled === true)
      // Seed the chat options bar from the persisted llm config.
      const llm = res.llm as { provider?: string; model?: string; loadMcp?: boolean } | undefined
      if (llm) {
        setChatOptionsState({
          provider: llm.provider ?? 'claude-cli',
          model: llm.model ?? '',
          loadMcp: llm.loadMcp === true
        })
      }
    })()
    return () => {
      alive = false
      unsubscribe?.()
    }
  }, [])

  useEffect(() => {
    // Main pushes this when a new tab opens (click or Cmd+T): show the new tab's
    // URL and select it all, so the user can type a destination right over it.
    return window.mira.onFocusAddressBar(() => {
      const active = activeUrlRef.current
      setUrl(active)
      const el = addressInputRef.current
      if (!el) return
      // Apply the value now so select() covers the whole url before React
      // re-renders, then select-all.
      el.value = active
      el.focus()
      el.select()
    })
  }, [])

  useRevealTab()

  useEffect(() => {
    // Main pushes this right after creating a folder from the "New Folder…" menu:
    // open that folder's name field, focused with its default name selected. Main
    // has already handed keyboard focus to the chrome, so the keystrokes land here.
    return window.mira.onEditTabFolder((folderId) => setEditingFolderId(folderId))
  }, [])

  const onSubmitUrl = (e: FormEvent): void => {
    e.preventDefault()
    // The chrome never navigates directly: it asks the command registry to.
    window.mira.command('navigate', { url })
  }

  // When the Settings tab is active, main hides every web view (the settings tab
  // has none), so the chrome renders <Settings/> in the body region that the
  // native layer would otherwise cover. The tab url carries the requested
  // sub-section (mira://settings/<section>, set by open-settings / the
  // chrome://extensions alias); undefined when none was asked.
  const activeTab = tabs.find((t) => t.id === activeId)
  const settingsActive = activeTab?.kind === 'settings'
  const settingsSection = settingsActive ? activeTab.url.split('/')[3] : undefined
  const activeLoading = activeTab?.loading === true
  const activeWaking = activeTab?.waking === true
  const activeUrl = activeTab?.url ?? ''
  const loaded = useMemo(() => tabs.reduce((n, t) => n + Number(t.loaded), 0), [tabs])
  const favorites = useMemo(() => bookmarkIndex(bookmarks), [bookmarks])
  const currentBookmark = favorites.get(activeUrl)

  const onToggleBookmark = (): void => {
    // Toggle the active page: un-star removes it, star adds it. add-bookmark with
    // no url defaults to the active tab (same as the Cmd+D menu).
    if (currentBookmark) window.mira.command('remove-bookmark', { id: currentBookmark.id })
    else window.mira.command('add-bookmark', {})
  }

  // Keep the command callbacks and sidebar subtree stable across toolbar edits.
  const sidebar = useMemo(
    () => (
      <Sidebar
        tabs={tabs}
        activeId={activeId}
        onSelect={(id) => window.mira.command('select-tab', { id })}
        onClose={(id) => window.mira.command('close-tab', { id })}
        onNew={() => window.mira.command('new-tab')}
        onMove={(id, toIndex) => window.mira.command('move-tab', { id, toIndex })}
        onContextMenu={(id) => window.mira.command('show-tab-menu', { tabId: id })}
        folders={folders}
        editingFolderId={editingFolderId}
        onEditFolderStart={(id) => setEditingFolderId(id)}
        onEditFolderEnd={() => setEditingFolderId(null)}
        onToggleFolder={(id) => window.mira.command('toggle-tab-folder', { id })}
        onRenameFolder={(id, title) => window.mira.command('rename-tab-folder', { id, title })}
        onRemoveFolder={(id) => window.mira.command('remove-tab-folder', { id })}
        onFolderContextMenu={(id) => window.mira.command('show-folder-menu', { folderId: id })}
        onMoveTabToFolder={(tabId, folderId) =>
          window.mira.command('move-tab-to-folder', { tabId, folderId })
        }
        onDetach={(tabId, x, y) => window.mira.command('detach-tab', { id: tabId, x, y })}
      />
    ),
    [tabs, activeId, folders, editingFolderId]
  )

  return (
    <div className="chrome">
      {/* Zen mode hides the whole top strip; the native view then fills its space
          (main gives the view y=0, full height). */}
      {!chromeHidden && (
        <div className="toolbar">
          <button
            type="button"
            className="nav-button"
            title={panelCollapsed ? 'Show tabs' : 'Hide tabs'}
            aria-label="Toggle tab panel"
            onClick={() => window.mira.command('toggle-tabs-panel')}
          >
            {panelCollapsed ? '◧' : '◨'}
          </button>
          <button
            type="button"
            className="nav-button"
            title="Back (⌘←) — hold for history"
            aria-label="Back"
            {...backButton}
          >
            ‹
          </button>
          <button
            type="button"
            className="nav-button"
            title="Forward — hold for history"
            aria-label="Forward"
            {...forwardButton}
          >
            ›
          </button>
          <button
            type="button"
            className="nav-button"
            title="Reload (⌘R)"
            aria-label="Reload"
            onClick={() => window.mira.command('reload')}
          >
            ⟳
          </button>
          <form className="address-form" onSubmit={onSubmitUrl}>
            {activeTab?.title && (
              <span className="address-title" title={activeTab.title}>
                {activeTab.title}
              </span>
            )}
            <input
              ref={addressInputRef}
              className="address-input"
              type="text"
              placeholder="Search or enter address"
              value={url}
              onChange={(e) => {
                // The URL bar is a launcher: the first keystroke opens the unified
                // palette in "address" mode, seeded with what was typed, and the
                // palette input takes over. Focus alone doesn't open it (a new tab
                // focuses the bar, and we don't want that to pop the palette).
                if (paletteOpen) return
                const v = e.target.value
                if (v === '') {
                  setUrl('')
                  return
                }
                // Open OPTIMISTICALLY in the renderer so the palette mounts this
                // render and its input grabs focus at once — waiting for main's
                // round-trip here would drop the keystrokes typed in between (the
                // classic "first char opens the overlay, the rest are lost" bug).
                setPaletteMode('address')
                setPaletteQuery(v)
                setPaletteCaret(e.target.selectionStart)
                setPaletteOpen(true)
                // Still tell main so it hides the active web view under the overlay.
                void window.mira.command('toggle-palette', {
                  open: true,
                  mode: 'address',
                  query: v
                })
              }}
              onFocus={(e) => {
                // Focusing the bar selects the whole address so lifting it costs
                // one Cmd+C. We do NOT copy on focus: that clobbered the clipboard
                // and broke the inverse case (clicking the bar to paste a url).
                e.target.select()
              }}
              onBlur={() => setUrl(activeUrlRef.current)}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
            />
          </form>
          {/* Page-zoom toggle: arms/disarms the Cmd+scroll optical magnifier.
            Off by default (the gesture fires too easily while scrolling with Cmd
            held); optimistic flip, main persists via magnifier-set-enabled. */}
          <button
            type="button"
            className={`nav-button magnifier-button${magnifierEnabled ? ' active' : ''}`}
            title={
              magnifierEnabled ? 'Disable page zoom (⌘+scroll)' : 'Enable page zoom (⌘+scroll)'
            }
            aria-label="Toggle page zoom"
            aria-pressed={magnifierEnabled}
            onClick={() => {
              const next = !magnifierEnabled
              setMagnifierEnabled(next)
              void window.mira.command('magnifier-set-enabled', { enabled: next })
            }}
          >
            <svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="6.8" cy="6.8" r="4.2" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M10 10 13.4 13.4"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              <path
                d="M5 6.8h3.6M6.8 5v3.6"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </svg>
          </button>
          {/* Reload spinner: spins while the active tab loads, in a fixed slot
            between the address bar and the right-side icons so it never reflows
            the toolbar. Held visible for a floor duration so a fast reload is
            still perceptible (features/loading). */}
          <ReloadSpinner loading={activeLoading} />
          {/* Find in page (Cmd+F). Mounted only while open so its query/tally state
            starts fresh each time; sits in the toolbar row, beside the address
            bar (an overlay over the page would be hidden by the native view). */}
          {findOpen && <FindBar focusSeq={findFocusSeq} onClose={closeFindBar} />}
          {/* Audio button: always shown, dimmed while nothing plays. Clicking pops
            a native menu with the audio history, the last tabs that emitted sound
            with how long ago (show-audio-menu); picking one focuses it. A native
            menu, not a CSS popover, so it is not clipped by the WebContentsView
            (main-native-gotchas #3). */}
          <button
            type="button"
            className={`nav-button audio-button${tabs.some((t) => t.audible) ? ' audio-button-playing' : ''}`}
            title="Recent tabs that played sound"
            aria-label="Recent tabs that played sound"
            onClick={() => window.mira.command('show-audio-menu')}
          >
            <svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 2.6 4.4 5.5H1.9v5h2.5L8 13.4z" fill="currentColor" />
              <path
                d="M10.6 6a2.6 2.6 0 0 1 0 4"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
              />
              <path
                d="M12.3 4.1a5 5 0 0 1 0 7.8"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <button
            type="button"
            className={`nav-button star-button${currentBookmark ? ' active' : ''}`}
            title={currentBookmark ? 'Remove from favorites' : 'Add to favorites (⌘D)'}
            aria-label="Toggle favorite"
            aria-pressed={currentBookmark ? true : false}
            disabled={!activeUrl || settingsActive}
            onClick={onToggleBookmark}
          >
            {currentBookmark ? '★' : '☆'}
          </button>
          {/* Extension action buttons (Dark Reader & co) — a lib custom element
            bound to THIS window's profile session (features/extensions). */}
          <ExtensionActions />
          {/* Always-present toggle for the AI panel: open it anytime to type a prompt
            or see the last result; click again to close. */}
          <button
            type="button"
            className={`nav-button${skillPane.open ? ' active' : ''}`}
            title="AI panel"
            aria-label="Toggle AI panel"
            aria-pressed={skillPane.open}
            onClick={toggleSkillPane}
          >
            ◪
          </button>
          {/* Explicit window-drag zone to the right of the URL bar. The toolbar is
            already a drag region, but the address field (flex) eats all the free
            space, leaving nothing to grab — Kova's model, where empty tab-bar space
            initiates a window drag (window.rs performWindowDragWithEvent). Shows the
            app name + version; a small fixed handle, not a stretching zone. */}
          <div className="toolbar-drag" aria-hidden="true">
            Mira <span className="toolbar-drag-version">{__APP_VERSION__}</span>
          </div>
        </div>
      )}
      <div className="body">
        {!panelCollapsed && sidebar}
        {/* A web tab's WebContentsView (a native layer) covers the rest of the
            body. The Settings tab has no view, so main hides all views and we
            render the Settings panel here instead. */}
        {settingsActive && (
          <div className="settings-host">
            <Settings section={settingsSection} />
          </div>
        )}
        {activeWaking && !settingsActive && <WakingSpinner />}
      </div>
      {!chromeHidden && (
        <StatusBar activeId={activeId} url={activeUrl} loaded={loaded} total={tabs.length} />
      )}
      {/* Mounted only while open, so its search/selection state starts fresh each
          time. Main has hidden the web view, so this overlay is visible. `mode`
          decides the default target of a page pick (current tab in address mode,
          new tab in launcher mode); `initialQuery` seeds the input. */}
      {paletteOpen && (
        <CommandPalette
          onClose={closePalette}
          mode={paletteMode}
          initialQuery={paletteQuery}
          initialCaretPos={paletteCaret}
        />
      )}
      {/* The fullscreen media gallery. Main has hidden the web view, so this
          overlay is visible over the page area. */}
      {mediaGalleryOpen && <MediaGallery onClose={closeMediaGallery} />}
      {/* The right-side skill pane. Main shrinks the web view by its width while
          open (profiles.ts layout), so it sits beside the page rather than over it. */}
      {skillPane.open && skillPane.terminal && <TerminalPane onClose={closeSkillPane} />}
      {skillPane.open && !skillPane.terminal && (
        <SkillPane
          state={skillPane}
          onClose={closeSkillPane}
          onPrompt={runPrompt}
          onClear={clearChat}
          onCopy={copyChat}
          options={chatOptions}
          onOptions={setChatOptions}
        />
      )}
      {/* Drag handles at each panel's inner edge. Live-resize the CSS var and, per
          frame, tell main to reflow the web view; the final width persists on release. */}
      {!panelCollapsed && (
        <ResizeHandle
          className="resize-handle-sidebar"
          variable="--sidebar-width"
          command="set-sidebar-width"
          min={SIDEBAR_MIN}
          max={SIDEBAR_MAX}
          invert={false}
        />
      )}
      {skillPane.open && (
        <ResizeHandle
          className="resize-handle-pane"
          variable="--skill-pane-width"
          command="set-skill-pane-width"
          min={PANE_MIN}
          max={PANE_MAX}
          invert={true}
        />
      )}
    </div>
  )
}

export default App
