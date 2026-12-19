import { describe, it, expect } from 'vitest'
import {
  parseScreenshotParams,
  resolveScreenshotPath,
  screenshotFileName,
  assertLaidOut,
  clampCaptureSize,
  pngDimensions,
  MAX_CAPTURE_PX,
  isSurfaceNotReady,
  captureWhenPainted
} from './screenshot'

describe('parseScreenshotParams', () => {
  it('defaults to the active tab, the default directory and the viewport', () => {
    expect(parseScreenshotParams(undefined)).toEqual({ fullPage: false })
    expect(parseScreenshotParams({})).toEqual({ fullPage: false })
  })

  it('keeps a trimmed tabId and path, and the fullPage flag', () => {
    expect(parseScreenshotParams({ tabId: ' t-1 ', path: ' /tmp/a.png ', fullPage: true })).toEqual(
      {
        tabId: 't-1',
        path: '/tmp/a.png',
        fullPage: true
      }
    )
  })

  it('refuses an empty or non-string tabId', () => {
    expect(() => parseScreenshotParams({ tabId: '' })).toThrow(/tabId/)
    expect(() => parseScreenshotParams({ tabId: 3 })).toThrow(/tabId/)
  })

  it('refuses an empty or non-string path', () => {
    expect(() => parseScreenshotParams({ path: '  ' })).toThrow(/path/)
    expect(() => parseScreenshotParams({ path: null })).toThrow(/path/)
  })

  it('refuses a non-boolean fullPage rather than coercing it', () => {
    // 'false' as a string would otherwise read as true and silently capture the
    // whole document — the one mistake a CLI passing strings would make.
    expect(() => parseScreenshotParams({ fullPage: 'true' })).toThrow(/fullPage/)
  })
})

describe('resolveScreenshotPath', () => {
  const at = new Date('2026-08-11T09:30:05')
  const dir = '/data/screenshots'

  it('names the file after the moment when no path is given', () => {
    expect(resolveScreenshotPath(undefined, { dir, at })).toBe(
      '/data/screenshots/shot-2026-08-11T09-30-05.png'
    )
    expect(resolveScreenshotPath('', { dir, at })).toBe(
      '/data/screenshots/shot-2026-08-11T09-30-05.png'
    )
  })

  it('keeps an absolute .png path as it is', () => {
    expect(resolveScreenshotPath('/tmp/page.png', { dir, at })).toBe('/tmp/page.png')
    expect(resolveScreenshotPath('/tmp/PAGE.PNG', { dir, at })).toBe('/tmp/PAGE.PNG')
  })

  it('appends .png when the name has no extension', () => {
    expect(resolveScreenshotPath('/tmp/page', { dir, at })).toBe('/tmp/page.png')
  })

  it('does not mistake a dot in a directory for an extension', () => {
    expect(resolveScreenshotPath('/tmp/v1.2/shot', { dir, at })).toBe('/tmp/v1.2/shot.png')
  })

  it('refuses another extension rather than writing PNG bytes under it', () => {
    expect(() => resolveScreenshotPath('/tmp/page.jpg', { dir, at })).toThrow(/\.png/)
  })

  it('refuses a relative path — Mira’s cwd is not the caller’s', () => {
    expect(() => resolveScreenshotPath('shot.png', { dir, at })).toThrow(/absolute/)
    expect(() => resolveScreenshotPath('./shot.png', { dir, at })).toThrow(/absolute/)
  })
})

describe('screenshotFileName', () => {
  it('sorts by name because it leads with the timestamp', () => {
    const early = screenshotFileName(new Date('2026-08-11T09:00:00'))
    const late = screenshotFileName(new Date('2026-08-11T10:00:00'))
    expect([late, early].sort()).toEqual([early, late])
  })
})

