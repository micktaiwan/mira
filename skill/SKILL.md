---
description: "Drive Mira, a fully scriptable Chromium browser, through its `mira` CLI: target a tab, run JS in a page, open or navigate, extract text, act on a page by number (click, type, pick an option), capture a PNG. For pages behind a login that WebSearch and WebFetch cannot reach. Use when: 'look at the page I have open', 'in my browser', 'on LinkedIn', 'read this tab', 'regarde la page que j'ai ouverte', 'dans mon navigateur', 'lis cet onglet', or when the information sits behind the user's logged-in session."
---

# Mira — a scriptable browser

A Chromium browser (Electron + React/TS, one `WebContentsView` per tab). This skill lives in the
mira repo (`skill/`); the full socket reference is `docs/socket.md` in the same repo. Founding
principle: everything is scriptable, every action is a named command in a single registry.

**If a `LOCAL.md` sits next to this file, read it first.** It carries what is specific to the
machine and its user: paths, profiles, working rules, incidents. It is excluded from git.

## `TabId: <uuid>` in a message = a Mira tab, always

When a user message carries a `TabId: <uuid>` line ("read this doc", "look at this"…), it is the
id of a **Mira tab** that Mira attached to the message. It is never a tab of another tool (Claude
Docs, Notion…), even when the word "doc" is in the sentence. Go straight to
`mira exec --tab <uuid> "document.body.innerText"`, without trying other tools first.

**A page whose content is images** (an e-signature viewer, pages rendered as lazy
`<img src="blob:…">`): `innerText` only returns the chrome. For each page, `scrollIntoView()`, wait
for `naturalWidth > 0`, draw it into a canvas and export a `toDataURL('image/jpeg')` that you decode
into a file, then read the image. The viewer unloads off-screen pages: capture them one by one, not
all at once.

## The CLI, not `nc`

The CLI is the repo's `bin/mira`, to put on the PATH as `mira`. It runs without a build. **Do not
drive the socket with `nc -U`**: macOS `nc` closes on stdin EOF and misses the asynchronous reply
(`exec-js` returns zero bytes, which looks like a false "empty").

**Every socket request must name its caller** (`"client"`), or Mira refuses it. The CLI fills it
by itself (`mira-cli session=<CLAUDE_CODE_SESSION_ID> cwd=<dir>`, prefixed by `$MIRA_CLIENT`
when set); a raw client writes it. Mira logs each request with that name in
`<userData>/command.log`, and `activation.log` quotes the last one whenever Mira comes to the front.

**`mira help` prints the full, current usage** — it rereads its own file header, with no side
effect and no process launched. It is the living source; what follows is only the common path.

```bash
mira tabs                              # tabs (id / ages / title / url); * = active, z = asleep, ♪ = sound
                                       # --tab takes the FULL uuid; an 8-char prefix is refused with `unknown tab`
mira tabs --window <id>                # ANOTHER window's strip (ids from `mira windows`)
mira tabs --all                        # every open window, one section each; plain `mira tabs` shows ONE window, so a tab in another profile looks missing
mira tabs --profile personal           # the user's window of that profile (label or id prefix)
                                       # --profile and --window are mutually exclusive ("pass --window or --profile, not both"): to pick one window of a multi-window profile, use --window alone
mira tabs --session                    # YOUR session window's strip (never opens one; --profile if several)
mira tabs --profile personal --ids     # bare ids, one per line, active first: `ANCHOR=$(mira tabs --profile personal --ids | head -1)`
                                       # a profile with SEVERAL windows is refused (rc=2, "pick one with --window", ids listed on stderr): $ANCHOR is then
                                       # empty. Use `mira tabs --window <id> --ids | head -1` (ids from `mira windows`), and test `[ -n "$ANCHOR" ]`
                                       # (never awk the table: column 1 is blank/z/* so the id is $1 or $2)
                                       # a tab by URL: `mira tabs | grep -m1 <substr> | grep -oE '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}'` (the age columns "15d" sit right after the id, so `awk '{print $2}'` can return an age), or `eval "$(mira use --url <substr>)"`
mira windows                           # open windows (id / profile / tabs), * = focused
mira profiles                          # every profile (id prefix / label / open) — the target of --profile
                                       # (`mira call list-profiles` prints it as ONE long json line, unreadable
                                       #  whole: use the verb)
mira close-window --params '{"windowId":"<id>"}'  # close ONE window (no id: the focused one)
eval "$(mira use --url <substr>)"      # pin a tab → export MIRA_TAB=<uuid> (also: use <id>, use --active)
mira exec "document.title"             # exec-js in the pinned tab (or the active one if nothing is pinned)
                                       # prints {"ok":true,"result":…}: a shell `case *true*` matches "ok":true
                                       # Calls share the page's context: a top-level `const d=…` in a second call fails
                                       # "Identifier 'd' has already been declared". Always wrap in `(()=>{…})()`.
mira exec --bare "!!document.querySelector('x')"   # the result alone (exit 1 on failure): use it in shell tests
mira exec --out /tmp/x.json "JSON.stringify(rows)"  # write the result alone to a file; prints the path + size.
                                       # A plain `> file` captures the ENVELOPE, whose `result` is a second
                                       # layer of JSON — a script reading it then fails on `ok` ("'bool'
                                       # object is not subscriptable") or silently sees nothing. The
                                       # envelope may also carry raw newlines inside `result` (page text):
                                       # `json.loads` then raises "Invalid control character"; use `--bare`
                                       # or `--out`, not `strict=False` on a redirected envelope.
                                       # The file holds the result VERBATIM when it is a string (page
                                       # text, a url): `json.load` on it fails with "Expecting value:
                                       # line 1 column 1 (char 0)" — the same error an empty file gives,
                                       # so `--out` prints the kind it wrote and warns on a `.json` path.
                                       # Wrap the code in JSON.stringify(...) when the file is for a
                                       # JSON parser.
mira press e --mod meta,shift          # a REAL keystroke (CDP, isTrusted) — for keyboard-driven web apps
mira click --text 'Settings'           # a REAL mouse click (CDP) — also --selector <css>, --at x,y, --nth n, --timeout ms; waits for the target and scrolls to it (--selector is plain CSS: `:has-text()` / `:contains()` are invalid, match a label with --text)
mira snap                              # the page as a numbered list of what you can act on + its visible text
mira click 12                          # click element [12] of the last snap
mira hover --text 'Menu'               # pointer left on it (menus, tooltips); also: mira drag <from> <to>, mira scroll [down|up|top|bottom] [px]
mira frames                            # the tab's iframes, numbered (#0 = top), cross-origin ones included
mira exec "…" --frame 1                # --frame <n|url piece> on exec/snap/click/type/select/wait/upload
mira upload r.pdf --click "Add receipt" --frame 1   # click + answer the native file chooser, no dialog
mira type 3 London                     # replace the text of field [3] of the last snap
mira select 2 Business                 # pick option "Business" of dropdown [2] (--value <v>: by value)
mira wait --selector '[role=dialog]'   # wait for it to appear instead of sleeping (--text, --url, --host, --gone, --timeout ms)
# --selector holds only for an element with a non-zero box: a hidden iframe or display:none node times out although it is in the DOM (check with `mira exec`)
mira batch @script.mira                # N lines over ONE connection: one process, one agent turn (--keep-going)
mira console --level error --limit 50  # the page's captured console: console.*, 403/CORS/CSP, exceptions
mira shot /tmp/page.png                # PNG capture of the pinned/active tab (--full = whole page)
mira reload                            # reload the pinned or active tab (on the error page: retries the failed url)
mira open example.com [-b]             # OPEN X → new tab, leaves the current tab alone (-b: hidden tab)
                                       # several profiles open (the usual case): add --profile <label> or it is refused
mira close-tab --tab <id>              # close ONE tab (not `close --tab`, which does not exist)
mira nav example.com                   # "go to X" → loads in place, OVERWRITES the pinned/active tab (-n: new tab)
                                       # several profiles open: `--profile <label>` is required here too; `nav -n` prints the new tab id, and
                                       # every later `exec`/`shot`/`click` needs that `--tab <id>` (`--profile` alone hits the profile's ACTIVE tab,
                                       # not the one `nav -n` just made, so `exec` reads a blank page)
mira done                              # close this Claude session's windows (see below)
mira focus [--window <id>]             # bring ONE window to the front — FORBIDDEN unless explicitly asked
mira focus --tab <id>                  # make THAT tab active, then raise its window (same ban applies)
mira watch                             # live stream of the watched tab (Ctrl-C to quit)
mira cookies [--url <url>] [--netscape] # cookie string of the tab's site, HttpOnly included; --tab reads THAT tab's profile
                                       # --netscape: a cookie jar for yt-dlp --cookies / curl -b (Instagram reels need the login)
mira commands                          # list-commands of the running build
mira --version                         # this CLI's version alone (also -v), no socket, exit 0
mira call <command> --params '<json>'  # passthrough to any command
```

