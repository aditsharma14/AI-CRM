// A short confirmation on Radix Toast (announced politely, pausable, swipe or button to dismiss). Renders nothing
// without a `message`; calls `onDismiss` after `duration` ms or when closed.
import * as RadixToast from '@radix-ui/react-toast'
import { X } from 'lucide-react'

export function Toast({ message, onDismiss, duration = 8000 }) {
  return (
    <RadixToast.Provider duration={duration} label="Notifications">
      <RadixToast.Root
        type="background"
        open={Boolean(message)}
        onOpenChange={(open) => !open && onDismiss()}
        className="flex items-center gap-3 rounded-md bg-text px-4 py-3 text-sm text-background shadow-overlay motion-safe:animate-rise-in"
      >
        <RadixToast.Description>{message}</RadixToast.Description>
        <RadixToast.Close
          aria-label="Dismiss"
          className="flex h-touch w-touch items-center justify-center rounded opacity-80 hover:opacity-100 md:h-auto md:w-auto md:p-1"
        >
          <X size={14} strokeWidth={1.75} />
        </RadixToast.Close>
      </RadixToast.Root>
      <RadixToast.Viewport className="fixed bottom-4 left-1/2 z-toast flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col gap-2 outline-none" />
    </RadixToast.Provider>
  )
}
