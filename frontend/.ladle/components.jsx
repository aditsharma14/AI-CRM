// Wraps every story: the app's stylesheet and tokens, and Ladle's theme switch mapped onto the `.dark` class the tokens
// use (Ladle itself sets data-theme, which Tailwind here does not read).
import '../src/index.css'

import { useEffect } from 'react'

export const Provider = ({ children, globalState }) => {
  const dark =
    globalState.theme === 'dark' ||
    (globalState.theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])
  return <div className="min-h-screen bg-background p-4 font-sans text-text">{children}</div>
}
