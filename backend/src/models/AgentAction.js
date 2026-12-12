// @ts-check
// A change the chat agent proposed. Never applied by the agent: it waits here, with its arguments frozen, until the
// user who was shown it confirms (or rejects) it, or it expires. One row, one atomic transition out of `pending`.
import mongoose from 'mongoose'

const { Schema } = mongoose

export const AGENT_WRITE_TOOLS = ['create_note', 'create_activity', 'move_deal_stage']

const agentActionSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    // The proposer; only they can confirm or reject (another user of the org gets a 404).
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    threadId: { type: Schema.Types.ObjectId, ref: 'ChatThread' },
    messageId: { type: Schema.Types.ObjectId, ref: 'ChatMessage' },
    tool: { type: String, enum: AGENT_WRITE_TOOLS, required: true },
    // Frozen at proposal: ids, not refs (the arguments checked then are the arguments run later).
    args: { type: Schema.Types.Mixed, required: true },
    summary: { type: String, required: true, maxlength: 300 },
    // pending -> confirming (claimed, the write is running) -> done | failed; or pending -> rejected.
    state: { type: String, enum: ['pending', 'confirming', 'done', 'failed', 'rejected'], default: 'pending' },
    expiresAt: { type: Date, required: true },
    resolvedAt: Date,
    result: { type: new Schema({ recordType: String, recordId: Schema.Types.ObjectId }, { _id: false }) },
    error: { type: new Schema({ code: String, message: String }, { _id: false }) },
  },
  { timestamps: true },
)
agentActionSchema.index({ orgId: 1, userId: 1, state: 1, expiresAt: 1 })
agentActionSchema.index({ orgId: 1, threadId: 1 })
// Resolved or expired rows go after a week; they hold ids and a summary, no record text beyond it.
agentActionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 })

export default mongoose.model('AgentAction', agentActionSchema)
