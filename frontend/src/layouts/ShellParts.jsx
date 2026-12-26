// Small pieces of the shell: the remembered sidebar state, the overlay warm-up, the theme toggle and the account button
// (split out of AppLayout.jsx).
import { Moon, Sun } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Avatar } from '../components/ui/Avatar.jsx'
import { Button } from '../components/ui/Button.jsx'

/**
 * A small "is dark mode on" toggle. It reads/writes the same localStorage
 * key that public/theme-init.js reads on first page load, so the
 * choice survives a refresh.
 */
export function ThemeToggle() {
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains('dark'))

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark)
    try {
      localStorage.setItem('theme', isDark ? 'dark' : 'light')
    } catch {
      // not remembered; fine
    }
  }, [isDark])

  return (
    <Button variant="ghost" iconOnly onClick={() => setIsDark((v) => !v)} aria-label="Toggle color theme">
      {isDark ? <Sun size={18} strokeWidth={1.75} /> : <Moon size={18} strokeWidth={1.75} />}
    </Button>
  )
}

/** The avatar button that opens the account menu. Spreads its props so it can be a Radix trigger. */
export function ProfileTrigger({ user, ...props }) {
  return (
    <button
      type="button"
      aria-label="Account menu"
      className="flex h-touch w-touch items-center justify-center rounded-full md:h-9 md:w-9"
      {...props}
    >
      <Avatar name={user?.name} decorative />
    </button>
  )
}
