// A person's picture, or their initials when there is none. Decorative unless given a label by its parent.
import { cn, initials } from '../../lib/utils.js'

const SIZES = { sm: 'h-6 w-6 text-[10px]', md: 'h-8 w-8 text-xs', lg: 'h-10 w-10 text-sm' }

/**
 * `decorative`: the initials are drawn by CSS (no text in the DOM), for a button whose own aria-label names it; axe's
 * label-content-name-mismatch counts any visible text, aria-hidden or not.
 */
export function Avatar({ name, src, size = 'md', className, decorative = false }) {
  return (
    <span
      data-initials={decorative && !src ? initials(name) : undefined}
      className={cn(
        decorative && !src && 'before:content-[attr(data-initials)]',
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary font-semibold text-primary-fg',
        SIZES[size],
        className,
      )}
    >
      {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : decorative ? null : initials(name)}
    </span>
  )
}
