# Mira control socket

Mira is fully drivable from outside (the "tout pilotable" principle, see CLAUDE.md): a
unix-domain socket dispatches to the SAME command registry as the UI's IPC. This doc is
the API reference for that surface — what an agent or a shell needs to pilot Mira.

## The `mira` CLI (preferred over raw socket)

For shell/agent use, reach for **`bin/mira`** first — a thin client over this socket
that removes the hand-built JSON, the `nc` async-read trap, and the manual
list-tabs → filter → tabId dance:

```bash
bin/mira tabs                                # list tabs, * = active, z = asleep, ♪ = sound, + 3 age columns
bin/mira windows                             # list open windows, * = focused
eval "$(bin/mira use --url localhost:8000)"  # pin a tab → export MIRA_TAB=<uuid> (this shell only)
bin/mira exec "document.title"               # exec-js on the pinned/active tab
bin/mira press e                             # real keypress on the pinned/active tab (--mod meta,shift)
bin/mira reload                              # reload the pinned tab (server-side) or the active one
bin/mira console                             # captured page console (--level error, --limit 30, --since <seq>)
bin/mira call <command> --params '<json>'    # generic passthrough to any command below
bin/mira --version                           # this CLI's own version alone (also -v): no socket, exit 0
```

The last line is the one thing here that does not reach the socket: it reads the
checkout's `package.json`, so it answers with Mira down. The RUNNING app's version
is the `version` command below (`bin/mira version`).

Tab targeting is stateful via the environment (`--tab <id>` > `$MIRA_TAB` > active
tab); a stale `MIRA_TAB` fails loudly rather than silently hitting the active tab.
Pure logic + tests: `src/cli/mira-core.mjs`. The raw protocol below still underlies it.

## Protocol

- Path: `/tmp/mira.sock` (override with the `MIRA_SOCKET` env var). If the file is
  deleted while Mira runs (tmp cleaner, stray `rm`), a watchdog notices within ~5s
  and re-binds it — clients just retry; no restart needed.
- One JSON request per line; one JSON response per line.

```bash
printf '%s\n' '{"client":"my-script","command":"navigate","params":{"url":"example.com"}}' | nc -U /tmp/mira.sock
# {"ok":true,"url":"https://example.com"}
```

- Request: `{"client":"<who>","command":"<name>","params":{...}}` (`params` optional).
- **`client` is mandatory** on every command: a request without it is refused with
  `missing "client" field`. It names the caller (a script, an agent session) and is
  written next to the command in `<userData>/command.log` (`time | OK/FAIL | client |
  command [| error]`). `activation.log` adds the last socket command, its client and
  how long before, to every attempt to bring Mira to the front, so "who pulled Mira
  in front" is read from two files instead of guessed. `bin/mira` fills it by itself
  (`mira-cli session=<CLAUDE_CODE_SESSION_ID> cwd=<dir>`, prefixed by `$MIRA_CLIENT`
  when set). A `subscribe` request does not need it: a stream never acts on Mira. `cmd` is a
  tolerated alias for `command` (Kova's socket uses `cmd`, so requests copy-paste
  across both); `command` stays the canonical form and wins if both are present.
- Response: `{"ok":true, ...result}` or `{"ok":false,"error":"..."}`.
- **Discovery**: `{"client":"<who>","command":"list-commands"}` returns every command name the running
  build knows — always trust it over this doc if they disagree (this doc can lag).

## Who may use the socket

The socket file is `0600`: only processes of the user who runs Mira can open it. Any of them
can read every tab and cookie jar, except in a profile the user **closed to agents** (Settings >
Profiles, "Agents can use it" off; all profiles are open by default).

- A request that names a closed profile, or one of its windows or tabs, is refused with `this
  profile is closed to agents…`. So is one that names nothing while a closed profile is focused.
- Rows of a closed profile are left out of `list-windows`, `list-tab-memory`, `list-audio-history`
  and the like. `list-profiles` still lists it, with `closedToAgents: true`.
- The `focus` stream reports its tabs with an empty `url` and `title`.
- Commands that span every profile (`list-downloads`, `start-tracing`…) are refused while one is closed.

One gate judges every command (`src/main/agent-access.ts`), new ones included. It stops an agent
that goes through Mira, not a hostile program: that one can read Mira's files on disk.

## Foreground: a socket command never steals your screen

**No command reached over this socket (or over MCP) brings Mira to the foreground.**
`new-tab`, `navigate`, `open-url`, `open-profile`, `activate-tab`, `press-key`,
`detach-tab`, `move-tab-to-window` all do their work in place: tabs open, pages
load, windows are created — but the app never activates, so whatever the user is
typing in keeps the keyboard. The one exception is `focus-app`, whose entire job
is to come forward — so it is the only door left, and an agent must not walk
through it to make its own work easier: Mira sits open behind the user's editor
all day, and every raise cuts what they were typing. Call it only when they asked
for Mira in front. Same for relaunching the app (`open -a Mira`, any script
ending in `open`), which raises it just the same.

Not activating is not enough on its own: Electron's `showInactive()` keeps the
keyboard where it was but still orders a new window in ON TOP of every app. So a
window created by an external command (`open-profile` on a closed profile,
`detach-tab` into a fresh window) is ordered in directly BELOW the frontmost
window instead, through the native `orderWindowBelow` of `native/mira-spaces`;
the choice of that window is `belowAnchor` in `src/main/window-order.ts`. It falls
back to `showInactive()` when the addon is missing or there is no window to slip
under. A covered window stays fully drivable: measured 2026-09-26, a page edited
and captured with `screenshot` while another window covered it came out with the
edit, and `requestAnimationFrame` still fired.

A covered window (or a minimized one, or one on another Space) puts its pages to
sleep after 30 s without a command: no frame painted, timers slowed to one per
second, `document.visibilityState` reads `hidden`. Any command that reaches one
of its tabs (`exec-js`, `click`, `press-key`, `screenshot`, `navigate`, `reload`…)
wakes the window first, and the 30 s start again. A page playing sound never
sleeps. The rule lives in `src/main/covered-sleep.ts`.

The same commands issued from Mira's own UI (a click, Cmd+T, a menu item) behave
as they always did — the user is already looking at Mira there. The rule and its
one knob live in `src/main/foreground-policy.ts`; the origin is decided by which
context the transport builds (`contextForChrome` = ui, `contextForFocused` =
external, in `src/main/profiles.ts`).

This is the deliberate half of the story. The _involuntary_ half — Chromium
activating the app by itself when a background page reloads — is handled by the
native swizzle in `src/main/mac-activation.ts`.

Note the two different things `background:true` means on `new-tab` / `navigate`:
not foregrounding the APP is now automatic, while `background` additionally keeps
the window from switching onto the new tab. An external background tab is immediately
available to commands. Its sidebar row waits 500 ms so a short operation can finish
and close it without shifting the list. During that time `list-tabs` reports
`sidebarPending: true` on that tab. Selecting or revealing it shows the row immediately.

To diagnose unexpected movement, correlate `command.log` with the timestamped
`[mira-tab]` open/close events and `[mira-sidebar]` changes in
`<userData>/logs/main-*.log`. The latter give the window, row counts, first changed
index (zero-based), old and new tab ids there, and active id. They omit URLs and titles.

## Targeting: which window, which tab

Each request binds to the **focused Mira window** at the moment it runs (fallback: any
open window). With several windows open this is flaky for an external caller — so
commands that can take an explicit target id should be preferred:

- Tab ids are **UUIDs, globally unique across all windows, and stable across a restart**
  (persisted with the tab; only a file written before that, or a duplicate id in it, gets a
  fresh one). `exec-js`, `close-tab`, `discard-tab` and `set-tab-awake` resolve their
  `tabId` across every open window; you are not tied to the focused one.
- `list-tabs` defaults to the target (focused) window, but takes an optional
  `windowId` (from `list-windows`) to list ANY open window's strip — so every tab
  is discoverable without focusing each window first. An unknown id fails with
  `unknown window: <id>` rather than falling back to the focused window.
  A targeted response includes `tabTargeting: true` when `navigate` supports `tabId`.
  On older builds the CLI checks validation without a URL. An expected `FAIL` for
  an empty tab id in `command.log` comes from this compatibility check.
  `profileId` (from `list-profiles`) lists that profile's window instead: errors
  `profile not open: <id>`, or, for a profile with several windows, the list of
  their ids to pass as `windowId`. Any other key is refused (`unknown param`):
  `{"profile": …}` used to be dropped and listed the focused window.
- `navigate` takes the same optional `tabId`: with it, the url is loaded into THAT
  tab in whatever window it lives (and with `newTab`, the new tab opens beside it, so
  the target picks the window). Without it, the command still hits the active tab of
  the focused window — which is why an external caller should always pass one. An
  unknown id fails with `unknown tab: <id>`; nothing is ever loaded into a fallback
  tab. This closed a real accident: three tabs of a working window were silently
  overwritten by navigations aimed at another window's tab (2026-08-28).
- `focus-app` takes an optional `windowId` (from `list-windows`) naming WHICH window
  comes forward. Without it Mira raises its last-focused window, so with several open
  the app kept coming back on the same one whatever the caller meant.
- A tab can be **asleep** (in the strip but not loaded — lazy-load / discarded).
  Page-bound commands fail on it (`tab is asleep: <id>`); `reload` with `tabId` wakes it without raising the window (`select-tab` also wakes, but steals focus).
  `navigate {tabId}` is the exception: it points an asleep tab at the destination and
  wakes it there, so the tab performs the requested load and no other.

## One window per agent session: `session-window`

Several Claude Code sessions drive Mira at once, and with no explicit target
they all landed on the focused window's active tab: the user's own window, and the
same one for everybody. The CLI's `$MIRA_TAB` pin could not fix it, because
Claude Code runs every shell command in a fresh shell and the export is gone by
the next call.

So Mira keeps one window per agent session, per profile:

- `session-window {sessionId, pid?, profileId?}` returns
  `{windowId, tabId, created}`: the session's window in `profileId` (else its only
  one) and that window's active tab. It is created on first use, with a fresh home
  tab, ordered in BELOW the user's frontmost window (see Foreground above), and
  never written to the saved session, so a quit does not resurrect it.
  Without `profileId`, a new window opens in the only profile that has a window
  open (the default one when Mira has none); several open profiles and none named
  is refused, never guessed. A session that already has windows in several
  profiles must name one.
- `find-session-window {sessionId, profileId?}` is the read-only twin: it never
  opens a window. `{found: true, windowId, tabId}` or `{found: false}`; several
  windows and no `profileId` is refused like above. A separate command rather
  than a flag, so an older build answers `Unknown command` instead of opening one.
- `close-session-window {sessionId}` closes every window of the session
  (`{windowIds, closed}`); it never quits Mira.
- `pid` is the agent's process. Every 30 s while a session window exists, Mira
  closes the windows of sessions whose process has exited.

