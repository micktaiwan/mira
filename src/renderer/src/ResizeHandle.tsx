import { useEffect, useRef } from 'react'
import { panelDrag } from './panel-resize'

// A thin draggable divider for resizing a panel. It is a fixed overlay pinned to
// the panel's inner edge (positioned via CSS from --sidebar-width /
// --skill-pane-width), so it sits over the panel's own chrome — NOT over the
// native WebContentsView, which would swallow the drag (trap #3 in .claude/rules/main-native-gotchas.md).
//
// Read the actual CSS width at drag start, including changes from other windows.
interface Props {
  /** Positioning class: 'resize-handle-sidebar' (left panel) or
   * 'resize-handle-pane' (right pane). */
  className: string
  variable: '--sidebar-width' | '--skill-pane-width'
  command: 'set-sidebar-width' | 'set-skill-pane-width'
  min: number
  max: number
  /** True when dragging LEFT should grow the panel (the right pane); false for a
   * left panel that grows when dragged right. */
  invert: boolean
}

function ResizeHandle({
  className,
  variable,
  command,
  min,
  max,
  invert
}: Props): React.JSX.Element {
  const endDrag = useRef<(() => void) | null>(null)
  useEffect(() => () => endDrag.current?.(), [])

  const onMouseDown = (e: React.MouseEvent): void => {
    e.preventDefault()
    endDrag.current?.()
    const root = document.documentElement
    const startX = e.clientX
    const startWidth = parseFloat(getComputedStyle(root).getPropertyValue(variable))
    const drag = panelDrag(startWidth, (width) => {
      root.style.setProperty(variable, width + 'px')
      void window.mira.command(command, { width })
    })
    const onMove = (ev: MouseEvent): void => {
      const dx = ev.clientX - startX
      drag.move(Math.round(Math.max(min, Math.min(max, startWidth + (invert ? -dx : dx)))))
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onUp)
      endDrag.current = null
      drag.finish()
    }
    endDrag.current = onUp
    window.addEventListener('blur', onUp)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <div
      className={`resize-handle ${className}`}
      onMouseDown={onMouseDown}
      role="separator"
      aria-orientation="vertical"
    />
  )
}

export default ResizeHandle
