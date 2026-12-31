import { describe, it, expect } from 'vitest'
import {
  formatFocus,
  parseArgs,
  resolveTabId,
  sessionTarget,
  sessionTabsTarget,
  matchProfileId,
  pickTabByUrl,
  buildExec,
  buildFreeze,
  formatFreeze,
  buildReload,
  buildPress,
  buildCall,
  buildNav,
  buildFocus,
  buildActivateTab,
  buildConsole,
  buildScreenshot,
  absolutePath,
  formatScreenshot,
  formatTabs,
  formatTabIds,
  formatAge,
  formatConsole,
  formatWindows,
  formatProfiles,
  resolveCode,
  TAB_BOUND,
  resolveTimeoutMs,
  background,
  resolveNavTarget,
  clientName,
  withClient,
  timeoutMessage,
  socketPathError,
  parseCliVersion,
  wantsCliVersion,
  execOutBody,
  isJsonText,
  profileWindow,
  userWindowForOpen,
  reusedWindowNote,
  typePlan
  // @ts-expect-error — plain-ESM sibling module, no .d.ts (the CLI ships without a build)
} from './mira-core.mjs'

describe('parseArgs', () => {
  it('reads --background / -b as a boolean flag', () => {
    expect(parseArgs(['open', 'example.com', '--background'])).toEqual({
      command: 'open',
      positionals: ['example.com'],
      flags: { background: true }
    })
    expect(parseArgs(['open', 'example.com', '-b']).flags).toEqual({ background: true })
    expect(background(parseArgs(['open', 'example.com']).flags)).toBe(false)
    expect(background(parseArgs(['open', 'example.com', '-b']).flags)).toBe(true)
  })

  it('takes the first bare token as the command, the rest as positionals', () => {
    expect(parseArgs(['exec', 'document.title'])).toEqual({
      command: 'exec',
      positionals: ['document.title'],
      flags: {}
    })
  })

  it('reads --flag value and --flag=value', () => {
    expect(parseArgs(['use', '--url', 'localhost:8000']).flags).toEqual({ url: 'localhost:8000' })
    expect(parseArgs(['use', '--url=localhost:8000']).flags).toEqual({ url: 'localhost:8000' })
  })

  it('treats known boolean flags as true even when a token follows', () => {
    // `--json tabs` must NOT swallow `tabs` as the flag value.
    const { command, flags } = parseArgs(['--json', 'tabs'])
    expect(flags).toEqual({ json: true })
    expect(command).toBe('tabs')
  })

  it('a trailing value-flag with nothing after it becomes true', () => {
    expect(parseArgs(['reload', '--tab']).flags).toEqual({ tab: true })
  })

  it('maps -n to the new-tab boolean flag', () => {
    expect(parseArgs(['nav', 'example.com', '-n'])).toEqual({
      command: 'nav',
      positionals: ['example.com'],
      flags: { 'new-tab': true }
    })
    expect(parseArgs(['nav', 'example.com', '--new-tab']).flags).toEqual({ 'new-tab': true })
  })

  it('leaves a bare - as a positional (stdin), not a short flag', () => {
    expect(parseArgs(['exec', '-'])).toEqual({
      command: 'exec',
      positionals: ['-'],
      flags: {}
    })
  })

  it('reads --version and -v as the same boolean flag, with no command', () => {
    const expected = { command: null, positionals: [], flags: { version: true } }
    expect(parseArgs(['--version'])).toEqual(expected)
    expect(parseArgs(['-v'])).toEqual(expected)
  })
})

describe('resolveTabId — precedence --tab > $MIRA_TAB > null', () => {
  it('prefers the explicit flag', () => {
    expect(resolveTabId({ flagTab: 'aaa', envTab: 'bbb' })).toBe('aaa')
  })
  it('falls back to the env var', () => {
    expect(resolveTabId({ flagTab: undefined, envTab: 'bbb' })).toBe('bbb')
  })
  it('returns null when neither is set, and treats blanks/non-strings as unset', () => {
    expect(resolveTabId({})).toBeNull()
    expect(resolveTabId({ flagTab: '  ', envTab: '' })).toBeNull()
    expect(resolveTabId({ flagTab: true as unknown as string })).toBeNull()
  })
})

describe('pickTabByUrl', () => {
  const tabs = [
    { id: 'a', url: 'https://localhost:8000/forest' },
    { id: 'b', url: 'https://example.com' },
    { id: 'c', url: 'https://localhost:8000/other' }
  ]
  it('returns the single match', () => {
    expect(pickTabByUrl(tabs, 'example.com')).toEqual({ tab: tabs[1] })
  })
  it('errors on zero matches', () => {
    expect(pickTabByUrl(tabs, 'nope')).toEqual({ error: 'no tab matching "nope"' })
  })
  it('errors on ambiguity and returns the candidates', () => {
    const r = pickTabByUrl(tabs, 'localhost:8000')
    expect(r.error).toContain('ambiguous')
    expect(r.matches).toHaveLength(2)
  })
})

describe('buildExec — a stale tabId is passed through, never swapped', () => {
  it('omits tabId when none is resolved (active tab)', () => {
    expect(buildExec('1+1', null)).toEqual({ command: 'exec-js', params: { code: '1+1' } })
  })
  it('includes the tabId so the registry fails loudly if it is gone', () => {
    expect(buildExec('1+1', 'dead-id')).toEqual({
      command: 'exec-js',
      params: { code: '1+1', tabId: 'dead-id' }
    })
  })
})