Three commands never to run on your own initiative, only when the user asks:
`mira forget <domain> [--profile <id>]` wipes the cookies, storage and history of a domain and all
its subdomains (irreversible, logs the site out); `mira quit` closes Mira entirely — and so for the
other sessions using it too; it is the only clean exit for a script, and the only one that skips
the "Quit Mira?" confirmation (an `osascript -e 'quit app "Mira"'` triggers it, and nobody is there
to answer); and `mira focus` / `focus-app`, the only door left to bring Mira in front of the user
(see just below).

`./bin/build.sh` rebuilds the packaged app: it quits Mira through the socket, waits for the process
to end and relaunches it **in the background** (`open -g -a`). The Cmd+Q "Quit Mira?" dialog stays
for the human (Cmd+Q is one key away from Cmd+W); scripts skip it.

**None of these commands brings Mira to the front.** A command that arrives through the socket
does its work without ever activating the app: the user keeps typing in their editor while tabs
open, pages load, keys are sent. On top of that, `-b` (`--background`) on `mira open` opens the tab
**in the background**. The active page stays put. You can use the returned id immediately.
The sidebar waits 500 ms before showing a scripted background tab, so quick opens and closes
do not shift the list. During that delay `list-tabs` marks the tab with `sidebarPending: true`.
Selecting or revealing the tab shows its row immediately.

**A window the socket creates opens below the frontmost one, not on top** (`open-profile` on a
closed profile, `detach-tab`, a session window). It stays fully drivable while covered: `exec`,
`shot`, real input and `requestAnimationFrame` work there — **on a Mira built after 2026-10-02**.
Before that build, a window entirely covered by another one painted no frame and dropped every
`click`, `press` and `type` while answering ok (see "A click that answers ok" below). Code from 2026-09-26
(`src/main/window-order.ts`): **it only applies to a Mira built after that day**. On an older
build, the window still lands on top of every app, without taking the keyboard.

## One window per Claude session

**Each Claude session gets its own Mira window, per profile** (code from 2026-09-26, same caveat:
only on a Mira built after that day). Without `--tab`, `$MIRA_TAB` or `--window`, `exec`, `click`,
`snap`, `type`, `select`, `wait`, `press`, `reload`, `shot`, `console`, `nav`, `open` and `batch` target the session's
window, recognised by `CLAUDE_CODE_SESSION_ID`. Mira creates it on the first call, below the
frontmost window, with a home tab, and never saves it in the session.

```bash
mira shot --profile personal                     # session window in the profile labelled "personal"
mira exec "document.title"                       # same window, nothing to repeat
mira done                                        # close the session's windows
```

**Opening a page never adds a window when its profile is already open** (CLI, 2026-10-13).
`mira open` (and `nav -n`) puts the new tab in the user's existing window of that profile, says so
on stderr, and returns the tab id: act on it with `--tab <id>` from then on, or the next tab verb
creates the session window anyway. **stdout is a JSON line, not a bare id**
(`{"ok":true,"url":...,"id":...}`): take `id` from it, e.g.
`TAB=$(mira open <url> -b | python3 -c 'import json,sys; print(json.loads(sys.stdin.read().strip().splitlines()[-1])["id"])')`. A session window is only created when the profile has no window
open. In-place `nav` still goes to the session window, so it never overwrites the user's active tab.
The reason: one more window per session multiplies windows for nothing.
- **`--tab "$T"` with an empty `$T` is refused** (exit 2): it used to fall back to the focused window's active tab, i.e. the user's page, so a failed `open | parse` made `shot`/`exec`/`click` act on the wrong page. Check `[ -n "$T" ]` after parsing; the `profile already open` line is on stderr, so parse stdout alone (`2>/dev/null` is fine only on the parse, never on a bare `open`).
- **Never silence that call** (`mira open … 2>/dev/null`): every targeting failure — several windows
  or profiles open, no window to use — is printed on **stderr** and is the answer, while stdout stays
  empty and the pipeline dies with `IndexError: list index out of range`, which reads like a broken
  script instead of a refusal. Read the refusal, then name the target; see the recipes below.

- **Several profiles open and no `--profile` on the first call: refused**, never guessed (same
  rule as below). A session that already has a window in two profiles must name one too.
- **`--profile <label>` is a substring match: two profiles whose labels share a word make it ambiguous and refused.** Use the id prefix from `mira profiles` (the first profile's id can be the literal `default`).
- **`mira open -b --profile <p>` on a profile window with zero tabs is refused with "window has no active tab"** (typical right after `open-profile` on a closed profile). Create the tab with the socket instead: `mira call new-tab --window <window id> --params '{"url":"…","background":true}'`.
- **`mira tabs` and `mira use` stay on the user's window**: they are how you find the page the
  user has open. To act on it, pass `--tab <id>` on every command. To list your OWN session
  window, `mira tabs --session` (fails if the session has no window yet; never opens one).
- Mira closes by itself the windows of a session whose Claude process has died (every 30 s).
  `mira done` at the end of a task is still the polite move.
- `MIRA_NO_SESSION_WINDOW=1` turns the mechanism off. On an older build, the CLI says so on stderr
  and falls back to the old targeting.

## `mira focus` is forbidden unless asked

**CRITICAL — `mira focus` / `focus-app` is FORBIDDEN until the user has asked for it, and "I need
it for my test" is not asking.** It is the only door the foreground policy leaves open
(`src/main/foreground-policy.ts`: the rest of the socket is already muzzled, and a native addon
even swallows the activation Chromium triggers by itself). So when Mira jumps in front while the
user is working, it is **almost always a Claude session that called it**. Every raise cuts off
what they were typing.

- **The tell**: I am about to write `focus` or `focus-app` because a command just failed. The
  right reflex is to find the command that aims at the right target (`--tab` / `$MIRA_TAB` /
  `--window` / `--profile`, `activate-tab` to make a tab visible without raising the window), or
  to tell the user what is blocking. Never raise the window to make your own life easier.
- **The same goes for relaunching the app.** `open -a Mira` and any script ending in an `open`
  without `-g` bring Mira to the front, exactly the same from the user's point of view.
- **Measuring corollary**: do not switch apps to observe a behaviour (`osascript … to activate`) —
  `mira windows` marks the focused window with `*`, and marks none when Mira is in the background.
  That is enough to know whether Mira is in front, without moving anything.

## Keyboard, mouse, waiting, sequences

`mira press` is a keystroke dispatched through CDP with `isTrusted: true`, the only one that works
on apps that ignore synthetic DOM events (archive with `e`, navigate with `j`/`k`, `Escape`).
Mira's own menu is kept out of the way: for the dispatch its shortcuts are ignored, so a
`Cmd`/`Ctrl` combination the page does not consume reaches the page instead of triggering About
(pre-fix, it was the About panel), and `press` can never drive Mira's Cmd+T / Cmd+L.
Chromium drops a key sent to a hidden page, so the tab is made visible in ITS window before sending
(and the window put back on screen if it was minimised or covered) — always without activating the
app. If the page stays invisible, the command fails instead of lying: tell the user and ask them to
bring the window forward, **not** call `focus-app` to get unstuck.

**A click that answers ok, then nothing happens.** After every `click`, `press` and `type`, Mira
asks the page whether it received the event, and fails with `input was dropped: …` when it did not
(code from 2026-10-02: **only on a Mira built after that day**; the same build also stops Chromium
from freezing a covered window, which was the cause, so the error should now be rare). On an older
build the same situation answers `clicked …` and the page gets nothing: four clicks were lost that
way on a login page, in a session window fully covered by another app. So on any build, when an
action has no visible effect, check delivery before blaming the page:

```bash
mira exec "window.__seen=0; addEventListener('pointerdown',()=>__seen=1,true); 'armed'"
mira click --text 'Sign in'
mira exec "__seen"          # 0 = the page never got the click
```

What to do when input is dropped, in this order:

1. Do the action through the page's own code when it has one (`form.requestSubmit()`, the app's
   global client, `element.click()` where a synthetic click is enough). `exec` keeps working in a
   covered window.
2. Redo the step in a hidden tab of one of the user's own windows, where input was measured to
   land: `MIRA_NO_SESSION_WINDOW=1 mira open <url> -b --window <id>` (id from `mira windows`), then
   `--tab <id>` on every command, and `mira close-tab --tab <id>` at the end (it exits 1 if the tab is already gone, e.g. closed by the page or the user: the goal is met, ignore it).
3. Tell the user the window is covered. Never `mira focus`.

