// Runs before paint to avoid a light/dark flash; AppLayout's toggle keeps localStorage in sync with whatever this resolves to.
// A file of its own, not an inline script, so the Content-Security-Policy can say script-src 'self' (audit R1-17).
const stored = localStorage.getItem('theme')
const dark = stored ? stored === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches
document.documentElement.classList.toggle('dark', dark)
