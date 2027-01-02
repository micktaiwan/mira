import { describe, it, expect } from 'vitest'
import { handleRequestLine, MISSING_CLIENT_ERROR, parseClient, requestIdentity } from './socket'
import { createCommandRegistry, parseTraceParams, type CommandContext } from './commands'

function setup(): {
  registry: ReturnType<typeof createCommandRegistry>
  ctx: CommandContext
  loaded: string[]
} {
  const loaded: string[] = []
  let focused = 'default'
  const ctx: CommandContext = {
    focusApp: () => {},
    quitApp: () => {},
    appVersion: () => '1.0.0',
    checkForUpdates: async () => ({ state: 'up-to-date' as const }),
    openExternalUrl: () => {},
    getSpacesState: () => ({ displays: [], window: null }),
    moveTargetWindowToSpace: () => 'noop',
    getTargetWebContents: () => ({
      loadURL: (url: string) => {
        loaded.push(url)
      },
      goBack: () => {},
      goForward: () => {},
      reload: () => {},
      reloadIgnoringCache: () => {},
      getZoomLevel: () => 0,
      setZoomLevel: () => {}
    }),
    loadUrlInTab: (url: string) => {
      loaded.push(url)
    },
    newTabNearTab: () => ({ id: 'tab-near' }),
    reloadTab: () => {},
    focusAddressBar: () => {},
    retryFailedLoad: () => false,
    startTracing: async (params) => parseTraceParams(params),
    stopTracing: async () => '/fake/traces/trace.json',
    tracingActive: () => false,
    tracingCategories: async () => [],
    getTargetProfile: () => ({ id: focused, label: focused }),
    openFindBar: () => {},
    findInPage: () => {},
    findStep: () => false,
    stopFindInPage: () => {},
    openProfile: (id: string) => {
      focused = id
      return { id, created: true }
    },
    closeProfile: (id: string) => ({ id, closed: true }),
    createProfile: (label?: string) => ({ id: 'new', label: label ?? 'Profile 2' }),
    renameProfile: (id: string, label: string) => ({ id, label }),
    deleteProfile: async (id: string) => ({ id, label: id }),
    setProfileColor: (id: string, color: string | null) => ({
      id,
      label: id,
      ...(color ? { color } : {})
    }),
    listProfiles: () => ({ profiles: [{ id: focused, label: focused, open: true }], focused }),
    listThemes: () => [],
    createTheme: (input) => ({
      id: 'x',
      name: input.name,
      background: input.background,
      text: input.text
    }),
    updateTheme: (id, patch) => ({ id, name: patch.name ?? id, background: '#000', text: '#fff' }),
    deleteTheme: (id: string) => ({ id }),
    setProfileTheme: (id: string, themeId: string | null) => ({
      id,
      label: id,
      ...(themeId ? { themeId } : {})
    }),
    setProfileTerminalCwd: (id: string, cwd: string | null) => ({
      id,
      label: id,
      ...(cwd ? { terminalCwd: cwd } : {})
    }),
    setProfileProxy: async (id: string, proxy: string | null) => ({
      id,
      label: id,
      ...(proxy ? { proxy } : {})
    }),
    setProfileAgentAccess: (id: string) => ({ id, label: id }),
    getProfileProxy: async (id: string, url: string) => ({
      id,
      proxy: null,
      proxyInvalid: null,
      applied: 'none',
      blocked: null,
      url,
      resolved: 'DIRECT',
      webrtcPolicies: []
    }),
    openSettings: () => {},
    getSettings: () => ({
      homeUrl: 'home',
      llm: { provider: 'claude-cli' },
      sidebarWidth: 240,
      skillPaneWidth: 360,
      magnifierEnabled: false,
      autoSleep: { enabled: true, idleHours: 12 },
      externalSchemes: []
    }),
    setLlmConfig: (llm) => ({
      homeUrl: 'home',
      llm,
      sidebarWidth: 240,
      skillPaneWidth: 360,
      magnifierEnabled: false,
      autoSleep: { enabled: true, idleHours: 12 },
      externalSchemes: []
    }),
    setSidebarWidth: (width) => ({
      homeUrl: 'home',
      llm: { provider: 'claude-cli' },
      sidebarWidth: width,
      skillPaneWidth: 360,
      magnifierEnabled: false,
      autoSleep: { enabled: true, idleHours: 12 },
      externalSchemes: []
    }),
    setSkillPaneWidth: (width) => ({
      homeUrl: 'home',
      llm: { provider: 'claude-cli' },
      sidebarWidth: 240,
      skillPaneWidth: width,
      magnifierEnabled: false,
      autoSleep: { enabled: true, idleHours: 12 },
      externalSchemes: []
    }),
    setHomeUrl: (url: string) => ({
      homeUrl: url,
      llm: { provider: 'claude-cli' },
      sidebarWidth: 240,
      skillPaneWidth: 360,
      magnifierEnabled: false,
      autoSleep: { enabled: true, idleHours: 12 },
      externalSchemes: []
    }),
    diskUsage: () =>
      Promise.resolve({ root: '/fake', total: 0, reclaimable: 0, entries: [], profiles: [] }),
    cookieJarForProfile: () => ({ set: () => Promise.resolve() }),
    countActiveSiteCookies: () => Promise.resolve({ url: null, count: 0 }),
    readActiveSiteCookies: () => Promise.resolve({ url: null, cookie: '', count: 0 }),
    clearProfileData: (profileId?: string) => Promise.resolve({ id: profileId ?? focused }),
    clearSiteData: () => Promise.resolve(null),
    forgetActiveSite: () => ({
      domain: null,
      closed: false,
      tabId: null,
      done: Promise.resolve({ cookiesRemoved: 0, historyRemoved: 0 })
    }),
    forgetDomain: () => Promise.resolve({ domain: null, cookiesRemoved: 0, historyRemoved: 0 }),
    getMemoryUsage: () => ({ rss: 0, processes: 1 }),
    listTabMemory: () => ({ entries: [], tabsBytes: 0, otherBytes: 0, totalBytes: 0 }),
    refreshHeavyTabs: () => Promise.resolve(new Map()),
    listAudioHistory: () => [],
    getTabCounts: () => ({ total: 0, loaded: 0, asleep: 0 }),
    analyzePageAudio: async () => ({ media: [], unavailable: 0 }),
    downloadPageAudio: async () => {},
    collectMedia: async () => [],
    downloadMedia: async () => ({ saved: 0, failed: [] }),
    downloadVideoUrl: async () => ({ saved: true, file: 'clip.mp4' }),
    getMediaStats: () => ({ count: 0, bytes: 0 }),
    setMediaGalleryOpen: (open) => ({ open: open ?? true }),
    // Downloads slice: minimal stubs, not exercised by these socket-dispatch tests.
    listDownloads: () => [],
    cancelDownload: () => false,
    openDownload: async () => false,
    revealDownload: () => false,
    clearDownloads: () => 0,
    getDownloadStats: () => ({
      active: 0,
      since: null,
      receivedBytes: 0,
      totalBytes: 0,
      unseen: 0
    }),
    // Tab slice: minimal stubs, not exercised by these socket-dispatch tests.
    newTab: (url?: string) => ({
      id: 'tab',
      title: '',
      url: url ?? 'home',
      favicon: null,
      loaded: true,
      folderId: null,
      kind: 'web' as const,
      pinned: false,
      keepAwake: false,
      audible: false,
      loading: false,
      openedAt: null,
      lastActiveAt: null,
      updatedAt: null,
      lastAudibleAt: null
    }),
    closeTab: () => ({ closed: true }),
    closeActiveTab: () => ({ closed: true, id: 'tab' }),
    duplicateActiveTab: () => ({ duplicated: true, id: 'tab', url: '' }),
    discardTab: (id: string) => ({ discarded: true, id }),
    discardActiveTab: () => ({ discarded: true, id: 'tab' }),
    wakeAllTabs: () => ({ woken: 0 }),
    sleepAllTabs: () => ({ slept: 0 }),
    selectTab: (id: string) => ({ id }),
    selectPrevTab: () => ({ id: null }),
    selectNextTab: () => ({ id: null }),
    recentTabBack: () => ({ id: null }),
    recentTabForward: () => ({ id: null }),
    reopenClosedTab: () => ({ reopened: false, id: null }),
    moveTab: (id: string) => ({ id }),
    tidyTabs: () => ({ moved: 0 }),
    moveTabToTop: () => ({ id: 'tab-1', moved: false, toIndex: 0 }),
    fileTabIntoFolder: () => ({ id: 'tab-1', filed: 'none', folderId: null }),
    detachTab: async () => ({ windowId: 'w', created: true }),
    moveTabToWindow: (_id: string, windowId: string) => ({ windowId }),
    activateTab: (id: string) => ({ windowId: 'w', id }),
    listWindows: () => [],
    setWindowFullScreen: async (fullScreen?: boolean) => ({
      windowId: 'w1',
      fullScreen: fullScreen ?? false
    }),
    setWindowMaximized: async (maximized?: boolean) => ({
      windowId: 'w1',
      maximized: maximized ?? false
    }),
    closeWindow: () => ({ windowId: 'w1', closed: true }),
    sessionWindow: async () => ({ windowId: 'w1', tabId: null, created: false }),
    findSessionWindow: () => null,
    closeSessionWindow: () => ({ windowIds: [], closed: false }),
    pinTab: (id: string) => ({ id, pinned: true }),
    unpinTab: (id: string) => ({ id, pinned: false }),
    setTabKeepAwake: (id: string, keepAwake: boolean) => ({ id, keepAwake }),
    listTabs: () => ({
      tabs: [
        {
          id: 'tab',
          title: '',
          url: 'home',
          favicon: null,
          loaded: true,
          kind: 'web' as const,
          pinned: false,
          keepAwake: false,
          folderId: null,
          audible: false,
          loading: false,
          openedAt: null,
          lastActiveAt: null,
          updatedAt: null,
          lastAudibleAt: null
        }
      ],
      activeId: 'tab',
      panelCollapsed: false
    }),
    listTabsIn: (windowId: string) => ({
      windowId,
      tabs: [],
      activeId: null,
      panelCollapsed: false
    }),
    toggleTabsPanel: (collapsed?: boolean) => ({ collapsed: collapsed ?? true }),
    showTabMenu: () => {},
    showAudioMenu: () => {},
    listNavHistory: () => ({ entries: [], activeIndex: -1 }),
    goToHistoryIndex: () => {},
    showNavHistoryMenu: () => {},
    listTabFolders: () => ({ folders: [] }),
    createTabFolder: () => ({ id: 'folder-1' }),
    renameTabFolder: () => ({ renamed: true }),
    editTabFolder: () => ({ editing: true }),
    removeTabFolder: () => ({ removed: true }),
    toggleTabFolder: (_id: string, collapsed?: boolean) => ({ collapsed: collapsed ?? true }),
    setTabFolderColor: () => ({ updated: true }),
    showFolderMenu: () => {},
    moveTabToFolder: () => ({ moved: true }),
    toggleZen: (hidden?: boolean) => ({ hidden: hidden ?? true }),
    revealTab: () => ({ revealed: false, tabId: null, showPanel: false, expandFolderId: null }),
    setPaletteOpen: (open?: boolean) => ({ open: open ?? true }),
    // Bookmark slice: minimal stubs, not exercised by these socket-dispatch tests.
    addBookmark: (url?: string, title?: string) => ({
      node: { id: 'bm', kind: 'url' as const, url: url ?? 'home', title: title ?? '' },
      created: true
    }),
    addFolder: (title: string) => ({
      node: { id: 'f', kind: 'folder' as const, title, children: [] }
    }),
    removeBookmark: () => ({ removed: true }),
    renameBookmark: (id: string, title: string) => ({
      node: { id, kind: 'url' as const, url: 'home', title }
    }),
    moveBookmark: () => ({ moved: true }),
    listBookmarks: () => ({ tree: [] }),
    openBookmark: (id: string) => ({ tabId: 'tab', url: id }),
    // History slice: minimal stubs, not exercised by these socket-dispatch tests.
    listHistory: () => [],
    searchHistory: () => [],
    clearHistory: () => ({ cleared: 0 }),
    showTooltip: () => ({ shown: true }),
    hideTooltip: () => ({ hidden: true }),
    showToast: () => {},
    // Magnifier slice: minimal stubs, not exercised by these socket-dispatch tests.
    magnifierTarget: () => null,
    getMagnifierState: () => ({ scale: 1, originX: 0, originY: 0 }),
    setMagnifierState: () => {},
    applyMagnifierClip: () => {},
    magnifierFlash: () => {},
    getMagnifierEnabled: () => false,
    setMagnifierEnabled: () => {},
    // Permissions slice: minimal stubs, not exercised by these socket-dispatch tests.
    listPermissions: () => [],
    clearPermissions: () => ({ cleared: 0 }),
    listExternalSchemes: () => ({ builtIn: [], added: [] }),
    allowExternalScheme: () => ({ builtIn: [], added: [] }),
    removeExternalScheme: () => ({ builtIn: [], added: [] }),
    encryptProfile: async (id: string) => ({ id }),
    unlockProfile: async (id: string) => ({ id }),
    lockProfile: async (id: string) => ({ id, locked: true }),
    lockAllVaults: async () => ({ locked: [] }),
    listVaults: () => ({ encrypted: [], unlocked: [] }),
    listCardVaults: () => [],
    setCardVault: async (profileId: string, appDataDir: string) => ({
      profileId,
      appDataDir,
      unlocked: false
    }),
    removeCardVault: (profileId: string) => ({ profileId }),
    cardVaultStatus: async () => ({ state: 'locked' }),
    unlockCardVault: async (profileId: string) => ({ profileId }),
    listCards: async () => ({ profileId: 'default', cards: [] }),
    deleteCard: async (_id: string) => ({ profileId: 'default', name: 'Visa 4242' }),
    saveCard: async () => ({ id: 'item-1', label: 'Visa 4242' }),
    listLogins: async () => ({ profileId: 'default', logins: [] }),
    loginCandidates: async () => ({
      profileId: 'default',
      url: 'https://example.com/login',
      host: 'example.com',
      candidates: []
    }),
    fillLogin: async () => ({
      profileId: 'default',
      url: 'https://example.com/login',
      host: 'example.com',
      candidates: []
    }),
    saveLogin: async () => ({
      id: 'login-1',
      label: 'me@example.com on example.com',
      updated: false,
      linked: false
    }),
    deleteLogin: async (_id: string) => ({ profileId: 'default', name: 'example.com' }),
    listFormMemory: () => [],
    forgetFormMemory: () => ({ profileId: 'default', removed: 0 }),
    rememberFormValue: () => ({
      profileId: 'default',
      domain: 'example.com',
      field: 'q',
      remembered: true
    }),
    suggestFormValues: () => ({
      profileId: 'default',
      domain: 'example.com',
      field: 'q',
      values: []
    }),
    openLocationSettings: () => ({ opened: true }),
    locationAuthStatus: () => 'authorized' as const,
    requestLocationAuthorization: () => 'authorized' as const,
    execJsInTab: (code: string) => Promise.resolve(`ran:${code}`),
    pressKeyInTab: () => Promise.resolve(),
    clickInTab: () => Promise.resolve({ x: 0, y: 0, target: 'stub' }),
    hoverInTab: () => Promise.resolve({ x: 0, y: 0, target: 'stub' }),
    dragInTab: () => Promise.resolve({ from: 'stub', to: 'stub', native: false }),
    typeInTab: () => Promise.resolve({ target: 'stub' }),
    waitInTab: () => Promise.resolve({ waitedMs: 0 }),
    toggleDevToolsInActiveTab: () => true,
    inspectCookiesInActiveTab: () => Promise.resolve(true),
    // Skills slice: minimal stubs, not exercised by these socket-dispatch tests.
    activeUrl: () => null,
    extractText: () => Promise.resolve(''),
    capturePage: () => Promise.resolve(null),
    typeInTerminal: () => false,
    captureTabScreenshot: () =>
      Promise.resolve({ path: '/tmp/shot.png', width: 1, height: 1, bytes: 0, fullPage: false }),
    summarize: (_prompt: string, text: string) => Promise.resolve(text),
    chat: () => Promise.resolve(''),
    // Extensions slice: minimal stubs (loadExtension async, so the socket's
    // await-a-promise path is exercisable — see the async dispatch test).
    listExtensions: () => [],
    loadExtension: (path: string) =>
      Promise.resolve({ id: 'ext-1', name: 'Fake', version: '1.0.0', path, enabled: true }),
    installExtension: (id: string) =>
      Promise.resolve({
        id,
        name: 'Fake',
        version: '1.0.0',
        path: `/extensions/${id}`,
        enabled: true
      }),
    updateExtensions: () => Promise.resolve(),
    disableExtension: (id: string) =>
      Promise.resolve({ id, name: 'Fake', version: '1.0.0', path: `/ext/${id}`, enabled: false }),
    enableExtension: (id: string) =>
      Promise.resolve({ id, name: 'Fake', version: '1.0.0', path: `/ext/${id}`, enabled: true }),
    uninstallExtension: () => Promise.resolve({ removed: true }),
    readServiceWorkerConsole: () => [],
    readPageConsole: () => [],
    // Skill pane slice: minimal stubs.
    showSkillPane: () => {},
    closeSkillPane: () => {},
    getSkillPane: () => ({ open: false, title: '', status: 'idle' as const, messages: [] }),
    writeClipboard: () => {},
    addToDictionary: () => true,
    setTerminalRect: () => {},
    terminalFocused: () => false,
    endTerminalSession: () => false,
    autoSleepNow: async () => ({ slept: [], keptForText: [] }),
    getAutoSleep: () => ({ enabled: true, idleHours: 12 }),
    listPickerSkips: () => ({ learned: [], ruledOut: [] }),
    forgetPickerSkip: () => {},
    listFramesInTab: async () => [],
    uploadFilesInTab: async () => ({ files: [], via: 'input' as const, target: '', frame: 0 }),
    armFreezeProbe: async () => ({ armed: true, alreadyArmed: false }),
    runFreezeProbe: async () => ({
      responsive: true,
      armed: false,
      samplesTaken: 0,
      stacks: [],
      timeline: []
    }),
    setAutoSleep: () => ({ enabled: true, idleHours: 12 })
  }
  return { registry: createCommandRegistry(), ctx, loaded }
}

