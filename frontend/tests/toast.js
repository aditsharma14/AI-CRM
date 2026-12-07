// @ts-check
// Where a Radix toast shows its message: the "Notifications" region (aria-hidden while it is empty, hence `hidden`). Not `getByRole('status')`: Radix's own screen-reader
// announcement is a role=status element that is empty for a frame and removed after a second.
import { screen, within } from '@testing-library/react'

export async function toastRegion() {
  return within(await screen.findByRole('region', { name: /Notifications/, hidden: true }))
}
