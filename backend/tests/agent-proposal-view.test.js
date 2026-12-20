// The confirm card's details come from the stored arguments, tool by tool (audit R1-01, R1-16).
import { describe, expect, it } from 'vitest'

import { proposalDetails } from '../src/services/agentProposalView.js'

describe('proposalDetails', () => {
  it('a note shows its whole body', () => {
    const body = 'x'.repeat(500)
    expect(proposalDetails({ tool: 'create_note', args: { body } })).toEqual([{ label: 'Note', value: body }])
    expect(proposalDetails({ tool: 'create_note', args: {} })).toEqual([{ label: 'Note', value: '' }])
  })

  it('an activity shows its type and title, and the due date only when there is one', () => {
    expect(
      proposalDetails({ tool: 'create_activity', args: { type: 'task', title: 'Call Ann', dueDate: '2030-01-02' } }),
    ).toEqual([
      { label: 'Type', value: 'task' },
      { label: 'Title', value: 'Call Ann' },
      { label: 'Due date', value: '2030-01-02' },
    ])
    expect(proposalDetails({ tool: 'create_activity', args: { type: 'call', title: 'Ring' } })).toEqual([
      { label: 'Type', value: 'call' },
      { label: 'Title', value: 'Ring' },
    ])
    expect(proposalDetails({ tool: 'create_activity', args: {} })).toEqual([
      { label: 'Type', value: '' },
      { label: 'Title', value: '' },
    ])
  })

  it('a stage move shows the stage', () => {
    expect(proposalDetails({ tool: 'move_deal_stage', args: { stageKey: 'won' } })).toEqual([
      { label: 'Stage', value: 'won' },
    ])
    expect(proposalDetails({ tool: 'move_deal_stage', args: {} })).toEqual([{ label: 'Stage', value: '' }])
  })

  it('an unknown tool, or no arguments, shows nothing', () => {
    expect(proposalDetails({ tool: 'something_else', args: { body: 'x', stageKey: 'y' } })).toEqual([])
    expect(proposalDetails({ tool: 'create_note' })).toEqual([{ label: 'Note', value: '' }])
  })
})
