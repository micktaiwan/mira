// Which profiles a program may touch: the pure half of "close this profile to
// agents" (Settings > Profiles).
//
// The control socket trusts whoever can open it: any process of the user can read
// any tab, and any cookie jar, HttpOnly sessions included. That is the point of
// Mira, but it made every profile reachable by every agent. A closed profile is
// the exception: the socket refuses to read it or act on it, while the user keeps
// using it normally.
//
// One gate, in front of the registry, rather than a check in each command: a new
// command is covered the day it is written. It fails closed, a request that names
// nothing lands on the focused window and is judged on that one.
//
// What it is NOT: a wall against a hostile process. A program running as the user
// can still read Mira's files on disk. It stops an agent that goes through Mira.

/** Who a request may touch, as the ProfileManager sees it right now. */
export interface AgentScope {
  closed: ReadonlySet<string>
  /** The profile owning this tab / window / profile id, null when it is none. */
  profileOf: (id: string) => string | null
  /** The profile a request naming nothing lands on. */
  fallback: string | null
}

export const CLOSED_ERROR =
  'this profile is closed to agents. Do not look for a way around: ask the user, who can reopen it in Settings > Profiles'

/** Only the user decides this, from Settings: an agent that could reopen a
 * profile would not be kept out of it. */
const USER_ONLY = new Set(['set-profile-agent-access'])

/** Commands that read no page and no profile data, or whose rows are filtered by
 * `withoutClosedRows`: they stay available while the focused profile is closed. */
const PROFILE_FREE = new Set([
  'check-for-updates',
  'close-session-window',
  'create-profile',
  'disk-usage',
  'find-session-window',
  'focus-app',
  'get-auto-sleep',
  'get-settings',
  'list-audio-history',
  'list-commands',
  'list-external-schemes',
  'list-form-memory',
  'list-heavy-tabs',
  'list-profiles',
  'list-spaces',
  'list-tab-memory',
  'list-themes',
  'list-windows',
  'location-auth-status',
  'open-profile',
  'open-url',
  'quit',
  'session-window',
  'tracing-categories',
  'tracing-status',
  'version'
])

/** Commands that pick a profile on their own, or span all of them, with nothing in
 * the answer to filter on. With a closed profile they must name an open one. */
const NEEDS_OPEN_PROFILE = new Set([
  'auto-sleep',
  'cancel-download',
  'card-vault-status',
  'clear-downloads',
  'delete-card',
  'forget-form-memory',
  'list-cards',
  'list-downloads',
  'lock-all-vaults',
  'open-download',
  'reveal-download',
  'save-card',
  'start-tracing',
  'stop-tracing',
  'unlock-card-vault'
])

/** The ids a request names. Every string is a candidate, whatever its key, so a
 * command with an unusual param name is still judged; a short string (the
 * `default` profile) only counts under an id-like key, or typing the word
 * "default" in a field would name a profile. */
function namedProfiles(params: unknown, scope: AgentScope): Set<string> {
  const out = new Set<string>()
  const visit = (value: unknown, key: string, depth: number): void => {
    if (typeof value === 'string') {
      const id = value.trim()
      if (id.length < 32 && !/(^|[a-z])ids?$/i.test(key)) return
      const profile = scope.profileOf(id)
      if (profile !== null) out.add(profile)
    } else if (value !== null && typeof value === 'object' && depth < 4) {
      for (const [k, v] of Object.entries(value)) visit(v, Array.isArray(value) ? key : k, depth + 1)
    }
  }
  visit(params, '', 0)
  return out
}

/** Why an agent's request is refused, or null when it may run. */
export function agentRefusal(command: string, params: unknown, scope: AgentScope): string | null {
  if (USER_ONLY.has(command)) return 'only the user can change this, in Settings > Profiles'
  if (scope.closed.size === 0) return null
  const named = namedProfiles(params, scope)
  for (const profile of named) if (scope.closed.has(profile)) return CLOSED_ERROR
  if (PROFILE_FREE.has(command) || named.size > 0) return null
  if (NEEDS_OPEN_PROFILE.has(command)) {
    return 'a profile is closed to agents: name an open one with "profileId" (this command may not support it)'
  }
  return scope.fallback !== null && scope.closed.has(scope.fallback) ? CLOSED_ERROR : null
}

/** An answer without the rows of closed profiles (list-windows, list-tab-memory,
 * list-audio-history…: every row carries its `profileId` or its `tabId`). */
export function withoutClosedRows<T>(value: T, scope: AgentScope): T {
  if (scope.closed.size === 0 || value === null || typeof value !== 'object') return value
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return value
  const hidden = (row: unknown): boolean => {
    const { profileId, tabId } = (row ?? {}) as { profileId?: unknown; tabId?: unknown }
    const id =
      typeof profileId === 'string'
        ? profileId
        : typeof tabId === 'string'
          ? scope.profileOf(tabId)
          : null
    return id !== null && scope.closed.has(id)
  }
  if (Array.isArray(value)) {
    return value.filter((v) => !hidden(v)).map((v) => withoutClosedRows(v, scope)) as T
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, withoutClosedRows(v, scope)])
  ) as T
}
