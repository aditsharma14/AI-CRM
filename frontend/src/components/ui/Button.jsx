// Button: variants, sizes, a loading state, and an icon-only form that must be named with aria-label.
import { cn } from '../../lib/utils.js'
import { reportA11y } from './a11y.js'
import { Loader } from './Loader.jsx'

const VARIANTS = {
  primary: 'bg-primary text-primary-fg hover:opacity-90',
  secondary: 'border border-border-strong text-text hover:bg-black/[0.04] dark:hover:bg-white/[0.06]',
  ghost: 'text-text hover:bg-black/[0.04] dark:hover:bg-white/[0.06]',
  danger: 'bg-danger text-danger-fg hover:opacity-90',
}

// Touch targets: 40px tall on phones (44 with the icon-only square), tighter from sm up.
const SIZES = {
  sm: 'min-h-8 gap-1.5 px-2.5 py-1 text-sm',
  md: 'min-h-10 gap-2 px-3 py-2 text-sm sm:min-h-9',
  lg: 'min-h-11 gap-2 px-4 py-2.5 text-base',
}
const ICON_SIZES = { sm: 'h-8 w-8', md: 'h-10 w-10 sm:h-9 sm:w-9', lg: 'h-11 w-11' }

/**
 * `loading` disables the button, shows a spinner and sets aria-busy; the label stays so the width doesn't jump.
 * `iconOnly` is a square button whose only child is an icon: it needs `aria-label` (or `aria-labelledby`).
 */
export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  iconOnly = false,
  type = 'button',
  className,
  children,
  disabled,
  ...props
}) {
  if (iconOnly && !props['aria-label'] && !props['aria-labelledby']) {
    reportA11y('Button: an icon-only button needs an aria-label.')
  }
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-md font-medium transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-50',
        VARIANTS[variant],
        iconOnly ? ICON_SIZES[size] : SIZES[size],
        className,
      )}
      {...props}
    >
      {loading && <Loader className="h-3.5 w-3.5" />}
      {children}
    </button>
  )
}
