import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('reserves the sidebar scrollbar in place of the right padding', () => {
  // Losing 8px on overflow wraps the fifth pinned tab at the default width
  // and moves every row below it by 44px.
  const css = readFileSync(new URL('./main.css', import.meta.url), 'utf8')
  const sidebar = css.match(/^\.sidebar\s*\{([^}]*)\}/m)?.[1]
  expect(sidebar).toMatch(/scrollbar-gutter:\s*stable\s*;/)
  expect(sidebar).toMatch(/padding:\s*8px 0 8px 8px\s*;/)
})