describe('clampCaptureSize', () => {
  it('leaves an ordinary page alone', () => {
    expect(clampCaptureSize({ width: 1280, height: 4200 })).toEqual({
      width: 1280,
      height: 4200,
      clamped: false
    })
  })

  it('rounds a fractional size up', () => {
    expect(clampCaptureSize({ width: 1279.5, height: 800.2 })).toEqual({
      width: 1280,
      height: 801,
      clamped: false
    })
  })

  it('caps an endless page and says so', () => {
    const size = clampCaptureSize({ width: 1280, height: 90_000 })
    expect(size.height).toBe(MAX_CAPTURE_PX)
    expect(size.clamped).toBe(true)
  })

  it('never returns a zero dimension', () => {
    expect(clampCaptureSize({ width: 0, height: 0 })).toEqual({
      width: 1,
      height: 1,
      clamped: false
    })
  })
})

describe('isSurfaceNotReady', () => {
  it('recognises the errors of a renderer that has not painted yet', () => {
    expect(isSurfaceNotReady(new Error('Current display surface not available for capture'))).toBe(
      true
    )
    expect(isSurfaceNotReady(new Error('UnknownVizError'))).toBe(true)
    expect(isSurfaceNotReady(new Error('capture came back empty'))).toBe(true)
  })

  it('leaves every other failure alone', () => {
    expect(isSurfaceNotReady(new Error('no active tab'))).toBe(false)
    expect(isSurfaceNotReady(new Error('page layout metrics unavailable'))).toBe(false)
  })
})

describe('captureWhenPainted', () => {
  it('returns the first capture when the surface is ready', async () => {
    let warmed = 0
    const out = await captureWhenPainted(
      async () => 'png',
      async () => {
        warmed++
      }
    )
    expect(out).toBe('png')
    expect(warmed).toBe(0)
  })

  it('warms the renderer and retries while no frame exists (first shot of a fresh window)', async () => {
    const calls: string[] = []
    let n = 0
    const out = await captureWhenPainted(
      async () => {
        calls.push('capture')
        if (++n < 3) throw new Error('Current display surface not available for capture')
        return 'png'
      },
      async () => {
        calls.push('warm')
      }
    )
    expect(out).toBe('png')
    expect(calls).toEqual(['capture', 'warm', 'capture', 'warm', 'capture'])
  })

  it('gives up after `tries` attempts with the original error', async () => {
    let n = 0
    await expect(
      captureWhenPainted(
        async () => {
          n++
          throw new Error('UnknownVizError')
        },
        async () => {},
        4
      )
    ).rejects.toThrow('UnknownVizError')
    expect(n).toBe(4)
  })

  it('never retries an unrelated failure', async () => {
    let n = 0
    await expect(
      captureWhenPainted(
        async () => {
          n++
          throw new Error('no active tab')
        },
        async () => {}
      )
    ).rejects.toThrow('no active tab')
    expect(n).toBe(1)
  })
})

describe('assertLaidOut', () => {
  it('accepts a tab that has a viewport, hidden or not', () => {
    expect(() => assertLaidOut({ clientWidth: 705, clientHeight: 648 })).not.toThrow()
  })

  it('refuses a tab never shown, which a full-page capture would break for good', () => {
    expect(() => assertLaidOut({ clientWidth: 0, clientHeight: 0 })).toThrow(/never been shown/)
    expect(() => assertLaidOut(undefined)).toThrow(/never been shown/)
  })
})

describe('pngDimensions', () => {
  it('reads the pixel size from the IHDR chunk', () => {
    const png = new Uint8Array(24)
    png.set([0x89, 0x50, 0x4e, 0x47], 0)
    const view = new DataView(png.buffer)
    view.setUint32(16, 1440)
    view.setUint32(20, 4620)
    expect(pngDimensions(png)).toEqual({ width: 1440, height: 4620 })
  })

  it('returns null for something that is not a PNG', () => {
    expect(pngDimensions(new Uint8Array(30))).toBeNull()
  })
})