describe('handleRequestLine', () => {
  it('dispatches a valid navigate request to the registry', () => {
    const { registry, ctx, loaded } = setup()
    const res = handleRequestLine(
      '{"client":"test","command":"navigate","params":{"url":"example.com"}}',
      registry,
      ctx
    )
    expect(res).toEqual({ ok: true, url: 'https://example.com' })
    expect(loaded).toEqual(['https://example.com'])
  })

  it('accepts "cmd" as an alias for "command"', () => {
    const { registry, ctx, loaded } = setup()
    const res = handleRequestLine(
      '{"client":"test","cmd":"navigate","params":{"url":"example.com"}}',
      registry,
      ctx
    )
    expect(res).toEqual({ ok: true, url: 'https://example.com' })
    expect(loaded).toEqual(['https://example.com'])
  })

  it('prefers "command" over "cmd" when both are present', () => {
    const { registry, ctx } = setup()
    expect(
      handleRequestLine('{"client":"test","command":"fly","cmd":"navigate"}', registry, ctx)
    ).toEqual({
      ok: false,
      error: 'Unknown command: fly'
    })
  })

  it('rejects invalid JSON', () => {
    const { registry, ctx } = setup()
    expect(handleRequestLine('{not json', registry, ctx)).toEqual({
      ok: false,
      error: 'invalid JSON'
    })
  })

  it('rejects a message with no command field', () => {
    const { registry, ctx } = setup()
    expect(handleRequestLine('{"params":{}}', registry, ctx)).toEqual({
      ok: false,
      error: 'missing "command" field'
    })
  })

  it('turns an unknown command into an error response instead of throwing', () => {
    const { registry, ctx } = setup()
    expect(handleRequestLine('{"client":"test","command":"fly"}', registry, ctx)).toEqual({
      ok: false,
      error: 'Unknown command: fly'
    })
  })

  it('resolves an async command (the socket loop awaits the promise)', async () => {
    const { registry, ctx } = setup()
    const res = await handleRequestLine(
      '{"client":"test","command":"load-extension","params":{"path":"/ext/dark-reader"}}',
      registry,
      ctx
    )
    expect(res).toEqual({
      ok: true,
      extension: {
        id: 'ext-1',
        name: 'Fake',
        version: '1.0.0',
        path: '/ext/dark-reader',
        enabled: true
      }
    })
  })
})

