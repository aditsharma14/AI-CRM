// @ts-check
// Account schema: credentials, org ref, role, refresh-token hashes, profile.
import bcrypt from 'bcrypt'
import mongoose from 'mongoose'

const { Schema } = mongoose

// One per issued refresh token. A login starts a family; each refresh marks its token rotated and adds the next one
// to the same family. Rotated tokens stay until they expire, so a replay can be recognised (authService.refresh).
const refreshTokenSchema = new Schema(
  {
    hash: { type: String, required: true },
    // Absent only on tokens stored before families existed; refresh gives them one.
    familyId: { type: String },
    rotatedAt: { type: Date },
    // The server's own deadline for this token (issue time + REFRESH_TOKEN_TTL), whatever the cookie says. Absent on
    // tokens stored before it existed: those are judged by createdAt plus the TTL.
    expiresAt: { type: Date },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false },
)

const userSchema = new Schema(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    password: { type: String, required: true, select: false },
    role: { type: String, enum: ['owner', 'admin', 'manager', 'member'], required: true, default: 'member' },
    avatarUrl: { type: String },
    isEmailVerified: { type: Boolean, default: false },

    // Hashed, never the raw token — rotated on every refresh (see authService).
    refreshTokens: { type: [refreshTokenSchema], default: [], select: false },

    emailVerificationTokenHash: { type: String, select: false },
    emailVerificationExpires: { type: Date, select: false },
    // When a verification mail was last asked for: the resend cooldown.
    emailVerificationSentAt: { type: Date, select: false },
    // Wrong passwords tried against the current link; the fifth spends it (ADR 0044).
    emailVerificationAttempts: { type: Number, select: false },
    passwordResetTokenHash: { type: String, select: false },
    passwordResetExpires: { type: Date, select: false },
    // Raised by every password change or reset; an access token carries the value it was signed with (`tv`), and one below it
    // is refused (ADR 0041). A user from before this field reads as 0.
    tokenVersion: { type: Number, default: 0 },
  },
  {
    timestamps: true,
    // Declared here rather than assigned to userSchema.methods afterwards so
    // the type checker sees comparePassword on User documents.
    methods: {
      /**
       * Only meaningful on a document loaded with .select('+password').
       * @param {string} candidate Plaintext password from the login form.
       * @returns {Promise<boolean>}
       */
      comparePassword(candidate) {
        return bcrypt.compare(candidate, this.password)
      },
    },
  },
)

userSchema.index({ orgId: 1, role: 1 })
userSchema.index({ 'refreshTokens.hash': 1 })

// Mongoose 9 no longer forwards `next` to async middleware — returning the
// promise (or, here, implicitly awaiting) is what signals completion.
/**
 * The stored form of a password (bcrypt, cost 10). Save hooks use it, and so does a write that bypasses them, such as the
 * atomic password reset.
 * @param {string} password
 * @returns {Promise<string>}
 */
export const hashPassword = (password) => bcrypt.hash(password, 10)

userSchema.pre('save', async function hashPasswordIfChanged() {
  if (!this.isModified('password')) return
  this.password = await hashPassword(this.password)
})

/** Plain field shape inferred from the schema — what services read and write. */
/** @typedef {import('mongoose').InferSchemaType<typeof userSchema>} UserRecord */

export default mongoose.model('User', userSchema)
