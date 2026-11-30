import { useEffect, useRef, useState } from 'react'
import { Logo } from './Logo'
import './AppMenu.css'

export type Theme = 'system' | 'light' | 'dark'

interface Props {
  onNew: () => void
  onOpen: () => void
  onSave: () => void
  theme: Theme
  onTheme: (t: Theme) => void
}

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)
const MOD = isMac ? '⌘' : 'Ctrl+'

/**
 * Main menu behind the logo (top-left), like Figma or Linear: file actions and
 * the theme. Opens from its trigger; Esc, a click outside or picking an item
 * closes it; arrow keys move between items.
 */
export function AppMenu({ onNew, onOpen, onSave, theme, onTheme }: Props) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [open])

  const items = () => [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem], [role=menuitemradio]') ?? [])]
  const run = (fn: () => void) => () => {
    setOpen(false)
    fn()
  }

  return (
    <div className="app-menu" ref={root}>
      <button
        className="app-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Menu"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setOpen(true)
            requestAnimationFrame(() => items()[0]?.focus())
          }
        }}
      >
        <Logo size={22} />
        <svg className="chevron" viewBox="0 0 10 10" width="10" height="10" aria-hidden>
          <path d="M2 3.5l3 3 3-3" />
        </svg>
      </button>

      <div
        className="app-menu-list"
        role="menu"
        ref={menu}
        data-open={open}
        onKeyDown={(e) => {
          const list = items()
          const i = list.indexOf(document.activeElement as HTMLButtonElement)
          if (e.key === 'Escape') {
            setOpen(false)
            root.current?.querySelector<HTMLButtonElement>('.app-menu-trigger')?.focus()
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            list[(i + 1) % list.length]?.focus()
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            list[(i - 1 + list.length) % list.length]?.focus()
          }
        }}
      >
        <button role="menuitem" tabIndex={open ? 0 : -1} onClick={run(onNew)}>
          New system
        </button>
        <button role="menuitem" tabIndex={open ? 0 : -1} onClick={run(onOpen)}>
          Open…<kbd>{MOD}O</kbd>
        </button>
        <button role="menuitem" tabIndex={open ? 0 : -1} onClick={run(onSave)}>
          Save<kbd>{MOD}S</kbd>
        </button>
        <hr />
        <div className="theme-row" role="group" aria-label="Theme">
          <span>Theme</span>
          <div className="segmented">
            {(['system', 'light', 'dark'] as const).map((t) => (
              <button key={t} role="menuitemradio" aria-checked={theme === t} tabIndex={open ? 0 : -1} onClick={() => onTheme(t)}>
                {t === 'system' ? 'Auto' : t === 'light' ? 'Light' : 'Dark'}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