`mira click` is the mouse counterpart of `mira press`, and exists for the same reason: a
`MouseEvent` built in `exec-js` carries `isTrusted: false` and most real apps ignore it — or handle
only part of it, which is worse, since the call answers `ok` and nothing moves. The target is
resolved INSIDE the page (`--selector`, or `--text` which keeps the deepest element carrying that
text), then clicked at its centre. It refuses rather than click into nothing: an invisible element,
one it cannot bring on screen, or one covered by something else at that point — the error says
which. It waits up to 2 s for a target that is not there yet (`--timeout <ms>`) and scrolls to an
off-screen one by itself, so neither a `sleep` nor a `--scroll` is needed before it.

Three more gestures take the same targets:

```bash
mira hover --text 'Settings'          # pointer on it and left there: hover menus, tooltips
mira drag '#card-12' 'Done'           # from, to: x,y | snap ref | css | "visible text"
mira scroll down                      # also up|left|right|top|bottom, and a number of px
mira scroll bottom --selector '.list' # the pane around that element
mira scroll --text 'Invoices'         # bring it into view
```

`scroll` finds the pane that really scrolls (often not the window) and answers how far it went and
whether the end is reached. `Unknown command: hover` means the running Mira is older than this CLI.

**`this profile is closed to agents` is the user's decision.** Do not look for another way in
(another command, the files on disk): say it and ask. They reopen it in Settings > Profiles.

**To act on a page (click, fill a form, pick an option), start with `mira snap`.** It prints one
line per button, link, field and dropdown, each with a number and its current value, then the
text visible in the viewport:

```
[1] textbox "Where to?" = "Paris"  (type, click)
[2] combobox "Class" = "Economy"  (select)  options: "Business"
[4] button "Search"
```

Then act by number: `mira click 4`, `mira type 1 London`, `mira select 2 Business`. No screenshot
to read, no selector to guess, and the click and the typing are real (CDP) like `mira click`.

**Snap again after every action.** A numbered action is refused (`the page changed since the
snapshot: take a new one`) as soon as the page moved since the snap, and your own previous action
counts: after `type`, the field's value changed, so the next `click` or `type` (two fields in a row) needs a fresh snap. This is
on purpose: it stops a click from landing on whatever replaced the element you read. In a
`mira batch`, write it as `snap` / `type 1 London` / `snap` / `type 2 Paris` / `snap` / `click 4`. Refs stay stable
across snaps of an unchanged layout, so re-snapping does not renumber the fields.