The `mira` CLI does this by itself: inside Claude Code (`CLAUDE_CODE_SESSION_ID`
set, `CLAUDE_PID` sent as `pid`) and with no `--tab`/`$MIRA_TAB`/`--window`, the tab
verbs (`exec`, `click`, `snap`, `type`, `select`, `wait`, `press`, `reload`, `shot`, `console`, `nav`, `open`,
`batch`, and `call` of a tab-bound command) aim at the session's window;
`--profile` picks its profile. `tabs` and `use` are left out on purpose: they are
how a session finds the pages the USER has open; `mira tabs --session` lists the
session's own window instead (through `find-session-window`, so it never opens
one). `mira done` closes the session's
windows. `MIRA_NO_SESSION_WINDOW=1` turns it off. Against a build without the
command, the CLI says so on stderr and falls back to the old targeting. Pure
logic: `src/main/session-windows.ts`, `sessionTarget` / `matchProfileId` in
`src/cli/mira-core.mjs`.

## Tab ages

Every tab in `list-tabs` carries three timestamps, epoch ms, so a caller can tell
what has been sitting there for weeks without being read — the input for closing
stale tabs. They are persisted with the session, so they survive a restart and a
tear-off into another window; a tab is the same tab, with the same age.

- `openedAt` — when the tab was opened. `null` only for a tab restored from a
  session file written before this existed.
- `lastActiveAt` — when the tab was last made active (a selection, or a neighbor
  inheriting focus when its neighbor closed). `null` when it was never focused: a
  tab opened in the background, or restored asleep and never opened since. A tab
  that has been active for hours keeps the stamp of the moment it took focus.
- `updatedAt` — when the PAGE last changed (navigation, title, favicon). Not
  touched by bookkeeping (pinning, moving between folders), so it measures the
  page and not the tab. `null` when nothing changed since it was opened.

`bin/mira tabs` renders the three as compact ages (`3d`, `4h`, `-` when null) in
that order, between the tab id and the title.

## Commands

`params` legend: `?` = optional. Commands with no params listed take none.

### Discovery & status

| Command           | Params | Effect / result                                                                                |
| ----------------- | ------ | ---------------------------------------------------------------------------------------------- |
| `list-commands`   | —      | `{commands: string[]}` — every command name, sorted                                            |
| `get-status`      | —      | memory usage + tab counts (total / loaded / asleep)                                            |
| `list-tab-memory` | —      | cross-profile: every loaded tab ranked by its renderer-process memory; `{entries, totalBytes}` |
| `list-heavy-tabs` | —      | samples every process footprint now (`top`, resident + compressed) and returns the tabs past the heavy threshold (1.5 GB, badged in the sidebar and toasted once when they cross), heaviest first: `{tabs: [{tabId, bytes, title, url}]}`. A minute timer runs the same pass |
| `list-audio-history` | —      | cross-profile: every open tab that has emitted sound, audible-now first then most recent first; `{entries:[{tabId, profileId, profileLabel, title, url, favicon, lastAudibleAt, audible}]}`. `lastAudibleAt` (epoch ms) is stamped on audio start and stop and persisted with the session |
| `whoami`          | —      | id of the profile owning the target window                                                     |
| `version`         | —      | `{version}` — the running app's version, no network                                            |
| `check-for-updates` | —    | ask GitHub for the latest release NOW: `{current, state}` with `state` one of `newer` (+ `version`), `up-to-date`, `failed` (+ `error`). Always answers, unlike the daily check, which stays silent unless there is a version it has not announced yet. Also shows the user the result: a native notification from the socket/MCP, a dialog on their window from the App menu (origin `ui`, `src/main/update-dialog.ts`). A repo with no release answers `failed: no release published yet` |

### Navigation (the active tab of the target window, or an explicit `tabId`)

| Command                               | Params                                    | Effect / result                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `navigate`                            | `url`, `tabId?`, `newTab?`, `background?` | load a (normalized) url; `newTab:true` opens a new tab, `background:true` (with `newTab`) loads it hidden without switching to it. `tabId` names the tab to load (any window) — with `newTab`, the tab the new one opens NEXT TO. An explicit `tabId` skips the same-url dedup (a named target is loaded, never swapped for a twin) and refuses an internal `chrome://` page rather than ignoring the target. Errors: `unknown tab: <id>` |
| `focus-address-bar`                   | —                                         | put keyboard focus on the address bar with its contents selected (Cmd+L, menu File → Open Location…). On the error page the bar holds the URL that FAILED, so Enter re-navigates to it. Also copies the active url + "Copied!" toast (`{copied}` when it did)                                                                                                                                                                                                                                                    |
| `back` / `forward`                    | —                                         | session-history step                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `reload` / `hard-reload`              | `tabId?`                                  | reload the named tab (any window), else the active one; `hard-reload` bypasses the HTTP cache. On Mira's error page it RETRIES the url whose load failed instead of re-rendering the error (that page is a data: URL, so a plain reload could never get off it) — the reply then carries `retried:true`. Errors: `unknown tab: <id>`                                                                                                      |
| `go-root-domain`                      | —                                         | load the active tab's site root — subdomain (www included), path, query and hash dropped, scheme and port kept (`transverse.labanquepostale.fr/xo_/…` → `https://labanquepostale.fr/`). `{url, unchanged}`; `unchanged:true` = already there, nothing loaded. Cmd+Shift+Up                                                                                                                                                                |
| `zoom-in` / `zoom-out` / `zoom-reset` | —                                         | active tab Chromium zoom (reflows the page)                                                                                                                                                                                                                                                                                                                                                                                               |

### Default-browser handoff (last-focused profile, NOT the caller's active tab)

Mirrors what macOS does when Mira is the default browser / `.html` handler: opens in a **new tab of the last-focused profile window** (creating the default profile if none is open), unlike `navigate` which loads into the active tab. In the packaged app these fire from the OS `open-url` / `open-file` events; the socket commands exist so the same path is drivable and testable (the OS never routes those events to `npm run dev`).

| Command     | Params               | Effect / result                                                                                                                     |
| ----------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `open-url`  | `url`, `profileId?`  | open a url in the last-focused profile, or in `profileId` when given (opens that profile if closed); result `{url, profileId?}`     |
| `open-file` | `path`, `profileId?` | open a local file (absolute path → `file://`) in the last-focused profile, or in `profileId` when given; result `{url, profileId?}` |

`profileId` makes targeting **deterministic** from the socket: the last-focused fallback relies on OS focus state, which a background-app socket caller can't control (`getFocusedWindow()` is null, so it drifts to the first open window). Pass `profileId` (from `list-profiles`) to hit a specific profile. An unknown or locked id → `{ok:false}`.

**Single-instance forwarding.** macOS only routes `open`/double-click/clicked-link to the packaged bundle, never to `npm run dev`. So on boot, if the packaged app was launched by an open AND a Mira already answers on this socket (typically the running dev instance, same `/tmp/mira.sock`), it forwards the queued url(s) here via `open-url` and quits before creating a window — the page opens in the running Mira, no second app. Client side: `src/main/single-instance.ts`; boot guard: `src/main/index.ts` `whenReady`.

### Magnifier (optical loupe, active tab of the target window)

