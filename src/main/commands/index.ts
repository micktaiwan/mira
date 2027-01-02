// The command registry: the single source of truth for every Mira action.
// The UI (via IPC), an external unix socket, and an MCP server all reach these
// same commands. See the "tout pilotable" principle in CLAUDE.md.
//
// This is the composition root and public barrel. Every consumer imports the
// registry and its types from './commands' (which resolves here). The actual
// commands live one file per domain (navigation / profiles / settings); this
// file only merges their maps into one registry.
//
// To add a command: drop it in the matching domain file. To add a whole new
// domain: create its file, then add ONE import + ONE spread below. That single
// line is the only shared edit — everything else is domain-local, so parallel
// sessions rarely collide.

import { buildRegistry, type CommandMap, type CommandRegistryOf } from './registry'
import type { CommandContext } from './context'
import { appCommands } from './app'
import { audioCommands } from './audio'
import { audioHistoryCommands } from './audio-history'
import { bookmarksCommands } from './bookmarks'
import { clipboardCommands } from './clipboard'
import { spellingCommands } from './spelling'
import { cardsCommands } from './cards'
import { consoleCommands } from './console'
import { cookieCommands } from './cookies'
import { devtoolsCommands } from './devtools'
import { diskCommands } from './disk'
import { downloadsCommands } from './downloads'
import { extensionsCommands } from './extensions'
import { findCommands } from './find'
import { folderMenuCommands } from './folder-menu'
import { forgetCommands } from './forget'
import { formMemoryCommands } from './form-memory'
import { historyCommands } from './history'
import { loginsCommands } from './logins'
import { loginFillCommands } from './login-fill'
import { inputCommands } from './input'
import { magnifierCommands } from './magnifier'
import { mediaCommands } from './media'
import { navigationCommands } from './navigation'
import { navHistoryCommands } from './nav-history'
import { openCommands } from './open'
import { paletteCommands } from './palette'
import { paneCommands } from './pane'
import { permissionCommands } from './permissions'
import { profileCommands } from './profiles'
import { rootDomainCommands } from './root-domain'
import { screenshotCommands } from './screenshot'
import { settingsCommands } from './settings'
import { skillsCommands } from './skills'
import { snapshotCommands } from './snapshot'
import { spacesCommands } from './spaces'
import { statusCommands } from './status'
import { tabFoldersCommands } from './tab-folders'
import { tabDetachCommands } from './tab-detach'
import { sessionWindowCommands } from './session-window'
import { tabMemoryCommands } from './tab-memory'
import { tabMenuCommands } from './tab-menu'
import { tabTidyCommands } from './tab-tidy'
import { tabTopCommands } from './tab-top'
import { tabFileCommands } from './tab-file'
import { tabsCommands } from './tabs'
import { terminalCwdCommands } from './terminal-cwd'
import { proxyCommands } from './proxy'
import { agentAccessCommands } from './agent-access'
import { themeCommands } from './themes'
import { toastCommands } from './toast'
import { tooltipCommands } from './tooltip'
import { tracingCommands } from './tracing'
import { freezeCommands } from './freeze'
import { framesCommands } from './frames'
import { updateCommands } from './update'
import { vaultCommands } from './vault'
import { waitCommands } from './wait'
import { windowStateCommands } from './window-state'
import { zenCommands } from './zen'
import { revealTabCommands } from './reveal-tab'
import { autoSleepCommands } from './auto-sleep'