**A page with a live countdown or clock (an OTP form's "4:57") invalidates every snap within a
second**: the ticking text sits in the form context the guard compares. Separate `mira snap` and
`mira type` calls then fail with `the page changed since the snapshot`. Put the snap and the action
in ONE `mira batch` (milliseconds apart, so the timer does not tick between them), or fill and
submit through `mira exec` (`input.value = …; input.form.requestSubmit()`), which worked on a plain
server-rendered form.
A plain `input.value = …` followed by a click on the submit button can be silently ignored (seen on a
server-rendered sudo-mode email-code form): set the value through the native setter
(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i, code)`), dispatch
`input`, then `form.requestSubmit()`. This holds for server-rendered forms only; a React field
rewrites any programmatic value (see the `execCommand` note further down).

**The same refusal hits a composer that re-renders after navigation** (a chat input that moves or remounts while the page settles): snapping right before `type <ref>` still fails. Skip the numbered path: `mira click --selector '[contenteditable=true]'` (or the field's CSS) to focus it for real, then `mira type --focused <text>`.

**`type <ref>` also refuses a field that a wrapper overlays** (`ref is covered by <div>`), typical of custom-styled forms (store developer portals, design-system inputs) whose real `<input>` sits under a styled div. Same way out: `mira click --selector '<css of the field>'` then `mira type --focused <text>` (when the field is already focused, e.g. an autofocused code input, `type --focused` alone works without the click); do not retry the ref.

**A button that `click` refuses as invisible may still be the right one** (`offsetParent` is `null`: hidden by an ancestor, or `position: fixed`). Check with `mira exec` which element is really shown (often a sibling with the same label), and only if none is, fire it from the page: `mira exec "document.querySelector('<css>').click()"`. That click is untrusted (`isTrusted: false`), so confirm the effect (a code sent, a field appearing) instead of trusting the `ok`.

**A "Load more" button that `click --text` reports as `no match` in a background tab may simply not be rendered yet** (lazy content that only loads when the page is visible; `exec` counting the button also gives 0). Navigate in the session window (`mira nav <url>`), then `mira click --text '…'`.

**Never retype or retranscribe a tab uuid** (a hand-copied id with one wrong character answers `unknown tab` exactly like a closed tab, and the hint blames a closed tab): store it once (`T=$(...)`, `export MIRA_TAB=...`, or `eval "$(mira use --url <substr>)"`) and reuse the variable; before concluding a tab was closed, compare the id with `mira tabs --all`. **A tab that vanished (`unknown tab: <id>`) was closed**, by the site mid-flow (a redirect, a popup that replaced itself, a session timeout) or by the user or a Mira restart. **A tab id is only good for the turn that read it: an id carried over from an earlier turn or day is stale by default**, so re-resolve the page by URL (`eval "$(mira use --url <substr>)"`, or `mira tabs --all | grep <substr>`: plain `mira tabs` lists one window, so a tab in another profile looks gone) instead of reusing the remembered id. Do not keep retrying `--tab <id>`: if no tab matches, the page is gone, so `mira open <url>` and pin the new id (`MIRA_TAB`).
**The id `mira open` prints can already be dead**: a single-page app (Gmail) may fold the new tab into one it already has open on that site, so the first `mira exec --tab <id>` answers `unknown tab`. Right after an `open`, pin the tab by URL (`eval "$(mira use --url <substr>)"`) instead of the printed id.

**Gmail: a reply draft opens in its thread, not by draft id.** `#drafts?compose=<draftId>` on a reply draft lands on the inbox and then an empty `compose=new`; open `https://mail.google.com/mail/u/<n>/#all/<threadId>` (the draft shows at the bottom of the thread). `#drafts?compose=<id>` only works for a standalone draft with no parent thread.

**A popup opened by a click (OAuth consent, SSO) may be unreachable.** It can open off-screen (top-left corner) and not appear in `list-tabs`, so no `--tab` can target it. Do not retry the click. Look for a way to avoid the popup (an already-authenticated session, a redirect flow instead of a popup, or `mira exec` reading the page's `window.open` target URL to open it as a normal tab)). Recipe for a `window.open`-based flow: in the opener tab, `mira exec` replaces `window.open` with a fake window object whose `location.replace`/`href` setter stores the URL in a global (the page typically sets the popup's location after opening it), trigger the click, read the stored URL, then `mira open` it as a normal tab **in the same profile** (the callback reaches the opener through the same origin, `postMessage` or storage), and finish on the opener page. If none exists, say the step is the user's.

What snap does not see: closed shadow roots (open ones are read), canvas apps, password and file
fields, and text below the fold (scroll, then snap again). For those, fall back to
`mira click --selector/--text` and `mira exec`. An iframe is not in the top snap either: snap
the frame itself with `--frame` (next paragraph).

**Never read an input's value to check that the text landed.** Returning `input.value`, or even
its length, gets the call refused by a safety check, and the refusal looks like a Mira failure
while the typing worked. Ask a boolean question instead (`!!input.value`), or read a control that
changes once the field is filled (the submit button becoming enabled).

**A page whose content lives in an iframe, cross-origin included** (a Google Apps Script web app
renders everything in `iframe#sandboxFrame` on `*.googleusercontent.com`; a hosted artifact, an
embed, a login provider's modal): the top document's `innerText` holds only the header and
`click --text` answers `none visible`. **`mira frames`** lists every frame of the tab, nested ones
included, numbered depth-first (`#0` = the top document, `cross-origin` marks a frame in its own
process). Then **`--frame <n|url-substring>`** on `exec`, `snap`, `click` (`--text`, `--selector`,
ref), `type <ref>`, `select`, `wait` and `upload` acts inside that frame: an index from `mira
frames`, or a piece of the frame's url or of its `name` (an exact name wins) (refused with the candidates when
several match: take the index then).

```bash
mira frames
mira exec "document.body.innerText" --frame userCodeAppPanel
mira snap --frame 1                      # refs of a frame snap are used with the same --frame
mira click --text "Add receipt" --frame 1
mira wait --text "Uploaded" --frame 1
```

Limits: `--at x,y` with `--frame` is in the frame's own viewport coordinates (without `--frame`,
the tab's, which still reaches a frame by pixel). The click refuses a target covered INSIDE its
frame, but not one whose iframe is itself covered in the parent. `type --focused` takes no
`--frame` (it goes wherever focus is). Opening the frame's `src` in its own tab is useless: it
renders empty or redirects to the parent (the frame token is bound to its embedder). Indexes stay
valid while the page does not add or remove frames; re-run `mira frames` after a navigation (a popup or panel frame that closed leaves `no frame #N (… frames: …)`: re-list, do not retry). A click with `--frame` is never judged by the `input was dropped` check (the top document cannot see events of another frame), so its success is read from the frame's own state. A
cross-origin frame shows up a moment after the page reports loaded (its process attaches late): if
`mira frames` lists only `#0` while the DOM has an `<iframe>`, run it again a few seconds later.
On a Google Apps Script web app the url piece `userCodeAppPanel` matches two frames (the sandbox
and the UI inside it); the UI is the inner one, `--frame userHtmlFrame`.

**A hosted claude.ai artifact is such a page** (`claude.ai/artifact/<id>`, including one made by someone else or by another organization: the `Artifact` tool refuses it with "needs a yes … No one can answer in this session"): its content sits in an iframe on `*.claudeusercontent.com`. `mira frames` often lists an `about:blank` frame before it (reading that one returns empty): pick the frame whose url is the claudeusercontent one, e.g. `mira exec "document.body.innerText" --frame 2`, and use the index, not a url piece, when several match.
Needs a Mira build of 2026-11-05 or later (`mira commands | grep list-frames`); a tab opened
before Mira was relaunched on that build must be reloaded once, or `--frame` answers `frames are
not tracked on this tab`. Without such a build, read pixels: `mira shot`, `mira click --at`.

`mira wait` replaces `sleep`. A `sleep 3` is too long when the page is already ready, and too short
when it is not — and that second case does not read as "too early", it reads as "the element does
not exist", two hundred milliseconds before it appears. It returns the time actually waited, and on
timeout it says what it was looking for and for how long.

**A long `sleep N` before a `mira exec` is refused by the Claude Code harness** (`Blocked: sleep 25 followed by…`), and chaining shorter sleeps is refused too. Use `mira wait --text/--selector … --timeout <ms>`; for a condition `wait` cannot express, an `until <check>; do sleep 2; done` loop with a counter cap, or `Monitor` (a deferred tool: load its schema with `ToolSearch` `select:Monitor` first, the call fails validation without its required `description`).

**`mira wait --gone` succeeds at once (1-2 ms) on a target that was never on the page**, so it proves nothing about a spinner you were too early or too late to see. Wait for the target to appear first (or for the final text), then `--gone`. Likewise `mira console --level` takes the full word (`verbose|info|warning|error`), not `e`.

**`--url` matches anywhere in the address, query string included.** A login page carries the site it
will return to (`?redirect_url=https://app.example.com/…`), so `mira wait --url example.com` holds
on the identity provider's page, one millisecond in. To wait for the tab to be back ON a site, use
`mira wait --host example.com` (the hostname or a subdomain of it; a Mira built after 2026-10-02).

`mira batch` folds a sequence into a single turn. One line = what you would type after `mira`
(`#` lines and blank lines are ignored), everything goes over one connection, and **it stops at the
first line that fails** (`--keep-going` to continue): after a missed click, the rest would run
against a page that is not in the expected state. The tab target is set once on the `batch` command
and each line can override it with its own `--tab`. Three verbs are not allowed and say so: `watch`
(never returns), `use` (only prints an export for the shell) and `batch` itself. `nav` and `open`
require a named tab there, otherwise they refuse — without a named window, a page can load in the
wrong profile.
A line is tokenized like a shell: quotes group and are **removed**. JSON in a `type --focused` line must
be wrapped in single quotes (`type --focused '{"a":1}'`), otherwise the page receives `{a:1}`.

`mira console` saves opening the devtools to understand why a page breaks: the per-tab buffer keeps
`console.*` **and** what the browser emits on its own (failed loads, 403, CORS, CSP, uncaught
exceptions), cross-origin iframes included. `--since <seq>` returns only what is new, for polling.

Target tab resolution, stateful through the environment (never a shared file, so no collision
between parallel sessions): `--tab <id>` > `$MIRA_TAB` > the Claude session's window > the active
tab of the focused window. A stale `MIRA_TAB` fails loudly (`unknown tab: <id>`, exit 1); it never
quietly falls back to the active tab. **`nav` and `open` honour it too**: `nav` loads into the
pinned tab wherever it lives, `open` opens the new tab next to it — so in ITS window, not the
focused one. Verbose exec-js code: `mira exec @file.js` or `… | mira exec -` to dodge shell
quoting. `--json` gives the raw reply. Exit 0 or 1 depending on `ok`, 2 on a transport error. The
socket is `/tmp/mira.sock`, overridable with `--socket <path>` or `$MIRA_SOCKET`.
On a timeout (`--timeout <seconds>`, default 30) the CLI probes Mira once and says which case it
is: `Mira is responsive … this command itself was slow` (wait, or retry with a longer timeout), or
`Mira is frozen` with the pid. A frozen Mira has its main thread blocked: a socket `quit` cannot get
through, `sample <pid> 3` shows where it is stuck, and only killing the process recovers it, which is
the user's call (ask first). `Mira closed the connection without answering` means it quit or
crashed mid-request.
`Mira is responsive` after a timeout on `exec --tab <id>` can also mean that tab's page is stuck in
a JS loop (its renderer never answers, Mira itself is fine): do not retry `exec` on it, check
another tab still answers (`mira tabs`), and run `mira freeze --tab <id>`.

**`mira freeze` names the code that holds a stuck page** (needs the 2026-10-31 code: if `mira commands` has no `freeze-probe`, the running build predates it):

```bash
mira freeze --tab <id> --arm     # while the page still answers: enable the debugger + load recorder
mira reload --tab <id>           # then replay what freezes
mira freeze --tab <id>           # FROZEN or answers, the stacks most seen first, the source around the
                                 # top frame, and what loaded and when (--samples n, default 5)
mira freeze --tab <id> --terminate  # also abort the running script: frees the page without closing it
```

Arm first: `Debugger.enable` cannot reach a blocked main thread, so an unarmed frozen page only reports
`FROZEN` and why there is no stack, and `--arm` fails with `Debugger.enable timed out`. Arming is off by
default because it keeps the debugger enabled on that tab until it is closed, **and it can cause the very
freeze you are looking at**: a third-party module froze under an armed probe and loaded fine unarmed. So a stack from
an armed page says where the code spins, not why; compare with an unarmed run (a page that sends heartbeats
to a local server needs no debugger) before blaming anything. Whether Mira itself is the
cause is a separate question: run the same page in a bare Electron and in a real Chrome window (headless
Chrome is not a control: it froze on the same module).

Mira also recovers such a page by itself: when a page stops answering on a busy renderer within a minute
of a navigation (about 30 s frozen), a watchdog takes the camera picker's patch off that host and reloads
once, which loses what the page held; if it freezes again the host is released for good. A tab armed with
`mira freeze --arm` is left alone. `mira call list-picker-skips` shows the target profile's hosts (stored in that profile's folder, wiped by `forget` and `clear-history`), `mira call forget-picker-skip
--params '{"host":"<host>"}'` gives one its picker back.

## One profile per identity — resolve the profile BEFORE opening

Mira holds **several profiles**, one per identity (personal, work). A personal subject opens in the
personal profile, a work subject in the work profile: aiming at the wrong one lands on a login
screen while the user is already logged in right next door — or worse, loads the page with the
other identity's cookies, session and history.

**It does not sort itself out, and the trap is silent.** A socket command without a `profileId`
targets the **focused** window — and when Claude drives from a terminal, **no Mira window has
focus**: `getFocusedWindow()` returns `null` and Mira falls back to **the first open window**,
which is not necessarily the right one (`docs/socket.md`, § Targeting).

**The CLI refuses to guess.** When several profiles have an open window and no target is named,
`mira nav` and `mira open` exit with an error listing the windows and their labels, instead of
picking one. For a window or profile target, the CLI checks the window and support for
`navigate` with `tabId` without creating a temporary tab. It refuses if it cannot verify
the target. Three ways to name the target, in order of preference:

```bash
mira open <url> --profile personal  # matches the profile LABEL (or an id prefix)
mira open <url> --window <id>       # id from `mira windows`
mira open <url> --tab <id>          # or $MIRA_TAB, if a tab is already pinned
```

⚠️ **`export MIRA_TAB=…` does not survive from one Bash call to the next**: each command runs in a
fresh shell. So either `--profile`/`--tab` on **every** command, or `export … && mira …` in the
**same** call. (The session window, above, solves this for the common case.)

`mira call list-profiles` gives the labels and ids (`{ id, label, open }`), and the focused id is
often `null` — that is the root of it all.

The folder a profile's side terminal (the Kova pane running claude) starts in is a per-profile
setting: `mira call set-profile-terminal-cwd --params '{"id":"<profile>","cwd":"~/some/folder"}'`
(must exist; `""` or `null` = back to home), read back as `terminalCwd` in `list-profiles`. It
applies to the next pane created: a running pane keeps its folder until claude exits or the window closes. The user also sets it in Settings > Profiles.