Persistent cursor-anchored optical zoom — a composited CSS transform on the page
root, so the page does NOT reflow (unlike `zoom-in`). Normally driven by Cmd+scroll
(zoom) / scroll (pan); these commands expose the same actions. While magnified,
clicks are swallowed (they'd land wrong), so it is a "look only" mode.

The Cmd+scroll GESTURE is gated by an app setting (`magnifierEnabled`, off by
default — it fires too easily while scrolling with Cmd held), toggled from the
toolbar button beside the address bar or via `magnifier-set-enabled`. The gate
only affects the gesture entry: `magnifier-zoom` & co stay callable regardless.
Disabling snaps any magnified tab back to 100%.

| Command                 | Params                         | Effect / result                                                                              |
| ----------------------- | ------------------------------ | -------------------------------------------------------------------------------------------- |
| `magnifier-zoom`        | `deltaY`, `cursorX`, `cursorY` | zoom by a wheel delta, anchored on the cursor (surface CSS px); returns `{scale, magnified}` |
| `magnifier-pan`         | `deltaX`, `deltaY`             | pan the loupe (surface px); returns `{magnified}`                                            |
| `magnifier-reset`       | —                              | back to 100% (flashes a frame if it was zoomed)                                              |
| `magnifier-state`       | —                              | current `{scale, originX, originY, magnified, enabled}`                                      |
| `magnifier-set-enabled` | `enabled?` (bool)              | arm/disarm the Cmd+scroll gesture (omitted = toggle); persisted; returns `{enabled}`         |

### Find in page (active tab of the target window)

| Command                       | Params                          | Effect / result                                                                                                                                                                                          |
| ----------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `find-open`                   | —                               | show + focus the find bar in the window's chrome (Cmd+F). Fails when the active tab is not a web page                                                                                                    |
| `find-in-page`                | `text`, `forward?`, `findNext?` | start a search (`findNext:false`, default) or step it (`findNext:true`); highlights matches in the page. Match counts are pushed to the chrome (Chromium reports them asynchronously), not returned here |
| `find-next` / `find-previous` | —                               | step the remembered search (Cmd+G / Cmd+Shift+G); `{found:false}` when no search is active                                                                                                               |
| `find-stop`                   | `action?`                       | end the search; `action` is `clearSelection` (default), `keepSelection` or `activateSelection`                                                                                                           |

### Tabs

| Command                                  | Params                | Effect / result                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list-tabs`                              | `windowId?`, `profileId?` | `{tabs, activeId, panelCollapsed}` — tabs of the target window, with their UUID ids. Each tab carries `openedAt` / `lastActiveAt` / `updatedAt` (epoch ms, or null — see **Tab ages** below). With `windowId` (from `list-windows`), lists that window instead and echoes it back; with `profileId`, that profile's only window (echoed the same way); errors: `unknown window: <id>`, `profile not open: <id>`, `unknown param`                                                                                                                                                         |
| `new-tab`                                | `url?`, `background?` | open a tab (default: home). `background:true` keeps the active page and briefly defers the sidebar row. (A socket `new-tab` never foregrounds Mira either way — see **Foreground** above.)                                                                                                                                                                                                                                                    |
| `select-tab`                             | `id`                  | activate a tab **in the focused window only** (wakes it if asleep). To activate a tab in ANY window, use `activate-tab`.                                                                                                                                                                                                                                                                                                                                                  |
| `activate-tab`                           | `id` (or `tabId`)     | make a tab the VISIBLE/active tab in its own window, wherever it lives — the cross-window counterpart to `select-tab`. Does NOT raise the window or activate the app (see **Foreground** above); pair with `focus-app` if you really want Mira in front. Not needed before `press-key` / `click`: they reach a background tab without selecting it. `{windowId, id}`. Errors: `unknown tab`                                                                                                |
| `copy-active-url`                        | —                     | copy the active tab's url to the OS clipboard and flash a "Copied!" toast. Also what Cmd+L (`focus-address-bar`) fires. `{url}`. Errors: `no url to copy` (nothing active, or no url yet)                                                                                                                                                                                                                                                                                    |
| `copy-text` | `{text}` | copy `text` to the OS clipboard and flash a "Copied!" toast. Backs the page right-click "Copy Link Address". `{}`. Errors: `"text" must be a non-empty string` |
| `add-to-dictionary` | `{word}` | add `word` to the spellchecker's custom dictionary of the target window's profile (on macOS, to the system one too) and flash a toast. Backs the page right-click "Add to Dictionary". `{}`. Errors: `"word" must be a non-empty string`, `the word could not be saved to the dictionary` |
| `close-tab`                              | `id`                  | close a tab                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `close-active-tab`                       | `focus?`              | close the active tab (Cmd+W semantics, pinned tabs are guarded). `focus` picks the tab that inherits: `neighbor` (default, the strip neighbor) or `recent` (the last tab viewed, Cmd+Alt+Shift+W)                                                                                                                                                                                                                                                                         |
| `duplicate-active-tab`                   | —                     | duplicate the active web tab (Cmd+Shift+D): open a copy of its live url right under it and focus it. No-op on the Settings tab or when nothing is active                                                                                                                                                                                                                                                                                                                  |
| `discard-tab`                            | `id`                  | unload a tab's page, keep the tab (frees RAM)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `discard-active-tab`                     | —                     | same, for the active tab                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `wake-all-tabs`                          | —                     | re-open every tab that was awake (not asleep) at the previous quit; returns `woken` (Cmd+Shift+A)                                                                                                                                                                                                                                                                                                                                                                         |
| `sleep-all-tabs`                         | —                     | put every loaded tab to sleep except the pinned, keep-awake and active ones (File menu "Sleep All Except Pinned"); focus does not move. Returns `slept`                                                                                                                                                                                                                                                                                                                  |
| `auto-sleep`                             | `dryRun?`             | run the auto-sleep sweep now (it also runs by itself every 10 min while enabled): put to sleep every loaded tab unseen for the set delay (12 h by default), except the active, pinned, keep-awake and audible ones and a page holding text typed and not sent. `dryRun:true` only reports. Returns `slept` and `keptForText` (`{id,title,url}` each)                                                                                                                                                               |
| `get-auto-sleep`                         | —                     | the auto-sleep setting: `enabled`, `idleHours`, and the delays offered (`choices`, hours). Shown in Settings > Tabs                                                                                                                                                                                                                                                                                                                                                       |
| `set-auto-sleep`                         | `enabled?`, `idleHours?`| change and persist the auto-sleep setting; `idleHours` must be one of `choices`. Returns the resulting setting                                                                                                                                                                                                                                                                                                                                                            |
| `prev-tab` / `next-tab`                  | —                     | cycle the strip (Cmd+Up / Cmd+Down)                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `recent-tab-back` / `recent-tab-forward` | —                     | back / forward through recently-viewed tabs (focus history, not strip order), deduplicated, per window — Cmd+Shift+Left / Cmd+Shift+Right. Returns `{id}` of the tab landed on, or `id:null` at a history end                                                                                                                                                                                                                                                             |
| `pin-tab` / `unpin-tab`                  | `id`                  | pin state                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `set-tab-awake`                          | `id` (or `tabId`), `keepAwake` | keep a tab awake (never sleeps): woken in the background on restore, immune to discard. `keepAwake:false` clears it. Resolves the id across every open window. `keepAwake:true` also wakes a tab that is asleep — but to merely wake one, without pinning its lifecycle, `reload {tabId}` is the command (and what the `tab is asleep` error names) |
| `move-tab`                               | `id`, `toIndex`       | reorder the strip                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `group-duplicate-tabs`                   | —                     | tidy the strip: exact duplicates (normalized url) gathered under their first occurrence, then same-site tabs brought together — grouped by registrable domain, then by host. Pinned tabs and tabs inside a folder never move; nothing is opened, closed or focused. Returns `moved` (0 = already tidy)                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `detach-tab`                             | `id`, `x?`, `y?`      | tear a tab off into its own window of the SAME profile (keeps the live page — no reload). With screen coords `x`/`y` (both or neither): if they fall inside another same-profile window, the tab RE-ATTACHES there; otherwise a new window opens at the point. Without coords, always a new window. `{windowId, created}`. No-op (`created:false`) when it is the source window's only tab and there is nowhere else to land. The sidebar's drag-out gesture drives this. |
| `move-tab-to-window`                     | `id`, `windowId`      | move a tab into a specific existing window (same profile) — the deterministic counterpart to `detach-tab`. `{windowId}`. Errors: `unknown tab`, `unknown window`, cross-profile move                                                                                                                                                                                                                                                                                      |
| `set-window-fullscreen`                  | `fullScreen?`, `windowId?` | enter / leave native macOS fullscreen; omit `fullScreen` to toggle. Targets the context's window unless `windowId` (from `list-windows`) is given. `{windowId, fullScreen}` — the state it ENDED in. The way out of a window stuck fullscreen on its own Space |
| `set-window-maximized`                   | `maximized?`, `windowId?` | maximize (zoom) or restore the window; omit `maximized` to toggle. A fullscreen window is left alone (leave fullscreen first). `{windowId, maximized}` |
| `list-windows`                           | —                     | `{windows}` — every open window: `{windowId, profileId, tabCount, bounds, focused, fullScreen, maximized}`. `fullScreen`/`maximized` are the geometry MODE (a window merely sized to the display is neither). A profile can have several windows (a tear-off)                                                                                                                                                                                                                                                                                                                                      |
| `close-window`                           | `windowId?`           | close ONE window. Without `windowId`, the window the user means: the focused one, else the last that held focus — never an arbitrary one. `{windowId, closed}`. From the socket it is tagged script-closing, so it never quits Mira even as the last window (use `quit` for that); the same command from the Cmd+Shift+W menu item is a user close and does quit, through the confirmation. Errors: `unknown window: <id>`, `no target window`                            |
| `reopen-closed-tab`                      | —                     | restore the most recently closed tab                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `toggle-tabs-panel`                      | `collapsed?`          | collapse/expand the tab sidebar                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `toggle-zen`                             | `hidden?`             | zen (focus) mode: hide/show the toolbar, status bar, and both side panels at once. `hidden` omitted flips it; a boolean forces it. Exiting restores the panels to their pre-zen state. Cmd+Shift+H.                                                                                                                                                                                                                                                                       |
| `move-tab-to-top` | `id?` | send a tab (default: the active one) to the head of its own group in the strip: the pinned grid, its folder, or the loose tabs. It never changes group and focus does not move. `{id, moved, toIndex}`; `moved:false` = already first. Errors: `no active tab`, `unknown tab: <id>`. Cmd+Alt+Up. |
| `file-tab-into-folder` | `id?`, `title?`, `edit?` | file a tab (default: the active one) into the folder drawn right above it in the sidebar. Only the first loose tab has one (the last folder): it joins it as its last member, and a collapsed folder is expanded. Any other loose tab gets a new folder named `title` (default `New folder`); `edit:true` opens its name field, focused (the keyboard flow — off by default so a script never steals the keyboard). A pinned tab or a tab already in a folder stays put. `{id, filed, folderId}`, `filed` = `joined` / `created` / `none`. Errors: `no active tab`, `unknown tab: <id>`. Ctrl+Cmd+Right. |
| `reveal-tab` | `id?` | show where a tab (default: the active one) sits in the sidebar: shows the sidebar if hidden, expands its collapsed folder, then the chrome scrolls to its row and flashes it. `{tabId, showPanel, expandFolderId}`. Errors: `no active tab`, `unknown tab: <id>`. Cmd+Shift+E. |

### Page introspection (devtools domain)

| Command           | Params                                    | Effect / result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exec-js`         | `code`, `tabId?`                          | run JS in a tab's page world, return its JSON-serializable value. With `tabId` (from `list-tabs`), targets **any tab in any window**; without, the active tab. Errors: `unknown tab: <id>`, `tab is asleep: <id>`, `not a web page (Settings tab)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `press-key`       | `key`, `tabId?`, `modifiers?`             | send a REAL keypress (CDP `Input.dispatchKeyEvent`, `isTrusted:true`) to a tab — for keyboard-driven web apps (archive with `e`, `j`/`k`, `Escape`) that ignore synthetic DOM events. `key` is a `KeyboardEvent.key` name (`e`, `Enter`, `ArrowDown`, ` `); `modifiers` ⊆ `alt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | ctrl    | meta     | shift`. The tab is **made the visible tab of its window first** (and its window put back on screen if minimized/covered, still without activating the app) so a hidden tab does not silently drop the key. Result `{key}`. Errors: `unknown tab`, `tab could not be made visible for input (Mira may be hidden — \`focus-app\` first)`. Mira's **own menu never sees the key**: its shortcuts are ignored for the dispatch, so an unconsumed `Cmd+<key>` goes to the page instead of opening the About panel (the pre-fix behaviour), and `press-key` cannot drive Mira's Cmd+T / Cmd+L either. |
| `click`           | one of `selector` / `text` / `x`+`y` / `ref` (from `snapshot`), plus `tabId?`, `nth?`, `scroll?`, `timeoutMs?`, `modifiers?` | a REAL mouse click (CDP `Input.dispatchMouseEvent`: move, press, release), the counterpart of `press-key` for the pointer. After the dispatch the page is asked whether it received the event: `input was dropped: …` when it did not (a fully covered session window; `press-key` and `type-text` are checked the same way). A `selector` or `text` target is resolved INSIDE the page to the centre of its box; `x`/`y` are raw viewport coordinates. `text` keeps the DEEPEST element carrying it (every ancestor up to `<body>` contains the words). `nth` (1-based) picks among several visible matches; A target that is not there yet is waited for (`timeoutMs`, 2000 by default, 0 to 20000), and one that is off screen or covered is scrolled to; `scroll:true` centres it in every case. A `text` found in no visible text falls back to the one element whose `aria-label` or `title` is exactly that. Open shadow roots are searched. Same visibility guard as `press-key`. Result `{x, y, target}`. Errors: `no match`, `found N match(es), none visible`, `asked for match N of M`, `the target is outside the viewport …`, `the target is covered by <tag> at that point` (both `, even after scrolling to it`), `unknown tab`, `tab could not be made visible for input` |
| `hover`           | same targets as `click`                   | move the pointer over a target and leave it there (CDP `mouseMoved`): hover menus, tooltips. `{x, y, target}` |
| `drag`            | `from`, `to`, `tabId?`, `frame?`, `modifiers?` | press on `from`, move in small steps, release on `to`. Each end is a `click` target (`{selector}`, `{text}`, `{ref}`, `{x,y}`); both must fit on one screen. An HTML5 `draggable` is intercepted (`Input.setInterceptDrags`) and dropped through CDP. `{from, to, native}`, `native` true for an HTML5 drag |
| `scroll`          | `direction?` (`up`, `down`, `left`, `right`, `top`, `bottom`), `amount?` px, a `click` target?, `tabId?`, `frame?` | scroll the page, or the biggest pane that scrolls when the window does not. With a target and a direction: the box around that target. With a target alone: bring it into view. Default step: 80 % of the box. In-page, so it works on a page that takes no input. `{moved:{x,y}, box, y, height, atTop, atBottom}` |
| `snapshot`        | `tabId?`                                  | the page as an indexed table of what it lets you do, for driving it by ref instead of by selector or screenshot. Result `{url, title, viewport, scroll, text, elements, omitted}`: `text` is the viewport's visible text (≤ 6000 chars), each element is `{ref, role, label, value, checked?, selected?, expanded?, ops, options?}` where `ops` ⊆ `click | type | select` and `options` lists a native dropdown's other choices. Password, file and hidden inputs are never listed; past 250 actions the rest is counted in `omitted`. A `ref` is the element's own identity (the same node keeps it across snapshots). The reader is `src/main/page-snapshot/jev-snapshot.js`, vendored from browser-use/jev-ultrafast (MIT) and patched to read open shadow roots. Errors: `the page is navigating; try again`, plus exec-js's |
| `type-text`       | `ref` or `focused:true`, `text`, `tabId?` | replace the text of a field from the last `snapshot`: a real CDP click on it, select-all, then CDP `Input.insertText` (frameworks see real input events). Same visibility guard as `click`. `{ref, target}`. With `focused:true` instead of `ref`: no click, select-all + insert into whatever element has focus, cross-origin iframes included (CDP input goes to the focused frame, which `snapshot` cannot see); click the field first. `{focused:true, target}`. Errors: see **By-ref actions** below |
| `select-option`   | `ref`, one of `value` / `label`, `tabId?` | pick an option of a native `<select>` from the last `snapshot` (in-page: a native dropdown's OS popup cannot be clicked), firing `input` + `change`. `{ref, value, label, target}` |
| `wait-for`        | one of `selector` / `text` / `url` / `host`, plus `tabId?`, `gone?`, `timeoutMs?` | block until the condition holds in the page, so a script never has to `sleep`. `selector` also requires a non-zero box (an element mid-animation is not there yet), `text` matches rendered `innerText`, `url` a substring of `location.href` (query string included, so a login page that carries its return address matches it), `host` the page's hostname or a subdomain of it; `gone:true` waits for the condition to STOP holding. `timeoutMs` defaults to 5000, capped at 300000. Polled in-page every 100 ms as many short evaluations, never one long await (exec-js is capped at 5 s). Result `{waitedMs, condition}` — the time it really took, not the budget. Errors: `timed out after <n>ms waiting for <condition>`, `unknown tab: <id>`, `no active web page` |
| `get-console`     | `tabId?`, `level?`, `limit?`, `sinceSeq?` | read a tab's captured web-page console (`messages[]`). Tails console.\* calls AND browser-emitted lines (failed loads/403, CORS, CSP, uncaught exceptions) into a per-tab ring buffer — the thing you'd otherwise need DevTools open to see. Covers the page AND its cross-origin iframes and workers (CDP auto-attach), so what a payment or login widget logs from inside its own frame is captured too — read `url` to tell which frame a line came from. `level` floors severity (`verbose` \| `info` \| `warning` \| `error`), `limit` caps to the most recent N, `sinceSeq` returns only entries newer than a seq (polling). Without `tabId`, the active tab. Survives a discard (asleep tab keeps its history); dropped on real close. Each entry: `{ seq, level, message, source, url?, lineNumber? }` where `source` ∈ `console | network | security | exception                                                                                                                                                                                                                                                                                                                              | other`. Errors: `unknown tab: <id>`, `no active web page` |
| `list-frames`     | `tabId?`                                  | every frame of the tab, cross-origin (out-of-process) ones included, depth-first: `{frames:[{index, frameId, parentId, url, name, depth, sessionId, ownTarget}]}`, `index` 0 = top document. The `index` (or a url substring / exact `name`) is the `frame` param below. CLI: `mira frames` |
| `upload-files`    | `files` (absolute paths), `tabId?`, `frame?`, then `selector?`+`nth?` OR `click` (`{selector}`/`{text}`/`{ref}`/`{x,y}`, `nth?`), `timeoutMs?` | put local files into an `<input type=file>` through CDP `DOM.setFileInputFiles` (Chromium reads the files; trusted `input`/`change`). With `click`: file-chooser interception on in every frame, a real click, the chooser it opens answered with the files — no native dialog. Result `{files, via: 'input'|'chooser', target, frame}`. Errors: `no such file`, `no element matches …`, `… not an <input type=file>`, `no file chooser opened within <n>ms after the click`, `the chooser takes one file` |
| `toggle-devtools` | —                                         | open/close the inspector on the active tab                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `inspect-cookies` | —                                         | open the inspector on the active tab (if needed, never closes it) and reveal the Cookies view of the Application panel; result `{ open }`. Errors: `no active web page`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

**`frame` param** (`exec-js`, `snapshot`, `click`, `hover`, `drag`, `scroll`, `type-text` with a `ref`, `select-option`, `wait-for`, `upload-files`): an index from `list-frames` or a non-empty substring of the frame url or name (an exact name wins) (several matches = refused with the candidates). The code runs in that frame's main world (an out-of-process frame through its own CDP session, a same-process one through its default execution context); a click target is resolved inside the frame and shifted by the holder iframes' content-box origins, and `x`/`y` are the frame's own viewport coordinates. Errors: `no frame #n (…)`, `no frame matches "…" (…)`, `N frames match "…", pass an index`, `frames are not tracked on this tab` (tab created before the build: reload it).

**By-ref actions** (`click {ref}`, `type-text`, `select-option`) follow jev-ultrafast's safety model: right before input, the page must still be the one the last `snapshot` described — same document, url, scroll, viewport, form values, and the target's own state plus the text of its surrounding form/row/dialog. Anything moved, and the action is refused with `the page changed since the snapshot: take a new one` rather than acting on whatever now sits there. Your own action moves the page too, so the loop is snapshot → act → snapshot. Other refusals: `no snapshot of this page (never taken, or the page navigated): run snapshot first`, `ref N is not in the last snapshot (...): run snapshot again and use its refs`, `ref N cannot be clicked | typed into | selected`, `ref N is disabled or hidden`, `ref N is read-only`, `ref N is outside the viewport`, `ref N is covered by <tag> at that point`, `ref N has no such option`. `scroll` and `nth` do not apply to a ref. The snapshot's guards live in the page (`window.__jevFast`), so a page script can see that object.

### Screenshots

| Command      | Params                         | Effect / result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------ | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `arm-freeze-probe` | `tabId?` | enable the CDP Debugger and Network domains on a tab that still answers, and record what it loads, so a later freeze can be named. Arming can itself cause a freeze (measured on a third-party obfuscated module), so compare with an unarmed run. Result `{armed, alreadyArmed}`. Errors: `Debugger.enable timed out after 1500ms` (the page is already frozen), plus exec-js's. CLI: `mira freeze --arm` |
| `freeze-probe` | `tabId?`, `samples?`, `terminate?` | whether the page answers and, when armed, which code holds its main thread: `Debugger.pause` interrupts the running script `samples` times (default 5, max 20). Result `{probe: {responsive, armed, samplesTaken, note?, stacks: [{count, frames: [{functionName, url, line, column}]}], snippet?, timeline: [{atMs, kind, url, detail?}], terminated?}}`. `terminate:true` also runs `Runtime.terminateExecution`, which frees the page without closing it. CLI: `mira freeze` |
| `list-picker-skips` | | the target profile's hosts where the camera picker's `getUserMedia` patch stays off. Result `{learned, ruledOut}`, filled by the freeze watchdog (`src/main/freeze-watchdog.ts`). Stored in that profile's folder (`media-picker-skip-hosts.json`), wiped by `forget-domain` and `clear-history` like the history |
| `forget-picker-skip` | `host` | give a host of the target profile its camera picker back. Result `{host}` |
| `screenshot` | `tabId?`, `path?`, `fullPage?` | capture a tab as a PNG **file**. Result `{path, width, height, bytes, fullPage, clamped?}`. Without `tabId`, the active tab (same resolution and errors as `exec-js`). `path` must be **absolute** and end in `.png` (no extension → `.png` appended; another extension is refused rather than writing PNG bytes under a name that lies); omitted, the file lands in `userData/screenshots/shot-<timestamp>.png`. `fullPage` captures the whole document instead of the viewport. Errors: `unknown tab: <id>`, `tab is asleep: <id>`, `not a web page (Settings tab)`, `"path" must be absolute`, `capture came back empty` |

From the CLI: `mira shot [path] [--full]` — the path is made absolute against **your** shell's
cwd before it is sent (`~` expanded too), because Mira's own working directory is wherever the app
was launched from. `mira shot` with no path prints where it wrote.

Why a file and not a data URL: a full-page capture runs to megabytes, and the socket answers with
one JSON line that every client reads whole. The in-memory path already exists for the AI pane
(`run-prompt --withScreenshot`), which feeds a vision model rather than a person.

The viewport path is Electron's `capturePage`. `fullPage` has to go through CDP
(`Page.captureScreenshot` with `captureBeyondViewport`), since `capturePage` can only ever return
what is composited. A debugger is attached only if none was — stealth attaches one to every content
view — and detached only if we attached it. Two honest limits: a page taller than Chromium's
maximum texture (16384 px) comes back cut off, and the result says `clamped: true` rather than
passing a partial image off as the whole page; and nothing forces lazy content to load, so a page
that renders on scroll is captured with its placeholders, exactly as the browser shows it.

`fullPage` is refused on a tab that was never shown (a `-b` tab, viewport 0x0): Chromium leaves such a
tab broken for good, its scroll no longer reaches the screen (`assertLaidOut`, `screenshot.ts`).

### Media (collect & download page media)

The media gallery (shortcut `Cmd+Alt+Shift+M`) collects every media on the page from **two sources**, merged with provenance: the live **DOM** (images, video/audio + sources, inline SVG, CSS backgrounds, canvas exported to PNG) and a **continuous per-tab network buffer** (every image / audio-video / font response that transited the wire, metadata only — no bodies held). Each item's `sources` lists `dom`, `network`, or both.

| Command                                      | Params                      | Effect / result                                                                                                                                                                                                                                                              |
| -------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collect-media`                              | `tabId?`                    | harvest the tab's media, merged + deduped. Result `{media: MediaItem[], count}`. `MediaItem = {url, kind, mime?, width?, height?, bytes?, alt?, sources[], tainted?, poster?, pageUrl?}`; `kind ∈ image                                                                      | video | audio | svg | canvas | font | other`. `poster`is a video thumbnail;`pageUrl`is a streamed video's permalink (for`download-video-url`). Errors: `unknown tab`, `tab is asleep`, `no active web page` |
| `analyze-page-audio` | `tabId?` | Manual, one-shot audio discovery. Returns `{media, count, unavailable}`. Verifies current audio blobs (32 MB total read budget, up to 20 DOM sources) and includes known network audio. Readable blobs carry `audioDownloadable: true` and `audioTabId`. Does not save files, start playback or install capture hooks. MediaSource/expired/oversized blobs remain unavailable. |
| `download-page-audio` | `url`, `tabId?` | Explicitly save a verified blob audio source from its original tab to Downloads. Returns `{saved: 1}`. Revalidates that the audio element still uses this URL; errors if changed, expired, unreadable or over 32 MB. Use the analysis item's `audioTabId`. |
| `download-media`                             | `url` \| `urls[]`, `tabId?` | download to the Downloads folder via the tab's session (authenticated media keep the page's cookies); `data:` URLs (canvas/SVG) written directly. Result `{saved, failed[]}`                                                                                                 |
| `download-video-url`                         | `url`                       | download a streamed video (MSE/HLS/blob — X, YouTube…) as a real file via yt-dlp. `url` is the precise per-video permalink (from `collect-media`'s `pageUrl`), never the tab URL. Runs in the background. Result `{file}`; errors when yt-dlp is missing or extraction fails |
| `get-media-stats`                            | —                           | the target window's capture footprint plus in-flight yt-dlp downloads: `{count, bytes, text, downloads, downloadingSince}` (`text` = formatted RAM of the metadata buffer)                                                                                                   |
| `toggle-media-gallery`                       | `open?`                     | show/hide the fullscreen gallery overlay (hides the web view like the palette); result `{open}`                                                                                                                                                                              |
| `open-media-gallery` / `close-media-gallery` | —                           | force the overlay open / closed                                                                                                                                                                                                                                              |

### Downloads (browser file downloads)

Every file a page triggers is saved straight to `~/Downloads` (no OS save dialog — a colliding name gets a ` (n)` suffix) and tracked here, distinct from the media-gallery grabs above. The status bar shows progress and flashes a toast on completion; `mira:downloads-changed` is pushed to the chrome on every change.

| Command              | Params | Effect / result                                                                                                                                                                                                                 |
| -------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list-downloads`     | —      | every tracked download, newest first: `{downloads: DownloadRecord[], count}`. `DownloadRecord = {id, url, filename, savePath, state, receivedBytes, totalBytes, paused, startedAt, updatedAt, profileId}`; `state ∈ progressing | completed | cancelled | interrupted` |
| `cancel-download`    | `id`   | cancel a running download; error `no active download: <id>` when unknown/finished                                                                                                                                               |
| `open-download`      | `id`   | open a completed download with the OS default app; error when unknown, unfinished, or the file is gone                                                                                                                          |
| `reveal-download`    | `id`   | reveal the file in the OS file manager; error when unknown or the file is gone                                                                                                                                                  |
| `clear-downloads`    | —      | drop the finished downloads from the list (running ones stay); result `{cleared}`                                                                                                                                               |
| `get-download-stats` | —      | in-flight summary for the status bar: `{active, since, receivedBytes, totalBytes}` (`since` = epoch ms of the earliest running download, or null)                                                                               |

### Skills & AI pane

| Command                               | Params                      | Effect / result                                                |
| ------------------------------------- | --------------------------- | -------------------------------------------------------------- |
| `list-skills`                         | —                           | skills applicable to the active page                           |
| `run-skill`                           | `id`                        | extract page content, run the skill's engine, show in the pane |
| `run-prompt`                          | `prompt`, `withScreenshot?` | one chat turn against the page (pane thread)                   |
| `get-skill-pane` / `close-skill-pane` | —                           | pane state / hide (keeps content)                              |
| `toggle-skill-pane`                   | `open?`                     | show/hide the pane                                             |
| `clear-chat` / `copy-chat`            | —                           | reset / copy the pane thread                                   |
| `set-chat-options`                    | `model?`, `loadMcp?`        | per-chat LLM options                                           |
| `set-terminal-rect`                   | `rect`                      | chrome-internal: `{x,y,width,height}` of the terminal view, or `null` |
| `end-terminal-session`                | —                           | end the embedded terminal's claude session (Cmd+W when the terminal has the keyboard); pane closes |

**Terminal mode.** When Mira was built with Kova's terminal library (`native/mira-kova`, built only
if `libkova.a` exists on the build machine) and the AI engine is `claude-cli`, the pane hosts a real
Kova terminal running an interactive `claude` instead of the chat (`src/main/kova-pane.ts`). Then
`run-skill` and `run-prompt` hand their text to that session and return `sink: "terminal"` (plus
`skill` and `name` for `run-skill`). The text is flattened to one line, every control character
replaced by a space; on a first open it is claude's first message (prefixed with `Prompt: ` when it starts with `-`,
`/`, `!` or `#`), into a running session it is pasted, not
submitted (the user presses Enter). Claude reads the page itself with the `mira` CLI
(`MIRA_NO_SESSION_WINDOW=1` in its env). While a terminal lives, the session also shows up on Kova's
socket protocol at `/tmp/kova-<Mira pid>.sock`. Without the library, nothing changes.

