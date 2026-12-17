import { describe, it, expect } from 'vitest'
import {
  defaultSettings,
  defaultLlm,
  normalizeSettings,
  normalizeLlm,
  clampWidth,
  withHomeUrl,
  withLlm,
  withSidebarWidth,
  withSkillPaneWidth,
  withMagnifierEnabled,
  SIDEBAR_WIDTH,
  SKILL_PANE_WIDTH,
  DEFAULT_HOME_URL,
  normalizeAutoSleep,
  withAutoSleep,
  withExternalScheme,
  withoutExternalScheme
} from './settings-store'

describe('normalizeSettings', () => {
  it('keeps a valid homeUrl and defaults the rest', () => {
    expect(normalizeSettings({ homeUrl: 'https://example.com' })).toEqual({
      ...defaultSettings(),
      homeUrl: 'https://example.com'
    })
  })

  it('trims a valid homeUrl', () => {
    expect(normalizeSettings({ homeUrl: '  https://example.com  ' })).toEqual({
      ...defaultSettings(),
      homeUrl: 'https://example.com'
    })
  })

  it('falls back to the default on a missing / non-string homeUrl', () => {
    expect(normalizeSettings({})).toEqual(defaultSettings())
    expect(normalizeSettings({ homeUrl: 42 })).toEqual(defaultSettings())
  })

  it('keeps an explicit empty homeUrl (user cleared it → blank new tabs)', () => {
    expect(normalizeSettings({ homeUrl: '' })).toEqual({ ...defaultSettings(), homeUrl: '' })
  })

  it('reads a persisted LLM config and clamps persisted widths', () => {
    expect(
      normalizeSettings({
        homeUrl: '',
        llm: { provider: 'anthropic-api', apiKey: 'k' },
        sidebarWidth: 300,
        skillPaneWidth: 99999
      })
    ).toEqual({
      homeUrl: '',
      llm: { provider: 'anthropic-api', apiKey: 'k' },
      sidebarWidth: 300,
      skillPaneWidth: SKILL_PANE_WIDTH.max,
      magnifierEnabled: false,
      autoSleep: { enabled: true, idleHours: 12 },
      externalSchemes: []
    })
  })

  it('reads magnifierEnabled only as an explicit true (off is the safe default)', () => {
    expect(normalizeSettings({ magnifierEnabled: true }).magnifierEnabled).toBe(true)
    expect(normalizeSettings({ magnifierEnabled: false }).magnifierEnabled).toBe(false)
    // Legacy file without the key, or a corrupt value: the gesture stays off.
    expect(normalizeSettings({}).magnifierEnabled).toBe(false)
    expect(normalizeSettings({ magnifierEnabled: 'yes' }).magnifierEnabled).toBe(false)
  })

  it('degrades a bad/missing file to defaults', () => {
    expect(normalizeSettings(null)).toEqual(defaultSettings())
    expect(normalizeSettings('nope')).toEqual(defaultSettings())
    expect(normalizeSettings(undefined)).toEqual(defaultSettings())
  })
})

describe('normalizeLlm', () => {
  it('defaults an absent / unknown provider to the subscription CLI', () => {
    expect(normalizeLlm(undefined)).toEqual({ provider: 'claude-cli' })
    expect(normalizeLlm({ provider: 'nope' })).toEqual({ provider: 'claude-cli' })
  })

  it('keeps a valid provider and trims key/model, dropping empties', () => {
    expect(normalizeLlm({ provider: 'anthropic-api', apiKey: '  k  ', model: ' m ' })).toEqual({
      provider: 'anthropic-api',
      apiKey: 'k',
      model: 'm'
    })
    expect(normalizeLlm({ provider: 'anthropic-api', apiKey: '   ' })).toEqual({
      provider: 'anthropic-api'
    })
  })

  it('keeps loadMcp only when it is a real boolean', () => {
    expect(normalizeLlm({ provider: 'claude-cli', loadMcp: true })).toEqual({
      provider: 'claude-cli',
      loadMcp: true
    })
    expect(normalizeLlm({ provider: 'claude-cli', loadMcp: false })).toEqual({
      provider: 'claude-cli',
      loadMcp: false
    })
    // A non-boolean (e.g. a corrupt file) is dropped, not coerced.
    expect(normalizeLlm({ provider: 'claude-cli', loadMcp: 'yes' })).toEqual({
      provider: 'claude-cli'
    })
  })
})