A profile can exit through its own proxy (an SSH SOCKS tunnel, say) while the others stay direct:
`mira proxy --profile <p> socks5://127.0.0.1:1080`, `--clear` to go back to direct, and
`mira proxy --profile <p>` alone to MEASURE it (Chromium's `resolveProxy` answer for
https://www.linkedin.com, `--url` for another, plus each page's WebRTC policy). Socket:
`set-profile-proxy {id, proxy}` / `get-profile-proxy {id, url?}`. Only `socks5|http|https://host:port`
(socks4 is refused: it resolves DNS locally); the default profile cannot be proxied. Fail closed: a
profile whose proxy is not confirmed on its session, or whose stored value is invalid
(`proxyInvalid` in `list-profiles`), loads no page (`get-profile-proxy` says why in `blocked`), and a
dead proxy fails pages (`ERR_PROXY_CONNECTION_FAILED`), never falls back to direct. In a proxied
profile the Chrome Web Store is refused (pages, `install-extension`, `update-extensions`, and its
auto-update skips that profile), yt-dlp downloads go through the proxy (`socks5h`), and the chrome
UI gets no remote favicon or media preview. Replay the
measurement with `npm run probe:proxy` (localhost only). Details: docs/socket.md § Per-profile proxy.

**The CLI also checks that the running Mira honours the target.** Before sending the real URL, it
opens an `about:blank` at the target and looks where it lands; if the build ignores the `tabId`, it
refuses and says so, rather than load the page under another profile. Such a refusal means the fix
is in the working tree but not in the running build: a rebuild to suggest to the user, never to
launch yourself.

An unknown or locked `profileId` returns `{ok:false}` — not a crash, a refusal to read. Same logic
to target a specific window: `mira windows` gives the id, `mira tabs --window <id>` reads the right
strip, and `mira tabs --profile <p>` does both in one call. Raw socket, on a Mira built after
2026-10-08: `list-tabs` takes `profileId` and refuses any other unknown key (a stray `"profile"` used to list the focused window).

## Capturing a page as an image

`mira shot [path] [--full]` writes a PNG and prints `path  WxH  N KB  (viewport|full page)`. It is
the only way to check a rendering the DOM does not describe — a canvas, a 3D scene, a layout that
collapses.

- `WxH` is the PNG's own pixel size (on a Retina display, devicePixelRatio times the page's CSS size). Crop with those numbers; if unsure, `file <png>` or `sips -g pixelWidth -g pixelHeight <png>` gives the truth. Python's PIL is not installed on this kind of machine: `sips -c <h> <w> --cropOffset <y> <x>` crops without it.
- Without a path, the file goes to `userData/screenshots/shot-<timestamp>.png` and the CLI says
  where.
- A background tab (`-b`) can answer `Unable to capture screenshot`, `capture came back empty` or `UnknownVizError` ; the same missing layout makes `snap` come back empty and `wait --text` time out on text that sits in the app's rendered chrome (a sidebar, a menu). Run `mira call activate-tab --params '{"id":"<tab>"}'` on the tab (it must be in your own session window), then retry; or open the page in a session
  window instead (`mira nav --profile <p> <url>`, then `mira shot --profile <p>`). The CLI prints this hint after such a shot error.
- The path is made absolute from the calling shell's cwd, `~` included; the daemon refuses a
  relative path, because Mira's cwd has nothing to do with yours.
- Extension: `.png` is mandatory (added if missing, refused if different) — the bytes are PNG.
- `--full` captures the whole document through CDP. Two limits, announced rather than hidden: past
  16384 px tall the capture is cut and the result carries `clamped: true`; and nothing forces
  lazy-loading, so a page that fills in on scroll comes out with its placeholders.
- To check a local page, serve the folder then capture: Mira can open a `file://`, but a local
  server avoids origin restrictions on JS modules.

## Uploading a file into a web app — the "Upload" button can be automated

An *Upload* button opens a **native** file picker that nothing drives from the page. So do not let
it open: **intercept** the `<input type=file>` beforehand, and hand it the file yourself.

**A button that opens the native file chooser, in any frame: `mira upload <file>... --click
<target> [--frame <f>]`.** Mira switches on Chromium's file-chooser interception (CDP
`Page.setInterceptFileChooserDialog`) in every frame of the tab, really clicks the target, catches
the chooser it opens and hands it the files (`DOM.setFileInputFiles`): no macOS dialog, the page
gets a genuine `change` with the real `File`s, and Chromium reads the files from disk (no size
limit, nothing through the socket). `<target>` is `x,y`, a snap ref, something that reads as css
(`#id`, `.cls`, `[attr]`, `tag[…]`) or visible text; `--click-text` / `--click-selector` say which;
`--nth` picks among matches. It answers `<files> -> <what it clicked> (file chooser answered)`,
or fails with `no file chooser opened within 5000ms after the click` (`--timeout <ms>`) when the
click opened something else, a modal with its own button for instance: `mira snap --frame` it and
click on. `mira upload <file> --frame <f> [--selector <css>] [--nth n]` takes the same CDP path
onto an `<input type=file>` already in the DOM of that frame. A chooser that takes one file
refuses several. ⚠️ **Never `mira click` an upload button bare**: without the interception the
real macOS file dialog opens on the user's screen, and nothing on the CLI side can close it (it is
out of process, invisible to accessibility). Same build requirement as `--frame` above.

**On the top document without a click: `mira upload <file>... [--selector <css>] [--nth <n>]`.** It does step 2 below for you:
base64 in chunks (so a big file passes the exec timeout), `File` with the right name and MIME type,
`DataTransfer`, `input` + `change` events, and the React `onChange` fallback. It prints the names
and sizes the input now holds, and fails with the number of matches when the selector finds no
input. When the input already sits in the DOM (most upload forms: a "Browse…" button over a
visible or hidden input), that one command is the whole job; then `mira wait --text` on the page's
own "processing done" message. The manual recipe below stays for inputs created on click.

The recipe, in three successive execs (the page's JS context persists between them as long as you
do not reload):

1. **Patch the click**, then open the menu and click the *Files* entry. The input often does not
   exist in the DOM before that click, and is created on the fly:

```js
window.__grabbed = null;
const orig = HTMLInputElement.prototype.click;
HTMLInputElement.prototype.click = function () {
  if (this.type === 'file') { window.__grabbed = this; return; }   // the native picker never opens
  return orig.apply(this, arguments);
};
```

2. **Inject the file**: rebuild the bytes as a `Uint8Array`, turn them into a `File` **carrying the
   exact expected name**, pass it through a `DataTransfer`, then `dispatchEvent(new Event('change',
   {bubbles:true}))`. Assigning `input.files` directly is not enough, the app listens to `change`.
   **If the page does not react to that event, call the input's own React handler**: on a React
   app the dispatched `change` can be ignored (it worked once on an avatar uploader, then failed
   every time after, a reload included). The handler sits on the element:
   `const k = Object.keys(inp).find(k => k.startsWith('__reactProps')); inp[k].onChange({target: inp,
   currentTarget: inp, preventDefault(){}, stopPropagation(){}, persist(){}})`. That went through
   on the first try. Check the dialog's text afterwards; it must move on to its next step.

3. **Answer the name conflict.** On a file that already exists, the app offers "Replace / Keep
   both" — often **outside a `[role=dialog]`, as a plain banner at the bottom of the page**, so
   invisible to whoever only reads dialogs. Click the button whose `innerText` is `Replace`: it adds
   a version instead of duplicating. **Until it is clicked, nothing is uploaded**, even though the
   injection answered without error.

**Three traps seen on an online document library:**

- **`mira exec` times out at 5 seconds.** A 4.8 MB `.docx` is 6.4 MB of base64: the script ends in
  `executeJavaScript timed out`. The fix is to push the base64 in **~1.6 MB chunks** into a
  `window.__parts = []`, then finish with a short script that `join('')`s, builds the `File` and
  dispatches — with no long `await`, the page finishes the upload on its own.
- **The file list does not refresh** after the upload: it still shows the old date. `mira reload`
  then reread, otherwise you conclude a failure that is not one.
- **The only check that counts is to download the file again and reread its content.** The UI can
  show "modified 3 minutes ago" on a document holding none of our changes: an **online editor** tab
  opened earlier takes over and rewrites the file on top. Close the online editor's tab before any
  re-upload, and compare the size — neither the original's nor ours = a third party wrote.

**When the site's API refuses but the UI works.** Common on a guest share: the site answered
`403 accessDenied` on its context endpoint and on three forms of `PUT` (its REST API as well as its
Graph-style API), with a valid request digest, while the link carried `roles: ["write"]` — a guest
authenticated by one-time code has no API rights. So an API 403 does **not** prove read-only access: try the UI
before concluding.

