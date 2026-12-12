// @ts-check
// Chat threads and their messages. Private to the user who started them: every query carries orgId and userId.
import mongoose from 'mongoose'

const { Schema } = mongoose

const chatThreadSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, trim: true, maxlength: 80 },
  },
  { timestamps: true },
)
chatThreadSchema.index({ orgId: 1, userId: 1, updatedAt: -1 })

const citationSchema = new Schema(
  {
    n: Number,
    recordType: { type: String, enum: ['lead', 'deal', 'contact', 'company', 'note'] },
    recordId: Schema.Types.ObjectId,
    title: String,
  },
  { _id: false },
)

const chatMessageSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    threadId: { type: Schema.Types.ObjectId, ref: 'ChatThread', required: true },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    content: { type: String, default: '', maxlength: 20_000 },
    citations: { type: [citationSchema], default: [] },
    // complete; aborted (the user left mid-answer: the text so far is kept); error (the AI failed or timed out).
    status: { type: String, enum: ['complete', 'aborted', 'error'], default: 'complete' },
    answered: { type: Boolean, default: true },
    // The agent's tool steps (name and outcome only: results stay out of storage) and the changes it proposed.
    steps: {
      type: [new Schema({ name: String, ok: Boolean, summary: { type: String, maxlength: 200 } }, { _id: false })],
      default: undefined,
    },
    proposals: { type: [Schema.Types.ObjectId], default: undefined },
  },
  { timestamps: true },
)
chatMessageSchema.index({ orgId: 1, userId: 1, threadId: 1, createdAt: 1 })

/** One row per message sent, for the hourly limits (a count per message, not per thread). */
const chatCallSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    at: { type: Date, required: true },
  },
  { versionKey: false },
)
chatCallSchema.index({ at: 1 }, { expireAfterSeconds: 3600 })
chatCallSchema.index({ orgId: 1, userId: 1, at: 1 })

/** One row per agent planning step, for the hourly step limits (every step counts, not only the message). */
const agentCallSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    at: { type: Date, required: true },
  },
  { versionKey: false },
)
agentCallSchema.index({ at: 1 }, { expireAfterSeconds: 3600 })
agentCallSchema.index({ orgId: 1, userId: 1, at: 1 })

export const AgentCall = mongoose.model('AgentCall', agentCallSchema)
export const ChatThread = mongoose.model('ChatThread', chatThreadSchema)
export const ChatMessage = mongoose.model('ChatMessage', chatMessageSchema)
export const ChatCall = mongoose.model('ChatCall', chatCallSchema)