// Public types, re-exported so consumers keep importing from './commands'.
export type { CommandContext } from './context'
export type { NavigableContents, ProfileInfo, CommandResult, CommandHandler } from './registry'
export type { AppContext } from './app'
export type { AudioContext } from './audio'
export type { NavHistoryContext } from './nav-history'
export type { AudioHistoryContext, AudioHistoryEntry } from './audio-history'
export type { BookmarkContext } from './bookmarks'
export type { BookmarkNode, BookmarkUrl, BookmarkFolder, BookmarkTree } from '../bookmark-store'
export type { CardsContext, CardVaultInfo } from './cards'
export type { FormMemoryContext, FormMemoryEntryInfo } from './form-memory'
export type { ConsoleContext } from './console'
export type {
  PageConsoleEntry,
  PageConsoleQuery,
  PageConsoleDraft,
  PageLogLevel,
  PageLogSource
} from '../page-console'
export { PageConsoleStore, draftFromCdpMessage, PAGE_LOG_LEVELS } from '../page-console'
export type { CookieContext, CookieSink, ImportCookiesParams } from './cookies'
export type { DevtoolsContext } from './devtools'
export type { DiskContext } from './disk'
export type { DiskUsageReport, DiskEntry, ProfileDiskUsage, ProfileForDisk } from '../disk-usage'
export { formatDiskBytes } from '../disk-usage'
export type { DownloadsContext, DownloadRecord, DownloadState, DownloadStats } from './downloads'
export type {
  ExtensionsContext,
  ExtensionInfo,
  ServiceWorkerLogEntry,
  ServiceWorkerLogLevel,
  ServiceWorkerConsoleQuery
} from './extensions'
export {
  toExtensionInfo,
  selectServiceWorkerLogs,
  serviceWorkerLogLevel,
  extensionIdFromUrl,
  iconMimeType,
  pickManifestIcon,
  pickServiceWorkerExtensionId,
  extensionPopoutBounds,
  SW_LOG_LEVELS
} from './extensions'
export type { PopoutBounds } from './extensions'
export type { FindContext, FindStopAction } from './find'
export type { FolderMenuContext } from './folder-menu'
export type { HistoryContext } from './history'
export type { LoginsContext, LoginInfo } from './logins'
export type { LoginFillContext, FillCandidateInfo, FillResult } from './login-fill'
export type { HistoryEntry } from '../history-store'
export type { InputContext, PressKeyParams } from './input'
export type { SnapshotContext } from './snapshot'
export type { ParsedClick, ParsedDrag, ClickTarget, ClickPoint, CdpMouseEvent } from '../input-mouse'
export {
  parseClickParams,
  clickTargetScript,
  interpretClickTarget,
  mouseDispatchEvents,
  mouseModifierMask
} from '../input-mouse'
export type { MagnifierContext } from './magnifier'
export type { MediaContext, MediaItem, MediaKind, MediaSource } from './media'
export type { NavContext } from './navigation'
export type { OpenContext } from './open'
export type { PaletteContext, PaletteMode } from './palette'
export type { PaletteEntry, PaletteGroup, PaletteState } from '../palette'
export type { PaneContext, SkillPaneState } from './pane'
export { closedSkillPane } from './pane'
export { formatMemory, formatTabs } from './status'
export type { PermissionContext, ExternalSchemes } from './permissions'
export type { PermissionGrant } from '../permission-store'
export type { ProfileContext } from './profiles'
export { rootDomainUrl } from './root-domain'
export type { ScreenshotContext } from './screenshot'
export type { ScreenshotRequest, ScreenshotResult } from '../screenshot'
export {
  parseScreenshotParams,
  resolveScreenshotPath,
  screenshotFileName,
  clampCaptureSize,
  MAX_CAPTURE_PX
} from '../screenshot'
export type { SettingsContext } from './settings'
export type { SkillsContext } from './skills'
export type { Skill, SkillSource, SkillSink, SkillMatch } from '../skills'
export type { SpacesContext, SpacesState } from './spaces'
export type { DisplaySpaces, SpaceEntry, SpaceLocation } from '../spaces'
export type { StatusContext, MemoryUsage, TabCounts } from './status'
export type { TabFoldersContext } from './tab-folders'
export type { TabFolder, TabFolders } from '../tab-folder-store'
export type {
  TabMemoryContext,
  TabMemoryEntry,
  TabMemoryReport,
  TabProcess,
  RawFrame,
  RawTab
} from './tab-memory'
export { formatBytes, rankTabMemory, buildTabMemoryReport, hostOf } from './tab-memory'
export type { TabDetachContext, WindowInfo } from './tab-detach'
export type { TabMenuContext } from './tab-menu'
export type { TabsContext, TabInfo, TabKind } from './tabs'
export type { TerminalCwdContext } from './terminal-cwd'
export type { ProxyContext, ProfileProxyReport } from './proxy'
export type { AgentAccessContext } from './agent-access'
export type { ThemeContext } from './themes'
export type { Theme, ThemeInput } from '../theme-store'
export type { ToastContext } from './toast'
export type { TooltipContext } from './tooltip'
export type { TracingContext } from './tracing'
export type { FreezeContext } from './freeze'
export type { FramesContext, UploadRequest, UploadResult } from './frames'
export type {
  TraceStart,
  TraceConfigLike,
  TraceRecordingMode,
  ContentTracingLike
} from '../tracing'
export {
  TracingSession,
  parseTraceParams,
  traceConfig,
  traceFileName,
  DEFAULT_TRACE_CATEGORIES,
  DEFAULT_TRACE_BUFFER_KB,
  TRACE_RECORDING_MODES
} from '../tracing'
export type { VaultContext } from './vault'
export type { WaitContext } from './wait'
export type { WaitCondition, ParsedWait } from '../wait'
export {
  parseWaitParams,
  waitProbeScript,
  describeCondition,
  pollUntil,
  waitTimeoutMessage,
  DEFAULT_WAIT_MS,
  WAIT_POLL_MS
} from '../wait'
export type { ZenContext, ZenState, PanelSnapshot } from './zen'
export { nextZen } from './zen'
export type { AutoSleepContext, AutoSleepReport, AutoSleepTab } from './auto-sleep'
export type { RevealTabContext, RevealPlan } from './reveal-tab'
export { planReveal } from './reveal-tab'
export type { TabTopContext, TabGroupMember } from './tab-top'
export { topIndexOf } from './tab-top'
export type { TabFileContext, FilePlan } from './tab-file'
export { planFileIntoFolder } from './tab-file'

