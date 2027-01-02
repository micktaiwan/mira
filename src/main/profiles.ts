// Profiles = separate browser windows, Chrome style. Each profile is its own
// window with its own persistent session partition (its own cookie jar), so you
// can be logged into the same site as different identities. Opening a profile
// that is already open just focuses its window (one window per profile).
//
// A profile has a STABLE id (owns the cookies) and a renamable LABEL — see
// profile-store.ts for that pure model. This file is the Electron-backed part:
// it owns window creation, layout, the id<->window mapping, and persistence of
// the profile list. It is thin and native (not unit-tested); the testable logic
// lives in the command registry and profile-store, reached only through the
// CommandContext built by contextForChrome / contextForFocused.

import { randomUUID } from 'crypto'
import type { FocusFeed, TabFocus } from './focus-feed'
import {
  shouldFocusPageOnTabSelect,
  shouldRestorePageFocus,
  type FocusTarget
} from './focus-restore'
import { existsSync, rmSync, statSync } from 'node:fs'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import {
  app,
  BrowserWindow,
  Menu,
  MenuItem,
  WebContentsView,
  clipboard,
  contentTracing,
  dialog,
  screen,
  session,
  shell,
  webContents as allWebContents,
  type DownloadItem,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents
} from 'electron'
import { CHROME_PARTITION } from './chrome-session'
import { changeWindowFullScreen, changeWindowMaximized } from './window-state'
import {
  captureWhenPainted,
  assertLaidOut,
  clampCaptureSize,
  pngDimensions,
  resolveScreenshotPath,
  type ScreenshotRequest,
  type ScreenshotResult
} from './screenshot'
import type { ExtensionsService } from './extensions'
import type {
  BookmarkNode,
  CommandContext,
  FindStopAction,
  MemoryUsage,
  PaletteMode,
  PanelSnapshot,
  RevealPlan,
  ProfileInfo,
  SkillPaneState,
  TabInfo,
  TabMemoryReport,
  AudioHistoryEntry,
  RawFrame,
  RawTab
} from './commands'
import {
  closedSkillPane,
  formatMemory,
  nextZen,
  planReveal,
  topIndexOf,
  planFileIntoFolder,
  buildTabMemoryReport,
  TracingSession,
  parseTraceParams
} from './commands'
import { PageConsoleStore, attachedSessionId, draftFromCdpMessage } from './page-console'
import { isAbortedLoad, isExpectedExit, processGoneLine, subframeFailureLine } from './frame-trace'
import { MediaBuffer, captureStats, fileNameFor, mergeMedia } from './media-capture'
import { MEDIA_COLLECT_SOURCE, nearestVideoPermalinkSource, parseDomMedia } from './media-collect'
import { audioAnalysisSource, type AudioAnalysis } from './audio-analysis'
import { ytdlpDownload } from './ytdlp'
import {
  DownloadTracker,
  completionMessage,
  numberedFilename,
  type DownloadState
} from './downloads'
import { homePageUrl, isMiraHomeUrl, type HomeStats } from './home-doc'
import { errorPageUrl, failedEntryIndexToDrop, isMiraErrorUrl, isRetryUrl } from './error-doc'
import {
  downloadPageUrl,
  isMiraDownloadUrl,
  parseDownloadActionUrl,
  type DownloadPageInfo
} from './download-doc'
import {
  installSheetReturnFix,
  observeActivations,
  setActivationSuppressed
} from './mac-activation'
import { formatActivationEntry } from './activation-trace'
import { lastCommand } from './command-log'
import { formatVersion, type Outcome, type UpdateChecker } from './update-check'
import { createUpdateChecker, presentInDialog, startUpdateSchedule } from './update-service'
import { answersInDialog } from './update-dialog'
import { shouldSuppressActivation, type NavKind } from './activation-policy'
import { mayForeground, type CommandOrigin } from './foreground-policy'
import { lastTabClosesWindow } from './last-tab-close'
import { isLiveContents } from './live-contents'
import { type LlmConfig, type ChatMessage, type PageContext } from './llm'
import { LlmRunner } from './llm-runner'
import {
  kovaAvailable,
  kovaPaneNew,
  kovaPaneShow,
  kovaPaneFocus,
  kovaPaneIsFocused,
  kovaPanePaste,
  kovaPaneFree,
  kovaShutdown,
  setKovaExitHandler
} from './mac-kova'
import {
  terminalModeOn,
  terminalShown,
  terminalText,
  buildClaudeLaunch,
  type TerminalRect
} from './kova-pane'
import { type BookmarkTree } from './bookmark-store'
import { BookmarksController } from './bookmarks-controller'
import {
  type Profile,
  DEFAULT_PROFILE_ID,
  partitionForId,
  addProfile,
  renameProfile,
  removeProfile,
  assertProfileDeletable,
  profileOrigin,
  type ProfileOrigin,
  setProfileColor as setProfileColorPure,
  setProfileTheme as setProfileThemePure,
  setProfileTerminalCwd as setProfileTerminalCwdPure,
  setProfileProxy as setProfileProxyPure,
  setProfileAgentAccess as setProfileAgentAccessPure,
  findById,
  nextProfileLabel
} from './profile-store'
import { parseTerminalCwdInput, resolveTerminalCwd } from './terminal-cwd'
import {
  DEFAULT_WEBRTC_POLICY,
  PROXIED_WEBRTC_POLICY,
  ProxyController,
  blockedPageUrl,
  chromeSafeImageUrl,
  isBlockedPageUrl,
  parseProxyInput,
  profileWantsProxy,
  isWebStoreUrl,
  blockedPageIntendedUrl,
  sessionTargetFor,
  ytdlpProxyFor
} from './profile-proxy'
import {
  blockedPageMirror,
  faviconForChrome as faviconForChromeWired,
  replaceSessionPages,
  wireWebStoreGuard,
  type GuardedContents
} from './proxy-wiring'
import type { ProfileProxyReport } from './commands'
import {
  type Theme,
  type ThemeInput,
  createTheme as createThemePure,
  updateTheme as updateThemePure,
  deleteTheme as deleteThemePure,
  customThemes,
  findTheme,
  resolveProfileTheme
} from './theme-store'
import { CardService } from './card-service'
import type { FragmentSource } from './card-capture-service'
import { LoginService } from './login-service'
import { FormMemoryService } from './form-memory-service'
import { vaultPlan, needsUnlock, noncePartitionDir } from './vault'
import { computeDiskUsage } from './disk-usage'
import { windowTitle } from './window-title'
import * as vaultService from './vault-service'
import {
  type TabState,
  type TabMeta,
  emptyTabState,
  addTab,
  addTabAtHead,
  addTabAfter,
  addTabAfterInactive,
  addTabInactive,
  selectTab as selectTabPure,
  stampActiveTab,
  closeTab as closeTabPure,
  moveTab as moveTabPure,
  pinTab as pinTabPure,
  unpinTab as unpinTabPure,
  setKeepAwake as setKeepAwakePure,
  closeActiveDecision,
  nextLoadedTab,
  tabsToSleep,
  updateTab
} from './tab-store'
import { tidyTabOrder } from './tab-tidy'
import {
  type MruHistory,
  emptyMru,
  mruRecord,
  mruStep,
  mruPrune
} from './tab-mru'
import type { CloseFocus } from './tab-mru'
import { focusAfterClose } from './close-focus'
import { followsExtensionSelect, needsActiveTabResync } from './extension-select'
import {
  type PersistedSessions,
  type PersistedWindow,
  type PersistedBounds,
  toPersisted,
  boundsOnScreen
} from './session-store'
import { type HistoryEntry } from './history-store'
import { registrableDomain, hostMatchesDomain } from './domain'
import { type PermissionGrant } from './permission-store'
import { ProfileData } from './profile-data'
import {
  OPEN_EXTERNAL_SCHEMES,
  decidePermission,
  schemeOf,
  shouldGrantPermission
} from './permissions'
import { externalSchemeDialogFor } from './external-scheme-dialog'
import { SchemePrompts } from './external-scheme-prompts'
import { ensureTooltip, showTooltip, hideTooltip, destroyTooltip } from './tooltip-controller'
import { ensureToast, showToast, destroyToast } from './toast-controller'
import {
  HEAVY_TAB_SAMPLE_MS,
  heavyTabMessage,
  sameHeavyBadges,
  updateHeavyTabs
} from './heavy-tabs'
import { sampleFootprint } from './footprint'
import {
  AUTO_SLEEP_SWEEP_MS,
  PAGE_TEXT_PROBE,
  autoSleepCandidates,
  isTypingInput,
  keepForText
} from './auto-sleep'
import type { AutoSleepReport, AutoSleepTab, ExternalSchemes } from './commands'
import { buildPageMenu, imageUnderPointSource, needsImageProbe } from './page-menu'
import { buildTabMenu, type TabMenuItem } from './tab-menu'
import { formatTabCloseLog, type TabCloseReason } from './tab-close-log'
import { buildAudioMenu, type AudioMenuItem } from './audio-menu'
import { buildNavHistoryMenu, type NavDirection } from './nav-history-menu'
import { buildFolderMenu, type FolderMenuItem } from './folder-menu'
import {
  addFolder as addFolderPure,
  renameFolder as renameFolderPure,
  setFolderCollapsed as setFolderCollapsedPure,
  setFolderColor as setFolderColorPure,
  removeFolder as removeFolderPure,
  setTabFolder as setTabFolderPure,
  clearFolderMembership,
  pruneFolderMembership,
  nextNavigableTabId,
  hasFolder,
  type TabFolders
} from './tab-folder-store'
import { dockRight } from './devtools-layout'
import {
  decideWindowOpen,
  decideExtensionWindowOpen,
  type WindowOpenDetails,
  type PostLoad
} from './window-open'
import { armFreezeProbe, runFreezeProbe, type ProbeDebugger } from './freeze-probe'
import { wireFreezeWatchdog } from './freeze-watchdog'
import { installHoverReporter, reduceHover, hoverText, EMPTY_HOVER, type HoverEvent } from './hover'
import { evalInWebContents } from './cdp-eval'
import {
  answerFileChooser,
  frameScope,
  listFrames,
  setFilesOnInput,
  trackFrames
} from './frame-cdp'
import type { AgentScope } from './agent-access'
import { fileInputExpression, type FrameSpec } from './frame-target'
import { keyToDispatchEvents, type CdpModifier } from './input-keys'
import { withMenuShortcutsIgnored } from './input-menu'
import {
  DEFAULT_TARGET_MS,
  clickTargetScript,
  dragDispatchEvents,
  hoverDispatchEvents,
  interpretClickTarget,
  mouseDispatchEvents,
  resolveTarget,
  type ParsedClick,
  type ScrollMode
} from './input-mouse'
import { refTargetScript } from './page-snapshot/page-snapshot'
import { pollUntil, waitProbeScript, waitTimeoutMessage } from './wait'
import {
  type MagnifierState,
  NO_MAGNIFIER,
  isMagnified,
  applyMagnifierJs,
  CLEAR_MAGNIFIER_JS,
  MAG_BINDING,
  MAGNIFIER_SHIM,
  MAGNIFIER_FLASH,
  magnifierFrameJs,
  setShimFlags
} from './magnifier'
import {
  enterFullScreen,
  panelChanged,
  exitFullScreen,
  shouldLeaveWindowFullScreen,
  type FullScreenEpisode
} from './html-fullscreen'
import { decideLocationAction, locationSettingsUrl } from './geolocation'
import {
  MediaDevicePickerService,
  pickerSkipsFor,
  type PickerSkipStore
} from './media-device-picker-service'
import {
  windowSpaceLocation,
  resolveTargetSpaceId,
  parseWindowNumber,
  userSpaceIds,
  type SpaceLocation
} from './spaces'
import {
  spacesLayout,
  windowSpaces,
  moveWindowToSpace,
  onScreenWindows,
  orderWindowBelow
} from './mac-spaces'
import { belowAnchor } from './window-order'
import {
  armDeliveryScript,
  deliveryVerdict,
  droppedInputMessage,
  readDeliveryScript,
  DELIVERY_READ_INTERVAL_MS,
  DELIVERY_READ_TRIES,
  type InputKind
} from './input-delivery'
import { SessionWindowRegistry, firstUserWindow, sessionWindowProfile } from './session-windows'
import { TabUpdates } from './tab-updates'
import { SidebarRows } from './sidebar-rows'
import { applyPageSleep, CoveredSleep } from './covered-sleep'
import { inputReadiness, underlaysSurvive, viewShown } from './input-underlay'
import { locationAuthStatus, requestLocationAuthorization } from './mac-location'
import { extractionScript, type SkillSource } from './skills'
import { allowQuitNow, noteQuitOrigin, suppressQuitPrompt } from './quit'
import { closeKeyRepeatGuard, isRepeatedCloseKey } from './close-key-repeat'
import {
  type AppSettings,
  withHomeUrl,
  withLlm,
  withSidebarWidth,
  withSkillPaneWidth,
  withMagnifierEnabled,
  withAutoSleep,
  withExternalScheme,
  withoutExternalScheme,
  type AutoSleepSettings
} from './settings-store'

/** Sentinel URL of the internal Settings tab (like chrome://settings). It never
 * loads in a WebContentsView — the chrome renders the Settings panel — but the
 * value shows in the address bar and travels to socket/MCP consumers. */
const SETTINGS_URL = 'mira://settings'

/** JS driven inside the DevTools frontend (a devtools:// page) to jump straight
 * to the Cookies view of the Application panel. It runs in the frontend's own
 * world, so it imports the bundled DevTools modules and pokes their singletons —
 * internals that Chromium reshuffles between versions. Hence it is defensive:
 * it retries while the modules finish loading, and every failure is swallowed so
 * a version bump degrades to "DevTools open on the default panel", never a throw.
 * Selects the first site's cookies node when there is one, else the Cookies root. */
const REVEAL_COOKIES_SCRIPT = `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  for (let i = 0; i < 50; i++) {
    try {
      const UI = await import('./ui/legacy/legacy.js')
      const app = await import('./panels/application/application.js')
      await UI.ViewManager.ViewManager.instance().showView('resources')
      const panel = app.ResourcesPanel.ResourcesPanel.instance()
      const cookies = panel.sidebar.cookieListTreeElement
      cookies.expand()
      const first = cookies.firstChild()
      ;(first || cookies).revealAndSelect()
      return true
    } catch (e) {
      await wait(100)
    }
  }
  return false
})()`

/** Whether closing a window should quit the whole app: true only when it is the
 * app's LAST open window and the close is user-driven. `remainingWindows` is how
 * many stay open AFTER this one goes (0 = it was the last). We skip the quit when
 * the app is already quitting (before-quit drives its own shutdown) or a bulk
 * vault lock is closing windows programmatically (lockAllVaults, not a real close).
 * Closing the last profile's last window then quits Mira, instead of leaving it
 * running window-less on macOS. */
export function shouldQuitAfterWindowClose(opts: {
  remainingWindows: number
  quitting: boolean
  lockingAll: boolean
  scriptClosing: boolean
}): boolean {
  return opts.remainingWindows === 0 && !opts.quitting && !opts.lockingAll && !opts.scriptClosing
}

/** The scheme+host of a URL (e.g. "https://www.google.com") for the permission
 * grant log, or the raw string if it can't be parsed. Keeps one row per site
 * instead of one per full path. */
function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return url
  }
}

/** A tab that was closed, kept so Cmd+Shift+T can bring it back where it was.
 * Captured at close time (the live view is already gone by then). */
interface ClosedTab {
  url: string
  title: string
  favicon: string | null
  pinned: boolean
  keepAwake: boolean
  /** The tab's index in the strip when it was closed, to restore its position. */
  index: number
}

/** How many closed tabs a window remembers for reopen (Cmd+Shift+T). A small,
 * per-window stack — most-recently-closed reopens first, like every browser. */
const CLOSED_TAB_STACK_LIMIT = 25

/** A live window for one profile. It holds its own tab strip: the metadata list
 * (`state`, from tab-store) plus the native WebContentsView per tab (`views`,
 * keyed by tab id). Only the active tab's view is visible; the panel-collapsed
 * flag shifts where the active view sits. Tabs are per-window (CLAUDE.md). */
/** A filename not already taken in `dir` nor in `used` (this download batch):
 * appends " (1)", " (2)", … before the extension until free — Chrome-style. */
function uniqueFileName(name: string, dir: string, used: Set<string>): string {
  const taken = (n: string): boolean => used.has(n) || existsSync(join(dir, n))
  if (!taken(name)) return name
  const ext = extname(name)
  const stem = ext ? name.slice(0, -ext.length) : name
  for (let i = 1; i < 10_000; i++) {
    const candidate = `${stem} (${i})${ext}`
    if (!taken(candidate)) return candidate
  }
  return name
}

/** Whether `path` is an existing directory (the terminal folder check). */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

interface ProfileWindow {
  window: BrowserWindow
  /** The profile this window belongs to. A profile can own SEVERAL windows at once
   * (a tab torn off into its own window), so this is NOT unique across windows —
   * `windowId` is. Most per-profile state (session partition, history, favorites)
   * keys off this. */
  id: string
  /** Stable, unique id for THIS window (a profile may have several). The key into
   * `openById` and the correlation to the persisted PersistedWindow.windowId, so a
   * multi-window profile updates the right saved entry. Minted at create, reused
   * from the saved entry on a restore so the correlation survives restarts. */
  windowId: string
  /** Resolves once this window's tabs have been restored (or its first/detached
   * tab attached) — i.e. once `restored` flips true. Lets an async caller (the
   * detach path creating a fresh window) await readiness before driving it. */
  ready: Promise<void>
  views: Map<string, WebContentsView>
  /** Docked DevTools host view per tab, keyed by tab id — a DevTools inspector is
   * bound to ONE tab's webContents, so each tab owns its own (Chrome-like: every
   * tab keeps its inspector independently). Keys are a subset of `views` (only a
   * materialized tab can have DevTools). layout() splits the active tab's area
   * between its page and this view; inactive tabs' DevTools are hidden, not torn
   * down. Populated by toggleActiveDevTools, cleaned up on discard / close. */
  devtools: Map<string, WebContentsView>
  state: TabState
  panelCollapsed: boolean
  /** Tab folders (metadata: title, collapsed, order) for this window. Membership
   * is on each tab (TabMeta.folderId). Persisted with the session. */
  folders: TabFolders
  /** Zen (focus) mode: while true, layout() hides the toolbar + status bar (the
   * active view fills the whole window height) and both side panels are collapsed.
   * Set only through toggleZenIn. */
  chromeHidden: boolean
  /** The pre-zen panel state, snapshotted on entering zen so exit restores the
   * sidebar / AI pane to exactly what they were. null while not in zen. */
  zenSnapshot: PanelSnapshot | null
  /** Id of this window's internal Settings tab, or null when none is open. The
   * settings tab is a strip entry with NO WebContentsView (chrome-rendered), so
   * "which tab is settings" lives here natively — like `loaded` — not in the pure
   * tab metadata. Singleton per window; reset to null when that tab is closed. */
  settingsTabId: string | null
  /** Pinned tab armed by a first Cmd+W (see closeActiveDecision in tab-store):
   * a second consecutive Cmd+W on the same tab closes it. Reset whenever the
   * active tab changes, so only truly back-to-back presses close. */
  closeArmedId: string | null
  /** Background tabs whose view is shown UNDER the active one so scripted input
   * reaches them without selecting them (input-underlay.ts). A tab leaves the
   * set when it becomes active (layout), and the whole set is dropped once the
   * user selects another tab (underlayActiveId). */
  inputUnderlay: Set<string>
  /** The active tab the underlays were made under. When the active tab changes,
   * layout drops every underlay (underlaysSurvive). */
  underlayActiveId: string | null
  /** Stops this window's pages from painting while nothing of it can be seen. */
  coverSleep: CoveredSleep
  /** Which surface of this window last held the keyboard: its chrome (address
   * bar, palette, settings) or the active tab's page. Fed by the 'focus' event of
   * each webContents, and re-applied when the window itself is focused — Electron
   * hands a re-focused window's keyboard to the chrome regardless of what the user
   * was typing in before switching apps (see focus-restore.ts). */
  focusTarget: FocusTarget
  /** Most-recently-closed tabs of THIS window, newest last (a stack). Cmd+Shift+T
   * (reopen-closed-tab) pops the top. In-memory only — cleared when the window
   * closes, like a browser session's reopen history. */
  closedTabs: ClosedTab[]
  /** Recently-viewed-tabs history for THIS window: the order tabs were activated,
   * walked by Cmd+Alt+Left / Cmd+Alt+Right (stepMruIn) like a browser's page
   * back/forward but between tabs. Deduplicated, per-window, in-memory only (a
   * focus history has no reason to survive a restart). Recorded on every active-tab
   * change (notifyExtensionsActiveTab), pruned when a tab leaves the window. */
  mru: MruHistory
  /** Tab ids of the tabs that were awake, not
   * asleep, when Mira last quit — read from each PersistedTab.loaded. Populated
   * once by restoreSession; `wake-all-tabs` (Cmd+Shift+A) materializes exactly
   * these. Empty for a window opened fresh (never restored). */
  restoredLoadedIds: Set<string>
  /** True while the Cmd+K command palette overlay is open. The active web view is
   * hidden meanwhile so the chrome overlay is visible (a WebContentsView composites
   * ABOVE the chrome DOM — the native pitfalls in .claude/rules/main-native-gotchas.md). layout() reads this. */
  paletteOpen: boolean
  /** True while the fullscreen media gallery overlay is open. Like the palette it
   * hides the active web view so the chrome overlay is visible (pitfall #3);
   * layout() reads this. */
  mediaGalleryOpen: boolean
  /** Per-tab continuous network-media buffer (metadata only — never bodies),
   * keyed by tab id. Fed by CDP Network.responseReceived from materializeTab; the
   * media gallery merges it with the live DOM harvest. Dropped on tab teardown. */
  media: Map<string, MediaBuffer>
  /** The right-side skill pane (an AI summary). Unlike the palette it does not hide
   * the web view — layout() shrinks the view's WIDTH by skillPaneWidth while it is
   * open, so the pane sits beside the page (no pitfall #3). Closed by default. */
  skillPane: SkillPaneState
  /** The embedded Kova terminal of this window's skill pane (terminal mode,
   * kova-pane.ts): its pane id while a claude session lives, else null. Created
   * on the first open, kept while the pane is merely closed (the session goes
   * on), freed with the window or when claude exits. */
  kovaPaneId: number | null
  /** Where the chrome measured the terminal's area (set-terminal-rect), null
   * until measured or once the chrome unmounted it. */
  kovaRect: TerminalRect | null
  /** Give the terminal keyboard focus as soon as it is shown (set on open). */
  kovaFocusPending: boolean
  /** Remembered find-in-page text (Cmd+F): the query of the current search on
   * this window, so find-next / find-previous can step it without the chrome
   * resending the text. '' = no active search; cleared by stopFindInPage. */
  findText: string
  tabUpdates: TabUpdates
  sidebarRows: SidebarRows
  /** Resize-layout throttle (see scheduleLayout): true while inside a ~1-frame
   * window during which further resize events are coalesced. */
  layoutThrottled: boolean
  /** A resize arrived while throttled — run one trailing layout when it lifts. */
  layoutPending: boolean
  /** Transparent, non-focusable child window that draws the floating status-bar
   * tooltip ABOVE the tab's WebContentsView (a plain DOM bubble would be hidden
   * behind that native layer, the native pitfalls in .claude/rules/main-native-gotchas.md). Pre-warmed in
   * create(); null once destroyed. */
  tooltip: BrowserWindow | null
  /** Resolves once the tooltip window's document has loaded, so measuring the
   * bubble via executeJavaScript is safe. */
  tooltipReady: Promise<void>
  /** Bumped on every show/hide so a slow async measure from a stale hover can
   * detect it lost the race and bail instead of flashing an old bubble. */
  tooltipSeq: number
  /** Transparent, non-focusable child window that draws the transient toast pill
   * ABOVE the tab's WebContentsView (same native-layer reason as the tooltip).
   * Pre-warmed in create(); null once destroyed. */
  toast: BrowserWindow | null
  /** Resolves once the toast window's document has loaded. */
  toastReady: Promise<void>
  /** Bumped on every show so a stale async render / auto-hide timer can bail. */
  toastSeq: number
  /** Pending auto-hide timer for the current toast, or null when none is showing. */
  toastTimer: ReturnType<typeof setTimeout> | null
  /** Live HTML fullscreen episode (a video fullscreened inside the active tab's
   * page), or null. While set, both side panels are hidden and layout() gives the
   * fullscreen tab the WHOLE window (Chromium only fills the view's own bounds —
   * pitfall #1 territory). Panels are put back on exit; a panel toggled DURING the
   * episode keeps its new state instead (see html-fullscreen.ts). */
  htmlFullScreen: FullScreenEpisode | null
  /** True once the window's saved tabs have been restored (or its first tab
   * opened). Until then the live tab state is EMPTY — restore is async, gated on
   * the extension load — so a saveSession fired by an early window event (the
   * setBounds resize, first focus, an early close) must not snapshot it: that
   * would overwrite the persisted strip with nothing. See saveSession. */
  restored: boolean
}

export interface ProfileManagerDeps {
  toolbarHeight: number
  /** Height of the status bar at the bottom of the chrome; the active view is
   * shrunk by this so the bar stays visible under the native layer. Must match
   * --statusbar-height in the renderer CSS. */
  statusBarHeight: number
  /** Width of the left tab panel when shown; the active view sits to its right.
   * Must match --sidebar-width in the renderer CSS. */
  sidebarWidth: number
  /** Width of the right skill pane when open; the active view is shrunk by it so
   * the pane sits beside the page. Must match --skill-pane-width in the CSS. */
  skillPaneWidth: number
  homeUrl: string
  /** The persisted LLM engine config at startup (provider + optional key/model),
   * so skills use the chosen engine from the first run. */
  initialLlm: LlmConfig
  /** Whether the Cmd+scroll page-zoom gesture is armed at startup (persisted
   * setting, off by default — see settings-store.ts). */
  magnifierEnabled: boolean
  /** Auto-sleep settings at startup (persisted, see settings-store.ts). */
  autoSleep: AutoSleepSettings
  /** URL schemes the user allowed, at startup (persisted, see settings-store.ts). */
  externalSchemes: string[]
  preloadPath: string
  icon?: string
  /** The app's userData directory. Vault paths (the per-profile encrypted image and
   * the live dirs it protects) are computed under it — see vault.ts. */
  userDataDir: string
  /** The persisted profile list at startup (default profile guaranteed first). */
  initialProfiles: Profile[]
  /** Persist the full profile list whenever it changes (create / rename). */
  persist: (profiles: Profile[]) => void
  /** The full theme list at startup (built-ins + persisted custom themes). */
  initialThemes: Theme[]
  /** Persist the CUSTOM themes whenever they change (create / update / delete). */
  persistThemes: (themes: Theme[]) => void
  /** The persisted window sessions at startup (tabs to restore per profile). */
  initialSessions: PersistedSessions
  /** Persist every profile's window state (tabs, active tab, panel) on change,
   * so a restart reopens exactly where the user left off. */
  persistSessions: (sessions: PersistedSessions) => void
  /** Load a profile's persisted favorites tree (per profile — one file per id).
   * Bad/missing file degrades to no favorites. */
  loadProfileBookmarks: (id: string) => BookmarkTree
  /** Persist a profile's full favorites tree whenever it changes. */
  persistProfileBookmarks: (id: string, bookmarks: BookmarkTree) => void
  /** Called when the FOCUSED profile's favorites change, so the native Bookmarks
   * menu (which renders the focused profile's tree) can be rebuilt. Separate from
   * onChange (profiles). */
  onBookmarksChange?: () => void
  /** Load a profile's persisted browsing history (per profile — one file per id,
   * so history never leaks across profiles). Bad/missing file degrades to empty. */
  loadProfileHistory: (id: string) => HistoryEntry[]
  /** Persist a profile's full history list (debounced per profile by ProfileData). */
  persistProfileHistory: (id: string, history: HistoryEntry[]) => void
  /** Load a profile's persisted web-permission grant log (per profile). */
  loadProfilePermissions: (id: string) => PermissionGrant[]
  /** Persist a profile's full grant log (debounced per profile by ProfileData). */
  persistProfilePermissions: (id: string, permissions: PermissionGrant[]) => void
  /** Persist the app settings whenever they change (e.g. the home URL). The live
   * copy is held in the manager and seeded from `homeUrl` above. */
  persistSettings: (settings: AppSettings) => void
  /** Load the chrome (React) into a freshly created window for `profile`. Kept
   * as a callback so the electron-vite dev/prod URL logic stays in index.ts. */
  loadRenderer: (
    window: BrowserWindow,
    profile: Profile,
    partition: string | undefined,
    theme: Theme
  ) => void
  /** App-wide memory footprint (all Electron processes). Owned by index.ts,
   * which has `app`; exposed on the context so `get-status` stays pilotable. */
  getMemoryUsage: () => MemoryUsage
  /** Per-process resident memory: one entry per Electron process (main, GPU, each
   * tab renderer), keyed by OS pid. Owned by index.ts (which has `app`). Used by
   * listTabMemory to attribute a working set to each loaded tab via its view's
   * pid. `bytes` is the working set in bytes (getAppMetrics reports KB). */
  getProcessMemory: () => Array<{ pid: number; bytes: number }>
  /** Chrome-extensions support: one extension system per profile session (D2,
   * extensions-plan.md). Owned by index.ts (which persists the sideload
   * registry); the manager wires it to windows/tabs and the command context. */
  extensions: ExtensionsService
  /** Called when the set of profiles, their labels, or the focused one changes,
   * so the app menu can be rebuilt. */
  onChange?: () => void
  /** Push channel for "which tab is the user looking at", consumed by socket
   * subscribers (see focus-feed.ts). Owned by index.ts, which also hands it to
   * the control socket. Absent in tests and in any build with no socket. */
  focusFeed?: FocusFeed
  /** Run a registry command targeting the window that owns `wc`. Used by the
   * page right-click menu so its Mira actions (back / forward / reload / open in
   * new tab) route through the same registry bus as every other surface. Owned by
   * index.ts, which holds the registry. */
  runCommand?: (wc: WebContents, name: string, params?: unknown) => void
}

/** Longest a woken tab stays hidden behind the chrome spinner (trackWaking). */
const WAKING_MAX_MS = 10_000

export class ProfileManager {
  /** How long to coalesce disk writes / strip pushes / resize layouts. Page
   * events (title, favicon, in-page navigation) fire in bursts; batching them
   * turns a storm of work per event into one write / push / layout per window. */
  private static readonly SAVE_DEBOUNCE_MS = 500
  private static readonly PUSH_DEBOUNCE_MS = 120
  private static readonly LAYOUT_THROTTLE_MS = 16

  /** Every known profile (open or not). Mirrors profiles.json. */
  private profiles: Profile[]
  /** Every theme (built-ins + custom). Mirrors themes.json (custom part). */
  private themes: Theme[]
  /** Every profile's last window state (open or not). Mirrors sessions.json;
   * a closed profile keeps its saved tabs until it is reopened. */
  private sessions: PersistedSessions
  /** Each profile's favorites tree + its mutations (bookmarks-controller.ts). ONE
   * BookmarksController PER PROFILE id, created lazily by bookmarksFor(): a
   * profile's favorites live in its own file and never leak into another's. */
  private readonly bookmarksById = new Map<string, BookmarksController>()
  /** Live app settings (home URL, …). Mirrors settings.json; seeded from
   * deps.homeUrl and updated in place by set-home-url. */
  private appSettings: AppSettings
  /** Set while stepMruIn is driving a Cmd+Alt+Left/Right cursor move: the tab
   * switch it triggers must NOT be recorded as a fresh MRU visit (that would
   * corrupt the very history we're walking). Read by recordMruVisit. */
  private mruSuppressRecord = false
  /** The webContents materializeTab is handing to the extensions library right
   * now, else null. The library declares every tab it is given active, so the
   * select hook reads this to tell that reflex from a real request
   * (extension-select.ts). */
  private extensionAddingWc: WebContents | null = null
  /** Debounce for persisting settings during a panel resize drag: many width
   * updates per second update the layout live, but only settle to disk once idle. */
  private settingsSaveTimer: ReturnType<typeof setTimeout> | null = null
  /** Open window of time during which we swallow Chromium's programmatic app
   * activation, armed around a background navigation commit (see
   * suppressActivationBriefly / wireView). App-global — a single timer, since the
   * activation it guards against is an app-level foreground jump. */
  private activationSuppressTimer: ReturnType<typeof setTimeout> | null = null
  /** Each profile's browsing trails — history + web-permission grants — with their
   * debounced writes (profile-data.ts). ONE ProfileData PER PROFILE id, created
   * lazily by dataFor(): a profile's history/permissions live in its own files and
   * never leak into another's. */
  private readonly dataById = new Map<string, ProfileData>()
  /** Session partitions whose permission handlers are already installed, so we
   * set them once per profile session and not on every tab. Keyed by partition
   * (the default session uses '' as its key). */
  private readonly permissionSessions = new Set<string>()
  /** The open "allow this scheme?" prompts, shared by every profile like the list
   * they grow (external-scheme-prompts.ts). */
  private readonly schemePrompts = new SchemePrompts<{ wc: WebContents; requestingUrl: string }>({
    ask: (scheme, source, signal) =>
      this.askExternalScheme(scheme, source.wc, source.requestingUrl, signal),
    remember: (scheme) => this.setExternalSchemes(withExternalScheme(this.appSettings, scheme))
  })
  /** The camera/mic picker wiring (getUserMedia shim preload + native picker),
   * shared across profile sessions. Lazily created so `app` is ready first. */
  private mediaPicker: MediaDevicePickerService | null = null
  /** Chromium content tracing. One recording at a time for the whole app (not
   * per profile) — that is Chromium's rule, see tracing.ts. Lazily created so
   * this.deps is set. */
  private tracingSessionCache: TracingSession | null = null
  /** True once we've auto-opened the OS Location Services pane this run, so the
   * permission handler firing repeatedly doesn't reopen System Settings. */
  private locationSettingsOpened = false
  /** True once we've fired the native location prompt this run, so the permission
   * handler firing repeatedly doesn't re-invoke it (CoreLocation coalesces, but we
   * avoid the churn). Resets only on app restart. */
  private locationPromptRequested = false
  /** The AI engine behind the skill summary and page chat (run-skill / run-prompt).
   * Stateless dispatcher over the configured provider — extracted from this class
   * (see llm-runner.ts); reads the live provider from this.appSettings.llm. */
  private readonly llm = new LlmRunner()
  /** Encrypted profiles unlocked THIS session, id → the password used to unlock
   * (kept in memory so we can re-lock — mount + copy back — without re-prompting).
   * A profile in this map has its plaintext data live on disk; absent = locked.
   * The password is cleared on lock. */
  private readonly unlockedVaults = new Map<string, string>()
  /** The vault lock under way per profile. A vault stays in unlockedVaults until
   * its lock ends, so a second lock (the quit's lockAllVaults while the
   * window-close auto-lock is still copying, a socket lock-profile) would copy an
   * already-wiped live dir into the vault and empty it: it joins this one. */
  private readonly vaultLocksInFlight = new Map<string, Promise<void>>()
  /** Encrypted profiles unlocked THIS session, id → their per-unlock partition
   * STRING (`persist:mira-<id>-<nonce>`). A fresh nonce each unlock gives Electron a
   * never-seen session that reads the just-restored cookies, dodging its
   * app-lifetime session cache (which would otherwise serve a stale/empty session on
   * a second unlock — the cookie-loss bug). Absent = locked (falls back to the
   * canonical partition). Set on unlock, cleared on lock. See noncePartitionDir. */
  private readonly unlockedPartition = new Map<string, string>()
  /** Per-profile proxy (profile-proxy.ts): the single record of what each
   * profile session is CONFIRMED set to, and the gate every load goes through.
   * Keyed by partition string (an unlocked encrypted profile gets a fresh one, so
   * it is configured afresh); the default profile's session is never applied.
   * The applier is the only place Mira calls session.setProxy. */
  private readonly proxy = new ProxyController(
    async (partition, config) => {
      const ses = session.fromPartition(partition)
      await ses.setProxy(config)
      // No socket opened under the previous setting may be reused.
      await ses.closeAllConnections()
    },
    (partition, applied) => {
      const ses = session.fromPartition(partition)
      if (applied === null) this.proxiedSessions.delete(ses)
      else this.proxiedSessions.add(ses)
      // Live webContents of this session follow the new setting right away.
      const policy = applied === null ? DEFAULT_WEBRTC_POLICY : PROXIED_WEBRTC_POLICY
      for (const wc of allWebContents.getAllWebContents()) {
        if (wc.session === ses && !wc.isDestroyed()) wc.setWebRTCIPHandlingPolicy(policy)
      }
      console.log(`[proxy] ${partition}: ${applied ?? 'direct'}`)
    },
    (partition, error) => {
      // Neither the proxy nor the black hole could be applied: the session state
      // is unknown. The gate already refuses every new load; also take every live
      // page of that session off the network (an explanation page is a data: URL).
      console.error(
        `[proxy] HARD BLOCK ${partition}: setProxy and the black hole both failed; ` +
          'every page of this profile is replaced and no load is allowed',
        error
      )
      const ses = session.fromPartition(partition)
      // Each live page of the session, with the Mira tab it belongs to (if any), so
      // the replacement keeps every tab's URL (proxy-wiring.ts replaceSessionPages).
      const tabOf = new Map<WebContents, string>()
      for (const pw of this.openById.values()) {
        for (const [tabId, view] of pw.views) tabOf.set(view.webContents, tabId)
      }
      replaceSessionPages(
        allWebContents
          .getAllWebContents()
          .filter((wc) => wc.session === ses && !wc.isDestroyed())
          .map((wc) => ({ tabId: tabOf.get(wc) ?? null, wc })),
        'Neither the proxy nor the fail-closed black hole could be applied to this profile.',
        (tabId, url) => this.proxyBlockedUrl.set(tabId, url)
      )
    }
  )
  /** The URL each refused tab was asked to load, while it shows the explanation
   * page: the tab keeps it as its URL (and the session saves it), and a reload
   * retries it through the gate. */
  private readonly proxyBlockedUrl = new Map<string, string>()
  /** Sessions that are, or are about to be, proxied (or black-holed), so
   * web-contents-created puts the WebRTC leak guard on each of their webContents
   * (applyProxyGuards). Added BEFORE setProxy is called, removed only once a
   * direct setting is confirmed. */
  private readonly proxiedSessions = new Set<Session>()
  /** Every currently open window, keyed by its unique windowId. A profile may have
   * several entries here (a torn-off tab lives in its own window of the same
   * profile), so this is NOT keyed by profile id — use windowsForProfile /
   * aWindowForProfile to resolve a profile's window(s). */
  private readonly openById = new Map<string, ProfileWindow>()
  /** The card feature (capture agent, save bubble, Bitwarden CLI). Built lazily
   * so a run that never opens a card-enabled profile pays nothing. */
  private cardService: CardService | null = null
  private loginService: LoginService | null = null
  private formMemoryService: FormMemoryService | null = null
  /** Per-tab web-page console capture (console.* calls + browser-emitted lines:
   * failed loads, CORS, CSP, uncaught exceptions), tailed off each tab's CDP
   * debugger. Read back by the get-console command; dropped when a tab is torn
   * down. See page-console.ts. */
  private readonly pageConsole = new PageConsoleStore()
  /** A new view stays hidden until commit. After commit it can paint, but
   * cannot cover a scripted input underlay until dom-ready. Track the owner
   * contents so a discarded view cannot finish a replacement's wake. */
  private readonly wakingTabs = new Map<string, WebContents>()
  private readonly committedTabs = new Set<string>()
  /** Windows currently being closed programmatically by closeProfile (socket/MCP
   * `close-profile`), NOT by a user. A script closing the last profile must not
   * quit the whole app — only a real user close does. Agents wanting to quit call
   * the explicit `quit` command instead. Entries are dropped as each window's
   * 'close' fires (WeakSet also GC-clears them). */
  private readonly scriptClosingWindows = new WeakSet<BrowserWindow>()
  /** One window per agent session (session-windows.ts): which window belongs to
   * which CLAUDE_CODE_SESSION_ID, and the timer that closes the window of a
   * session whose process has exited. */
  private readonly sessionWindowRegistry = new SessionWindowRegistry()
  private sessionReaper: ReturnType<typeof setInterval> | null = null
  private static readonly SESSION_REAP_MS = 30_000
  /** Heavy-tab alert (heavy-tabs.ts): tabId → footprint bytes of every tab past
   * the threshold, the minute timer that refreshes it, and the last `top`
   * footprint sample (pid → bytes) that listTabMemory reuses so Settings shows
   * the same figures as the badges. */
  private heavyTabs = new Map<string, number>()
  private heavyTimer: ReturnType<typeof setInterval> | null = null
  private heavySampling = false
  /** Auto-sleep (auto-sleep.ts): tabs the user typed in since their last page
   * load, the last time each tab was seen active by a sweep (in memory only, it
   * measures "left" where lastActiveAt measures "brought to the front"), the
   * sweep timer, and a guard against overlapping sweeps. */
  private typedTabs = new Set<string>()
  private seenAt = new Map<string, number>()
  private autoSleepTimer: ReturnType<typeof setInterval> | null = null
  private autoSleeping = false
  private lastFootprint = new Map<number, number>()
  /** yt-dlp video downloads in flight, keyed by a unique id, with when each
   * started. A download runs in a background process (independent of any UI), so
   * this lets the status bar show one is running and how long it has taken. */
  private readonly activeDownloads = new Map<number, { startedAt: number }>()
  /** Monotonic id for activeDownloads entries (two downloads of the same url must
   * be tracked distinctly). */
  private downloadSeq = 0
  /** Native browser file downloads (a page-triggered file save, distinct from the
   * yt-dlp video grabs above). The pure tracker holds the records; the live
   * DownloadItem handles (needed to cancel) are kept alongside, keyed by the same
   * minted id. Sessions we have already hooked with will-download are recorded so
   * the hook installs once per partition. */
  private readonly downloadTracker = new DownloadTracker()
  private readonly downloadItems = new Map<string, DownloadItem>()
  private readonly downloadSessions = new Set<string>()
  /** Source URL of the download page a tab currently shows (a navigation that
   * resolved into a file download — see trackDownload). wireView's mirrorUrl
   * reads it so the address bar keeps the file's URL, not the data: URL. */
  private readonly downloadDocSource = new Map<string, string>()
  /** URL whose load FAILED in a tab that is currently showing Mira's error page,
   * keyed by tab id. The error page is a real navigation to a data: URL, so the
   * tab's own history no longer knows what the user asked for: without this map
   * a reload would reload the ERROR PAGE forever and never retry the page (the
   * bug that left a restored local file unreachable). Set on did-fail-load,
   * dropped as soon as the tab commits any non-error navigation. */
  private readonly errorRetryUrl = new Map<string, string>()
  /** evalInWebContents, but a timeout says what the tab is doing: a page still
   * loading (unreachable host) or sitting on Mira's error page is the usual
   * reason an exec never settles, and a bare "timed out" hides it. */
  private async evalWithLoadDiagnosis(tabId: string, wc: WebContents, code: string): Promise<unknown> {
    this.wakeForScript(tabId)
    try {
      return await evalInWebContents(wc, code)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/timed out after/.test(message)) throw error
      const failedUrl = this.errorRetryUrl.get(tabId)
      let state: string
      if (failedUrl) state = `the tab shows Mira's error page: the load of ${failedUrl} failed (host unreachable or refused)`
      else if (wc.isLoading()) state = `the page is still loading (${wc.getURL() || 'no URL committed yet'}): wait with \`mira wait --tab ${tabId} --selector <element> --timeout 30000\` then retry; if it never loads, \`mira reload --tab ${tabId}\`, and check the host with \`curl -m 5\``
      else state = 'exec is capped at 5 s even when the page is loaded. Waiting for the page: `mira wait --selector/--text --timeout <ms>` then a synchronous exec. Slow fetch chain: end it with `.then(r => window.__r = r); "started"` (no top-level await), then poll `mira exec window.__r`. The timed-out script keeps running: check the page before retrying a write'
      throw new Error(`${message}; ${state}`)
    }
  }

  /** Pending debounced flush of sessions.json (one timer for the whole app, as
   * there is a single file). null when no write is pending. */
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  /** Profile id currently checked in the app menu's Profiles submenu. Used to
   * skip a full menu rebuild when a window is merely re-focused (same profile). */
  private menuFocusId: string | null = null
  /** windowId of the last Mira window that held focus. Kept because Electron's
   * `BrowserWindow.getFocusedWindow()` is null the moment Mira is not frontmost
   * (or an overlay is key), and a "close this window" that resolves to null must
   * still know which window the user meant. Cleared when that window closes. */
  private lastFocusedWindowId: string | null = null
  /** True once the app has begun quitting (app 'before-quit'). At quit every open
   * window closes and fires 'closed' just like a user close would — this flag lets
   * the close path tell the two apart: a user close marks the profile not-open
   * (so it won't reopen), a quit leaves the open flag alone (so it will). */
  private quitting = false
  /** True only while lockAllVaults() is closing+locking every unlocked vault (a
   * bulk lock, e.g. on quit). It tells the window 'closed' handler to NOT also fire
   * its own auto-lock for that profile — lockAllVaults locks each one explicitly,
   * so without this both would race on the same vault (double hdiutil mount/copy). */
  private lockingAll = false
  /** True only while openSavedProfiles() recreates the windows of the previous
   * session. Windows created then are put back on their saved virtual desktop;
   * a window opened later (user action) opens on the CURRENT desktop instead —
   * teleporting a window the user just asked for would read as "nothing
   * happened". Its saved spaceIndex is refreshed by the next focus/close. */
  private restoringStartup = false
  /** Persistent optical magnifier zoom/pan, per content-tab id (absent = 100%).
   * Not in tab-store: it is native view state (a CDP clip), rebuilt from scratch
   * on navigation, never persisted. See magnifier.ts. */
  private readonly magnifierStates = new Map<string, MagnifierState>()
  /** Last shim flags pushed per tab id, to avoid re-evaluating JS every wheel. */
  private readonly shimFlags = new Map<string, string>()

  constructor(private readonly deps: ProfileManagerDeps) {
    this.profiles = deps.initialProfiles
    this.themes = deps.initialThemes
    this.sessions = deps.initialSessions
    this.appSettings = {
      homeUrl: deps.homeUrl,
      llm: deps.initialLlm,
      sidebarWidth: deps.sidebarWidth,
      skillPaneWidth: deps.skillPaneWidth,
      magnifierEnabled: deps.magnifierEnabled,
      autoSleep: deps.autoSleep,
      externalSchemes: deps.externalSchemes
    }
    this.startActivationTrace()
    this.checker()
  }

  /** Record every programmatic attempt to bring Mira to the front, to
   * `<userData>/activation.log`.
   *
   * This is a diagnostic, not a guard. Mira still jumps in front of the user from
   * time to time, and the deliberate raises are all gated (foreground-policy.ts) —
   * so reading the code after the fact proves nothing and the report stays
   * unfalsifiable. The swizzle sees EVERY attempt, suppressed or not; the JS stack
   * captured with it says whether our own code asked (frames of ours) or Chromium
   * did it from C++ (none). Next time it happens, the answer is in the file with
   * its timestamp. */
  private startActivationTrace(): void {
    const logPath = join(app.getPath('userData'), 'activation.log')
    const started = observeActivations((event) => {
      const focused = BrowserWindow.getFocusedWindow()
      const context = [
        `armed=${this.activationSuppressTimer !== null}`,
        `focusedWindow=${focused ? 'yes' : 'no'}`,
        `windows=${BrowserWindow.getAllWindows().length}`,
        // Who was driving Mira from outside just before (command.log has the rest).
        lastCommand.describe()
      ].join(' ')
      appendFile(logPath, `${formatActivationEntry({ ...event, context })}\n`).catch(() => {})
    })
    if (!started) console.error('[mira] activation trace unavailable (addon missing or too old)')
  }

  /** The daily update checker. Built once, at startup: its schedule is what
   * makes the check daily, so it must not wait for someone to ask. */
  private updateChecker: UpdateChecker | null = null

  private checker(): UpdateChecker {
    if (!this.updateChecker) {
      this.updateChecker = createUpdateChecker()
      startUpdateSchedule(this.updateChecker)
    }
    return this.updateChecker
  }

  /** Run a check now and report its outcome to the caller. The user sees it too:
   * in a dialog on `parent` when they asked from inside Mira (origin 'ui', the
   * App menu), as a desktop notification otherwise (a socket/MCP caller must not
   * pull a dialog in front of the user). A failed request is an outcome, not a
   * throw: being offline is not a command error. */
  private async runUpdateCheck(
    origin: CommandOrigin,
    parent: BrowserWindow | null
  ): Promise<
    | { state: 'newer'; version: string }
    | { state: 'up-to-date' }
    | { state: 'failed'; error: string }
  > {
    const seen: Outcome[] = []
    await this.checker().checkNow(
      (outcome) => seen.push(outcome),
      answersInDialog(origin) ? (outcome) => presentInDialog(outcome, parent) : undefined
    )
    const outcome = seen[0]
    if (!outcome) return { state: 'up-to-date' }
    if (outcome.kind === 'newer') return { state: 'newer', version: formatVersion(outcome.version) }
    if (outcome.kind === 'failed') return { state: 'failed', error: outcome.error }
    return { state: 'up-to-date' }
  }

  /** The ProfileData for a profile id, created (and its files loaded) on first use.
   * One per profile so history/permissions stay isolated; the permissions-changed
   * broadcast is scoped to THAT profile's window (one window per profile). */
  private dataFor(id: string): ProfileData {
    const existing = this.dataById.get(id)
    if (existing) return existing
    const data = new ProfileData({
      initialHistory: this.deps.loadProfileHistory(id),
      persistHistory: (history) => this.deps.persistProfileHistory(id, history),
      initialPermissions: this.deps.loadProfilePermissions(id),
      persistPermissions: (permissions) => this.deps.persistProfilePermissions(id, permissions),
      // Ping this profile's window(s) so an open Settings tab refetches the grant
      // list — a profile may have several windows, so fan out to all of them.
      onPermissionsChanged: () => {
        this.broadcastToProfile(id, 'mira:permissions-changed')
      },
      debounceMs: ProfileManager.SAVE_DEBOUNCE_MS
    })
    this.dataById.set(id, data)
    return data
  }

  /** The BookmarksController for a profile id, created (and its file loaded) on
   * first use. One per profile so favorites stay isolated; a change refreshes only
   * THAT profile's window star, and rebuilds the native menu (it renders the
   * focused profile's tree — see listBookmarksTree). */
  private bookmarksFor(id: string): BookmarksController {
    const existing = this.bookmarksById.get(id)
    if (existing) return existing
    const controller = new BookmarksController({
      initial: this.deps.loadProfileBookmarks(id),
      persist: (tree) => this.deps.persistProfileBookmarks(id, tree),
      onChange: (tree) => {
        // Refresh the favorites star in every window of this profile.
        this.broadcastToProfile(id, 'mira:bookmarks-changed', { tree })
        this.deps.onBookmarksChange?.()
      }
    })
    this.bookmarksById.set(id, controller)
    return controller
  }

  // --- Encrypted profile (vault) ---
  // The pure plan/paths are in vault.ts; the hdiutil + copy/wipe I/O in
  // vault-service.ts. encrypt() and lock() WIPE the plaintext (after a verified
  // copy), so both require the profile's window to be CLOSED first, so Electron has
  // released the session partition's file handles. Auto-lock on window close is a
  // deferred follow-up (see track.md).

  /** Turn a profile into a password-protected one: create its vault, move its data
   * in, wipe the plaintext, mark it encrypted. Leaves it LOCKED (no plaintext on
   * disk). Throws on the default profile (vaultPlan), an already-encrypted or open
   * profile. */
  private async encryptProfileVault(id: string, password: string): Promise<{ id: string }> {
    const profile = findById(this.profiles, id)
    if (!profile) throw new Error(`unknown profile: ${id}`)
    if (profile.encrypted) throw new Error(`already encrypted: ${id}`)
    if (this.windowsForProfile(id).length > 0)
      throw new Error('close the profile window before encrypting it')
    // Land freshly-set cookies/storage on disk BEFORE the vault captures them:
    // Chromium buffers recent cookies in memory and only writes them to the SQLite
    // DB on a timer, so an unflushed capture silently drops recent logins.
    const ses = this.sessionFor(id)
    await ses.cookies.flushStore().catch(() => {})
    ses.flushStorageData()
    const plan = vaultPlan(this.deps.userDataDir, id)
    await vaultService.encrypt(plan, password)
    this.profiles = this.profiles.map((p) => (p.id === id ? { ...p, encrypted: true } : p))
    this.deps.persist(this.profiles)
    this.deps.onChange?.()
    return { id }
  }

  /** Unlock an encrypted profile for this session: mount its vault and copy the data
   * back to the normal userData locations, and remember the password (in memory) so
   * we can re-lock without re-prompting. Throws on a wrong password / not-encrypted. */
  private async unlockProfileVault(id: string, password: string): Promise<{ id: string }> {
    const profile = findById(this.profiles, id)
    if (!profile) throw new Error(`unknown profile: ${id}`)
    if (!profile.encrypted) throw new Error(`not encrypted: ${id}`)
    // A lock still running would wipe what this unlock restores: let it end first.
    await this.vaultLocksInFlight.get(id)?.catch(() => {})
    if (this.unlockedVaults.has(id)) return { id }
    // Restore into a FRESH partition dir (canonical + random nonce) so Electron
    // builds a brand-new session that reads these cookies, instead of serving a
    // stale cached session from an earlier unlock this run (the cookie-loss bug).
    const partitionDir = noncePartitionDir(id, randomUUID())
    const plan = vaultPlan(this.deps.userDataDir, id, partitionDir)
    await vaultService.unlock(plan, password)
    this.unlockedVaults.set(id, password)
    this.unlockedPartition.set(id, `persist:${partitionDir}`)
    // A fresh session: give it the profile's proxy before anything loads in it. A
    // failure is fail-closed (black hole + gate), so the unlock itself succeeds.
    await this.applyProfileProxy(id).catch((error) =>
      console.error(`[proxy] profile ${id}: setProxy failed after unlock, profile blocked`, error)
    )
    // Drop any cached history/bookmarks readers so they re-read the restored files.
    this.evictProfileDataCaches(id)
    this.deps.onChange?.()
    return { id }
  }

  /** Lock an unlocked encrypted profile: copy the live data back into the vault and
   * wipe the plaintext, using the in-memory password. Requires the window closed
   * (handles released). No-op-safe (locked:false) if already locked. */
  private async lockProfileVault(id: string): Promise<{ id: string; locked: boolean }> {
    const profile = findById(this.profiles, id)
    if (!profile) throw new Error(`unknown profile: ${id}`)
    if (!profile.encrypted) throw new Error(`not encrypted: ${id}`)
    const password = this.unlockedVaults.get(id)
    if (password === undefined) return { id, locked: false }
    if (this.windowsForProfile(id).length > 0)
      throw new Error('close the profile window before locking it')
    await this.performVaultLock(id, password)
    return { id, locked: true }
  }

  /** The actual lock work, shared by the command path (lockProfileVault, which
   * first requires the window closed) and the bulk path (lockAllVaults, which
   * closes the windows itself). Assumes the profile's window is already gone
   * (handles released) and that it is unlocked with `password`. Flushes the live
   * session to disk, copies it into the vault, wipes the plaintext, clears state. */
  private performVaultLock(id: string, password: string): Promise<void> {
    const running = this.vaultLocksInFlight.get(id)
    if (running) return running
    const lock = this.runVaultLock(id, password).finally(() => {
      this.vaultLocksInFlight.delete(id)
    })
    this.vaultLocksInFlight.set(id, lock)
    return lock
  }

  private async runVaultLock(id: string, password: string): Promise<void> {
    // Land every last change on disk BEFORE the copy: ProfileData's debounced
    // history/permissions writes, and the Electron session's cookies + DOM storage.
    // Without this the vault captures a stale snapshot (recent cookies are buffered
    // in Chromium's memory, not yet in the SQLite DB — the cookie-loss bug).
    this.dataById.get(id)?.flush()
    const ses = this.sessionFor(id)
    await ses.cookies.flushStore().catch(() => {})
    ses.flushStorageData()
    // The partition dir written this unlock (falls back to canonical if somehow
    // unset), so lock copies the SAME dir the live session used.
    const partition = this.unlockedPartition.get(id)
    const partitionDir = partition ? partition.replace(/^persist:/, '') : undefined
    const plan = vaultPlan(this.deps.userDataDir, id, partitionDir)
    await vaultService.lock(plan, password)
    this.unlockedVaults.delete(id)
    this.unlockedPartition.delete(id)
    // Drop cached readers and cancel their timers, so no debounce recreates the
    // plaintext we just wiped, and the next unlock re-reads from the vault.
    this.evictProfileDataCaches(id)
    this.deps.onChange?.()
  }

  /** Whether any encrypted profile is currently unlocked (has live plaintext on
   * disk). index.ts checks this on 'before-quit' to decide whether to defer the
   * quit and re-lock first. */
  hasUnlockedVaults(): boolean {
    return this.unlockedVaults.size > 0
  }

  /** The ids of the unlocked encrypted profiles (index.ts, quit). */
  unlockedVaultIds(): string[] {
    return [...this.unlockedVaults.keys()]
  }

  /** Lock EVERY currently-unlocked vault: close each one's window (so its file
   * handles are released), then copy its live data back into the vault and wipe the
   * plaintext. Called on app quit so a session left unlocked is preserved instead of
   * discarded by reconcile at next startup — and pilotable as `lock-all-vaults` (a
   * panic-lock). Best-effort per profile: one failure is logged, the rest proceed. */
  async lockAllVaults(
    onProfile?: (profile: { id: string; label?: string }) => void
  ): Promise<{ locked: string[] }> {
    this.lockingAll = true
    const locked: string[] = []
    try {
      for (const id of [...this.unlockedVaults.keys()]) {
        const password = this.unlockedVaults.get(id)
        if (password === undefined) continue
        try {
          onProfile?.({ id, label: findById(this.profiles, id)?.label })
          await this.closeWindowAndWait(id)
          await this.performVaultLock(id, password)
          locked.push(id)
        } catch (error) {
          console.error(`[mira] lock-all of profile ${id} failed`, error)
        }
      }
    } finally {
      this.lockingAll = false
    }
    return { locked }
  }

  /** Close ALL windows of a profile (a profile may have several after a tear-off)
   * and resolve once every one is gone. Prefers a graceful close() (fires the
   * 'close'/'closed' bookkeeping, e.g. geometry save), with a forced destroy()
   * fallback if a page's beforeunload stalls it. The lockingAll flag keeps the
   * 'closed' handler from double-locking underneath us. */
  private closeWindowAndWait(id: string): Promise<void> {
    const windows = this.windowsForProfile(id)
    if (windows.length === 0) return Promise.resolve()
    return Promise.all(
      windows.map(
        (pw) =>
          new Promise<void>((resolve) => {
            let done = false
            const finish = (): void => {
              if (done) return
              done = true
              resolve()
            }
            pw.window.once('closed', finish)
            pw.window.close()
            setTimeout(() => {
              if (!pw.window.isDestroyed()) pw.window.destroy()
              finish()
            }, 2000)
          })
      )
    ).then(() => undefined)
  }

  /** Drop a profile's cached history/permissions and bookmarks readers, cancelling
   * any pending debounced write first (dispose, NOT flush — the caller has already
   * persisted what it wanted to keep). Used on vault lock/unlock so these in-memory
   * readers never outlive a vault swap: a stale reader would either serve old data
   * or recreate wiped plaintext on its next debounce. */
  private evictProfileDataCaches(id: string): void {
    this.dataById.get(id)?.dispose()
    this.dataById.delete(id)
    this.bookmarksById.delete(id)
  }

  /** The encrypted-profile state: which profiles are encrypted, which are unlocked. */
  private listVaultsState(): { encrypted: string[]; unlocked: string[] } {
    return {
      encrypted: this.profiles.filter((p) => p.encrypted).map((p) => p.id),
      unlocked: [...this.unlockedVaults.keys()]
    }
  }

  /** At startup, discard any leftover plaintext of encrypted profiles. An unclean
   * shutdown (crash, or quit while unlocked) can leave a profile's data decrypted on
   * disk; nothing is unlocked yet, so any such plaintext is stale — wipe it and let
   * the vault (last clean lock) be the truth. Losing that unclean session is fine
   * (CONFIRMED). Best-effort per profile. */
  private reconcileVaults(): void {
    for (const p of this.profiles) {
      if (!p.encrypted) continue
      try {
        // Glob-based: also removes per-unlock nonce partition dirs orphaned by a
        // crash (their nonce lived only in RAM, so we match by name).
        vaultService.discardProfilePlaintext(this.deps.userDataDir, p.id)
      } catch (error) {
        console.error(`[mira] vault reconcile of profile ${p.id} failed`, error)
      }
    }
  }

  /** Reopen, at startup, exactly the set of profile windows that were open when
   * Mira last quit (one window per open profile, see PersistedWindow.open). Skips
   * unknown ids (a session for a profile since deleted). Falls back to the default
   * profile when none is marked open — e.g. a first launch, or a fresh install.
   * Only THIS path restores each window's virtual desktop: it recreates a world
   * the user left, whereas a later explicit open must land on the desktop the
   * user is looking at (see restoringStartup / create()). */
  openSavedProfiles(explicitProfileId?: string | null): void {
    // Discard any stale plaintext from an unclean shutdown before opening anything.
    this.reconcileVaults()
    this.restoringStartup = true
    try {
      // A forced profile (--profile / MIRA_PROFILE, parsed in index.ts) opens THAT
      // one alone — the "boot straight into my test profile" path. An unknown id is
      // not fatal: warn and fall through to the normal last-open restore.
      if (explicitProfileId) {
        if (findById(this.profiles, explicitProfileId)) {
          this.openProfile(explicitProfileId)
          return
        }
        console.warn(`[profiles] --profile: unknown id ${explicitProfileId}, ignoring`)
      }
      // A locked encrypted profile can't be auto-reopened (its plaintext isn't on
      // disk, and we have no password at startup) — skip it; the user unlocks it by
      // hand. unlockedVaults is empty at startup, so needsUnlock is true for every
      // encrypted profile here.
      const unlocked = new Set(this.unlockedVaults.keys())
      // Reopen EVERY window a profile had open at quit (a profile may have several
      // after a tear-off), not just one — each saved entry with open:true becomes a
      // window restoring its own tabs + geometry.
      const toOpen = this.profiles.filter(
        (p) => this.savedWindows(p.id).some((w) => w.open === true) && !needsUnlock(p, unlocked)
      )
      if (toOpen.length === 0) {
        this.openProfile(DEFAULT_PROFILE_ID)
        return
      }
      for (const p of toOpen) {
        for (const saved of this.savedWindows(p.id)) {
          if (saved.open === true) this.create(p, { saved, content: 'restore' })
        }
      }
      this.deps.onChange?.()
    } finally {
      this.restoringStartup = false
    }
  }

  /** Mark that the app is quitting, so windows closing during shutdown keep their
   * "was open" flag (they should reopen next launch) instead of being recorded as
   * user-closed. Called from index.ts on the app 'before-quit' event. */
  beginQuit(): void {
    this.quitting = true
  }

  /** Open a window for an existing profile id, or focus one if the profile already
   * has a window open. A profile may have several windows (a tear-off); this focuses
   * one and never opens a second. When none are open it creates one, restoring the
   * profile's primary saved window (its first entry) so the user lands where they
   * left off.
   *
   * `raise` (default true, the UI path) decides whether the window is actually
   * brought forward. A socket/MCP caller passes false: the profile still opens
   * and becomes the target of subsequent commands, but Mira stays behind whatever
   * the user is working in (see foreground-policy.ts). */
  openProfile(id: string, raise = true): { id: string; created: boolean } {
    const existing = this.aWindowForProfile(id)
    if (existing && !existing.window.isDestroyed()) {
      // A minimized window must be restored even without a raise, or the caller's
      // next command would drive a window that is not on screen at all.
      if (existing.window.isMinimized()) existing.window.restore()
      if (raise) existing.window.focus()
      // Record the focus target SYNCHRONOUSLY. window.focus() only fires the OS
      // 'focus' event asynchronously (and not at all when Mira is a background
      // app), so a scripted `open-profile` then `open-url` would otherwise still
      // target the previously focused profile — the handoff picks menuFocusId.
      this.menuFocusId = id
      this.deps.onChange?.()
      return { id, created: false }
    }
    const profile = findById(this.profiles, id)
    if (!profile) throw new Error(`unknown profile: ${id}`)
    // A locked encrypted profile has no plaintext data on disk — opening its window
    // would read an empty partition. It must be unlocked (unlock-profile) first.
    if (needsUnlock(profile, new Set(this.unlockedVaults.keys()))) {
      throw new Error(`profile is locked: unlock it first (unlock-profile)`)
    }
    // Restore the profile's primary (first-known) saved window, or a fresh home tab
    // if it has never been open.
    const primary = this.savedWindows(id)[0]
    this.create(profile, {
      ...(primary ? { saved: primary, content: 'restore' as const } : { content: 'home' as const }),
      // Same rule for a window that has to be CREATED: a scripted open-profile
      // shows it without activating the app (showInactive), so it never steals
      // the keyboard from the editor.
      inactive: !raise
    })
    this.deps.onChange?.()
    return { id, created: true }
  }

  /** Close the profile's window(s), exactly like a user close: each window's
   * 'close'/'closed' handlers snapshot geometry and do the bookkeeping, and the
   * profile auto-locks if it was an unlocked vault (once its LAST window is gone).
   * A profile may have several windows (a tear-off) — all are closed. Other
   * profiles' windows are untouched. If this closes the app's LAST window, Mira
   * quits (see the 'close' handler in create). `closed` is false when the id is
   * known but not currently open. Throws on an unknown id. */
  closeProfile(id: string): { id: string; closed: boolean } {
    if (!findById(this.profiles, id)) throw new Error(`unknown profile: ${id}`)
    const windows = this.windowsForProfile(id)
    if (windows.length === 0) return { id, closed: false }
    // window.close() drives the same path as clicking the red button / Cmd+Shift+W:
    // the 'closed' handler (see create) does the not-open bookkeeping and auto-lock.
    // Tag them as script-closed FIRST so closing the last profile this way does NOT
    // quit Mira (that is reserved for a user close; agents use the `quit` command).
    for (const pw of windows) {
      this.scriptClosingWindows.add(pw.window)
      pw.window.close()
    }
    return { id, closed: true }
  }

  /** Close ONE window (see TabDetachContext.closeWindow). Without `windowId` it
   * resolves the window the user means — the focused one, else the last one that
   * held focus — and refuses rather than guess: closing a window the caller did
   * not mean is not recoverable.
   *
   * `scripted` tags the close so it never quits Mira when it is the last window
   * (same guard as closeProfile); a user close keeps the normal behaviour, quit
   * confirmation included. */
  private closeWindowById(
    windowId: string | undefined,
    scripted: boolean
  ): { windowId: string; closed: boolean } {
    const pw =
      windowId !== undefined
        ? this.openById.get(windowId)
        : (this.findByWindow(BrowserWindow.getFocusedWindow()) ??
          (this.lastFocusedWindowId ? this.openById.get(this.lastFocusedWindowId) : undefined))
    if (windowId !== undefined && !pw) throw new Error(`unknown window: ${windowId}`)
    if (!pw) throw new Error('no target window')
    if (pw.window.isDestroyed()) return { windowId: pw.windowId, closed: false }
    if (scripted) this.scriptClosingWindows.add(pw.window)
    pw.window.close()
    return { windowId: pw.windowId, closed: true }
  }

  /** The agent session's own window in a profile, and its active tab
   * (session-windows.ts). Created on first use with a fresh home tab, ordered in
   * below the user's frontmost window (inactive → showBehind), never written to
   * the saved session. The profile is the one named, else the only one open —
   * never a guess between identities. */
  /** The session's open window (never creates one), or null. */
  private findSessionWindowOf(
    sessionId: string,
    opts: { profileId?: string }
  ): { windowId: string; tabId: string | null } | null {
    const found = this.sessionWindowRegistry.lookup(sessionId, opts.profileId, (id) =>
      this.isWindowOpen(id)
    )
    if ('ambiguous' in found) {
      const list = found.ambiguous.map((w) => `${w.windowId} (${w.profileId})`).join(', ')
      throw new Error(`this session has a window in several profiles (${list}); name one with --profile`)
    }
    const live = 'windowId' in found ? this.openById.get(found.windowId) : undefined
    return live ? { windowId: live.windowId, tabId: live.state.activeId } : null
  }

  private async sessionWindowFor(
    sessionId: string,
    opts: { pid?: number; profileId?: string }
  ): Promise<{ windowId: string; tabId: string | null; created: boolean }> {
    const existing = this.findSessionWindowOf(sessionId, opts)
    if (existing) return { ...existing, created: false }
    const choice = sessionWindowProfile({
      requested: opts.profileId,
      openProfiles: [...this.openById.values()].map((pw) => pw.id),
      fallback: DEFAULT_PROFILE_ID
    })
    if ('error' in choice) throw new Error(choice.error)
    const profile = findById(this.profiles, choice.profileId)
    if (!profile) throw new Error(`unknown profile: ${choice.profileId}`)
    if (needsUnlock(profile, new Set(this.unlockedVaults.keys()))) {
      throw new Error(`profile is locked: unlock it first (unlock-profile)`)
    }
    const pw = this.create(profile, { content: 'home', inactive: true })
    this.sessionWindowRegistry.bind(sessionId, profile.id, pw.windowId, opts.pid)
    // create() may already have snapshotted the window before it was bound.
    this.removeSessionEntry(pw)
    this.ensureSessionReaper()
    this.deps.onChange?.()
    await pw.ready
    if (pw.window.isDestroyed()) throw new Error('session window was closed while opening')
    return { windowId: pw.windowId, tabId: pw.state.activeId, created: true }
  }

  /** Close every window of a session (script close: never quits Mira). */
  private closeSessionWindowsOf(sessionId: string): { windowIds: string[]; closed: boolean } {
    const windowIds = this.sessionWindowRegistry
      .unbind(sessionId)
      .filter((id) => this.isWindowOpen(id))
    for (const id of windowIds) this.closeWindowById(id, true)
    return { windowIds, closed: windowIds.length > 0 }
  }

  private isWindowOpen(windowId: string): boolean {
    const pw = this.openById.get(windowId)
    return !!pw && !pw.window.isDestroyed()
  }

  /** Close the windows of sessions whose agent process has exited, every
   * SESSION_REAP_MS while at least one session window exists. */
  private ensureSessionReaper(): void {
    if (this.sessionReaper) return
    this.sessionReaper = setInterval(() => {
      const isAlive = (pid: number): boolean => {
        try {
          process.kill(pid, 0)
          return true
        } catch (error) {
          // EPERM: the process exists but belongs to someone else — alive.
          return (error as NodeJS.ErrnoException).code === 'EPERM'
        }
      }
      for (const windowId of this.sessionWindowRegistry.reap(isAlive, (id) =>
        this.isWindowOpen(id)
      )) {
        this.closeWindowById(windowId, true)
      }
      if (this.sessionWindowRegistry.size === 0 && this.sessionReaper) {
        clearInterval(this.sessionReaper)
        this.sessionReaper = null
      }
    }, ProfileManager.SESSION_REAP_MS)
  }

  /** Open an external URL (a link/file handed to Mira as the system default
   * browser) in a new tab. Targets the focused window, else the LAST focused
   * profile window, else any open one; if Mira was launched by the click and has
   * no window yet, opens the default profile first. The tab takes page focus (not
   * the address bar) — the user asked for this page, not to type one.
   *
   * `raise` (default true) is what the OS handoff wants: the user clicked a link
   * in another app and expects the browser to come forward. The socket/MCP
   * `open-url` command passes false — a script opening a page must not yank Mira
   * in front of the user (see foreground-policy.ts). */
  openUrl(url: string, profileId?: string, raise = true): void {
    const trimmed = url.trim()
    if (!trimmed) return
    let target: ProfileWindow | null
    if (profileId) {
      // Explicit target (socket/MCP `open-url {profileId}`): open that profile if
      // it is closed (throws on an unknown/locked id), then aim at its window.
      // Deterministic — no dependency on the flaky OS focus state, which the
      // last-focused fallback below can't control when Mira is a background app.
      this.openProfile(profileId, raise)
      target = this.aWindowForProfile(profileId)
    } else {
      // A link/file opened from ANOTHER app (a terminal `open foo.html`, a chat
      // client) leaves Mira unfocused, so getFocusedWindow() is null. Fall back to
      // the last focused profile window (menuFocusId, kept in sync on every 'focus'),
      // then to any open one. Never an agent's session window: those can read as
      // focused while sitting behind the user's own (session-windows.ts).
      target = firstUserWindow(
        [
          this.findByWindow(BrowserWindow.getFocusedWindow()),
          ...(this.menuFocusId ? this.windowsForProfile(this.menuFocusId) : []),
          ...this.openById.values()
        ],
        (windowId) => this.sessionWindowRegistry.owns(windowId)
      )
    }
    if (!target || target.window.isDestroyed()) {
      this.openProfile(DEFAULT_PROFILE_ID, raise)
      target =
        this.aWindowForProfile(DEFAULT_PROFILE_ID) ?? this.openById.values().next().value ?? null
    }
    if (!target || target.window.isDestroyed()) return
    this.newTabIn(target, trimmed, false)
    if (!raise) return
    // The OS handoff IS an explicit foreground request (the user clicked a link
    // in another app): clear any suppression tail so the raise below is not
    // swallowed. A scripted open-url returned above and never gets here.
    this.endActivationSuppression()
    if (target.window.isMinimized()) target.window.restore()
    target.window.show()
    target.window.focus()
  }

  /** Create a new profile (fresh id + label), persist it, and open its window.
   * `origin` records WHO created it — 'automation' for a socket/MCP caller — and
   * that is what later decides whether a scripted delete may touch it. */
  createProfile(label?: string, origin: ProfileOrigin = 'user'): ProfileInfo {
    const profile: Profile = {
      id: randomUUID(),
      label: label ?? nextProfileLabel(this.profiles),
      ...(origin === 'automation' ? { origin: 'automation' as const } : {})
    }
    this.profiles = addProfile(this.profiles, profile)
    this.deps.persist(this.profiles)
    this.openProfile(profile.id)
    return { id: profile.id, label: profile.label }
  }

  /** Delete a profile for good: drop its saved tabs, wipe its cookies/storage
   * partition and its browsing trails from disk, remove its vault when it is an
   * encrypted one, then forget it. Irreversible — nothing is moved to a trash.
   *
   * Refuses while one of its windows is open: Electron still holds the partition's
   * file handles, so the wipe would leave half of it behind (same reason encrypt
   * and lock require a closed window). The default profile is refused by the pure
   * model — it owns Electron's default session, which is not ours to remove.
   *
   * `requester` is the command's origin: an 'external' caller (socket / MCP / an
   * agent) may only delete a profile that AUTOMATION created — never one the user
   * made by hand, whose cookies and logins are real. From the UI ('ui') the user
   * deletes what they want. */
  async deleteProfile(id: string, requester: CommandOrigin = 'ui'): Promise<ProfileInfo> {
    // Ask the pure model FIRST — nothing is wiped before it says yes. An 'external'
    // command (socket / MCP) counts as automation and may only delete its own.
    const profile = assertProfileDeletable(
      this.profiles,
      id,
      requester === 'external' ? 'automation' : 'user'
    )
    if (this.windowsForProfile(id).length > 0) {
      throw new Error('close the profile window before deleting it')
    }
    // Drop the in-memory readers FIRST (dispose, not flush): a pending debounced
    // write would otherwise recreate the trail files right after the wipe.
    this.evictProfileDataCaches(id)
    // Its saved tabs go with it, so a restart does not try to restore a gone profile.
    if (this.sessions[id]) {
      delete this.sessions[id]
      this.deps.persistSessions(this.sessions)
    }
    // Ask Chromium to drop the partition's data before removing the directory, so
    // an in-memory session (this run opened it once) cannot flush it back.
    try {
      await this.sessionFor(id).clearStorageData()
    } catch (error) {
      console.error(`[mira] delete-profile: clearStorageData failed for ${id}`, error)
    }
    // The trails dir plus EVERY partition dir of this profile (canonical and any
    // per-unlock nonce dir of an encrypted one).
    vaultService.discardProfilePlaintext(this.deps.userDataDir, id)
    if (profile.encrypted) {
      rmSync(vaultPlan(this.deps.userDataDir, id).bundle, { recursive: true, force: true })
    }
    this.unlockedVaults.delete(id)
    this.unlockedPartition.delete(id)
    this.profiles = removeProfile(this.profiles, id)
    this.deps.persist(this.profiles)
    this.deps.onChange?.()
    this.broadcastProfilesChanged()
    return { id, label: profile.label }
  }

  /** Relabel an existing profile. The id (and its cookies) are untouched. */
  renameProfile(id: string, label: string): ProfileInfo {
    this.profiles = renameProfile(this.profiles, id, label)
    this.deps.persist(this.profiles)
    const updated = findById(this.profiles, id)!
    // Live-update the badge of every open window of this profile: the chrome read
    // its label once from the URL at load, so it needs a push to refresh.
    this.broadcastToProfile(id, 'mira:profile-renamed', updated.label)
    // The OS-facing name is derived from the label too, so it has to follow the
    // rename — otherwise Mission Control and any script keep the stale one.
    for (const pw of this.windowsForProfile(id)) pw.window.setTitle(windowTitle(updated.label))
    this.deps.onChange?.()
    return { id: updated.id, label: updated.label }
  }

  /** The full theme a profile paints its chrome with (themeId → legacy color →
   * default), resolved against the live theme list. */
  private resolveTheme(profile: Profile): Theme {
    return resolveProfileTheme(profile.themeId, profile.color, this.themes)
  }

  /** The theme handed to the CHROME UI (never proxied): for a proxied profile
   * without its wallpaper, a remote image the chrome session would fetch from the
   * home IP. Tab pages (home, error) render in the profile's own session. */
  private chromeTheme(profile: Profile): Theme {
    const theme = this.resolveTheme(profile)
    if (!theme.wallpaper || !profileWantsProxy(profile)) return theme
    const { wallpaper: _w, ...rest } = theme
    return rest
  }

  /** Live-push a profile's resolved theme to every open window of it: the chrome
   * reads the theme once from the URL at load, so a change needs a push to
   * repaint. */
  private pushProfileTheme(id: string): void {
    const profile = findById(this.profiles, id)
    if (!profile) return
    this.broadcastToProfile(id, 'mira:profile-theme', this.chromeTheme(profile))
  }

  /** A ProfileInfo view of a profile (id + label + themeId/legacy color). */
  private toProfileInfo(profile: Profile): ProfileInfo {
    return {
      id: profile.id,
      label: profile.label,
      origin: profileOrigin(profile),
      ...(profile.themeId ? { themeId: profile.themeId } : {}),
      ...(profile.color ? { color: profile.color } : {}),
      ...(profile.terminalCwd ? { terminalCwd: profile.terminalCwd } : {}),
      ...(profile.proxy ? { proxy: profile.proxy } : {}),
      ...(profile.proxyInvalid !== undefined ? { proxyInvalid: profile.proxyInvalid } : {}),
      ...(profile.closedToAgents ? { closedToAgents: true as const } : {})
    }
  }

  /** Open or close a profile to socket callers (agent-access.ts). Takes effect on
   * the next request; the focus feed is told at once. */
  private setProfileAgentAccess(id: string, allowed: boolean): ProfileInfo {
    this.profiles = setProfileAgentAccessPure(this.profiles, id, allowed)
    this.deps.persist(this.profiles)
    this.broadcastProfilesChanged()
    this.publishFocus()
    return this.toProfileInfo(findById(this.profiles, id)!)
  }

  private isClosedToAgents(profileId: string): boolean {
    return findById(this.profiles, profileId)?.closedToAgents === true
  }

  /** What the socket gate needs to judge one request (agent-access.ts). */
  agentScope(): AgentScope {
    return {
      closed: new Set(this.profiles.filter((p) => p.closedToAgents).map((p) => p.id)),
      profileOf: (id) => {
        if (findById(this.profiles, id)) return id
        for (const pw of this.openById.values()) {
          if (pw.windowId === id || pw.views.has(id) || pw.state.tabs.some((t) => t.id === id)) {
            return pw.id
          }
        }
        return null
      },
      fallback: this.focusedOrFirst()?.id ?? DEFAULT_PROFILE_ID
    }
  }

  /** Set (a hex) or clear (null) a profile's LEGACY tint color, persist it, and
   * live-push the resolved theme. Kept for back-compat (set-profile-color); new
   * callers use setProfileTheme. */
  setProfileColor(id: string, color: string | null): ProfileInfo {
    this.profiles = setProfileColorPure(this.profiles, id, color)
    this.deps.persist(this.profiles)
    this.pushProfileTheme(id)
    // Other windows' open Settings tabs refetch so their swatches stay in sync.
    this.broadcastProfilesChanged()
    return this.toProfileInfo(findById(this.profiles, id)!)
  }

  /** Assign a theme to a profile (or clear with null → default), persist, and
   * live-push it to that profile's open windows. Throws on unknown profile or an
   * unknown theme id. */
  setProfileTheme(id: string, themeId: string | null): ProfileInfo {
    if (themeId !== null && !findTheme(this.themes, themeId)) {
      throw new Error(`unknown theme: ${themeId}`)
    }
    this.profiles = setProfileThemePure(this.profiles, id, themeId)
    this.deps.persist(this.profiles)
    this.pushProfileTheme(id)
    this.broadcastProfilesChanged()
    return this.toProfileInfo(findById(this.profiles, id)!)
  }

  /** Set (an existing folder, `~/…` accepted) or clear (null) the folder this
   * profile's embedded terminal starts in, and persist it. Applies to the next
   * pane opened: a running claude keeps its folder. */
  setProfileTerminalCwd(id: string, cwd: string | null): ProfileInfo {
    if (!findById(this.profiles, id)) throw new Error(`unknown profile: ${id}`)
    const next = parseTerminalCwdInput(cwd, homedir(), isDirectory)
    this.profiles = setProfileTerminalCwdPure(this.profiles, id, next)
    this.deps.persist(this.profiles)
    this.broadcastProfilesChanged()
    return this.toProfileInfo(findById(this.profiles, id)!)
  }

  /** Why `url` must not load in profile `id` right now (profile-proxy.ts gate),
   * or null when it may. The ONE check every page load of a profile goes through:
   * materializeTab (every tab, restored, opened, woken), loadUrlInTab, reloadTab,
   * and the extension load of create(). */
  private proxyBlock(id: string, url: string): string | null {
    const profile = findById(this.profiles, id)
    if (!profile) return null
    return this.proxy.gate(profile, this.effectivePartition(id), url)
  }

  /** Refuse a Web Store install / update for a proxied profile: the library
   * downloads with the main-process fetch, from the home IP (extensions.ts). */
  private assertNoStoreTraffic(id: string): void {
    if (this.wantsProxy(id)) {
      throw new Error(
        `profile ${id} is proxied: Chrome Web Store installs and updates are refused (they would leave from the home IP)`
      )
    }
  }

  /** Public view of wantsProxy, for the Web Store updater (index.ts). */
  isProxied(id: string): boolean {
    return this.wantsProxy(id)
  }

  /** True when profile `id` is meant to leave through a proxy (valid or invalid). */
  private wantsProxy(id: string): boolean {
    const profile = findById(this.profiles, id)
    return profile ? profileWantsProxy(profile) : false
  }

  /** A favicon the CHROME UI may show for a tab of profile `id`. The chrome runs
   * in its own, never-proxied session, so for a proxied profile a remote icon URL
   * is fetched through the PROFILE's session (its proxy, behind the gate) and
   * handed over as a data: URL; anything else becomes no favicon. */
  private async faviconForChrome(
    id: string,
    ses: Session,
    url: string | null
  ): Promise<string | null> {
    return faviconForChromeWired(
      {
        wantsProxy: (pid) => this.wantsProxy(pid),
        gate: (pid, u) => this.proxyBlock(pid, u),
        fetch: (u) => ses.fetch(u, { signal: AbortSignal.timeout(10_000) })
      },
      id,
      url
    )
  }

  /** The profile whose LIVE session is `ses`, among the profiles meant to be
   * proxied (the only ones the Web Store guards care about), or null. */
  private proxiedProfileForSession(ses: Session): string | null {
    const unlocked = new Set(this.unlockedVaults.keys())
    for (const p of this.profiles) {
      if (!profileWantsProxy(p) || needsUnlock(p, unlocked)) continue
      if (this.sessionFor(p.id) === ses) return p.id
    }
    return null
  }

  /** Why the Web Store IPC must refuse a sender of session `ses` (index.ts
   * guardWebStoreIpc): its profile is proxied, decided at call time. */
  webStoreIpcRefusal(ses: Session): string | null {
    const id = this.proxiedProfileForSession(ses)
    return id
      ? `profile ${id} is proxied: the Web Store library would download from the home IP`
      : null
  }

  /** Why a page-started navigation to `url` in session `ses` must be refused
   * (proxy-wiring.ts wireWebStoreGuard), or null. */
  private webStoreNavRefusal(ses: Session, url: string): string | null {
    if (!isWebStoreUrl(url)) return null
    const id = this.proxiedProfileForSession(ses)
    return id
      ? `the Chrome Web Store is refused in proxied profile ${id}: its installs and updates are downloaded by Mira's main process, outside the proxy`
      : null
  }

  /** Throw the gate's reason when `url` may not load in profile `id` (for the
   * command paths, which must fail loudly rather than load). History steps and
   * reloads pass a generic web URL: any block refuses them. */
  private assertProxyAllows(id: string, url = 'https://'): void {
    const blocked = this.proxyBlock(id, url)
    if (blocked) throw new Error(blocked)
  }

  /** Bring profile `id`'s live session to its stored proxy (sessionTargetFor:
   * the proxy, the black hole if the stored value is invalid, direct if none),
   * failing CLOSED: on a setProxy failure the session is black-holed and the gate
   * keeps refusing its loads. A profile that never had a proxy is left on
   * Electron's default (no call). Never touches the default session. */
  private applyProfileProxy(id: string): Promise<void> {
    const partition = this.effectivePartition(id)
    const profile = findById(this.profiles, id)
    if (!partition || !profile) return Promise.resolve()
    const target = sessionTargetFor(profile)
    if (target !== null) this.proxiedSessions.add(session.fromPartition(partition))
    return this.proxy.ensure(partition, target)
  }

  /** Startup: configure every proxied (or invalid-proxy) profile's session.
   * index.ts awaits this BEFORE the command socket listens and before any window
   * opens, so no request can race it; a failure here is fail-closed anyway (black
   * hole + gate). A locked encrypted profile is skipped: its session only exists
   * once unlocked, and unlockProfileVault applies the proxy then. */
  async applyStartupProxies(): Promise<void> {
    const unlocked = new Set(this.unlockedVaults.keys())
    await Promise.all(
      this.profiles
        .filter((p) => sessionTargetFor(p) !== null && !needsUnlock(p, unlocked))
        .map((p) =>
          this.applyProfileProxy(p.id).catch((error) =>
            console.error(`[proxy] profile ${p.id}: setProxy failed, profile blocked`, error)
          )
        )
    )
  }

  /** web-contents-created hook (index.ts): a webContents born in a proxied
   * session gets the WebRTC leak guard before it loads anything, popups and
   * extension pages included. */
  applyProxyGuards(wc: WebContents): void {
    if (this.proxiedSessions.has(wc.session)) wc.setWebRTCIPHandlingPolicy(PROXIED_WEBRTC_POLICY)
    // Registered on EVERY webContents and decided at each navigation, so a
    // profile proxied mid-session is covered from its next navigation on.
    wireWebStoreGuard(wc as unknown as GuardedContents, (url) =>
      this.webStoreNavRefusal(wc.session, url)
    )
  }

  /** Set (validated strictly) or clear (null / '') a profile's proxy. With a live
   * session it is APPLIED first and persisted only once Chromium confirmed it; on
   * failure nothing is persisted, the previous setting is put back (fail closed)
   * and the error is returned. Resolves after Chromium took it, so the caller can
   * measure it right away with getProfileProxy. */
  async setProfileProxy(id: string, raw: string | null): Promise<ProfileInfo> {
    const before = findById(this.profiles, id)
    if (!before) throw new Error(`unknown profile: ${id}`)
    const next = parseProxyInput(raw)
    // Validates up front (default profile, malformed) without changing anything.
    setProfileProxyPure(this.profiles, id, next)
    const partition = this.effectivePartition(id)
    // A locked encrypted profile has no live session: its unlock applies it.
    const live = partition !== undefined && !needsUnlock(before, new Set(this.unlockedVaults.keys()))
    const previous = sessionTargetFor(before)
    if (live && next !== null) this.proxiedSessions.add(session.fromPartition(partition))
    try {
      await this.proxy.change(partition, live, previous, next, () => {
        this.profiles = setProfileProxyPure(this.profiles, id, next)
        this.deps.persist(this.profiles)
      })
    } catch (error) {
      if (live && previous === null && this.proxy.applied(partition) === undefined) {
        this.proxiedSessions.delete(session.fromPartition(partition))
      }
      throw new Error(`setProxy failed, nothing saved: ${(error as Error).message}`)
    }
    for (const pw of this.windowsForProfile(id)) {
      // Favicons are filtered per profile at push time (tabInfos).
      this.pushTabs(pw)
      // Web Store pages are refused in a proxied profile (gate): take any open one down.
      for (const [tabId, view] of pw.views) {
        const url = view.webContents.getURL()
        const blocked = next !== null ? this.proxyBlock(id, url) : null
        if (blocked) {
          this.proxyBlockedUrl.set(tabId, url)
          view.webContents.loadURL(blockedPageUrl(blocked, url)).catch(() => {})
        }
      }
    }
    this.broadcastProfilesChanged()
    return this.toProfileInfo(findById(this.profiles, id)!)
  }

  /** Measure profile `id`'s live session: what Mira confirmed on it, whether its
   * loads are blocked and why, what Chromium resolves for `url`, and the WebRTC
   * policy of each of its webContents. */
  async getProfileProxy(id: string, url: string): Promise<ProfileProxyReport> {
    const profile = findById(this.profiles, id)
    if (!profile) throw new Error(`unknown profile: ${id}`)
    if (needsUnlock(profile, new Set(this.unlockedVaults.keys()))) {
      throw new Error(`profile ${id} is locked: unlock it to measure its session`)
    }
    const partition = this.effectivePartition(id)
    const applied = this.proxy.applied(partition)
    const ses = this.sessionFor(id)
    return {
      id,
      proxy: profile.proxy ?? null,
      proxyInvalid: profile.proxyInvalid ?? null,
      applied: applied === undefined ? 'none' : (applied ?? 'direct'),
      blocked: this.proxyBlock(id, url),
      url,
      resolved: await ses.resolveProxy(url),
      webrtcPolicies: allWebContents
        .getAllWebContents()
        .filter((wc) => wc.session === ses && !wc.isDestroyed())
        .map((wc) => wc.getWebRTCIPHandlingPolicy())
    }
  }

  listThemes(): Theme[] {
    return this.themes
  }

  /** Create a custom theme, persist the custom set, return it. */
  createTheme(input: ThemeInput): Theme {
    const [themes, theme] = createThemePure(this.themes, input)
    this.themes = themes
    this.deps.persistThemes(customThemes(this.themes))
    this.broadcastProfilesChanged()
    return theme
  }

  /** Update a custom theme, persist, and repaint every open window whose profile
   * currently resolves to it. */
  updateTheme(id: string, patch: Partial<ThemeInput>): Theme {
    this.themes = updateThemePure(this.themes, id, patch)
    this.deps.persistThemes(customThemes(this.themes))
    this.repaintProfilesUsingTheme(id)
    this.broadcastProfilesChanged()
    return findTheme(this.themes, id)!
  }

  /** Delete a custom theme, persist, and repaint any window whose profile was on
   * it (it now falls back to the default theme). */
  deleteTheme(id: string): { id: string } {
    const affected = this.profiles.filter((p) => p.themeId === id).map((p) => p.id)
    this.themes = deleteThemePure(this.themes, id)
    this.deps.persistThemes(customThemes(this.themes))
    for (const pid of affected) this.pushProfileTheme(pid)
    this.broadcastProfilesChanged()
    return { id }
  }

  /** Repaint every open window whose profile resolves to theme `id`. */
  private repaintProfilesUsingTheme(id: string): void {
    for (const p of this.profiles) {
      if (this.resolveTheme(p).id === id) this.pushProfileTheme(p.id)
    }
  }

  /** Ping every open window's chrome that the profile set / labels changed, so an
   * open Settings tab refetches its list. The Settings surface now lives inside
   * each profile window (a tab), not a dedicated window, so the push must fan out
   * to all of them. Cheap: the chrome only refetches if it has a Settings tab. */
  broadcastProfilesChanged(): void {
    for (const pw of this.openById.values()) {
      if (!pw.window.isDestroyed()) pw.window.webContents.send('mira:profiles-changed')
    }
  }

  /** Create one window for a profile. `opts.saved` is the specific persisted
   * window to restore (its geometry + tabs) — a profile may have several, so the
   * caller picks which; without it the window starts on the home page. `opts.bounds`
   * forces the geometry (the detach path, which drops the new window at the tear-off
   * point). `opts.content` selects what fills the strip once extensions have loaded:
   * 'restore' the saved tabs, 'home' a fresh home tab, or 'empty' nothing (the detach
   * path attaches the torn-off tab itself). */
  private create(
    profile: Profile,
    opts: {
      saved?: PersistedWindow
      bounds?: PersistedBounds
      content?: 'restore' | 'home' | 'empty'
      /** Show the window WITHOUT activating the app (showInactive). Set when the
       * window is created by a scripted command — see foreground-policy.ts. */
      inactive?: boolean
    } = {}
  ): ProfileWindow {
    const content = opts.content ?? (opts.saved ? 'restore' : 'home')
    // Reuse the saved entry's windowId on a restore so saveSession updates that
    // entry in place (a fresh id would append a duplicate, doubling the window at
    // the next restart); mint one for a brand-new / detached window.
    const windowId = opts.saved?.windowId ?? randomUUID()
    // Restore the window's last geometry, unless it would land off every current
    // display (monitor unplugged / resolution changed) — then fall back to the
    // default size. maximized / fullscreen and the position are applied after
    // creation (below). A detach passes explicit bounds (the drop point) that win.
    const displays = screen.getAllDisplays()
    const savedBounds = opts.bounds ?? opts.saved?.bounds
    // Keep the geometry only when a large-enough corner still overlaps some display
    // (monitor unplugged / resolution changed → fall back to the default size). We
    // do NOT hard-reject on a missing displayId: macOS can reassign a monitor's id
    // across restarts, so id is used only to pick the maximize target (below), never
    // to discard otherwise-valid bounds.
    const bounds = boundsOnScreen(
      savedBounds,
      displays.map((d) => d.workArea)
    )
    const window = new BrowserWindow({
      // Size is safe to pass to the constructor; POSITION is applied via setBounds
      // after creation (below): on macOS, constructor x/y is unreliable for placing
      // a window onto a secondary / external display, whereas setBounds honors the
      // global desktop coordinate space across displays.
      ...(bounds ? { width: bounds.width, height: bounds.height } : { width: 1000, height: 720 }),
      show: false,
      autoHideMenuBar: true,
      // Frameless: no native title bar and no window buttons. The toolbar fills
      // the top strip (~28px reclaimed) and doubles as the drag handle
      // (-webkit-app-region: drag). close / minimize / fullscreen are driven by
      // the standard menu accelerators (Cmd+W / Cmd+M / Ctrl+Cmd+F, see menu.ts),
      // which are application-level and so keep working without a frame.
      frame: false,
      ...(this.deps.icon ? { icon: this.deps.icon } : {}),
      webPreferences: {
        preload: this.deps.preloadPath,
        sandbox: false,
        // The chrome gets its OWN session so profile extensions (loaded in the
        // default session for the default profile) can never inject content
        // scripts into Mira's UI (see chrome-session.ts).
        partition: CHROME_PARTITION
      }
    })
    // Name the window after its profile. Mira is frameless so nothing draws this
    // title, but macOS uses it everywhere the app does not: Mission Control, the
    // Window menu, and the accessibility API a script drives. Chromium otherwise
    // pushes the chrome page's own <title> onto the window, which left every
    // window called "Electron" and indistinguishable from outside — so block that
    // push and keep our own name (see window-title.ts).
    window.webContents.on('page-title-updated', (event) => event.preventDefault())
    window.setTitle(windowTitle(profile.label))
    // Position via setBounds AFTER creation (show:false means it lands before the
    // window is ever revealed) so an external-display placement is honored on
    // macOS. Maximized / fullscreen can't be constructor bounds either — apply the
    // saved flags on the freshly created window.
    if (bounds) {
      window.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height })
      if (bounds.fullScreen) {
        // Same display staleness as the maximize path below: a fullscreen window
        // can be moved to another monitor via Mission Control without its normal
        // rect ever following, so fullscreening where the rect sits can pick the
        // WRONG monitor. Snap onto the saved display first when they disagree.
        const target = displays.find((d) => d.id === bounds.displayId)
        const current = screen.getDisplayMatching({
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height
        })
        if (target && target.id !== current.id) window.setBounds(target.workArea)
        window.setFullScreen(true)
      } else if (bounds.maximized) {
        // macOS maximize() targets whichever display the window currently overlaps.
        // After restoring the (un-maximized) rectangle, that can be the WRONG monitor
        // — the saved normal rect may sit mostly on the primary even though the window
        // was maximized on an external display. So snap the window onto the saved
        // display's work area first (found by displayId, else by geometry), then
        // maximize there.
        const target =
          displays.find((d) => d.id === bounds.displayId) ??
          screen.getDisplayMatching({
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height
          })
        window.setBounds(target.workArea)
        window.maximize()
      }
      // Virtual desktop: x/y restore WHERE on screen, not WHICH desktop — every
      // Space shares the same coordinates, so without this every window reopens
      // on the current desktop. Move it back now (the window server already
      // tracks the hidden window) and again at first show, in case the hidden
      // move was ignored. Skipped for fullscreen (it owns a private Space), and
      // only at startup restore — an explicitly opened window belongs on the
      // desktop the user is looking at.
      if (this.restoringStartup && !bounds.fullScreen && bounds.spaceIndex !== undefined) {
        this.applySavedSpace(window, bounds)
        window.once('show', () => this.applySavedSpace(window, bounds))
      }
    }
    // A deferred resolved once the async restore/attach lands, exposed as pw.ready
    // (the detach path awaits it before driving a freshly created window).
    let resolveReady!: () => void
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve
    })
    const profileWindow: ProfileWindow = {
      window,
      id: profile.id,
      windowId,
      ready,
      views: new Map(),
      devtools: new Map(),
      state: emptyTabState(),
      panelCollapsed: false,
      folders: [],
      chromeHidden: false,
      zenSnapshot: null,
      settingsTabId: null,
      closeArmedId: null,
      inputUnderlay: new Set(),
      underlayActiveId: null,
      coverSleep: new CoveredSleep({
        audible: () =>
          [...profileWindow.views.keys()].some(
            (id) => this.liveContents(profileWindow, id)?.isCurrentlyAudible() === true
          ),
        apply: () => this.layout(profileWindow)
      }),
      focusTarget: 'page',
      closedTabs: [],
      mru: emptyMru(),
      restoredLoadedIds: new Set(),
      paletteOpen: false,
      mediaGalleryOpen: false,
      media: new Map(),
      skillPane: closedSkillPane(),
      kovaPaneId: null,
      kovaRect: null,
      kovaFocusPending: false,
      findText: '',
      tabUpdates: new TabUpdates(ProfileManager.PUSH_DEBOUNCE_MS),
      sidebarRows: new SidebarRows(),
      layoutThrottled: false,
      layoutPending: false,
      tooltip: null,
      tooltipReady: Promise.resolve(),
      tooltipSeq: 0,
      toast: null,
      toastReady: Promise.resolve(),
      toastSeq: 0,
      toastTimer: null,
      htmlFullScreen: null,
      restored: false
    }
    this.openById.set(windowId, profileWindow)
    // Pre-warm the transparent tooltip + toast overlays so the first use has no
    // latency (both composite above the WebContentsView).
    ensureTooltip(profileWindow)
    ensureToast(profileWindow)

    // Reposition the active view by hand on every resize — a WebContentsView is
    // a native layer, not a DOM element (see the native pitfalls in .claude/rules/main-native-gotchas.md).
    // Throttled to ~1 frame so a flood of resize events during a drag doesn't
    // call the native setBounds dozens of times per frame.
    window.on('resize', () => {
      // A moving/resizing window would leave the tooltip stranded at its old
      // screen spot; drop it and let the next hover reposition.
      hideTooltip(profileWindow)
      this.scheduleLayout(profileWindow)
      // Persist the new size (debounced) so it survives even a hard exit — not
      // just the close-time snapshot.
      this.saveSession(profileWindow)
    })
    // Persist the new position whenever the window is moved (e.g. dragged onto
    // another monitor). Without this, geometry was only captured at close, so a
    // move — especially of a maximized window, whose close-time getNormalBounds
    // is a stale rectangle on the OLD display — was lost across sessions.
    window.on('moved', () => this.saveSession(profileWindow))
    // On macOS these two also fire when the window becomes fully covered, and
    // when any part of it shows again (covered-sleep.ts).
    window.on('hide', () => profileWindow.coverSleep.cover())
    window.on('show', () => profileWindow.coverSleep.uncover())
    window.on('closed', () => profileWindow.coverSleep.dispose())
    // A window born of a scripted command must not take the keyboard NOR cover
    // what the user is looking at (foreground-policy.ts): it is ordered in below
    // the frontmost window, showInactive being only the fallback (window-order.ts).
    // `once`, not `on`: Electron relays `ready-to-show` from EVERY webContents the
    // window owns (lib/browser/api/web-contents.ts), tabs included, so each page
    // load in any tab re-ran window.show() — an activateIgnoringOtherApps that
    // pulled Mira in front of the user (activation.log, 2026-10-05).
    window.once('ready-to-show', () => (opts.inactive ? this.showBehind(window) : window.show()))
    // Track focus so the menu's active-profile checkmark stays in sync — but only
    // rebuild when focus moves to a DIFFERENT profile (skip plain re-focus).
    // Leaving Mira (for Kova, Slack, anything) is as much a fact for a focus
    // subscriber as arriving on a tab: without it, time spent elsewhere would
    // keep being credited to the page left open here.
    // Deferred by a tick: moving between two Mira windows fires blur BEFORE the
    // next window's focus, so publishing straight away would emit a phantom "not
    // in the browser" between them.
    // Focus moving between the chrome and a tab page INSIDE this window (clicking
    // the address bar, then the page). On macOS these events do not fire when
    // merely switching windows or apps (Electron docs: the first responder of each
    // window is unchanged), so what they record is exactly the intra-window intent
    // the window-focus handler above replays.
    window.webContents.on('focus', () => (profileWindow.focusTarget = 'chrome'))
    window.on('blur', () => setImmediate(() => this.publishFocus()))
    window.on('focus', () => {
      // A genuine focus means Mira is now foreground: drop any activation
      // suppression tail so it never eats a real user-driven activation.
      this.endActivationSuppression()
      this.publishFocus()
      // Give the keyboard back to the PAGE when that is what the user left
      // focused. Coming back from another app, the keyboard otherwise lands on the
      // chrome and the first keystroke is lost to the window instead of the site.
      // Deferred a tick so it settles after whatever the OS activation does; the
      // chrome case (address bar, palette) is left untouched — see focus-restore.ts.
      const focusTarget = profileWindow.focusTarget
      setImmediate(() => {
        if (window.isDestroyed() || !window.isFocused()) return
        const activeId = profileWindow.state.activeId
        const page = activeId ? this.liveContents(profileWindow, activeId) : null
        if (!shouldRestorePageFocus({ target: focusTarget, hasActivePage: !!page })) return
        page?.focus()
      })
      // Also re-snapshot geometry: dragging a window to another virtual desktop
      // in Mission Control fires no move/resize event (same coordinates on every
      // Space), so the Space capture would otherwise wait until close. Focusing
      // the window on its new desktop is the earliest reliable signal.
      this.saveSession(profileWindow)
      // Before the same-profile early return below: two windows of ONE profile
      // still have to be told apart when the user closes "this" one.
      this.lastFocusedWindowId = profileWindow.windowId
      if (this.menuFocusId === profileWindow.id) return
      this.menuFocusId = profileWindow.id
      this.deps.onChange?.()
    })
    // 'close' fires while the window is still alive — snapshot its final geometry
    // (position + size + maximized/fullscreen) here, since it can't be read once
    // destroyed. 'closed' then persists tabs and drops it from the open map.
    window.on('close', (event) => {
      // Closing the LAST window quits Mira (see below), so it asks the same
      // question as Cmd+Q — and it asks FIRST, while the window is still alive:
      // hold the close back, and let the gate re-fire app.quit() (which closes
      // every window for real) only if the user confirms. Cancelling leaves the
      // window exactly as it was. Decided before anything is torn down, hence
      // ahead of saveSession and the webContents destruction below.
      const scriptClosing = this.scriptClosingWindows.has(window)
      const closeQuitsApp = shouldQuitAfterWindowClose({
        remainingWindows: this.openById.size - 1,
        quitting: this.quitting,
        lockingAll: this.lockingAll,
        scriptClosing
      })
      // Not consumed above: a prevented close must leave the script-close flag in
      // place for the close that actually goes through.
      if (closeQuitsApp) noteQuitOrigin('last-window-close')
      if (closeQuitsApp && !allowQuitNow()) {
        event.preventDefault()
        return
      }
      this.saveSession(profileWindow)
      // Destroy every tab's webContents here, while the window is still alive.
      // Tabs are WebContentsView layers we hold refs to in `pw.views`, NOT child
      // BrowserWindows — Electron does NOT auto-destroy them with the parent, so a
      // tab playing audio (e.g. a video) keeps its webContents alive and audible
      // after the window is gone, with no visible tab to stop it. Closing each
      // webContents (as closeTab does) releases the audio. Do it before 'closed',
      // which fires once the native window is already destroyed.
      for (const view of profileWindow.views.values()) view.webContents.close()
      // The terminal's claude dies with its window (freed while the NSWindow lives).
      if (profileWindow.kovaPaneId !== null) {
        kovaPaneFree(profileWindow.kovaPaneId)
        profileWindow.kovaPaneId = null
      }
      // Quit Mira when its LAST window closes (e.g. Cmd+Shift+W on the last
      // profile), rather than lingering window-less on macOS. This fires BEFORE
      // 'closed', so app.quit() → 'before-quit' → beginQuit() flips `quitting`
      // first: the 'closed' handler below then takes the quit branch (keeps the
      // open flag, skips its own auto-lock) and the graceful before-quit path
      // handles any unlocked vault. `openById` still holds this closing window
      // here, so size 1 means it is the last one. No confirmation to ask again:
      // getting here means the gate already let this close through.
      this.scriptClosingWindows.delete(window)
      if (closeQuitsApp) app.quit()
    })
    window.on('closed', () => {
      profileWindow.sidebarRows.clear()
      // A window destroyed without 'close' (closeWindowAndWait's destroy()) still
      // frees its terminal, so its claude never outlives it.
      if (profileWindow.kovaPaneId !== null) {
        kovaPaneFree(profileWindow.kovaPaneId)
        profileWindow.kovaPaneId = null
      }
      // Drop this window from the open map FIRST, so the "does the profile still
      // have other windows?" check below excludes the one that just closed.
      this.openById.delete(windowId)
      if (this.lastFocusedWindowId === windowId) this.lastFocusedWindowId = null
      const othersRemain = this.windowsForProfile(profile.id).length > 0
      if (this.quitting) {
        // App quit: leave the open flag alone (the 'close' snapshot recorded it
        // open:true), so this window reopens next launch. See the `quitting` flag.
      } else if (othersRemain) {
        // The user closed ONE of a profile's several windows (a torn-off window):
        // forget it entirely — an explicitly dismissed extra window should not
        // resurrect, and the profile's other windows carry its saved state.
        this.removeSessionEntry(profileWindow)
        this.scheduleFlush()
      } else {
        // The profile's LAST window: keep its tabs but mark it not-open, so a menu
        // reopen restores where the user left off without auto-reopening at launch.
        this.saveSession(profileWindow, { open: false })
      }
      // Electron auto-destroys child windows with the parent, but drop our refs so
      // nothing tries to drive a dead tooltip / toast window.
      destroyTooltip(profileWindow)
      destroyToast(profileWindow)
      this.deps.onChange?.()
      // Auto-lock an encrypted profile when the user closes its LAST window: the
      // window is gone now (handles released), so it's safe to copy the live data
      // back into the vault and wipe the plaintext. Skipped while another window of
      // the profile is still open (they share the live session), during app quit
      // (locking is async and can't reliably finish before exit; the leftover
      // plaintext is discarded at next startup — CONFIRMED), and during a bulk
      // lockAllVaults() (it locks this profile explicitly — see lockingAll).
      if (
        !this.quitting &&
        !this.lockingAll &&
        !othersRemain &&
        this.unlockedVaults.has(profile.id)
      ) {
        this.lockProfileVault(profile.id).catch((error) =>
          console.error(`[mira] auto-lock of profile ${profile.id} failed`, error)
        )
      }
    })

    // Tab-strip navigation (Cmd+Up/Down) must beat the focused web page: on macOS
    // Cmd+Up/Down are the native "start/end of document" keys and a page (or a
    // focused text field in it) swallows them before the menu accelerator wins.
    // Intercept them on the chrome's own webContents here, and on every tab's
    // webContents in materializeTab — whichever holds focus catches the key.
    this.wireTabShortcuts(profileWindow, window.webContents)

    this.deps.loadRenderer(
      window,
      profile,
      this.effectivePartition(profile.id),
      this.chromeTheme(profile)
    )

    // Extensions: register this profile's session with the extension system NOW
    // (synchronous — the instance wires its preload into the session, so it must
    // exist before any page loads), then load its installed extensions BEFORE
    // restoring tabs: a tab persisted on a chrome-extension:// page must find
    // its extension registered, else it restores to ERR_FAILED
    // (extensions-plan.md §4.5). The restore itself waits on that load.
    // Proxy first (profile-proxy.ts): the session must exit through its proxy
    // before an extension worker or a tab of it makes a single request. Applied at
    // startup already (applyStartupProxies), so this is normally a resolved promise.
    // Then the gate decides: a profile whose proxy is not confirmed (or invalid)
    // loads no extension and restores no tab (its saved tabs stay saved: `restored`
    // is never set, so saveSession does not overwrite them). Every later tab goes
    // through the same gate in materializeTab.
    let proxyBlocked: string | null = null
    this.applyProfileProxy(profile.id)
      .catch((error) => console.error(`[proxy] profile ${profile.id}: setProxy failed`, error))
      .then(() => {
        proxyBlocked = this.proxyBlock(profile.id, 'https://')
        if (proxyBlocked) {
          console.error(`[proxy] window of ${profile.id} left empty: ${proxyBlocked}`)
          return undefined
        }
        return this.initExtensions(profileWindow)
      })
      .catch((error) => console.error('[mira] failed to load extensions', error))
      .then(() => {
        if (profileWindow.window.isDestroyed() || proxyBlocked) return
        // Fill the strip per `content`: restore the specific saved window's tabs,
        // open a fresh home tab, or leave it empty (the detach path attaches the
        // torn-off tab itself once this resolves — see detachTabTo). An 'empty'
        // window whose saved entry has tabs still falls back to a home tab if
        // nothing attaches (defensive — should not happen).
        if (content === 'restore' && opts.saved && opts.saved.tabs.length > 0) {
          this.restoreSession(profileWindow, opts.saved)
        } else if (content === 'home') {
          this.newTabIn(profileWindow, this.appSettings.homeUrl)
        }
        // Only from here on may saveSession snapshot the live tab state.
        profileWindow.restored = true
      })
      .finally(() => resolveReady())
    return profileWindow
  }

  /** The Electron session behind a profile id. The default profile uses the
   * default session explicitly — partitionForId returns undefined for it, and
   * fromPartition(String(undefined)) would silently create an in-memory
   * partition (see extensions-plan.md §4.1). */
  private sessionFor(id: string): Session {
    const partition = this.effectivePartition(id)
    return partition ? session.fromPartition(partition) : session.defaultSession
  }

  /** The partition STRING to use for a profile's session RIGHT NOW. For an unlocked
   * encrypted profile that is its per-unlock nonce partition (so every session/
   * cookie/extension lookup lands on the fresh session that holds the restored
   * data); otherwise the canonical partition (undefined for the default profile).
   * Every partition resolution for a profile must go through here — using the raw
   * partitionForId would bind to the stale canonical session and lose cookies. */
  private effectivePartition(id: string): string | undefined {
    return this.unlockedPartition.get(id) ?? partitionForId(id)
  }

  /** Create the extension system for this profile's session (idempotent) with
   * hooks that route chrome.tabs calls onto OUR tab strip, then load the
   * profile's installed extensions. Returns the loading promise so create() can
   * order the session restore after it. */
  private initExtensions(pw: ProfileWindow): Promise<void> {
    const ses = this.sessionFor(pw.id)
    const profileId = pw.id
    // Hooks resolve the profile's CURRENT window at call time (not `pw`): the
    // extension system outlives the window (sessions are never destroyed), so a
    // background script can call chrome.tabs.create after a close/reopen cycle.
    const live = (): ProfileWindow | null => this.aWindowForProfile(profileId)
    this.deps.extensions.ensureFor(ses, {
      createTab: async ({ url }) => {
        const target = live()
        if (!target) throw new Error('profile window is closed')
        const tab = this.newTabIn(target, url ?? this.appSettings.homeUrl)
        const view = target.views.get(tab.id)
        if (!view) throw new Error('tab failed to materialize')
        return [view.webContents, target.window]
      },
      selectTab: (wc) => {
        const target = live()
        const id = target ? this.tabIdForWebContents(target, wc) : null
        if (!target || !id) return
        // Not every call is a request: the library also fires this for a tab it
        // was just given, and following that one took the keyboard away from the
        // page the user was on (extension-select.ts).
        const follows = followsExtensionSelect({
          beingAdded: wc === this.extensionAddingWc,
          tabId: id,
          activeId: target.state.activeId
        })
        if (follows) this.selectTabIn(target, id)
      },
      removeTab: (wc) => {
        const target = live()
        const id = target ? this.tabIdForWebContents(target, wc) : null
        if (target && id) this.closeTabIn(target, id, 'neighbor', 'extension')
      },
      activeTab: () => {
        const target = live()
        const id = target?.state.activeId
        const view = target && id ? target.views.get(id) : undefined
        return view ? view.webContents : null
      },
      chromeWebContents: () => {
        const target = live()
        return target ? target.window.webContents : null
      }
    })
    // Web Store support first — it also loads the profile's store-installed
    // extensions — then the sideloads recorded outside the store dir.
    return this.deps.extensions
      .installWebStore(ses, profileId, this.wantsProxy(profileId))
      .then(() => this.deps.extensions.loadInstalled(ses, profileId))
  }

  /** The tab id owning `wc` in this window, or null (e.g. a popup's contents). */
  private tabIdForWebContents(pw: ProfileWindow, wc: WebContents): string | null {
    for (const [id, view] of pw.views) {
      if (view.webContents === wc) return id
    }
    return null
  }

  /** Tell the extension system which tab is active now (chrome.tabs.onActivated
   * & friends). Called from every path that changes `state.activeId` — a tab
   * without a view (asleep / Settings) is simply not reported. */
  private notifyExtensionsActiveTab(pw: ProfileWindow): void {
    const id = pw.state.activeId
    // This is the choke point every active-tab change flows through, so it is also
    // where we record the MRU focus history — including asleep / Settings tabs (they
    // have no view but are still "tabs I looked at"). Suppressed while stepMruIn is
    // walking the history so a back/forward hop doesn't re-record itself.
    this.recordMruVisit(pw, id)
    if (!id || id === pw.settingsTabId) return
    const view = pw.views.get(id)
    if (view) this.deps.extensions.selectTab(view.webContents)
  }

  /** Record `id` as the current MRU entry, unless a back/forward step is in flight
   * (mruSuppressRecord) or there is no active tab. Idempotent on the tab already at
   * the cursor, so the many notifyExtensionsActiveTab callers never create dups. */
  private recordMruVisit(pw: ProfileWindow, id: string | null): void {
    if (this.mruSuppressRecord || !id) return
    pw.mru = mruRecord(pw.mru, id)
  }

  /** Step the recently-viewed-tabs history (Cmd+Alt+Left = back / -1,
   * Cmd+Alt+Right = forward / +1) and select the tab it lands on, without
   * recording that hop as a new visit. No-op at either end of the history. */
  private stepMruIn(pw: ProfileWindow, direction: 1 | -1): { id: string | null } {
    const { mru, id } = mruStep(pw.mru, direction)
    if (id === null) return { id: null }
    pw.mru = mru
    this.mruSuppressRecord = true
    try {
      this.selectTabIn(pw, id, { focusPage: true })
    } finally {
      this.mruSuppressRecord = false
    }
    return { id }
  }

  /** Give a tab (already in the state list) its live WebContentsView and start
   * loading its url. This is the lazy-load boundary: a tab exists in the strip
   * without a view until it is first selected. No-op if already materialized.
   * All tabs of a profile window share the profile's session partition. */
  private materializeTab(
    pw: ProfileWindow,
    tab: TabMeta,
    httpReferrer?: string,
    post?: PostLoad
  ): void {
    if (pw.views.has(tab.id)) return
    // The Settings tab is chrome, not a web page: it never gets a WebContentsView.
    // layout() then hides every view while it is active, so the chrome's Settings
    // panel (rendered in the body) shows through.
    if (tab.id === pw.settingsTabId) return
    const partition = this.effectivePartition(pw.id)
    // Install this session's permission handlers (grant-all + log) before the page
    // loads, so a first geolocation request is answered rather than denied by the
    // default check. Once per partition (guarded inside).
    this.ensurePermissionHandlers(partition, pw.id)
    // Route this session's file downloads straight to ~/Downloads (no OS save
    // dialog) and track them, so the chrome shows progress + a done toast. Once
    // per partition (guarded inside).
    this.ensureDownloadHandler(partition, pw.id)
    // Watch this profile's pages for a typed card — a no-op unless the profile is
    // mapped to a Bitwarden account (card-service.ts).
    this.cards.attach(pw.id, this.sessionFor(pw.id), (id) => this.resolveFragmentSource(id))
    // Same for a typed login: also a no-op unless the profile is mapped to a
    // Bitwarden account, and the reason a password is never even READ on an
    // unmapped profile (login-service.ts).
    this.logins.attach(pw.id, this.sessionFor(pw.id), (id) => this.resolveFragmentSource(id))
    // Same resolver: it answers "which profile does this webContents belong to",
    // which is all form memory needs to keep profiles apart.
    this.formMemory.attach(this.sessionFor(pw.id), (id) => this.resolveFragmentSource(id))
    const view = new WebContentsView({
      // nodeIntegrationInSubFrames: without it Electron runs preload scripts in
      // the MAIN frame only, and the extension service-worker bridge (the frame
      // preload registered in extensions.ts) exists precisely for chrome-extension://
      // iframes NESTED in web pages — Kondo's ext.html (extensions-plan.md §8.11).
      // Both session preloads (the lib's and ours) gate out of non-extension
      // frames immediately, so the per-iframe cost is negligible.
      // backgroundThrottling: false keeps a covered window's tab inputtable —
      // together with the occlusion switch of chromium-switches.ts: alone it
      // stopped being enough (Electron 44, measured 2026-10-02).
      // Electron then sets `disable_hidden_` on the tab's RenderWidgetHost
      // (electron_api_web_contents.cc, HandleNewRenderFrame, 41-x-y), so the
      // renderer keeps running and taking input. Mira lifts it itself once a
      // covered window has been left alone (covered-sleep.ts). The page still REPORTS
      // `document.visibilityState === 'hidden'` when the window is covered: the
      // docs promise otherwise, but not for a WebContentsView
      // (electron/electron#44590). Measured 2026-09-10: 4 real keystrokes typed
      // into a hidden tab of a covered, unfocused window landed. The user drives
      // Mira from scripts while other apps are in front, so this is required.
      // ensurePageVisibleForInput relies on it.
      webPreferences: {
        ...(partition ? { partition } : {}),
        nodeIntegrationInSubFrames: true,
        backgroundThrottling: false
      }
    })
    // Opaque backing while Chromium prepares the first frame after commit.
    view.setBackgroundColor('#ffffff')
    pw.window.contentView.addChildView(view)
    pw.views.set(tab.id, view)

    this.wireView(pw, tab.id, view.webContents)
    this.trackWaking(tab.id, view.webContents)
    // A page loading in a covered window loads at full speed.
    pw.coverSleep.touch()
    // Start the continuous media capture on this tab's own CDP debugger (stealth
    // already attached one at web-contents-created). Feeds the per-tab buffer the
    // media gallery reads. Metadata only — no bodies held.
    this.startMediaCaptureFor(pw, tab.id, view.webContents)
    // Track the fresh tab for chrome.tabs — the extension system follows our
    // strip (materializeTab is the ONE place a tab webContents is born).
    // The library answers by declaring the tab active, whatever tab is; the
    // select hook ignores that while extensionAddingWc names this webContents.
    this.extensionAddingWc = view.webContents
    try {
      this.deps.extensions.addTab(view.webContents, pw.window)
    } finally {
      this.extensionAddingWc = null
    }
    // A tab born behind the active one: put the library back on the tab that is
    // really active, so chrome.tabs.query({ active: true }) does not answer with
    // a hidden tab. The hook sees a tab that is already active and does nothing.
    if (needsActiveTabResync({ addedTabId: tab.id, activeId: pw.state.activeId })) {
      const activeWc = pw.state.activeId ? this.liveContents(pw, pw.state.activeId) : null
      if (activeWc) this.deps.extensions.selectTab(activeWc)
    }
    // See create(): Cmd+Up/Down must fire even when this page holds focus.
    this.wireTabShortcuts(pw, view.webContents)
    // Optical magnifier: inject the input shim, register its binding, and detect
    // Cmd hold — all on this tab's already-attached CDP debugger (stealth).
    this.wireMagnifier(pw, tab.id, view.webContents)
    // Right-click on the page → a NATIVE menu (a CSS popover would sit behind the
    // WebContentsView, the native pitfalls in .claude/rules/main-native-gotchas.md, #3). Its item set is decided by
    // the pure buildPageMenu; the popup below is the thin native part.
    this.wireContextMenu(pw, view.webContents)
    // A page asking for a new window is either a POPUP (OAuth / SSO sign-in: it
    // must stay a real child window so window.opener survives and the provider can
    // post the auth result back — decideWindowOpen) or a plain new page (target=
    // _blank, Cmd+click), which we open as a Mira tab instead of an OS window.
    // Reuses `partition` (the profile's session) computed above.
    view.webContents.setWindowOpenHandler((details) => {
      const storeRefused = this.webStoreNavRefusal(view.webContents.session, details.url)
      if (storeRefused) {
        console.warn(`[proxy] window.open refused: ${storeRefused}`)
        return { action: 'deny' }
      }
      const decision = decideWindowOpen(details)
      // The tab may have been torn off into another window — target its CURRENT one.
      const host = this.ownerOf(tab.id) ?? pw
      if (decision.kind === 'popup') {
        // Let Electron create the native popup, on the SAME session as this profile
        // so the provider sees the same login state (the account chooser showed the
        // right accounts because google's cookies live in this partition).
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            parent: host.window,
            width: 520,
            height: 640,
            // Same flag as the tab views: extension iframes (password managers…)
            // nested in a popup page need frame preloads too.
            webPreferences: {
              ...(partition ? { partition } : {}),
              nodeIntegrationInSubFrames: true
            }
          }
        }
      }
      // Slot the new tab right under the opener (this view's tab) instead of at
      // the end of the strip — the child sits next to its parent. Carry the
      // opener's URL as httpReferrer, as Chrome does for a target=_blank open —
      // some outbound gateways (LinkedIn's safety/go) 404 without it.
      // decision.background is the Cmd+click case: load it behind and stay put.
      this.newTabIn(host, decision.url, false, tab.id, decision.background, decision)
      return { action: 'deny' }
    })
    // A blank tab (empty stored url) shows Mira's home page — the session summary —
    // instead of about:blank's black void. Its address bar stays empty: did-navigate
    // (wireView) recognizes the home data URL via isMiraHomeUrl and mirrors '' back.
    // The "look like real Chrome" window.chrome shim is wired globally on webContents
    // creation and re-asserted on every navigation (see stealth.ts) — no coupling here.
    // A tab opened from a target=_blank link (window.open → setWindowOpenHandler)
    // carries the opener's URL as httpReferrer, exactly as Chrome does. Some
    // outbound gateways require it: LinkedIn's www.linkedin.com/safety/go?url=…
    // drops the url and 404s to its language page without a linkedin.com Referer
    // (verified 2026-07-16). Only applies to a real url — the blank home has none.
    // `post` is the form-POST replay (a target=_blank form open): without it the
    // action url would be re-fetched as a GET and the page that opens is not the
    // one the form asked for — see postLoad in window-open.ts.
    // Proxy gate (profile-proxy.ts): a proxied profile whose proxy is not confirmed
    // on its session, or whose stored proxy is invalid, loads an explanation page
    // (a data: URL, no network) instead of the URL. Covers every tab birth: restore,
    // new tab, Cmd+T, open-url, bookmarks, extension createTab, session windows,
    // waking an asleep tab.
    const destination = tab.url || this.blankPageUrl(pw)
    const blocked = this.proxyBlock(pw.id, destination)
    if (blocked) {
      console.error(`[proxy] tab ${tab.id} not loaded: ${blocked}`)
      // The tab keeps the URL it was asked for (mirrorUrl), so nothing is lost on save.
      this.proxyBlockedUrl.set(tab.id, tab.url)
      view.webContents.loadURL(blockedPageUrl(blocked, tab.url))
    } else if (tab.url && (httpReferrer || post)) {
      view.webContents.loadURL(tab.url, {
        ...(httpReferrer ? { httpReferrer } : {}),
        ...(post
          ? {
              postData: post.postData as Electron.LoadURLOptions['postData'],
              extraHeaders: post.extraHeaders
            }
          : {})
      })
    } else {
      view.webContents.loadURL(destination)
    }
  }

  /** The URL a blank tab loads: Mira's home page as a fresh data: URL, baked with
   * this window's live session snapshot (profile, tab count, memory). Rebuilt on
   * demand so re-selecting a blank tab shows current numbers (see selectTabIn). */
  private blankPageUrl(pw: ProfileWindow): string {
    const total = pw.state.tabs.length
    const mem = this.deps.getMemoryUsage()
    const profile = findById(this.profiles, pw.id)
    const stats: HomeStats = {
      profileLabel: profile?.label ?? 'Mira',
      tabCount: total,
      loadedCount: pw.views.size,
      memoryText: formatMemory(mem),
      processCount: mem.processes,
      ...(profile ? { theme: this.resolveTheme(profile) } : {})
    }
    return homePageUrl(stats)
  }

  /** Create a new tab in `pw`, load `url`, focus it, re-layout and persist.
   * `focusChrome` (the command path: click / Cmd+T) hands keyboard focus to the
   * address bar instead of the page — see focusAddressBar. */
  private newTabIn(
    pw: ProfileWindow,
    url: string,
    focusChrome = false,
    afterId?: string,
    background = false,
    options: { origin?: CommandOrigin; referrer?: string; post?: PostLoad } = {}
  ): TabMeta {
    const prevActiveId = pw.state.activeId
    const now = Date.now()
    const tab: TabMeta = { id: randomUUID(), title: '', url, favicon: null, openedAt: now }
    // A tab opened from a link (afterId set) slots in right under its opener; a
    // plain new tab (Cmd+T, socket) lands at the head of the regular zone, so the
    // newest tab sits at the top of the list. When the opener is pinned, addTabAfter
    // also lands the child at the head of the regular zone (first in the list).
    // background:true adds the tab WITHOUT switching the active tab — the page
    // loads hidden (layout only shows the active view) and the window stays where
    // it is. It still slots under its opener when there is one (Cmd+click on a
    // link); an opener-less background tab lands at the head like any other new
    // tab, just without stealing focus.
    pw.state = background
      ? afterId
        ? addTabAfterInactive(pw.state, tab, afterId)
        : addTabInactive(pw.state, tab)
      : afterId
        ? addTabAfter(pw.state, tab, afterId)
        : addTabAtHead(pw.state, tab)
    // Only stamp a focus when the new tab actually took it: a background open
    // leaves the previous tab active, and re-stamping THAT tab would claim a focus
    // that never happened (the whole point of the timestamp is to spot stale tabs).
    if (pw.state.activeId === tab.id) pw.state = stampActiveTab(pw.state, now)
    // The active tab may have changed: a pinned tab armed by Cmd+W is disarmed.
    pw.closeArmedId = null
    if (background && options.origin === 'external' && pw.state.activeId !== tab.id) {
      pw.sidebarRows.defer(tab.id, () => this.pushTabs(pw))
    }
    console.log(
      `[mira-tab] open tab=${tab.id} window=${pw.windowId} origin=${options.origin ?? 'internal'}` +
        ` background=${background} deferred=${pw.sidebarRows.pending(tab.id)}`
    )
    this.materializeTab(pw, tab, options.referrer, options.post)
    if (!background) {
      // Only the foreground path changed the active tab; skip the extension notify
      // (and any focusChrome) when opening in background so nothing steals focus.
      this.notifyExtensionsActiveTab(pw)
    } else if (prevActiveId && pw.state.activeId !== prevActiveId) {
      // A safety net that should no longer fire. The extension lib declares every
      // tab it is given active, which used to flip activeId onto the fresh tab on
      // EVERY background open; materializeTab now ignores that (extension-select.ts).
      // Selecting back here was the old repair, and it cost the user's page the
      // keyboard: the page had been hidden in between and nothing gave it back.
      // Kept so a background open stays in the background if anything else ever
      // moves activeId during materializeTab.
      this.selectTabIn(pw, prevActiveId)
    }
    this.layout(pw)
    this.pushTabs(pw)
    this.saveSession(pw)
    if (focusChrome && !background) {
      // An explicit new tab (Cmd+T / socket new-tab) is meant to bring Mira
      // forward. That used to happen for free via the new page's load activating
      // the app — the very activation the background-reload guard now suppresses.
      // So foreground the window explicitly here, and clear any suppression tail
      // first so it is not swallowed. (A user Cmd+T is already foreground, so this
      // is a no-op there; it only matters when new-tab arrives over the socket
      // while Mira is in the background.)
      this.endActivationSuppression()
      if (!pw.window.isDestroyed()) {
        pw.window.show()
        pw.window.focus()
      }
      const view = pw.views.get(tab.id)
      // The freshly loading page grabs keyboard focus when it commits (after
      // loadURL resolves), which steals it back from the address bar. Bounce it
      // to the chrome the first time the view is focused, so the bar keeps focus.
      view?.webContents.once('focus', () => {
        if (!pw.window.isDestroyed()) pw.window.webContents.focus()
      })
      this.focusAddressBar(pw)
    }
    return tab
  }

  /** Open the internal Settings tab in `pw`, or select it if already open (one per
   * window). The tab carries no WebContentsView — layout() hides the web views
   * while it is active and the chrome renders <Settings/> in the body. Returns the
   * tab id. Not focus-chrome: the settings panel is the chrome, so focus stays put.
   * The requested sub-section travels in the tab url (mira://settings/<section>);
   * the chrome derives which panel tab to show from it. */
  private openSettingsTabIn(pw: ProfileWindow, section?: string): { id: string } {
    const url = section ? `${SETTINGS_URL}/${section}` : SETTINGS_URL
    if (pw.settingsTabId && pw.state.tabs.some((t) => t.id === pw.settingsTabId)) {
      // Re-point the existing tab at the requested section (an explicit ask
      // wins over whatever the panel was showing); no section = plain focus.
      if (section) {
        pw.state = updateTab(pw.state, pw.settingsTabId, { url }, Date.now())
      }
      return this.selectTabIn(pw, pw.settingsTabId)
    }
    const now = Date.now()
    const tab: TabMeta = { id: randomUUID(), title: 'Settings', url, favicon: null, openedAt: now }
    pw.state = addTabAtHead(pw.state, tab) // becomes active, at the top of the list
    pw.state = stampActiveTab(pw.state, now)
    pw.closeArmedId = null
    pw.settingsTabId = tab.id
    // No materializeTab: layout() will hide all web views since the active tab has
    // no view, letting the chrome's Settings panel show through.
    this.layout(pw)
    this.pushTabs(pw)
    this.saveSession(pw)
    return { id: tab.id }
  }

  /** Is this tab id already in use, in ANY open window? Tab ids are global (see
   * list-tabs / exec-js, which resolve a tabId across every window), so a restore
   * cannot check its own strip alone. */
  private isTabIdTaken(id: string): boolean {
    for (const pw of this.openById.values()) {
      if (pw.state.tabs.some((t) => t.id === id)) return true
    }
    return false
  }

  /** Recreate a profile window's saved tabs and restore its active tab + panel.
   * The tabs enter the strip unloaded (metadata only); only the active tab gets
   * its WebContentsView now — the rest materialize when first selected. */
  private restoreSession(pw: ProfileWindow, saved: PersistedWindow): void {
    for (const t of saved.tabs) {
      // The saved id is reused so a tab is the SAME tab across a restart. Two guards,
      // because the file is not a trusted source of uniqueness: a tab id is global
      // (exec-js resolves it across every window), and a hand-edited or duplicated
      // entry could repeat one. So a saved id already taken — here or in another open
      // window — is dropped for a fresh one, and a file written before ids were
      // persisted simply has none.
      const saw = t.id
      const id = saw && !this.isTabIdTaken(saw) ? saw : randomUUID()
      pw.state = addTab(pw.state, {
        id,
        title: t.title,
        url: t.url,
        favicon: t.favicon,
        // Saved order already has the pinned block at the head of the strip.
        ...(t.pinned === true ? { pinned: true } : {}),
        // Folder membership rides on the tab, like the id itself.
        ...(t.folderId ? { folderId: t.folderId } : {}),
        // Keep-awake is durable tab state: it comes back set so the tab is woken
        // below and stays immune to discard.
        ...(t.keepAwake === true ? { keepAwake: true } : {}),
        // Ages are carried across the restart, never reset: a tab restored today
        // that was opened three weeks ago is three weeks old, and that is exactly
        // the fact list-tabs is meant to report.
        ...(t.openedAt !== undefined ? { openedAt: t.openedAt } : {}),
        ...(t.lastActiveAt !== undefined ? { lastActiveAt: t.lastActiveAt } : {}),
        ...(t.updatedAt !== undefined ? { updatedAt: t.updatedAt } : {}),
        ...(t.lastAudibleAt !== undefined ? { lastAudibleAt: t.lastAudibleAt } : {})
      })
      // Remember which tabs were awake at quit, keyed by the fresh id, so
      // wake-all-tabs (Cmd+Shift+A) can re-open exactly that set on demand.
      if (t.loaded === true) pw.restoredLoadedIds.add(id)
    }
    // Restore the folder metadata, then drop any membership pointing at a folder
    // that did not survive normalization (defensive — normalizeWindow already did
    // this, but a folder-less restore keeps tabs loose regardless).
    pw.folders = saved.folders ?? []
    pw.state = pruneFolderMembership(pw.state, pw.folders)
    // normalizeSessions already clamped activeIndex into range.
    const activeTab = pw.state.tabs[saved.activeIndex]
    if (activeTab) {
      pw.state = stampActiveTab(selectTabPure(pw.state, activeTab.id), Date.now())
      this.materializeTab(pw, activeTab)
      this.notifyExtensionsActiveTab(pw)
    }
    // Keep-awake tabs never sleep: unlike the rest (metadata-only until first
    // selected), they are materialized now so they come back alive. materializeTab
    // loads them hidden — layout() below keeps only the active view visible.
    for (const tab of pw.state.tabs) {
      if (tab.keepAwake === true) this.materializeTab(pw, tab)
    }
    pw.panelCollapsed = saved.panelCollapsed
    this.layout(pw)
    this.pushTabs(pw)
  }

  /** Snapshot this window's tab strip + geometry into the in-memory sessions map
   * immediately, and schedule a debounced disk write. The snapshot is cheap and
   * always current; the write is what we coalesce, so a burst of page events is
   * one write, not one per event (persistSessions was a synchronous writeFile on
   * the main thread — see index.ts). */
  private saveSession(pw: ProfileWindow, opts?: { open?: boolean }): void {
    // The Settings tab is transient chrome (like chrome://settings), not restored
    // on relaunch — drop it from the snapshot. toPersisted recomputes activeIndex
    // on the filtered list (falls back to 0 when settings was the active tab).
    const persistable: TabState = pw.settingsTabId
      ? {
          tabs: pw.state.tabs.filter((t) => t.id !== pw.settingsTabId),
          activeId: pw.state.activeId
        }
      : pw.state
    // A live window saving its state is, by definition, open — so record open:true
    // unless the caller says otherwise (the user-close path passes open:false so
    // that window won't reopen next launch). Startup reads this to reopen exactly
    // the windows that were showing at quit.
    const open = opts?.open ?? true
    // Before the async tab restore lands, the live strip is EMPTY — snapshotting
    // it would wipe the saved tabs (an early resize/focus/close during a slow
    // extension load). Refresh only geometry + openness on the saved entry.
    if (!pw.restored) {
      const prev = this.savedEntry(pw)
      if (prev) {
        const bounds = this.currentBounds(pw)
        this.upsertSession(pw, { ...prev, ...(bounds ? { bounds } : {}), open })
        this.scheduleFlush()
      }
      return
    }
    this.upsertSession(
      pw,
      toPersisted(
        persistable,
        pw.panelCollapsed,
        this.currentBounds(pw),
        open,
        pw.folders,
        // The awake set = tabs with a live view. Settings never has a view, and it
        // was already filtered out of `persistable` above.
        new Set(pw.views.keys()),
        pw.windowId
      )
    )
    this.scheduleFlush()
  }

  /** Arm the debounced flush of sessions.json. A pending timer already covers the
   * latest snapshot (which saveSession refreshed in place), so we don't reset it. */
  private scheduleFlush(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.deps.persistSessions(this.sessions)
    }, ProfileManager.SAVE_DEBOUNCE_MS)
  }

  /** Cancel any pending debounced flush and write the current snapshot now. Called
   * on app quit (see index.ts) so the last few hundred ms of changes always land,
   * even if the debounce timer had not fired yet. */
  flushPendingSaves(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    this.deps.persistSessions(this.sessions)
    if (this.settingsSaveTimer) {
      clearTimeout(this.settingsSaveTimer)
      this.settingsSaveTimer = null
      this.deps.persistSettings(this.appSettings)
    }
    // Flush every profile whose trails were touched this run (lazily created).
    for (const data of this.dataById.values()) data.flush()
  }

  /** Install the web-permission handlers on a profile's session, once per
   * partition. Electron does NOT show Chromium's native "Allow?" bubble: a page's
   * request is routed here instead, and if unhandled the CHECK denies by default —
   * which is why geolocation (Google Maps) silently failed. Policy: grant all except
   * clipboard-read, and ask the user about an openExternal whose scheme is new (see
   * permissions.ts); record every grant per origin so Settings can list it.
   * Both handlers exist because most web APIs consult the synchronous CHECK first
   * and only raise a REQUEST if it denies (electron.d.ts). */
  private ensurePermissionHandlers(partition: string | undefined, profileId: string): void {
    const key = partition ?? ''
    if (this.permissionSessions.has(key)) return
    this.permissionSessions.add(key)
    // partition ↔ profile id is 1:1 (each profile owns its session), so a grant on
    // this session is recorded into THAT profile's log.
    const ses = partition ? session.fromPartition(partition) : session.defaultSession
    // Route this session's getUserMedia through Mira's native camera/mic picker
    // (Electron has no per-device hook, so the choice is made in-page — see
    // media-device-picker-service.ts). Once per session (guarded inside).
    this.mediaPicker ??= new MediaDevicePickerService(app.getPath('userData'))
    this.mediaPicker.attach(ses, profileId)
    ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
      const granted = shouldGrantPermission(permission)
      if (granted) this.dataFor(profileId).recordGrant(requestingOrigin, permission)
      this.maybeHandleLocation(permission)
      return granted
    })
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      // Only OpenExternalPermissionRequest carries externalURL (the openExternal rule).
      // It may hold a login code: only its scheme leaves this handler.
      const externalURL = 'externalURL' in details ? details.externalURL : undefined
      const { requestingUrl } = details
      const answer = (granted: boolean): void => {
        try {
          if (granted) this.dataFor(profileId).recordGrant(originOf(requestingUrl), permission)
        } finally {
          callback(granted)
        }
      }
      this.maybeHandleLocation(permission)
      const decision = decidePermission(
        permission,
        { externalURL },
        this.appSettings.externalSchemes
      )
      const scheme = decision === 'ask' ? schemeOf(externalURL) : null
      if (scheme === null) {
        answer(decision === 'allow')
        return
      }
      const source = { wc, requestingUrl }
      const cancel: () => void = this.schemePrompts.request(scheme, source, (granted) => {
        wc.removeListener('destroyed', cancel)
        answer(granted)
      })
      // The asking tab closed (or was put to sleep): that is a no.
      wc.once('destroyed', cancel)
    })
  }

  /** Ask the user whether `scheme` links may open another app, in a sheet on the
   * window of the page that asked. Resolves to false when that window is gone.
   *
   * While Mira is in the background the sheet WAITS for the user to come back:
   * ordering a child window in raises its parent over the app they are working in
   * (trap #10 of main-native-gotchas.md), and a page must not be able to do that. */
  private askExternalScheme(
    scheme: string,
    wc: WebContents,
    requestingUrl: string,
    signal: AbortSignal
  ): Promise<boolean> {
    const window = this.ownerByWebContents(wc)?.window ?? BrowserWindow.fromWebContents(wc)
    if (!window || window.isDestroyed() || signal.aborted) return Promise.resolve(false)
    return new Promise<boolean>((resolve, reject) => {
      const stopWaiting = (): void => {
        app.removeListener('did-become-active', showWhenReady)
        window.removeListener('show', showWhenReady)
        window.removeListener('restore', showWhenReady)
      }
      const release = (): void => {
        stopWaiting()
        window.removeListener('closed', refuse)
        signal.removeEventListener('abort', refuse)
      }
      const refuse = (): void => {
        release()
        resolve(false)
      }
      // SchemePrompts turns a failure into a refusal, and logs it.
      const fail = (error: unknown): void => {
        release()
        reject(error)
      }
      const showWhenReady = (): void => {
        const active = process.platform !== 'darwin' || app.isActive()
        if (!active || !window.isVisible() || window.isMinimized()) return
        stopWaiting()
        try {
          installSheetReturnFix()
          // The bare scheme is enough for the OS to name the app.
          const appName = app.getApplicationNameForProtocol(`${scheme}://`)
          const { allowId, ...options } = externalSchemeDialogFor(requestingUrl, scheme, appName)
          dialog.showMessageBox(window, { ...options, signal }).then(({ response }) => {
            release()
            resolve(allowId !== null && response === allowId)
          }, fail)
        } catch (error) {
          fail(error)
        }
      }
      window.once('closed', refuse)
      signal.addEventListener('abort', refuse)
      app.on('did-become-active', showWhenReady)
      window.on('show', showWhenReady)
      window.on('restore', showWhenReady)
      showWhenReady()
    })
  }

  /** Apply and persist a change to the user's scheme list, and refresh any open
   * Settings tab (the list is shared by every profile). */
  private setExternalSchemes(next: AppSettings): ExternalSchemes {
    this.appSettings = next
    this.deps.persistSettings(this.appSettings)
    for (const pw of this.openById.values()) {
      if (!pw.window.isDestroyed()) pw.window.webContents.send('mira:permissions-changed')
    }
    return this.listExternalSchemes()
  }

  private listExternalSchemes(): ExternalSchemes {
    return { builtIn: [...OPEN_EXTERNAL_SCHEMES], added: [...this.appSettings.externalSchemes] }
  }

  /** Hook a profile's session for file downloads, once per partition. Chromium
   * routes a page-triggered file save here; we set its path to ~/Downloads (so no
   * OS save dialog appears — the user always saves there) and mirror the DownloadItem
   * into the tracker, pushing progress to the chrome and a toast on completion.
   * partition ↔ profile id is 1:1, so the captured profileId routes the toast. */
  private ensureDownloadHandler(partition: string | undefined, profileId: string): void {
    const key = partition ?? ''
    if (this.downloadSessions.has(key)) return
    this.downloadSessions.add(key)
    const ses = partition ? session.fromPartition(partition) : session.defaultSession
    ses.on('will-download', (_event, item, wc) => this.trackDownload(item, profileId, wc))
  }

  /** Take over one DownloadItem: pick a non-colliding path under ~/Downloads (which
   * also suppresses the save dialog), register a record, and forward Electron's
   * updated/done events into the tracker — broadcasting changes to the profile's
   * chrome and flashing a toast when the file lands. */
  private trackDownload(item: DownloadItem, profileId: string, wc?: WebContents): void {
    const dir = app.getPath('downloads')
    const suggested = item.getFilename()
    // Never overwrite: bump "name (1).ext", "name (2).ext"… until a path is free.
    let name = suggested
    for (let i = 1; existsSync(join(dir, name)); i++) name = numberedFilename(suggested, i)
    const savePath = join(dir, name)
    item.setSavePath(savePath)

    const id = randomUUID()
    const startedAt = Date.now()
    this.downloadItems.set(id, item)
    this.downloadTracker.add({
      id,
      url: item.getURL(),
      filename: name,
      savePath,
      state: 'progressing',
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes(),
      paused: item.isPaused(),
      startedAt,
      updatedAt: startedAt,
      profileId
    })
    this.broadcastToProfile(profileId, 'mira:downloads-changed')

    // A navigation that resolved into this download leaves its tab blank —
    // Chromium aborts the load (ERR_ABORTED) and renders nothing, so the tab
    // looks dead (lived with an MDM enroll link: white page, zero feedback).
    // Take such a tab over with Mira's download page. A download triggered from
    // a rendered page (a link click) leaves that page alone: the toast + status
    // bar cover it.
    const docWc = wc && !wc.isDestroyed() && this.isBlankTabContents(wc) ? wc : null
    const docTabId = docWc ? this.tabIdOfAnyWindow(docWc) : null
    const docInfo = (state: DownloadState, bytes: number): DownloadPageInfo => {
      const profile = findById(this.profiles, profileId)
      return {
        id,
        state,
        filename: name,
        url: item.getURL(),
        savePath,
        bytes,
        ...(profile ? { theme: this.resolveTheme(profile) } : {})
      }
    }
    if (docWc && docTabId) {
      this.downloadDocSource.set(docTabId, item.getURL())
      void docWc.loadURL(downloadPageUrl(docInfo('progressing', item.getTotalBytes())))
    }

    item.on('updated', (_e, state) => {
      this.downloadTracker.update(
        id,
        {
          receivedBytes: item.getReceivedBytes(),
          totalBytes: item.getTotalBytes(),
          paused: item.isPaused(),
          state: state === 'interrupted' ? 'interrupted' : 'progressing'
        },
        Date.now()
      )
      this.broadcastToProfile(profileId, 'mira:downloads-changed')
    })

    item.once('done', (_e, state) => {
      const finalState: DownloadState =
        state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
      const record = this.downloadTracker.update(
        id,
        { state: finalState, receivedBytes: item.getReceivedBytes(), paused: false },
        Date.now()
      )
      this.downloadItems.delete(id)
      this.broadcastToProfile(profileId, 'mira:downloads-changed')
      // The point of the whole feature: let the user know the download finished. Only
      // when they are IN Mira, though — a toast fired on a background window drags
      // that window in front of what they are doing (mayShowToast in toast.ts). A
      // completion he was not there to see is carried by the status-bar badge.
      if (record) {
        const host = this.aWindowForProfile(profileId)
        if (host) void showToast(host, completionMessage(record))
      }
      // Swap the takeover page (if any) to its final state — with Open / Reveal
      // buttons on completion — unless the tab moved on to a real page meanwhile.
      if (docWc && !docWc.isDestroyed()) {
        const current = docWc.getURL()
        if (isMiraDownloadUrl(current) || this.isBlankTabContents(docWc)) {
          void docWc.loadURL(downloadPageUrl(docInfo(finalState, item.getReceivedBytes())))
        }
      }
    })
  }

  /** Open a completed download with the OS default app and mark it seen (the
   * status-bar badge counts unseen completions). Resolves false when the id is
   * unknown, the download did not complete, or the file is gone. Backs both the
   * open-download command and the download page's Open button. */
  private async openDownloadById(id: string): Promise<boolean> {
    const record = this.downloadTracker.get(id)
    if (!record || record.state !== 'completed' || !existsSync(record.savePath)) return false
    // shell.openPath resolves '' on success, or an error string.
    const ok = (await shell.openPath(record.savePath)) === ''
    if (ok) this.markDownloadSeen(id)
    return ok
  }

  /** Reveal a download in the OS file manager and mark it seen. False when the
   * id is unknown or the file is gone. Backs both the reveal-download command
   * and the download page's Reveal button. */
  private revealDownloadById(id: string): boolean {
    const record = this.downloadTracker.get(id)
    if (!record || !existsSync(record.savePath)) return false
    shell.showItemInFolder(record.savePath)
    this.markDownloadSeen(id)
    return true
  }

  /** Acknowledge a download: drop it from the status bar's unseen badge and
   * refresh the bar. */
  private markDownloadSeen(id: string): void {
    const record = this.downloadTracker.get(id)
    if (!record || record.seen) return
    this.downloadTracker.update(id, { seen: true }, Date.now())
    this.broadcastToProfile(record.profileId, 'mira:downloads-changed')
  }

  /** True while `wc` has never rendered a document — a fresh tab whose only
   * navigation was handed off as a download (Chromium aborts the load, so the
   * committed URL stays empty). The home/error pages are data: URLs and count
   * as content. */
  private isBlankTabContents(wc: WebContents): boolean {
    const url = wc.getURL()
    return url === '' || url === 'about:blank'
  }

  /** The tab id owning `wc` across every open window, or null (a popup, a view
   * already torn down…). */
  private tabIdOfAnyWindow(wc: WebContents): string | null {
    for (const pw of this.openById.values()) {
      const id = this.tabIdForWebContents(pw, wc)
      if (id) return id
    }
    return null
  }

  /** React to a geolocation permission request from the REAL macOS authorization
   * status (read via the native addon): fire the native prompt when undetermined,
   * open Settings when genuinely denied, and — crucially — do NOTHING when it's
   * already authorized. The pure branch logic is decideLocationAction; the flags
   * keep prompt/Settings to once per run. */
  private maybeHandleLocation(permission: string): void {
    const action = decideLocationAction(
      permission,
      process.platform,
      locationAuthStatus(),
      this.locationSettingsOpened
    )
    if (action === 'prompt') {
      if (this.locationPromptRequested) return
      this.locationPromptRequested = true
      requestLocationAuthorization()
    } else if (action === 'open-settings') {
      this.locationSettingsOpened = true
      this.openLocationSettings()
    }
  }

  /** Open the system Location Services pane. Returns whether there was one to open
   * (only macOS gates a granted geolocation behind an OS tick). Reached both from
   * maybeNudgeLocation and from the `open-location-settings` command on the bus. */
  private openLocationSettings(): { opened: boolean } {
    const url = locationSettingsUrl(process.platform)
    if (!url) return { opened: false }
    shell.openExternal(url).catch((error) => console.error('[mira] open location settings', error))
    return { opened: true }
  }

  /** Show a window without activating the app AND without covering the user's
   * frontmost window: order it in directly below that window. Falls back to
   * showInactive (on top, keyboard untouched) when the addon is unavailable, the
   * window server does not know the window yet, or there is nothing to hide
   * behind. */
  private showBehind(window: BrowserWindow): void {
    const wid = parseWindowNumber(window.getMediaSourceId())
    const anchor = wid === undefined ? undefined : belowAnchor(onScreenWindows(), wid)
    if (wid !== undefined && anchor !== undefined && orderWindowBelow(wid, anchor)) return
    window.showInactive()
  }

  /** Put a restored window back on the virtual desktop it was saved on: resolve
   * the persisted index ("2nd desktop of display X") against the LIVE Spaces
   * layout, then ask the window server to move the window there. Every step
   * degrades to a no-op (no addon, display gone, desktop removed, already on
   * the target desktop), so this is safe to call twice. */
  private applySavedSpace(window: BrowserWindow, bounds: PersistedBounds): void {
    if (bounds.spaceIndex === undefined) return
    const wid = parseWindowNumber(window.getMediaSourceId())
    if (wid === undefined) return
    const target = resolveTargetSpaceId(spacesLayout(), bounds.displayId, bounds.spaceIndex)
    if (target === undefined) return
    moveWindowToSpace(wid, target)
  }

  /** The window's live geometry, or its last saved geometry once it is destroyed
   * (the 'closed' path can no longer read the native window). Uses getNormalBounds
   * so a maximized/fullscreen window still records the rectangle to restore to. */
  private currentBounds(pw: ProfileWindow): PersistedBounds | undefined {
    if (pw.window.isDestroyed()) return this.savedEntry(pw)?.bounds
    // x/y/width/height are the NORMAL (un-maximized) rectangle, so restore lands the
    // window back at its restore size. But the DISPLAY is detected from the CURRENT
    // visible bounds, not the normal rect: Mira is frameless, so dragging a maximized
    // window to another monitor need not un-maximize it — getNormalBounds() then stays
    // a stale rectangle on the OLD display, while getBounds() tracks where the window
    // actually is. Using the live position for displayId is what makes a maximized
    // window reopen on the monitor it was moved to (see create()'s maximize path).
    const b = pw.window.getNormalBounds()
    const display = screen.getDisplayMatching(pw.window.getBounds())
    // Which virtual desktop (Space) the window is on. Undefined when the window
    // server can't say (fullscreen — its own Space —, addon unavailable): then
    // keep the LAST saved value rather than erase it, so a window that was on
    // desktop 2 and got fullscreened still remembers desktop 2.
    const wid = parseWindowNumber(pw.window.getMediaSourceId())
    const location =
      wid === undefined ? undefined : windowSpaceLocation(spacesLayout(), windowSpaces(wid))
    const spaceIndex = location?.spaceIndex ?? this.savedEntry(pw)?.bounds?.spaceIndex
    return {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      maximized: pw.window.isMaximized(),
      fullScreen: pw.window.isFullScreen(),
      displayId: display.id,
      ...(spaceIndex !== undefined ? { spaceIndex } : {})
    }
  }

  /** Swallow Chromium's programmatic app activation for a short window. Armed
   * around a BACKGROUND navigation commit: a page that reloads itself (dev-server
   * HMR full reload, meta-refresh, JS redirect) makes Chromium re-focus the
   * renderer widget ~25 ms after commit, which activates the app and jumps Mira in
   * front of the user's editor. The native swizzle only blocks OUR activate()
   * call, never a user's Cmd-Tab / dock / window click, so drawing the suppression
   * a bit wide is safe. Re-arming pushes the disarm out; a 500 ms tail comfortably
   * covers the post-commit activation at any load speed. */
  private suppressActivationBriefly(): void {
    setActivationSuppressed(true)
    if (this.activationSuppressTimer) clearTimeout(this.activationSuppressTimer)
    this.activationSuppressTimer = setTimeout(() => {
      this.activationSuppressTimer = null
      setActivationSuppressed(false)
    }, 500)
  }

  /** Cancel any active suppression at once — called when a window genuinely gains
   * focus (the user brought Mira forward), so a pending tail never eats a real
   * activation. */
  private endActivationSuppression(): void {
    if (this.activationSuppressTimer) {
      clearTimeout(this.activationSuppressTimer)
      this.activationSuppressTimer = null
    }
    setActivationSuppressed(false)
  }

  /** Wipe a profile's camera picker skip list. Returns false on failure: the caller
   * finishes the rest of its wipe, then reports it. */
  private wipePickerSkips(profileId: string, wipe: (skips: PickerSkipStore) => void): boolean {
    try {
      wipe(pickerSkipsFor(app.getPath('userData'), profileId))
      return true
    } catch (error) {
      console.warn('[mira] camera picker skip list: wipe failed', (error as Error).name)
      return false
    }
  }

  /** Mirror a tab's live page state (title / url / favicon) into its metadata and
   * push the refreshed strip to the chrome. */
  /** Tail a tab's web-page console into the per-tab ring buffer. Two CDP sources
   * cover the whole DevTools Console: `Runtime` (the page's own console.* calls +
   * uncaught exceptions) and `Log` (browser-emitted lines the page never logged
   * itself — failed loads / 403, CORS blocks, CSP, deprecations).
   *
   * Mira already attaches a CDP debugger to every content view for the stealth
   * shim (stealth.ts, synchronously on web-contents-created, before this runs),
   * so we only ENABLE those two domains and subscribe to messages — never attach
   * or detach (that would fight stealth / exec-js on the shared transport). The
   * enables are idempotent and best-effort; re-asserted once after the first load
   * in case the attach hadn't landed when a freshly-created view's first sync
   * load committed.
   *
   * The tab's own target is only HALF the console: a cross-origin iframe runs in
   * its own renderer process and is a separate CDP target, so nothing it logs
   * reaches these two enables. `Target.setAutoAttach` closes that hole — each
   * child target (frame or worker) announces itself with its own sessionId, and
   * the same two domains are enabled on it, feeding the same per-tab buffer. See
   * the OOPIF section of page-console.ts for why this matters (a payment iframe
   * that fails to render logs where nobody was listening). `flatten: true` is what
   * makes Electron deliver child messages on this same transport with a sessionId;
   * `waitForDebuggerOnStart: false` keeps new frames running (a paused target
   * would hang the page). Re-armed per child so nested cross-origin frames are
   * reached too. */
  private wirePageConsole(tabId: string, wc: WebContents): void {
    const enable = (sessionId?: string): void => {
      if (!wc.debugger.isAttached()) return
      const send = (method: string, params: object = {}): void => {
        wc.debugger.sendCommand(method, params, sessionId).catch(() => {})
      }
      send('Runtime.enable')
      send('Log.enable')
      send('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true
      })
    }
    enable()
    wc.once('did-finish-load', () => enable())
    wc.debugger.on('message', (_event, method, params) => {
      const childSession = attachedSessionId(method, params)
      if (childSession) return enable(childSession)
      const draft = draftFromCdpMessage(method, params)
      if (draft) this.pageConsole.record(tabId, draft)
    })
  }

  private wireView(initialPw: ProfileWindow, tabId: string, wc: WebContents): void {
    // Tail this tab's page console into the ring buffer (read by get-console).
    // Frame tracking first: the console wiring's Runtime.enable / auto-attach
    // replies are what announce the frames that already exist (frame-cdp.ts).
    trackFrames(wc)
    this.wirePageConsole(tabId, wc)
    wireFreezeWatchdog(wc, () => this.mediaPicker?.skipsForSession(wc.session) ?? null)
    // Resolve the window that OWNS this tab at event time, not the one it was born
    // in: a torn-off tab keeps these handlers but now lives in another window (see
    // detach-tab / ownerOf). Falls back to the birth window while the strip is
    // momentarily inconsistent (mid-attach).
    const owner = (): ProfileWindow => this.ownerOf(tabId) ?? initialPw
    // Remember that the keyboard is on the PAGE, so a later app switch back to
    // Mira gives it to the page again instead of the chrome (focus-restore.ts).
    wc.on('focus', () => (owner().focusTarget = 'page'))
    const patch = (p: Partial<Omit<TabMeta, 'id'>>): void => {
      const pw = owner()
      // Page events are exactly what `updatedAt` measures, so they carry a clock.
      pw.state = updateTab(pw.state, tabId, p, Date.now())
      // Page events (title / favicon / in-page nav) fire in bursts. Coalesce the
      // strip push and the disk write so a page load is one push + one write,
      // not one per event — both schedulePush and saveSession are debounced.
      this.schedulePush(pw, tabId)
      // Persist url/title/favicon changes so a restart restores the live pages.
      this.saveSession(pw)
      // A navigation (new url) or a title arriving for the current page feeds the
      // global browsing history. recordVisit dedups by url and skips non-web urls.
      if ('url' in p || 'title' in p) {
        const t = pw.state.tabs.find((x) => x.id === tabId)
        if (t) this.dataFor(pw.id).recordVisit(t.url, t.title)
      }
    }
    // The home page is a blank tab: keep its stored url (and the address bar) empty
    // rather than mirroring the long data: URL Chromium actually loaded. Same idea
    // for the error page: the address bar keeps the URL that FAILED (so the user
    // can edit and retry it), not the error page's data: URL — and for the download
    // page: the address bar keeps the URL the file came from (downloadDocSource,
    // set by trackDownload when it takes a blank tab over).
    let failedUrl = ''
    const mirrorUrl = (navUrl: string): string =>
      isBlockedPageUrl(navUrl)
        ? (blockedPageMirror(navUrl, this.proxyBlockedUrl.get(tabId)) ?? '')
        : isMiraHomeUrl(navUrl)
        ? ''
        : isMiraErrorUrl(navUrl)
          ? failedUrl
          : isMiraDownloadUrl(navUrl)
            ? (this.downloadDocSource.get(tabId) ?? '')
            : navUrl
    // The download page's Open / Reveal buttons navigate to a private mira-dl:
    // URL (an unprivileged page cannot call the command registry): intercept it,
    // run the action, and let everything else navigate normally.
    wc.on('will-navigate', (e, navUrl) => {
      // The error page's Retry button goes through the same private-URL trick:
      // main re-loads the failed URL itself, because the page (a data: URL)
      // is not allowed to navigate to a file:// target on its own.
      if (isRetryUrl(navUrl)) {
        e.preventDefault()
        const retry = this.errorRetryUrl.get(tabId)
        const retryBlocked = retry !== undefined ? this.proxyBlock(owner().id, retry) : null
        if (retryBlocked && retry !== undefined) {
          console.error(`[proxy] retry refused: ${retryBlocked}`)
          this.proxyBlockedUrl.set(tabId, retry)
          wc.loadURL(blockedPageUrl(retryBlocked, retry)).catch(() => {})
        } else if (retry !== undefined) {
          wc.loadURL(retry).catch((error) => {
            console.error('[mira] error page: retry failed', error)
          })
        }
        return
      }
      const action = parseDownloadActionUrl(navUrl)
      if (!action) return
      e.preventDefault()
      if (action.action === 'open') void this.openDownloadById(action.id)
      else this.revealDownloadById(action.id)
    })
    // The tab's own renderer dying used to be invisible too: no handler existed
    // anywhere in main. Chromium reuses and retires processes constantly, so only
    // an abnormal end is logged (frame-trace.ts isExpectedExit).
    wc.on('render-process-gone', (_e, details) => {
      if (isExpectedExit(details.reason)) return
      console.error(processGoneLine(`tab ${tabId}`, details))
    })
    wc.on('page-title-updated', (_e, title) => patch({ title }))
    // Typed text keeps a tab out of auto-sleep until its page is replaced.
    wc.on('before-input-event', (_e, input) => {
      if (isTypingInput(input)) this.typedTabs.add(tabId)
    })
    wc.on('did-navigate', (_e, navUrl) => {
      this.typedTabs.delete(tabId)
      // A commit that is NOT the error page means the tab left the failure
      // behind (the retry worked, or the user went elsewhere): forget it, so a
      // later reload reloads the page that is actually on screen.
      if (!isMiraErrorUrl(navUrl)) this.errorRetryUrl.delete(tabId)
      const mirrored = mirrorUrl(navUrl)
      // Left the explanation page: the intended URL is no longer pending.
      if (!isBlockedPageUrl(navUrl)) this.proxyBlockedUrl.delete(tabId)
      patch({ url: mirrored })
    })
    // A failed main-frame load (DNS failure, refused connection, timeout…) would
    // leave a blank void: show Mira's error page instead. ERR_ABORTED (-3) is not
    // a failure — it fires when a load is superseded (stop, quick re-navigation).
    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (isAbortedLoad(errorCode)) return
      // A subframe gets no error page — replacing an iframe's content is the
      // page's call, not the browser's — but it no longer disappears in silence:
      // trace it so an empty payment/auth widget is diagnosable (frame-trace.ts).
      if (!isMainFrame) {
        console.warn(
          subframeFailureLine({ url: validatedURL, errorCode, errorDescription }),
          `tab ${tabId}`
        )
        return
      }
      failedUrl = validatedURL
      // Remembered per tab so reload / hard-reload / the Retry button can go back
      // to the page the user asked for instead of re-rendering the error page.
      this.errorRetryUrl.set(tabId, validatedURL)
      const errProfile = findById(this.profiles, owner().id)
      wc.loadURL(
        errorPageUrl({
          url: validatedURL,
          errorCode,
          errorDescription,
          ...(errProfile ? { theme: this.resolveTheme(errProfile) } : {})
        })
      )
        .then(() => {
          // Drop the dead entry behind the error page so Back reaches the page
          // before it instead of re-failing in a loop (failedEntryIndexToDrop).
          if (wc.isDestroyed()) return
          const nav = wc.navigationHistory
          const index = failedEntryIndexToDrop(
            nav.getAllEntries(),
            nav.getActiveIndex(),
            validatedURL
          )
          if (index >= 0) nav.removeEntryAtIndex(index)
          this.pushTabs(owner())
        })
        .catch(() => {})
    })
    wc.on('did-navigate-in-page', (_e, navUrl, isMainFrame) => {
      if (isMainFrame) patch({ url: mirrorUrl(navUrl) })
    })
    // Keep a page that reloads ITSELF (dev-server HMR full reload, meta-refresh,
    // JS redirect) from dragging the whole app to the foreground on macOS. Chromium
    // re-focuses the renderer widget on the commit, which activates the app even
    // while Mira sits in the background. Arm the native activation suppression only
    // when the owner window is NOT focused (a foreground navigation the user drove
    // must activate normally): from the navigation START (before the commit) and
    // re-armed at the commit, so the 500 ms tail covers the post-commit activation
    // whatever the load speed. See suppressActivationBriefly / mac-activation.ts.
    const armIfNeeded = (nav: NavKind): void => {
      const pw = owner()
      if (!pw.window.isDestroyed() && shouldSuppressActivation(nav, pw.window.isFocused())) {
        this.suppressActivationBriefly()
      }
    }
    wc.on('did-start-navigation', (details) => armIfNeeded(details))
    // Re-arm at the commit too: on a slow load the commit lands after the tail
    // armed at navigation start has already expired, and the activation fires from
    // the commit — so the freshest 500 ms window must start here. did-navigate is
    // always a cross-document main-frame commit.
    wc.on('did-navigate', () => armIfNeeded({ isMainFrame: true, isSameDocument: false }))
    wc.on('page-favicon-updated', (_e, favicons) => {
      const icon = favicons?.[0] ?? null
      const id = owner().id
      // A proxied profile's icon never reaches the chrome as a remote URL (the
      // chrome session would fetch it from the home IP): see faviconForChrome.
      if (!icon || !this.wantsProxy(id)) {
        patch({ favicon: icon })
        return
      }
      void this.faviconForChrome(id, wc.session, icon).then((safe) => {
        if (!wc.isDestroyed()) patch({ favicon: safe })
      })
    })
    // A tab starting or stopping sound: refresh the strip so the sidebar speaker
    // icon and the toolbar audio button track it. audible is not stored on the tab
    // (it is read live from the view in tabInfos), so this only needs to push —
    // not patch/persist. schedulePush coalesces bursts (ad start/stop, autoplay).
    // Both transitions also stamp lastAudibleAt (start = sound now, stop = the last
    // moment it made sound) for the Settings "Audio" history. updateTab gets no
    // clock, so this never bumps updatedAt (sound is not a page change).
    wc.on('audio-state-changed', () => {
      const pw = owner()
      pw.state = updateTab(pw.state, tabId, { lastAudibleAt: Date.now() })
      this.saveSession(pw)
      this.schedulePush(pw, tabId)
    })
    // Only the active toolbar needs immediate spinner transitions. A background
    // restore can start dozens of loads together, so batch those by window.
    const loadingChanged = (): void => {
      const pw = owner()
      this.schedulePush(pw, tabId, pw.state.activeId === tabId)
    }
    wc.on('did-start-loading', loadingChanged)
    wc.on('did-stop-loading', loadingChanged)
    // Status-bar hover readout, browser-style. Two sources merged by reduceHover:
    // Chromium's native update-target-url reports the link under the cursor, and
    // the injected detector (installHoverReporter) reports JS-triggering controls
    // (buttons, onclick, javascript: anchors) that fire no navigation. Only the
    // active tab is visible, so hover can only come from it — push directly.
    let hover = EMPTY_HOVER
    const pushHover = (ev: HoverEvent): void => {
      hover = reduceHover(hover, ev)
      const pw = owner()
      if (!pw.window.isDestroyed()) pw.window.webContents.send('mira:hover-url', hoverText(hover))
    }
    wc.on('update-target-url', (_e, url) => pushHover({ type: 'target', url }))
    installHoverReporter(wc, (active) => pushHover({ type: 'js', active }))
    // Find-in-page match counts (Cmd+F). Chromium reports them asynchronously on
    // this event; forward the final tally to the chrome so the find bar can show
    // "n/m". Only the active tab is ever searched, so no tab filter is needed.
    wc.on('found-in-page', (_e, result) => {
      const pw = owner()
      if (!result.finalUpdate || pw.window.isDestroyed()) return
      pw.window.webContents.send('mira:find-result', {
        matches: result.matches,
        activeMatchOrdinal: result.activeMatchOrdinal
      })
    })
    // A page element going fullscreen (a video's ⛶ button) should feel like real
    // fullscreen: hide both side panels and stretch the view over the whole window
    // — Chromium only fills the view's own bounds (pitfall #1), so without this the
    // toolbar / status bar / panels would frame the "fullscreen" video.
    wc.on('enter-html-full-screen', () => this.enterHtmlFullScreenIn(owner(), tabId))
    wc.on('leave-html-full-screen', () => this.leaveHtmlFullScreenIn(owner()))
    // A tab closed or discarded mid-fullscreen never emits leave: restore then too.
    wc.on('destroyed', () => {
      const pw = owner()
      if (pw.htmlFullScreen?.tabId === tabId) this.leaveHtmlFullScreenIn(pw)
      this.downloadDocSource.delete(tabId)
      this.errorRetryUrl.delete(tabId)
      // Drop the dead view from the map. The close/discard paths already delete
      // it, but a view can die on its own (renderer crash, a view torn down
      // underneath us): leaving it behind marked the tab "loaded" while every
      // page-bound command on it failed — and any live read of its webContents
      // was a crash waiting for the next push (see liveContents).
      const view = pw.views.get(tabId)
      // Only drop OUR dead view: a tear-off or a re-materialize may already have
      // put a LIVE view under this id, and that one must stay.
      if (view && !isLiveContents(view.webContents)) {
        pw.views.delete(tabId)
        this.schedulePush(pw, tabId)
      }
    })
  }

  /** The active tab's page entered HTML fullscreen: snapshot the panels, hide
   * them, and arm the episode (layout() then gives this tab the whole window).
   * The panels are hidden through the normal toggle paths so the chrome
   * re-renders — but BEFORE arming, so the forced hide is not recorded as a
   * user toggle (only toggles made during the episode overwrite the snapshot). */
  private enterHtmlFullScreenIn(pw: ProfileWindow, tabId: string): void {
    if (pw.htmlFullScreen || pw.state.activeId !== tabId) return
    const snapshot = { tabsCollapsed: pw.panelCollapsed, skillPaneOpen: pw.skillPane.open }
    this.toggleTabsPanelIn(pw, true)
    this.setSkillPaneIn(pw, { ...pw.skillPane, open: false })
    // Remember whether the WINDOW was already fullscreen before the page asked:
    // Chromium fullscreens it for the page, and only we know whether that state
    // was the user's doing or the video's (see leaveHtmlFullScreenIn).
    pw.htmlFullScreen = enterFullScreen(tabId, snapshot, pw.window.isFullScreen())
    this.layout(pw)
  }

  /** HTML fullscreen ended: put the panels back — to their pre-fullscreen state,
   * or to whatever the user toggled them to during the episode (last change
   * wins). Idempotent: a no-op when no episode is live. */
  private leaveHtmlFullScreenIn(pw: ProfileWindow): void {
    if (!pw.htmlFullScreen) return
    const restore = exitFullScreen(pw.htmlFullScreen)
    const leaveWindowFullScreen = shouldLeaveWindowFullScreen(pw.htmlFullScreen)
    // Disarm BEFORE reapplying, so the restore toggles are not recorded as
    // during-episode changes.
    pw.htmlFullScreen = null
    this.toggleTabsPanelIn(pw, restore.tabsCollapsed)
    this.setSkillPaneIn(pw, { ...pw.skillPane, open: restore.skillPaneOpen })
    // Bring the window out of native fullscreen when the page is what put it
    // there. Chromium does this itself on a normal exit, but NOT when the tab
    // dies mid-fullscreen (closed or discarded during a video): the window then
    // stayed fullscreen for good — nothing else takes it back, the flag is
    // persisted with the session, and it came back fullscreen at every launch.
    if (leaveWindowFullScreen && !pw.window.isDestroyed()) {
      // Also cancel a pending ENTER: isFullScreen() can still be false here.
      // Persist only once the native transition settles, while the window lives.
      void this.setWindowFullScreenIn(pw, false).catch((error) => {
        if (!pw.window.isDestroyed()) console.error('[mira] leaving HTML fullscreen:', error)
      })
    }
  }

  /** A deferred script can hold dom-ready long after the page could paint.
   * Reveal only the active view at the first main-frame navigation commit.
   * Keep the existing readiness gate for underlays and the error/timeout fallback. */
  private trackWaking(tabId: string, wc: WebContents): void {
    this.wakingTabs.set(tabId, wc)
    this.committedTabs.delete(tabId)
    const commit = (): void => {
      if (this.wakingTabs.get(tabId) !== wc) return
      this.committedTabs.add(tabId)
      const pw = this.ownerOf(tabId)
      if (pw?.state.activeId === tabId) this.layout(pw)
      if (pw) this.schedulePush(pw, tabId)
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const failed = (
      _event: Electron.Event,
      code: number,
      _description: string,
      _url: string,
      mainFrame: boolean
    ): void => {
      // A subframe failure or a superseded request cannot authorize underlays.
      if (mainFrame && !isAbortedLoad(code)) done()
    }
    const done = (): void => {
      if (timer) clearTimeout(timer)
      timer = null
      if (!wc.isDestroyed()) {
        wc.off('did-navigate', commit)
        wc.off('destroyed', done)
        wc.off('dom-ready', done)
        wc.off('did-stop-loading', done)
        wc.off('did-fail-load', failed)
        wc.off('render-process-gone', done)
      }
      if (this.wakingTabs.get(tabId) !== wc) return
      this.wakingTabs.delete(tabId)
      const committed = this.committedTabs.delete(tabId)
      const pw = this.ownerOf(tabId)
      if (!pw) return
      if ((!committed && pw.state.activeId === tabId) || pw.inputUnderlay.has(tabId)) {
        this.layout(pw)
      }
      if (!committed) this.schedulePush(pw, tabId)
    }
    wc.once('did-navigate', commit)
    wc.once('dom-ready', done)
    wc.once('did-stop-loading', done)
    wc.on('did-fail-load', failed)
    wc.once('render-process-gone', done)
    wc.once('destroyed', done)
    timer = setTimeout(done, WAKING_MAX_MS)
  }

  /** Show or hide a tab's view, taking the window's sleep into account. A view
   * whose webContents is already gone has nothing to put to sleep (liveContents). */
  private showView(view: WebContentsView, shown: boolean, asleep: boolean): void {
    const wc = view.webContents as WebContents | undefined
    if (!wc || wc.isDestroyed()) view.setVisible(shown)
    else applyPageSleep(view, shown, asleep)
  }

  /** A script is about to use this tab: if its window is covered, its pages are
   * woken and stay awake for a while (covered-sleep.ts). */
  private wakeForScript(tabId: string): void {
    this.ownerOf(tabId)?.coverSleep.touch()
  }

  private layout(pw: ProfileWindow, geometryOnly = false): void {
    if (pw.window.isDestroyed()) return
    // Underlays belong to the active tab they were made under: a tab switch
    // drops them all (underlaysSurvive).
    if (pw.inputUnderlay.size > 0 && !underlaysSurvive(pw.underlayActiveId, pw.state.activeId)) {
      // A resize may race a tab switch. Hide the previous underlays too.
      geometryOnly = false
      pw.inputUnderlay.clear()
      pw.underlayActiveId = null
    }
    const { width, height } = pw.window.getContentBounds()
    // Panel widths are live (resizable): read the current settings, not the
    // startup deps, so a drag repositions the web view immediately.
    const x = pw.panelCollapsed ? 0 : this.appSettings.sidebarWidth
    // Zen (focus) mode hides the toolbar AND the status bar: the chrome removes
    // both from the DOM (App.tsx), so the native view must fill the space they
    // left — start at y=0 and take the full window height.
    const topChrome = pw.chromeHidden ? 0 : this.deps.toolbarHeight
    // The status bar sits at the very bottom of the chrome; leave room for it so
    // the native view doesn't cover it (see the native pitfalls in .claude/rules/main-native-gotchas.md) — unless
    // zen mode hid it too.
    const verticalChrome = pw.chromeHidden ? 0 : this.deps.toolbarHeight + this.deps.statusBarHeight
    // The skill pane, when open, sits on the RIGHT: shrink the view's width by it
    // so the pane is beside the page, not hidden behind the native layer.
    const paneRight = pw.skillPane.open ? this.appSettings.skillPaneWidth : 0
    const bounds = {
      x,
      y: topChrome,
      width: Math.max(0, width - x - paneRight),
      height: Math.max(0, height - verticalChrome)
    }
    // A tab in HTML fullscreen (video) owns the WHOLE window: no toolbar, no
    // status bar, no panels — Chromium only fills the view's bounds, so the
    // stretch must happen here (its docked DevTools is hidden meanwhile).
    // Only while both panels are hidden: reopening one DURING fullscreen
    // (Cmd+B / Cmd+J) falls back to the normal layout so the panel is actually
    // visible — the page stays fullscreen within its shrunk bounds.
    const panelsHidden = pw.panelCollapsed && !pw.skillPane.open
    const fullScreenTabId = panelsHidden ? (pw.htmlFullScreen?.tabId ?? null) : null
    // Resizing changes no visibility. Only the active view and live input
    // underlays can need new bounds, regardless of how many tabs are loaded.
    const ids = geometryOnly ? [pw.state.activeId, ...pw.inputUnderlay] : pw.views.keys()
    const activeHasView = this.activeCanCoverUnderlay(pw)
    for (const id of ids) {
      if (!id) continue
      const view = pw.views.get(id)
      if (!view) continue
      // While the palette OR the media gallery is open, every view is hidden so
      // the chrome overlay is visible over what would otherwise be the page (see
      // paletteOpen / mediaGalleryOpen).
      const overlayOpen = pw.paletteOpen || pw.mediaGalleryOpen
      const active = id === pw.state.activeId && !overlayOpen
      // A tab that became active is no longer an underlay (input-underlay.ts).
      if (id === pw.state.activeId) pw.inputUnderlay.delete(id)
      const underlaid = pw.inputUnderlay.has(id)
      const shown = viewShown({
        isActive: id === pw.state.activeId,
        underlaid,
        activeHasView,
        overlayOpen,
        waking: this.wakingTabs.has(id),
        committed: this.committedTabs.has(id)
      })
      if (!geometryOnly) this.showView(view, shown, pw.coverSleep.asleep)
      // An underlaid tab keeps the plain page bounds: it sits under the active
      // view, live for scripted input, and its own DevTools stays hidden.
      if (shown && !active) view.setBounds(bounds)
      if (active && id === fullScreenTabId) {
        view.setBounds({ x: 0, y: 0, width, height })
        if (!geometryOnly) pw.devtools.get(id)?.setVisible(false)
        continue
      }
      // A tab may have a docked DevTools inspector (bound to its own webContents).
      // Only the active tab shows both; inactive tabs keep theirs but hidden.
      const devtools = pw.devtools.get(id)
      if (active && devtools) {
        // Split the page area: page on the left, inspector docked on the right.
        const split = dockRight(bounds)
        view.setBounds(split.page)
        devtools.setBounds(split.devtools)
        if (!geometryOnly) devtools.setVisible(true)
      } else {
        if (active) view.setBounds(bounds)
        if (!geometryOnly) devtools?.setVisible(false)
      }
    }
    this.syncKovaPane(pw)
  }

  /** True when the skill pane is an embedded Kova terminal (kova-pane.ts). */
  private terminalMode(): boolean {
    return terminalModeOn({
      addonAvailable: kovaAvailable(),
      provider: this.appSettings.llm.provider
    })
  }

  /** Place, show or hide this window's terminal view to match the pane, the
   * chrome overlays and the measured rect. The view is native, ABOVE the chrome
   * DOM: it hides under the palette and the media gallery. Hands it the keyboard
   * once shown after an open. */
  private syncKovaPane(pw: ProfileWindow): void {
    if (pw.kovaPaneId === null || pw.window.isDestroyed()) return
    const shown = terminalShown({
      paneOpen: pw.skillPane.open,
      paletteOpen: pw.paletteOpen,
      mediaGalleryOpen: pw.mediaGalleryOpen,
      rect: pw.kovaRect
    })
    kovaPaneShow(pw.kovaPaneId, shown ? pw.kovaRect : null)
    if (shown && pw.kovaFocusPending) {
      pw.kovaFocusPending = false
      kovaPaneFocus(pw.kovaPaneId)
    }
  }

  /** Create this window's terminal (hidden until the chrome measures its area),
   * running an interactive claude, with `initialPrompt` as its first message.
   * False when it could not be created (the caller falls back to the chat). */
  private createKovaPane(pw: ProfileWindow, initialPrompt?: string): boolean {
    if (pw.window.isDestroyed()) return false
    const wid = parseWindowNumber(pw.window.getMediaSourceId())
    if (wid === undefined) return false
    setKovaExitHandler((id) => this.onKovaPaneExited(id))
    const id = kovaPaneNew(wid, {
      cwd: resolveTerminalCwd(findById(this.profiles, pw.id)?.terminalCwd, homedir(), isDirectory),
      ...buildClaudeLaunch(initialPrompt, process.env)
    })
    if (id === null) return false
    pw.kovaPaneId = id
    pw.kovaFocusPending = true
    return true
  }

  /** claude exited (exec'd, so the shell is gone too): free the pane and close
   * the skill pane; the next open starts a fresh session. */
  private onKovaPaneExited(id: number): void {
    for (const pw of this.openById.values()) {
      if (pw.kovaPaneId !== id) continue
      this.endKovaSessionIn(pw)
    }
  }

  /** End this window's terminal session: free the pane (its claude is killed),
   * close the skill pane and hand the keyboard back to the page. The next open
   * starts a fresh session. False when no session lives in this window. */
  private endKovaSessionIn(pw: ProfileWindow): boolean {
    if (pw.kovaPaneId === null) return false
    kovaPaneFree(pw.kovaPaneId)
    pw.kovaPaneId = null
    pw.kovaFocusPending = false
    if (pw.skillPane.open) this.setSkillPaneIn(pw, { ...pw.skillPane, open: false })
    if (!pw.window.isDestroyed()) this.focusActivePageIn(pw)
    return true
  }

  /** True when this window's terminal view holds the keyboard (Cmd+W target). */
  private terminalFocusedIn(pw: ProfileWindow): boolean {
    return pw.kovaPaneId !== null && kovaPaneIsFocused(pw.kovaPaneId)
  }

  /** Terminal mode: open this window's pane and hand `text` to claude — as the
   * first message of a new session, or pasted (not submitted) into the running
   * one. False in chat mode or when the terminal could not start. */
  private typeInTerminalIn(pw: ProfileWindow, text: string): boolean {
    if (!this.terminalMode()) return false
    if (pw.kovaPaneId === null) {
      if (!this.createKovaPane(pw, text)) return false
    } else {
      // One line, no control character, no Enter sent after it (how a pasted
      // printable text affects Claude Code's permission menu is not measured).
      kovaPanePaste(pw.kovaPaneId, terminalText(text))
      pw.kovaFocusPending = true
    }
    this.setSkillPaneIn(pw, { ...pw.skillPane, open: true })
    this.syncKovaPane(pw)
    return true
  }

  /** Quit: free every terminal and wait for their claude to die. */
  shutdownKova(): void {
    for (const pw of this.openById.values()) pw.kovaPaneId = null
    kovaShutdown()
  }

  /** Open / close / toggle the command palette overlay in `pw`. Hides the active
   * view (via layout) so the chrome overlay is visible, focuses the chrome so it
   * receives keystrokes (the page held focus), and tells the chrome to render or
   * dismiss the overlay. Idempotent — re-asserting the same state is a no-op push. */
  private setPaletteOpenIn(
    pw: ProfileWindow,
    open?: boolean,
    mode: PaletteMode = 'launcher',
    query = ''
  ): { open: boolean } {
    const next = open ?? !pw.paletteOpen
    pw.paletteOpen = next
    this.layout(pw)
    if (!pw.window.isDestroyed()) {
      if (next) pw.window.webContents.focus()
      // The chrome needs the mode (launcher vs address) and the seeded query to
      // render the right palette; they only matter when opening.
      pw.window.webContents.send('mira:toggle-palette', { open: next, mode, query })
    }
    return { open: next }
  }

  /** Set the skill pane state in `pw`: store it, re-layout (shrinks the web view's
   * width when open, restores it when closed), and push the state to the chrome so
   * it renders / hides the pane. The single path for both showSkillPane and close. */
  private setSkillPaneIn(pw: ProfileWindow, input: SkillPaneState): void {
    const opening = input.open && !pw.skillPane.open
    // Terminal mode is decided here, on every push, so the chrome renders the
    // right body (chat or the terminal's frame).
    const terminal = this.terminalMode()
    if (terminal && opening) {
      // First open: start the claude session. A failure falls back to the chat.
      if (pw.kovaPaneId !== null || this.createKovaPane(pw)) pw.kovaFocusPending = true
    }
    // The terminal frame only when a session actually lives in this window.
    const state: SkillPaneState = { ...input, terminal: terminal && pw.kovaPaneId !== null }
    pw.skillPane = state
    // Toggled during HTML fullscreen: the new state becomes the restore target
    // (the user's last word wins over the pre-fullscreen snapshot).
    if (pw.htmlFullScreen) {
      pw.htmlFullScreen = panelChanged(pw.htmlFullScreen, { skillPaneOpen: state.open })
    }
    this.layout(pw)
    if (!pw.window.isDestroyed()) {
      // On open, hand keyboard focus to the chrome (the page likely holds it)
      // so the pane's prompt box can grab it — same move as the palette.
      // In terminal mode the terminal view takes the keyboard instead, once the
      // chrome has measured its area (syncKovaPane).
      if (opening && !state.terminal) pw.window.webContents.focus()
      pw.window.webContents.send('mira:skill-pane', state)
    }
  }

  /** The dragging chrome already updated CSS. All other windows need the
   * widths too, including collapsed panels that might open later. */
  private applyPanelWidths(panel: 'sidebar' | 'pane', sender: ProfileWindow | null): void {
    const { sidebarWidth, skillPaneWidth } = this.appSettings
    for (const pw of this.openById.values()) {
      if (pw.window.isDestroyed()) continue
      if (pw !== sender) {
        pw.window.webContents.send('mira:panel-widths', { sidebarWidth, skillPaneWidth })
      }
      if (panel === 'sidebar' ? !pw.panelCollapsed : pw.skillPane.open) this.layout(pw, true)
    }
    if (this.settingsSaveTimer) clearTimeout(this.settingsSaveTimer)
    this.settingsSaveTimer = setTimeout(() => {
      this.settingsSaveTimer = null
      this.deps.persistSettings(this.appSettings)
    }, 300)
  }

  /** Move keyboard focus from the (possibly just-created) web view back to the
   * chrome and ask it to focus the address bar. Needed because the active tab's
   * WebContentsView is a separate webContents that can hold focus. */
  private focusAddressBar(pw: ProfileWindow): void {
    if (pw.window.isDestroyed()) return
    pw.window.webContents.focus()
    pw.window.webContents.send('mira:focus-address-bar')
  }

  /** Do not let an early commit alone authorize an input underlay. */
  private activeCanCoverUnderlay(pw: ProfileWindow): boolean {
    const activeId = pw.state.activeId
    return !!activeId && pw.views.has(activeId) && !this.wakingTabs.has(activeId)
  }

  /** A tab's webContents ONLY if it is still alive. `pw.views` can hold a view
   * whose webContents is already gone: Electron nulls `view.webContents` once the
   * WebContents is destroyed, and a view can die without us removing it (a
   * renderer crash, or a transient view the extension layer tears down). Reading
   * `view.webContents.<anything>` then threw `Cannot read properties of undefined`
   * from inside a debounced pushTabs timer — an UNCAUGHT exception in main, i.e.
   * the whole browser down. Verified: Mira crashed on this exact line
   * (`isCurrentlyAudible`), 2.7 s after a webContents was destroyed by an
   * OAuth flow. Every live read of a view's webContents goes through here. */
  private liveContents(pw: ProfileWindow, tabId: string): WebContents | null {
    const wc = pw.views.get(tabId)?.webContents
    return isLiveContents(wc) ? wc : null
  }

  /** The tab strip augmented with each tab's lazy-load state (loaded vs asleep),
   * which lives natively — whether a WebContentsView exists — not in the metadata
   * (see materializeTab). The active tab is always loaded. */
  private tabInfos(pw: ProfileWindow, tabs: TabMeta[] = pw.state.tabs): TabInfo[] {
    const wantsProxy = this.wantsProxy(pw.id)
    return tabs.map((t) => ({
      ...t,
      // Rendered by the chrome (never proxied): a proxied profile only gets data:
      // icons (a restored tab may still carry a remote one from before).
      favicon: chromeSafeImageUrl(wantsProxy, t.favicon),
      loaded: pw.views.has(t.id),
      ...(pw.sidebarRows.pending(t.id) ? { sidebarPending: true } : {}),
      kind: t.id === pw.settingsTabId ? 'settings' : 'web',
      pinned: t.pinned === true,
      keepAwake: t.keepAwake === true,
      folderId: t.folderId ?? null,
      // Ages, epoch ms or null when unknown (see TabMeta). Null rather than 0 or
      // "now": a missing stamp must not read as a fresh tab to whoever is deciding
      // which tabs are stale enough to close.
      openedAt: t.openedAt ?? null,
      lastActiveAt: t.lastActiveAt ?? null,
      updatedAt: t.updatedAt ?? null,
      lastAudibleAt: t.lastAudibleAt ?? null,
      // Live audio state read straight from the native view (like `loaded` from
      // pw.views): true while the page emits sound. An asleep tab has no view, so
      // it is never audible. Refreshed by the audio-state-changed push (wireView).
      audible: this.liveContents(pw, t.id)?.isCurrentlyAudible() === true,
      // Live loading state, same source: true while the main frame is fetching a
      // page. Drives the toolbar reload spinner. An asleep tab has no view, so it
      // is never loading. Refreshed by the did-start/did-stop-loading push.
      loading: this.liveContents(pw, t.id)?.isLoadingMainFrame() === true,
      waking: this.wakingTabs.has(t.id) && !this.committedTabs.has(t.id),
      // Footprint of a tab past the heavy threshold, else null (refreshHeavyTabs).
      heavyBytes: this.heavyTabs.get(t.id) ?? null
    }))
  }

  /** Push the current tab strip (tabs, active id, panel state) to the chrome so
   * the sidebar re-renders. The renderer holds no tab state of its own. User
   * actions call this directly for immediacy; it also cancels any pending
   * debounced push (schedulePush) since it already sends the freshest state. */
  private pushTabs(pw: ProfileWindow): void {
    pw.tabUpdates.clear()
    if (pw.window.isDestroyed()) return
    const change = pw.sidebarRows.update(pw.state, pw.folders, pw.windowId)
    if (change) console.log(change)
    pw.window.webContents.send('mira:tabs-changed', {
      tabs: this.tabInfos(pw),
      activeId: pw.state.activeId,
      panelCollapsed: pw.panelCollapsed,
      // Zen mode rides the tabs channel (like panelCollapsed): both are chrome
      // layout bits, so the renderer learns to hide/show the bars for free.
      chromeHidden: pw.chromeHidden,
      // Folder metadata rides the same channel so the sidebar groups tabs by
      // folder and reflects collapse/rename without a separate poll.
      folders: pw.folders
    })
    // Every change of what is on screen funnels through here (tab switch,
    // navigation, title, folder move), so this is also where outside subscribers
    // learn about it. The feed drops the publishes that changed nothing, which is
    // most of them — this channel also carries audio and loading state.
    this.publishFocus()
  }

  /** What an outside observer sees right now: the active tab of the FOCUSED
   * window, or null when no Mira window holds the keyboard focus.
   *
   * Null is a real answer, not a failure: a consumer measuring attention has to
   * tell "reading this page" from "this page is open behind Slack", and only the
   * browser knows. Kova reports its own foreground-ness on the same stream for
   * the same reason.
   *
   * The Settings tab is reported as no focus: it is Mira's own UI, not a page.
   */
  focusSnapshot(): TabFocus | null {
    const pw = this.findByWindow(BrowserWindow.getFocusedWindow())
    if (!pw || pw.window.isDestroyed()) return null
    const id = pw.state.activeId
    if (!id || id === pw.settingsTabId) return null
    const tab = pw.state.tabs.find((t) => t.id === id)
    if (!tab) return null
    // A profile closed to agents still says the user is in Mira (a time tracker
    // needs that), not what they are looking at.
    const closed = this.isClosedToAgents(pw.id)
    const folder =
      tab.folderId && !closed ? (pw.folders.find((f) => f.id === tab.folderId) ?? null) : null
    return {
      windowId: pw.windowId,
      profileId: pw.id,
      profileLabel: this.profiles.find((p) => p.id === pw.id)?.label ?? pw.id,
      tabId: tab.id,
      url: closed ? '' : tab.url,
      title: closed ? '' : tab.title,
      folderId: tab.folderId ?? null,
      folderTitle: folder?.title ?? null
    }
  }

  /** Hand the current snapshot to the feed. Safe to call from any path that may
   * have changed the answer: the feed swallows an unchanged publish. */
  private publishFocus(): void {
    this.deps.focusFeed?.publish(this.focusSnapshot())
  }

  /** Send only live rows affected by page events. Resolve metadata on flush
   * so removals, transfers and rapid updates cannot resurrect stale rows. */
  private schedulePush(pw: ProfileWindow, tabId: string, immediate = false): void {
    pw.tabUpdates.queue(tabId, immediate, (ids) => {
      if (pw.window.isDestroyed()) return
      const changed = pw.state.tabs.filter((t) => ids.has(t.id))
      if (!changed.length) return
      pw.window.webContents.send('mira:tabs-changed', { changed: this.tabInfos(pw, changed) })
      if (pw.state.activeId && ids.has(pw.state.activeId)) this.publishFocus()
    })
  }

  /** Throttle resize-driven layout to ~1 frame. Runs immediately on the leading
   * edge (the view stays glued to the window with no lag), then coalesces further
   * resize events into a single trailing run — so a drag-resize flood doesn't call
   * the native setBounds dozens of times per frame. */
  private scheduleLayout(pw: ProfileWindow): void {
    if (pw.layoutThrottled) {
      pw.layoutPending = true
      return
    }
    this.layout(pw, true)
    pw.layoutThrottled = true
    setTimeout(() => {
      pw.layoutThrottled = false
      if (pw.layoutPending) {
        pw.layoutPending = false
        this.scheduleLayout(pw)
      }
    }, ProfileManager.LAYOUT_THROTTLE_MS)
  }

  /** Deep-clean everything for a registrable `domain` in a given session + profile
   * data: cookies (domain AND every subdomain), origin storage, and history
   * entries. Pure of any tab/UI — callable for the active tab (after capturing its
   * session) or for any profile by id (forget-domain command). Cookie removal is
   * parallelised (the old serial await-per-cookie loop was the bulk of the delay).
   * `extraOrigin` adds one more origin to the storage wipe (the page's exact
   * origin, e.g. a `www.` host) on top of the bare-domain origins. */
  private async forgetDomainData(
    sess: Session,
    pdata: ProfileData,
    domain: string,
    extraOrigin?: string
  ): Promise<{ cookiesRemoved: number; historyRemoved: number }> {
    // 1. Cookies for the registrable domain AND every subdomain. Enumerate the
    // whole jar, match by domain, remove in parallel.
    const allCookies = await sess.cookies.get({})
    const domainCookies = allCookies.filter(
      (c) => c.domain !== undefined && hostMatchesDomain(c.domain, domain)
    )
    await Promise.all(
      domainCookies.map((c) => {
        const host = (c.domain ?? '').replace(/^\./, '')
        const path = c.path ?? '/'
        return sess.cookies.remove(`${c.secure ? 'https' : 'http'}://${host}${path}`, c.name)
      })
    )

    // 2. Origin storage (localStorage, IndexedDB, service workers, cache, …) for
    // the domain and its subdomains. third-parties-included matches by
    // registrable domain, so subdomain storage goes too. Cookies excluded here —
    // step 1 owns them (and gives the exact count).
    const origins = [`https://${domain}`, `http://${domain}`]
    if (extraOrigin) origins.push(extraOrigin)
    await sess.clearData({
      origins,
      originMatchingMode: 'third-parties-included',
      dataTypes: [
        'backgroundFetch',
        'cache',
        'fileSystems',
        'indexedDB',
        'localStorage',
        'serviceWorkers',
        'webSQL'
      ]
    })

    // 3. History for the domain + subdomains (profile-scoped, persisted now).
    const { removed: historyRemoved } = pdata.removeHistoryForDomain(domain)

    return { cookiesRemoved: domainCookies.length, historyRemoved }
  }

  private closeTabIn(
    pw: ProfileWindow,
    id: string,
    focus: CloseFocus,
    reason: TabCloseReason,
    origin?: CommandOrigin
  ): { closed: boolean } {
    const index = pw.state.tabs.findIndex((t) => t.id === id)
    if (index === -1) throw new Error(`unknown tab: ${id}`)
    console.log(formatTabCloseLog({ reason, tabId: id, windowId: pw.windowId, origin }))
    // Remember the tab so Cmd+Shift+T can reopen it, unless it is the transient
    // Settings tab (chrome, not a page — never worth restoring this way).
    if (id !== pw.settingsTabId) {
      const closing = pw.state.tabs[index]
      pw.closedTabs.push({
        url: closing.url,
        title: closing.title,
        favicon: closing.favicon,
        pinned: closing.pinned === true,
        keepAwake: closing.keepAwake === true,
        index
      })
      if (pw.closedTabs.length > CLOSED_TAB_STACK_LIMIT) pw.closedTabs.shift()
    }
    const wasActive = pw.state.activeId === id
    // Two ways to hand focus on, picked by the caller (Cmd+W vs Cmd+Alt+Shift+W):
    // 'neighbor' keeps closeTabPure's strip pick, so closing a run of tabs one by
    // one walks the strip; 'recent' goes back to the last tab actually looked at
    // (the focus history), so a link opened from a pinned tab returns to it.
    // Computed before the id is pruned. Both modes skip asleep tabs while a loaded
    // one survives (focusing a sleeper would reload it); 'recent' falls back to the
    // neighbor when the history has nothing left alive, and closing the LAST
    // unpinned tab lands on the pinned tab last looked at.
    const back = focusAfterClose(pw.state, pw.mru, id, focus, new Set(pw.views.keys()))
    pw.state = closeTabPure(pw.state, id)
    if (back) pw.state = selectTabPure(pw.state, back)
    // Whoever inherited focus (the strip neighbor, or the MRU pick) is being
    // looked at from now on, so it gets the focus stamp like an explicit select.
    if (wasActive) pw.state = stampActiveTab(pw.state, Date.now())
    // The closed tab must never be a back/forward target again. The tab that
    // inherits focus is recorded by the notifyExtensionsActiveTab call below (the
    // normal active-change path), so the MRU cursor follows focus.
    pw.mru = mruPrune(pw.mru, id)
    // The tab id is gone for good now — free its captured console (a discard, by
    // contrast, keeps the id and re-wires on wake, so its history is preserved).
    this.pageConsole.drop(id)
    if (pw.closeArmedId === id) pw.closeArmedId = null
    // Closing the Settings tab frees the singleton slot so it can reopen later.
    if (id === pw.settingsTabId) pw.settingsTabId = null
    // Tear down the view only if this tab was ever materialized.
    const view = pw.views.get(id)
    if (view) {
      // A page never outlives its docked DevTools: tear the inspector down first.
      this.destroyDevToolsView(pw, id)
      // Untrack from chrome.tabs before the webContents dies — but drop the view
      // from pw.views FIRST: the lib re-invokes our removeTab hook synchronously
      // (store.removeTab → impl.removeTab), and the hook resolves the tab via
      // tabIdForWebContents. With the view already gone it resolves nothing and
      // the re-entrant call is a no-op; otherwise it re-enters closeTabIn, throws
      // on the already-closed id, and aborts this teardown halfway (tab closed in
      // state but still on screen, webContents leaked).
      pw.views.delete(id)
      // The page is gone: drop whatever it had half-typed. A card or a login
      // draft would otherwise sit in memory until its TTL, long after the tab
      // that held it stopped existing.
      this.cards.forgetTab(`${pw.id}:${id}`)
      this.logins.forgetTab(`${pw.id}:${id}`)
      this.deps.extensions.removeTab(view.webContents)
      pw.window.contentView.removeChildView(view)
      view.webContents.close()
    }
    // Closing the active tab hands focus to a neighbor, which may still be
    // unloaded — materialize it so the window shows a live page.
    if (wasActive && pw.state.activeId) {
      const next = pw.state.tabs.find((t) => t.id === pw.state.activeId)
      if (next) this.materializeTab(pw, next)
      this.notifyExtensionsActiveTab(pw)
    }
    // Closing the last tab: force the panel open so the New tab entry point stays
    // reachable on the empty home. (Favorites will enrich this later.)
    if (pw.state.tabs.length === 0) pw.panelCollapsed = false
    // The closed tab leaves no dangling folder membership; an emptied folder keeps
    // its metadata (the user can still see and remove it).
    pw.state = pruneFolderMembership(pw.state, pw.folders)
    this.layout(pw)
    this.pushTabs(pw)
    this.saveSession(pw)
    // Then close the window when lastTabClosesWindow says so: a secondary
    // (torn-off) window always, the profile's sole window only on a user close
    // (Cmd+W, the tab's close button). Done last so a close the user cancels at
    // the quit question (app's last window) leaves a consistent empty home.
    if (
      pw.state.tabs.length === 0 &&
      lastTabClosesWindow({
        reason,
        origin,
        profileWindowCount: this.windowsForProfile(pw.id).length
      })
    ) {
      pw.window.close()
    }
    return { closed: true }
  }

  /** Reopen the most recently closed tab (Cmd+Shift+T): pop the window's closed
   * stack, recreate the tab at its former position and pinned state, load its url
   * and focus it. A no-op (reopened:false) when nothing was closed. */
  private reopenClosedTabIn(pw: ProfileWindow): {
    reopened: boolean
    id: string | null
    url?: string
  } {
    const closed = pw.closedTabs.pop()
    if (!closed) return { reopened: false, id: null }
    const now = Date.now()
    // A reopened tab is a NEW tab: it is opened now. Its old age died with it (the
    // closed-tab stack keeps url/title/position, not history).
    const tab: TabMeta = {
      id: randomUUID(),
      title: closed.title,
      url: closed.url,
      favicon: closed.favicon,
      openedAt: now
    }
    // addTab appends + activates; then restore pinned state and slot the tab back
    // where it was (moveTab clamps into range and the pinned/regular zone).
    pw.state = addTab(pw.state, tab)
    if (closed.pinned) pw.state = pinTabPure(pw.state, tab.id)
    if (closed.keepAwake) pw.state = setKeepAwakePure(pw.state, tab.id, true)
    pw.state = moveTabPure(pw.state, tab.id, closed.index)
    pw.state = stampActiveTab(pw.state, now)
    pw.closeArmedId = null
    this.materializeTab(pw, tab)
    this.notifyExtensionsActiveTab(pw)
    this.layout(pw)
    this.pushTabs(pw)
    this.saveSession(pw)
    return { reopened: true, id: tab.id, url: tab.url }
  }

  /** Close the active tab (Cmd+W). A pinned tab must be pressed twice in a
   * row: the first Cmd+W only arms it (armed:true, nothing closes — its square
   * has no close button, this guards against a reflex Cmd+W), the second
   * consecutive one closes it. Switching tabs in between disarms. Returns the
   * id closed (or armed), or null if the window is empty. */
  private closeActiveTabIn(
    pw: ProfileWindow,
    focus: CloseFocus = 'neighbor',
    origin?: CommandOrigin
  ): {
    closed: boolean
    id: string | null
    armed?: boolean
  } {
    const decision = closeActiveDecision(pw.state, pw.closeArmedId)
    if (decision.action === 'none') return { closed: false, id: null }
    if (decision.action === 'arm') {
      pw.closeArmedId = decision.id
      return { closed: false, id: decision.id, armed: true }
    }
    // closeTabIn clears closeArmedId when it closes the armed tab.
    this.closeTabIn(pw, decision.id, focus, 'close-active-tab', origin)
    return { closed: true, id: decision.id }
  }

  /** Duplicate the active web tab: open a copy right under it, loading the live
   * page url, and focus it. No-op (id:null) when nothing is active or the active
   * tab is the internal Settings tab (it carries no web view). */
  private duplicateActiveTabIn(pw: ProfileWindow): {
    duplicated: boolean
    id: string | null
    url?: string
  } {
    const activeId = pw.state.activeId
    if (!activeId || activeId === pw.settingsTabId) return { duplicated: false, id: null }
    const source = pw.state.tabs.find((t) => t.id === activeId)
    if (!source) return { duplicated: false, id: null }
    // Prefer the live url (post-redirect / current SPA location); fall back to the
    // stored url when the tab is asleep (no view).
    const view = pw.views.get(activeId)
    const url = view?.webContents.getURL() || source.url
    // afterId=activeId slots the copy right under the source; no focusChrome — a
    // duplicate lands on the page, not the address bar.
    const tab = this.newTabIn(pw, url, false, activeId)
    return { duplicated: true, id: tab.id, url }
  }

  /** Tear down a tab's WebContentsView (freeing its renderer process) while
   * leaving the tab in the strip — the discard primitive. No-op if the tab is
   * already asleep. Does not touch the active tab or re-layout; callers do. */
  private discardView(pw: ProfileWindow, id: string): void {
    const view = pw.views.get(id)
    if (!view) return
    // A page never outlives its docked DevTools: tear the inspector down first.
    this.destroyDevToolsView(pw, id)
    // Untrack from chrome.tabs before the webContents dies (a discarded tab has
    // no webContents, so it simply disappears from chrome.tabs.query — same
    // stance as `discarded`, see extensions-plan.md §4.1). Drop the view from
    // pw.views FIRST: the lib re-invokes our removeTab hook synchronously, and
    // with the view still mapped the hook would resolve the tab and closeTabIn
    // it — turning a discard into a close (see the same guard in closeTabIn).
    pw.views.delete(id)
    this.typedTabs.delete(id)
    // Drop this tab's media buffer — the webContents (and its debugger) die here.
    pw.media.delete(id)
    this.deps.extensions.removeTab(view.webContents)
    pw.window.contentView.removeChildView(view)
    view.webContents.close()
  }

  // --- Detach / re-attach a tab across windows ---
  // A tab can be torn off into its own window (or dropped onto another window of
  // the same profile) WITHOUT reloading its page: its live WebContentsView is
  // reparented from one window's contentView to another's, and its once-wired
  // event handlers follow it via ownerOf/ownerByWebContents (they resolve the
  // owning window at event time). Only same-profile windows can receive a tab —
  // the view is bound to the profile's session partition.

  /** Move a tab out of `source` and into a window at screen `point`: onto an
   * existing same-profile window whose frame contains the point (a re-attach), or
   * into a fresh window created there (a tear-off). Without a point, always a fresh
   * window. Returns the target windowId and whether it was new. A no-op (returns the
   * source) when the tab is the source's only tab and there is no other window to
   * land on — a "new window" would be identical to the current one. */
  private async detachTabTo(
    source: ProfileWindow,
    tabId: string,
    point?: { x: number; y: number },
    raise = false
  ): Promise<{ windowId: string; created: boolean }> {
    const tab = source.state.tabs.find((t) => t.id === tabId)
    if (!tab) throw new Error(`unknown tab: ${tabId}`)
    if (tabId === source.settingsTabId) throw new Error('cannot detach the Settings tab')

    // A same-profile window (not the source) whose frame contains the drop point is
    // a re-attach target; else we create a new window.
    let target: ProfileWindow | null = null
    if (point) {
      for (const pw of this.windowsForProfile(source.id)) {
        if (pw === source) continue
        const b = pw.window.getBounds()
        if (
          point.x >= b.x &&
          point.x < b.x + b.width &&
          point.y >= b.y &&
          point.y < b.y + b.height
        ) {
          target = pw
          break
        }
      }
    }

    let created = false
    if (!target) {
      // Only tab, nowhere else to go: a fresh window equals the current one — no-op.
      if (source.state.tabs.length <= 1) {
        return { windowId: source.windowId, created: false }
      }
      const profile = findById(this.profiles, source.id)
      if (!profile) throw new Error(`unknown profile: ${source.id}`)
      target = this.create(profile, {
        bounds: this.detachBounds(source, point),
        content: 'empty',
        inactive: !raise
      })
      created = true
      // Wait for the fresh window's chrome + extensions to be ready before driving it.
      await target.ready
      if (target.window.isDestroyed()) throw new Error('detach target window was closed')
    }

    // For a re-attach onto an EXISTING window, hit-test the drop point against that
    // window's tab rows so the tab lands exactly where it was dropped (a fresh
    // window has no rows — the tab is its only one). HTML5 drag doesn't cross OS
    // windows, so the target renderer never saw a dragover; we measure its DOM from
    // main instead. Best-effort: a failed hit-test just appends.
    const insertion = !created && point ? await this.hitTestTabDrop(target, point) : undefined
    this.attachTab(source, target, tabId, insertion)
    // A drag-and-drop tear-off ends with the new window under the cursor and
    // focused; a scripted detach must not pull the app forward, so it only makes
    // sure the window is on screen (foreground-policy.ts).
    if (!target.window.isDestroyed()) {
      if (target.window.isMinimized()) target.window.restore()
      if (raise) {
        target.window.show()
        target.window.focus()
      } else if (!target.window.isVisible()) {
        target.window.showInactive()
      }
    }
    return { windowId: target.windowId, created }
  }

  /** Ask a window's chrome which tab row a screen point falls on, so a cross-window
   * re-attach can insert the dropped tab there. Runs in the target renderer (it
   * alone knows its row geometry), converting the screen point to client coords via
   * window.screenX/Y. Returns the row under the point and whether the point is in its
   * top or bottom half (before/after), or null when below the last row (append) or on
   * any failure. Only the vertical `.tab-row`s are tested — a dropped tab becomes a
   * regular row, never a pinned square. */
  private async hitTestTabDrop(
    pw: ProfileWindow,
    point: { x: number; y: number }
  ): Promise<{ overTabId: string; pos: 'before' | 'after' } | undefined> {
    if (pw.window.isDestroyed()) return undefined
    const script = `(() => {
      const y = ${point.y} - window.screenY;
      const rows = Array.from(document.querySelectorAll('.tab-row[data-tab-id]'));
      for (const el of rows) {
        const r = el.getBoundingClientRect();
        if (y < r.top) continue;
        if (y < r.top + r.height / 2) return { overTabId: el.getAttribute('data-tab-id'), pos: 'before' };
        if (y <= r.bottom) return { overTabId: el.getAttribute('data-tab-id'), pos: 'after' };
      }
      return null;
    })()`
    try {
      const hit = (await pw.window.webContents.executeJavaScript(script, true)) as {
        overTabId: string
        pos: 'before' | 'after'
      } | null
      return hit && typeof hit.overTabId === 'string' ? hit : undefined
    } catch {
      return undefined
    }
  }

  /** The geometry for a torn-off window: the source window's current size, dropped
   * so its top strip sits at the tear-off point (Chrome-style), or offset from the
   * source when no point is known. */
  private detachBounds(source: ProfileWindow, point?: { x: number; y: number }): PersistedBounds {
    const size = source.window.isDestroyed()
      ? { width: 1000, height: 720 }
      : source.window.getNormalBounds()
    const width = size.width
    const height = size.height
    if (point) {
      // Put the drop point near where a tab sits in the toolbar (a little in from
      // the left, just below the top), so the new window appears under the cursor.
      return {
        x: Math.round(point.x - 120),
        y: Math.round(point.y - 8),
        width,
        height,
        maximized: false,
        fullScreen: false
      }
    }
    const b = source.window.isDestroyed() ? { x: 80, y: 80 } : source.window.getBounds()
    return { x: b.x + 40, y: b.y + 40, width, height, maximized: false, fullScreen: false }
  }

  /** Move tab `tabId` from `src` to `dst` (both windows of the same profile),
   * carrying its live view (no reload) when it has one. Reworks both strips, both
   * layouts, both saves. Closes `src` if it is left empty. `insertion` (from a drop
   * hit-test on `dst`) places the tab exactly where it was dropped — the tab it
   * landed on and which side; without it the tab joins the end of the strip. */
  private attachTab(
    src: ProfileWindow,
    dst: ProfileWindow,
    tabId: string,
    insertion?: { overTabId: string; pos: 'before' | 'after' }
  ): void {
    if (src === dst) return
    const tab = src.state.tabs.find((t) => t.id === tabId)
    if (!tab) throw new Error(`unknown tab: ${tabId}`)
    // A tab mid-fullscreen leaves that episode behind (it belongs to src's chrome).
    if (src.htmlFullScreen?.tabId === tabId) this.leaveHtmlFullScreenIn(src)
    // A torn-off tab loses any open docked inspector (reparenting a DevTools host is
    // not worth the complexity — the user can reopen it in the new window).
    this.destroyDevToolsView(src, tabId)

    const view = src.views.get(tabId)
    const buffer = src.media.get(tabId)
    const wasPinned = tab.pinned === true
    const wasLoaded = src.restoredLoadedIds.has(tabId)

    // Detach from the source strip + native maps. closeTabPure picks src's neighbor
    // active tab; clearing the armed id guards a stray pinned-close chain.
    src.state = closeTabPure(src.state, tabId)
    // The torn-off tab leaves src's window: drop it from src's focus history (it
    // joins dst's history via dst's notifyExtensionsActiveTab when it lands active).
    src.mru = mruPrune(src.mru, tabId)
    if (src.closeArmedId === tabId) src.closeArmedId = null
    src.views.delete(tabId)
    src.media.delete(tabId)
    src.restoredLoadedIds.delete(tabId)
    src.state = pruneFolderMembership(src.state, src.folders)

    // Reparent the live view (if any) to the destination window and re-map it in the
    // extension system (which keyed the webContents to src's window).
    if (view) {
      src.window.contentView.removeChildView(view)
      dst.window.contentView.addChildView(view)
      dst.views.set(tabId, view)
      this.deps.extensions.removeTab(view.webContents)
      this.deps.extensions.addTab(view.webContents, dst.window)
    }
    if (buffer) dst.media.set(tabId, buffer)
    if (wasLoaded) dst.restoredLoadedIds.add(tabId)

    // Add to the destination strip as the active tab. Folders are per-window, so the
    // tab lands loose; a pinned tab stays pinned (into dst's pinned block).
    // Same tab, same id, same age: only the window changes, so the timestamps
    // travel with it (dropping them would make every torn-off tab look brand new).
    const moved: TabMeta = {
      id: tabId,
      title: tab.title,
      url: tab.url,
      favicon: tab.favicon,
      ...(tab.openedAt !== undefined ? { openedAt: tab.openedAt } : {}),
      ...(tab.updatedAt !== undefined ? { updatedAt: tab.updatedAt } : {}),
      ...(tab.lastAudibleAt !== undefined ? { lastAudibleAt: tab.lastAudibleAt } : {})
    }
    dst.state = addTab(dst.state, moved)
    dst.state = stampActiveTab(dst.state, Date.now())
    if (wasPinned) dst.state = pinTabPure(dst.state, tabId)
    // Place the tab where it was dropped (a hit-test on dst's rows): join the folder
    // of the tab it landed on and slot in before/after it — mirrors the in-window
    // reorder (commitDrop in Sidebar.tsx). Pinned tabs keep their own block, so the
    // drop position only applies to a regular (unpinned) tab.
    if (insertion && !wasPinned) {
      const over = dst.state.tabs.find((t) => t.id === insertion.overTabId)
      if (over && over.id !== tabId) {
        dst.state = updateTab(dst.state, tabId, { folderId: over.folderId })
        const from = dst.state.tabs.findIndex((t) => t.id === tabId)
        const overIndex = dst.state.tabs.findIndex((t) => t.id === insertion.overTabId)
        const insertBefore = insertion.pos === 'before' ? overIndex : overIndex + 1
        dst.state = moveTabPure(
          dst.state,
          tabId,
          from < insertBefore ? insertBefore - 1 : insertBefore
        )
      }
    }
    dst.closeArmedId = null

    // Source: close it if empty, else materialize its new active tab and refresh.
    if (src.state.tabs.length === 0) {
      src.window.close()
    } else {
      const nextActive = src.state.tabs.find((t) => t.id === src.state.activeId)
      if (nextActive) this.materializeTab(src, nextActive)
      this.notifyExtensionsActiveTab(src)
      this.layout(src)
      this.pushTabs(src)
      this.saveSession(src)
    }

    // Destination: ensure the moved tab (now active) has a live view — a reparented
    // view is already mapped (materializeTab no-ops); an asleep tab wakes here.
    const dstTab = dst.state.tabs.find((t) => t.id === tabId)
    if (dstTab) this.materializeTab(dst, dstTab)
    this.notifyExtensionsActiveTab(dst)
    this.layout(dst)
    this.pushTabs(dst)
    this.saveSession(dst)
  }

  /** Move a tab into a specific existing window (both must be the same profile) —
   * the deterministic, pilotable counterpart to the drag-driven detachTabTo.
   * `raise` (the UI drop) focuses the destination window; a scripted move leaves
   * the foreground alone (foreground-policy.ts). */
  private moveTabToWindowById(
    tabId: string,
    targetWindowId: string,
    raise = false
  ): { windowId: string } {
    const src = this.ownerOf(tabId)
    if (!src) throw new Error(`unknown tab: ${tabId}`)
    if (tabId === src.settingsTabId) throw new Error('cannot move the Settings tab')
    const dst = this.openById.get(targetWindowId)
    if (!dst || dst.window.isDestroyed()) throw new Error(`unknown window: ${targetWindowId}`)
    if (dst === src) return { windowId: targetWindowId }
    if (dst.id !== src.id) throw new Error('cannot move a tab to a window of another profile')
    this.attachTab(src, dst, tabId)
    if (raise && !dst.window.isDestroyed()) dst.window.focus()
    return { windowId: targetWindowId }
  }

  /** Make `tabId` the visible/active tab in its own window — wherever the tab
   * lives. The cross-window counterpart to selectTabIn (which only acts on the
   * focused window's context). Real-input commands need this first: Chromium drops
   * input on a hidden tab. Throws on an unknown tab.
   *
   * `raise` decides whether the window is also brought forward. Default false:
   * selecting a tab makes it the live one inside its window, which is all a script
   * needs, and the user keeps their foreground app (foreground-policy.ts). The UI
   * path passes true. */
  private activateTabById(tabId: string, raise = false): { windowId: string; id: string } {
    const pw = this.ownerOf(tabId)
    if (!pw) throw new Error(`unknown tab: ${tabId}`)
    if (raise && !pw.window.isDestroyed()) {
      // An explicit request to foreground this tab: cancel any activation
      // suppression tail first, or the native swizzle would swallow the show/focus
      // below if a background reload happened to arm it in the last 500 ms.
      this.endActivationSuppression()
      // show()+focus() so the OS raises the window (and macOS un-minimizes it).
      pw.window.show()
      pw.window.focus()
    }
    // Select the tab so it becomes the visible WebContentsView of its window —
    // with or without the raise above. Only the UI path (raise) hands the keyboard
    // to the page; a scripted activate leaves focus where the user put it.
    this.selectTabIn(pw, tabId, { focusPage: raise })
    return { windowId: pw.windowId, id: tabId }
  }

  /** Send CDP input through `dispatch`, then confirm on evidence that the page
   * received it (input-delivery.ts). ensurePageVisibleForInput only deduces that
   * a tab should take input, and the deduction failed for a fully covered
   * window (measured 2026-10-02, cause fixed in chromium-switches.ts): the
   * dispatch answered ok and the page got nothing. Throws when the page was watching and saw no event; stays silent
   * when it cannot know (input aimed at a frame, or a page that navigated). */
  private async dispatchChecked(
    wc: WebContents,
    kind: InputKind,
    point: { x: number; y: number } | undefined,
    dispatch: () => Promise<void>,
    inFrame = false
  ): Promise<void> {
    const read = async (final: boolean): Promise<unknown> => {
      try {
        return await evalInWebContents(wc, readDeliveryScript(final))
      } catch {
        // Mid-navigation, or a renderer that is gone: nothing to conclude.
        return null
      }
    }
    let observable: unknown = false
    try {
      observable = await evalInWebContents(wc, armDeliveryScript(kind, point, inFrame))
    } catch {
      // No probe, no verdict: the dispatch goes out as it always did.
    }
    await dispatch()
    let verdict = deliveryVerdict(observable, await read(false))
    for (let i = 1; verdict === 'dropped' && i < DELIVERY_READ_TRIES; i++) {
      await new Promise((resolve) => setTimeout(resolve, DELIVERY_READ_INTERVAL_MS))
      verdict = deliveryVerdict(observable, await read(false))
    }
    await read(true)
    if (verdict === 'dropped') throw new Error(droppedInputMessage(kind))
  }

  /** What every pointer command starts with: the tab's webContents, proven able
   * to take input, and the frame its targets are resolved in. */
  private async pointerScope(
    target: ProfileWindow | null,
    tabId: string | undefined,
    frame: FrameSpec | undefined
  ): Promise<{ wc: WebContents; scope: Awaited<ReturnType<typeof frameScope>> }> {
    const wc = this.webContentsForTab(target, tabId)
    const visible = await this.ensurePageVisibleForInput(
      wc,
      tabId ?? target?.state.activeId ?? undefined
    )
    if (!visible) {
      throw new Error(
        'page is hidden, input would be dropped (tab unknown, or Mira window minimized/occluded)'
      )
    }
    return { wc, scope: await frameScope(wc, frame) }
  }

  /** Turn a pointer target into top-viewport coordinates. A named target is
   * resolved INSIDE the page (in its frame, then shifted by where that frame
   * sits), so the point is the page's own truth about where the element is at
   * this instant. Waits for a target that is not there yet, and scrolls to one
   * that cannot be reached where it is (input-mouse.ts). */
  private async resolvePoint(
    scope: Awaited<ReturnType<typeof frameScope>>,
    click: ParsedClick,
    scroll: ScrollMode = click.scroll ? 'center' : 'auto'
  ): Promise<{ x: number; y: number; label: string }> {
    const { target, nth } = click
    let point = { x: 0, y: 0, label: 'point' }
    if (target.kind === 'point') {
      point = { x: target.x, y: target.y, label: 'point' }
    } else {
      const locate = async (
        mode: ScrollMode,
        timeoutMs: number
      ): Promise<{ x: number; y: number; label: string; scrolled?: boolean }> => {
        const found = await resolveTarget(
          () => scope.evaluate(clickTargetScript(target, { nth, scroll: mode })),
          timeoutMs
        )
        if ('error' in found) throw new Error(found.error)
        return found
      }
      const found = await locate(scroll, click.timeoutMs ?? DEFAULT_TARGET_MS)
      point = { x: found.x, y: found.y, label: found.label }
      if (found.scrolled) {
        // A page reacts to a scroll (sticky bars, lazy content): give it a beat
        // and read the position again.
        await new Promise((r) => setTimeout(r, 250))
        const again = await locate('auto', 500)
        point = { x: again.x, y: again.y, label: again.label }
      }
    }
    if (!scope.frame) return point
    return { ...(await scope.toTop(point)), label: point.label + scope.label }
  }

  /** Run `fn` with the tab's CDP debugger attached. Detaches only what it
   * attached: stealth's own debugger stays in place. */
  private async withDebugger<T>(
    wc: WebContents,
    fn: (dbg: Electron.Debugger) => Promise<T>
  ): Promise<T> {
    const dbg = wc.debugger
    const wasAttached = dbg.isAttached()
    if (!wasAttached) dbg.attach('1.3')
    try {
      return await fn(dbg)
    } finally {
      if (!wasAttached && dbg.isAttached()) dbg.detach()
    }
  }

  /** Drag from one point to another. Returns true when the page started an HTML5
   * drag.
   *
   * A `draggable` element makes Chromium hand the drag to macOS, after which the
   * page gets no more mouse events and a scripted drop never lands. Interception
   * (Input.setInterceptDrags) keeps it in CDP: the browser gives us the drag data
   * and we play dragEnter / dragOver / drop ourselves. Everything else (sliders,
   * sortable lists) just follows the mouse moves. */
  private async dispatchDrag(
    wc: WebContents,
    dbg: Electron.Debugger,
    from: { x: number; y: number },
    to: { x: number; y: number },
    modifiers: readonly CdpModifier[],
    inFrame: boolean
  ): Promise<boolean> {
    let data: unknown = null
    const onMessage = (_event: unknown, method: string, params: { data?: unknown }): void => {
      if (method === 'Input.dragIntercepted') data = params.data ?? null
    }
    const beat = (): Promise<void> => new Promise((r) => setTimeout(r, 30))
    const { press, moves, release } = dragDispatchEvents(from, to, modifiers)
    dbg.on('message', onMessage)
    try {
      await dbg.sendCommand('Input.setInterceptDrags', { enabled: true })
      await this.dispatchChecked(wc, 'mouse', from, async () => {
        for (const ev of press) await dbg.sendCommand('Input.dispatchMouseEvent', ev)
      }, inFrame)
      try {
        for (const ev of moves) {
          await dbg.sendCommand('Input.dispatchMouseEvent', ev)
          // The interception is an event of its own, it trails the move.
          await beat()
          if (data) break
        }
        if (data) {
          const at = { x: release.x, y: release.y, data, modifiers: release.modifiers }
          for (const type of ['dragEnter', 'dragOver', 'drop']) {
            await dbg.sendCommand('Input.dispatchDragEvent', { type, ...at })
            await beat()
          }
        }
      } finally {
        // Whatever happened, never leave the button held down in the page.
        await dbg.sendCommand('Input.dispatchMouseEvent', release)
      }
      return data !== null
    } finally {
      dbg.off('message', onMessage)
      if (dbg.isAttached()) {
        await dbg.sendCommand('Input.setInterceptDrags', { enabled: false }).catch(() => {})
      }
    }
  }

  /** True when the tab's page reports `document.visibilityState === 'visible'`.
   * Read over the same CDP eval path exec-js uses (works even on a hidden tab).
   * Never throws — a failed probe reads as "not visible". */
  private async isPageVisible(wc: WebContents): Promise<boolean> {
    try {
      return (await evalInWebContents(wc, 'document.visibilityState')) === 'visible'
    } catch {
      return false
    }
  }

  /** Make `wc`'s tab ready to receive real CDP input, and report whether it is.
   * Called before every CDP input dispatch (press-key, click).
   *
   * Two rules, both from use:
   *   - Never raise the window. A scripting command must not steal the foreground
   *     (foreground-policy.ts), and the user cannot keep Mira in front while they
   *     work (2026-09-10). Nor select the tab: a background tab is shown under
   *     the active one (input-underlay.ts), so the user keeps the tab they are
   *     reading. Selecting it is the fallback when nothing would cover it.
   *   - Never report a false success. A tab whose renderer is hidden DROPS CDP
   *     input: measured 2026-09-10, 13 keystrokes into a focused login field left
   *     it empty while press-key answered ok.
   *
   * `document.visibilityState` is the wrong test once throttling is off. A Mira
   * window covered by another app reports `hidden` whatever we do (Electron 41,
   * WebContentsView: electron/electron#44590). But with backgroundThrottling
   * disabled on the tab (materializeTab), Electron sets `disable_hidden_` on the
   * tab's RenderWidgetHost (shell/browser/api/electron_api_web_contents.cc,
   * HandleNewRenderFrame, 41-x-y), so the renderer keeps running and taking
   * input while the page merely *reports* hidden. So: selected tab + throttling
   * off = inputtable; otherwise fall back to the visibility check. */
  private async ensurePageVisibleForInput(wc: WebContents, id?: string): Promise<boolean> {
    if (id) {
      const pw = this.ownerOf(id)
      if (!pw || pw.window.isDestroyed()) return false
      // A background tab is shown UNDER the active one rather than selected, so
      // the user keeps the tab they are on (input-underlay.ts).
      const overlayOpen = pw.paletteOpen || pw.mediaGalleryOpen
      const view = pw.views.get(id)
      const readiness = inputReadiness({
        isActive: pw.state.activeId === id,
        activeHasView: !!view && this.activeCanCoverUnderlay(pw),
        overlayOpen
      })
      // A covered window may have been asleep a moment ago: wait for a frame too.
      let switched = pw.coverSleep.covered
      if (readiness === 'underlay' && view) {
        if (!pw.inputUnderlay.has(id)) {
          switched = true
          pw.inputUnderlay.add(id)
          pw.underlayActiveId = pw.state.activeId
          // Bottom of the z-order: every other view stays above it.
          pw.window.contentView.addChildView(view, 0)
          this.layout(pw)
        }
      } else if (readiness === 'activate') {
        switched = true
        try {
          this.activateTabById(id)
        } catch {
          return false
        }
      }
      const live = pw.state.activeId === id || (pw.inputUnderlay.has(id) && !overlayOpen)
      if (live && !wc.getBackgroundThrottling()) {
        if (switched) await this.waitForFrame(wc)
        return true
      }
    }
    if (await this.isPageVisible(wc)) return true
    // Layout + compositor need a beat after a tab switch.
    return this.pollPageVisible(wc, 10)
  }

  /** Wait for the tab's renderer to actually produce a frame, after we just
   * made it the active one.
   *
   * The fast path above returns `true` in the same tick as `activateTabById`,
   * and a renderer that has not been shown yet DROPS the CDP input we are about
   * to send — press-key still answering ok, the false success this method exists
   * to prevent. Measured 2026-09-19 on a tab opened with `open -b`: all 8
   * keystrokes lost, the tab left empty; the same 8 landed once it was warm.
   *
   * `requestAnimationFrame` is the signal rather than a fixed delay, because it
   * fires exactly when the compositor starts serving this renderer — which is
   * the condition being waited on. `document.visibilityState` cannot be used
   * here: a covered Mira window reports `hidden` whatever we do (see above).
   * The timeout keeps a renderer that never paints from hanging the dispatch;
   * input then goes out as it did before, so this can only improve matters. */
  private async waitForFrame(wc: WebContents): Promise<void> {
    try {
      await evalInWebContents(
        wc,
        'new Promise((r) => { const t = setTimeout(() => r(0), 400);' +
          ' requestAnimationFrame(() => { clearTimeout(t); r(1) }) })'
      )
    } catch {
      // A renderer that cannot even be evaluated will not take input either;
      // the dispatch below reports that on its own.
    }
  }

  /** Poll `isPageVisible` up to `tries` times, 50 ms apart (layout + compositor
   * need a beat after a tab switch or a window reorder). */
  private async pollPageVisible(wc: WebContents, tries: number): Promise<boolean> {
    for (let i = 0; i < tries; i++) {
      if (await this.isPageVisible(wc)) return true
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return false
  }

  /** Every open window: its id, profile, tab count, and screen frame — for the
   * socket/MCP to enumerate windows and target a move. */
  private listOpenWindows(): Array<{
    windowId: string
    profileId: string
    tabCount: number
    bounds: { x: number; y: number; width: number; height: number }
    focused: boolean
    fullScreen: boolean
    maximized: boolean
  }> {
    const focused = this.findByWindow(BrowserWindow.getFocusedWindow())
    const out: ReturnType<ProfileManager['listOpenWindows']> = []
    for (const pw of this.openById.values()) {
      if (pw.window.isDestroyed()) continue
      const b = pw.window.getBounds()
      out.push({
        windowId: pw.windowId,
        profileId: pw.id,
        tabCount: pw.state.tabs.length,
        bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
        focused: pw === focused,
        // The geometry MODE, not just the rectangle: a window sitting at the
        // display's full size is not necessarily fullscreen, and only these
        // flags tell them apart from outside (set-window-fullscreen /
        // set-window-maximized act on them).
        fullScreen: pw.window.isFullScreen(),
        maximized: pw.window.isMaximized()
      })
    }
    return out
  }

  /** Resolve a windowId to its live window, defaulting to the context's target.
   * Throws with the same shape as the other window-addressed operations. */
  private windowFor(target: ProfileWindow | null, windowId?: string): ProfileWindow {
    if (windowId === undefined) {
      if (!target) throw new Error('no target window')
      return target
    }
    const pw = this.openById.get(windowId)
    if (!pw || pw.window.isDestroyed()) throw new Error(`unknown window: ${windowId}`)
    return pw
  }

  /** Enter / leave native fullscreen (default: toggle). Leaving restores the
   * window's normal rectangle, which Electron kept while it was fullscreen. The
   * new state is persisted like any other geometry change, so it does not come
   * back at the next launch. */
  private async setWindowFullScreenIn(pw: ProfileWindow, fullScreen?: boolean): Promise<boolean> {
    return changeWindowFullScreen(pw.window, fullScreen, () => this.saveSession(pw))
  }

  /** Maximize (zoom) or restore the window (default: toggle). Fullscreen wins
   * over maximize on macOS, so a fullscreen window is left alone — the caller
   * exits fullscreen first. */
  private async setWindowMaximizedIn(pw: ProfileWindow, maximized?: boolean): Promise<boolean> {
    return changeWindowMaximized(pw.window, maximized, () => this.saveSession(pw))
  }

  /** Enable CDP Network events on a tab's already-attached debugger and route
   * every image / audio-video / font response into that tab's MediaBuffer. The
   * debugger is shared with stealth's shim (see stealth.ts / cdp-eval.ts) —
   * enabling the Network domain and listening for messages is independent of the
   * Page domain it drives, so they coexist. Best-effort: capture failing must
   * never break the page, so errors are logged and swallowed. */
  private startMediaCaptureFor(pw: ProfileWindow, tabId: string, wc: WebContents): void {
    const buffer = pw.media.get(tabId) ?? new MediaBuffer()
    pw.media.set(tabId, buffer)
    const dbg = wc.debugger
    try {
      if (!dbg.isAttached()) dbg.attach('1.3')
    } catch (error) {
      console.error('[mira] media capture: debugger attach failed', error)
      return
    }
    dbg.on('message', (_event, method, params) => {
      if (method !== 'Network.responseReceived') return
      // Chromium resource types worth capturing: Image, Media (audio/video), Font.
      const p = params as {
        type?: string
        response?: { url?: string; mimeType?: string; encodedDataLength?: number }
      }
      const type = p.type
      if (type !== 'Image' && type !== 'Media' && type !== 'Font') return
      const res = p.response
      if (!res?.url) return
      buffer.add({
        url: res.url,
        mime: res.mimeType,
        resourceType: type,
        bytes: typeof res.encodedDataLength === 'number' ? res.encodedDataLength : undefined
      })
    })
    dbg.sendCommand('Network.enable').catch((error) => {
      console.error('[mira] media capture: Network.enable failed', error)
    })
  }

  /** Open / close / toggle the fullscreen media gallery overlay in `pw`. Mirrors
   * the palette: hide the active web view (via layout) so the chrome overlay is
   * visible, hand focus to the chrome, and push the state so the chrome renders
   * or dismisses the gallery. */
  private setMediaGalleryOpenIn(pw: ProfileWindow, open?: boolean): { open: boolean } {
    const next = open ?? !pw.mediaGalleryOpen
    pw.mediaGalleryOpen = next
    this.layout(pw)
    if (!pw.window.isDestroyed()) {
      if (next) pw.window.webContents.focus()
      pw.window.webContents.send('mira:media-gallery', { open: next })
    }
    return { open: next }
  }

  /** Resolve a tab to its live webContents and media buffer for the media
   * commands. With a `tabId`, looks across ALL windows (ids are UUIDs) so a
   * socket/MCP caller can target any tab; without one, the target window's active
   * tab. Mirrors execJsInTab's errors (unknown / asleep / Settings / no page). */
  private resolveMediaTab(
    target: ProfileWindow | null,
    tabId?: string
  ): { wc: WebContents; buffer: MediaBuffer | undefined } {
    if (tabId) {
      for (const pw of this.openById.values()) {
        if (pw.window.isDestroyed()) continue
        const view = pw.views.get(tabId)
        if (view) return { wc: view.webContents, buffer: pw.media.get(tabId) }
        if (tabId === pw.settingsTabId) throw new Error('not a web page (Settings tab)')
        if (pw.state.tabs.some((t) => t.id === tabId)) throw new Error(`tab is asleep: ${tabId} (wake it first, without raising the window: mira reload --tab ${tabId})`)
      }
      throw new Error(`unknown tab: ${tabId}`)
    }
    if (!target || target.window.isDestroyed()) throw new Error('no target window')
    const activeId = target.state.activeId
    if (!activeId || activeId === target.settingsTabId) throw new Error('no active web page')
    const view = target.views.get(activeId)
    if (!view) throw new Error('no active tab')
    return { wc: view.webContents, buffer: target.media.get(activeId) }
  }

  /** Resolve a tab's OWN webContents for input injection. Same lookup and error
   * semantics as execJsInTab: with a `tabId`, search ALL windows (UUIDs are
   * global); without one, the target window's active tab. Throws on an
   * unknown/asleep tab, the Settings tab, or no active web page. */
  private webContentsForTab(target: ProfileWindow | null, tabId?: string): WebContents {
    if (tabId) {
      for (const pw of this.openById.values()) {
        if (pw.window.isDestroyed()) continue
        const view = pw.views.get(tabId)
        if (view) {
          this.wakeForScript(tabId)
          return view.webContents
        }
        if (tabId === pw.settingsTabId) throw new Error('not a web page (Settings tab)')
        if (pw.state.tabs.some((t) => t.id === tabId)) throw new Error(`tab is asleep: ${tabId} (wake it first, without raising the window: mira reload --tab ${tabId})`)
      }
      throw new Error(`unknown tab: ${tabId}`)
    }
    if (!target || target.window.isDestroyed()) throw new Error('no target window')
    const activeId = target.state.activeId
    if (!activeId || activeId === target.settingsTabId) throw new Error('no active web page')
    const view = target.views.get(activeId)
    if (!view) throw new Error('no active tab')
    this.wakeForScript(activeId)
    return view.webContents
  }

  /** The profile that OWNS a tab — deliberately NOT the focused window's.
   * Filling a login reads one specific vault, so answering with the focused
   * profile would open the perso account on a pro page (CLAUDE.md, the account
   * wall). Without a tabId, the target window's profile, like everything else.
   * Same errors as webContentsForTab, so the two always agree. */
  private profileIdForTab(target: ProfileWindow | null, tabId?: string): string {
    if (tabId) {
      for (const pw of this.openById.values()) {
        if (pw.window.isDestroyed()) continue
        if (pw.views.has(tabId) || pw.state.tabs.some((t) => t.id === tabId)) return pw.id
      }
      throw new Error(`unknown tab: ${tabId}`)
    }
    return this.contextProfileId(target)
  }

  /** Load `url` into ONE named tab, in whatever window it lives (see NavContext.
   * loadUrlInTab). Ids are UUIDs, so the search spans every window — the caller
   * is never tied to whichever window is focused.
   *
   * An ASLEEP tab is handled by patching its stored url and THEN giving it its
   * view: materializeTab starts the load from that url, so the tab performs the
   * one load that was asked for. Waking it first and navigating after would race
   * two loads (the old page and the new one) with no defined winner.
   *
   * Deliberately does NOT activate the tab or raise its window: a scripted
   * navigation of a background tab must change nothing on screen
   * (foreground-policy.ts). Use activate-tab when the tab must become visible. */
  private loadUrlInTab(url: string, tabId: string): void {
    for (const pw of this.openById.values()) {
      if (pw.window.isDestroyed()) continue
      const view = pw.views.get(tabId)
      if (view) {
        const blocked = this.proxyBlock(pw.id, url)
        if (blocked) throw new Error(blocked)
        this.wakeForScript(tabId)
        // A load that aborts (a redirect, a cancelled navigation) rejects; log it
        // rather than leaving an unhandled rejection behind.
        view.webContents.loadURL(url).catch((error) => {
          console.error('[mira] navigate: loadURL failed', error)
        })
        return
      }
      if (tabId === pw.settingsTabId) throw new Error('not a web page (Settings tab)')
      if (!pw.state.tabs.some((t) => t.id === tabId)) continue
      // Gate first: a refused load must not overwrite the asleep tab's URL.
      this.assertProxyAllows(pw.id, url)
      // Asleep: point it at the destination first, so its one load is ours. The
      // old title/favicon belong to the page we are leaving — clear them so the
      // strip does not label the tab with a page it no longer holds.
      pw.state = updateTab(pw.state, tabId, { url, title: '', favicon: null }, Date.now())
      const tab = pw.state.tabs.find((t) => t.id === tabId)
      if (tab) this.materializeTab(pw, tab)
      this.layout(pw)
      this.pushTabs(pw)
      this.saveSession(pw)
      return
    }
    throw new Error(`unknown tab: ${tabId}`)
  }

  /** Reload ONE named tab, in whatever window it lives (see NavContext.reloadTab).
   * Like loadUrlInTab, the search spans every window so an explicit target is
   * never re-read as "the active tab of the focused window". An ASLEEP tab has
   * no page to reload: materializing it already loads its stored url, which is
   * exactly what a reload asks for. */
  private reloadTab(tabId: string, ignoreCache: boolean): void {
    for (const pw of this.openById.values()) {
      if (pw.window.isDestroyed()) continue
      const view = pw.views.get(tabId)
      if (view) {
        this.wakeForScript(tabId)
        const shown = view.webContents.getURL()
        const intended = isBlockedPageUrl(shown)
          ? (this.proxyBlockedUrl.get(tabId) ?? blockedPageIntendedUrl(shown) ?? undefined)
          : undefined
        if (intended) {
          this.assertProxyAllows(pw.id, intended)
          view.webContents.loadURL(intended).catch((error) => {
            console.error('[mira] reload: loadURL failed', error)
          })
          return
        }
        const blocked = this.proxyBlock(pw.id, view.webContents.getURL())
        if (blocked) throw new Error(blocked)
        if (ignoreCache) view.webContents.reloadIgnoringCache()
        else view.webContents.reload()
        return
      }
      if (tabId === pw.settingsTabId) throw new Error('not a web page (Settings tab)')
      const tab = pw.state.tabs.find((t) => t.id === tabId)
      if (!tab) continue
      this.materializeTab(pw, tab)
      this.layout(pw)
      this.pushTabs(pw)
      return
    }
    throw new Error(`unknown tab: ${tabId}`)
  }

  /** Open a new tab on `url` in the window that OWNS `tabId`, slotted right after
   * it (see NavContext.newTabNearTab). The window is chosen by the target tab,
   * never by focus, which is what makes `mira open` land where a pinned session
   * expects. Never raises the window; `background` also leaves the tab hidden. */
  private newTabNearTab(
    url: string,
    tabId: string,
    background: boolean,
    origin: CommandOrigin
  ): { id: string } {
    const pw = this.ownerOf(tabId)
    if (!pw || pw.window.isDestroyed()) throw new Error(`unknown tab: ${tabId}`)
    const tab = this.newTabIn(pw, url, false, tabId, background, { origin })
    return { id: tab.id }
  }

  /** Save one media url to `dir`. A data: URL is decoded and written directly; an
   * http(s) url is fetched through the tab's OWN session (so authenticated media
   * carry the page's cookies) and written. The filename is derived from the url /
   * mime and de-duplicated against `used` (and any file already on disk). Throws
   * on a failed fetch so the caller can count it as failed. */
  private async saveMediaUrl(
    wc: WebContents,
    url: string,
    dir: string,
    used: Set<string>
  ): Promise<void> {
    let bytes: Buffer
    let mime = ''
    if (url.startsWith('data:')) {
      const comma = url.indexOf(',')
      if (comma < 0) throw new Error('malformed data: URL')
      const header = url.slice(5, comma)
      const body = url.slice(comma + 1)
      const isBase64 = /;base64$/i.test(header)
      mime = header.replace(/;base64$/i, '') || 'application/octet-stream'
      bytes = isBase64 ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body), 'utf8')
    } else if (url.startsWith('blob:')) {
      // A blob: URL only resolves inside the page that created it, so fetch it
      // THERE (via the tab's page world) and hand back base64. Works for real
      // Blob objects; a MediaSource blob (HLS/MSE streaming, e.g. X/YouTube
      // video) is not a file and fetch() rejects — surfaced as a clean failure.
      const code = `(async () => {
        const r = await fetch(${JSON.stringify(url)})
        const b = await r.blob()
        const buf = new Uint8Array(await b.arrayBuffer())
        let s = ''
        for (let i = 0; i < buf.length; i++) s += String.fromCharCode(buf[i])
        return JSON.stringify({ mime: b.type, data: btoa(s) })
      })()`
      const raw = await evalInWebContents(wc, code)
      const parsed = JSON.parse(typeof raw === 'string' ? raw : '{}') as {
        mime?: string
        data?: string
      }
      if (!parsed.data) throw new Error('blob not fetchable (streamed media)')
      mime = parsed.mime ?? ''
      bytes = Buffer.from(parsed.data, 'base64')
    } else {
      const res = await wc.session.fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      mime = res.headers.get('content-type')?.split(';')[0]?.trim() ?? ''
      bytes = Buffer.from(await res.arrayBuffer())
    }
    const name = uniqueFileName(fileNameFor(url, mime), dir, used)
    used.add(name)
    await writeFile(join(dir, name), bytes)
  }

  /** Download a streamed video (MSE/HLS/blob — e.g. X) as a real file via yt-dlp.
   * `pageUrl` is the PRECISE permalink for that one video, resolved from the DOM;
   * yt-dlp extracts and muxes it. This runs in a background process with nothing
   * kept open — the key advantage over the old in-page recorder, which pinned the
   * tab to the playing page. Registered in activeDownloads so the status bar shows
   * a download is in flight. Resolves with the saved basename or a clean error. */
  private async downloadVideoUrl(
    pageUrl: string,
    profileId?: string
  ): Promise<{ saved: boolean; file?: string; error?: string }> {
    // A proxied profile's download goes through its proxy (socks5h: remote DNS);
    // a blocked one does not run at all (profile-proxy.ts ytdlpProxyFor).
    const profile = profileId ? findById(this.profiles, profileId) : undefined
    const route = profile
      ? ytdlpProxyFor(this.proxy, profile, this.effectivePartition(profile.id), pageUrl)
      : { proxy: null }
    if ('error' in route) return { saved: false, error: route.error }
    const id = ++this.downloadSeq
    this.activeDownloads.set(id, { startedAt: Date.now() })
    try {
      return await ytdlpDownload(
        pageUrl,
        app.getPath('downloads'),
        process.env,
        undefined,
        route.proxy
      )
    } finally {
      this.activeDownloads.delete(id)
    }
  }

  /** Tear down a tab's docked DevTools host view (if any): remove it from the
   * window and close its webContents. Safe to call for a tab that has none. The
   * page's own inspector connection dies with its webContents, so this only frees
   * the host view. */
  private destroyDevToolsView(pw: ProfileWindow, id: string): void {
    const devtools = pw.devtools.get(id)
    if (!devtools) return
    pw.devtools.delete(id)
    pw.window.contentView.removeChildView(devtools)
    devtools.webContents.close()
  }

  /** Toggle the docked DevTools inspector for the active tab. Opening creates a
   * host WebContentsView, points the page's DevTools at it (setDevToolsWebContents
   * + openDevTools detached-into-our-view), and re-lays-out so it docks on the
   * right; closing tears the host down. Returns whether DevTools are open after.
   * Throws when there is no active web page (empty window / Settings tab).
   *
   * `mode: 'detach'` here does NOT spawn an OS window — combined with
   * setDevToolsWebContents it renders the inspector INTO our host view, which
   * layout() positions by hand. That is the whole point over the native docked
   * mode, which draws relative to the page bounds and overlapped the toolbar. */
  private toggleActiveDevTools(pw: ProfileWindow): boolean {
    const id = pw.state.activeId
    if (!id || id === pw.settingsTabId) throw new Error('no active web page')
    const view = pw.views.get(id)
    if (!view) throw new Error('no active tab')
    if (pw.devtools.has(id)) {
      view.webContents.closeDevTools()
      this.destroyDevToolsView(pw, id)
      this.layout(pw)
      return false
    }
    this.openActiveDevTools(pw, id, view)
    return true
  }

  /** Ensure the active tab's docked DevTools host view exists, creating it on the
   * first call. Returns the host and whether it was just created (so callers can
   * wait for the frontend to finish loading before driving it). */
  private openActiveDevTools(
    pw: ProfileWindow,
    id: string,
    view: WebContentsView
  ): { host: WebContentsView; created: boolean } {
    const existing = pw.devtools.get(id)
    if (existing) return { host: existing, created: false }
    // The DevTools frontend is Mira's own chrome (devtools://), not profile
    // content, so the host view needs no session partition.
    const host = new WebContentsView()
    pw.window.contentView.addChildView(host)
    pw.devtools.set(id, host)
    view.webContents.setDevToolsWebContents(host.webContents)
    view.webContents.openDevTools({ mode: 'detach' })
    this.layout(pw)
    return { host, created: true }
  }

  /** Open the active tab's docked DevTools (if needed) and reveal the Cookies
   * view of the Application panel. The reveal drives the DevTools frontend — which
   * is Chromium's own chrome and whose internals shift between versions — so the
   * script is self-retrying and fully wrapped in try/catch: at worst DevTools stay
   * open on their default panel. Never closes an already-open inspector. Returns
   * true (DevTools are open after). Throws when there is no active web page. */
  private async inspectCookiesInActive(pw: ProfileWindow): Promise<boolean> {
    const id = pw.state.activeId
    if (!id || id === pw.settingsTabId) throw new Error('no active web page')
    const view = pw.views.get(id)
    if (!view) throw new Error('no active tab')
    const { host, created } = this.openActiveDevTools(pw, id, view)
    // A freshly opened host hasn't committed its devtools:// document yet; wait
    // for the load so executeJavaScript runs in the frontend, not about:blank.
    if (created && host.webContents.isLoadingMainFrame()) {
      await new Promise<void>((resolve) =>
        host.webContents.once('did-finish-load', () => resolve())
      )
    }
    try {
      await host.webContents.executeJavaScript(REVEAL_COOKIES_SCRIPT)
    } catch {
      // Frontend internals moved; leaving DevTools open is still useful.
    }
    return true
  }

  /** Discard a specific tab's page but keep the tab. If it is the active tab,
   * focus moves as in discardActiveTabIn; a background tab just loses its view.
   * Throws on an unknown id. */
  private discardTabIn(pw: ProfileWindow, id: string): { discarded: boolean; id: string } {
    const tab = pw.state.tabs.find((t) => t.id === id)
    if (!tab) throw new Error(`unknown tab: ${id}`)
    // Keep-awake tabs never sleep: discard is a no-op on them (the tab stays live).
    if (tab.keepAwake === true) return { discarded: false, id }
    if (pw.state.activeId === id) {
      this.discardActiveTabIn(pw)
      return { discarded: true, id }
    }
    // A background tab: free its view; the visible active tab is untouched.
    this.discardView(pw, id)
    this.pushTabs(pw)
    this.saveSession(pw)
    return { discarded: true, id }
  }

  /** Discard the active tab's page (Cmd+Alt+S): tear down its view to reclaim RAM,
   * keep the tab in the strip (asleep), and move focus to the nearest OTHER
   * already-loaded tab — never waking a sleeping one, else discarding would just
   * reload a page. If no other tab is loaded, a fresh home tab is opened to land
   * on and the discarded tab stays asleep. Returns the discarded id, or null if
   * there was no active tab. */
  private discardActiveTabIn(pw: ProfileWindow): { discarded: boolean; id: string | null } {
    const id = pw.state.activeId
    if (!id) return { discarded: false, id: null }
    // Keep-awake tabs never sleep: Cmd+Alt+S leaves a kept-awake active tab alone.
    if (pw.state.tabs.find((t) => t.id === id)?.keepAwake === true) {
      return { discarded: false, id }
    }
    // The active tab is itself loaded; nextLoadedTab skips it (it scans the tabs
    // around the active index) and any asleep tab, so focus lands on a live page.
    const target = nextLoadedTab(pw.state, new Set(pw.views.keys()))
    if (target) {
      // target is already materialized — just make it active, no reload.
      pw.state = stampActiveTab(selectTabPure(pw.state, target), Date.now())
      // The active tab changed: disarm any pinned tab armed by Cmd+W.
      pw.closeArmedId = null
      this.discardView(pw, id)
      this.notifyExtensionsActiveTab(pw)
      this.layout(pw)
      this.pushTabs(pw)
      this.saveSession(pw)
    } else {
      // No other live tab to land on: open a fresh one (it becomes active and
      // takes address-bar focus), then free the old view. newTabIn already
      // re-laid-out / pushed / saved the fresh tab.
      this.newTabIn(pw, this.appSettings.homeUrl, true)
      this.discardView(pw, id)
      this.pushTabs(pw)
      this.saveSession(pw)
    }
    return { discarded: true, id }
  }

  /** Wake (materialize + load) every tab that was awake at the previous quit and
   * is still in the strip — the Cmd+Shift+A target. Focus is untouched; already
   * loaded tabs (the active one, any woken earlier) are skipped by materializeTab.
   * Returns how many tabs it actually woke this call. */
  private wakeAllTabsIn(pw: ProfileWindow): { woken: number } {
    let woken = 0
    for (const tab of pw.state.tabs) {
      if (!pw.restoredLoadedIds.has(tab.id)) continue
      if (pw.views.has(tab.id)) continue
      this.materializeTab(pw, tab)
      woken++
    }
    if (woken > 0) {
      this.layout(pw)
      this.pushTabs(pw)
      this.saveSession(pw)
    }
    return { woken }
  }

  /** Put every loaded tab to sleep except the pinned, keep-awake and active ones
   * (the pick lives in tabsToSleep). Focus and layout are untouched: only
   * background views are torn down. Returns how many tabs it put to sleep. */
  private sleepAllTabsIn(pw: ProfileWindow): { slept: number } {
    const ids = tabsToSleep(pw.state, new Set(pw.views.keys()))
    for (const id of ids) this.discardView(pw, id)
    if (ids.length > 0) {
      this.pushTabs(pw)
      this.saveSession(pw)
    }
    return { slept: ids.length }
  }

  private selectTabIn(
    pw: ProfileWindow,
    id: string,
    opts: { focusPage?: boolean } = {}
  ): { id: string } {
    const tab = pw.state.tabs.find((t) => t.id === id)
    if (!tab) throw new Error(`unknown tab: ${id}`)
    pw.state = stampActiveTab(selectTabPure(pw.state, id), Date.now())
    // A tab switch breaks the Cmd+W double-press chain on a pinned tab.
    pw.closeArmedId = null
    // Lazy load: first selection is when a restored tab actually fetches its page.
    const wasLoaded = pw.views.has(id)
    this.materializeTab(pw, tab)
    // Re-selecting an already-loaded blank tab refreshes its home page so the
    // session snapshot (tab count, memory) is current. A first-time materialize
    // (wasLoaded false) already loaded a fresh home, so skip the reload then.
    if (wasLoaded && tab.url === '' && id !== pw.settingsTabId) {
      this.liveContents(pw, id)?.loadURL(this.blankPageUrl(pw))
    }
    this.notifyExtensionsActiveTab(pw)
    this.layout(pw)
    this.pushTabs(pw)
    this.saveSession(pw)
    if (opts.focusPage) this.focusActivePageIn(pw)
    return { id }
  }

  /** Hand the keyboard to the active tab's page after a user-driven tab switch,
   * so the first keystroke reaches the site instead of the chrome. Silently does
   * nothing when the move would steal focus or has no page to give it to — the
   * conditions live in shouldFocusPageOnTabSelect (focus-restore.ts). */
  private focusActivePageIn(pw: ProfileWindow): void {
    if (pw.window.isDestroyed()) return
    const activeId = pw.state.activeId
    const page = activeId ? this.liveContents(pw, activeId) : null
    const ok = shouldFocusPageOnTabSelect({
      userDriven: true,
      windowFocused: pw.window.isFocused(),
      hasActivePage: !!page,
      overlayOpen: pw.paletteOpen || pw.mediaGalleryOpen
    })
    if (!ok) return
    page?.focus()
  }

  /** Intercept Cmd+Up / Cmd+Down on `wc` (before the page or the macOS text
   * system can act on them) and step the tab strip. Wired on both the chrome and
   * every tab webContents so the shortcut works whatever holds focus. The menu
   * items carry the same accelerator for display only (registerAccelerator:false,
   * see menu.ts) so it is not handled twice. */
  private wireTabShortcuts(initialPw: ProfileWindow, wc: WebContents): void {
    // Wired on both the chrome wc (window-stable) and each tab wc (which may move
    // to another window on a tear-off). Resolve the owner from the wc: a tab view
    // finds its CURRENT window, the chrome wc matches no view and falls back to the
    // window it was wired against.
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      // A held Cmd+W closes one tab, not one per key repeat (close-key-repeat.ts).
      if (isRepeatedCloseKey(input, process.platform)) {
        closeKeyRepeatGuard.noteRepeat(Date.now())
        event.preventDefault()
        return
      }
      const mod = process.platform === 'darwin' ? input.meta : input.control
      if (!mod) return
      const pw = this.ownerByWebContents(wc) ?? initialPw
      // Cmd+Up / Cmd+Down (no Shift, no Alt): step the strip in its visible order.
      if (!input.shift && !input.alt && input.key === 'ArrowUp') {
        this.selectAdjacentTabIn(pw, -1)
        event.preventDefault()
      } else if (!input.shift && !input.alt && input.key === 'ArrowDown') {
        this.selectAdjacentTabIn(pw, 1)
        event.preventDefault()
      }
      // Cmd+Alt+Left / Cmd+Alt+Right: back/forward through recently-viewed tabs.
      // (Not Cmd+Shift+arrows: those collide with macOS text selection to
      // start/end of line, which we leave to the focused field.)
      // Cmd+Alt+Up: send the active tab to the head of its group (pinned grid,
      // its folder, or the loose tabs). Same method the move-tab-to-top command runs.
      else if (input.alt && !input.shift && input.key === 'ArrowUp') {
        this.moveTabToTopIn(pw)
        event.preventDefault()
      }
      // Ctrl+Cmd+Right: file the active tab into the folder right above it, or open
      // a new folder's name field. Not plain Cmd+Right (end of line in any text
      // field) nor Cmd+Shift+Right (select to end of line): taking either filed the
      // tab whenever the user edited text. Plain Cmd+Right goes to the page.
      else if (input.control && !input.shift && !input.alt && input.key === 'ArrowRight') {
        this.fileTabIntoFolderIn(pw, undefined, { edit: true })
        event.preventDefault()
      } else if (input.alt && input.key === 'ArrowLeft') {
        this.stepMruIn(pw, -1)
        event.preventDefault()
      } else if (input.alt && input.key === 'ArrowRight') {
        this.stepMruIn(pw, 1)
        event.preventDefault()
      }
      // Cmd+Shift+H: zen mode. Taken here, before the page, because sites bind it
      // themselves (Notion: "apply last highlight color") and swallow it, so the
      // menu accelerator never fired on them.
      else if (input.shift && !input.alt && input.key.toLowerCase() === 'h') {
        this.toggleZenIn(pw)
        event.preventDefault()
      }
    })
  }

  /** Wire the optical magnifier onto a tab's webContents, reusing the CDP
   * debugger stealth already attached. Two hooks:
   *  1. Inject the input shim + register its forwarding binding (re-asserted on
   *     each navigation, which also resets the zoom — a new page starts at 100%).
   *  2. Route the shim's forwarded wheel to magnifier-zoom (Cmd held) or -pan.
   *     All routing goes through the window's chrome webContents so the command
   *     context resolves the window (BrowserWindow.fromWebContents on a child
   *     view can be null).
   * Cmd detection is NOT tracked from main: the shim reads e.metaKey off the
   * wheel event itself (see MAGNIFIER_SHIM). A main-side "Cmd is held" boolean
   * was tried and removed: its keyUp could land on the chrome, another tab or
   * another app, leaving it stuck true — and the stale flag was then re-pushed
   * into every freshly loaded page, whose shim swallowed all plain wheel events
   * ("the page refuses to scroll after load" bug). */
  private wireMagnifier(initialPw: ProfileWindow, tabId: string, wc: WebContents): void {
    // Resolve the tab's CURRENT window at event time (it may have been torn off).
    const owner = (): ProfileWindow => this.ownerOf(tabId) ?? initialPw
    const dbg = wc.debugger
    const inject = (): void => {
      try {
        if (!dbg.isAttached()) dbg.attach('1.3')
        // bindingCalled is a Runtime-domain event; enable it before adding the
        // binding, then addBinding exposes window.__miraMagnifier to the shim.
        dbg.sendCommand('Runtime.enable').catch(() => {})
        dbg.sendCommand('Runtime.addBinding', { name: MAG_BINDING }).catch(() => {})
        dbg
          .sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: MAGNIFIER_SHIM })
          .catch(() => {})
        evalInWebContents(wc, MAGNIFIER_SHIM).catch(() => {})
      } catch {
        /* debugger not ready yet; did-finish-load re-asserts */
      }
    }
    inject()
    wc.on('did-finish-load', () => {
      // A fresh document drops the JS context (binding + shim) and any clip, and
      // conceptually resets the zoom: clear state, re-inject, re-apply (= clear).
      this.magnifierStates.delete(tabId)
      this.shimFlags.delete(tabId)
      inject()
      this.applyMagnifier(owner(), tabId)
    })
    dbg.on('message', (_e, method, params) => {
      if (method !== 'Runtime.bindingCalled' || params.name !== MAG_BINDING) return
      let msg: { t?: string; dy?: number; dx?: number; meta?: boolean; x?: number; y?: number }
      try {
        msg = JSON.parse(params.payload)
      } catch {
        return
      }
      if (msg.t !== 'wheel') return
      const pw = owner()
      const chrome = pw.window.webContents
      if (msg.meta) {
        // Anchor the zoom on the REAL cursor position (view surface CSS px), read
        // from main — NOT the page's clientX, which shifts once the page carries
        // the magnifier transform.
        const cursor = this.cursorInView(pw, tabId)
        if (!cursor) return
        this.deps.runCommand?.(chrome, 'magnifier-zoom', {
          deltaY: msg.dy ?? 0,
          cursorX: cursor.x,
          cursorY: cursor.y
        })
      } else {
        this.deps.runCommand?.(chrome, 'magnifier-pan', {
          deltaX: msg.dx ?? 0,
          deltaY: msg.dy ?? 0
        })
      }
    })
  }

  /** Apply tab `tabId`'s current magnifier state to its view: set (or clear) the
   * page-root CSS transform that realizes the zoom, and refresh the shim flags.
   * A composited transform is exact at every scale (the CDP viewport clip, tried
   * first, broke above ~2× — see magnifier.ts). */
  private applyMagnifier(pw: ProfileWindow, tabId: string): void {
    const view = pw.views.get(tabId)
    if (!view) return
    const wc = view.webContents
    const state = this.magnifierStates.get(tabId) ?? NO_MAGNIFIER
    const magnified = isMagnified(state)
    const js = magnified ? applyMagnifierJs(state) : CLEAR_MAGNIFIER_JS
    evalInWebContents(wc, js).catch(() => {})
    // Persistent red viewport frame while zoomed, so it is always obvious the
    // page is magnified (and why the wheel pans instead of scrolls).
    evalInWebContents(wc, magnifierFrameJs(magnified)).catch(() => {})
    this.updateShim(tabId, wc)
  }

  /** Push the shim's two capture flags for a tab, skipping the JS eval when they
   * have not changed. Both flags follow the magnified state and nothing else:
   * captureWheel while magnified (pan keeps working after Cmd is released) — the
   * first Cmd+scroll from 100% is caught by the shim's own e.metaKey read, not by
   * a flag from main; swallowClicks while magnified (Cmd+click still opens links
   * when not zoomed). */
  private updateShim(tabId: string, wc: WebContents): void {
    const magnified = isMagnified(this.magnifierStates.get(tabId) ?? NO_MAGNIFIER)
    const js = setShimFlags(magnified, magnified, this.appSettings.magnifierEnabled)
    if (this.shimFlags.get(tabId) === js) return
    this.shimFlags.set(tabId, js)
    evalInWebContents(wc, js).catch(() => {})
  }

  /** Arm / disarm the Cmd+scroll page-zoom gesture app-wide: persist the setting
   * and push the new gate into every live page's shim. Disarming also snaps every
   * magnified tab back to 100% — with the gesture gone, Cmd+wheel could no longer
   * zoom back out and the tab would be stuck in look-only mode. */
  private setMagnifierEnabled(enabled: boolean): void {
    if (this.appSettings.magnifierEnabled === enabled) return
    this.appSettings = withMagnifierEnabled(this.appSettings, enabled)
    this.deps.persistSettings(this.appSettings)
    for (const pw of this.openById.values()) {
      for (const [tabId, view] of pw.views) {
        if (!enabled && this.magnifierStates.has(tabId)) {
          this.magnifierStates.delete(tabId)
          this.applyMagnifier(pw, tabId)
        } else {
          this.updateShim(tabId, view.webContents)
        }
      }
    }
  }

  /** The cursor's position inside a tab's view, in surface CSS px (the space the
   * magnifier clip lives in), or null if the view is gone. Screen points are CSS
   * px on macOS, so this is: global cursor − window content origin − view offset.
   * Read live from main because the page's own clientX drifts once a clip is on. */
  private cursorInView(pw: ProfileWindow, tabId: string): { x: number; y: number } | null {
    const view = pw.views.get(tabId)
    if (!view || pw.window.isDestroyed()) return null
    const cursor = screen.getCursorScreenPoint()
    const content = pw.window.getContentBounds()
    const bounds = view.getBounds()
    return { x: cursor.x - content.x - bounds.x, y: cursor.y - content.y - bounds.y }
  }

  /** Pop up the native page right-click menu for `wc`. The item set is decided by
   * the pure, tested buildPageMenu (from the click target + this view's history);
   * here we only translate it to Electron menu items and popup. Mira actions
   * (`command` items) route through deps.runCommand so they hit the same registry
   * bus as the toolbar / socket; clipboard items run on the view itself. */
  private wireContextMenu(initialPw: ProfileWindow, wc: WebContents): void {
    wc.on('context-menu', async (_event, params) => {
      let mediaType: string = params.mediaType
      let srcURL = params.srcURL
      // An overlay on top of an image hides it from Chromium: look through the
      // stack in-page. Time-boxed so a busy page never delays the menu much.
      if (needsImageProbe(mediaType)) {
        const probed = await Promise.race([
          evalInWebContents(wc, imageUnderPointSource(params.x, params.y)).catch(() => ''),
          new Promise<string>((resolve) => setTimeout(() => resolve(''), 300))
        ])
        if (typeof probed === 'string' && probed) {
          mediaType = 'image'
          srcURL = probed
        }
      }
      // Pop the menu on the tab's CURRENT window (it may have been torn off).
      const pw = this.ownerByWebContents(wc) ?? initialPw
      if (pw.window.isDestroyed() || wc.isDestroyed()) return
      const items = buildPageMenu({
        linkURL: params.linkURL,
        selectionText: params.selectionText,
        isEditable: params.isEditable,
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        mediaType,
        srcURL,
        misspelledWord: params.misspelledWord,
        dictionarySuggestions: params.dictionarySuggestions
      })
      const template: MenuItemConstructorOptions[] = items.map((item) => {
        if (item.type === 'separator') return { type: 'separator' }
        if (item.type === 'role') {
          // Run the edit action on THIS view explicitly. A native `role` item goes
          // to the window's first responder, which is not necessarily the page
          // that was right-clicked, so its Copy could copy nothing.
          return { label: item.label, click: () => wc[item.role]() }
        }
        if (item.type === 'spelling') {
          return { label: item.label, click: () => wc.replaceMisspelling(item.replacement) }
        }
        if (item.type === 'disabled') return { label: item.label, enabled: false }
        if (item.type === 'download-stream') {
          // Resolve the precise permalink at the click point, then hand it to
          // yt-dlp via the registry (elementFromPoint runs in the tab, not here).
          return {
            label: item.label,
            click: () => void this.downloadStreamAt(wc, params.x, params.y)
          }
        }
        if (item.type === 'inspect-element') {
          // Open the docked DevTools and select the element at the click point.
          return {
            label: item.label,
            click: () => this.inspectElementAt(wc, params.x, params.y)
          }
        }
        return {
          label: item.label,
          enabled: item.enabled,
          click: () => this.deps.runCommand?.(wc, item.command, item.params)
        }
      })
      const menu = Menu.buildFromTemplate(template)
      // Extensions' own entries (chrome.contextMenus — e.g. Dark Reader's
      // toggles) go at the bottom, Chrome-style, as ready-made native items.
      const extensionItems = this.deps.extensions.contextMenuItems(wc, params)
      if (extensionItems.length > 0) {
        menu.append(new MenuItem({ type: 'separator' }))
        for (const item of extensionItems) menu.append(item)
      }
      menu.popup({ window: pw.window })
    })
  }

  /** Pop the native right-click menu for a tab in the sidebar. The item list is
   * the pure, tested buildTabMenu (fed this window's folders + the tab's own
   * folder); the popup below is the thin native part (like the page menu). Command
   * items route through deps.runCommand so they hit the same registry bus as
   * everything else, targeting THIS window's chrome. No-op on an unknown tab id or
   * a destroyed window. */
  private showTabMenuIn(pw: ProfileWindow, tabId: string): void {
    if (pw.window.isDestroyed()) return
    const tab = pw.state.tabs.find((t) => t.id === tabId)
    if (!tab) return
    const chrome = pw.window.webContents
    const items = buildTabMenu(
      {
        id: tab.id,
        pinned: tab.pinned === true,
        keepAwake: tab.keepAwake === true,
        folderId: tab.folderId ?? null
      },
      pw.folders.map((f) => ({ id: f.id, title: f.title }))
    )
    const template = items.map((item) => this.tabMenuItemToTemplate(item, chrome, tabId))
    Menu.buildFromTemplate(template).popup({ window: pw.window })
  }

  /** Convert one pure TabMenuItem to a native menu item, recursing into submenus.
   * Command items fire on the registry bus; `duplicate` is the select-then-
   * duplicate special case (no duplicate-by-id command exists — runDetached queues
   * both as microtasks in order, so select lands before duplicate reads the active
   * id). `chrome`/`tabId` are captured for the click handlers. */
  private tabMenuItemToTemplate(
    item: TabMenuItem,
    chrome: WebContents,
    tabId: string
  ): MenuItemConstructorOptions {
    if (item.type === 'separator') return { type: 'separator' }
    if (item.type === 'submenu') {
      return {
        label: item.label,
        submenu: item.items.map((sub) => this.tabMenuItemToTemplate(sub, chrome, tabId))
      }
    }
    if (item.type === 'duplicate') {
      return {
        label: item.label,
        click: () => {
          this.deps.runCommand?.(chrome, 'select-tab', { id: tabId })
          this.deps.runCommand?.(chrome, 'duplicate-active-tab')
        }
      }
    }
    return {
      label: item.label,
      enabled: item.enabled,
      click: () => this.deps.runCommand?.(chrome, item.command, item.params)
    }
  }

  /** Pop the native drop-down for the toolbar audio button: the audio history
   * (last tabs that emitted sound, all open profiles, with how long ago), click one
   * to bring it to the front. Item list from the pure, tested buildAudioMenu; the
   * popup is the thin native part (like the tab menu). Command items route through
   * deps.runCommand so they hit the same registry bus. No-op on a destroyed
   * window; shows a disabled placeholder when no tab has sounded. */
  private showAudioMenuIn(pw: ProfileWindow): void {
    if (pw.window.isDestroyed()) return
    const chrome = pw.window.webContents
    const items = buildAudioMenu(this.listAudioHistory(), Date.now())
    const template = items.map((item) => this.audioMenuItemToTemplate(item, chrome))
    Menu.buildFromTemplate(template).popup({ window: pw.window })
  }

  /** The active tab's live webContents, or null (Settings tab, asleep, gone). */
  private activeLiveContents(pw: ProfileWindow): WebContents | null {
    const activeId = pw.state.activeId
    return activeId ? this.liveContents(pw, activeId) : null
  }

  /** Pop the native Back / Forward drop-down: the active tab's session history in
   * that direction, click one to jump there. Item list from the pure, tested
   * buildNavHistoryMenu; the popup is the thin native part (like the audio menu).
   * Items route through deps.runCommand (go-to-history-index). */
  private showNavHistoryMenuIn(pw: ProfileWindow, direction: NavDirection): void {
    if (pw.window.isDestroyed()) return
    const wc = this.activeLiveContents(pw)
    const chrome = pw.window.webContents
    const items = wc
      ? buildNavHistoryMenu(
          wc.navigationHistory.getAllEntries(),
          wc.navigationHistory.getActiveIndex(),
          direction
        )
      : buildNavHistoryMenu([], -1, direction)
    const template: MenuItemConstructorOptions[] = items.map((item) =>
      item.type === 'disabled'
        ? { label: item.label, enabled: false }
        : {
            label: item.label,
            click: () => this.deps.runCommand?.(chrome, item.command, item.params)
          }
    )
    Menu.buildFromTemplate(template).popup({ window: pw.window })
  }

  /** Convert one pure AudioMenuItem to a native menu item. Command items fire on
   * the registry bus (activate-tab); the `disabled` placeholder is a greyed, inert
   * entry. `chrome` is captured for the click handlers. */
  private audioMenuItemToTemplate(
    item: AudioMenuItem,
    chrome: WebContents
  ): MenuItemConstructorOptions {
    if (item.type === 'disabled') return { label: item.label, enabled: false }
    return {
      label: item.label,
      click: () => this.deps.runCommand?.(chrome, item.command, item.params)
    }
  }

  /** Pop the native right-click menu for a folder header in the sidebar. Item
   * list from the pure, tested buildFolderMenu (fed the folder's collapse state +
   * color); the popup is the thin native part. No-op on an unknown folder id or a
   * destroyed window. */
  private showFolderMenuIn(pw: ProfileWindow, folderId: string): void {
    if (pw.window.isDestroyed()) return
    const folder = pw.folders.find((f) => f.id === folderId)
    if (!folder) return
    const chrome = pw.window.webContents
    const items = buildFolderMenu({
      id: folder.id,
      collapsed: folder.collapsed,
      color: folder.color ?? null
    })
    const template = items.map((item) => this.folderMenuItemToTemplate(item, chrome))
    Menu.buildFromTemplate(template).popup({ window: pw.window })
  }

  /** Convert one pure FolderMenuItem to a native menu item, recursing into
   * submenus. Command items fire on the registry bus; `checked` renders a native
   * checkmark (the active color). `chrome` is captured for the click handlers. */
  private folderMenuItemToTemplate(
    item: FolderMenuItem,
    chrome: WebContents
  ): MenuItemConstructorOptions {
    if (item.type === 'separator') return { type: 'separator' }
    if (item.type === 'submenu') {
      return {
        label: item.label,
        submenu: item.items.map((sub) => this.folderMenuItemToTemplate(sub, chrome))
      }
    }
    return {
      label: item.label,
      enabled: item.enabled,
      ...(item.checked !== undefined ? { type: 'checkbox' as const, checked: item.checked } : {}),
      click: () => this.deps.runCommand?.(chrome, item.command, item.params)
    }
  }

  /** Right-click "Download Video" on a streamed video: resolve the precise
   * permalink for the video at the click point (in the tab's DOM), then route it
   * to the `download-video-url` command (yt-dlp). Falls back to the page URL when
   * no permalink is found. Best-effort — logs and gives up on failure. */
  private async downloadStreamAt(wc: WebContents, x: number, y: number): Promise<void> {
    try {
      const resolved = (await evalInWebContents(wc, nearestVideoPermalinkSource(x, y))) as unknown
      const url = typeof resolved === 'string' && resolved ? resolved : wc.getURL()
      if (!url) return
      this.deps.runCommand?.(wc, 'download-video-url', { url })
    } catch (error) {
      console.error('[mira] download-stream: could not resolve video URL', error)
    }
  }

  /** Open the docked DevTools for the right-clicked tab and reveal the Elements
   * panel with the element at (x, y) selected — the Chrome "Inspect Element"
   * flow. openActiveDevTools ensures the inspector renders INTO our host view
   * (not a native docked panel that overlaps the toolbar); inspectElement then
   * switches to Elements and selects the node at the click point. No-op if the
   * tab's window/view is gone. */
  private inspectElementAt(wc: WebContents, x: number, y: number): void {
    const pw = this.ownerByWebContents(wc)
    if (!pw || pw.window.isDestroyed()) return
    const id = this.tabIdForWebContents(pw, wc)
    if (!id) return
    const view = pw.views.get(id)
    if (!view) return
    this.openActiveDevTools(pw, id, view)
    wc.inspectElement(x, y)
  }

  /** Step to the tab one position from the active one (arrow up/down): -1 for the
   * previous, +1 for the next. Wraps around the ends. Steps through every tab,
   * asleep or not — the target materializes on selection. */
  private selectAdjacentTabIn(pw: ProfileWindow, direction: 1 | -1): { id: string | null } {
    // Walk the VISIBLE order (pinned, then expanded folders' tabs, then loose),
    // skipping the tabs of collapsed folders — the sidebar's top-to-bottom order.
    const target = nextNavigableTabId(
      pw.sidebarRows.listed(pw.state.tabs),
      pw.folders,
      pw.state.activeId,
      direction
    )
    if (!target) return { id: null }
    // selectTabIn materializes the (possibly asleep) target, re-lays-out and saves.
    this.selectTabIn(pw, target, { focusPage: true })
    return { id: target }
  }

  /** Tidy the window's strip: duplicates under their first occurrence, same-site
   * tabs together (see tab-tidy.ts). Order-only, like moveTabIn — the visible view
   * and the active tab do not change, so no re-layout, just push and persist. */
  private tidyTabsIn(pw: ProfileWindow): { moved: number } {
    const { tabs, moved } = tidyTabOrder(pw.state.tabs)
    if (moved === 0) return { moved: 0 }
    pw.state = { ...pw.state, tabs }
    this.pushTabs(pw)
    this.saveSession(pw)
    return { moved }
  }

  /** Send a tab (default: the active one) to the head of its own group — pinned
   * grid, its folder, or the loose tabs (see commands/tab-top.ts). Order-only,
   * through moveTabIn: focus and the visible view do not change. */
  private moveTabToTopIn(
    pw: ProfileWindow,
    tabId?: string
  ): { id: string | null; moved: boolean; toIndex: number } {
    const id = tabId ?? pw.state.activeId
    const toIndex = id ? topIndexOf(pw.state.tabs, id) : null
    if (!id || toIndex === null) return { id: null, moved: false, toIndex: -1 }
    const moved = pw.state.tabs[toIndex].id !== id
    if (moved) this.moveTabIn(pw, id, toIndex)
    return { id, moved, toIndex }
  }

  /** Cmd+Right: file a tab (default: the active one) into the folder drawn
   * right above it in the sidebar, or into a new folder when there is none (see
   * commands/tab-file.ts). The active view does not change. */
  private fileTabIntoFolderIn(
    pw: ProfileWindow,
    tabId?: string,
    opts: { title?: string; edit?: boolean } = {}
  ): { id: string | null; filed: 'joined' | 'created' | 'none'; folderId: string | null } {
    const id = tabId ?? pw.state.activeId
    const plan = id ? planFileIntoFolder(pw.state.tabs, pw.folders, id) : null
    if (!id || !plan) return { id: null, filed: 'none', folderId: null }
    if (plan.kind === 'stay') {
      const tab = pw.state.tabs.find((t) => t.id === id)
      return { id, filed: 'none', folderId: tab?.folderId ?? null }
    }
    if (plan.kind === 'new') {
      const { id: folderId } = this.createTabFolderIn(
        pw,
        opts.title ?? 'New folder',
        id,
        opts.edit === true
      )
      return { id, filed: 'created', folderId }
    }
    pw.state = setTabFolderPure(moveTabPure(pw.state, id, plan.toIndex), id, plan.folderId)
    // A collapsed folder would hide the tab just filed, the one being looked at.
    if (plan.expand) pw.folders = setFolderCollapsedPure(pw.folders, plan.folderId, false)
    this.pushTabs(pw)
    this.saveSession(pw)
    return { id, filed: 'joined', folderId: plan.folderId }
  }

  private moveTabIn(pw: ProfileWindow, id: string, toIndex: number): { id: string } {
    if (!pw.state.tabs.some((t) => t.id === id)) throw new Error(`unknown tab: ${id}`)
    pw.state = moveTabPure(pw.state, id, toIndex)
    // Reordering changes only the strip order, not which view is visible — no
    // layout needed, just re-push the new order and persist it.
    this.pushTabs(pw)
    this.saveSession(pw)
    return { id }
  }

  /** Pin or unpin a tab. Pinning moves it into the block of squares at the head
   * of the strip; unpinning drops it back to the head of the regular tabs (see
   * pinTab / unpinTab in tab-store). Order-only: the active view is untouched,
   * so no re-layout — just push the new strip and persist it. Throws on an
   * unknown id. */
  private setTabPinnedIn(
    pw: ProfileWindow,
    id: string,
    pinned: boolean
  ): { id: string; pinned: boolean } {
    if (!pw.state.tabs.some((t) => t.id === id)) throw new Error(`unknown tab: ${id}`)
    pw.state = pinned ? pinTabPure(pw.state, id) : unpinTabPure(pw.state, id)
    // A pinned tab is never in a folder (it lives in the pinned grid above the
    // folders section) — pinning takes it out of whatever folder it was in.
    if (pinned) pw.state = setTabFolderPure(pw.state, id, null)
    this.pushTabs(pw)
    this.saveSession(pw)
    return { id, pinned }
  }

  /** Set or clear a tab's keep-awake flag. Turning it ON wakes the tab if it was
   * asleep (a kept-awake tab must be live by definition) and lays out so the
   * freshly materialized background view is hidden behind the active one; turning
   * it OFF just drops the flag (the tab stays as loaded as it currently is). Throws
   * on an unknown id. */
  private setTabKeepAwakeIn(
    pw: ProfileWindow,
    id: string,
    keepAwake: boolean
  ): { id: string; keepAwake: boolean } {
    const tab = pw.state.tabs.find((t) => t.id === id)
    if (!tab) throw new Error(`unknown tab: ${id}`)
    pw.state = setKeepAwakePure(pw.state, id, keepAwake)
    // Enabling keep-awake on a sleeping tab wakes it now (it may never be selected,
    // yet must stay alive across the session and restarts).
    if (keepAwake && !pw.views.has(id) && id !== pw.settingsTabId) {
      this.materializeTab(pw, tab)
      this.layout(pw)
    }
    this.pushTabs(pw)
    this.saveSession(pw)
    return { id, keepAwake }
  }

  // --- Tab folders. Metadata lives in pw.folders; membership on each tab's
  // folderId. Every mutation re-pushes the strip + folders and persists. ---

  private createTabFolderIn(
    pw: ProfileWindow,
    title: string,
    tabId?: string,
    edit = false
  ): { id: string } {
    const id = randomUUID()
    pw.folders = addFolderPure(pw.folders, { id, title, collapsed: false })
    if (tabId) {
      // Move the tab in, but never a pinned tab (pinned tabs aren't in folders).
      const tab = pw.state.tabs.find((t) => t.id === tabId)
      if (tab && tab.pinned !== true) pw.state = setTabFolderPure(pw.state, tabId, id)
    }
    this.pushTabs(pw)
    this.saveSession(pw)
    // Interactive create ("New Folder…"): open the sidebar's name field on this
    // folder. Focus must be handed to the chrome first — the active tab's
    // WebContentsView is a separate webContents and holds the keyboard, so the
    // auto-focused input would render selected but swallow no keystroke (same
    // move as the palette and the address bar). Sent AFTER pushTabs so the
    // chrome already knows the folder when it opens the editor.
    if (edit) this.openFolderEditor(pw, id)
    return { id }
  }

  private openFolderEditor(pw: ProfileWindow, id: string): void {
    if (pw.window.isDestroyed()) return
    pw.window.webContents.focus()
    pw.window.webContents.send('mira:edit-tab-folder', { id })
  }

  private editTabFolderIn(pw: ProfileWindow, id: string): { editing: boolean } {
    if (!hasFolder(pw.folders, id)) return { editing: false }
    this.openFolderEditor(pw, id)
    return { editing: true }
  }

  private renameTabFolderIn(pw: ProfileWindow, id: string, title: string): { renamed: boolean } {
    if (!hasFolder(pw.folders, id)) return { renamed: false }
    pw.folders = renameFolderPure(pw.folders, id, title)
    this.pushTabs(pw)
    this.saveSession(pw)
    return { renamed: true }
  }

  private removeTabFolderIn(pw: ProfileWindow, id: string): { removed: boolean } {
    if (!hasFolder(pw.folders, id)) return { removed: false }
    // Drop the metadata AND free its tabs (they fall back to the loose section —
    // removing a folder never closes tabs).
    pw.folders = removeFolderPure(pw.folders, id)
    pw.state = clearFolderMembership(pw.state, id)
    this.pushTabs(pw)
    this.saveSession(pw)
    return { removed: true }
  }

  private toggleTabFolderIn(
    pw: ProfileWindow,
    id: string,
    collapsed?: boolean
  ): { collapsed: boolean } {
    if (!hasFolder(pw.folders, id)) throw new Error(`unknown folder: ${id}`)
    pw.folders = setFolderCollapsedPure(pw.folders, id, collapsed)
    this.pushTabs(pw)
    this.saveSession(pw)
    // Non-null: hasFolder guaranteed it above, and setFolderCollapsed kept the id.
    return { collapsed: pw.folders.find((f) => f.id === id)!.collapsed }
  }

  private setTabFolderColorIn(
    pw: ProfileWindow,
    id: string,
    color: string | null
  ): { updated: boolean } {
    if (!hasFolder(pw.folders, id)) return { updated: false }
    pw.folders = setFolderColorPure(pw.folders, id, color)
    this.pushTabs(pw)
    this.saveSession(pw)
    return { updated: true }
  }

  private moveTabToFolderIn(
    pw: ProfileWindow,
    tabId: string,
    folderId: string | null
  ): { moved: boolean } {
    const tab = pw.state.tabs.find((t) => t.id === tabId)
    if (!tab) return { moved: false }
    if (folderId !== null && !hasFolder(pw.folders, folderId)) return { moved: false }
    // A pinned tab lives in the pinned grid, never in a folder.
    if (tab.pinned === true && folderId !== null) return { moved: false }
    pw.state = setTabFolderPure(pw.state, tabId, folderId)
    this.pushTabs(pw)
    this.saveSession(pw)
    return { moved: true }
  }

  /** Make a tab's sidebar row findable: show the sidebar, expand the collapsed
   * folder holding the tab, then ask the chrome to scroll the row into view and
   * flash it. Sent after the push so the row is already rendered. */
  private revealTabIn(
    pw: ProfileWindow,
    tabId?: string
  ): { revealed: boolean; tabId: string | null } & RevealPlan {
    const id = tabId ?? pw.state.activeId
    const tab = id ? pw.state.tabs.find((t) => t.id === id) : undefined
    if (!tab) return { revealed: false, tabId: null, showPanel: false, expandFolderId: null }
    const plan = planReveal(tab, pw.folders, pw.panelCollapsed)
    const pending = pw.sidebarRows.release(tab.id)
    if (plan.expandFolderId) {
      pw.folders = setFolderCollapsedPure(pw.folders, plan.expandFolderId, false)
    }
    if (plan.showPanel) this.toggleTabsPanelIn(pw, false)
    else if (plan.expandFolderId || pending) {
      this.pushTabs(pw)
      this.saveSession(pw)
    }
    if (!pw.window.isDestroyed()) pw.window.webContents.send('mira:reveal-tab', { id: tab.id })
    return { revealed: true, tabId: tab.id, ...plan }
  }

  private toggleTabsPanelIn(pw: ProfileWindow, collapsed?: boolean): { collapsed: boolean } {
    pw.panelCollapsed = collapsed ?? !pw.panelCollapsed
    // Toggled during HTML fullscreen: the new state becomes the restore target
    // (the user's last word wins over the pre-fullscreen snapshot).
    if (pw.htmlFullScreen) {
      pw.htmlFullScreen = panelChanged(pw.htmlFullScreen, { tabsCollapsed: pw.panelCollapsed })
    }
    this.layout(pw)
    this.pushTabs(pw)
    this.saveSession(pw)
    return { collapsed: pw.panelCollapsed }
  }

  /** Toggle zen (focus) mode: hide/show the toolbar, status bar, and both side
   * panels together, restoring the panels to their pre-zen state on exit. The
   * pure state transition (snapshot on entry, restore on exit) lives in nextZen;
   * here we only apply it. Setting chromeHidden BEFORE toggling the panels makes
   * the pushTabs inside toggleTabsPanelIn carry the new zen flag to the chrome. */
  private toggleZenIn(pw: ProfileWindow, hidden?: boolean): { hidden: boolean } {
    const live = { tabsCollapsed: pw.panelCollapsed, skillPaneOpen: pw.skillPane.open }
    const { zen, apply } = nextZen(
      { hidden: pw.chromeHidden, snapshot: pw.zenSnapshot },
      live,
      hidden
    )
    pw.chromeHidden = zen.hidden
    pw.zenSnapshot = zen.snapshot
    // Both push the chrome + re-layout: toggleTabsPanelIn sends mira:tabs-changed
    // (carrying chromeHidden), setSkillPaneIn sends mira:skill-pane.
    this.toggleTabsPanelIn(pw, apply.tabsCollapsed)
    this.setSkillPaneIn(pw, { ...pw.skillPane, open: apply.skillPaneOpen })
    return { hidden: zen.hidden }
  }

  /** Add a url favorite under `parentId` (a folder id, or undefined = top level).
   * With no url, bookmark `target`'s active tab. Idempotent by url — an
   * already-saved page (anywhere in the tree) returns the existing node with
   * created:false and no write. Throws when a url must be resolved from the active
   * tab but there is none, or when parentId is unknown / not a folder. */
  /** Add a url favorite. With no url, bookmark `target`'s active tab (resolving the
   * url/title here is the only window-bound part; the tree work is the controller's).
   * Idempotent by url — see BookmarksController.addUrl. */
  private addBookmarkIn(
    target: ProfileWindow | null,
    url?: string,
    title?: string,
    parentId?: string
  ): { node: BookmarkNode; created: boolean } {
    // A target is always needed now: favorites are per profile, so we must know
    // WHICH profile's tree to add to (not just to read the active tab's url).
    if (!target || target.window.isDestroyed()) throw new Error('no target window')
    let finalUrl = url
    let finalTitle = title
    if (finalUrl === undefined) {
      const active = target.state.tabs.find((t) => t.id === target.state.activeId)
      if (!active) throw new Error('no active tab')
      finalUrl = active.url
      if (finalTitle === undefined) finalTitle = active.title
    }
    return this.bookmarksFor(target.id).addUrl(finalUrl, finalTitle ?? '', parentId)
  }

  /** Open a favorite's url in a new tab of `target` and focus it (address-bar
   * focus, like any other new tab). Throws on an unknown id, a folder id, or no
   * target. */
  private openBookmarkIn(target: ProfileWindow | null, id: string): { tabId: string; url: string } {
    if (!target || target.window.isDestroyed()) throw new Error('no target window')
    const url = this.bookmarksFor(target.id).urlFor(id)
    const tab = this.newTabIn(target, url, true)
    return { tabId: tab.id, url }
  }

  /** The FOCUSED profile's favorites tree, for the native Bookmarks menu (menu.ts,
   * via index.ts). The menu is app-global but shows one profile at a time; it is
   * rebuilt on focus change (onChange), so it always mirrors the front window. */
  listBookmarksTree(): BookmarkTree {
    // openById is keyed by windowId now, so fall back to a window's PROFILE id.
    const id = this.focusedId() ?? this.openById.values().next().value?.id
    return id ? this.bookmarksFor(id).get() : []
  }

  listProfiles(): {
    profiles: Array<ProfileInfo & { open: boolean }>
    focused: string | null
  } {
    return {
      profiles: this.profiles.map((p) => ({
        ...this.toProfileInfo(p),
        open: this.windowsForProfile(p.id).length > 0
      })),
      focused: this.focusedId()
    }
  }

  /** Cross-profile list of every open tab that has emitted sound, unordered
   * (list-audio-history ranks it). Walks every OPEN profile window only: a closed
   * profile has no live strip to go back to. */
  listAudioHistory(): AudioHistoryEntry[] {
    const entries: AudioHistoryEntry[] = []
    for (const pw of this.openById.values()) {
      const label = findById(this.profiles, pw.id)?.label ?? pw.id
      for (const tab of pw.state.tabs) {
        if (tab.lastAudibleAt === undefined) continue
        entries.push({
          tabId: tab.id,
          profileId: pw.id,
          profileLabel: label,
          title: tab.title || tab.url || 'Untitled',
          url: tab.url,
          favicon: chromeSafeImageUrl(this.wantsProxy(pw.id), tab.favicon),
          lastAudibleAt: tab.lastAudibleAt,
          audible: this.liveContents(pw, tab.id)?.isCurrentlyAudible() === true
        })
      }
    }
    return entries
  }

  /** Cross-profile snapshot of every loaded tab with the memory of its renderer
   * process, ranked heaviest-first. Walks every OPEN profile window (a closed
   * profile has no live views), maps each loaded tab to its OS pid, and reads the
   * pid's working set from the app metrics. Asleep tabs and the Settings tab have
   * no WebContentsView, so they never appear. The `shared` count and the distinct
   * total account for renderer reuse (several same-site tabs on one process). */
  listTabMemory(): TabMemoryReport {
    const memoryByPid = new Map<number, number>()
    // Prefer the last `top` footprint (resident + compressed, see heavy-tabs.ts)
    // over the working set, which shrinks as macOS compresses a renderer's pages.
    // A pid the sample has not seen yet (a tab woken since) keeps its working set.
    for (const m of this.deps.getProcessMemory()) {
      memoryByPid.set(m.pid, this.lastFootprint.get(m.pid) ?? m.bytes)
    }
    const allPids = [...memoryByPid.keys()]
    return buildTabMemoryReport(this.loadedTabFrames(), memoryByPid, allPids)
  }

  /** Every loaded tab of every open window with its frame subtree (main frame +
   * out-of-process subframes, each with its OS pid). Asleep tabs and the
   * Settings tab have no view and are skipped. */
  private loadedTabFrames(): RawTab[] {
    // Gather each loaded tab's full frame subtree: the main frame plus every
    // out-of-process (cross-origin) subframe, each on its own renderer under
    // site-per-process. The pure builder collapses these to distinct processes,
    // sums them per tab, and buckets every non-tab process into `otherBytes`.
    const tabs: RawTab[] = []
    for (const pw of this.openById.values()) {
      const label = findById(this.profiles, pw.id)?.label ?? pw.id
      for (const tab of pw.state.tabs) {
        const view = pw.views.get(tab.id)
        if (!view) continue // asleep: no view, no process, no footprint
        const frames: RawFrame[] = []
        try {
          const main = view.webContents.mainFrame
          // framesInSubtree includes the main frame as its first element.
          for (const f of main.framesInSubtree) {
            let pid: number
            try {
              // osProcessId is the OS pid getAppMetrics keys on; processId is
              // Chromium's INTERNAL id and never matches the metrics — using it
              // left every tab at 0 bytes and dumped all memory into `other`.
              pid = f.osProcessId
            } catch {
              continue // a frame torn down mid-walk — skip it
            }
            if (!pid) continue // process not attached yet (frame still spawning)
            frames.push({ pid, url: f.url, main: f === main })
          }
        } catch {
          continue // the view's webContents died mid-walk — skip the tab
        }
        if (frames.length === 0) continue
        tabs.push({
          tabId: tab.id,
          profileId: pw.id,
          profileLabel: label,
          title: tab.title || tab.url || 'Untitled',
          url: tab.url,
          favicon: chromeSafeImageUrl(this.wantsProxy(pw.id), tab.favicon),
          active: pw.state.activeId === tab.id,
          keepAwake: tab.keepAwake === true,
          frames
        })
      }
    }
    return tabs
  }

  /** Start the heavy-tab monitor: sample every HEAVY_TAB_SAMPLE_MS, flag the
   * tabs past the threshold (a badge in the sidebar) and toast each one once
   * when it crosses. Called once by index.ts after the windows are up. */
  startHeavyTabMonitor(): void {
    if (this.heavyTimer) return
    this.heavyTimer = setInterval(() => void this.refreshHeavyTabs(), HEAVY_TAB_SAMPLE_MS)
    void this.refreshHeavyTabs()
  }

  stopHeavyTabMonitor(): void {
    if (this.heavyTimer) clearInterval(this.heavyTimer)
    this.heavyTimer = null
  }

  /** Start the auto-sleep sweep (rules in auto-sleep.ts). Called once by index.ts
   * after the windows are up. */
  startAutoSleep(): void {
    if (this.autoSleepTimer) return
    // The timer always runs; a sweep while auto-sleep is off only does nothing,
    // so turning it back on needs no restart.
    this.autoSleepTimer = setInterval(() => {
      if (this.appSettings.autoSleep.enabled) void this.autoSleepNow(false)
    }, AUTO_SLEEP_SWEEP_MS)
  }

  stopAutoSleep(): void {
    if (this.autoSleepTimer) clearInterval(this.autoSleepTimer)
    this.autoSleepTimer = null
  }

  /** One sweep over every open window: record the active tabs as seen, pick the
   * long-unseen loaded tabs, keep the ones holding unsent typed text, and put the
   * rest to sleep (on a dry run, only report them). */
  async autoSleepNow(dryRun: boolean): Promise<AutoSleepReport> {
    const report: AutoSleepReport = { slept: [], keptForText: [] }
    if (this.autoSleeping) return report
    this.autoSleeping = true
    try {
      const now = Date.now()
      for (const pw of [...this.openById.values()]) {
        if (pw.state.activeId) this.seenAt.set(pw.state.activeId, now)
        const loaded = new Set([...pw.views.keys()].filter((id) => id !== pw.settingsTabId))
        const audible = new Set(
          [...loaded].filter((id) => this.liveContents(pw, id)?.isCurrentlyAudible() === true)
        )
        const idleMs = this.appSettings.autoSleep.idleHours * 60 * 60 * 1000
        const ids = autoSleepCandidates(pw.state, loaded, audible, this.seenAt, now, idleMs)
        const toSleep: string[] = []
        for (const id of ids) {
          const tab = pw.state.tabs.find((t) => t.id === id)
          if (!tab) continue
          const entry: AutoSleepTab = { id, title: tab.title, url: tab.url }
          const typed = this.typedTabs.has(id)
          let probe: unknown = false
          if (typed) {
            const wc = this.liveContents(pw, id)
            probe = wc
              ? await evalInWebContents(wc, PAGE_TEXT_PROBE).catch((e: unknown) =>
                  e instanceof Error ? e : new Error(String(e))
                )
              : new Error('no page')
          }
          if (keepForText(typed, probe)) report.keptForText.push(entry)
          else {
            report.slept.push(entry)
            toSleep.push(id)
          }
        }
        // The window may have closed, or the user switched tabs, while a probe ran.
        if (dryRun || toSleep.length === 0 || !this.openById.has(pw.windowId)) continue
        const slept = toSleep.filter((id) => id !== pw.state.activeId && pw.views.has(id))
        for (const id of slept) this.discardView(pw, id)
        if (slept.length > 0) {
          console.log(
            `[mira] auto-sleep: ${slept.length} tab(s) put to sleep in window ${pw.windowId}`
          )
          this.pushTabs(pw)
          this.saveSession(pw)
        }
      }
      return report
    } finally {
      this.autoSleeping = false
    }
  }

  /** One sample: read every process footprint with `top`, sum it per loaded tab
   * (all its frame processes), update the heavy set, re-push the sidebars when a
   * badge changed, and toast the tabs that just crossed in the focused window.
   * Returns the heavy set (tabId → bytes) for the socket command. */
  async refreshHeavyTabs(): Promise<Map<string, number>> {
    if (this.heavySampling) return this.heavyTabs
    this.heavySampling = true
    try {
      const footprint = await sampleFootprint()
      if (footprint.size === 0) return this.heavyTabs // top failed: keep the last state
      this.lastFootprint = footprint
      const tabs = this.loadedTabFrames()
      const sample = tabs.map((t) => ({
        tabId: t.tabId,
        bytes: [...new Set(t.frames.map((f) => f.pid))].reduce(
          (sum, pid) => sum + (footprint.get(pid) ?? 0),
          0
        )
      }))
      const { heavy, crossed } = updateHeavyTabs(this.heavyTabs, sample)
      const changed = !sameHeavyBadges(this.heavyTabs, heavy)
      this.heavyTabs = heavy
      if (changed) {
        for (const pw of this.openById.values()) this.pushTabs(pw)
      }
      // The toast only shows on a focused window (mayShowToast): in the
      // background, the sidebar badge alone carries the alert.
      const message = heavyTabMessage(
        crossed.map((id) => ({
          title: tabs.find((t) => t.tabId === id)?.title ?? 'A tab',
          bytes: heavy.get(id) ?? 0
        }))
      )
      const focused = this.findByWindow(BrowserWindow.getFocusedWindow())
      if (message && focused) void showToast(focused, message)
      return heavy
    } finally {
      this.heavySampling = false
    }
  }

  /** Discard a tab by its globally-unique id, in whichever open profile window
   * owns it (tab ids are UUIDs, so at most one window matches). Backs the
   * `discard-tab` command; the Tabs settings panel spans profiles, so the owning
   * window is not necessarily the focused one. Runs the normal discard on it. */
  /** Close a tab by its globally-unique id, in WHICHEVER window holds it. An
   * external caller (socket/MCP) binds to the focused window, and Mira is by
   * definition not focused while a script drives it — so `close-tab` on a tab of
   * any other window failed with `unknown tab` even though the id names exactly one
   * tab in the whole app. Same resolution as discardTabAnywhere / exec-js. */
  private closeTabAnywhere(tabId: string, origin?: CommandOrigin): { closed: boolean } {
    for (const pw of this.openById.values()) {
      if (pw.state.tabs.some((t) => t.id === tabId)) return this.closeTabIn(pw, tabId, 'neighbor', 'close-tab', origin)
    }
    throw new Error(`unknown tab: ${tabId}`)
  }

  private discardTabAnywhere(tabId: string): { discarded: boolean; id: string } {
    for (const pw of this.openById.values()) {
      if (pw.state.tabs.some((t) => t.id === tabId)) return this.discardTabIn(pw, tabId)
    }
    throw new Error(`unknown tab: ${tabId}`)
  }

  /** Set/clear keep-awake by the tab's globally-unique id, in WHICHEVER window
   * holds it. An external caller (`mira call set-tab-awake --params
   * '{"tabId":…}'`) is never bound to the right window, and answering `unknown
   * tab` for an id `mira tabs` just listed read as "the tab is gone" (2026-12-09).
   * Same resolution as closeTabAnywhere / discardTabAnywhere. */
  private setTabKeepAwakeAnywhere(tabId: string, keepAwake: boolean): { id: string; keepAwake: boolean } {
    for (const pw of this.openById.values()) {
      if (pw.state.tabs.some((t) => t.id === tabId)) {
        return this.setTabKeepAwakeIn(pw, tabId, keepAwake)
      }
    }
    throw new Error(`unknown tab: ${tabId}`)
  }

  private focusedId(): string | null {
    return this.findByWindow(BrowserWindow.getFocusedWindow())?.id ?? null
  }

  private findByWindow(window: BrowserWindow | null): ProfileWindow | null {
    if (!window) return null
    for (const pw of this.openById.values()) {
      if (pw.window === window) return pw
    }
    return null
  }

  /** Window-open handler for extension pages (browser-action popups, option
   * pages…). The electron-chrome-extensions lib creates its browser-action popup
   * as a bare BrowserWindow with NO window-open handler, so a `window.open(url,
   * "_blank")` from inside it (e.g. an extension's "Get started" link → an external site)
   * escapes into an unmanaged OS window while the popup self-closes on blur —
   * "a popup that opens and closes instantly". We route it into a Mira tab
   * instead, mirroring what tab views do (see the tab setWindowOpenHandler).
   * OAuth/SSO popups (disposition new-window/new-popup) are left as real windows
   * so window.opener survives. Returns null when this wc is not an extension
   * page, so index.ts leaves Electron's default untouched for everything else. */
  handleExtensionWindowOpen(
    openerWc: WebContents,
    details: WindowOpenDetails
  ): { action: 'deny' } | { action: 'allow' } | null {
    const decision = decideExtensionWindowOpen(openerWc.getURL(), details)
    // Not an extension page → leave Electron's default alone (index.ts allows).
    if (decision.kind === 'ignore') return null
    // Keep OAuth/SSO popups as real child windows (window.opener must survive).
    if (decision.kind === 'popup') return { action: 'allow' }
    // The popup BrowserWindow is a child of the profile window it belongs to;
    // fall back to the focused profile window if that link is missing.
    const popupWin = BrowserWindow.fromWebContents(openerWc)
    const parent = popupWin?.getParentWindow() ?? null
    const target = this.findByWindow(parent) ?? this.findByWindow(BrowserWindow.getFocusedWindow())
    if (!target) return { action: 'allow' }
    // Same foreground/background rule as a page link: a Cmd+click inside an
    // extension popup loads behind. focusChrome is ignored on the background path.
    this.newTabIn(target, decision.url, true, undefined, decision.background, decision)
    return { action: 'deny' }
  }

  // --- Multi-window-per-profile resolution ---
  // A profile can have several windows open at once (a torn-off tab, see
  // detach-tab). These helpers replace the old `openById.get(profileId)` (which
  // assumed one window per profile) everywhere a profile's window(s) are needed.

  /** The card service, built on first use. */
  private get cards(): CardService {
    return (this.cardService ??= new CardService({
      userDataDir: this.deps.userDataDir,
      windowFor: (profileId) => this.aWindowForProfile(profileId)?.window ?? null,
      toast: (profileId, message) => {
        const pw = this.aWindowForProfile(profileId)
        if (pw) void showToast(pw, message)
      }
    }))
  }

  /** The login service, built on first use. It BORROWS the card service's
   * Bitwarden plumbing (session keys + the profile → account map), so the two
   * features never disagree on which vault a profile writes to and one unlock
   * covers both. */
  private get logins(): LoginService {
    return (this.loginService ??= new LoginService({
      userDataDir: this.deps.userDataDir,
      access: this.cards.vaultAccess(),
      windowFor: (profileId) => this.aWindowForProfile(profileId)?.window ?? null,
      toast: (profileId, message) => {
        const pw = this.aWindowForProfile(profileId)
        if (pw) void showToast(pw, message)
      }
    }))
  }

  /** Form memory (ordinary text fields, offered back through a datalist), built
   * on first use. Unlike the card service it needs nothing but a place on disk:
   * every profile remembers its own fields. */
  private get formMemory(): FormMemoryService {
    return (this.formMemoryService ??= new FormMemoryService(this.deps.userDataDir))
  }

  /** Which tab (and therefore which profile and which page) a card fragment came
   * from. The ipc sender is the TAB's webContents even when the field lives in a
   * cross-origin payment iframe, so a plain lookup over the open views is enough. */
  private resolveFragmentSource(webContentsId: number): FragmentSource | null {
    for (const pw of this.openById.values()) {
      if (pw.window.isDestroyed()) continue
      for (const [tabId, view] of pw.views) {
        if (view.webContents.id !== webContentsId) continue
        return {
          profileId: pw.id,
          tabKey: `${pw.id}:${tabId}`,
          pageUrl: view.webContents.getURL()
        }
      }
    }
    return null
  }

  /** Every open, live window of a profile (0, 1, or several). */
  private windowsForProfile(profileId: string): ProfileWindow[] {
    const out: ProfileWindow[] = []
    for (const pw of this.openById.values()) {
      if (pw.id === profileId && !pw.window.isDestroyed()) out.push(pw)
    }
    return out
  }

  /** A single window to target for a profile: the focused one when it belongs to
   * this profile (so a scripted action hits the window the user is looking at),
   * else the first open one, else null. */
  private aWindowForProfile(profileId: string): ProfileWindow | null {
    const focused = this.findByWindow(BrowserWindow.getFocusedWindow())
    if (focused && focused.id === profileId && !focused.window.isDestroyed()) return focused
    return this.windowsForProfile(profileId)[0] ?? null
  }

  /** Send an IPC message to the chrome of EVERY open window of a profile. Replaces
   * the old single-window push for per-profile state (favorites, permissions,
   * rename, theme), which must now reach all of the profile's windows. */
  private broadcastToProfile(profileId: string, channel: string, ...args: unknown[]): void {
    for (const pw of this.windowsForProfile(profileId)) {
      pw.window.webContents.send(channel, ...args)
    }
  }

  /** The window currently hosting `tabId` (its tab is in that window's strip), or
   * null. Resolved LIVE against the strips so a tab's own event handlers (wired
   * once in materializeTab) follow it across a detach/attach without re-wiring —
   * the single source of truth is which window's state holds the tab. */
  private ownerOf(tabId: string): ProfileWindow | null {
    for (const pw of this.openById.values()) {
      if (pw.state.tabs.some((t) => t.id === tabId)) return pw
    }
    return null
  }

  /** The window currently hosting the view whose webContents is `wc`, or null.
   * Same purpose as ownerOf but keyed by the live webContents (for handlers that
   * only have the wc, e.g. shortcuts / context menu). A chrome webContents matches
   * no tab view, so callers fall back to the window they were wired against. */
  private ownerByWebContents(wc: WebContents): ProfileWindow | null {
    for (const pw of this.openById.values()) {
      for (const view of pw.views.values()) {
        if (view.webContents === wc) return pw
      }
    }
    return null
  }

  // --- Persisted-session helpers (a profile maps to a LIST of windows) ---

  /** The saved windows of a profile (empty when none). */
  private savedWindows(profileId: string): PersistedWindow[] {
    return this.sessions[profileId] ?? []
  }

  /** The saved entry correlated to a live window (by windowId), or undefined. */
  private savedEntry(pw: ProfileWindow): PersistedWindow | undefined {
    return this.savedWindows(pw.id).find((w) => w.windowId === pw.windowId)
  }

  /** Insert or replace a live window's snapshot in its profile's saved list,
   * matched by windowId (so a save updates in place, never appends a duplicate). */
  private upsertSession(pw: ProfileWindow, entry: PersistedWindow): void {
    // An agent's session window is scratch space: a quit must not resurrect it.
    if (this.sessionWindowRegistry.owns(pw.windowId)) return
    const arr = this.sessions[pw.id] ? [...this.sessions[pw.id]] : []
    const i = arr.findIndex((w) => w.windowId === pw.windowId)
    if (i >= 0) arr[i] = entry
    else arr.push(entry)
    this.sessions[pw.id] = arr
  }

  /** Forget a window's saved entry entirely (used when the user closes one of a
   * profile's several windows — a torn-off window they explicitly dismissed should
   * not reopen). Drops the profile key when it leaves no windows. */
  private removeSessionEntry(pw: ProfileWindow): void {
    const arr = this.sessions[pw.id]
    if (!arr) return
    const next = arr.filter((w) => w.windowId !== pw.windowId)
    if (next.length > 0) this.sessions[pw.id] = next
    else delete this.sessions[pw.id]
  }

  /** Context bound to the window that owns `sender` (the chrome that sent IPC).
   * Origin 'ui': the user is in Mira, so a command may foreground it. */
  contextForChrome(sender: WebContents): CommandContext {
    return this.makeContext(this.findByWindow(BrowserWindow.fromWebContents(sender)), 'ui')
  }

  /** Context bound to the focused window (external socket/MCP). Falls back to
   * the last focused one, then any open window, so a request still lands somewhere sensible. Origin
   * 'external': the user is working in another app, so nothing here may pull Mira
   * in front of them (foreground-policy.ts). */
  contextForFocused(): CommandContext {
    return this.makeContext(this.focusedOrFirst(), 'external')
  }

  private focusedOrFirst(): ProfileWindow | null {
    // While Mira is in the background nothing is focused: the window the user
    // means is the last one they used, not the first one opened. An agent's
    // session window is only a last resort, it is never the user's.
    const lastFocused = this.lastFocusedWindowId
      ? this.openById.get(this.lastFocusedWindowId)
      : undefined
    return (
      this.findByWindow(BrowserWindow.getFocusedWindow()) ??
      firstUserWindow([lastFocused, ...this.openById.values()], (windowId) =>
        this.sessionWindowRegistry.owns(windowId)
      ) ??
      this.openById.values().next().value ??
      null
    )
  }

  /** Context for a control-socket request. Same target as contextForFocused,
   * except a window closed to agents: the gate (agent-access.ts) refuses what
   * lands on it, and this makes sure a command that ignores the id it was given
   * has nothing closed to fall back on. */
  contextForSocket(): CommandContext {
    const focused = this.focusedOrFirst()
    const target =
      focused && this.isClosedToAgents(focused.id)
        ? ([...this.openById.values()].find((pw) => !this.isClosedToAgents(pw.id)) ?? null)
        : focused
    return this.makeContext(target, 'external')
  }

  /** Context for a MENU accelerator. Origin 'ui': the user is inside Mira, in its
   * menu — so an action whose outcome depends on the origin behaves as a user
   * action (a `close-window` on the last window quits, with the confirmation).
   * The target resolves like closeWindowById: focused window, else the last one
   * that held focus, and no arbitrary fallback. The other menu handlers still go
   * through contextForFocused; this is for the ones where the origin decides. */
  contextForMenu(): CommandContext {
    const target =
      this.findByWindow(BrowserWindow.getFocusedWindow()) ??
      (this.lastFocusedWindowId ? this.openById.get(this.lastFocusedWindowId) : undefined) ??
      null
    return this.makeContext(target, 'ui')
  }

  /** The app-wide tracing session, created on first use so `this.deps` is set.
   * Traces land in `userData/traces/`, next to `logs/`. */
  private get tracingSession(): TracingSession {
    if (!this.tracingSessionCache) {
      this.tracingSessionCache = new TracingSession(
        contentTracing,
        join(this.deps.userDataDir, 'traces')
      )
    }
    return this.tracingSessionCache
  }

  /** Capture a tab's pixels as PNG bytes.
   *
   * The viewport path is Electron's own `capturePage`. The full-page path has
   * to go through CDP (`Page.captureScreenshot` with `captureBeyondViewport`):
   * `capturePage` can only ever return what is composited, which is the
   * viewport. A debugger may already be attached — stealth attaches one to every
   * content view — so it is attached only when missing, and detached only when
   * we were the ones who attached it. Never detaching someone else's debugger is
   * the whole reason this is written by hand rather than attach/detach blindly.
   *
   * What full-page does NOT do: force lazy content to load. A page that renders
   * on scroll comes out with its placeholders, which is what the browser itself
   * would show. */
  private async captureTabPng(
    wc: WebContents,
    fullPage: boolean
  ): Promise<{ png: Buffer; width: number; height: number; clamped: boolean }> {
    if (!fullPage) {
      // A tab that has never been painted on screen (a session window ordered in
      // below the user's window) has no surface yet: force a paint, wait for a
      // frame, retry. Without this the first `shot` of such a window fails.
      const image = await captureWhenPainted(
        async () => {
          const shot = await wc.capturePage()
          if (shot.isEmpty()) throw new Error('capture came back empty')
          return shot
        },
        async () => {
          if (wc.isDestroyed()) throw new Error('tab closed during capture')
          wc.invalidate()
          await this.waitForFrame(wc)
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
      )
      const size = image.getSize()
      return { png: image.toPNG(), width: size.width, height: size.height, clamped: false }
    }
    const wasAttached = wc.debugger.isAttached()
    if (!wasAttached) wc.debugger.attach('1.3')
    try {
      const metrics = (await wc.debugger.sendCommand('Page.getLayoutMetrics')) as {
        cssContentSize?: { width: number; height: number }
        contentSize?: { width: number; height: number }
        cssLayoutViewport?: { clientWidth: number; clientHeight: number }
      }
      assertLaidOut(metrics.cssLayoutViewport)
      const content = metrics.cssContentSize ?? metrics.contentSize
      if (!content) throw new Error('page layout metrics unavailable')
      const { width, height, clamped } = clampCaptureSize(content)
      const reply = (await wc.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height, scale: 1 }
      })) as { data?: string }
      if (!reply.data) throw new Error('capture came back empty')
      return { png: Buffer.from(reply.data, 'base64'), width, height, clamped }
    } finally {
      if (!wasAttached && wc.debugger.isAttached()) wc.debugger.detach()
    }
  }

  /** The profile a command with no explicit profileId acts on: the target
   * window's, or the default profile when the command came from a socket with no
   * window in play. Same rule as forgetDomain. */
  private contextProfileId(target: ProfileWindow | null): string {
    return target && !target.window.isDestroyed() ? target.id : DEFAULT_PROFILE_ID
  }

  /** The profile an extension command acts on. An explicit `profileId` wins and
   * works with no focused window at all — extensions are per profile (D2) and a
   * socket caller cannot steer focus, so this is the only deterministic way to
   * reach a profile that is not the focused one. Absent → the target window's
   * profile (unchanged behaviour, still `no target window` when there is none).
   *
   * An unknown id is refused rather than passed to sessionFor, which would
   * happily build a brand-new partition and install into a directory nothing
   * ever loads. A locked encrypted profile is refused too: its plaintext data is
   * not on disk, so the session behind it is not the one that will hold its
   * extensions once unlocked. */
  private extensionProfileId(target: ProfileWindow | null, profileId?: string): string {
    if (profileId === undefined) {
      if (!target) throw new Error('no target window')
      return target.id
    }
    const profile = findById(this.profiles, profileId)
    if (!profile) throw new Error(`unknown profile: ${profileId}`)
    if (profile.encrypted && !this.unlockedVaults.has(profileId)) {
      throw new Error(`locked profile: ${profileId}`)
    }
    return profileId
  }

  private makeContext(target: ProfileWindow | null, origin: CommandOrigin): CommandContext {
    // Whether a command built on THIS context may raise/activate the app. False
    // for every socket/MCP/agent call: Mira must never jump in front of the user
    // because a script opened a tab (foreground-policy.ts). `focus-app` is the
    // one command that foregrounds whatever the origin — it is the explicit ask.
    const raiseAllowed = mayForeground(origin)
    // The active tab's page webContents, for commands that only make sense on a
    // real page (find-in-page). Throws on the Settings tab / an empty window,
    // unlike getTargetWebContents' inert stub — a search there is an error, not
    // a silent no-op.
    const activeWebContents = (): WebContents => {
      if (!target || target.window.isDestroyed()) throw new Error('no target window')
      const activeId = target.state.activeId
      if (!activeId || activeId === target.settingsTabId) throw new Error('no active web page')
      const view = target.views.get(activeId)
      if (!view) throw new Error('no active web page')
      return view.webContents
    }
    // History and permissions are per profile now, so these commands act on the
    // TARGET window's profile — not a global list.
    const profileData = (): ProfileData => {
      if (!target) throw new Error('no target window')
      return this.dataFor(target.id)
    }
    // Favorites are per profile too — bookmark commands act on the target profile.
    const bookmarks = (): BookmarksController => {
      if (!target) throw new Error('no target window')
      return this.bookmarksFor(target.id)
    }
    return {
      getTargetWebContents: () => {
        if (!target || target.window.isDestroyed()) {
          throw new Error('no target window')
        }
        // Navigation acts on the active tab of the target window.
        const activeId = target.state.activeId
        // The Settings tab has no web view: back / forward are no-ops on it, and
        // `navigate` already branches to a new tab before reaching here (see
        // navigation.ts). Return an inert target so nothing throws.
        if (activeId && activeId === target.settingsTabId) {
          return {
            loadURL: () => {},
            goBack: () => {},
            goForward: () => {},
            reload: () => {},
            reloadIgnoringCache: () => {},
            getZoomLevel: () => 0,
            setZoomLevel: () => {}
          }
        }
        const view = activeId ? target.views.get(activeId) : undefined
        if (!view) throw new Error('no active tab')
        // Adapt the real webContents to the thin NavigableContents shape. Back /
        // forward go through navigationHistory (the modern, non-deprecated API);
        // both no-op safely at the ends of the history.
        const wc = view.webContents
        // Every load of this adapter goes through the proxy gate (profile-proxy.ts).
        const gateId = target.id
        return {
          loadURL: (url) => {
            this.assertProxyAllows(gateId, url)
            return wc.loadURL(url)
          },
          goBack: () => {
            this.assertProxyAllows(gateId)
            if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
          },
          goForward: () => {
            this.assertProxyAllows(gateId)
            if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
          },
          reload: () => {
            this.assertProxyAllows(gateId)
            wc.reload()
          },
          reloadIgnoringCache: () => {
            this.assertProxyAllows(gateId)
            wc.reloadIgnoringCache()
          },
          getZoomLevel: () => wc.getZoomLevel(),
          setZoomLevel: (level) => wc.setZoomLevel(level)
        }
      },
      loadUrlInTab: (url, tabId) => this.loadUrlInTab(url, tabId),
      newTabNearTab: (url, tabId, background) => this.newTabNearTab(url, tabId, background, origin),
      reloadTab: (tabId, ignoreCache) => this.reloadTab(tabId, ignoreCache),
      focusAddressBar: () => {
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        this.focusAddressBar(target)
      },
      retryFailedLoad: (tabId) => {
        const id = tabId ?? (target && !target.window.isDestroyed() ? target.state.activeId : null)
        if (id === null || id === undefined) return false
        const url = this.errorRetryUrl.get(id)
        if (url === undefined) return false
        this.loadUrlInTab(url, id)
        return true
      },
      getTargetProfile: () => {
        if (!target) return null
        const profile = findById(this.profiles, target.id)
        if (!profile) return null
        return this.toProfileInfo(profile)
      },
      // Magnifier slice — the native edge of the persistent optical zoom. The
      // active web tab is the target; the pure math lives in magnifier.ts.
      magnifierTarget: () => {
        if (!target || target.window.isDestroyed()) return null
        const activeId = target.state.activeId
        if (!activeId || activeId === target.settingsTabId) return null
        const view = target.views.get(activeId)
        if (!view) return null
        const b = view.getBounds()
        return { id: activeId, width: b.width, height: b.height }
      },
      getMagnifierState: (id: string) => this.magnifierStates.get(id) ?? NO_MAGNIFIER,
      setMagnifierState: (id: string, s: MagnifierState) => {
        if (isMagnified(s)) this.magnifierStates.set(id, s)
        else this.magnifierStates.delete(id)
      },
      applyMagnifierClip: (id: string) => {
        if (target) this.applyMagnifier(target, id)
      },
      magnifierFlash: (id: string) => {
        const view = target?.views.get(id)
        if (view) evalInWebContents(view.webContents, MAGNIFIER_FLASH).catch(() => {})
      },
      getMagnifierEnabled: () => this.appSettings.magnifierEnabled,
      setMagnifierEnabled: (enabled: boolean) => this.setMagnifierEnabled(enabled),
      focusApp: (windowId) => {
        // The user explicitly asked for Mira: drop any activation suppression tail
        // so the swizzle lets this app.focus through even right after a background
        // reload armed it.
        this.endActivationSuppression()
        // An explicit windowId picks WHICH window comes up. Without it the target
        // is the last-focused window, so with several windows open the app always
        // came back on the same one whatever the caller meant.
        const wanted = windowId === undefined ? target : this.openById.get(windowId)
        if (windowId !== undefined && (!wanted || wanted.window.isDestroyed())) {
          throw new Error(`unknown window: ${windowId}`)
        }
        // Fired by the global shortcut while another app is frontmost, so the
        // target is usually the "any open window" fallback, not a focused one.
        if (wanted && !wanted.window.isDestroyed()) {
          if (wanted.window.isMinimized()) wanted.window.restore()
          wanted.window.show()
          wanted.window.focus()
        } else {
          this.openProfile(DEFAULT_PROFILE_ID)
        }
        // window.focus() alone does not reliably bring a background app forward
        // on macOS; stealing app focus is the documented way.
        app.focus({ steal: true })
      },
      // Explicit quit for scripts/agents: app.quit() runs the graceful shutdown
      // (before-quit flushes sessions and re-locks any unlocked vault). Closing
      // the last profile does NOT quit, so this is the only programmatic exit.
      // It skips the quit confirmation (see quit.ts): a modal here would hang the
      // app with the socket client already answered "ok".
      quitApp: () => {
        suppressQuitPrompt('socket')
        app.quit()
      },
      appVersion: () => app.getVersion(),
      // Same check as the daily one, on demand — and unlike the daily one it
      // answers even when Mira is up to date (update-check.ts).
      checkForUpdates: () =>
        this.runUpdateCheck(origin, target && !target.window.isDestroyed() ? target.window : null),
      // Default-browser handoff: openUrl does its OWN targeting (an explicit
      // profileId, else the last-focused profile), independent of this context's
      // target window — the command may arrive over the socket while a different
      // window is "focused".
      openExternalUrl: (url, profileId) => this.openUrl(url, profileId, raiseAllowed),
      openProfile: (id) => this.openProfile(id, raiseAllowed),
      closeProfile: (id) => this.closeProfile(id),
      createProfile: (label) =>
        this.createProfile(label, origin === 'external' ? 'automation' : 'user'),
      renameProfile: (id, label) => this.renameProfile(id, label),
      deleteProfile: (id) => this.deleteProfile(id, origin),
      setProfileColor: (id, color) => this.setProfileColor(id, color),
      listProfiles: () => this.listProfiles(),
      listThemes: () => this.listThemes(),
      createTheme: (input) => this.createTheme(input),
      updateTheme: (id, patch) => this.updateTheme(id, patch),
      deleteTheme: (id) => this.deleteTheme(id),
      setProfileTheme: (id, themeId) => this.setProfileTheme(id, themeId),
      setProfileTerminalCwd: (id, cwd) => this.setProfileTerminalCwd(id, cwd),
      setProfileProxy: (id, proxy) => this.setProfileProxy(id, proxy),
      setProfileAgentAccess: (id, allowed) => this.setProfileAgentAccess(id, allowed),
      getProfileProxy: (id, url) => this.getProfileProxy(id, url),
      openSettings: (section?: string) => {
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        this.openSettingsTabIn(target, section)
      },
      getSettings: () => ({ ...this.appSettings }),
      setHomeUrl: (url) => {
        this.appSettings = withHomeUrl(this.appSettings, url)
        this.deps.persistSettings(this.appSettings)
        return { ...this.appSettings }
      },
      setLlmConfig: (llm) => {
        // Applied live (this.appSettings is what runLlm reads) and persisted.
        this.appSettings = withLlm(this.appSettings, llm)
        this.deps.persistSettings(this.appSettings)
        return { ...this.appSettings }
      },
      setSidebarWidth: (width) => {
        const next = withSidebarWidth(this.appSettings, width)
        if (next.sidebarWidth !== this.appSettings.sidebarWidth) {
          this.appSettings = next
          this.applyPanelWidths('sidebar', origin === 'ui' ? target : null)
        }
        return { ...this.appSettings }
      },
      setSkillPaneWidth: (width) => {
        const next = withSkillPaneWidth(this.appSettings, width)
        if (next.skillPaneWidth !== this.appSettings.skillPaneWidth) {
          this.appSettings = next
          this.applyPanelWidths('pane', origin === 'ui' ? target : null)
        }
        return { ...this.appSettings }
      },
      startTracing: (params) => this.tracingSession.start(parseTraceParams(params)),
      stopTracing: () => this.tracingSession.stop(new Date()),
      tracingActive: () => this.tracingSession.isActive(),
      tracingCategories: () => this.tracingSession.categories(),
      diskUsage: () =>
        computeDiskUsage(
          this.deps.userDataDir,
          this.profiles.map((p) => ({ id: p.id, label: p.label, encrypted: p.encrypted }))
        ),
      cookieJarForProfile: (id) => {
        // The cookie jar is the profile's session partition (its own cookie jar,
        // see profile-store.ts). It exists whether or not the window is open, so
        // an import can target a profile that isn't currently showing.
        if (!findById(this.profiles, id)) throw new Error(`unknown profile: ${id}`)
        const sess = this.sessionFor(id)
        return sess.cookies
      },
      countActiveSiteCookies: async () => {
        // Read the count straight off the tab's OWN session, so it reflects
        // exactly what the loaded page sees (not a re-derived session).
        if (!target || target.window.isDestroyed()) return { url: null, count: 0 }
        const activeId = target.state.activeId
        if (!activeId || activeId === target.settingsTabId) return { url: null, count: 0 }
        const view = target.views.get(activeId)
        if (!view) return { url: null, count: 0 }
        const wc = view.webContents
        const url = wc.getURL()
        if (!/^https?:/.test(url)) return { url: url || null, count: 0 }
        const cookies = await wc.session.cookies.get({ url })
        return { url, count: cookies.length }
      },
      readActiveSiteCookies: async (targetUrl, tabId) => {
        // A named tab reads its own session: the profile it belongs to, wherever
        // it lives, never the focused window's (which may be another identity).
        if (tabId) {
          const wc = this.webContentsForTab(target, tabId)
          const url = targetUrl ?? wc.getURL()
          if (!/^https?:/.test(url)) return { url: url || null, cookie: '', count: 0 }
          const cookies = await wc.session.cookies.get({ url })
          const cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ')
          return { url, cookie, count: cookies.length }
        }
        // Resolve the site + session exactly like clearSiteData, but read only.
        // An explicit url uses the target window's own session; otherwise read
        // the active tab's url and its OWN session, so the string matches what
        // that loaded page actually sends. Electron's cookies.get returns
        // HttpOnly cookies too (they are absent from document.cookie), which is
        // the whole point: a login session token like li_at is HttpOnly.
        let url = targetUrl
        let sess
        if (url) {
          sess = this.sessionFor(target?.id ?? DEFAULT_PROFILE_ID)
        } else {
          if (!target || target.window.isDestroyed()) return { url: null, cookie: '', count: 0 }
          const activeId = target.state.activeId
          if (!activeId || activeId === target.settingsTabId)
            return { url: null, cookie: '', count: 0 }
          const view = target.views.get(activeId)
          if (!view) return { url: null, cookie: '', count: 0 }
          url = view.webContents.getURL()
          sess = view.webContents.session
        }
        if (!/^https?:/.test(url)) return { url: url || null, cookie: '', count: 0 }
        const cookies = await sess.cookies.get({ url })
        const cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ')
        return { url, cookie, count: cookies.length }
      },
      clearProfileData: async (profileId) => {
        // Default to the target window's profile (Settings / palette clear "this
        // profile"). Clears the HTTP cache and every storage type (cookies,
        // localStorage, IndexedDB, service workers, …) — a full sign-out.
        const id = profileId ?? target?.id
        if (!id) throw new Error('no target profile')
        if (!findById(this.profiles, id)) throw new Error(`unknown profile: ${id}`)
        const sess = this.sessionFor(id)
        await sess.clearCache()
        await sess.clearStorageData()
        return { id }
      },
      clearSiteData: async (targetUrl) => {
        // Resolve the site + session. An explicit url uses the target window's
        // own session; otherwise read the active tab's url and its session.
        let url = targetUrl
        let sess
        if (url) {
          sess = this.sessionFor(target?.id ?? DEFAULT_PROFILE_ID)
        } else {
          if (!target || target.window.isDestroyed()) return null
          const activeId = target.state.activeId
          if (!activeId || activeId === target.settingsTabId) return null
          const view = target.views.get(activeId)
          if (!view) return null
          url = view.webContents.getURL()
          sess = view.webContents.session
        }
        if (!/^https?:/.test(url)) return null
        const parsed = new URL(url)
        // Remove exactly the cookies this site would send (matches the status-bar
        // count) — by host, so we never touch the whole cookie store.
        const cookies = await sess.cookies.get({ url })
        for (const c of cookies) {
          const host = c.domain.replace(/^\./, '')
          await sess.cookies.remove(`${c.secure ? 'https' : 'http'}://${host}${c.path}`, c.name)
        }
        // Clear this origin's storage (localStorage, IndexedDB, service workers,
        // …); cookies are handled above, so 'cookies' is deliberately excluded.
        await sess.clearStorageData({
          origin: parsed.origin,
          storages: [
            'filesystem',
            'indexdb',
            'localstorage',
            'shadercache',
            'websql',
            'serviceworkers',
            'cachestorage'
          ]
        })
        return { host: parsed.host, cookiesRemoved: cookies.length }
      },
      forgetActiveSite: () => {
        // Resolve the site + its OWN session BEFORE closing (closing tears the
        // view down; the session is the profile partition and survives). Then
        // close the tab and return IMMEDIATELY — the actual wipe (cookies +
        // storage + history) runs in the background via `done`, so the UI never
        // blocks on it. The command layer flashes toast #1 now and toast #2 when
        // `done` resolves.
        const empty = {
          domain: null,
          closed: false,
          tabId: null,
          done: Promise.resolve({ cookiesRemoved: 0, historyRemoved: 0 })
        }
        if (!target || target.window.isDestroyed()) return empty
        const activeId = target.state.activeId
        if (!activeId || activeId === target.settingsTabId) return empty
        const view = target.views.get(activeId)
        if (!view) return empty
        const url = view.webContents.getURL()
        if (!/^https?:/.test(url)) return empty
        const domain = registrableDomain(new URL(url).hostname)
        if (domain === '') return empty
        const sess = view.webContents.session
        const pdata = this.dataFor(target.id)
        const origin = new URL(url).origin
        // Close now for instant feedback; wipe detached (never awaited by the UI).
        this.closeTabIn(target, activeId, 'neighbor', 'forget-domain')
        const skipsWiped = this.wipePickerSkips(target.id, (s) => s.forgetDomain(domain))
        const done = this.forgetDomainData(sess, pdata, domain, origin).then((counts) => {
          if (!skipsWiped) throw new Error('camera picker skip list not wiped')
          return counts
        })
        return { domain, closed: true, tabId: activeId, done, skipsWiped }
      },
      forgetDomain: async (domainInput, profileId) => {
        // Tab-independent, UI-independent: wipe a registrable domain in a profile.
        // Accept a bare domain, a hostname, or a full URL. Defaults to the target
        // window's profile; an explicit profileId targets any profile.
        let host = domainInput.trim()
        try {
          host = /^[a-z]+:\/\//i.test(host)
            ? new URL(host).hostname
            : new URL(`https://${host}`).hostname
        } catch {
          return { domain: null, cookiesRemoved: 0, historyRemoved: 0 }
        }
        const domain = registrableDomain(host)
        if (domain === '') return { domain: null, cookiesRemoved: 0, historyRemoved: 0 }
        const id =
          profileId ?? (target && !target.window.isDestroyed() ? target.id : DEFAULT_PROFILE_ID)
        // Checked first: the id ends up in a path, and a locked profile's data is in its
        // vault, out of reach, so an ok here would be a lie.
        const profile = findById(this.profiles, id)
        if (!profile && id !== DEFAULT_PROFILE_ID) throw new Error(`unknown profile: ${id}`)
        if (profile?.encrypted && (!this.unlockedVaults.has(id) || this.vaultLocksInFlight.has(id)))
          throw new Error(`profile is locked: unlock it first (unlock-profile)`)
        const sess = this.sessionFor(id)
        const pdata = this.dataFor(id)
        const skipsWiped = this.wipePickerSkips(id, (s) => s.forgetDomain(domain))
        const { cookiesRemoved, historyRemoved } = await this.forgetDomainData(sess, pdata, domain)
        if (!skipsWiped) throw new Error('camera picker skip list not wiped')
        return { domain, cookiesRemoved, historyRemoved }
      },
      getSpacesState: () => {
        const displays = spacesLayout()
        let windowLocation: SpaceLocation | null = null
        if (target && !target.window.isDestroyed()) {
          const wid = parseWindowNumber(target.window.getMediaSourceId())
          if (wid !== undefined) {
            windowLocation = windowSpaceLocation(displays, windowSpaces(wid)) ?? null
          }
        }
        return { displays, window: windowLocation }
      },
      moveTargetWindowToSpace: (spaceIndex: number, windowId?: string) => {
        const pw = this.windowFor(target, windowId)
        if (pw.window.isDestroyed()) throw new Error('no target window')
        const layout = spacesLayout()
        if (layout.length === 0) throw new Error('Spaces unavailable on this system')
        const wid = parseWindowNumber(pw.window.getMediaSourceId())
        if (wid === undefined) throw new Error('window has no window-server id')
        // Address the desktops of the display the window is on right now.
        const displayId = screen.getDisplayMatching(pw.window.getBounds()).id
        const display = layout.find((d) => d.displayId === displayId) ?? layout[0]
        const desktops = userSpaceIds(display)
        if (spaceIndex >= desktops.length) {
          throw new Error(`no desktop at index ${spaceIndex} (display has ${desktops.length})`)
        }
        // No-op when the WINDOW already sits on that desktop (not to be confused
        // with the display's current desktop — the restore path's shortcut).
        const where = windowSpaceLocation(layout, windowSpaces(wid))
        if (where && where.displayId === display.displayId && where.spaceIndex === spaceIndex) {
          return 'noop'
        }
        if (!moveWindowToSpace(wid, desktops[spaceIndex])) {
          throw new Error('window server refused the move')
        }
        // Persist right away so a relaunch honors the new desktop even without
        // any further window event. The window server may still report the OLD
        // Space if re-read immediately, so stamp the index we know to be true.
        this.saveSession(pw)
        const saved = this.savedEntry(pw)
        if (saved?.bounds) saved.bounds.spaceIndex = spaceIndex
        return 'moved'
      },
      getMemoryUsage: () => this.deps.getMemoryUsage(),
      // Cross-profile: independent of `target`, walks every open window.
      listTabMemory: () => this.listTabMemory(),
      refreshHeavyTabs: () => this.refreshHeavyTabs(),
      listAudioHistory: () => this.listAudioHistory(),
      getTabCounts: () => {
        if (!target) return { total: 0, loaded: 0, asleep: 0 }
        // A tab is "loaded" once it has a WebContentsView (materialized); the
        // rest of the strip is asleep (lazy-load, see materializeTab).
        const total = target.state.tabs.length
        const loaded = target.views.size
        return { total, loaded, asleep: total - loaded }
      },
      analyzePageAudio: async (tabId) => {
        const { wc, buffer } = this.resolveMediaTab(target, tabId)
        const resolvedId = tabId ?? target?.state.activeId
        const result = (await evalInWebContents(wc, audioAnalysisSource())) as AudioAnalysis
        result.media = mergeMedia([
          ...result.media,
          ...(buffer?.list() ?? []).filter((item) => item.kind === 'audio')
        ])
        for (const item of result.media) item.audioTabId = resolvedId ?? tabId
        return result
      },
      downloadPageAudio: async (url, tabId) => {
        const { wc } = this.resolveMediaTab(target, tabId)
        const data = await evalInWebContents(wc, audioAnalysisSource(url))
        if (typeof data !== 'string' || !data.startsWith('data:')) throw new Error('Cannot read audio')
        await this.saveMediaUrl(wc, data, app.getPath('downloads'), new Set())
      },
      collectMedia: async (tabId) => {
        const { wc, buffer } = this.resolveMediaTab(target, tabId)
        // DOM harvest (what the page shows now) + the continuous network buffer,
        // merged with provenance. Run the script through the CDP debugger like
        // exec-js (executeJavaScript hangs under stealth — see cdp-eval.ts).
        const raw = await evalInWebContents(wc, MEDIA_COLLECT_SOURCE)
        const dom = parseDomMedia(raw)
        const network = buffer ? buffer.list() : []
        const merged = mergeMedia([...dom, ...network])
        // The gallery renders in the chrome (never proxied): for a proxied profile
        // it gets no remote URL to preview (it shows an icon, or a captured data:
        // frame). The url itself stays, for downloads, which use the tab's session.
        if (!target || !this.wantsProxy(target.id)) return merged
        return merged.map((item) => ({
          ...item,
          noPreview: true,
          poster: chromeSafeImageUrl(true, item.poster) ?? undefined
        }))
      },
      downloadMedia: async (urls, tabId) => {
        const { wc } = this.resolveMediaTab(target, tabId)
        const dir = app.getPath('downloads')
        const used = new Set<string>()
        let saved = 0
        const failed: string[] = []
        for (const url of urls) {
          try {
            await this.saveMediaUrl(wc, url, dir, used)
            saved++
          } catch (error) {
            console.error(`[mira] download-media failed for ${url}`, error)
            failed.push(url)
          }
        }
        return { saved, failed }
      },
      downloadVideoUrl: async (url) => {
        // yt-dlp runs as its own process on the permalink — no tab needed. (The
        // permalink was resolved from the tab's DOM by the gallery / context menu.)
        // It leaves through the target profile's proxy, or does not run.
        return this.downloadVideoUrl(url, target?.id)
      },
      getMediaStats: () => {
        const base = target ? captureStats(target.media.values()) : { count: 0, bytes: 0 }
        return { ...base, downloads: [...this.activeDownloads.values()] }
      },
      setMediaGalleryOpen: (open) => {
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        return this.setMediaGalleryOpenIn(target, open)
      },
      // Downloads slice: the tracker is app-wide (a download outlives its window),
      // so these ignore `target` and address downloads by their minted id.
      listDownloads: () => this.downloadTracker.list(),
      cancelDownload: (id) => {
        const item = this.downloadItems.get(id)
        if (!item) return false
        item.cancel()
        return true
      },
      openDownload: (id) => this.openDownloadById(id),
      revealDownload: (id) => this.revealDownloadById(id),
      clearDownloads: () => this.downloadTracker.clearInactive(),
      getDownloadStats: () => this.downloadTracker.stats(),
      openFindBar: () => {
        // Guard first: the find bar is useless without a page to search.
        activeWebContents()
        if (!target || target.window.isDestroyed()) return
        // The page likely holds keyboard focus — hand it to the chrome so the
        // find input can grab it (same move as the palette).
        target.window.webContents.focus()
        target.window.webContents.send('mira:find-open')
      },
      findInPage: (text, forward, newSession) => {
        const wc = activeWebContents()
        if (target) target.findText = text
        // Electron's `findNext` option is inverted from what its name suggests:
        // TRUE begins a NEW find session, FALSE is a follow-up step. Stepping
        // with true restarts the session — Chromium re-highlights every match
        // and the whole page visibly flickers on each Cmd+G / Enter.
        wc.findInPage(text, { forward, findNext: newSession })
      },
      findStep: (forward) => {
        if (!target || target.findText === '') return false
        const wc = activeWebContents()
        // Follow-up (findNext: false — see above): move the active match only,
        // keeping the session's existing highlights untouched.
        wc.findInPage(target.findText, { forward, findNext: false })
        return true
      },
      stopFindInPage: (action: FindStopAction) => {
        // Lenient on purpose: closing the bar must never fail, even if the
        // active tab changed to Settings (or closed) since the search started.
        if (target) target.findText = ''
        try {
          activeWebContents().stopFindInPage(action)
        } catch {
          // No page to clear — nothing to do.
        }
      },
      showTooltip: (text, anchor) => {
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        // Fire-and-forget: the async measure/position runs in the background; the
        // command returns once queued (tooltipSeq guards against stale hovers).
        void showTooltip(target, text, anchor)
        return { shown: true }
      },
      hideTooltip: () => {
        if (target) hideTooltip(target)
        return { hidden: true }
      },
      showToast: (message) => {
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        // Fire-and-forget: the async render/position + auto-hide run in the
        // background; the command returns once queued (toastSeq guards a stale one).
        void showToast(target, message)
      },
      execJsInTab: async (code, tabId, frame) => {
        // A named frame (cross-origin iframes included) goes through CDP
        // sessions/contexts; the top document keeps the path below.
        if (frame) {
          const scope = await frameScope(this.webContentsForTab(target, tabId), frame)
          return scope.evaluate(code)
        }
        // Reach the tab's OWN webContents and run in the page's world, so it sees
        // the site exactly as the site does (same session, same DOM).
        if (tabId) {
          // Explicit target: tab ids are UUIDs (globally unique), so look the tab
          // up across ALL open windows — the socket/MCP caller is not tied to
          // whichever Mira window happens to be focused.
          for (const pw of this.openById.values()) {
            if (pw.window.isDestroyed()) continue
            const view = pw.views.get(tabId)
            // Via the attached CDP debugger when present — plain executeJavaScript
            // never settles under stealth's debugger (see cdp-eval.ts).
            if (view) return this.evalWithLoadDiagnosis(tabId, view.webContents, code)
            if (tabId === pw.settingsTabId) throw new Error('not a web page (Settings tab)')
            if (pw.state.tabs.some((t) => t.id === tabId)) {
              // In the strip but no view: discarded/lazy tab. Waking it here would
              // race the page load; the caller should activate the tab first.
              throw new Error(`tab is asleep: ${tabId} (wake it first, without raising the window: mira reload --tab ${tabId})`)
            }
          }
          throw new Error(`unknown tab: ${tabId}`)
        }
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        const activeId = target.state.activeId
        if (!activeId || activeId === target.settingsTabId) {
          throw new Error('no active web page')
        }
        const view = target.views.get(activeId)
        if (!view) throw new Error('no active tab')
        return this.evalWithLoadDiagnosis(activeId, view.webContents, code)
      },
      pressKeyInTab: async (key, tabId, modifiers) => {
        // Reach the tab's OWN webContents (same lookup/errors as exec-js) and
        // inject a real keypress via CDP Input.dispatchKeyEvent — the stealth
        // shim already drives that transport, so no new attach in the common
        // case. isTrusted:true, so keyboard-shortcut UIs (Kondo archive 'e', …)
        // fire, which a synthetic DOM KeyboardEvent can't guarantee.
        const wc = this.webContentsForTab(target, tabId)
        // A hidden page drops CDP input (a misleading "ok" with no effect). Select
        // the tab in its window — without raising it — then confirm the page is
        // visible; never report a false success (see ensurePageVisibleForInput).
        const id = tabId ?? target?.state.activeId ?? undefined
        const visible = await this.ensurePageVisibleForInput(wc, id)
        if (!visible) {
          throw new Error(
            'page is hidden, input would be dropped (tab unknown, or Mira window minimized/occluded)'
          )
        }
        const events = keyToDispatchEvents(key, modifiers)
        const dbg = wc.debugger
        const wasAttached = dbg.isAttached()
        if (!wasAttached) dbg.attach('1.3')
        try {
          // Not intercepting the menu — keeping the key from reaching it: an
          // unconsumed key with a native key code is handed back to the native
          // menu (input-menu.ts), and Cmd+<key> then lands on About. The page
          // still gets the press.
          await withMenuShortcutsIgnored(wc, () =>
            this.dispatchChecked(wc, 'key', undefined, async () => {
              for (const ev of events) await dbg.sendCommand('Input.dispatchKeyEvent', ev)
            })
          )
        } finally {
          // Only detach a debugger we attached; leave stealth's in place.
          if (!wasAttached) dbg.detach()
        }
      },
      clickInTab: async (click) => {
        // The mouse counterpart of pressKeyInTab, and deliberately the same
        // mechanics: same tab lookup, same visibility guard, same debugger
        // discipline. Only the payloads differ (input-mouse.ts).
        const { wc, scope } = await this.pointerScope(target, click.tabId, click.frame)
        const point = await this.resolvePoint(scope, click)
        await this.withDebugger(wc, async (dbg) => {
          await this.dispatchChecked(wc, 'mouse', point, async () => {
            for (const ev of mouseDispatchEvents(point.x, point.y, { modifiers: click.modifiers })) {
              await dbg.sendCommand('Input.dispatchMouseEvent', ev)
            }
          }, Boolean(scope.frame))
        })
        return { x: Math.round(point.x), y: Math.round(point.y), target: point.label }
      },
      hoverInTab: async (hover) => {
        // Not checked like a click: a pointer already sitting there makes no new
        // event, and that is not a dropped input.
        const { wc, scope } = await this.pointerScope(target, hover.tabId, hover.frame)
        const point = await this.resolvePoint(scope, hover)
        await this.withDebugger(wc, async (dbg) => {
          for (const ev of hoverDispatchEvents(point.x, point.y, hover.modifiers)) {
            await dbg.sendCommand('Input.dispatchMouseEvent', ev)
          }
        })
        return { x: Math.round(point.x), y: Math.round(point.y), target: point.label }
      },
      dragInTab: async (drag) => {
        const { wc, scope } = await this.pointerScope(target, drag.tabId, drag.frame)
        // The end is resolved first and may scroll; the start must then be on the
        // same screen, since scrolling to it would move the end away.
        const to = await this.resolvePoint(scope, drag.to)
        const from = await this.resolvePoint(scope, { ...drag.from, scroll: false }, 'none').catch(
          (error) => {
            throw new Error(`from: ${error.message} (both ends must fit on one screen)`)
          }
        )
        const native = await this.withDebugger(wc, (dbg) =>
          this.dispatchDrag(wc, dbg, from, to, drag.modifiers, Boolean(scope.frame))
        )
        return { from: from.label, to: to.label, native }
      },
      typeInTab: async (ref, text, tabId, frame) => {
        // Jev's typing, on clickInTab's mechanics: click the field for real (so
        // focus handlers and comboboxes wake up), select what is there, then
        // insert the text through CDP, which fires the input events frameworks
        // listen to. Replaces the field's content rather than appending to it.
        const wc = this.webContentsForTab(target, tabId)
        const id = tabId ?? target?.state.activeId ?? undefined
        const visible = await this.ensurePageVisibleForInput(wc, id)
        if (!visible) {
          throw new Error(
            'page is hidden, input would be dropped (tab unknown, or Mira window minimized/occluded)'
          )
        }
        // A null ref types into the element that already has focus (no click):
        // the way into a cross-origin iframe, which the snapshot cannot see.
        const scope = await frameScope(wc, frame)
        const found =
          ref === null ? null : interpretClickTarget(await scope.evaluate(refTargetScript(ref, 'type')))
        if (found && 'error' in found) throw new Error(found.error)
        const point =
          found && scope.frame
            ? { ...(await scope.toTop(found)), label: found.label + scope.label }
            : found
        const selectAll = { key: 'a', code: 'KeyA', modifiers: 4 }
        const dbg = wc.debugger
        const wasAttached = dbg.isAttached()
        if (!wasAttached) dbg.attach('1.3')
        try {
          // The click is the checked part: if the page does not get it, the
          // text below would be inserted into nothing.
          if (point) {
            await this.dispatchChecked(wc, 'mouse', point, async () => {
              for (const ev of mouseDispatchEvents(point.x, point.y)) {
                await dbg.sendCommand('Input.dispatchMouseEvent', ev)
              }
            }, Boolean(scope.frame))
          }
          await dbg.sendCommand('Input.dispatchKeyEvent', {
            type: 'keyDown',
            ...selectAll,
            commands: ['selectAll']
          })
          await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...selectAll })
          await dbg.sendCommand('Input.insertText', { text })
        } finally {
          // Only detach a debugger we attached; leave stealth's in place.
          if (!wasAttached) dbg.detach()
        }
        return { target: point ? point.label : 'focused element' }
      },
      waitInTab: async (condition, tabId, timeoutMs, frame) => {
        // Poll the condition in the page. Each probe is its own short evaluation:
        // a single long `await` inside the page would die at exec-js's 5 s cap
        // (cdp-eval.ts), no matter what timeout the caller asked for.
        const wc = this.webContentsForTab(target, tabId)
        const script = waitProbeScript(condition)
        const outcome = await pollUntil({
          // A frame is re-resolved on every probe: the one being waited for may
          // not exist yet, or be replaced by a navigation inside it.
          probe: async () =>
            (await (frame ? (await frameScope(wc, frame)).evaluate(script) : evalInWebContents(wc, script))) === true,
          timeoutMs
        })
        if (!outcome.ok) {
          throw new Error(waitTimeoutMessage(condition, outcome.waitedMs, outcome.lastError))
        }
        return { waitedMs: outcome.waitedMs }
      },
      listFramesInTab: async (tabId) => listFrames(this.webContentsForTab(target, tabId)),
      uploadFilesInTab: async (req) => {
        // Two ways in (commands/frames.ts): straight onto an <input type=file>
        // with DOM.setFileInputFiles, or a real click whose native file chooser
        // is intercepted and answered — no macOS dialog either way.
        const wc = this.webContentsForTab(target, req.tabId)
        const scope = await frameScope(wc, req.frame)
        const frameIndex = scope.frame?.index ?? 0
        const names = req.files.map((f) => f.split('/').pop() ?? f)
        if (req.input) {
          await setFilesOnInput(
            wc,
            scope.frame,
            fileInputExpression(req.input.selector, req.input.nth),
            req.files
          )
          return { files: names, via: 'input', target: req.input.selector + scope.label, frame: frameIndex }
        }
        const click = req.click!
        let clicked = ''
        await answerFileChooser(
          wc,
          req.files,
          async () => {
            const r = await this.makeContext(target, origin).clickInTab(click)
            clicked = r.target
          },
          req.timeoutMs
        )
        return { files: names, via: 'chooser', target: clicked, frame: frameIndex }
      },
      toggleDevToolsInActiveTab: () => {
        // The active tab's inspector, docked on the right into a host view we
        // position ourselves (see toggleActiveDevTools for the why).
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        return this.toggleActiveDevTools(target)
      },
      inspectCookiesInActiveTab: () => {
        // Open the inspector (if needed) on the active tab and jump to its
        // Cookies view — the status-bar 🍪 click lands here.
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        return this.inspectCookiesInActive(target)
      },
      activeUrl: () => {
        // The active tab's current url (null for no window / Settings tab), so
        // list-skills / run-skill can decide which skills apply.
        if (!target || target.window.isDestroyed()) return null
        const activeId = target.state.activeId
        if (!activeId || activeId === target.settingsTabId) return null
        const view = target.views.get(activeId)
        if (!view) return null
        return view.webContents.getURL() || null
      },
      extractText: async (source: SkillSource) => {
        // Run the skill's extraction script in the active page's world and return
        // its (string) text — the DOM edge behind run-skill.
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        const activeId = target.state.activeId
        if (!activeId || activeId === target.settingsTabId) throw new Error('no active web page')
        const view = target.views.get(activeId)
        if (!view) throw new Error('no active tab')
        const text = await view.webContents.executeJavaScript(extractionScript(source), true)
        return typeof text === 'string' ? text : String(text ?? '')
      },
      capturePage: async () => {
        // Screenshot the active page as a PNG data URL — the pixel edge behind the
        // 📷 button (run-prompt with a screenshot). null when there is no live page
        // (Settings / empty), so run-prompt just skips the image best-effort.
        if (!target || target.window.isDestroyed()) return null
        const activeId = target.state.activeId
        if (!activeId || activeId === target.settingsTabId) return null
        const view = target.views.get(activeId)
        if (!view) return null
        const image = await view.webContents.capturePage()
        if (image.isEmpty()) return null
        return image.toDataURL()
      },
      captureTabScreenshot: async (req: ScreenshotRequest): Promise<ScreenshotResult> => {
        // The `screenshot` command: same tab resolution as exec-js, then the
        // bytes to a real file. Written with mkdir -p on the parent so a path
        // into a directory that does not exist yet is a screenshot rather than
        // an ENOENT the caller has to decode.
        const wc = this.webContentsForTab(target, req.tabId)
        const path = resolveScreenshotPath(req.path, {
          dir: join(this.deps.userDataDir, 'screenshots'),
          at: new Date()
        })
        // A page woken from a covered window must paint before its pixels are read.
        if (this.ownerByWebContents(wc)?.coverSleep.covered) await this.waitForFrame(wc)
        const shot = await this.captureTabPng(wc, req.fullPage)
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, shot.png)
        // Report the file's own pixels (IHDR), not the CSS size the capture asked for.
        const px = pngDimensions(shot.png) ?? { width: shot.width, height: shot.height }
        return {
          path,
          width: px.width,
          height: px.height,
          bytes: shot.png.byteLength,
          fullPage: req.fullPage,
          ...(shot.clamped ? { clamped: true } : {})
        }
      },
      summarize: async (prompt: string, text: string) => {
        // Run the configured AI engine (subscription CLI / API / local extractive).
        // Errors propagate to run-skill, which surfaces them in the pane.
        return this.llm.run(this.appSettings.llm, prompt, text)
      },
      chat: async (messages: ChatMessage[], page: PageContext) => {
        // The multi-turn engine (run-prompt): the same configured provider, given
        // the whole conversation + page (URL + text). Errors propagate for the pane.
        return this.llm.chat(this.appSettings.llm, messages, page)
      },
      showSkillPane: (state) => {
        if (target) this.setSkillPaneIn(target, state)
      },
      closeSkillPane: () => {
        // Only HIDE the pane — keep its content so the toolbar toggle can bring the
        // last result back (see toggle-skill-pane).
        if (target) this.setSkillPaneIn(target, { ...target.skillPane, open: false })
      },
      getSkillPane: () => (target ? target.skillPane : closedSkillPane()),
      writeClipboard: (text: string) => clipboard.writeText(text),
      addToDictionary: (word: string) => {
        if (!target) throw new Error('no open window')
        return this.sessionFor(target.id).addWordToSpellCheckerDictionary(word)
      },
      setTerminalRect: (rect: TerminalRect | null) => {
        if (!target) return
        target.kovaRect = rect
        this.syncKovaPane(target)
      },
      typeInTerminal: (text: string) => (target ? this.typeInTerminalIn(target, text) : false),
      terminalFocused: () => (target ? this.terminalFocusedIn(target) : false),
      endTerminalSession: () => (target ? this.endKovaSessionIn(target) : false),
      newTab: (url, background = false) => {
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        // focusChrome: opening a tab (click or Cmd+T) focuses the address bar so a
        // url can be typed straight away — and brings Mira forward. Reserved for
        // the UI origin: a socket/MCP `new-tab` / `navigate {newTab}` opens the tab
        // for real but never foregrounds the app (foreground-policy.ts).
        // A scripted background open keeps the active page and delays the row.
        const tab = this.newTabIn(
          target,
          url ?? this.appSettings.homeUrl,
          !background && raiseAllowed,
          undefined,
          background,
          { origin }
        )
        // A freshly opened tab is always materialized (loaded), a web tab, never
        // born pinned, kept-awake, in a folder, or (yet) making sound. `loading`
        // in this command result is the "not yet" default like `audible`; the
        // live spinner is driven by the pushed tab state (tabInfos), not this.
        return {
          ...tab,
          loaded: true,
          kind: 'web',
          pinned: false,
          keepAwake: false,
          folderId: null,
          audible: false,
          loading: false,
          // Just opened: openedAt is set by newTabIn, and a foreground tab is
          // focused as it is born. A background tab has never been focused, hence
          // the null — the command result must not claim a focus that did not happen.
          openedAt: tab.openedAt ?? null,
          lastActiveAt: tab.lastActiveAt ?? null,
          updatedAt: null,
          lastAudibleAt: null
        }
      },
      // Resolved across every open window (like discardTab): the id is globally
      // unique, and an external caller is never bound to the right window.
      closeTab: (id) => this.closeTabAnywhere(id, origin),
      closeActiveTab: (focus) => {
        if (!target) throw new Error('no target window')
        return this.closeActiveTabIn(target, focus, origin)
      },
      duplicateActiveTab: () => {
        if (!target) throw new Error('no target window')
        return this.duplicateActiveTabIn(target)
      },
      // Resolve by the tab's globally-unique id across every open window, not just
      // the focused one — so the Tabs settings panel (cross-profile) can sleep any
      // listed tab, and a socket caller need not target the right window first.
      discardTab: (id) => this.discardTabAnywhere(id),
      discardActiveTab: () => {
        if (!target) throw new Error('no target window')
        return this.discardActiveTabIn(target)
      },
      wakeAllTabs: () => {
        if (!target) throw new Error('no target window')
        return this.wakeAllTabsIn(target)
      },
      sleepAllTabs: () => {
        if (!target) throw new Error('no target window')
        return this.sleepAllTabsIn(target)
      },
      moveTab: (id, toIndex) => {
        if (!target) throw new Error('no target window')
        return this.moveTabIn(target, id, toIndex)
      },
      tidyTabs: () => {
        if (!target) throw new Error('no target window')
        return this.tidyTabsIn(target)
      },
      // Tear a tab off the target window into another window of the same profile:
      // onto an existing window under the drop point, or a fresh one there. The tab
      // is resolved in the target window (the chrome that owns the sidebar drag).
      detachTab: (id, point) => {
        if (!target) throw new Error('no target window')
        const src = this.ownerOf(id) ?? target
        return this.detachTabTo(src, id, point, raiseAllowed)
      },
      moveTabToWindow: (id, windowId) => this.moveTabToWindowById(id, windowId, raiseAllowed),
      // The UI's "go to that tab" raises its window; a scripted activate-tab only
      // selects the tab in place (foreground-policy.ts).
      activateTab: (id) => this.activateTabById(id, raiseAllowed),
      listWindows: () => this.listOpenWindows(),
      setWindowFullScreen: async (fullScreen, windowId) => {
        const pw = this.windowFor(target, windowId)
        return {
          windowId: pw.windowId,
          fullScreen: await this.setWindowFullScreenIn(pw, fullScreen)
        }
      },
      setWindowMaximized: async (maximized, windowId) => {
        const pw = this.windowFor(target, windowId)
        return {
          windowId: pw.windowId,
          maximized: await this.setWindowMaximizedIn(pw, maximized)
        }
      },
      // A menu/UI close is a user close (the last window quits Mira, through the
      // confirmation gate); a socket/MCP close never quits (foreground-policy's
      // origin, same rule as close-profile — agents use `quit` for that).
      closeWindow: (windowId) => this.closeWindowById(windowId, origin === 'external'),
      sessionWindow: (sessionId, opts) => this.sessionWindowFor(sessionId, opts),
      findSessionWindow: (sessionId, opts) => this.findSessionWindowOf(sessionId, opts),
      closeSessionWindow: (sessionId) => this.closeSessionWindowsOf(sessionId),
      pinTab: (id) => {
        if (!target) throw new Error('no target window')
        return this.setTabPinnedIn(target, id, true)
      },
      unpinTab: (id) => {
        if (!target) throw new Error('no target window')
        return this.setTabPinnedIn(target, id, false)
      },
      // Resolved across every open window (like discard-tab): the id is globally
      // unique, and a socket caller need not target the right window first.
      setTabKeepAwake: (id, keepAwake) => this.setTabKeepAwakeAnywhere(id, keepAwake),
      selectTab: (id) => {
        if (!target) throw new Error('no target window')
        // A sidebar click hands the keyboard to the page; a socket/MCP select
        // leaves it wherever the user has it (foreground-policy.ts, same spirit).
        return this.selectTabIn(target, id, { focusPage: origin === 'ui' })
      },
      selectPrevTab: () => {
        if (!target) throw new Error('no target window')
        return this.selectAdjacentTabIn(target, -1)
      },
      selectNextTab: () => {
        if (!target) throw new Error('no target window')
        return this.selectAdjacentTabIn(target, 1)
      },
      recentTabBack: () => {
        if (!target) throw new Error('no target window')
        return this.stepMruIn(target, -1)
      },
      recentTabForward: () => {
        if (!target) throw new Error('no target window')
        return this.stepMruIn(target, 1)
      },
      listTabs: () => {
        if (!target) return { tabs: [], activeId: null, panelCollapsed: false }
        return {
          tabs: this.tabInfos(target),
          activeId: target.state.activeId,
          panelCollapsed: target.panelCollapsed
        }
      },
      listTabsIn: (windowId) => {
        const pw = this.openById.get(windowId)
        if (!pw || pw.window.isDestroyed()) throw new Error(`unknown window: ${windowId}`)
        return {
          windowId: pw.windowId,
          tabs: this.tabInfos(pw),
          activeId: pw.state.activeId,
          panelCollapsed: pw.panelCollapsed
        }
      },
      toggleTabsPanel: (collapsed) => {
        if (!target) throw new Error('no target window')
        return this.toggleTabsPanelIn(target, collapsed)
      },
      showTabMenu: (tabId) => {
        if (!target) throw new Error('no target window')
        this.showTabMenuIn(target, tabId)
      },
      showAudioMenu: () => {
        if (!target) throw new Error('no target window')
        this.showAudioMenuIn(target)
      },
      listNavHistory: () => {
        if (!target) throw new Error('no target window')
        const wc = this.activeLiveContents(target)
        if (!wc) return { entries: [], activeIndex: -1 }
        return {
          entries: wc.navigationHistory.getAllEntries().map((e) => ({ url: e.url, title: e.title })),
          activeIndex: wc.navigationHistory.getActiveIndex()
        }
      },
      goToHistoryIndex: (index) => {
        if (!target) throw new Error('no target window')
        const wc = this.activeLiveContents(target)
        if (!wc) throw new Error('no active tab')
        this.assertProxyAllows(target.id)
        wc.navigationHistory.goToIndex(index)
      },
      showNavHistoryMenu: (direction) => {
        if (!target) throw new Error('no target window')
        this.showNavHistoryMenuIn(target, direction)
      },
      listTabFolders: () => ({ folders: target ? target.folders : [] }),
      createTabFolder: (title, tabId, edit) => {
        if (!target) throw new Error('no target window')
        return this.createTabFolderIn(target, title, tabId, edit)
      },
      renameTabFolder: (id, title) => {
        if (!target) throw new Error('no target window')
        return this.renameTabFolderIn(target, id, title)
      },
      editTabFolder: (id) => {
        if (!target) throw new Error('no target window')
        return this.editTabFolderIn(target, id)
      },
      removeTabFolder: (id) => {
        if (!target) throw new Error('no target window')
        return this.removeTabFolderIn(target, id)
      },
      moveTabToTop: (tabId) => {
        if (!target) throw new Error('no target window')
        return this.moveTabToTopIn(target, tabId)
      },
      fileTabIntoFolder: (tabId, opts) => {
        if (!target) throw new Error('no target window')
        return this.fileTabIntoFolderIn(target, tabId, opts)
      },
      revealTab: (tabId) => {
        if (!target) throw new Error('no target window')
        return this.revealTabIn(target, tabId)
      },
      autoSleepNow: (dryRun) => this.autoSleepNow(dryRun),
      getAutoSleep: () => this.appSettings.autoSleep,
      setAutoSleep: (patch) => {
        this.appSettings = withAutoSleep(this.appSettings, patch)
        this.deps.persistSettings(this.appSettings)
        return this.appSettings.autoSleep
      },
      toggleTabFolder: (id, collapsed) => {
        if (!target) throw new Error('no target window')
        return this.toggleTabFolderIn(target, id, collapsed)
      },
      setTabFolderColor: (id, color) => {
        if (!target) throw new Error('no target window')
        return this.setTabFolderColorIn(target, id, color)
      },
      moveTabToFolder: (tabId, folderId) => {
        if (!target) throw new Error('no target window')
        return this.moveTabToFolderIn(target, tabId, folderId)
      },
      showFolderMenu: (folderId) => {
        if (!target) throw new Error('no target window')
        this.showFolderMenuIn(target, folderId)
      },
      toggleZen: (hidden) => {
        if (!target) throw new Error('no target window')
        return this.toggleZenIn(target, hidden)
      },
      setPaletteOpen: (open, mode, query) => {
        if (!target) throw new Error('no target window')
        return this.setPaletteOpenIn(target, open, mode, query)
      },
      reopenClosedTab: () => {
        if (!target) throw new Error('no target window')
        return this.reopenClosedTabIn(target)
      },
      listHistory: (limit) => profileData().listHistory(limit),
      searchHistory: (query, limit) => profileData().searchHistory(query, limit),
      clearHistory: () => {
        // These hosts say where the user went, so they go with the history.
        const skipsWiped = !target || this.wipePickerSkips(target.id, (s) => s.clear())
        const cleared = profileData().clearHistory()
        if (!skipsWiped) throw new Error('camera picker skip list not wiped')
        return cleared
      },
      listPermissions: () => profileData().listPermissions(),
      clearPermissions: () => profileData().clearPermissions(),
      listExternalSchemes: () => this.listExternalSchemes(),
      allowExternalScheme: (scheme) =>
        this.setExternalSchemes(withExternalScheme(this.appSettings, scheme)),
      removeExternalScheme: (scheme) =>
        this.setExternalSchemes(withoutExternalScheme(this.appSettings, scheme)),
      openLocationSettings: () => this.openLocationSettings(),
      locationAuthStatus: () => locationAuthStatus(),
      requestLocationAuthorization: () => requestLocationAuthorization(),
      addBookmark: (url, title, parentId) => this.addBookmarkIn(target, url, title, parentId),
      addFolder: (title, parentId) => bookmarks().addFolder(title, parentId),
      removeBookmark: (id) => bookmarks().remove(id),
      renameBookmark: (id, title) => bookmarks().rename(id, title),
      moveBookmark: (id, parentId, index) => bookmarks().move(id, parentId, index),
      listBookmarks: () => ({ tree: bookmarks().get() }),
      openBookmark: (id) => this.openBookmarkIn(target, id),
      // Vault (encrypted profile): the commands take an explicit id, so they don't
      // depend on the target window.
      encryptProfile: (id, password) => this.encryptProfileVault(id, password),
      unlockProfile: (id, password) => this.unlockProfileVault(id, password),
      lockProfile: (id) => this.lockProfileVault(id),
      lockAllVaults: () => this.lockAllVaults(),
      listVaults: () => this.listVaultsState(),
      // Cards: saving a payment card into a Bitwarden account. Distinct from the
      // profile vault above (disk encryption) — see commands/cards.ts.
      listCardVaults: () => this.cards.listCardVaults(),
      setCardVault: (profileId, appDataDir) => this.cards.setCardVault(profileId, appDataDir),
      removeCardVault: (profileId) => this.cards.removeCardVault(profileId),
      cardVaultStatus: (profileId) => this.cards.cardVaultStatus(profileId),
      unlockCardVault: (profileId, password) => this.cards.unlockCardVault(profileId, password),
      listCards: (profileId) => this.cards.listCards(profileId),
      deleteCard: (id, profileId) => this.cards.deleteCard(id, profileId),
      saveCard: (params) => this.cards.saveCard(params),
      // Logins: username + password typed into a page, saved into the SAME
      // Bitwarden account the cards go to — see commands/logins.ts.
      listLogins: (params) =>
        this.logins.listLogins({
          ...params,
          profileId: params.profileId ?? this.contextProfileId(target)
        }),
      saveLogin: (params) =>
        this.logins.saveLogin({
          ...params,
          profileId: params.profileId ?? this.contextProfileId(target)
        }),
      deleteLogin: (id, profileId) =>
        this.logins.deleteLogin(id, profileId ?? this.contextProfileId(target)),
      // Filling a login FROM the vault. The profile is the one that OWNS the
      // tab, never the focused window's: a socket caller steers no focus, and
      // the wrong answer would open the wrong Bitwarden account.
      loginCandidates: (params) =>
        this.logins.loginCandidates({
          profileId: params.profileId ?? this.profileIdForTab(target, params.tabId),
          contents: this.webContentsForTab(target, params.tabId)
        }),
      fillLogin: (params) =>
        this.logins.fillLogin({
          profileId: params.profileId ?? this.profileIdForTab(target, params.tabId),
          contents: this.webContentsForTab(target, params.tabId),
          ...(params.id ? { id: params.id } : {}),
          ...(params.username ? { username: params.username } : {}),
          ...(params.ask === false ? { ask: false } : {})
        }),
      // Form memory: what was typed into ordinary text fields, per profile and
      // per site. Cards never land here — see commands/form-memory.ts.
      listFormMemory: (filter) => this.formMemory.list(filter),
      forgetFormMemory: (filter) => {
        const profileId = filter.profileId ?? this.contextProfileId(target)
        return { profileId, ...this.formMemory.forget({ ...filter, profileId }) }
      },
      rememberFormValue: (params) =>
        this.formMemory.rememberTyped({
          ...params,
          profileId: params.profileId ?? this.contextProfileId(target)
        }),
      suggestFormValues: (params) =>
        this.formMemory.suggestFor({
          ...params,
          profileId: params.profileId ?? this.contextProfileId(target)
        }),
      // Extensions act on the TARGET window's profile session — sets are per
      // profile (D2): installing in "Work" leaves "Default" untouched. An
      // explicit profileId picks the profile instead (extensionProfileId).
      listExtensions: (profileId) => {
        const id = this.extensionProfileId(target, profileId)
        return this.deps.extensions.list(this.sessionFor(id), id)
      },
      loadExtension: (path, profileId) => {
        const id = this.extensionProfileId(target, profileId)
        return this.deps.extensions.load(this.sessionFor(id), id, path)
      },
      installExtension: (extensionId, profileId) => {
        const id = this.extensionProfileId(target, profileId)
        this.assertNoStoreTraffic(id)
        return this.deps.extensions.installFromStore(this.sessionFor(id), id, extensionId)
      },
      updateExtensions: (profileId) => {
        const id = this.extensionProfileId(target, profileId)
        this.assertNoStoreTraffic(id)
        return this.deps.extensions.update(this.sessionFor(id), id)
      },
      disableExtension: (extensionId, profileId) => {
        const id = this.extensionProfileId(target, profileId)
        return Promise.resolve(this.deps.extensions.disable(this.sessionFor(id), id, extensionId))
      },
      enableExtension: (extensionId, profileId) => {
        const id = this.extensionProfileId(target, profileId)
        return this.deps.extensions.enable(this.sessionFor(id), id, extensionId)
      },
      uninstallExtension: (extensionId, profileId) => {
        const id = this.extensionProfileId(target, profileId)
        return this.deps.extensions.uninstall(this.sessionFor(id), id, extensionId)
      },
      readServiceWorkerConsole: (query) => {
        // Explicit profileId wins (extensions are per profile, D2) and works even
        // with no focused window; otherwise fall back to the target window.
        const profileId = query.profileId ?? target?.id
        if (!profileId) throw new Error('no target window')
        return this.deps.extensions.serviceWorkerConsole(this.sessionFor(profileId), query)
      },
      listPickerSkips: () =>
        pickerSkipsFor(app.getPath('userData'), target?.id ?? DEFAULT_PROFILE_ID).list(),
      forgetPickerSkip: (host) =>
        pickerSkipsFor(app.getPath('userData'), target?.id ?? DEFAULT_PROFILE_ID).forget(host),
      armFreezeProbe: (tabId) =>
        armFreezeProbe(this.webContentsForTab(target, tabId).debugger as unknown as ProbeDebugger),
      runFreezeProbe: (tabId, opts) =>
        runFreezeProbe(
          this.webContentsForTab(target, tabId).debugger as unknown as ProbeDebugger,
          opts
        ),
      readPageConsole: (query) => {
        const { tabId, ...rest } = query
        if (tabId !== undefined) {
          // The buffer is keyed by tabId and survives a discard, so a live
          // webContents isn't required — an asleep tab still has its history.
          // Just confirm the id belongs to some open window (awake or asleep);
          // unknown is an error, mirroring exec-js.
          const known = [...this.openById.values()].some(
            (pw) =>
              !pw.window.isDestroyed() &&
              (pw.views.has(tabId) || pw.state.tabs.some((t) => t.id === tabId))
          )
          if (!known) throw new Error(`unknown tab: ${tabId}`)
          return this.pageConsole.read(tabId, rest)
        }
        if (!target || target.window.isDestroyed()) throw new Error('no target window')
        const activeId = target.state.activeId
        if (!activeId || activeId === target.settingsTabId) throw new Error('no active web page')
        return this.pageConsole.read(activeId, rest)
      }
    }
  }
}

export { DEFAULT_PROFILE_ID }