describe('buildNav — the pinned tab is the target, not the focused window', () => {
  it('omits tabId when none is resolved (active tab of the focused window)', () => {
    expect(buildNav('example.com', null)).toEqual({
      command: 'navigate',
      params: { url: 'example.com' }
    })
  })

  // The regression this closes: `nav` was the one page-bound verb that dropped
  // $MIRA_TAB, so a scripted navigation landed on the focused window's active
  // tab and overwrote it.
  it('carries the pinned tab so the navigation lands there', () => {
    expect(buildNav('example.com', 't1')).toEqual({
      command: 'navigate',
      params: { url: 'example.com', tabId: 't1' }
    })
  })

  it("keeps the tab as the new tab's neighbour under --new-tab", () => {
    expect(buildNav('example.com', 't1', { newTab: true })).toEqual({
      command: 'navigate',
      params: { url: 'example.com', newTab: true, tabId: 't1' }
    })
  })

  it('passes background only alongside newTab (it means nothing in place)', () => {
    expect(buildNav('example.com', null, { newTab: true, background: true })).toEqual({
      command: 'navigate',
      params: { url: 'example.com', newTab: true, background: true }
    })
    expect(buildNav('example.com', null, { background: true })).toEqual({
      command: 'navigate',
      params: { url: 'example.com' }
    })
  })
})

describe('buildActivateTab', () => {
  it('refuses a missing or blank tab id, naming where ids come from', () => {
    expect(buildActivateTab(undefined)).toEqual({
      error: 'focus --tab needs a tab id (from `mira tabs`)'
    })
    expect(buildActivateTab(true)).toEqual({
      error: 'focus --tab needs a tab id (from `mira tabs`)'
    })
    expect(buildActivateTab('   ')).toEqual({
      error: 'focus --tab needs a tab id (from `mira tabs`)'
    })
  })

  it('activates the trimmed tab id', () => {
    expect(buildActivateTab(' tab-7 ')).toEqual({
      command: 'activate-tab',
      params: { id: 'tab-7' }
    })
  })
})

describe('buildFocus', () => {
  it("raises Mira's last-focused window when no id is given", () => {
    expect(buildFocus(undefined)).toEqual({ command: 'focus-app' })
    expect(buildFocus(true)).toEqual({ command: 'focus-app' })
    expect(buildFocus('  ')).toEqual({ command: 'focus-app' })
  })

  it('names the window to raise', () => {
    expect(buildFocus(' win-2 ')).toEqual({
      command: 'focus-app',
      params: { windowId: 'win-2' }
    })
  })
})

describe('buildReload', () => {
  it('reloads the active tab via the plain command when no tab is pinned', () => {
    expect(buildReload(null)).toEqual({ command: 'reload' })
  })
  it('reloads a pinned tab server-side, so the error page can retry its failed url', () => {
    expect(buildReload('t1')).toEqual({ command: 'reload', params: { tabId: 't1' } })
  })
})

describe('buildConsole', () => {
  it('reads the active tab with no filters when nothing is pinned or passed', () => {
    expect(buildConsole(null)).toEqual({ command: 'get-console', params: {} })
  })
  it('targets a pinned tab and maps level/limit/since to server params', () => {
    expect(buildConsole('t1', { level: 'error', limit: '20', since: '5' })).toEqual({
      command: 'get-console',
      params: { tabId: 't1', level: 'error', limit: 20, sinceSeq: 5 }
    })
  })
  it('sends `level`, the param get-console reads, not the store field `minLevel`', () => {
    // `minLevel` is the PageConsoleQuery field the COMMAND translates into, not
    // the socket param: sent as-is it was dropped and `--level error` returned
    // INFO/WARNING lines too (2026-10-30).
    const { params } = buildConsole('t1', { level: 'error' })
    expect(params).not.toHaveProperty('minLevel')
  })
  it('ignores empty-string flags', () => {
    expect(buildConsole('t1', { level: '', limit: '' })).toEqual({
      command: 'get-console',
      params: { tabId: 't1' }
    })
  })
})

describe('execOutBody', () => {
  it('writes a string result verbatim and reports it as text, not JSON', () => {
    const body = execOutBody('https://x.test/a\n----\nSearch')
    expect(body.kind).toBe('text')
    expect(body.text).toBe('https://x.test/a\n----\nSearch\n')
    // The trap this guards: json.load on that file raises exactly what an EMPTY
    // file raises, so the CLI must say which kind it wrote (2026-10-30).
    expect(isJsonText(body.text)).toBe(false)
  })
  it('serializes a non-string result as JSON and terminates it', () => {
    expect(execOutBody([1, 2])).toEqual({ text: '[1,2]\n', bytes: 6, kind: 'json' })
    expect(execOutBody(undefined)).toEqual({ text: 'null\n', bytes: 5, kind: 'json' })
  })
  it('calls a string result that IS JSON `json`: the file is loadable, whatever its type', () => {
    expect(execOutBody('["a","b"]')).toMatchObject({ text: '["a","b"]\n', kind: 'json' })
  })
  it('reports the byte count it wrote', () => {
    expect(execOutBody('abc').bytes).toBe(4)
  })
})

describe('formatConsole', () => {
  it('notes an empty capture rather than printing blank', () => {
    expect(formatConsole([])).toBe('(no console output captured for this tab)')
    expect(formatConsole(undefined)).toBe('(no console output captured for this tab)')
  })
  it('renders one line per entry with level, source, message and origin', () => {
    const out = formatConsole([
      {
        seq: 1,
        level: 'error',
        source: 'network',
        message: '403 Forbidden',
        url: 'https://a/x',
        lineNumber: 2
      }
    ])
    expect(out).toContain('ERROR')
    expect(out).toContain('[network]')
    expect(out).toContain('403 Forbidden')
    expect(out).toContain('(https://a/x:2)')
  })
})