## Traps

- **A script that clicks must report the page when it cannot find its target.** Returning a bare
  `'no <label> button'` hides whether the page already moved on (a multi-step form can advance on its
  own, or after the first field), and a run that is gated or one-shot is then spent on a blind guess.
  Find the control by normalized text (`textContent.replace(/\s+/g, ' ').trim()`, `includes`) or by
  `button[type=submit]`, and in the not-found branch return `location.href` plus the first 600 characters
  of `document.body.innerText` and the visible button labels. Read the form first (`mira snap`, or one
  read-only `exec`) to learn the step you are on before scripting a click.
- **A button label can carry icon-font characters** (private-use code points, e.g. `"Add"`),
  so `textContent === 'Add'` and `innerText.trim() === 'Add'` find nothing. Strip them first
  (`.replace(/[-]/g, '').trim()`) or use `includes`. To list the real text, print
  `[...b.textContent].map(c => c.charCodeAt(0))` instead of guessing.
- **Labels also hide runs of whitespace and newlines** (`"Cancel  at period end"`): an exact
  `textContent === '...'` match fails even without icons, so always normalize with `/\s+/g` and use
  `includes` or a regex. A button that is disabled until a form settles (debounced validation) can
  re-disable itself after the first `.click()`: wait for `!b.disabled` in the same script, or re-find it.
- **`uninstall-extension` closes every tab that extension owns** (its own app pages included): a later
  `close-tab` on those ids exits 1 ("that tab no longer exists"), so list tabs again instead of looping
  over saved ids. An app that needs its extension as a bridge ("Extension bridge timeout") is unusable
  without it: reinstall for the task, then uninstall again.
- **A Radix dropdown trigger (`aria-haspopup="menu"`, `aria-expanded="false"`) ignores a script `.click()`
  and synthetic pointer events** (`exec` clicks are untrusted), and in a background tab (`-b`) `mira click`
  does not land either. Focus the trigger and dispatch `new KeyboardEvent('keydown', {key: 'ArrowDown',
  code: 'ArrowDown', bubbles: true, cancelable: true})`: the menu opens (`aria-expanded` is read before
  the re-render, so it still prints `false`; check `[role=menuitem]` after a second).
- **A header button of a widget (assistant, chat, support panel) that `mira click` reports as clicked but that opens no panel, in a `-b` tab, is not proof the panel does not exist.** Before concluding it is missing, redo the click in a hidden tab of the user's own window (§ "What to do when input is dropped", step 2) and re-read the page text.
- **`click` takes one target: `--selector` plus `--text` is refused**, and `--text` alone can land on a heading that carries the same words as the button (a confirm dialog titled "Delete App" with a "Delete App" button). Use `mira snap` and click the ref, or `--selector 'button'` with `--nth n`.
- **`click --text` also matches an `<input type=submit|button|reset>` by its `value`.** Older builds answered `no match` on such a button (a login "Sign in" submit); on those, use `--selector 'input[type=submit]'`.
- **`click --text` reads visible text only.** An icon-only button carries its name in `aria-label`
  or `title`, so `click --text 'Toggle comments'` answers `no match` while the control sits right
  there: use `click --selector "button[aria-label='Toggle comments']"`. `snap` lists such a button
  as `"button"` or `"?"`, which is the tell that its name is not in the DOM text. The same holds for a
  link or a `div` acting as a button (a Back arrow, a list row whose label is an `aria-label`): the
  answer is `no match` even when the element is on screen, and newer builds say the text sits in an
  `aria-label`/`title`. Use `--selector '[aria-label=Back]'`, or the `snap` ref. When several elements
  share the attribute (a hidden twin), pick the shown one in `exec` (`.find((x) => x.offsetParent)`).
- **A password input in a third-party UI can read as bullets** (`•••`) until its reveal toggle
  (`[aria-label^="Show or hide password"]`) is clicked: `input.value` then holds the mask, not the
  secret, so a hash or a comparison of it is wrong without any error. Reveal first, read, re-hide.
- **A login page can hold several forms with an email input** (sign in plus "create a password" or "forgot password"), so `document.querySelector('input[type=email]')` returns the first one in the DOM, which may be the wrong form: the script reports success, the right form stays empty and its submit button stays disabled. Before scripting a fill, list the candidates (`[...document.querySelectorAll('input')].map(i => [i.type, i.id, i.closest('form')?.id])`) and target the field by id, or scope the lookup to the form that holds the password input (`pwd.closest('form').querySelector('input[type=email],input[type=text]')`). Check the submit button's `disabled` state afterwards instead of trusting a `clicked` return.
- **A disabled button says why in a tooltip, never in the page text: `mira hover` its trigger, then read
  `[role=tooltip]`.** (Base UI marks the trigger `[data-base-ui-tooltip-trigger]`.) If no tooltip
  shows, fire the pointer events on the trigger itself and read it again:
  `mira exec "(() => { const s = document.querySelector('[data-base-ui-tooltip-trigger]'); const r = s.getBoundingClientRect(); const o = {bubbles: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, pointerType: 'mouse', isPrimary: true}; for (const e of ['pointerover', 'pointerenter', 'pointermove']) s.dispatchEvent(new PointerEvent(e, o)); return 'hovered'; })()"`,
  then read `[role=tooltip]`. Guessing the reason instead costs several wrong fixes in a row.
