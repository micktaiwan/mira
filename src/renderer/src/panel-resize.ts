// One CSS update and one command per frame. A release must commit the last
// pending width even if it arrives before the browser runs the next frame.
export function panelDrag(
  start: number,
  apply: (width: number) => void
): {
  move: (width: number) => void
  finish: () => void
} {
  let frame: number | undefined
  let latest = start
  let sent = start
  const flush = (): void => {
    frame = undefined
    if (latest === sent) return
    sent = latest
    apply(latest)
  }
  return {
    move(width) {
      latest = width
      if (frame === undefined && latest !== sent) frame = requestAnimationFrame(flush)
    },
    finish() {
      if (frame !== undefined) cancelAnimationFrame(frame)
      flush()
    }
  }
}