describe('buildCall — generic passthrough', () => {
  it('fills activate-tab id from --tab', () => {
    expect(buildCall('activate-tab', undefined, 'T1')).toEqual({
      request: { command: 'activate-tab', params: { id: 'T1' } }
    })
  })
  it('sends a bare command when there are no params', () => {
    expect(buildCall('focus-app', undefined, null)).toEqual({ request: { command: 'focus-app' } })
  })
  it('parses --params JSON', () => {
    expect(buildCall('select-tab', '{"id":"x"}', null)).toEqual({
      request: { command: 'select-tab', params: { id: 'x' } }
    })
  })
  it('injects tabId only for TAB_BOUND commands', () => {
    expect(buildCall('collect-media', undefined, 't1').request).toEqual({
      command: 'collect-media',
      params: { tabId: 't1' }
    })
    // select-tab wants `id`, not `tabId` — must not be injected.
    expect(buildCall('select-tab', '{"id":"x"}', 't1').request).toEqual({
      command: 'select-tab',
      params: { id: 'x' }
    })
    expect(TAB_BOUND.has('exec-js')).toBe(true)
    // close-tab and discard-tab take `tabId` too: without them in the set, the
    // daemon answered `missing "id" (or "tabId")` on `--tab <id>`.
    expect(buildCall('close-tab', undefined, 't1').request).toEqual({
      command: 'close-tab',
      params: { tabId: 't1' }
    })
    expect(buildCall('discard-tab', undefined, 't1').request).toEqual({
      command: 'discard-tab',
      params: { tabId: 't1' }
    })
    // set-tab-awake takes `tabId` too: the `--tab <id>` route to keep-awake used
    // to reach the daemon with no params, so only `--params '{"tabId":…}'` worked.
    expect(buildCall('set-tab-awake', '{"keepAwake":true}', 't1').request).toEqual({
      command: 'set-tab-awake',
      params: { keepAwake: true, tabId: 't1' }
    })
    // get-console is tab-bound too, so `mira get-console` respects the pinned tab.
    expect(buildCall('get-console', undefined, 't1').request).toEqual({
      command: 'get-console',
      params: { tabId: 't1' }
    })
  })
  it('does not override a tabId the caller already set', () => {
    expect(
      buildCall('exec-js', '{"code":"1","tabId":"explicit"}', 'env-tab').request.params
    ).toEqual({
      code: '1',
      tabId: 'explicit'
    })
  })
  it('errors on invalid or non-object JSON', () => {
    expect('error' in buildCall('x', '{bad', null)).toBe(true)
    expect('error' in buildCall('x', '[1,2]', null)).toBe(true)
  })
})

describe('formatAge', () => {
  it('picks one compact unit', () => {
    const now = 1_000_000_000_000
    expect(formatAge(now - 5_000, now)).toBe('5s')
    expect(formatAge(now - 5 * 60_000, now)).toBe('5m')
    expect(formatAge(now - 5 * 3_600_000, now)).toBe('5h')
    expect(formatAge(now - 5 * 86_400_000, now)).toBe('5d')
  })

  // A missing stamp must never read as "just touched", or a stale tab hides.
  it('prints a dash for a missing, invalid or future stamp', () => {
    const now = 1_000_000_000_000
    expect(formatAge(null, now)).toBe('-')
    expect(formatAge(undefined, now)).toBe('-')
    expect(formatAge(Number.NaN, now)).toBe('-')
    expect(formatAge(now + 60_000, now)).toBe('-')
  })
})

describe('formatTabIds', () => {
  it('prints bare ids one per line, the active tab first', () => {
    expect(formatTabIds([{ id: 'a' }, { id: 'b' }, { id: 'c' }], 'b')).toBe('b\na\nc')
    expect(formatTabIds([{ id: 'a' }], undefined)).toBe('a')
    expect(formatTabIds([], 'x')).toBe('')
  })
})

describe('formatTabs', () => {
  it('shows the opened / focused / changed ages, dashes when unknown', () => {
    const now = 1_000_000_000_000
    const out = formatTabs(
      [
        {
          id: 'a',
          url: 'u1',
          title: 't1',
          openedAt: now - 3 * 86_400_000,
          lastActiveAt: now - 2 * 3_600_000,
          updatedAt: null
        }
      ],
      'a',
      now
    )
    expect(out).toContain('3d')
    expect(out).toContain('2h')
    expect(out).toContain('-')
  })

  it('marks the active tab with * and the rest with a space', () => {
    const out = formatTabs(
      [
        { id: 'a', url: 'u1', title: 't1' },
        { id: 'b', url: 'u2', title: 't2' }
      ],
      'b'
    )
    const lines = out.split('\n')
    expect(lines[0].startsWith(' ')).toBe(true)
    expect(lines[1].startsWith('*')).toBe(true)
    expect(lines[1]).toContain('b')
  })

  it('marks an asleep tab (loaded===false) with z, unless it is active', () => {
    const out = formatTabs(
      [
        { id: 'a', url: 'u1', title: 't1', loaded: false },
        { id: 'b', url: 'u2', title: 't2', loaded: true },
        { id: 'c', url: 'u3', title: 't3', loaded: false }
      ],
      'c'
    )
    const lines = out.split('\n')
    expect(lines[0].startsWith('z')).toBe(true) // asleep
    expect(lines[1].startsWith(' ')).toBe(true) // loaded, not active
    expect(lines[2].startsWith('*')).toBe(true) // active wins over asleep
  })

  it('marks an audible tab with ♪ in the second column, independent of the first', () => {
    const out = formatTabs(
      [
        { id: 'a', url: 'u1', title: 't1', audible: true },
        { id: 'b', url: 'u2', title: 't2', audible: true },
        { id: 'c', url: 'u3', title: 't3' }
      ],
      'b'
    )
    const lines = out.split('\n')
    expect(lines[0].startsWith(' ♪')).toBe(true) // audible, not active
    expect(lines[1].startsWith('*♪')).toBe(true) // active AND audible
    expect(lines[2].startsWith('  ')).toBe(true) // silent
  })
})

describe('buildPress', () => {
  it('builds a press-key request with just a key', () => {
    expect(buildPress('e', null, [])).toEqual({
      request: { command: 'press-key', params: { key: 'e' } }
    })
  })

  it('includes tabId and modifiers when given', () => {
    expect(buildPress('a', 't1', ['meta', 'shift'])).toEqual({
      request: {
        command: 'press-key',
        params: { key: 'a', tabId: 't1', modifiers: ['meta', 'shift'] }
      }
    })
  })

  it('errors on a missing key', () => {
    expect(buildPress('', null, [])).toEqual({ error: 'press needs a key' })
  })
})