- **Calling `mira` from an app or a launchd job, not a terminal**: `~/.local/bin/mira` is a node script
  (`#!/usr/bin/env node`), and such callers get launchd's bare PATH, where node is not: it fails with
  `env: node: No such file or directory`, which a caller that hides stderr sees as an empty answer. Give
  it the login shell's PATH (`zsh -lc 'printf %s "$PATH"'`, read once). And `tabs --json` is large
  (favicons in base64): read stdout while the process runs, never after it exits, or the pipe fills and
  both sides wait (both bugs were hit at once by a native app reading Mira's context).
- Every request without a `tabId` binds to the focused window **at call time**: flaky with several
  windows, prefer an explicit `tabId`. Also true of `nav`/`open`: with no pinned tab (and no session
  window), they target the focused window.
- **An `exec` sent right after a click that navigates can hit a page with no body** (`TypeError: Cannot read properties of null (reading 'innerText')` on `document.body.innerText`): the old document is gone and the new one has not parsed yet. The click went through, so do not redo it. Run `mira wait --selector body` (or `--host <site>` / `--text <expected>`) before the read (`body` and `html` skip the non-zero-box check, so this also works in a `-b` tab; any other selector still needs a box and times out there; a Mira built before 2026-12-02 lacks the exemption and `wait --selector body` times out in a `-b` tab, e.g. on a Google password challenge: check with `ls -l /Applications/Mira.app/Contents/Resources/app.asar`, fall back to `wait --text`/`--host` or a plain `exec`, and rebuild with `./bin/build.sh` when the user agrees), never a blind `sleep`. The same crash follows `nav` + `wait --host`: a site that redirects through an identity provider on the same registrable domain (`example.com` → `login.example.com`) satisfies `--host` on the first hop, then the document is replaced. Chain `wait --host <site>` with `wait --selector body` (or `--text <something only the final page has>`) before the first `exec`.
- **A single-page app that ignores `mira nav` and in-page clicks** (`nav` answers `ok:true`, the URL stays on the same sub-page, `click --text` on the menu does nothing, even `location.assign` times out on `wait --url`) is stuck: stop retrying, `mira close-tab` it and `mira open <url> -b --profile "<label>"` a fresh tab on the target URL.
- **`mira wait` is a condition, not a delay**: `mira wait 3` is refused (`wait needs --selector, --text, --url or --host`), and with `>/dev/null 2>&1` that refusal vanishes, so the next `exec` runs on a half-rendered page. After a `reload`/`nav` on a SPA, `body` exists long before the content: `mira wait --selector <the element you are about to read> --timeout 15000` (e.g. `textarea` for a form; a page already submitted or published is often read-only with no textarea, so the wait times out: read the page text with `exec` first to learn which state it is in, or wait on the `--text` of the expected state), then `exec`. A script that parses the result and indexes into it should check the count first.
- **`exec` has a 5000ms `executeJavaScript` ceiling**: an expression that returns a `Promise` waiting that long or longer (`await new Promise(r => setTimeout(r, 5000))`) fails with `executeJavaScript timed out after 5000ms`, whatever the delay. Never wait inside `exec`: wait in the shell, or use `mira wait --selector/--text --timeout <ms>`, then run a synchronous `exec` that reads the result.
- On a Chromium error page `location.href` is the whole `data:text/html,…` URL, encoded and very long: read `document.location.protocol` or `mira tabs` (url column) instead, and `mira reload --tab <id>` retries the failed url.
- An asleep tab (lazy-load, discard, auto-sleep; `z` in `mira tabs`) makes page-bound commands fail
  (`tab is asleep`). `mira reload --tab <id>` wakes it without switching the window to it, then
  `mira wait --tab <id> --host <site>` before the next `exec`; `select-tab` wakes it too, but makes
  it the visible tab. A tab can also be asleep right after a redirect (seen after an OAuth
  consent page, and after `mira nav` to a login page followed by a SSO click such as `Continue with Google`; cause not established): when an `exec` chained after a click that navigates answers
  `tab is asleep`, the click itself went through, so wake the tab and read the result instead of
  redoing the click. Seen again with `activate-tab` on a background tab right after a cross-origin navigation: `mira reload` wakes it but reloads the stored url, which may have lost a one-shot callback query string, so for a flow whose result lives in that query, read the url (`mira tabs`) before the tab can sleep, or open the callback in the foreground. `exec` never wakes a tab on its own (waking races the page load). Waking reloads the stored url, so form state typed into an asleep tab is already gone: re-fill after waking, and read the page before assuming a half-filled form survived. Auto-sleep puts a loaded tab to sleep once it has gone 12 h (setting:
  `get-auto-sleep` / `set-auto-sleep`, Settings > Tabs) without being on screen (counted from its
  opening if it never was), except the active, pinned, keep-awake and
  audible tabs and a page holding typed, unsent text; `mira call auto-sleep --params
  '{"dryRun":true}'` lists what the next sweep would take.
  To keep a tab from ever sleeping, `mira call set-tab-awake --params '{"tabId":"<id>","keepAwake":true}'`
  (or `mira call set-tab-awake --tab <id> --params '{"keepAwake":true}'`): it also wakes an asleep
  tab, and resolves the id across every window, so a `z` tab listed by `mira tabs` is accepted.
- **A page that opens another app (`notion://…`, `claap://…`) may be waiting for the user.** A scheme Mira does not know yet raises a native dialog only the user can answer, held back while Mira is in the background: the page just looks stuck, and no command answers it. Tell the user. Never run `allow-external-scheme` on your own: it allows that scheme for every site and every profile, for good (`list-external-schemes` shows what is allowed).
- **Never press `Escape` to dismiss a browser-extension overlay (password-manager autofill popup) inside a modal.** The key reaches the page, which closes the modal itself and drops everything typed in it (a payment-provider verification modal lost its filled form this way, forcing the whole verification again). Dismiss the overlay by clicking a neutral spot inside the modal (its title), or ignore it and continue. After any key press in a modal, re-read the modal before the next step, and guard the read (`document.querySelector('[role=dialog]')?.innerText`): a bare `document.body.innerText` pipeline throws on `undefined` once the modal is gone.
- **A poll for "step X is ready" must read the modal's own text, not `document.body.innerText`.** The page behind a modal keeps its text (a settings row labelled "Authenticator app" matched a poll meant for the modal's 2FA step and reported ready too early). Scope the check to `[role=dialog]` (or the frame), and prefer an element only the target step has (`mira wait --selector '[role=dialog] input[autocomplete=one-time-code]'`).
- **`executeJavaScript timed out after 5000ms` on every `exec` right after waking a tab (or after a `location.href=` to an internal host) usually means the host is unreachable, not that Mira is stuck**: the reloaded page never finished loading. Before retrying, check the network path (VPN / private-network client status, then `curl -s -m 5 -o /dev/null -w '%{http_code}\n' <host>`; exit 28 = unreachable) and read the tab's url with `mira tabs`. Reconnect the network, then `mira reload --tab <id>` again. When Mira can tell, the timeout message itself now ends with the cause ("the page is still loading" or "the tab shows Mira's error page: the load of <url> failed").
- **A background tab opened with `mira open -b` can sit on a "Please wait…" interstitial and fall asleep** before it resolves (seen with an email-verification link): `activate-tab` then answers `tab is asleep`. Wake it with `mira reload --tab <id>`, then `mira wait --tab <id> --text <expected text>`; for a one-shot link that may be consumed on load, open it in the foreground (`mira open <url>` without `-b`) instead.
- **Every tab carries three ages** (columns between the id and the title, in this order): since it
  opened, since it was last visited, since its page last changed — `3d`, `4h`, or `-` when the data
  is missing (a tab never looked at, or restored from a session older than the feature). In JSON
  (`--json` / `list-tabs`): `openedAt` / `lastActiveAt` / `updatedAt`, in epoch ms or `null`. That
  is how to spot what has been lying around before suggesting a close — a `-` in last-visited is
  NOT a fresh tab, it is a tab never opened.
- **Which tab made a sound**: `mira call list-audio-history` returns the open tabs (all profiles)
  that played sound, currently playing first then most recent first (`lastAudibleAt`, epoch ms, set
  at the start and end of the sound, persisted). Same list in Settings → Audio.
- By default `mira tabs` only lists the focused window, but no tab is out of reach: `mira windows`
  gives the ids, `mira tabs --window <id>` reads any strip. An unknown id fails
  (`unknown window: <id>`) instead of falling back to the focused window.
- On the macOS side, a window is called `Mira — <profile>` (Mission Control, Window menu, System
  Events). They were all called `Electron` before 2026-08-28, so an old recipe that targets a
  window by index in AppleScript is stale: go through `mira focus --window <id>`.
- **Extract a page's text in one go, never in slices.** Return the `innerText` in a single call, no
  `slice()`. Cutting "to be safe" creates a false need for a patch (a second script to fetch the
  end), doubles the calls and misses content. Only split if the page is truly huge, and say so
  explicitly.
- **A virtualized page is the exception: one `innerText` returns only the rendered blocks.** Notion
  (public `*.notion.site` pages included) unmounts blocks outside the viewport, so a single
  `document.body.innerText` holds the visible slice, not the page, and two reads taken at different
  scroll positions differ (a `diff` of them exits 1 for that reason, not because a read failed). Tell:
  the text ends mid-page, or a second read returns other blocks. Scroll step by step
  (`window.scrollBy(0, innerHeight)` or the page's own scroller, a `div` with `overflow: auto`, since
  `window` may not be the one that moves), collect the text after each step into one array keyed by
  block, and dedupe on the overlap. Never conclude "the page ends here" from one read.
- **Type text into a field with `mira type <ref> <text>` (after a `mira snap`), not N `press`
  calls.** A 250-character sentence is 250 round trips with `press`, several minutes; `type` is one
  call that clicks the field for real, selects what is there and inserts the text through CDP.
  **`document.execCommand('insertText', false, '<text>')` is the fallback**, for a field `snap`
  does not see (iframe, closed shadow root): it works on React and controlled forms (Typeform, Notion, most
  SPAs), but not everywhere. Seen on an e-mail field that turns addresses into tags: the
  text was in the DOM value, the form had not seen it and its submit button stayed disabled, while
  `mira type` followed by `mira press ,` produced the tags. So after an `execCommand`, read the
  form's state (button enabled, tag present), not the field's value. **A submit button that stays disabled after an `execCommand` on a web-component textarea needs one real keystroke**: `mira click` the field, then `mira press Space` and `mira press Backspace` (the text is unchanged, the form now sees input and enables the button; the same cure when a character counter stays at 0 after `execCommand`). ⚠️ **Setting `input.value` directly does not work** on a
  React field, even through the native `HTMLInputElement.prototype` setter followed by a
  `dispatchEvent('input')`: the value is rewritten on the next render and the field comes out
  empty, with no error. To replace the content rather than append, `t.select()` before inserting.
  `execCommand` returns `false` when the field is not really focused — the signal to click it
  first, not to retry. ⚠️ **In a cross-origin iframe, `execCommand` stays `false` even after the
  click** when `mira exec` runs in the top document. Seen on a login provider's 2FA modal. On a
  build with frames: `mira snap --frame <f>` then `mira type <ref> <text> --frame <f>`. Otherwise: `mira shot`, read the
  coordinates, `mira click --at <x,y>` (screenshot pixels), then `mira type --focused <text> --tab <id>` (`--tab` is required there too: without it a session with windows in several profiles refuses with `name one with --profile`): it
  replaces the content of whatever field has focus, iframe included, in one call. (Mira builds
  before 2026-10-20 lack `--focused`: one `mira press <char>` per character there.) ⚠️ `mira exec` times out at 5 seconds, so a huge text is still pushed in
  chunks (see the upload recipe above).
- **Never guess an `aria-label` or placeholder in a `querySelector`.** A guessed label (`[aria-label="Email addresses"]`)
  returns `null` and the script dies on the next line. Read the real attribute first: one read-only
  `exec` that returns `[...document.querySelectorAll('[contenteditable],input,textarea,[role=combobox]')].map(e => e.tagName + ' ' + (e.getAttribute('aria-label') || e.placeholder || ''))`
  (scoped to the open `[role=dialog]`), or `mira snap`.