### Bookmarks

| Command           | Params                        | Effect / result                  |
| ----------------- | ----------------------------- | -------------------------------- |
| `list-bookmarks`  | —                             | the whole bookmark tree          |
| `add-bookmark`    | `url?`, `title?`, `parentId?` | default: bookmark the active tab |
| `add-folder`      | `title`, `parentId?`          | create a folder                  |
| `open-bookmark`   | `id`                          | navigate to a bookmark           |
| `rename-bookmark` | `id`, `title`                 | rename a node                    |
| `move-bookmark`   | `id`, `parentId?`, `index?`   | reparent/reorder                 |
| `remove-bookmark` | `id`                          | delete a node                    |

### History

| Command          | Params            | Effect / result    |
| ---------------- | ----------------- | ------------------ |
| `list-history`   | `limit?`          | most recent visits |
| `search-history` | `query`, `limit?` | fuzzy search       |
| `clear-history`  | —                 | wipe it            |

The active tab's own Back / Forward stack (not the profile history above):

| Command                 | Params                           | Effect / result                                        |
| ----------------------- | -------------------------------- | ------------------------------------------------------ |
| `list-nav-history`      | —                                | `{entries: [{url, title}], activeIndex}`, active tab   |
| `go-to-history-index`   | `index`                          | jump the active tab to that entry                      |
| `show-nav-history-menu` | `direction` (`back` \| `forward`) | pop the native list (toolbar long press / right-click) |

