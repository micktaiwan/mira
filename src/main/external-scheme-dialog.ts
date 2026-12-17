// What Mira shows when a page wants to open another app through a URL scheme
// nobody has decided on yet (permissions.ts, decision 'ask').
//
// Pure: the text, the buttons and which one allows. The native dialog lives in
// profiles.ts. The link itself is deliberately NOT an input: it can carry a login
// code (app://login?code=…), so only its scheme ever gets here.

export interface ExternalSchemeDialog {
  type: 'question' | 'info'
  message: string
  detail: string
  buttons: string[]
  /** Enter and Escape pick the same button: the page raised this dialog, not the
   * user, so a key typed for something else must never allow it. macOS cannot bind
   * both keys to one button by itself, see native/mira-activation/sheet-return.mm. */
  defaultId: number
  cancelId: number
  /** The button that allows the scheme, or null when there is nothing to allow. */
  allowId: number | null
}

/** The requesting site as shown to the user: the host only, never the path.
 * Null for a page without one (about:blank, a local file). */
export function siteOf(requestingUrl: string): string | null {
  try {
    const { origin } = new URL(requestingUrl)
    return origin === 'null' ? null : new URL(origin).host || null
  } catch {
    return null
  }
}

/** `appName` is what the OS answers for the scheme: '' when no app handles it. */
export function externalSchemeDialogFor(
  requestingUrl: string,
  scheme: string,
  appName: string
): ExternalSchemeDialog {
  const site = siteOf(requestingUrl) ?? 'A page'
  const name = appName.trim().replace(/\.app$/i, '')
  if (name === '') {
    return {
      type: 'info',
      message: `No app can open "${scheme}" links`,
      detail: `${site} tried to open a "${scheme}" link, but no app on this computer handles them.`,
      buttons: ['OK'],
      defaultId: 0,
      cancelId: 0,
      allowId: null
    }
  }
  return {
    type: 'question',
    message: `Allow "${scheme}" links to open ${name}?`,
    detail:
      `${site} wants to open ${name}. If you allow it, any site can open "${scheme}" links ` +
      'without asking, in every profile. You can undo this in Settings > Permissions.',
    // Refusing comes first: it is the button macOS focuses and draws as default.
    buttons: ["Don't allow", 'Always allow'],
    defaultId: 0,
    cancelId: 0,
    allowId: 1
  }
}
