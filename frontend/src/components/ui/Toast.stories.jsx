// Toast on Radix: a short confirmation at the bottom of the screen, dismissed by its button or after `duration`.
import { useState } from 'react'

import { Button } from './Button.jsx'
import { Toast } from './Toast.jsx'

export default { title: 'ui/Toast' }

export const Shown = () => {
  const [message, setMessage] = useState('Lead saved.')
  return (
    <>
      <Button onClick={() => setMessage('Lead saved.')}>Show</Button>
      <Toast message={message} onDismiss={() => setMessage('')} duration={600000} />
    </>
  )
}

export const LongMessage = () => (
  <Toast
    message="That deal was changed by someone else. Reload to see the latest, then try the move again."
    onDismiss={() => {}}
    duration={600000}
  />
)