describe('formatWindows', () => {
  it('marks the focused window with * and shows profile + tab count', () => {
    const out = formatWindows([
      { windowId: 'w1', profileId: 'default', tabCount: 3, focused: false },
      { windowId: 'w2', profileId: 'perso', tabCount: 7, focused: true }
    ])
    const lines = out.split('\n')
    expect(lines[0].startsWith(' ')).toBe(true)
    expect(lines[0]).toContain('tabs=3')
    expect(lines[1].startsWith('*')).toBe(true)
    expect(lines[1]).toContain('w2')
  })
})

describe('formatProfiles', () => {
  it('marks an open profile with * and shows the id prefix --profile takes', () => {
    const out = formatProfiles([
      { id: 'abcdef12-0000-0000-0000-000000000000', label: 'perso', open: true },
      { id: '12345678-0000-0000-0000-000000000000', label: 'work', open: false }
    ])
    const lines = out.split('\n')
    expect(lines[0].startsWith('*')).toBe(true)
    expect(lines[0]).toContain('abcdef12')
    expect(lines[1].startsWith(' ')).toBe(true)
    expect(lines[1]).toContain('closed')
  })
})

describe('TAB_BOUND includes press-key', () => {
  it('so a generic call injects the resolved tabId', () => {
    expect(TAB_BOUND.has('press-key')).toBe(true)
  })
})

describe('resolveCode', () => {
  const io = { readStdin: () => 'from-stdin', readFile: (p: string) => `file:${p}` }
  it('uses the positional as literal code', () => {
    expect(resolveCode('document.title', io)).toEqual({ code: 'document.title' })
  })
  it('reads stdin for -', () => {
    expect(resolveCode('-', io)).toEqual({ code: 'from-stdin' })
  })
  it('reads a file for @path', () => {
    expect(resolveCode('@/tmp/x.js', io)).toEqual({ code: 'file:/tmp/x.js' })
  })
  it('errors when nothing is given', () => {
    expect('error' in resolveCode(undefined, io)).toBe(true)
  })
})

describe("absolutePath — resolved in the caller's shell, never in Mira", () => {
  const env = { cwd: '/work/shots', home: '/Users/me' }

  it('leaves an absolute path alone', () => {
    expect(absolutePath('/tmp/page.png', env)).toBe('/tmp/page.png')
  })

  it('expands a leading ~ (a quoted one survives the shell)', () => {
    expect(absolutePath('~/Downloads/page.png', env)).toBe('/Users/me/Downloads/page.png')
    expect(absolutePath('~', env)).toBe('/Users/me')
  })

  it("hangs a relative path off the calling shell's cwd", () => {
    expect(absolutePath('page.png', env)).toBe('/work/shots/page.png')
    expect(absolutePath('./page.png', env)).toBe('/work/shots/page.png')
  })
})

describe('buildScreenshot', () => {
  const env = { cwd: '/work', home: '/Users/me' }

  it('sends no path at all when none was given (the daemon defaults it)', () => {
    expect(buildScreenshot(undefined, null, env)).toEqual({
      request: { command: 'screenshot', params: {} }
    })
  })

  it('makes the path absolute and carries the pinned tab', () => {
    expect(buildScreenshot('shot.png', 'tab-9', env).request.params).toEqual({
      path: '/work/shot.png',
      tabId: 'tab-9'
    })
  })

  it('only sets fullPage when asked, as a real boolean', () => {
    expect(buildScreenshot(undefined, null, { ...env, full: true }).request.params).toEqual({
      fullPage: true
    })
    expect(buildScreenshot(undefined, null, env).request.params.fullPage).toBeUndefined()
  })

  it('refuses a flag-looking path instead of writing "-o.png"', async () => {
    const { buildLineRequest } = await import('./mira-core.mjs')
    const r = buildLineRequest(['shot', '--full', '-o', '/tmp/x.png'], { cwd: '/work', home: '/Users/me' })
    expect(r.error).toMatch(/positional/)
  })
})

describe('formatScreenshot', () => {
  it('reads as one line: where, how big, what scope', () => {
    expect(formatScreenshot({ path: '/tmp/a.png', width: 1280, height: 720, bytes: 51200 })).toBe(
      '/tmp/a.png  1280×720  50 KB  (viewport)'
    )
  })

  it('flags a capture too narrow to be a laid-out page', () => {
    const line = formatScreenshot({ path: '/tmp/a.png', width: 237, height: 2585, bytes: 1024, fullPage: true })
    expect(line).toContain('NARROW')
    expect(line).toContain('activate-tab')
  })

  it('says out loud when the page was cut off', () => {
    const line = formatScreenshot({
      path: '/tmp/a.png',
      width: 1280,
      height: 16384,
      bytes: 1024,
      fullPage: true,
      clamped: true
    })
    expect(line).toContain('full page')
    expect(line).toContain('CUT OFF')
  })
})

describe('TAB_BOUND includes screenshot', () => {
  it('so `mira call screenshot` targets the pinned tab like the shorthand does', () => {
    expect(TAB_BOUND.has('screenshot')).toBe(true)
    expect(buildCall('screenshot', undefined, 'tab-3').request.params).toEqual({ tabId: 'tab-3' })
  })
})

describe('formatFocus', () => {
  const tab = {
    windowId: 'w1',
    profileId: 'default',
    profileLabel: 'pro: acme',
    tabId: 't1',
    url: 'https://app.trykondo.com/',
    title: 'Kondo',
    folderId: null,
    folderTitle: null
  }

  it('shows the profile, the title and the url', () => {
    const line = formatFocus(tab)
    expect(line).toContain('[pro: acme]')
    expect(line).toContain('Kondo')
    expect(line).toContain('https://app.trykondo.com/')
  })

  it('adds the folder when the tab is in one', () => {
    expect(formatFocus({ ...tab, folderId: 'f1', folderTitle: 'Prod' })).toContain(
      '[pro: acme / Prod]'
    )
  })

  it('prints leaving the browser as an event of its own', () => {
    expect(formatFocus(null)).toContain('not frontmost')
  })
})