### Profiles & windows

| Command                | Params          | Effect / result                                                                                                                                                                                                                                                                  |
| ---------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list-profiles`        | —               | profiles + which are open + focused id + each profile's `origin` (`user` \| `automation`) and, when set, its `terminalCwd` and `proxy`, or `proxyInvalid` (the raw value of a stored proxy Mira cannot honor: that profile is blocked, see **Per-profile proxy**)                                                                                                                                                                                                                                           |
| `open-profile`         | `id`            | open a profile window (creating it if closed, shown without activating the app), and make it the target of later commands. Over the socket it does not focus it — see **Foreground** above                                                                                       |
| `close-profile`        | `id`            | close a profile's window(s). Never quits the app, even when it is the last open profile (a user close via Cmd+Shift+W does quit — to quit from a script use `quit`). `closed:false` if it was not open                                                                           |
| `create-profile`       | `label?`        | new profile. Created over the socket/MCP it is tagged `origin: automation` — and that is the ONLY kind `delete-profile` may remove from here                                                                                                                                                                                                                                                                      |
| `rename-profile`       | `id`, `label`   | rename                                                                                                                                                                                                                                                                           |
| `delete-profile`       | `id`            | delete a profile FOR GOOD: its saved tabs, cookies/storage partition, history, favorites and (if encrypted) its vault. Irreversible. **Over the socket/MCP it only accepts a profile automation created** (`origin: automation`); a profile made by hand is deleted by the user, in Settings. Errors: `unknown profile: <id>`, `the default profile cannot be deleted`, `profile <id> was not created by automation: delete it from Settings`, `close the profile window before deleting it` |
| `set-profile-theme`    | `id`, `themeId` | assign a chrome theme to a profile (see Themes below), or null/'' to clear (→ default theme)                                                                                                                                                                                     |
| `set-profile-terminal-cwd` | `id`, `cwd` | the folder the profile's side terminal (the Kova pane running claude) starts in: absolute or `~/…`, must exist now; null/'' clears (→ home folder). Applies to the next pane opened; a folder deleted later falls back to home. Returns `{ok, id, terminalCwd}` (`null` once cleared); `cwd` is required. A running pane keeps its folder until claude exits or the window closes (hiding the pane does not end it). Errors: `missing "cwd"`, `unknown profile: <id>`, `not an absolute folder: <x>`, `no such folder: <path>` |
| `set-profile-proxy`    | `id`, `proxy`   | send ONE profile's traffic through a proxy (see **Per-profile proxy** below): `socks5://`, `http://` or `https://` + `host:port`, nothing else (no socks4, no list, no `DIRECT`, no auth); null/'' clears it (the session is set to mode `direct`) and lifts a `proxyInvalid` block. With a live session it is applied FIRST and saved only once Chromium confirmed it (pooled connections closed); on failure nothing is saved and the previous setting is put back. Returns `{ok, id, proxy}` (`null` once cleared); `proxy` is required. Errors: `missing "id"`, `missing "proxy"`, `"proxy" must be a string or null`, `unknown profile: <id>`, `the default profile cannot use a proxy: create a separate profile for it`, `invalid proxy: <x> (expected socks5\|http\|https://host:port)`, `setProxy failed, nothing saved: <reason>` |
| `get-profile-proxy`    | `id`, `url?`    | MEASURE a profile's live session: `{ok, id, proxy, proxyInvalid, applied, blocked, url, resolved, webrtcPolicies}`. `applied` is what Mira CONFIRMED on the session (setProxy resolved): the proxy rule, the black hole `socks5://127.0.0.1:1`, `direct`, or `none` (never configured, or unknown after a failure); `blocked` is the reason the load gate refuses `url` in that profile right now, or null. `resolved` is Chromium's own answer (`session.resolveProxy`) for `url` (default `https://www.linkedin.com`), e.g. `SOCKS5 127.0.0.1:1080` or `DIRECT`; `webrtcPolicies` holds the WebRTC IP policy of each live webContents of the profile (`disable_non_proxied_udp` when proxied, `[]` when no page is open). Errors: `missing "id"`, `"url" must be a string`, `"url" must be an http(s) or ws(s) URL: <x>`, `unknown profile: <id>`, `profile <id> is locked: unlock it to measure its session` |
| `set-profile-agent-access` | `id`, `allowed` | open or close a profile to socket callers (see **Who may use the socket**). **Refused over the socket**: only the user changes it, in Settings > Profiles |
| `set-profile-color`    | `id`, `color`   | legacy tint: `#rrggbb` hex, or null/'' to clear. Superseded by themes; kept for back-compat                                                                                                                                                                                      |
| `focus-app`            | `windowId?`     | bring Mira to the foreground. **The only command that does** — every other one leaves the user's foreground app alone (see **Foreground** above). `windowId` (from `list-windows`) picks WHICH window comes up; without it, the last-focused one. Errors: `unknown window: <id>` |
| `quit`                 | —               | quit Mira entirely (graceful: flushes sessions, re-locks any unlocked vault). Skips the Cmd+Q confirmation dialog — no modal, it just quits. The only explicit programmatic exit — `close-profile` never quits, and a user closing the last window does                          |
| `list-spaces`          | —               | macOS virtual desktops per display, in Mission Control order, plus where the target window sits (`window: {displayId, spaceIndex}`, null when unknown). `displays: []` = no Spaces support (non-mac / addon not built)                                                           |
| `move-window-to-space` | `spaceIndex`, `windowId?` | move the window (`windowId`, else the target window) onto that desktop (0-based index on its display). `moved:false` = was already there. Persisted: the window reopens on that desktop next launch                                                                                                            |

