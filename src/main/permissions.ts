// Permission policy for web content. Electron does NOT show Chromium's native
// "Allow this site to…?" bubble: a page's permission request is routed to the
// session's setPermissionRequestHandler / setPermissionCheckHandler instead, and
// if neither is set the CHECK returns denied by default — so geolocation (Google
// Maps, etc.) fails silently before any request is ever raised (see the note on
// electron.d.ts setPermissionRequestHandler: "most web APIs do a permission check
// and then make a permission request if the check is denied").
//
// This is the PURE decision layer (tested here); profiles.ts wires it onto each
// profile session (both handlers, so the check and the request agree).
//
// Policy (decided by the user): a personal browser trusted by its single user —
// grant everything by default, no per-site prompt, with two exceptions:
//   - 'clipboard-read' is DENIED (any page could otherwise silently read the
//     clipboard); writing the clipboard stays allowed;
//   - 'openExternal' (a page launching a custom-scheme handler, i.e. another app)
//     depends on the target URL's scheme: built in (OPEN_EXTERNAL_SCHEMES) or
//     already allowed by the user (AppSettings.externalSchemes) opens directly; a
//     missing / unparsable URL or a NEVER_OPEN_SCHEMES one is denied; any other
//     scheme ASKS the user (external-scheme-dialog.ts, external-scheme-prompts.ts).
// What was actually granted is recorded (permission-store) and shown in Settings
// so the trust stays visible.

/** Schemes a page may hand to the OS through 'openExternal' (lowercase, no colon). */
export const OPEN_EXTERNAL_SCHEMES: ReadonlySet<string> = new Set([
  'mailto',
  'tel',
  'sms',
  'facetime',
  'facetime-audio',
  'zoommtg',
  'zoomus',
  'slack',
  'msteams',
  'claap'
])

/** Schemes a page may never hand to the OS: refused without asking, and refused
 * as an addition to the user's list. They reach local files, run code or open
 * browser internals, so no answer to a page-triggered prompt may unlock them. */
export const NEVER_OPEN_SCHEMES: ReadonlySet<string> = new Set([
  'file',
  'javascript',
  'data',
  'blob',
  'about',
  'chrome',
  'devtools'
])

/** Request details the policy looks at. Only the REQUEST handler carries
 * `externalURL` (for 'openExternal'); the CHECK handler has none. */
export interface PermissionDetails {
  externalURL?: string
}

/** Scheme of `url`, lowercase and without the colon, or null if unparsable. */
export function schemeOf(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).protocol.replace(/:$/, '').toLowerCase()
  } catch {
    return null
  }
}

/** What to do with a permission request: 'ask' only ever comes out of
 * 'openExternal' with a scheme nobody has decided on yet. */
export type PermissionDecision = 'allow' | 'ask' | 'deny'

/** Single source of truth for both the permission CHECK and the permission
 * REQUEST handlers. `permission` is Electron's permission string (the two handlers
 * use slightly different unions, so this takes a plain string). `userSchemes` is
 * the list the user built by answering "Always allow". Pure. */
export function decidePermission(
  permission: string,
  details?: PermissionDetails,
  userSchemes: readonly string[] = []
): PermissionDecision {
  // The deprecated sync read is inert today (enableDeprecatedPaste is off) but
  // reads the same clipboard, so it shares the rule.
  if (permission === 'clipboard-read' || permission === 'deprecated-sync-clipboard-read')
    return 'deny'
  if (permission === 'openExternal') {
    const scheme = schemeOf(details?.externalURL)
    if (scheme === null || NEVER_OPEN_SCHEMES.has(scheme)) return 'deny'
    return OPEN_EXTERNAL_SCHEMES.has(scheme) || userSchemes.includes(scheme) ? 'allow' : 'ask'
  }
  return 'allow'
}

/** decidePermission for a caller that cannot wait for an answer (the synchronous
 * CHECK handler): anything short of a plain 'allow' is a no. */
export function shouldGrantPermission(
  permission: string,
  details?: PermissionDetails,
  userSchemes: readonly string[] = []
): boolean {
  return decidePermission(permission, details, userSchemes) === 'allow'
}

// --- The user's own scheme list (persisted in AppSettings.externalSchemes) ---

/** Clean a scheme typed by a person or read from disk: trimmed, lowercase, with an
 * optional trailing ':' or '://' dropped. Null when it is not a bare scheme — a
 * whole URL is refused rather than cut, so nothing after the scheme is ever kept. */
export function normalizeScheme(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const scheme = raw
    .trim()
    .toLowerCase()
    .replace(/:(\/\/)?$/, '')
  return /^[a-z][a-z0-9+.-]*$/.test(scheme) ? scheme : null
}

/** Defensively parse the persisted list: lowercase, no duplicates, nothing built
 * in or forbidden. Anything but an array degrades to an empty list. */
export function normalizeUserSchemes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const kept = new Set<string>()
  for (const item of raw) {
    const scheme = normalizeScheme(item)
    if (scheme === null || NEVER_OPEN_SCHEMES.has(scheme) || OPEN_EXTERNAL_SCHEMES.has(scheme))
      continue
    kept.add(scheme)
  }
  return [...kept]
}

/** normalizeScheme or throw. The message never echoes the input: it may be a
 * whole URL carrying a login code, and command errors are logged. */
function requireScheme(raw: unknown): string {
  const scheme = normalizeScheme(raw)
  if (scheme === null) throw new Error('"scheme" must be a bare URL scheme, such as "notion"')
  return scheme
}

/** The list with `raw` allowed. A scheme already allowed (built in or added)
 * leaves it unchanged; an invalid or forbidden one throws. */
export function addUserScheme(list: readonly string[], raw: unknown): string[] {
  const scheme = requireScheme(raw)
  if (NEVER_OPEN_SCHEMES.has(scheme)) throw new Error(`"${scheme}" can never be allowed`)
  return normalizeUserSchemes([...list, scheme])
}

/** The list without `raw`. Throws when there is nothing to remove, naming why. */
export function removeUserScheme(list: readonly string[], raw: unknown): string[] {
  const scheme = requireScheme(raw)
  if (OPEN_EXTERNAL_SCHEMES.has(scheme))
    throw new Error(`"${scheme}" is built in and cannot be removed`)
  if (!list.includes(scheme)) throw new Error(`"${scheme}" is not in the list`)
  return list.filter((s) => s !== scheme)
}
