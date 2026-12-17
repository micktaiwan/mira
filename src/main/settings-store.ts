// App-wide settings, pure and Electron-free (the testable half). index.ts reads /
// writes it as userData/settings.json; the ProfileManager holds the live copy and
// uses homeUrl for new tabs and fresh profile windows. Only one setting today (the
// home page URL), but the shape + normalizer live here so adding a setting stays a
// pure, tested change — mirrors profile-store.ts / session-store.ts.

import { LLM_PROVIDERS, type LlmConfig, type LlmProvider } from './llm'
import { addUserScheme, normalizeUserSchemes, removeUserScheme } from './permissions'

/** Every user-facing app setting. */
export interface AppSettings {
  /** URL a new tab (and a fresh profile window with no saved tabs) opens on.
   * Empty string means "open blank" — a new tab shows Mira's home page (the session
   * summary, see home-doc.ts) with its address bar empty, instead of a real site. */
  homeUrl: string
  /** The AI engine skills use to summarize (provider + optional key/model). */
  llm: LlmConfig
  /** Width (px) of the left tab panel — resizable by dragging its edge. */
  sidebarWidth: number
  /** Width (px) of the right skill pane — resizable by dragging its edge. */
  skillPaneWidth: number
  /** Whether Cmd+scroll zooms the page (the optical magnifier gesture). Off by
   * default: the gesture fires too easily while scrolling with Cmd held, so it is
   * armed on demand via the toolbar toggle beside the address bar. */
  magnifierEnabled: boolean
  /** Auto-sleep (auto-sleep.ts): whether long-unseen tabs are put to sleep, and
   * after how many hours unseen. */
  autoSleep: AutoSleepSettings
  /** URL schemes the user allowed pages to open in another app, on top of the
   * built-in ones (permissions.ts). Shared by every profile. */
  externalSchemes: string[]
}

/** Auto-sleep settings. On by default: loaded tabs piling up over the days is
 * what exhausted the machine's memory. */
export interface AutoSleepSettings {
  enabled: boolean
  /** Hours a tab may go unseen before it sleeps; one of AUTO_SLEEP_HOURS. */
  idleHours: number
}

/** The delays Settings offers, in hours. A persisted value outside the list
 * falls back to the default rather than inventing a delay nobody picked. */
export const AUTO_SLEEP_HOURS = [1, 2, 4, 8, 12, 24, 48, 168]

export function defaultAutoSleep(): AutoSleepSettings {
  return { enabled: true, idleHours: 12 }
}

/** Defensively parse persisted auto-sleep settings: anything but an explicit
 * false keeps it on, an unlisted delay degrades to the default. */
export function normalizeAutoSleep(raw: unknown): AutoSleepSettings {
  const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const idleHours =
    typeof v.idleHours === 'number' && AUTO_SLEEP_HOURS.includes(v.idleHours)
      ? v.idleHours
      : defaultAutoSleep().idleHours
  return { enabled: v.enabled !== false, idleHours }
}

/** Allowed range + default for each resizable panel width. Main clamps to these
 * (a drag can't shrink a panel to nothing or eat the whole window); the chrome
 * uses the same bounds so its drag matches. Defaults mirror --sidebar-width /
 * --skill-pane-width in the CSS (the pre-JS fallback). */
export const SIDEBAR_WIDTH = { min: 160, max: 480, default: 240 }
export const SKILL_PANE_WIDTH = { min: 260, max: 720, default: 360 }

/** Clamp a width to a range; a non-finite value falls back to the range default. */
export function clampWidth(
  width: unknown,
  range: { min: number; max: number; default: number }
): number {
  if (typeof width !== 'number' || !Number.isFinite(width)) return range.default
  return Math.round(Math.max(range.min, Math.min(range.max, width)))
}

/** The built-in home page, used when nothing is persisted yet. */
export const DEFAULT_HOME_URL = 'https://www.google.com'

/** The default AI engine: Claude Code print mode, which uses the logged-in
 * subscription with no API key. */
export function defaultLlm(): LlmConfig {
  return { provider: 'claude-cli' }
}

/** The bare blank URL. A blank tab (empty homeUrl) actually renders Mira's home
 * page (home-doc.ts); this constant remains the canonical "nothing loaded" value
 * that isMiraHomeUrl also treats as the blank home. Stored tab.url stays '' so the
 * address bar shows nothing. */
export const BLANK_TAB_URL = 'about:blank'