### Per-profile proxy

One profile can exit the internet through a proxy (typically an SSH SOCKS tunnel to a VPS:
`ssh -N -D 127.0.0.1:1080 vps`, then `socks5://127.0.0.1:1080`) while every other profile keeps
its direct connection. Proxy settings are per Electron session and every profile owns its own
session (`persist:mira-<id>`), so the setting reaches that profile only. The **default profile
cannot be proxied**: it runs on Electron's default session, which Mira never reconfigures — put
the account that needs the proxy in a separate profile.

```
mira proxy --profile <p> socks5://127.0.0.1:1080   # set (p = label piece or id prefix)
mira proxy --profile <p>                           # read back: setting, resolveProxy, WebRTC policy
mira proxy --profile <p> --url https://example.com # resolve another URL
mira proxy --profile <p> --clear                   # back to direct
```

Also in Settings > Profiles (a "Proxy" field on every profile but the default one).

What Mira does with it (`src/main/profile-proxy.ts`: the pure `ProxyController`, used by the
ProfileManager in `profiles.ts`):

- `session.setProxy({ proxyRules: <proxy>, proxyBypassRules: '<-loopback>' })` on the profile's
  session, then `closeAllConnections()` so no socket opened under the previous setting is reused.
  The proxy is the only rule: no `DIRECT` fallback. `<-loopback>` removes Chromium's implicit
  loopback bypass, so even `localhost` / `127.0.0.1` requests of that profile go through the proxy.
- When: at startup, BEFORE the command socket listens and before any window opens (`index.ts`
  awaits `applyStartupProxies()`), so no `open-url` can race it; in the window-creation path; when
  an encrypted profile is unlocked (fresh session); on every change. Clearing sets the session to
  mode `direct`. A profile that never had a proxy is not touched at all (Electron's default).
- **Fail closed, two layers.**
  1. *Load gate* (`ProxyController.gate`): a profile with a stored proxy loads no web page until
     THAT proxy is confirmed on its session (setProxy resolved). It is checked in `materializeTab`
     — the one place every tab is born: restore, new tab, Cmd+T, `open-url`, bookmarks, extension
     `createTab`, session windows, waking a tab — and in `navigate` / `reload` (which then fail with
     the reason). A refused tab shows a local explanation page (a `data:` URL, no network). A window
     whose profile is blocked loads no extension and restores no tab (its saved tabs stay saved).
     Mira's own pages (`data:`, `about:`, `mira:`) are always allowed.
  2. *Black hole*: if setProxy fails for a stored proxy, the session is set to
     `socks5://127.0.0.1:1` (a loopback port nothing listens on), so Chromium itself refuses every
     request of that session, whatever started it (history step, extension worker, popup).
  3. *Hard block*: if even the black hole cannot be applied, the profile is hard-blocked: the gate
     keeps refusing, every live page of that session is replaced by the explanation page (each tab
     keeps its URL), and the main log says `[proxy] HARD BLOCK`.
- **A stored value Mira cannot honor** (malformed in `profiles.json`, or any proxy on the default
  profile) never degrades to direct: it becomes `proxyInvalid` (raw value kept) and the gate blocks
  the profile. A non-default profile's session is also black-holed; the default profile has no
  session of its own that Mira may reconfigure, so it is blocked by the gate only. `list-profiles`
  and `get-profile-proxy` show it; `set-profile-proxy` with a valid value or null lifts it.
- **A refused load keeps its URL**: the tab keeps the URL it was asked to load (the explanation page
  names it and carries it, so a history step back to it keeps it too; it is what the session saves),
  and Reload retries it through the gate. A refused `navigate` on an asleep tab leaves its stored URL
  untouched.
- **A change is truthful**: applied first, saved only on success (see `set-profile-proxy`).
- WebRTC: every webContents of a proxied (or black-holed) session — tabs, popups, extension pages:
  hooked on `web-contents-created`, re-applied to live ones on change — gets
  `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')`, so WebRTC cannot gather candidates that
  expose the home IP. Read it back in `get-profile-proxy`'s `webrtcPolicies`.

**What runs OUTSIDE the profile's session**, and how each is kept off the home IP:

- *The chrome UI* (tab strip, Settings tab-memory and audio lists, media gallery) runs in Mira's own
  session `persist:mira-chrome`, never proxied. A proxied profile never hands it a remote URL to
  load: favicons are fetched through the profile's own session (its proxy, behind the gate) and
  passed as `data:` URLs, or dropped (`chromeSafeImageUrl`); the media gallery shows an icon (or a
  captured `data:` frame) instead of loading the media URL; the theme's wallpaper is not handed to
  the chrome of a proxied profile (its colors are). Downloads keep the URL and use the tab's
  session. The chrome's CSP (`src/renderer/index.html`) still allows `img-src https: http:`: the
  unproxied profiles' remote favicons need it, so it is not the guard — the main process is.
- *The Chrome Web Store* (electron-chrome-web-store) downloads CRXs, install icons and update
  manifests with the main-process `fetch`, outside any session proxy. So, all decided at call time
  (a profile proxied mid-session is covered from then on):
  - **the install entry**: `index.ts` wraps `ipcMain.handle` before the library registers its
    handlers (`proxy-wiring.ts` `guardWebStoreIpc`); its install channels (`beginInstall`,
    `completeInstall`, `install`) answer `blocked_by_policy` for a sender whose profile is proxied,
    without running the library handler, so no icon or CRX is fetched;
  - **updates**: the library's own updater is off for every profile; Mira runs its own (same
    cadence: app activation, every 5 h, at most every 3 h), which skips proxied profiles at every
    tick; `install-extension` / `update-extensions` refuse a proxied profile;
  - **the pages** (defense in depth, `chromewebstore.google.com` and the old
    `chrome.google.com/webstore`): the load gate refuses them, every webContents refuses page-started
    navigations to them (`will-navigate`, `will-redirect`, `will-frame-navigate`; a main-frame one
    that started anyway is stopped and replaced), a tab's `window.open` to them is denied, and an
    open one is replaced when a proxy is set.
  The empty allowlist given at the library's setup to a profile already proxied then is kept, but it
  is fixed for the session's life and is not what covers a profile proxied later.
- *yt-dlp* (video downloads) is a separate process: for a proxied profile it gets
  `--proxy <proxy>`, with `socks5://` rewritten to `socks5h://` because plain socks5 makes yt-dlp
  resolve DNS locally (`yt_dlp/networking/_helper.py` `make_socks_proxy_opts`: `socks5` → `rdns =
  False`, `socks5h` → `rdns = True`, read in yt-dlp 2026.01.29). yt-dlp hands HLS and live streams
  to ffmpeg, which does not support SOCKS (yt-dlp only warns, `yt_dlp/downloader/external.py`
  `FFmpegFD`) and would connect directly; so a proxied download also gets `--downloader native`
  (HLS/DASH fetched by yt-dlp itself, through the proxy), `--match-filters !is_live` (a live stream
  goes to ffmpeg even then: `yt_dlp/downloader/__init__.py` `_get_suitable_downloader`), a format
  filter `[protocol!*=rtmp][protocol!*=rtsp][protocol!*=mms]` (protocols only ffmpeg/rtmpdump
  fetch), and keeps its warnings (no `--no-warnings`). Checked offline with yt-dlp's own
  `parse_options` and format selector: the filter picks an `m3u8_native` format over an
  `rtmp_ffmpeg` one, and the match filter rejects `is_live`. Merging video and audio afterwards is
  ffmpeg on local files. A blocked profile does not run yt-dlp.

**When the proxy is down, pages fail; nothing falls back to the direct connection.** Replayable:

```
npm run probe:proxy     # electron scripts/proxy-probe/main.mjs: headless, localhost only, exits 0 when all checks pass
```

It runs in a throwaway userData dir (not Mira, not its profiles), hands `session.setProxy` exactly
Mira's config (`mode: 'fixed_servers'`, the proxy, `<-loopback>`), and uses
`--host-resolver-rules="MAP mira-probe.invalid 127.0.0.2, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"`: every
name fails locally except the probe name, which resolves LOCALLY to the marker IP 127.0.0.2 (an IP
literal, no network), so a local lookup shows up both in the session's NetLog and in what a SOCKS
server receives. Output on 2026-10-28 (ports vary):

```
electron 44.4.1 / chromium 152.0.7977.78
PASS  dead proxy: resolveProxy: "SOCKS5 127.0.0.1:62131"
PASS  dead proxy: local page: "ERR_PROXY_CONNECTION_FAILED"
PASS  dead proxy: https://www.linkedin.com/: "ERR_PROXY_CONNECTION_FAILED"
PASS  dead proxy: requests that reached the server directly: 0
PASS  black hole: local page: "ERR_PROXY_CONNECTION_FAILED"
PASS  black hole: requests that reached the server directly: 0
PASS  no <-loopback>: resolveProxy(loopback): "DIRECT"
PASS  no <-loopback>: local page loads: true
PASS  no <-loopback>: requests that reached the server directly: 1
PASS  other partition: "DIRECT"
PASS  default session: "DIRECT"
PASS  socks5: CONNECT seen by the proxy: [{"version":5,"atyp":3,"host":"mira-probe.invalid"}]
PASS  socks5: local lookups of the name on the connection path (NetLog): []
INFO  socks5: other lookups of the name: [{"by":"NETWORK_QUALITY_ESTIMATOR","tasks":[4,9]}]
PASS  socks4: proxy received the LOCALLY resolved IP: [{"version":4,"dstIp":"127.0.0.2"}]
PASS  socks4: local lookups of the name on the connection path (NetLog): true
INFO  socks4: connection-path lookups: [{"by":"SOCKET","tasks":[4,9,0]}]
PASS  after mode direct: resolveProxy: "DIRECT"
PASS  webrtc policy: "disable_non_proxied_udp"
ALL 17 CHECKS PASS
```

