import { expect, it } from 'vitest'
import type { TabInfo } from '../../preload/index.d'
import { bookmarkIndex, groupTabs, mergeRows } from './tab-display'

function tab(id: string, folderId: string | null = null): TabInfo {
  return {
    id,
    title: id,
    url: '',
    kind: 'web',
    pinned: false,
    loaded: true,
    loading: false,
    audible: false,
    favicon: null,
    folderId
  }
}

it('keeps unchanged rows and never restores a closed tab from a patch', () => {
  const rows = [tab('a'), tab('b')]
  expect(mergeRows(rows, [tab('a'), tab('gone')], true)).toBe(rows)
  const changed = mergeRows(rows, [{ ...tab('b'), audible: true }, tab('gone')], true)
  expect(changed).toHaveLength(2)
  expect(changed[0]).toBe(rows[0])
  expect(changed[1].audible).toBe(true)
  const reordered = mergeRows(rows, [tab('b'), tab('c'), tab('a')], false)
  expect(reordered[0]).toBe(rows[1])
  expect(reordered[2]).toBe(rows[0])
  expect(mergeRows(rows, [tab('b')], false)).toEqual([rows[1]])
})

it('preserves order in each section and excludes pinned tabs from folders', () => {
  const a = tab('a', '1'),
    b = tab('b'),
    c = tab('c', '1'),
    d = { ...tab('d', '1'), pinned: true }
  const groups = groupTabs([d, a, b, c])
  expect(groups.pinnedTabs).toEqual([d])
  expect(groups.looseTabs).toEqual([b])
  expect(groups.byFolder.get('1')).toEqual([a, c])
})

it('keeps the first matching favorite even across a folder boundary', () => {
  const first = { id: 'a', kind: 'url' as const, title: 'A', url: 'https://example.test' }
  expect(
    bookmarkIndex([
      { kind: 'folder', id: 'f', title: 'Folder', children: [first] },
      { ...first, id: 'b' }
    ]).get(first.url)
  ).toBe(first)
})

it('keeps pending rows addressable without displaying them on a page update', () => {
  const a = tab('a')
  const b = tab('b')
  const pending = { ...tab('tmp'), sidebarPending: true }
  const live = { ...pending, title: 'Loaded' }
  const rows = mergeRows([a, pending, b], [live], true)
  expect(rows[1]).toBe(live)
  expect(groupTabs(rows).looseTabs).toEqual([a, b])
  const shown = { ...live, sidebarPending: undefined }
  expect(groupTabs(mergeRows(rows, [a, shown, b], false)).looseTabs).toEqual([a, shown, b])
})
