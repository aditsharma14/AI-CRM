// @ts-check
// What a confirm card shows for a stored proposal: every field the tool will write, taken from the stored arguments
// themselves, so the card and the write cannot differ (audit R1-01: a note used to be clipped to 80 characters on the card).

/** @typedef {{ label: string, value: string }} Detail */

/**
 * @param {{ tool: string, args?: Record<string, unknown> }} action
 * @returns {Detail[]}
 */
export function proposalDetails({ tool, args = {} }) {
  if (tool === 'create_note') return [{ label: 'Note', value: String(args.body ?? '') }]
  if (tool === 'create_activity') {
    return [
      { label: 'Type', value: String(args.type ?? '') },
      { label: 'Title', value: String(args.title ?? '') },
      ...(args.dueDate ? [{ label: 'Due date', value: String(args.dueDate) }] : []),
    ]
  }
  if (tool === 'move_deal_stage') return [{ label: 'Stage', value: String(args.stageKey ?? '') }]
  return []
}