describe('resolveTimeoutMs', () => {
  it('defaults to 30 seconds', () => {
    expect(resolveTimeoutMs({})).toBe(30000)
  })

  it('reads --timeout in seconds (a human typing a master password needs more)', () => {
    expect(resolveTimeoutMs({ timeout: '300' })).toBe(300000)
  })

  it('falls back on junk, zero and a bare flag', () => {
    expect(resolveTimeoutMs({ timeout: 'soon' })).toBe(30000)
    expect(resolveTimeoutMs({ timeout: '0' })).toBe(30000)
    expect(resolveTimeoutMs({ timeout: '-5' })).toBe(30000)
    expect(resolveTimeoutMs({ timeout: true })).toBe(30000)
  })
})

describe('resolveNavTarget — nav/open never guess a window across profiles', () => {
  const perso = { windowId: 'w-perso', profileId: 'p-perso', tabCount: 3, focused: false }
  const pro = { windowId: 'w-pro', profileId: 'p-pro', tabCount: 9, focused: false }

  it('lets a pinned tab decide, without consulting the windows', () => {
    expect(resolveNavTarget([perso, pro], { tabId: 't1' })).toEqual({ windowId: null })
  })

  it('stays out of the way when a single profile is open', () => {
    expect(resolveNavTarget([perso], {})).toEqual({ windowId: null })
  })

  it('refuses to pick when several profiles are open and nothing is named', () => {
    const r = resolveNavTarget([pro, perso], {})
    expect(r.error).toMatch(/refusing to guess a window/)
    expect(r.error).toContain('w-pro')
    expect(r.error).toContain('w-perso')
  })

  it('accepts an explicit --window', () => {
    expect(resolveNavTarget([pro, perso], { windowFlag: 'w-perso' })).toEqual({
      windowId: 'w-perso'
    })
  })

  it('rejects an unknown --window instead of falling back', () => {
    expect(resolveNavTarget([pro, perso], { windowFlag: 'nope' })).toEqual({
      error: 'unknown window: nope'
    })
  })

  it('resolves --profile by id prefix', () => {
    expect(resolveNavTarget([pro, perso], { profileFlag: 'p-per' })).toEqual({
      windowId: 'w-perso'
    })
  })

  it('resolves --profile by label, so no one has to carry a UUID', () => {
    const labels = { 'p-perso': 'perso: owner@example.com', 'p-pro': 'pro: acme' }
    expect(resolveNavTarget([pro, perso], { profileFlag: 'perso' }, labels)).toEqual({
      windowId: 'w-perso'
    })
  })

  it('names profiles by label in the refusal, not by UUID', () => {
    const labels = { 'p-perso': 'perso: owner@example.com', 'p-pro': 'pro: acme' }
    const r = resolveNavTarget([pro, perso], {}, labels)
    expect(r.error).toContain('pro: acme')
    expect(r.error).toContain('perso: owner@example.com')
  })

  it('reports an unknown profile', () => {
    expect(resolveNavTarget([pro, perso], { profileFlag: 'zzz' })).toEqual({
      error: 'no open window for profile: zzz'
    })
  })

  it('asks for a window when one profile holds several', () => {
    const perso2 = { windowId: 'w-perso-2', profileId: 'p-perso', tabCount: 1, focused: false }
    const r = resolveNavTarget([perso, perso2, pro], { profileFlag: 'p-perso' })
    expect(r.error).toMatch(/several windows/)
    expect(r.error).toContain('w-perso-2')
  })

  it('refuses an ambiguous --profile that spans two profiles', () => {
    const labels = { 'p-perso': 'perso: mail', 'p-pro': 'pro: acme' }
    const r = resolveNavTarget([pro, perso], { profileFlag: 'p-' }, labels)
    expect(r.error).toMatch(/matches several profiles/)
  })
})

describe('sessionTarget', () => {
  const env = { CLAUDE_CODE_SESSION_ID: 'sess-1', CLAUDE_PID: '4242' }

  it('sends the session id and pid for a tab verb', () => {
    expect(sessionTarget({ command: 'exec', env })).toEqual({ sessionId: 'sess-1', pid: 4242 })
    expect(sessionTarget({ command: 'open', env })).toEqual({ sessionId: 'sess-1', pid: 4242 })
  })

  it('sends the snap verbs to the session window, aliases included', () => {
    // `snap`, `type` and `select` are CLI names, not registry names: without them
    // here, `mira snap` read the user's focused tab while `exec` read the session's.
    for (const command of ['snap', 'snapshot', 'type', 'select', 'upload', 'frames']) {
      expect(sessionTarget({ command, env })).toEqual({ sessionId: 'sess-1', pid: 4242 })
    }
  })

  it('stays out outside a Claude Code session or when opted out', () => {
    expect(sessionTarget({ command: 'exec', env: {} })).toBeNull()
    expect(
      sessionTarget({ command: 'exec', env: { ...env, MIRA_NO_SESSION_WINDOW: '1' } })
    ).toBeNull()
  })

  it('lets an explicit target win', () => {
    expect(sessionTarget({ command: 'exec', tabId: 't1', env })).toBeNull()
    expect(sessionTarget({ command: 'open', flags: { window: 'w1' }, env })).toBeNull()
    const flags = { params: '{"tabId":"t1","level":"warning"}' }
    expect(sessionTarget({ command: 'call', positionals: ['get-console'], flags, env })).toBeNull()
    // A params object without a tab still lands in the session window.
    expect(
      sessionTarget({ command: 'call', positionals: ['exec-js'], flags: { params: '{}' }, env })
    ).toMatchObject({ sessionId: 'sess-1' })
    // close-tab names its target `id`, close-window names it `windowId`: both
    // say which window is meant, so neither opens a session window.
    expect(
      sessionTarget({
        command: 'call',
        positionals: ['close-tab'],
        flags: { params: '{"id":"t1"}' },
        env
      })
    ).toBeNull()
    expect(
      sessionTarget({
        command: 'call',
        positionals: ['close-tab'],
        flags: { params: '{"windowId":"w1"}' },
        env
      })
    ).toBeNull()
  })

  it('never opens a window for a verb that does not target a tab', () => {
    expect(sessionTarget({ command: 'windows', env })).toBeNull()
    // tabs / use find the USER's pages: they keep reading the focused window.
    expect(sessionTarget({ command: 'tabs', env })).toBeNull()
    expect(sessionTarget({ command: 'use', env })).toBeNull()
    expect(sessionTarget({ command: 'done', env })).toBeNull()
    expect(sessionTarget({ command: 'call', positionals: ['list-profiles'], env })).toBeNull()
    expect(sessionTarget({ command: 'list-profiles', env })).toBeNull()
  })

  it('counts call / a bare registry name only when the command takes a tab', () => {
    expect(sessionTarget({ command: 'call', positionals: ['exec-js'], env })).toMatchObject({
      sessionId: 'sess-1'
    })
    expect(sessionTarget({ command: 'screenshot', env })).toMatchObject({ sessionId: 'sess-1' })
  })

  it('drops a junk pid rather than sending it', () => {
    expect(
      sessionTarget({ command: 'exec', env: { CLAUDE_CODE_SESSION_ID: 's', CLAUDE_PID: 'x' } })
    ).toEqual({
      sessionId: 's'
    })
  })
})

