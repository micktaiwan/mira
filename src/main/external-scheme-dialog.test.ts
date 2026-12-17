import { describe, it, expect } from 'vitest'
import { externalSchemeDialogFor, siteOf } from './external-scheme-dialog'

describe('siteOf', () => {
  it('keeps the host and nothing else', () => {
    expect(siteOf('https://app.example.com/login?code=secret#x')).toBe('app.example.com')
    expect(siteOf('http://user:pw@localhost:8000/a')).toBe('localhost:8000')
  })

  it('is null for a page without a site', () => {
    for (const url of [
      '',
      'not a url',
      'about:blank',
      'file:///Users/me/a.html',
      'data:text/html,x'
    ])
      expect(siteOf(url)).toBeNull()
  })
})

describe('externalSchemeDialogFor', () => {
  const dialog = externalSchemeDialogFor(
    'https://app.example.com/a?code=secret',
    'notion',
    'Notion'
  )

  it('names the site, the scheme and the app', () => {
    const text = `${dialog.message} ${dialog.detail}`
    expect(text).toContain('app.example.com')
    expect(text).toContain('"notion"')
    expect(text).toContain('Notion')
  })

  it('never shows the requesting path or query', () => {
    expect(JSON.stringify(dialog)).not.toContain('secret')
  })

  it('refuses on Enter and on Escape, and allows on the other button', () => {
    expect(dialog.buttons[dialog.defaultId]).toBe("Don't allow")
    expect(dialog.buttons[dialog.cancelId]).toBe("Don't allow")
    expect(dialog.buttons[dialog.allowId as number]).toBe('Always allow')
  })

  it('drops the .app suffix of the app name', () => {
    expect(externalSchemeDialogFor('https://a.com', 'x', 'Foo.app').message).toContain('open Foo?')
  })

  it('offers nothing to allow when no app handles the scheme', () => {
    const none = externalSchemeDialogFor('https://a.com', 'nope', '')
    expect(none.allowId).toBeNull()
    expect(none.buttons).toEqual(['OK'])
    expect(none.message).toContain('"nope"')
    expect(none.detail).toContain('a.com')
  })

  it('still reads well for a page without a site', () => {
    expect(externalSchemeDialogFor('about:blank', 'x', 'Foo').detail).toMatch(/^A page wants/)
  })
})
