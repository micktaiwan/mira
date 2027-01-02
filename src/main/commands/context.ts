// The composed command context: the intersection of every domain's capability
// slice. A command receives this whole object but uses only its own slice.
//
// This is the counterpart to the flat registry split: instead of one god
// interface everyone extends (and collides on), each domain owns its slice in
// its own file. Extending a capability = editing that domain's slice; only a
// brand-new domain touches the intersection below.

import type { AppContext } from './app'
import type { AudioContext } from './audio'
import type { NavHistoryContext } from './nav-history'
import type { AudioHistoryContext } from './audio-history'
import type { BookmarkContext } from './bookmarks'
import type { CardsContext } from './cards'
import type { ConsoleContext } from './console'
import type { CookieContext } from './cookies'
import type { SpellingContext } from './spelling'
import type { DevtoolsContext } from './devtools'
import type { DiskContext } from './disk'
import type { DownloadsContext } from './downloads'
import type { ExtensionsContext } from './extensions'
import type { FindContext } from './find'
import type { FolderMenuContext } from './folder-menu'
import type { ForgetContext } from './forget'
import type { FormMemoryContext } from './form-memory'
import type { HistoryContext } from './history'
import type { InputContext } from './input'
import type { LoginsContext } from './logins'
import type { LoginFillContext } from './login-fill'
import type { MagnifierContext } from './magnifier'
import type { MediaContext } from './media'
import type { NavContext } from './navigation'
import type { OpenContext } from './open'
import type { PaletteContext } from './palette'
import type { PaneContext } from './pane'
import type { PermissionContext } from './permissions'
import type { ProfileContext } from './profiles'
import type { RevealTabContext } from './reveal-tab'
import type { TabTopContext } from './tab-top'
import type { TabFileContext } from './tab-file'
import type { ScreenshotContext } from './screenshot'
import type { SessionWindowContext } from './session-window'
import type { SettingsContext } from './settings'
import type { SnapshotContext } from './snapshot'
import type { SkillsContext } from './skills'
import type { SpacesContext } from './spaces'
import type { StatusContext } from './status'
import type { TabDetachContext } from './tab-detach'
import type { UpdateContext } from './update'
import type { TabFoldersContext } from './tab-folders'
import type { TabMemoryContext } from './tab-memory'
import type { TabMenuContext } from './tab-menu'
import type { TabTidyContext } from './tab-tidy'
import type { TabsContext } from './tabs'
import type { ProxyContext } from './proxy'
import type { AgentAccessContext } from './agent-access'
import type { TerminalCwdContext } from './terminal-cwd'
import type { ThemeContext } from './themes'
import type { ToastContext } from './toast'
import type { TooltipContext } from './tooltip'
import type { TracingContext } from './tracing'
import type { FreezeContext } from './freeze'
import type { FramesContext } from './frames'
import type { VaultContext } from './vault'
import type { WaitContext } from './wait'
import type { WindowStateContext } from './window-state'
import type { ZenContext } from './zen'
import type { AutoSleepContext } from './auto-sleep'

export type CommandContext = AppContext &
  AudioContext &
  NavHistoryContext &
  AudioHistoryContext &
  BookmarkContext &
  CardsContext &
  ConsoleContext &
  CookieContext &
  DevtoolsContext &
  DiskContext &
  DownloadsContext &
  ExtensionsContext &
  FindContext &
  FolderMenuContext &
  ForgetContext &
  FormMemoryContext &
  HistoryContext &
  InputContext &
  LoginsContext &
  LoginFillContext &
  MagnifierContext &
  MediaContext &
  NavContext &
  OpenContext &
  PaletteContext &
  PaneContext &
  PermissionContext &
  ProfileContext &
  RevealTabContext &
  ScreenshotContext &
  SessionWindowContext &
  SettingsContext &
  SkillsContext &
  SnapshotContext &
  SpacesContext &
  SpellingContext &
  StatusContext &
  TabDetachContext &
  TabFoldersContext &
  TabMemoryContext &
  TabMenuContext &
  TabTidyContext &
  TabTopContext &
  TabFileContext &
  TabsContext &
  TerminalCwdContext &
  ProxyContext &
  AgentAccessContext &
  ThemeContext &
  ToastContext &
  TooltipContext &
  TracingContext &
  FreezeContext &
  FramesContext &
  UpdateContext &
  VaultContext &
  WaitContext &
  WindowStateContext &
  ZenContext &
  AutoSleepContext