- **`mira type <ref>` can refuse a `contenteditable` combobox** (a chip/tag input such as a Slack invite
  field). Do not fall back to `execCommand`: `mira click --selector '<css of the field>'` to focus it for
  real, then `mira type --focused <text>`, then `mira press Enter` or `,` if the field turns text into tags.
  Prefer `,` over `Enter` in a modal: `Enter` can leave the value as `a@b.co,` (a pending separator, no tag
  yet, submit still `disabled`) and the next `exec` may hit `executeJavaScript timed out after 5000ms`
  while the modal re-renders (re-run it, it is not a failure of the click). Fix: click the field again and
  `type --focused` the bare address; the tag appears and the submit label changes (`Add member` becomes
  `Add 1 member`). Judge success by the button's `disabled` and label, never by the field's value.
- **A code split over several boxes (device-code pages such as GitHub `/login/device`, OTP inputs)** takes
  only the first character with `type --focused`: the page moves focus per box and the rest is lost
  (the read-back shows `6___-____`). Do not retry the type. Set each box with the native value setter
  (`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, ch)`), dispatch an
  `input` event per box, then read the values back before clicking submit.
- **`type --focused` is ignored by `<input type=date>`**: the segmented field takes
  no inserted text. Focus the field with `mira click --selector`, then one `mira press <digit>` per digit in
  the field's own order (locale: `ddmmyyyy` or `mmddyyyy`; no separators). Judge success by the form's
  state, never by the field's value.
- **Web-component apps (Salesforce Lightning/LWC, shadow DOM everywhere)**: `snap`, `click`, `hover`, `wait` and `scroll` read
  open shadow roots; `exec` does not by itself. There, walking up with `parentElement` stops at `null` on a shadow root's first child. Climb with
  `el.parentElement || el.getRootNode().host`, and search with a recursive helper that descends into
  `el.shadowRoot` (`document.querySelector` never crosses it).
- **A tab that is not the active one in its window has no layout at all.** `innerWidth` and
  `innerHeight` read `0x0`, so `snap` returns an empty list, `click --selector` finds nothing, and
  `shot` writes a blank or absurdly narrow PNG (measured: `413×2541` and a 12 KB solid image). This is not the "covered window" case above — the window can be perfectly visible, the
  tab just is not on top of its own strip. It bites every `-b` (background) tab, which is the
  default way to work. **The fix is `mira call activate-tab --params '{"id":"<tab>"}'` on a tab of
  YOUR OWN session window**, which costs nothing (nobody is looking at that window) and never
  raises the app. Do not activate a tab in one of the user's windows: that switches what they are
  looking at. `exec` keeps working at `0x0`, which is exactly why the failure is silent — the text
  extraction succeeds and only the clicks and the screenshots come back empty. Partly: in such a
  tab, `el.innerText` on an element below `body` comes back as `""` (it depends on layout), while
  `document.body.innerText` still returns the text. Read sub-elements with `textContent` there, and
  `el.click()` from `exec` still fires the page's handlers.
- **`innerText` is `undefined` on elements that are not an `HTMLElement` (SVG nodes, `<path>`, `<use>`,
  MathML), so `els.map(e => e.innerText.trim())` over a broad selector (`[role=dialog] *`) throws
  `TypeError: Cannot read properties of undefined (reading 'trim')`.** Use
  `(e.textContent || '').trim()`, or filter `e instanceof HTMLElement` first.
- **A `mira exec` that times out at 5 s has still run in the page, and the action it fired is
  done.** The CLI gives up waiting; the JavaScript does not stop. So an `exec` that does something
  — clicking a button, submitting a form, POSTing — must never contain its own `await sleep`:
  write the waits as shell `sleep` between separate short `exec` calls. And **never retry a write
  `exec` that answered `executeJavaScript timed out`** without first reading the page: the first
  one probably worked. Measured on a web app: a loop of async execs that each slept ~7 s
  returned eleven timeouts in a row, created all eleven records anyway, and fired twice on six of
  them, leaving every task duplicated.
- **A read that needs more than 5 s (a chain of async `fetch` calls, a paginated API) is not
  awaited by `exec`: start it, store its result on `window`, poll.** The script sets
  `window.__r = "pending"`, runs the async chain without `await`ing it at top level, and ends with
  `.then(x => window.__r = x, e => window.__r = "ERR " + e); "started"`. Then
  `mira exec 'window.__r' --bare` in a shell loop, with `mira wait --text <never-present> --timeout 2000`
  as the pause, until it is no longer `"pending"`. A page navigation wipes `window`, so do not `nav`
  between the start and the last poll. Only for reads: a write started this way still must not be retried blind.

- **Reading a page's JavaScript source (bundles, chunks): `fetch()` it from the tab, not `curl`.**
  A CDN may serve brotli even when `curl` did not ask for it, so the saved file is binary, and a
  `while read url; do curl -o … ; done` loop can write nothing at all without an error. From the
  page, `fetch(url).then(r => r.text())` returns decoded text (use the async recipe above for
  several chunks, and `window.__r` to hand the text back).

- **A site behind a Cloudflare managed challenge: read the tab that is already loaded, never
  reload it.** Measured on an account dashboard the user had open: a
  same-origin `fetch()` from that tab came back `403` with the challenge page instead of the HTML;
  the same URL opened with `open -b` sat on "Performing security verification" past a 30 s
  `wait`; and a `nav` of the user's own tab, meant to refresh it, landed on the "Verify you are
  human" checkbox — which only the user may tick, so the page was lost until they came back. The
  DOM of the tab as it stands is still readable with `exec`; read
  `new Date(performance.timeOrigin)` alongside it so the answer says how old that state is.
- **A same-origin `fetch()` that answers HTML where JSON was expected (`Unexpected token '<'`, or a
  `403` whose body is a `meta refresh` / redirect to a login URL such as `/securityRealm/commenceLogin`)
  means the tab's SSO session expired.** Read `r.status` and `r.text().slice(0, 200)` before `r.json()`
  so the failure is named. Re-login in the same tab: `exec "location.href='<login url from the body>'"`,
  `sleep`, then read `location.href` and `document.title` (an SSO provider that is still signed in
  bounces back to the app on its own); only then redo the `fetch`. If it stops on a credentials or
  MFA page, that step is the user's.
- **A success toast can carry `role="dialog"` too.** After confirming a modal, `wait --selector
  '[role=dialog]' --gone` then waits on the toast ("Member removed"), and while it shows, a `click`
  on a pager button below it fails with `the target is covered`. Wait for the change itself instead
  (`wait --text 'of 112'`), then for the toast to go before paging.
- **`wait --text` matches the page's rendered `innerText`, not what `snap` lists.** A button can be in the
  snap and still time out `--text`: snap names elements by `aria-labelledby` / `aria-label` / `title` /
  `placeholder` (`jev-snapshot.js`), `--text` does a case-sensitive `includes` on `document.body.innerText`
  (`wait.ts`), so an icon button with an aria-label, a label cut by CSS `text-transform`, or text inside
  another frame never matches. When the target is already in the snap, skip the wait: `snap`, then act by
  its number; or wait on `--selector` (`[aria-label="Manage seats"]`), or add `--frame`.
- **`mira wait` right after `mira reload` can match the page being replaced.** `reload` answers
  `ok` as soon as it is sent; a `wait --text` launched next found its text "after 1ms" in the
  old document. To know the reload happened, compare `performance.timeOrigin`
  before and after, or wait for something only the new page has.

## Improving the CLI as you go

Whenever a command fails, misbehaves, is missing, or forces a workaround (falling back to the raw
socket, guessing a param name, living with a friction), **tell the user** instead of absorbing it
silently, and propose the fix in the source (`bin/mira` and `src/cli/mira-core.mjs` in the repo).

## Manual audio analysis

In the Media panel, **Analyze page audio** runs a one-off analysis of the current page.
CLI: `mira call analyze-page-audio --params '{"tabId":"<id>"}'` → `{media, count, unavailable}`.
No download, no playback started, no automatic capture hook. The analysis checks the blobs of the
audio elements present (20 sources max, total read budget 32 MB) and adds the audio sources already
seen on the network. MediaSource, expired or oversized blobs are reported as unavailable; this is
not a stream recorder.

A second click downloads a recoverable sound. By command:
`mira call download-page-audio --params '{"url":"blob:…","tabId":"<audioTabId>"}'`.
Use the `audioTabId` returned on the analysis item; the blob must still be that of an audio element
in that tab. The file goes to Downloads. Plain HTTP URLs still go through `download-media`. The
analysis does not recover the segments of a vanished stream and does not replay the page.
