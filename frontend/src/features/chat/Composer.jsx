// The message box. Enter sends, Shift+Enter adds a line (and not while an input method is composing). While an answer
// streams the Send button is a Stop button. The box keeps focus so the next question can be typed at once.
import { Send, Square } from 'lucide-react'
import { useState } from 'react'

import { Button } from '../../components/ui/Button.jsx'
import { Textarea } from '../../components/ui/Textarea.jsx'

export function Composer({ streaming, onSend, onStop, inputRef }) {
  const [text, setText] = useState('')

  const submit = () => {
    if (streaming || !text.trim()) return
    onSend(text)
    setText('')
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      className="flex items-end gap-2 border-t border-border pt-3"
    >
      <Textarea
        ref={inputRef}
        aria-label="Message"
        placeholder="Ask about your leads, deals, contacts, companies or notes"
        rows={2}
        maxLength={2000}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            submit()
          }
        }}
        className="max-h-40 min-w-0 flex-1 resize-none"
      />
      {streaming ? (
        <Button variant="secondary" onClick={onStop} aria-label="Stop">
          <Square size={14} strokeWidth={1.75} aria-hidden="true" />
          Stop
        </Button>
      ) : (
        <Button type="submit" disabled={!text.trim()} aria-label="Send">
          <Send size={14} strokeWidth={1.75} aria-hidden="true" />
          Send
        </Button>
      )}
    </form>
  )
}
