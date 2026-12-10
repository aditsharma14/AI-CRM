// Thumbs up/down on one finished answer. A rating is saved at once (and shown at once); the same thumb again takes it
// back. A thumbs down offers a note, sent as a second save. A failed save puts the thumb back and says so.
import { ThumbsDown, ThumbsUp } from 'lucide-react'
import { useState } from 'react'

import { Button } from '../../components/ui/Button.jsx'
import { Input } from '../../components/ui/Input.jsx'
import { cn } from '../../lib/utils.js'
import { clearRating, rateAnswer } from './chatApi.js'

export function Feedback({ messageId, value, onChange }) {
  const [noteOpen, setNoteOpen] = useState(false)
  const [note, setNote] = useState('')
  const [failed, setFailed] = useState(false)

  const choose = async (rating) => {
    const before = value
    setFailed(false)
    const taking = value?.rating === rating
    onChange(taking ? null : { rating, note: '' })
    setNoteOpen(!taking && rating === 'down')
    try {
      if (taking) await clearRating(messageId)
      else await rateAnswer(messageId, rating)
    } catch {
      onChange(before)
      setNoteOpen(false)
      setFailed(true)
    }
  }

  const sendNote = async (event) => {
    event.preventDefault()
    setFailed(false)
    try {
      await rateAnswer(messageId, 'down', note.trim())
      onChange({ rating: 'down', note: note.trim() })
      setNoteOpen(false)
    } catch {
      setFailed(true)
    }
  }

  const thumb = (rating, Icon, label) => (
    <Button
      variant="ghost"
      iconOnly
      aria-label={label}
      aria-pressed={value?.rating === rating}
      onClick={() => choose(rating)}
      className={cn(value?.rating === rating && 'bg-primary-50 text-primary')}
    >
      <Icon size={16} strokeWidth={1.75} />
    </Button>
  )

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        {thumb('up', ThumbsUp, 'Good answer')}
        {thumb('down', ThumbsDown, 'Bad answer')}
      </div>
      {noteOpen && (
        <form onSubmit={sendNote} className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="What was wrong? (optional)"
            placeholder="What was wrong? (optional)"
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            className="min-w-0 flex-1"
          />
          <Button type="submit" size="sm" variant="secondary" disabled={!note.trim()}>
            Send feedback
          </Button>
        </form>
      )}
      {failed && <p className="text-xs text-danger">We could not save your feedback. Try again.</p>}
    </div>
  )
}