The "without `<-loopback>`" lines are why the bypass rule is there: without it Chromium sends
loopback requests directly even with a proxy set.

**DNS.** With `socks5://`, Chromium sends the **hostname** to the proxy, which resolves it: the fake
SOCKS5 server received a CONNECT with address type 3 (domain name) `mira-probe.invalid`, and the
session's NetLog shows **no** lookup of the name on the connection path. With `socks4://`, Chromium
resolves the name **locally** (SOCKS4, not 4a): the fake SOCKS4 server received the locally resolved
marker IP, and the NetLog shows the lookup (task sequence `[4,9,0]`). socks4 would leak every
lookup to the home resolver, so **Mira refuses it**; use socks5 (`ssh -D` speaks it). `http://` /
`https://` proxies get the hostname in the CONNECT request (not measured here).

**Open point, measured but not settled:** with socks5 the NetLog also shows ONE lookup of the page
host by Chromium's network quality estimator, after the request (`INFO` line above; seen on a
successful proxied load too, once per host). Its task sequence is `[4,9]`, without the `0` task
that the socks4 connection lookup has, which suggests a cache/hosts-only lookup; but the NetLog does
not name the tasks, and counting real DNS packets would need a resolver Mira's probe cannot run on
localhost without changing the system DNS configuration. Reading what tasks 4 and 9 are in
Chromium 152's `HostResolverManager` would settle it, but no Chromium source is on this machine and
the probe stays offline. So whether that lookup reaches the home resolver is not proven either way.

Not covered: the WebRTC guard was checked by API round-trip only (`getWebRTCIPHandlingPolicy`
returns the policy), not by gathering ICE candidates — that would have sent mDNS/STUN traffic
beyond localhost.

### Themes (chrome appearance)

A theme paints a profile's chrome (toolbar, sidebar, palette, new-tab/error pages). A theme is just a few colors, from which the whole palette is derived: `background`, `text`, optional `accent` (all `#rgb`/`#rrggbb`) and an optional `wallpaper` (an http(s) image URL painted behind the chrome). Built-in themes (`midnight`, `slate`, `paper`, `sepia`) are always present and cannot be edited/deleted; custom themes are persisted to `userData/themes.json`. Assign one to a profile with `set-profile-theme` (above).

| Command        | Params                                                     | Effect / result                                                               |
| -------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `list-themes`  | —                                                          | every theme (built-ins first, then custom): `{themes:[…]}`                    |
| `create-theme` | `name`, `background`, `text`, `accent?`, `wallpaper?`      | create a custom theme; returns `{theme}`. Id is derived from the name         |
| `update-theme` | `id`, `name?`/`background?`/`text?`/`accent?`/`wallpaper?` | patch a custom theme (accent/wallpaper `null` clears). Built-ins refuse       |
| `delete-theme` | `id`                                                       | delete a custom theme (built-ins refuse). Profiles on it fall back to default |

Example: `mira call create-theme --params '{"name":"Ocean","background":"#0d1b2a","text":"#f0e6d2","accent":"#39a0ed"}'` then `mira call set-profile-theme --params '{"id":"<profile>","themeId":"ocean"}'`.

### Vault (encrypted profiles)

A profile marked `encrypted` keeps its data (browsing trails + session partition) in an AES-256 sparsebundle at rest. Unlocking mounts it and copies the data back to the normal userData locations; locking re-encrypts and wipes the plaintext.

| Command           | Params           | Effect / result                                                                                                                                                                               |
| ----------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `encrypt-profile` | `id`, `password` | turn a profile into an encrypted one (creates its vault, moves data in, wipes plaintext). Leaves it LOCKED. Not the default profile; window must be closed                                    |
| `unlock-profile`  | `id`, `password` | mount + restore the vault to its live locations so the window can open. Wrong password → `{ok:false}`                                                                                         |
| `lock-profile`    | `id`             | copy the live data back into the vault and wipe the plaintext (`locked:false` if it was already locked). Close the profile window first                                                       |
| `lock-all-vaults` | —                | lock EVERY currently-unlocked vault at once (closes each window, re-encrypts, wipes). Returns `{locked:[ids]}`. A panic-lock; also the path app quit uses to not lose a session left unlocked |
| `list-vaults`     | —                | `{encrypted:[ids], unlocked:[ids]}`                                                                                                                                                           |

### Cards (save a payment card to Bitwarden)

Mira watches the pages of a profile that is MAPPED to a Bitwarden account, and when a full card is typed (Luhn-valid number + a readable, unexpired expiry) it offers to save it. The card is written by the `bw` CLI, on stdin, so no card number ever appears in a process argument list. The security code is never captured.

A vault here means one Bitwarden ACCOUNT, addressed by its `BITWARDENCLI_APPDATA_DIR` (that env var is what makes the CLI single-account). Nothing to do with `encrypt-profile` above. A profile with no mapping never captures anything — that absence is what keeps cards out of a work account.

| Command             | Params                                                 | Effect / result                                                                                                                                                                                           |
| ------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list-card-vaults`  | —                                                      | `{vaults:[{profileId, appDataDir, email?, unlocked}]}` — every profile allowed to save cards                                                                                                              |
| `set-card-vault`    | `profileId`, `appDataDir`                              | map a profile to a Bitwarden account (absolute path, `~` allowed). Reads `bw status` to record which account it is                                                                                        |
| `remove-card-vault` | `profileId`                                            | unmap: the profile stops watching pages and offering to save                                                                                                                                              |
| `card-vault-status` | `profileId`                                            | `{state}` — `unauthenticated` / `locked` / `unlocked` (unlocked = Mira holds a session key for it)                                                                                                        |
| `unlock-card-vault` | `profileId`, `password`                                | unlock with the master password; the session key stays in memory until Mira quits                                                                                                                         |
| `list-cards`        | `profileId?`                                           | the cards already in that vault: `{cards:[{id,name,brand,last4,expMonth,expYear,holder}]}`. Only the LAST FOUR digits come back. A locked vault pops the native master-password bubble instead of failing |
| `delete-card`       | `id`, `profileId?`                                     | send one card to Bitwarden's trash (soft delete, recoverable). The id must belong to a CARD of that vault, so a wrong id cannot take a login down with it                                                 |
| `save-card`         | `number`, `expiry`, `holder?`, `origin?`, `profileId?` | write a card straight into the vault (same Luhn + expiry gate). `{id, label}` — the label is `Visa 4242`, never the PAN                                                                                   |

### Logins (save a password to Bitwarden)

Same wall, same mapping as the cards above: a profile MAPPED to a Bitwarden account gets a page agent that watches login forms; a profile with no mapping never has one installed, so its passwords are never read at all. One master password unlocks the vault for both features.

Nothing is offered until the page reports a SUBMIT (a form submission, Enter in a field, or a click on a button whose label means "log in") — a half-typed password looks exactly like a whole one. The username and the password may be typed on two different pages of the same tab (the "type your email, press Continue" shape): the halves are merged per tab for ten minutes, in memory only. A signup form is saved only once its confirmation field agrees with the new password. The pair is written by `bw` on stdin, so no password appears in a process argument list, and Mira holds it in memory only until the prompt is answered.

Before offering, an unlocked vault is asked whether it already holds that account (same host + same username): identical password, nothing happens at all; different password, the bubble offers to UPDATE the existing item rather than adding a second one. No command ever returns a password.

| Command            | Params                                             | Effect / result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list-logins`      | `profileId?`, `domain?`                            | the logins in that vault: `{logins:[{id,name,username,hosts}]}` — never the passwords. `domain` keeps the items whose uri is on that host (or a subdomain of it). A locked vault pops the native master-password bubble instead of failing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `save-login`       | `url`, `password`, `username?`, `profileId?`       | write a login straight into the vault. `{id, label, updated, linked}` — `updated:true` means the account was already there and its password was replaced instead of duplicated; `linked:true` means this exact credential was already saved on another subdomain of the same site, and only that address was added to it. Refuses a non-http(s) url or a password under 4 characters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `delete-login`     | `id`, `profileId?`                                 | send one login to Bitwarden's trash (soft delete, recoverable). The id must belong to a LOGIN of that vault, so a wrong id cannot take a card down with it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `login-candidates` | `tabId?`, `profileId?`                             | which stored accounts could log in on that tab's page: `{profileId, url, host, candidates:[{id,name,username,hosts,exact}]}` — never a password, and nothing is typed into the page. `exact:true` marks the accounts filed under this very host, as opposed to a sibling subdomain of the same site. A locked vault pops the native master-password bubble instead of failing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fill-login`       | `tabId?`, `profileId?`, `id?`, `username?`, `ask?` | put a credential the vault holds into that tab's login form. Answers `{filled:{id,name,username,username_filled,password_filled,frames,passwordFields}}` when it filled, or `{candidates:[…]}` when it did not — and then **nothing was typed**. With no `id`/`username`, Mira fills straight away when the answer is not a guess (one matching account, or the one chosen last time on that site, remembered per profile in `userData/login-fill.json`); when several accounts match it opens its **native picker** in that profile's window and fills what is chosen there. `ask:false` skips the window and answers with the list instead — for a caller that must not block on a human. Never returns the password, never submits the form. The profile is the one that OWNS the tab, not the focused window's. Also bound to **Cmd+Shift+L** (Edit → Fill Login from Vault), which runs it on the focused window's active tab and toasts what it could not do. Errors: `no card vault for profile: <id>`, `not a web page — nothing to fill here`, `no login saved for <host>`, `unknown tab: <id>` |

### Form memory (ordinary text fields, offered back)

What was typed into a plain text field is remembered per profile and per site, and offered back the next time the same field is focused, in a small popup Mira draws under the field (click in the field, type, or press ArrowDown; arrows + Enter or a click to pick, Escape to close). This is form history, not a password manager and not card autofill: passwords, one-time codes, captchas, every card field and any value that looks like a card number are refused outright, and there is never a "save this?" question — a value typed once is simply remembered.

A field is keyed by its `name` (else its `id`, else its `aria-label`), a site by its registrable domain, so `cfspart.impots.gouv.fr` and `www.impots.gouv.fr` share their fields while `service-public.gouv.fr` sees nothing of them. Five values per field are kept, most recently used first. It lives in `userData/form-memory.json`.

| Command               | Params                                      | Effect / result                                                                                                                                                 |
| --------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list-form-memory`    | `profileId?`, `domain?`                     | `{entries:[{profileId, domain, field, values:[{value, used, count}]}]}`, most recently used first. `domain` accepts a bare domain, a hostname or a full url     |
| `forget-form-memory`  | `profileId?`, `domain?`, `field?`, `value?` | forget the narrowest thing named — one value, a field, a site, or (with nothing else given) everything that profile ever typed. `{profileId, removed}`          |
| `remember-form-value` | `url`, `field`, `value`, `profileId?`       | record a value as if it had been typed there, through the same gate as a real page. `{domain, field, remembered}` — `remembered:false` when the rule refused it |
| `suggest-form-values` | `url`, `field`, `profileId?`                | what the popup would offer for that field on that page: `{values:[…]}`                                                                                          |

