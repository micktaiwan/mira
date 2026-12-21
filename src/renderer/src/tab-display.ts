import type { TabInfo, BookmarkNode } from '../../preload/index.d'

// Ignore bookkeeping timestamps which never appear in the chrome.
function sameRow(a: TabInfo, b: TabInfo): boolean {
  return (
    a.title === b.title &&
    a.sidebarPending === b.sidebarPending &&
    a.url === b.url &&
    a.favicon === b.favicon &&
    a.loaded === b.loaded &&
    a.loading === b.loading &&
    a.waking === b.waking &&
    a.kind === b.kind &&
    a.pinned === b.pinned &&
    a.folderId === b.folderId &&
    a.audible === b.audible &&
    a.heavyBytes === b.heavyBytes
  )
}

/** A snapshot owns membership and order. A page patch can only replace rows. */
export function mergeRows(current: TabInfo[], incoming: TabInfo[], patch: boolean): TabInfo[] {
  const lookup = new Map((patch ? incoming : current).map((t) => [t.id, t]))
  let changed = !patch && incoming.length !== current.length
  const next = (patch ? current : incoming).map((row, i) => {
    const old = patch ? row : lookup.get(row.id)
    const update = patch ? (lookup.get(row.id) ?? row) : row
    const result = old && sameRow(old, update) ? old : update
    if (result !== current[i]) changed = true
    return result
  })
  return changed ? next : current
}

export function groupTabs(tabs: TabInfo[]): {
  pinnedTabs: TabInfo[]
  looseTabs: TabInfo[]
  byFolder: Map<string, TabInfo[]>
} {
  const pinnedTabs: TabInfo[] = []
  const looseTabs: TabInfo[] = []
  const byFolder = new Map<string, TabInfo[]>()
  for (const t of tabs) {
    if (t.sidebarPending) continue
    if (t.pinned) pinnedTabs.push(t)
    else if (t.folderId === null) looseTabs.push(t)
    else {
      const group = byFolder.get(t.folderId)
      if (group) group.push(t)
      else byFolder.set(t.folderId, [t])
    }
  }
  return { pinnedTabs, looseTabs, byFolder }
}

export function bookmarkIndex(tree: BookmarkNode[]): Map<string, BookmarkNode> {
  const index = new Map<string, BookmarkNode>()
  function visit(nodes: BookmarkNode[]): void {
    for (const node of nodes) {
      if (node.kind === 'url' && node.url && !index.has(node.url)) index.set(node.url, node)
      else if (node.children) visit(node.children)
    }
  }
  visit(tree)
  return index
}

/** Whether an address-bar push should overwrite the field. When the active tab
 * changed (select / close / open) we always resync, else a stale URL lingers
 * while the bar holds focus. For a same-tab push (live title/favicon) we skip
 * while focused so the user's in-progress edit is not clobbered. */
export function shouldSyncAddressBar(tabChanged: boolean, barFocused: boolean): boolean {
  return tabChanged || !barFocused
}
