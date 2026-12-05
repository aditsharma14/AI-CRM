// @ts-check
// What a pipeline stage does to a deal that enters it: the one reading of a stage's `closes` flag.

/** @typedef {'won' | 'lost'} ClosingStatus */
/** @typedef {{ key: string, closes?: ClosingStatus | null }} StageLike */

/** The keys that closed deals before `closes` existed; they are only a fallback for stages that carry no flag. */
const LEGACY_CLOSING_KEYS = /** @type {const} */ (['won', 'lost'])

/**
 * True for a stage that predates the flag: nothing stored in `closes` (not even null, which means "closes nothing" on
 * purpose) and a key that used to close deals. scripts/backfill-closing-stages.js flags these for good.
 * @param {StageLike} stage
 * @returns {boolean}
 */
export function isUnflaggedClosing(stage) {
  return stage.closes === undefined && /** @type {readonly string[]} */ (LEGACY_CLOSING_KEYS).includes(stage.key)
}

/**
 * The status a deal gets in this stage, or null when the stage doesn't close it. The flag decides; a stage with no
 * flag at all falls back to its key, so an org that hasn't been backfilled keeps closing on won/lost.
 * @param {StageLike} stage
 * @returns {ClosingStatus | null}
 */
export function closesOf(stage) {
  if (stage.closes !== undefined) return stage.closes
  return isUnflaggedClosing(stage) ? /** @type {ClosingStatus} */ (stage.key) : null
}
