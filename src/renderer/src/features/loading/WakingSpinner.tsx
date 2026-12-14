import { SpinnerGlyph } from './ReloadSpinner'

// The chrome covers the page area until the first navigation commits.
// The native view then paints progressively, even with deferred scripts.
export function WakingSpinner(): React.JSX.Element {
  return (
    <div className="waking-host" role="status" aria-label="Waking tab">
      <span className="waking-spinner">
        <SpinnerGlyph />
      </span>
    </div>
  )
}
