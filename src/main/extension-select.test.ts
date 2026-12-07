import { describe, it, expect } from 'vitest'
import { followsExtensionSelect, needsActiveTabResync } from './extension-select'

describe('followsExtensionSelect', () => {
  it('ignores the selection the library fires while the tab is being added', () => {
    // A background open: the user is on "a", the library declares "b" active.
    expect(followsExtensionSelect({ beingAdded: true, tabId: 'b', activeId: 'a' })).toBe(false)
  })

  it('ignores it even when the added tab is the active one (the caller reports it)', () => {
    expect(followsExtensionSelect({ beingAdded: true, tabId: 'a', activeId: 'a' })).toBe(false)
  })

  it('follows an extension asking for another tab', () => {
    expect(followsExtensionSelect({ beingAdded: false, tabId: 'b', activeId: 'a' })).toBe(true)
  })

  it('does nothing for the tab that is already active', () => {
    expect(followsExtensionSelect({ beingAdded: false, tabId: 'a', activeId: 'a' })).toBe(false)
  })

  it('does nothing for a webContents that is not a tab of the window', () => {
    expect(followsExtensionSelect({ beingAdded: false, tabId: null, activeId: 'a' })).toBe(false)
  })

  it('follows a selection in a window that has no active tab yet', () => {
    expect(followsExtensionSelect({ beingAdded: false, tabId: 'a', activeId: null })).toBe(true)
  })
})

describe('needsActiveTabResync', () => {
  it('asks for a resync after a tab was added behind the active one', () => {
    expect(needsActiveTabResync({ addedTabId: 'b', activeId: 'a' })).toBe(true)
  })

  it('asks for none when the added tab is the active one', () => {
    expect(needsActiveTabResync({ addedTabId: 'a', activeId: 'a' })).toBe(false)
  })

  it('asks for none when the window has no active tab', () => {
    expect(needsActiveTabResync({ addedTabId: 'a', activeId: null })).toBe(false)
  })
})
