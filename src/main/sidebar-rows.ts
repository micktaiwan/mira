import { navigableTabIds, type TabFolders } from './tab-folder-store'
import type { TabMeta, TabState } from './tab-store'

// A script often opens, reads and closes a background page in a fraction of a
// second. Delay only its sidebar row. The tab already exists at its real index
// for commands, page events and drag/drop calculations.
const ROW_DELAY_MS = 500

export class SidebarRows {
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private previous: string[] = []

  defer(id: string, refresh: () => void): void {
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id)
        refresh()
      }, ROW_DELAY_MS)
    )
  }

  pending(id: string): boolean {
    return this.timers.has(id)
  }

  listed(tabs: TabMeta[]): TabMeta[] {
    return this.timers.size ? tabs.filter((tab) => !this.pending(tab.id)) : tabs
  }

  release(id: string): boolean {
    const timer = this.timers.get(id)
    if (!timer) return false
    clearTimeout(timer)
    return this.timers.delete(id)
  }

  clear(): void {
    for (const id of this.timers.keys()) this.release(id)
  }

  // Reconcile on every structural push, including closes, transfers and
  // activation by a shortcut. Keep only ids, never page or folder contents.
  update(state: TabState, folders: TabFolders, windowId: string): string | null {
    for (const id of this.timers.keys()) {
      const tab = state.tabs.find((t) => t.id === id)
      if (!tab || id === state.activeId || tab.pinned || tab.folderId) this.release(id)
    }
    const before = this.previous
    const after = navigableTabIds(this.listed(state.tabs), folders)
    this.previous = after
    let i = 0
    while (i < before.length && before[i] === after[i]) i++
    if (i === before.length && i === after.length) return null
    return (
      `[mira-sidebar] window=${windowId} rows=${before.length}->${after.length}` +
      ` firstChange=${i} before=${before[i] ?? '-'} after=${after[i] ?? '-'}` +
      ` active=${state.activeId ?? '-'}`
    )
  }
}