### Settings

| Command                                      | Params                          | Effect / result                                                                          |
| -------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------- |
| `open-settings`                              | `section?`                      | open the Settings tab (`general`, `ai`, `profiles`, `tabs`, `audio`, `extensions`, `permissions`, `data`) |
| `get-settings`                               | —                               | current app settings                                                                     |
| `set-home-url`                               | `url`                           | home page                                                                                |
| `set-llm-config`                             | `provider`, `apiKey?`, `model?` | AI engine (`claude-cli`, `anthropic-api`, `extractive`)                                  |
| `set-sidebar-width` / `set-skill-pane-width` | `width`                         | panel widths (px, clamped)                                                               |

### Cookies & data

| Command                | Params                                                    | Effect / result                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `import-cookies`       | `to`, `profileDir`, `userDataDir?`, `safeStorageService?` | import Chrome cookies into a Mira profile                                                                                                                                                                                                                                                                                            |
| `count-active-cookies` | —                                                         | cookies the active site would send                                                                                                                                                                                                                                                                                                   |
| `dump-cookies`         | `url?`, `tabId?`                                          | read the active site's cookie string (`name=value; …`, HttpOnly included) from the session — result `{url, cookie, count}`; `url?` targets another site; `tabId?` reads that tab's OWN session (its profile) instead of the focused/first window's. The `cookie` value is a live session secret. Errors: `no active site to read`, `unknown tab: <id>`, `tab is asleep: <id>`                                                                                               |
| `clear-site-data`      | `url?`, `reload?`                                         | cookies + storage for one site (default: active site); `reload: true` reloads the target tab right after, so the page comes back signed out (Cmd+Alt+Backspace)                                                                                                                                                                                                                                                                                |
| `clear-data`           | `profile?`                                                | wipe a profile's browsing data                                                                                                                                                                                                                                                                                                       |
| `disk-usage`           | —                                                         | read-only: Mira's on-disk footprint under userData — result `{usage}` with a top-level `entries` breakdown and a per-profile rollup (`partition`, `reclaimable` cache, `vault`, `total`). Sizes are apparent bytes                                                                                                                   |
| `forget-site`          | —                                                         | close the active tab AND wipe its whole registrable domain (cookies + storage + history, all subdomains); Cmd+Alt+W. **Non-blocking**: the tab closes and a toast fires immediately, the wipe runs in the background, a second toast confirms when done                                                                              |
| `forget-domain`        | `domain`, `profileId?`                                    | wipe a registrable domain (cookies + storage + history, all subdomains) in a profile's session — no tab, no UI; awaits and returns `{domain, cookiesRemoved, historyRemoved}`. `domain` accepts a bare domain, hostname, or full URL. Defaults to the target window's profile. Errors: `"domain" is required`, `invalid domain: <x>` Also wipes the profile's camera picker skip list. Errors: `unknown profile: <id>`, `profile is locked: …`, `camera picker skip list not wiped` |

### Extensions

| Command                                                          | Params                                  | Effect / result                                                    |
| ---------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------ |
| `list-extensions`                                                | `profileId?`                            | loaded extensions of the target profile                            |
| `install-extension`                                              | `id`, `profileId?`                      | install from the Chrome Web Store id                               |
| `load-extension`                                                 | `path`, `profileId?`                    | load an unpacked extension                                         |
| `enable-extension` / `disable-extension` / `uninstall-extension` | `id`, `profileId?`                      | lifecycle                                                          |
| `update-extensions`                                              | `profileId?`                            | update all                                                         |
| `extension-console`                                              | `id?`, `level?`, `limit?`, `profileId?` | tail an extension service-worker's captured console (`messages[]`) |

**`profileId` on every command above.** Extension sets are per profile (D2), and a
socket caller cannot steer focus — nothing over this socket foregrounds Mira, so a
request binds to whichever window happens to be focused (§ Targeting). Naming the
profile (id from `list-profiles`) is therefore the only deterministic way to act on
one that is not the focused one, and it works with no window focused at all. Absent →
the target window's profile, as before. Errors: `unknown profile: <id>`, and
`locked profile: <id>` for an encrypted profile still locked (its data is not on disk,
so its session is not the one that will hold the extensions).

Example — the same extension into two profiles, without touching the screen:

```bash
mira call install-extension --params '{"id":"bcjindcccaagfpapjjmafapmmgkkhgoa","profileId":"default"}'
mira call list-extensions   --params '{"profileId":"default"}'
```

`extension-console` reads a ring buffer of an MV3 service-worker's console output, captured since boot (Mira can't open devtools on a headless SW). All params optional: `id` filters to one extension, `level` is a minimum severity (`verbose` \| `info` \| `warning` \| `error`), `limit` caps to the most recent N (oldest-first), `profileId` picks which profile's session to read (default: the focused window's profile). The `profileId` matters because extensions are per profile: a passkey flow failing in the "pro" profile leaves nothing in the "perso" Bitwarden's worker. Each message is `{ extensionId, seq, level, message, sourceUrl, lineNumber }`; `seq` is monotonic so you can poll for what's new. Use it to see a background worker throw or never run (e.g. a passkey popout hitting an unimplemented `chrome.windows.create`).

### Permissions

| Command                                                                              | Params | Effect / result              |
| ------------------------------------------------------------------------------------ | ------ | ---------------------------- |
| `list-permissions` / `clear-permissions`                                             | —      | web-permission grant log     |
| `location-auth-status` / `request-location-authorization` / `open-location-settings` | —      | macOS location authorization |
| `list-external-schemes` | — | URL schemes a page may open in another app without asking: `builtIn` (hard-coded) and `added` (allowed by the user, shared by every profile) |
| `allow-external-scheme` | `scheme` | allow one for good; returns the resulting lists. A bare scheme (`notion`, `notion:` or `notion://`), never a whole URL. `file`, `javascript`, `data`, `blob`, `about`, `chrome` and `devtools` are refused |
| `remove-external-scheme` | `scheme` | take back one the user added; returns the resulting lists. Fails on a built-in or unknown one |

A page that opens a link with any other scheme raises a native dialog on its window ("Always allow" / "Don't allow"), or an "OK" notice when no app handles the scheme. While Mira is in the background the dialog waits for the user to come back, and the page gets no answer until then. Closing the tab counts as a refusal. Only the scheme and the requesting host are ever shown or stored, never the link.

### Tracing (Chromium content trace, for stall forensics)

| Command              | Params                              | Effect / result                                 |
| -------------------- | ----------------------------------- | ----------------------------------------------- |
| `start-tracing`      | `categories?`, `bufferKb?`, `mode?` | begin recording; echoes the effective settings  |
| `stop-tracing`       | —                                   | stop, flush and write the trace; returns `path` |
| `tracing-status`     | —                                   | `active`: whether a recording is running        |
| `tracing-categories` | —                                   | the category groups the running build offers    |

Records what every Mira process is doing — each inter-process message with its name and duration — into a JSON file readable in `chrome://tracing` or on ui.perfetto.dev. Built for stalls that no `sample` can explain: Mira has no synchronous IPC of its own, so a renderer stuck in `mach_msg` (as in a stall on a heavy web app) can only be named by a trace.

One recording at a time, for the whole app, not per profile — Chromium's rule. Starting twice or stopping with nothing running is an explicit error rather than a silent no-op. Traces land in `userData/traces/trace-<timestamp>.json`, next to `logs/`.

Defaults suit an intermittent stall: `mode` is `record-continuously` (a ring buffer), so you start recording, browse until the stall happens — minutes if need be — then stop right after, and the episode is still in the buffer. `bufferKb` defaults to 100000 (100 MB) and `categories` to a set aimed at IPC and navigation (`toplevel`, `sequence_manager`, `ipc`, `mojom`, `disabled-by-default-ipc.flow`, `navigation`, `net`, `latency`, `electron`). Other modes: `record-until-full`, `record-as-much-as-possible`. Chromium silently ignores a category the build does not have, so check `tracing-categories` before pinning down a custom list.

### UI plumbing (used by the chrome; rarely useful externally)

`list-palette`, `toggle-palette {open?, mode?, query?}`, `show-tooltip {text, anchor}`,
`hide-tooltip`.

## The focus stream (push, not request/response)

Everything above answers once and is done. `subscribe` is the exception: it keeps the
connection open and pushes one line every time the answer changes.

```bash
mira watch                  # human-readable: profile / folder / title / url
mira watch --json           # one raw event per line, for a program
```

- Request: `{"cmd":"subscribe","events":["focus"]}` — `focus` is the only topic today.
  Anything else answers `{"ok":false,"error":"no such event stream"}` rather than
  holding a mute socket. Not usable through `nc -U`, which drops everything after the
  first line.
- First line back is the situation **as it stands**:
  `{"ok":true,"data":{"focus":<tab|null>}}`, so a subscriber starting mid-session is
  immediately right instead of waiting for the next change (which may be minutes away
  on a page being read).
- Every line after that is `{"event":"focus","tab":<tab|null>}`.
- The connection stays usable for ordinary commands while subscribed.

The `tab` payload: `windowId`, `profileId`, `profileLabel`, `tabId`, `url`, `title`,
`folderId`, `folderTitle` (the last two `null` for a loose tab). The profile and the
folder matter as much as the url: they are the two groupings maintained BY HAND, hence
the only labels on a page certain to mean something — the url alone is ambiguous on the
domains carrying the most traffic (mail, calendar, search).

**`null` is a real value, not an error**: no Mira window holds the keyboard focus, i.e.
the user is in another app. A consumer measuring attention has to tell "reading this
page" from "this page is open behind Slack", and only the browser knows. Kova reports
its own foreground-ness on the same stream in the same shape, which is why the request
is spelled this way: a client written for one reads the other. Mira's own Settings tab
reports as `null` too — it is Mira's UI, not a page.

Emitted from every path that changes what is on screen (the tab-strip push choke point,
plus window focus/blur). Identical consecutive snapshots are dropped, so a subscriber
only sees real changes: `src/main/focus-feed.ts` owns the fan-out,
`ProfileManager.focusSnapshot()` builds the payload.

## Keeping this doc honest

Source of truth = the registry (`src/main/commands/`, one file per domain). When you add
or change a command, update its row here — and remember `list-commands` already exposes
the _names_ for free, so the only thing that can rot here is params/semantics.