describe('mandatory client', () => {
  it('refuses a command that does not say who sends it', () => {
    const { registry, ctx, loaded } = setup()
    const res = handleRequestLine(
      '{"command":"navigate","params":{"url":"example.com"}}',
      registry,
      ctx
    )
    expect(res).toEqual({ ok: false, error: MISSING_CLIENT_ERROR })
    expect(loaded).toEqual([])
  })

  it('refuses a blank or non-string client', () => {
    const { registry, ctx } = setup()
    for (const client of ['""', '"   "', '42', 'null']) {
      expect(handleRequestLine(`{"client":${client},"command":"fly"}`, registry, ctx)).toEqual({
        ok: false,
        error: MISSING_CLIENT_ERROR
      })
    }
  })

  it('parseClient trims and caps the name', () => {
    expect(parseClient('  mira-cli  ')).toBe('mira-cli')
    expect(parseClient('x'.repeat(500))).toHaveLength(200)
    expect(parseClient(undefined)).toBeNull()
  })

  it('requestIdentity reads client and command, even from a refused line', () => {
    expect(requestIdentity('{"client":"a","cmd":"ping"}')).toEqual({ client: 'a', command: 'ping' })
    expect(requestIdentity('{"command":"ping"}')).toEqual({ client: null, command: 'ping' })
    expect(requestIdentity('{not json')).toEqual({ client: null, command: null })
  })
})