export type CommandRegistry = CommandRegistryOf<CommandContext>

export function createCommandRegistry(): CommandRegistry {
  const commands: CommandMap<CommandContext> = {
    ...appCommands,
    ...audioCommands,
    ...navHistoryCommands,
    ...bookmarksCommands,
    ...cardsCommands,
    ...clipboardCommands,
    ...spellingCommands,
    ...formMemoryCommands,
    ...consoleCommands,
    ...cookieCommands,
    ...devtoolsCommands,
    ...diskCommands,
    ...downloadsCommands,
    ...extensionsCommands,
    ...findCommands,
    ...folderMenuCommands,
    ...forgetCommands,
    ...historyCommands,
    ...loginsCommands,
    ...loginFillCommands,
    ...inputCommands,
    ...magnifierCommands,
    ...mediaCommands,
    ...navigationCommands,
    ...openCommands,
    ...paletteCommands,
    ...paneCommands,
    ...permissionCommands,
    ...profileCommands,
    ...rootDomainCommands,
    ...screenshotCommands,
    ...settingsCommands,
    ...skillsCommands,
    ...snapshotCommands,
    ...spacesCommands,
    ...statusCommands,
    ...tabFoldersCommands,
    ...tabMemoryCommands,
    ...audioHistoryCommands,
    ...tabDetachCommands,
    ...sessionWindowCommands,
    ...tabMenuCommands,
    ...tabTidyCommands,
    ...tabTopCommands,
    ...tabFileCommands,
    ...tabsCommands,
    ...terminalCwdCommands,
    ...proxyCommands,
    ...agentAccessCommands,
    ...themeCommands,
    ...toastCommands,
    ...tooltipCommands,
    ...tracingCommands,
    ...freezeCommands,
    ...framesCommands,
    ...updateCommands,
    ...vaultCommands,
    ...waitCommands,
    ...windowStateCommands,
    ...zenCommands,
    ...revealTabCommands,
    ...autoSleepCommands
  }
  return buildRegistry(commands)
}