describe('sessionTarget with --profile', () => {
  it('keeps the session window and carries the profile to resolve', () => {
    const env = { CLAUDE_CODE_SESSION_ID: 's' }
    expect(sessionTarget({ command: 'open', flags: { profile: 'perso' }, env })).toEqual({
      sessionId: 's',
      profileFlag: 'perso'
    })
  })
})

describe('matchProfileId', () => {
  const profiles = [
    { id: 'default', label: 'pro: acme' },
    { id: '9454-aaaa', label: 'perso: owner@example.com' },
    { id: '9cfa-bbbb', label: 'pro: Globex' }
  ]

  it('matches a label piece or an id prefix', () => {
    expect(matchProfileId(profiles, 'perso')).toEqual({ id: '9454-aaaa' })
    expect(matchProfileId(profiles, '9cfa')).toEqual({ id: '9cfa-bbbb' })
  })

  it('refuses zero or several matches', () => {
    expect(matchProfileId(profiles, 'nope')).toMatchObject({
      error: expect.stringContaining('no profile')
    })
    expect(matchProfileId(profiles, 'pro')).toMatchObject({
      error: expect.stringContaining('several')
    })
  })
})

describe('sessionTabsTarget', () => {
  const env = { CLAUDE_CODE_SESSION_ID: 'sess-1' }

  it("targets the calling session's window", () => {
    expect(sessionTabsTarget({ flags: { session: true }, env })).toEqual({ sessionId: 'sess-1' })
  })

  it('passes --profile through to pick among the session windows', () => {
    expect(sessionTabsTarget({ flags: { session: true, profile: ' perso ' }, env })).toEqual({
      sessionId: 'sess-1',
      profileFlag: 'perso'
    })
  })

  it('refuses outside a Claude session and with --window', () => {
    expect(sessionTabsTarget({ flags: { session: true }, env: {} })).toHaveProperty('error')
    expect(sessionTabsTarget({ flags: { session: true, window: 'w1' }, env })).toEqual({
      error: 'tabs: --session and --window conflict'
    })
  })

  it('--session is a boolean flag: it never swallows the next word', () => {
    expect(parseArgs(['tabs', '--session', '--json']).flags).toEqual({ session: true, json: true })
  })
})

describe('clientName', () => {
  it('names the CLI, the Claude session and the directory', () => {
    expect(clientName({ CLAUDE_CODE_SESSION_ID: 'abc' }, '/Users/me/p')).toBe(
      'mira-cli session=abc cwd=/Users/me/p'
    )
  })

  it('puts $MIRA_CLIENT first and skips a missing session', () => {
    expect(clientName({ MIRA_CLIENT: ' mytool ' }, '/x')).toBe('mytool mira-cli cwd=/x')
  })
})

describe('withClient', () => {
  it('stamps a request that has none', () => {
    expect(withClient({ command: 'ping' }, 'me')).toEqual({ client: 'me', command: 'ping' })
  })

  it('keeps a client the request already carries', () => {
    expect(withClient({ client: 'other', command: 'ping' }, 'me')).toEqual({
      client: 'other',
      command: 'ping'
    })
  })
})

describe('timeoutMessage', () => {
  it('says the command was slow when Mira answered the probe', () => {
    const m = timeoutMessage({ timeoutMs: 30000, probe: 'answered', pid: 42 })
    expect(m).toMatch(/^timed out after 30000ms: Mira is responsive/)
    expect(m).not.toMatch(/frozen/)
  })

  it('says Mira is frozen and names the pid to sample and kill when the probe got no answer', () => {
    const m = timeoutMessage({ timeoutMs: 30000, probe: 'silent', pid: 70156 })
    expect(m).toMatch(/^timed out after 30000ms: Mira is frozen/)
    expect(m).toContain('`sample 70156 3`')
    expect(m).toContain('killing pid 70156')
  })

  it('still gives the recipe when the pid is unknown', () => {
    const m = timeoutMessage({ timeoutMs: 5000, probe: 'silent', pid: null })
    expect(m).toContain('`sample <pid> 3`')
    expect(m).toContain('killing its process')
  })
})

describe('socketPathError', () => {
  it('accepts the default path and one at the 103-byte limit', () => {
    expect(socketPathError('/tmp/mira.sock')).toBeNull()
    expect(socketPathError('/' + 'a'.repeat(102))).toBeNull()
  })

  it('refuses a path over the macOS limit, saying its size', () => {
    expect(socketPathError('/' + 'a'.repeat(103))).toMatch(
      /^socket path is 104 bytes, over the macOS limit of 103/
    )
  })
})

