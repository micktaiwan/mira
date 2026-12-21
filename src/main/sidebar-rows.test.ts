import { afterEach, expect, it, vi } from 'vitest'
import { SidebarRows } from './sidebar-rows'
import { addTabAfterInactive, closeTab, selectTab, type TabMeta } from './tab-store'

const tab = (id: string): TabMeta => ({
  id,
  title: 'Private',
  url: 'https://example.test',
  favicon: null
})
const initial = { tabs: [tab('a'), tab('b')], activeId: 'a' }

afterEach(() => {
  vi.useRealTimers()
})

it('keeps the visible order unchanged across short background opens and closes', () => {
  vi.useFakeTimers()
  const rows = new SidebarRows()
  const refresh = vi.fn()
  rows.update(initial, [], 'w')
  for (let i = 0; i < 7; i++) {
    const next = addTabAfterInactive(initial, tab('tmp'), 'a')
    rows.defer('tmp', refresh)
    expect(rows.update(next, [], 'w')).toBeNull()
    expect(rows.listed(next.tabs)).toEqual(initial.tabs)
    vi.advanceTimersByTime(280)
    expect(rows.update(closeTab(next, 'tmp'), [], 'w')).toBeNull()
  }
  vi.runAllTimers()
  expect(refresh).not.toHaveBeenCalled()
})

it('shows a surviving tab after 500ms and never defers selection or reveal', () => {
  vi.useFakeTimers()
  const rows = new SidebarRows()
  const refresh = vi.fn()
  const state = addTabAfterInactive(initial, tab('tmp'), 'a')
  rows.defer('tmp', refresh)
  rows.update(state, [], 'w')
  vi.advanceTimersByTime(499)
  expect(rows.pending('tmp')).toBe(true)
  vi.advanceTimersByTime(1)
  expect(refresh).toHaveBeenCalledOnce()
  expect(rows.pending('tmp')).toBe(false)
  rows.defer('tmp', refresh)
  rows.update(selectTab(state, 'tmp'), [], 'w')
  expect(rows.pending('tmp')).toBe(false)
  rows.defer('tmp', refresh)
  expect(rows.release('tmp')).toBe(true)
  rows.defer('tmp', refresh)
  rows.clear()
  vi.runAllTimers()
  expect(refresh).toHaveBeenCalledOnce()
})

it('records the first changed position in sidebar order without logging browsing data', () => {
  const rows = new SidebarRows()
  const folders = [{ id: 'folder', title: 'Private folder', collapsed: true }]
  const state = { ...initial, tabs: [...initial.tabs, { ...tab('c'), folderId: 'folder' }] }
  rows.update(state, folders, 'w')
  expect(rows.update(selectTab(state, 'b'), folders, 'w')).toBeNull()
  expect(rows.update({ ...state, tabs: [...state.tabs].reverse() }, folders, 'w')).toBe(
    '[mira-sidebar] window=w rows=2->2 firstChange=0 before=a after=b active=a'
  )
})
