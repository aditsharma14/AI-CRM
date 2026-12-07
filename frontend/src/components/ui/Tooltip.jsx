// A short label for an icon or truncated text, on hover and keyboard focus. Never the only place a fact appears.
import * as RadixTooltip from '@radix-ui/react-tooltip'

export function Tooltip({ content, children, side = 'top' }) {
  return (
    <RadixTooltip.Provider delayDuration={300}>
      <RadixTooltip.Root>
        <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            side={side}
            sideOffset={6}
            className="z-popover max-w-xs rounded-md bg-text px-2 py-1 text-xs text-background shadow-soft motion-safe:animate-fade-in"
          >
            {content}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  )
}