describe('parseCliVersion', () => {
  it("reads the version out of the CLI's package.json", () => {
    expect(parseCliVersion('{"name":"mira","version":"1.3.2"}')).toBe('1.3.2')
  })

  it('returns null on text that is not JSON, or carries no usable version', () => {
    expect(parseCliVersion('not json')).toBeNull()
    expect(parseCliVersion('{}')).toBeNull()
    expect(parseCliVersion('{"version":"  "}')).toBeNull()
    expect(parseCliVersion('{"version":42}')).toBeNull()
  })
})

describe('wantsCliVersion', () => {
  it('answers the CLI version for --version / -v alone', () => {
    expect(wantsCliVersion(null, { version: true })).toBe(true)
  })

  it('leaves a real command alone: `mira version` asks the running app, `mira type 3 -v` types -v', () => {
    expect(wantsCliVersion('version', { version: true })).toBe(false)
    expect(wantsCliVersion('type', { version: true })).toBe(false)
    expect(wantsCliVersion(null, {})).toBe(false)
  })
})

describe('profileWindow', () => {
  const windows = [
    { windowId: 'w1', profileId: 'pro' },
    { windowId: 'w2', profileId: 'perso' },
    { windowId: 'w3', profileId: 'perso' }
  ]

  it("resolves a profile's only window", () => {
    expect(profileWindow(windows, 'pro', 'pro: acme')).toEqual({ windowId: 'w1' })
  })

  it('refuses a closed profile, naming it', () => {
    expect(profileWindow(windows, 'other', 'Jane Doe')).toEqual({
      error: 'profile not open: Jane Doe [other]'
    })
  })

  it('lists the windows of a profile that has several', () => {
    expect(profileWindow(windows, 'perso')).toEqual({
      error: 'profile perso has 2 windows; pick one with --window:\n  w2\n  w3'
    })
  })
})

describe('userWindowForOpen — open/nav reuse the user window of an open profile', () => {
  const windows = [
    { windowId: 'w-pro', profileId: 'pro' },
    { windowId: 'w-perso', profileId: 'perso' },
    { windowId: 'w-session', profileId: 'perso' }
  ]

  it("picks the profile's user window, never the session's own", () => {
    expect(userWindowForOpen(windows, 'perso', 'w-session')).toBe('w-perso')
  })

  it('returns null when the profile has no user window (a session window is then created)', () => {
    expect(userWindowForOpen(windows, 'closed', null)).toBeNull()
    expect(userWindowForOpen([{ windowId: 'w-session', profileId: 'perso' }], 'perso', 'w-session')).toBeNull()
  })

  it('prefers the focused window when the profile has several', () => {
    const torn = [
      { windowId: 'a', profileId: 'perso' },
      { windowId: 'b', profileId: 'perso', focused: true }
    ]
    expect(userWindowForOpen(torn, 'perso')).toBe('b')
  })
})

describe('reusedWindowNote — the tab id stays the only uuid of `mira open ... 2>&1`', () => {
  it('shortens the window id', () => {
    const note = reusedWindowNote('16b1095d-65e8-4eef-be26-2d8142f6c3b9')
    expect(note).toContain('16b1095d')
    expect(note).not.toMatch(/[0-9a-f]{8}-[0-9a-f-]{27}/)
  })

  it('warns that a background tab in a user window has no layout', () => {
    expect(reusedWindowNote('16b1095d', true)).toContain('no layout')
    expect(reusedWindowNote('16b1095d')).not.toContain('no layout')
  })
})

describe('typePlan — by ref, or into the focused element', () => {
  it('keeps the by-ref form', () => {
    expect(typePlan(null, ['3', 'London'], {})).toEqual({
      request: { command: 'type-text', params: { ref: 3, text: 'London' } }
    })
  })

  it('--focused takes every positional as the text, no ref', () => {
    expect(typePlan('t1', ['428', '220'], { focused: true })).toEqual({
      request: { command: 'type-text', params: { focused: true, text: '428 220', tabId: 't1' } }
    })
  })

  it('refuses a missing or wrong ref without echoing the text, which may be a password', () => {
    for (const built of [
      typePlan(null, ['s3cret'], { selector: '#password' }),
      typePlan(null, ['s3cret'], {})
    ]) {
      expect('error' in built && built.error).toContain('--focused')
      expect(JSON.stringify(built)).not.toContain('s3cret')
    }
  })

  it('--focused without text is an error', () => {
    expect(typePlan(null, [], { focused: true })).toEqual({ error: 'type --focused needs <text>' })
  })
})

describe('mira freeze', () => {
  it('plans a probe, an arm, and passes its options', () => {
    expect(buildFreeze('t', { samples: '3', terminate: true })).toEqual({
      command: 'freeze-probe',
      params: { tabId: 't', samples: 3, terminate: true }
    })
    expect(buildFreeze('t', { arm: true })).toEqual({
      command: 'arm-freeze-probe',
      params: { tabId: 't' }
    })
  })

  it('renders the stack, the note and the load timeline', () => {
    const text = formatFreeze({
      probe: {
        responsive: false,
        samplesTaken: 2,
        stacks: [{ count: 2, frames: [{ functionName: 'spin', url: 'u', line: 0, column: 4 }] }],
        snippet: 'a⟦HERE⟧b',
        timeline: [{ atMs: 12, kind: 'script', url: 'u' }]
      }
    })
    expect(text).toContain('FROZEN')
    expect(text).toContain('stack seen 2x:')
    expect(text).toContain('spin  u:1:5')
    expect(text).toContain('a⟦HERE⟧b')
    expect(text).toContain('script   u')
  })

  it('tells what to do after arming', () => {
    expect(formatFreeze({ armed: true, alreadyArmed: false })).toContain('reload')
  })
})

