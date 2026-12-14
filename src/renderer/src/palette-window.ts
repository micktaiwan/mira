// Fixed-height single-line buttons. Keep enough neighboring rows mounted to
// absorb wheel events while React commits the next slice.
export const ROW_HEIGHT = 38
const OVERSCAN = 5

export function visibleRows(
  count: number,
  scrollTop: number,
  height: number
): { start: number; end: number } {
  const top = Math.max(0, Math.min(scrollTop, count * ROW_HEIGHT - height))
  return {
    start: Math.max(0, Math.floor(top / ROW_HEIGHT) - OVERSCAN),
    end: Math.min(count, Math.ceil((top + height) / ROW_HEIGHT) + OVERSCAN)
  }
}

// The selected row may be outside the mounted slice. Scroll by its logical
// position, reserving the list's padding above and below the visible rows.
export function revealRow(index: number, scrollTop: number, height: number): number {
  const top = index * ROW_HEIGHT
  return Math.min(top, Math.max(scrollTop, top + ROW_HEIGHT - height))
}
