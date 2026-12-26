// @ts-check
// Money is stored as whole minor units (cents, paise): 12.34 is 1234. A sum of integers is exact; a sum of decimals is
// not (0.1 + 0.2). The API still speaks decimals; these two functions are the only places that convert.
// Every supported currency has 2 decimals (utils/currencies.js).

/**
 * @param {number} major An amount with at most 2 decimals (the `dealValue` rule), for example 12.34.
 * @returns {number} Whole minor units, for example 1234.
 */
export const toMinor = (major) => Math.round(major * 100)

/**
 * @param {number} minor Whole minor units.
 * @returns {number} The decimal amount: the double nearest to minor / 100, which reads as exactly 2 decimals.
 */
export const fromMinor = (minor) => minor / 100

/**
 * What is stored as a deal's `valueMinor`, or null when the decimal cannot be held exactly (not a number, or beyond
 * 2^53 minor units: a 1e300 left from before the rule). A deal with no storable amount counts as 0 in every sum, in the
 * counters and in the groupings alike, so a counter never has to take back what it never added.
 * @param {unknown} value
 * @returns {number | null}
 */
export function storableMinor(value) {
  // Number.isFinite is false for anything that is not a number (it never coerces), so it is also the type check.
  if (!Number.isFinite(value)) return null
  const amount = /** @type {number} */ (value)
  if (amount < 0) return null
  const minor = toMinor(amount)
  return Number.isSafeInteger(minor) ? minor : null
}

/**
 * The amount a deal adds to a sum: its storable minor units, else 0 (see `storableMinor`).
 * @param {unknown} value
 * @returns {number}
 */
export const minorOrZero = (value) => storableMinor(value) ?? 0

/**
 * An aggregation expression for a deal's amount in minor units that also reads a deal not yet migrated (only the decimal
 * `value`) and gives 0 to one that cannot be stored (the same answer as `minorOrZero`). It is what an org reads until its
 * `dealMoneyReady` flag is set (scripts/migrate-deal-money.js --apply); after that the services sum `$valueMinor` alone,
 * which their covered indexes hold.
 */
export const MINOR_OF_DEAL = {
  $ifNull: [
    '$valueMinor',
    {
      $let: {
        vars: { m: { $multiply: ['$value', 100] } },
        in: {
          $cond: [
            { $lte: [{ $abs: '$$m' }, Number.MAX_SAFE_INTEGER] },
            // Math.round's rule, half up: Mongo's $round goes to the even neighbour (0.125 -> 12, not 13). The fraction
            // m - floor(m) is exact in a double, so no sum like m + 0.5 can round the wrong way.
            {
              $let: {
                vars: { f: { $floor: '$$m' } },
                in: { $cond: [{ $gte: [{ $subtract: ['$$m', '$$f'] }, 0.5] }, { $add: ['$$f', 1] }, '$$f'] },
              },
            },
            0,
          ],
        },
      },
    },
  ],
}

/**
 * @param {boolean} ready The org's `dealMoneyReady`.
 * @returns {string | typeof MINOR_OF_DEAL} What `$sum` adds.
 */
export const minorExpr = (ready) => (ready ? '$valueMinor' : MINOR_OF_DEAL)
