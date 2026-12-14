import { expect, it } from 'vitest'
import { ROW_HEIGHT, visibleRows, revealRow } from './palette-window'

it('bounds the mounted list and keeps both ends accessible', () => {
  const height = 10 * ROW_HEIGHT
  expect(visibleRows(0, 0, height)).toEqual({ start: 0, end: 0 })
  expect(visibleRows(3, 9999, height)).toEqual({ start: 0, end: 3 })
  const middle = visibleRows(3000, 500 * ROW_HEIGHT + 1, height)
  expect(middle.start).toBeLessThan(500)
  expect(middle.end).toBeGreaterThan(510)
  expect(middle.end - middle.start).toBeLessThan(25)
  expect(visibleRows(3000, 2990 * ROW_HEIGHT, height).end).toBe(3000)
})

it('reveals offscreen selections and leaves visible ones still', () => {
  const height = 8 * ROW_HEIGHT
  expect(revealRow(7, 0, height)).toBe(0)
  expect(revealRow(8, 0, height)).toBe(ROW_HEIGHT)
  expect(revealRow(0, 1000, height)).toBe(0)
  const top = revealRow(2900, 0, height)
  expect(top).toBe(2893 * ROW_HEIGHT)
  expect(visibleRows(3000, top, height).end).toBeGreaterThan(2900)
})