describe('frames: --frame, mira frames, upload --click', () => {
  it('applyFrame adds the frame to page requests, as an index or a url piece', async () => {
    const { applyFrame, buildExec, buildSnapshot } = await import('./mira-core.mjs')
    expect(applyFrame(buildExec('1', 't'), '2')).toEqual({
      command: 'exec-js',
      params: { code: '1', tabId: 't', frame: 2 }
    })
    expect(applyFrame({ request: buildSnapshot(null) }, 'userCodeAppPanel')).toEqual({
      request: { command: 'snapshot', params: { frame: 'userCodeAppPanel' } }
    })
    expect(applyFrame(buildExec('1', null), undefined)).toEqual(buildExec('1', null))
    expect(applyFrame(buildExec('1', null), true)).toHaveProperty('error')
    expect(applyFrame({ request: { command: 'reload', params: {} } }, '1')).toEqual({
      error: '--frame does not apply to reload'
    })
    expect(applyFrame({ error: 'x' }, '1')).toEqual({ error: 'x' })
  })

  it('formatFrames indents by depth and flags cross-origin frames', async () => {
    const { formatFrames } = await import('./mira-core.mjs')
    expect(
      formatFrames([
        { index: 0, depth: 0, url: 'https://a/', ownTarget: false },
        { index: 1, depth: 1, url: 'https://b/panel', name: 'sandboxFrame', ownTarget: true }
      ])
    ).toBe('#0 https://a/\n  #1 https://b/panel  name=sandboxFrame cross-origin')
  })

  it('uploadClickTarget reads a point, a ref, css or text', async () => {
    const { uploadClickTarget } = await import('./mira-core.mjs')
    expect(uploadClickTarget({})).toBeNull()
    expect(uploadClickTarget({ click: '910,228' })).toEqual({ x: 910, y: 228 })
    expect(uploadClickTarget({ click: '4' })).toEqual({ ref: 4 })
    expect(uploadClickTarget({ click: '#add' })).toEqual({ selector: '#add' })
    expect(uploadClickTarget({ click: 'button[aria-label=x]' })).toEqual({ selector: 'button[aria-label=x]' })
    expect(uploadClickTarget({ click: 'Add receipt' })).toEqual({ text: 'Add receipt' })
    expect(uploadClickTarget({ 'click-text': '#1 item' })).toEqual({ text: '#1 item' })
    expect(uploadClickTarget({ 'click-selector': 'button' })).toEqual({ selector: 'button' })
    expect(uploadClickTarget({ click: 'a', 'click-text': 'b' })).toHaveProperty('error')
  })

  it('buildUploadFiles builds upload-files with a click or an input, in a frame', async () => {
    const { buildUploadFiles } = await import('./mira-core.mjs')
    expect(
      buildUploadFiles(['/d/r.pdf'], { click: 'Add receipt', nth: '2', frame: 'userCodeAppPanel' }, 't')
    ).toEqual({
      request: {
        command: 'upload-files',
        params: {
          files: ['/d/r.pdf'],
          click: { text: 'Add receipt', nth: 2 },
          tabId: 't',
          frame: 'userCodeAppPanel'
        }
      }
    })
    expect(buildUploadFiles(['/d/r.pdf'], { frame: '1', selector: 'input.x' }, null)).toEqual({
      request: { command: 'upload-files', params: { files: ['/d/r.pdf'], selector: 'input.x', frame: 1 } }
    })
    expect(buildUploadFiles([], { click: 'x' }, null)).toHaveProperty('error')
    expect(buildUploadFiles(['/a'], { click: 'x', selector: 'y' }, null)).toHaveProperty('error')
  })

  it('a batch line takes --frame, frames and upload --click', async () => {
    const { buildLineRequest } = await import('./mira-core.mjs')
    const env = { tabId: 't', cwd: '/w', home: '/h' }
    expect(buildLineRequest(['click', '--text', 'Add receipt', '--frame', '1'], env)).toMatchObject({
      request: { command: 'click', params: { text: 'Add receipt', frame: 1, tabId: 't' } }
    })
    expect(buildLineRequest(['frames'], env)).toEqual({
      request: { command: 'list-frames', params: { tabId: 't' } }
    })
    expect(buildLineRequest(['upload', 'r.pdf', '--click', '#add'], env)).toMatchObject({
      request: { command: 'upload-files', params: { files: ['/w/r.pdf'], click: { selector: '#add' } } }
    })
    expect(buildLineRequest(['reload', '--frame', '1'], env)).toHaveProperty('error')
  })
})

describe('hover, drag, scroll', () => {
  it('maps argv to requests, in a batch too', async () => {
    const { buildLineRequest, formatScroll } = await import('./mira-core.mjs')
    const env = { tabId: 't', cwd: '/w', home: '/h' }
    expect(buildLineRequest(['hover', '--text', 'Menu'], env)).toEqual({
      request: { command: 'hover', params: { text: 'Menu', tabId: 't' } }
    })
    expect(buildLineRequest(['click', '4', '--timeout', '500'], env)).toEqual({
      request: { command: 'click', params: { ref: 4, timeoutMs: 500, tabId: 't' } }
    })
    expect(buildLineRequest(['drag', '#card', 'Done', '--frame', '1'], env)).toEqual({
      request: {
        command: 'drag',
        params: { from: { selector: '#card' }, to: { text: 'Done' }, tabId: 't', frame: 1 }
      }
    })
    expect(buildLineRequest(['drag', '#card'], env)).toHaveProperty('error')
    expect(buildLineRequest(['scroll'], env)).toEqual({
      request: { command: 'scroll', params: { direction: 'down', tabId: 't' } }
    })
    expect(buildLineRequest(['scroll', 'up', '200', '--selector', '.list'], env)).toEqual({
      request: { command: 'scroll', params: { selector: '.list', direction: 'up', amount: 200, tabId: 't' } }
    })
    expect(buildLineRequest(['scroll', '--text', 'Invoices'], env)).toEqual({
      request: { command: 'scroll', params: { text: 'Invoices', tabId: 't' } }
    })
    expect(buildLineRequest(['scroll', 'down', 'far'], env)).toHaveProperty('error')
    expect(formatScroll({ moved: { x: 0, y: 0 }, box: 'page', y: 9, atBottom: true })).toBe(
      'page did not move, at the bottom'
    )
  })
})
