import { describe, it, expect } from 'vitest'
import {
  NEVER_OPEN_SCHEMES,
  addUserScheme,
  decidePermission,
  normalizeScheme,
  normalizeUserSchemes,
  removeUserScheme,
  shouldGrantPermission
} from './permissions'

describe('shouldGrantPermission', () => {
  it('grants ordinary permissions (geolocation, media, notifications, …)', () => {
    for (const p of ['geolocation', 'notifications', 'media', 'midiSysex', 'usb', 'unknown']) {
      expect(shouldGrantPermission(p)).toBe(true)
    }
  })

  it('denies clipboard-read (check and request alike)', () => {
    expect(shouldGrantPermission('clipboard-read')).toBe(false)
    expect(shouldGrantPermission('clipboard-read', {})).toBe(false)
    expect(shouldGrantPermission('deprecated-sync-clipboard-read')).toBe(false)
  })

  it('keeps clipboard writing allowed', () => {
    expect(shouldGrantPermission('clipboard-sanitized-write')).toBe(true)
  })

  it('grants openExternal for an allowlisted scheme', () => {
    expect(shouldGrantPermission('openExternal', { externalURL: 'mailto:x@y.z' })).toBe(true)
    for (const url of [
      'tel:+33100000000',
      'sms:+33100000000',
      'facetime:a@b.c',
      'facetime-audio:a@b.c',
      'zoommtg://zoom.us/join?confno=1',
      'zoomus://zoom.us/join',
      'slack://open',
      'msteams:/l/meetup-join/x',
      'claap://login?code=x',
      'MAILTO:x@y.z'
    ]) {
      expect(shouldGrantPermission('openExternal', { externalURL: url })).toBe(true)
    }
  })

  it('denies openExternal for any other scheme', () => {
    expect(shouldGrantPermission('openExternal', { externalURL: 'x-evil://a' })).toBe(false)
    expect(shouldGrantPermission('openExternal', { externalURL: 'file:///etc/passwd' })).toBe(false)
  })

  it('denies openExternal without a usable URL', () => {
    expect(shouldGrantPermission('openExternal')).toBe(false)
    expect(shouldGrantPermission('openExternal', {})).toBe(false)
    expect(shouldGrantPermission('openExternal', { externalURL: '' })).toBe(false)
    expect(shouldGrantPermission('openExternal', { externalURL: 'not a url' })).toBe(false)
  })
})

describe('decidePermission (openExternal)', () => {
  const decide = (externalURL: string, added: string[] = []): string =>
    decidePermission('openExternal', { externalURL }, added)

  it('opens a built-in or user-allowed scheme without asking', () => {
    expect(decide('claap://login?code=x')).toBe('allow')
    expect(decide('notion://page', ['notion'])).toBe('allow')
    expect(decide('NOTION://page', ['notion'])).toBe('allow')
  })

  it('asks about an unknown scheme', () => {
    expect(decide('notion://page')).toBe('ask')
    expect(decide('notion://page', ['figma'])).toBe('ask')
  })

  it('denies an unreadable URL without asking', () => {
    expect(decidePermission('openExternal')).toBe('deny')
    expect(decide('')).toBe('deny')
    expect(decide('not a url')).toBe('deny')
  })

  it('denies a forbidden scheme, even if it got into the list', () => {
    for (const scheme of NEVER_OPEN_SCHEMES) {
      expect(decide(`${scheme}:x`)).toBe('deny')
      expect(decide(`${scheme}:x`, [scheme])).toBe('deny')
    }
  })

  it('never asks about another permission', () => {
    expect(decidePermission('geolocation')).toBe('allow')
    expect(decidePermission('clipboard-read')).toBe('deny')
  })
})

describe('the user scheme list', () => {
  it('normalizes a bare scheme and refuses a whole URL', () => {
    for (const raw of ['notion', ' Notion ', 'notion:', 'NOTION://'])
      expect(normalizeScheme(raw)).toBe('notion')
    for (const raw of ['', ':', '1abc', 'notion://page', 'a b', 42, null, undefined])
      expect(normalizeScheme(raw)).toBeNull()
  })

  it('reads a damaged list defensively', () => {
    expect(normalizeUserSchemes('notion')).toEqual([])
    expect(normalizeUserSchemes({ 0: 'notion' })).toEqual([])
    expect(
      normalizeUserSchemes(['Notion', 'notion', 7, null, 'file', 'JavaScript', 'slack', 'figma'])
    ).toEqual(['notion', 'figma'])
  })

  it('adds once, ignores a built-in, refuses a forbidden or invalid one', () => {
    expect(addUserScheme(['figma'], 'Notion')).toEqual(['figma', 'notion'])
    expect(addUserScheme(['notion'], 'notion')).toEqual(['notion'])
    expect(addUserScheme([], 'slack')).toEqual([])
    for (const scheme of NEVER_OPEN_SCHEMES)
      expect(() => addUserScheme([], scheme)).toThrow('can never be allowed')
  })

  it('never echoes an invalid input, which may carry a login code', () => {
    for (const edit of [addUserScheme, removeUserScheme]) {
      let message = ''
      try {
        edit([], 'notion://login?code=secret')
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).toContain('bare URL scheme')
      expect(message).not.toContain('secret')
    }
  })

  it('removes an added scheme only', () => {
    expect(removeUserScheme(['figma', 'notion'], 'NOTION')).toEqual(['figma'])
    expect(() => removeUserScheme([], 'slack')).toThrow('built in')
    expect(() => removeUserScheme([], 'notion')).toThrow('not in the list')
  })
})
