import { describe, expect, it } from 'vitest'

import { fillTemplate, mailtoFor } from './mailto.js'

const LEAD = { name: 'Asha Rao', email: 'asha@acme.test', phone: '555 0100 99', companyId: { name: 'Acme' } }

describe('fillTemplate', () => {
  it('fills the lead name, company, email and phone, and leaves other braces alone', () => {
    expect(fillTemplate('Hi {{name}} of {{company}} ({{email}}, {{phone}}) {{other}}', LEAD)).toBe(
      'Hi Asha Rao of Acme (asha@acme.test, 555 0100 99) {{other}}',
    )
  })
  it('fills what the lead lacks with nothing, not with "undefined"', () => {
    expect(fillTemplate('Hi {{name}} at {{company}}.', { name: 'Bo' })).toBe('Hi Bo at .')
  })
})

describe('mailtoFor', () => {
  it('is a mailto link with the subject and body encoded', () => {
    const url = mailtoFor(LEAD, { subject: 'Quote for {{company}}', body: 'Hi {{name}},\n\nThanks & regards' })
    expect(url.startsWith('mailto:asha%40acme.test?')).toBe(true)
    const params = new URLSearchParams(url.split('?')[1])
    expect(params.get('subject')).toBe('Quote for Acme')
    expect(params.get('body')).toBe('Hi Asha Rao,\n\nThanks & regards')
  })
  it('cannot be built for a lead with no address', () => {
    expect(mailtoFor({ name: 'Bo' }, { subject: 's', body: 'b' })).toBeNull()
  })
})