describe('clampWidth', () => {
  it('clamps into the range and rounds', () => {
    expect(clampWidth(10, SIDEBAR_WIDTH)).toBe(SIDEBAR_WIDTH.min)
    expect(clampWidth(9999, SIDEBAR_WIDTH)).toBe(SIDEBAR_WIDTH.max)
    expect(clampWidth(300.6, SIDEBAR_WIDTH)).toBe(301)
  })

  it('falls back to the default on a non-finite value', () => {
    expect(clampWidth('nope', SIDEBAR_WIDTH)).toBe(SIDEBAR_WIDTH.default)
    expect(clampWidth(NaN, SIDEBAR_WIDTH)).toBe(SIDEBAR_WIDTH.default)
  })
})

describe('withHomeUrl', () => {
  it('sets a trimmed home url, preserving the rest', () => {
    expect(withHomeUrl(defaultSettings(), '  https://b.com ')).toEqual({
      ...defaultSettings(),
      homeUrl: 'https://b.com'
    })
  })

  it('allows an empty value (clears the home → blank new tabs)', () => {
    expect(withHomeUrl(defaultSettings(), '   ')).toEqual({ ...defaultSettings(), homeUrl: '' })
  })
})

describe('withLlm', () => {
  it('replaces the LLM config (normalized), preserving the rest', () => {
    expect(withLlm(defaultSettings(), { provider: 'anthropic-api', apiKey: 'k' })).toEqual({
      ...defaultSettings(),
      llm: { provider: 'anthropic-api', apiKey: 'k' }
    })
  })
})

describe('withSidebarWidth / withSkillPaneWidth', () => {
  it('sets clamped panel widths, preserving the rest', () => {
    expect(withSidebarWidth(defaultSettings(), 5)).toEqual({
      ...defaultSettings(),
      sidebarWidth: SIDEBAR_WIDTH.min
    })
    expect(withSkillPaneWidth(defaultSettings(), 400)).toEqual({
      ...defaultSettings(),
      skillPaneWidth: 400
    })
  })
})

describe('withMagnifierEnabled', () => {
  it('arms and disarms the Cmd+scroll gesture, preserving the rest', () => {
    const armed = withMagnifierEnabled(defaultSettings(), true)
    expect(armed).toEqual({ ...defaultSettings(), magnifierEnabled: true })
    expect(withMagnifierEnabled(armed, false)).toEqual(defaultSettings())
  })

  it('is off by default', () => {
    expect(defaultSettings().magnifierEnabled).toBe(false)
  })
})

describe('DEFAULT_HOME_URL', () => {
  it('is the built-in home', () => {
    expect(defaultSettings().homeUrl).toBe(DEFAULT_HOME_URL)
    expect(defaultLlm()).toEqual({ provider: 'claude-cli' })
  })
})

describe('auto-sleep settings', () => {
  it('is on, at 12 h, by default and for a file written before it existed', () => {
    expect(defaultSettings().autoSleep).toEqual({ enabled: true, idleHours: 12 })
    expect(normalizeSettings({ homeUrl: 'https://example.com' }).autoSleep).toEqual({
      enabled: true,
      idleHours: 12
    })
  })

  it('keeps an explicit off and a listed delay', () => {
    expect(normalizeAutoSleep({ enabled: false, idleHours: 4 })).toEqual({
      enabled: false,
      idleHours: 4
    })
  })

  it('falls back to the default delay for an unlisted or bad value', () => {
    expect(normalizeAutoSleep({ idleHours: 5 }).idleHours).toBe(12)
    expect(normalizeAutoSleep({ idleHours: '4' }).idleHours).toBe(12)
  })

  it('withAutoSleep changes only the given field', () => {
    const s = withAutoSleep(defaultSettings(), { enabled: false })
    expect(s.autoSleep).toEqual({ enabled: false, idleHours: 12 })
    expect(withAutoSleep(s, { idleHours: 24 }).autoSleep).toEqual({ enabled: false, idleHours: 24 })
  })
})

describe('external schemes', () => {
  it('is empty by default and when the stored value is damaged', () => {
    expect(defaultSettings().externalSchemes).toEqual([])
    expect(normalizeSettings({ homeUrl: '' }).externalSchemes).toEqual([])
    expect(normalizeSettings({ externalSchemes: 'notion' }).externalSchemes).toEqual([])
  })

  it('survives a round trip through the file, lowercase and without duplicates', () => {
    const stored = JSON.parse(JSON.stringify({ externalSchemes: ['Notion', 'notion', 'figma'] }))
    expect(normalizeSettings(stored).externalSchemes).toEqual(['notion', 'figma'])
  })

  it('adds and removes one, preserving the rest', () => {
    const added = withExternalScheme(defaultSettings(), 'Notion')
    expect(added).toEqual({ ...defaultSettings(), externalSchemes: ['notion'] })
    expect(withoutExternalScheme(added, 'notion')).toEqual(defaultSettings())
  })
})