export function defaultSettings(): AppSettings {
  return {
    homeUrl: DEFAULT_HOME_URL,
    llm: defaultLlm(),
    sidebarWidth: SIDEBAR_WIDTH.default,
    skillPaneWidth: SKILL_PANE_WIDTH.default,
    magnifierEnabled: false,
    autoSleep: defaultAutoSleep(),
    externalSchemes: []
  }
}

/** Defensively parse a persisted LLM config: an unknown provider or a bad file
 * degrades to the default engine. Key/model are kept only when they are strings. */
export function normalizeLlm(raw: unknown): LlmConfig {
  if (!raw || typeof raw !== 'object') return defaultLlm()
  const v = raw as Record<string, unknown>
  const provider = LLM_PROVIDERS.includes(v.provider as LlmProvider)
    ? (v.provider as LlmProvider)
    : defaultLlm().provider
  const config: LlmConfig = { provider }
  if (typeof v.apiKey === 'string' && v.apiKey.trim() !== '') config.apiKey = v.apiKey.trim()
  if (typeof v.model === 'string' && v.model.trim() !== '') config.model = v.model.trim()
  if (typeof v.loadMcp === 'boolean') config.loadMcp = v.loadMcp
  return config
}

/** Defensively parse the persisted settings file. A string homeUrl is kept as-is
 * (trimmed) — including an explicit empty string, which the user set to make new
 * tabs open blank. Only a missing / non-string homeUrl falls back to the default,
 * so a fresh install still gets a home page. A bad/missing file degrades to
 * defaults rather than throwing. */
export function normalizeSettings(raw: unknown): AppSettings {
  if (!raw || typeof raw !== 'object') return defaultSettings()
  const v = raw as Record<string, unknown>
  const homeUrl = typeof v.homeUrl === 'string' ? v.homeUrl.trim() : DEFAULT_HOME_URL
  return {
    homeUrl,
    llm: normalizeLlm(v.llm),
    sidebarWidth: clampWidth(v.sidebarWidth, SIDEBAR_WIDTH),
    skillPaneWidth: clampWidth(v.skillPaneWidth, SKILL_PANE_WIDTH),
    // Anything but an explicit true (including a legacy file without the key)
    // keeps the gesture off — off is the safe default.
    magnifierEnabled: v.magnifierEnabled === true,
    autoSleep: normalizeAutoSleep(v.autoSleep),
    externalSchemes: normalizeUserSchemes(v.externalSchemes)
  }
}

/** Return settings with a new home URL. Trims. An empty value is allowed and
 * clears the home page, so new tabs open blank. */
export function withHomeUrl(settings: AppSettings, url: string): AppSettings {
  return { ...settings, homeUrl: url.trim() }
}

/** Return settings with a new (normalized) LLM config. */
export function withLlm(settings: AppSettings, llm: unknown): AppSettings {
  return { ...settings, llm: normalizeLlm(llm) }
}

/** Return settings with a clamped sidebar width. */
export function withSidebarWidth(settings: AppSettings, width: number): AppSettings {
  return { ...settings, sidebarWidth: clampWidth(width, SIDEBAR_WIDTH) }
}

/** Return settings with a clamped skill-pane width. */
export function withSkillPaneWidth(settings: AppSettings, width: number): AppSettings {
  return { ...settings, skillPaneWidth: clampWidth(width, SKILL_PANE_WIDTH) }
}

/** Return settings with the Cmd+scroll page-zoom gesture armed or disarmed. */
export function withMagnifierEnabled(settings: AppSettings, enabled: boolean): AppSettings {
  return { ...settings, magnifierEnabled: enabled }
}

/** Return settings with auto-sleep changed: each given field replaces the current
 * one, then the whole is normalized (an unlisted delay is refused, not stored). */
export function withAutoSleep(
  settings: AppSettings,
  patch: Partial<AutoSleepSettings>
): AppSettings {
  return { ...settings, autoSleep: normalizeAutoSleep({ ...settings.autoSleep, ...patch }) }
}

/** Return settings with `scheme` allowed to open another app. Throws on an invalid
 * or forbidden scheme (permissions.ts). */
export function withExternalScheme(settings: AppSettings, scheme: unknown): AppSettings {
  return { ...settings, externalSchemes: addUserScheme(settings.externalSchemes, scheme) }
}

/** Return settings without `scheme`. Throws when the user never added it. */
export function withoutExternalScheme(settings: AppSettings, scheme: unknown): AppSettings {
  return { ...settings, externalSchemes: removeUserScheme(settings.externalSchemes, scheme) }
}
