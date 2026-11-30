import { Logo } from './Logo'
import './LoadingScreen.css'

/**
 * Loading for the drawing: the logo's fan spins over the drawing area. Used only
 * while a plan is being read or opened.
 * Appears only after 150ms, so quick loads never flash it.
 */
export function LoadingScreen({ message }: { message?: string }) {
  return (
    <div className="loading-screen" role="status" aria-live="polite">
      <Logo size={88} spinning />
      {message && <p className="mono">{message}</p>}
    </div>
  )
}
