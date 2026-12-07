// Tailwind reads every color, size, shadow, layer and timing from the CSS variables in src/styles/tokens.css, so a
// class names a role (bg-surface, text-muted, z-popover) and the theme decides the value. No raw colors here.
const color = (name) => `rgb(var(--c-${name}) / <alpha-value>)`

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      // Teal is the brand, violet means "AI touched this", and background/surface/card are three depth levels.
      // `fg` is the text color on a solid fill of that color. The `*-dark` keys are the dark theme's values for the
      // `dark:` variant that pages not yet moved onto the tokens still write; they go when the last page moves.
      colors: {
        background: { DEFAULT: color('background'), dark: '#0B0F14' },
        surface: { DEFAULT: color('surface'), dark: '#111827' },
        card: { DEFAULT: color('card'), dark: '#161E2A' },
        border: { DEFAULT: color('border'), strong: color('border-strong'), dark: '#1F2937' },
        text: { DEFAULT: color('text'), dark: '#F1F5F9' },
        muted: { DEFAULT: color('muted'), dark: '#94A3B8' },
        primary: { DEFAULT: color('primary'), fg: color('primary-fg'), 50: color('primary-50'), dark: '#14B8A6' },
        secondary: { DEFAULT: color('secondary'), dark: '#94A3B8' },
        accent: { DEFAULT: color('accent'), fg: color('accent-fg'), 50: color('accent-50'), dark: '#A78BFA' },
        success: { DEFAULT: color('success'), fg: color('success-fg'), dark: '#4ADE80' },
        warning: { DEFAULT: color('warning'), fg: color('warning-fg'), dark: '#FBBF24' },
        danger: { DEFAULT: color('danger'), fg: color('danger-fg'), dark: '#F87171' },
        ring: color('ring'),
      },
      fontFamily: {
        serif: ['ui-serif', 'Georgia', 'serif'],
        sans: ['ui-sans-serif', 'system-ui', '-apple-system', '"Segoe UI"', 'sans-serif'],
      },
      fontSize: {
        xs: 'var(--text-xs)',
        sm: 'var(--text-sm)',
        base: 'var(--text-base)',
        md: 'var(--text-md)',
        lg: 'var(--text-lg)',
        xl: 'var(--text-xl)',
        '2xl': 'var(--text-2xl)',
      },
      spacing: {
        0: 'var(--space-0)',
        1: 'var(--space-1)',
        2: 'var(--space-2)',
        3: 'var(--space-3)',
        4: 'var(--space-4)',
        5: 'var(--space-5)',
        6: 'var(--space-6)',
        8: 'var(--space-8)',
        10: 'var(--space-10)',
        12: 'var(--space-12)',
        16: 'var(--space-16)',
      },
      boxShadow: {
        // Soft, low-spread shadows only: no harsh drop-shadows anywhere.
        soft: 'var(--shadow-soft)',
        overlay: 'var(--shadow-overlay)',
      },
      borderRadius: {
        md: 'var(--radius-md)',
        lg: 'var(--radius-lg)',
        xl: 'var(--radius-xl)',
      },
      zIndex: {
        sticky: 'var(--z-sticky)',
        header: 'var(--z-header)',
        overlay: 'var(--z-overlay)',
        popover: 'var(--z-popover)',
        toast: 'var(--z-toast)',
      },
      transitionDuration: {
        fast: 'var(--duration-fast)',
        base: 'var(--duration-base)',
        slow: 'var(--duration-slow)',
      },
      transitionTimingFunction: { out: 'var(--ease-out)' },
      // Enter animations for overlays, menus and dialogs (CSS, not a JS animation library: framer-motion was ~70 kB
      // gzip of the first load for these). Used with motion-safe:, so reduced-motion users get none.
      keyframes: {
        'fade-in': { from: { opacity: '0' } },
        'drop-in': { from: { opacity: '0', transform: 'translateY(-4px) scale(0.98)' } },
        'rise-in': { from: { opacity: '0', transform: 'translateY(8px) scale(0.98)' } },
      },
      animation: {
        'fade-in': 'fade-in var(--duration-base) var(--ease-out)',
        'drop-in': 'drop-in var(--duration-fast) var(--ease-out)',
        'rise-in': 'rise-in var(--duration-base) var(--ease-out)',
      },
    },
  },
  plugins: [],
}
