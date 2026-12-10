// @ts-check
// A thumbs up/down on one chat answer, kept as an eval case: the question, the answer and the ids it cited, so a later
// phase can replay it. Private to the user who gave it and removed with its thread.
import mongoose from 'mongoose'

const { Schema } = mongoose

const chatFeedbackSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    threadId: { type: Schema.Types.ObjectId, ref: 'ChatThread', required: true },
    messageId: { type: Schema.Types.ObjectId, ref: 'ChatMessage', required: true },
    rating: { type: String, enum: ['up', 'down'], required: true },
    note: { type: String, default: '', maxlength: 500 },
    question: { type: String, default: '', maxlength: 2000 },
    answer: { type: String, default: '', maxlength: 20_000 },
    answered: { type: Boolean, default: true },
    status: { type: String, enum: ['complete', 'aborted', 'error'], default: 'complete' },
    citedIds: {
      type: [new Schema({ recordType: String, recordId: Schema.Types.ObjectId }, { _id: false })],
      default: [],
    },
  },
  { timestamps: true },
)
chatFeedbackSchema.index({ orgId: 1, userId: 1, messageId: 1 }, { unique: true })
chatFeedbackSchema.index({ orgId: 1, threadId: 1 })

export const ChatFeedback = mongoose.model('ChatFeedback', chatFeedbackSchema)
