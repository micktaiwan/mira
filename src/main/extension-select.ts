// Whether a tab selection asked for by the extensions library changes Mira's
// active tab — pure, Electron-free.
//
// The library calls our `selectTab` hook in two situations that must not be
// treated alike:
//
// - An extension asked for it (chrome.tabs.update({ active: true }),
//   chrome.tabs.create): a real request, followed.
// - A tab was just ADDED: the library declares every tab it starts observing
//   active (`observeTab` ends with `onActivated(tabId)`, whatever the window's
//   current active tab is). That is not a request from anyone. Followed, it made
//   every tab opened in the background the active tab for a few milliseconds:
//   layout() hid the page the user was on, the caller then selected it back, and
//   the page came back WITHOUT the keyboard (a hidden view gives up first
//   responder and nothing hands it back). Measured on a page with blur/focus
//   listeners: blur 3 ms after the background tab was added, no focus until the
//   user clicked. The paths that wake a tab without selecting it (reload of an
//   asleep tab, wake-all, keep-awake) had no select-back at all, so the woken tab
//   simply stayed selected.
//
// So the selection that arrives WHILE a tab is being added is ignored — whoever
// materializes a tab has already decided which tab is active — and so is a
// selection of the tab that is already active, which would only re-run the
// layout, the push and the focus stamp for nothing.

/** Should Mira select the tab the extensions library just asked for?
 *
 * `beingAdded`: the request arrived from inside the library's `addTab` for this
 * very tab. `tabId`: the Mira tab owning the webContents in the target window,
 * or null (a popup, a tab of another window). `activeId`: that window's active
 * tab. */
export function followsExtensionSelect(input: {
  beingAdded: boolean
  tabId: string | null
  activeId: string | null
}): boolean {
  if (input.beingAdded) return false
  if (!input.tabId) return false
  return input.tabId !== input.activeId
}

/** After a tab was added, does the library need to be told again which tab is
 * active? Only when the added tab is NOT the active one: the library now believes
 * it is, so chrome.tabs.query({ active: true }) would answer with a background
 * tab until the next real switch. When the added tab is the active one the caller
 * reports it itself, and without an active tab there is nothing to report. */
export function needsActiveTabResync(input: {
  addedTabId: string
  activeId: string | null
}): boolean {
  return input.activeId !== null && input.activeId !== input.addedTabId
}
