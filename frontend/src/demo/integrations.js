// The demo's webhooks and CSV import, in memory: the real API's rules and exact shapes (contracts/api-shapes.json), with
// nothing sent anywhere. The relay does not exist in the browser, so each new endpoint starts with two sample
// deliveries, and an import "runs" when it is polled.
import { IMPORT_FIELDS, WEBHOOK_EVENTS } from '../lib/constants.js'

const HOUR = 3_600_000
const PLURAL = { lead: 'leads', contact: 'contacts', company: 'companies' }
const MAX_ENDPOINTS = 20

/** The CSV reader of backend/src/utils/csv.js, without its limits: quotes, doubled quotes, CRLF, a BOM. */
export function parseCsv(text) {
  const input = text.startsWith('﻿') ? text.slice(1) : text
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  let touched = false
  const endRow = () => {
    row.push(cell)
    if (row.length > 1 || row[0] !== '' || touched) rows.push(row)
    row = []
    cell = ''
    touched = false
  }
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"'
          i += 1
        } else quoted = false
      } else cell += ch
    } else if (ch === '"' && cell === '') {
      quoted = true
      touched = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
      touched = true
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1
      endRow()
    } else cell += ch
  }
  if (cell !== '' || row.length > 0 || touched) endRow()
  return rows
}

/** Why a webhook URL is refused (the backend's SSRF guard, for the addresses a visitor is likely to try), or null. */
export function urlProblem(text) {
  let url
  try {
    url = new URL(text)
  } catch {
    return 'The URL is not valid.'
  }
  if (url.protocol !== 'https:') return 'Only https URLs are allowed.'
  if (url.username || url.password) return 'The URL must not contain a user name or password.'
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || ['.localhost', '.local', '.internal'].some((s) => host.endsWith(s))) {
    return `The host ${host} is not allowed (internal name).`
  }
  if (host.startsWith('[')) return `The address ${host} is not allowed.`
  const parts = host.split('.').map(Number)
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = parts
    const why =
      a === 0 || a >= 224
        ? 'reserved'
        : a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
          ? 'private'
          : a === 127
            ? 'loopback'
            : a === 169 && b === 254
              ? 'link-local and cloud metadata'
              : a === 100 && b >= 64 && b <= 127
                ? 'carrier-grade NAT'
                : null
    if (why) return `The address ${host} is not allowed (${why}).`
  }
  return null
}

const squash = (text) => [...text.toLowerCase()].filter((c) => /[a-z0-9]/.test(c)).join('')
const ALIASES = {
  name: ['name', 'fullname', 'companyname'],
  email: ['email', 'emailaddress', 'mail'],
  phone: ['phone', 'phonenumber', 'tel', 'telephone', 'mobile'],
  source: ['source', 'leadsource'],
  title: ['title', 'jobtitle'],
  domain: ['domain', 'website'],
  industry: ['industry'],
  size: ['size', 'companysize'],
}
const secretValue = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return `whsec_${btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')}`
}

/**
 * @param {{ stamp: () => string, now: () => Date, newId: () => string, orgId: string,
 *   existing: (resource: string) => { email?: string, name?: string }[],
 *   createRecord: (resource: string, actor: object, body: object) => unknown,
 *   errors: { badRequest: Function, notFound: Function, conflict: Function } }} deps
 */
export function createIntegrationsDemo({ stamp, now, newId, orgId, existing, createRecord, errors }) {
  const { badRequest, notFound, conflict } = errors
  const hooks = []
  const deliveries = []
  const imports = new Map()

  const hookView = (h) => ({
    _id: h._id,
    url: h.url,
    description: h.description,
    events: h.events,
    active: h.active,
    createdBy: null, // the demo's endpoints are made by a visitor with no account of their own
    secretHint: h.secretHint,
    previousSecretExpiresAt: h.previousSecretExpiresAt,
    consecutiveFailures: h.consecutiveFailures,
    disabledAt: h.disabledAt,
    disabledReason: h.disabledReason,
    createdAt: h.createdAt,
    updatedAt: h.updatedAt,
  })
  const findHook = (id) => {
    const hook = hooks.find((h) => h._id === id)
    if (!hook) throw notFound('Webhook endpoint not found.')
    return hook
  }

  function sampleDeliveries(hook) {
    const at = now()
    const make = (fields) => ({
      _id: newId(),
      orgId,
      endpointId: hook._id,
      eventId: newId(),
      aggregateId: newId(),
      version: 1,
      redeliveries: 0,
      createdAt: new Date(at.getTime() - 2 * HOUR).toISOString(),
      ...fields,
    })
    deliveries.push(
      make({
        eventType: 'lead.created',
        state: 'done',
        attempts: 1,
        lastStatus: 200,
        lastError: null,
        attemptLog: [{ at: stamp(), status: 200, latencyMs: 84, error: null }],
        finishedAt: stamp(),
        expireAt: new Date(at.getTime() + 30 * 24 * HOUR).toISOString(),
        nextAttemptAt: stamp(),
      }),
      make({
        eventType: 'deal.stage_changed',
        state: 'dead',
        attempts: 6,
        lastStatus: 500,
        lastError: 'HTTP 500',
        attemptLog: [{ at: stamp(), status: 500, latencyMs: 41, error: 'HTTP 500' }],
        finishedAt: stamp(),
        nextAttemptAt: stamp(),
      }),
    )
  }

  const checkEvents = (events) => {
    if (!Array.isArray(events) || events.length === 0) throw badRequest('events: choose at least one event')
    if (events.some((e) => e !== '*' && !WEBHOOK_EVENTS.includes(e))) throw badRequest('events: unknown event type')
  }

  const webhooks = {
    list: () => hooks.map(hookView),
    create(body) {
      const url = String(body?.url ?? '').trim()
      if (!url) throw badRequest('url: URL is required')
      checkEvents(body.events)
      const problem = urlProblem(url)
      if (problem) throw badRequest(problem, 'UNSAFE_URL')
      if (hooks.length >= MAX_ENDPOINTS)
        throw conflict(`An organization can have at most ${MAX_ENDPOINTS} webhook endpoints.`, 'LIMIT_REACHED')
      const secret = secretValue()
      const hook = {
        _id: newId(),
        url,
        description: body.description ?? '',
        events: body.events,
        active: true,
        secretHint: secret.slice(-4),
        previousSecretExpiresAt: null,
        consecutiveFailures: 0,
        disabledAt: null,
        disabledReason: null,
        createdAt: stamp(),
        updatedAt: stamp(),
      }
      hooks.push(hook)
      sampleDeliveries(hook)
      return { ...hookView(hook), secret }
    },
    update(id, body) {
      const hook = findHook(id)
      if (body.url !== undefined) {
        const problem = urlProblem(String(body.url))
        if (problem) throw badRequest(problem, 'UNSAFE_URL')
        hook.url = body.url
      }
      if (body.events !== undefined) {
        checkEvents(body.events)
        hook.events = body.events
      }
      if (body.description !== undefined) hook.description = body.description
      if (body.active !== undefined) {
        hook.active = body.active
        if (body.active) Object.assign(hook, { consecutiveFailures: 0, disabledAt: null, disabledReason: null })
      }
      hook.updatedAt = stamp()
      return hookView(hook)
    },
    remove(id) {
      const hook = findHook(id)
      hooks.splice(hooks.indexOf(hook), 1)
      for (let i = deliveries.length - 1; i >= 0; i--) if (deliveries[i].endpointId === id) deliveries.splice(i, 1)
      return { deleted: true }
    },
    rotate(id, body) {
      const hook = findHook(id)
      const secret = secretValue()
      hook.secretHint = secret.slice(-4)
      const hours = body?.overlapHours ?? 24
      hook.previousSecretExpiresAt = hours > 0 ? new Date(now().getTime() + hours * HOUR).toISOString() : null
      hook.updatedAt = stamp()
      return { ...hookView(hook), secret }
    },
    deliveries(id, params) {
      findHook(id)
      const state = params.get('state')
      return deliveries
        .filter((d) => d.endpointId === id && (!state || d.state === state))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, Number(params.get('limit') ?? 50))
    },
    redeliver(id, deliveryId) {
      findHook(id)
      const d = deliveries.find((x) => x._id === deliveryId && x.endpointId === id)
      if (!d) throw notFound('Delivery not found.')
      Object.assign(d, {
        state: 'queued',
        attempts: 0,
        lastStatus: null,
        lastError: null,
        finishedAt: null,
        nextAttemptAt: stamp(),
      })
      d.redeliveries += 1
      delete d.expireAt
      return d
    },
    purgeDead(id) {
      findHook(id)
      let purged = 0
      for (let i = deliveries.length - 1; i >= 0; i--) {
        if (deliveries[i].endpointId === id && deliveries[i].state === 'dead') {
          deliveries.splice(i, 1)
          purged += 1
        }
      }
      return { purged }
    },
  }

  // ---- CSV import
  const view = (job) => ({
    _id: job._id,
    resource: job.resource,
    filename: job.filename,
    state: job.state,
    headers: job.headers,
    rowCount: job.rowCount,
    mapping: job.mapping,
    progress: job.progress,
    errors: job.errors,
    error: null,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  })
  const mine = (actor, id) => {
    const job = imports.get(id)
    if (!job || job.userId !== actor.id) throw notFound('Import not found.')
    return job
  }
  const columnsOf = (job, mapping) => {
    const allowed = IMPORT_FIELDS[job.resource].map(([field]) => field)
    const out = {}
    for (const [field, header] of Object.entries(mapping ?? {})) {
      if (!allowed.includes(field))
        throw badRequest(`mapping: "${field}" cannot be imported into a ${job.resource}.`, 'BAD_MAPPING')
      const at = job.headers.indexOf(header)
      if (at < 0) throw badRequest(`mapping: the file has no column "${header}".`, 'BAD_MAPPING')
      out[field] = at
    }
    if (!('name' in out)) throw badRequest('mapping: choose the column that holds the name')
    return out
  }
  /** Validates and dedupes every row (in the file, and against the demo's records). */
  function analyze(job, mapping) {
    const columns = columnsOf(job, mapping)
    const dedupeBy = job.resource === 'company' ? 'name' : 'email'
    const known = new Set(
      existing(PLURAL[job.resource])
        .map((r) => String(r[dedupeBy] ?? '').toLowerCase())
        .filter(Boolean),
    )
    const seen = new Set()
    return job.rows.map((cells, i) => {
      const data = {}
      for (const [field, at] of Object.entries(columns)) {
        const value = (cells[at] ?? '').trim()
        if (value !== '') data[field] = value
      }
      const problems = []
      if (!data.name) problems.push('name: Too small: expected string to have >=1 characters')
      if (data.email && !(data.email.includes('@') && data.email.includes('.')))
        problems.push('email: Invalid email address')
      if (problems.length) return { line: i + 2, status: 'invalid', data, errors: problems }
      const key = (data[dedupeBy] ?? '').toLowerCase()
      if (key && seen.has(key)) return { line: i + 2, status: 'duplicate_in_file', data }
      if (key) seen.add(key)
      if (key && known.has(key)) return { line: i + 2, status: 'duplicate_existing', data }
      return { line: i + 2, status: 'valid', data }
    })
  }
  const counts = (rows) => {
    const n = (s) => rows.filter((r) => r.status === s).length
    return {
      total: rows.length,
      valid: n('valid'),
      invalid: n('invalid'),
      duplicateInFile: n('duplicate_in_file'),
      duplicateExisting: n('duplicate_existing'),
    }
  }

  const csvImport = {
    upload(actor, { resource, filename, text }) {
      if (!IMPORT_FIELDS[resource]) throw badRequest('resource: must be one of lead, contact, company')
      if (text.includes('�'))
        throw badRequest('The file is not valid UTF-8 (save it as "CSV UTF-8").', 'INVALID_ENCODING')
      const [head, ...rows] = parseCsv(text)
      if (!head || rows.length === 0)
        throw badRequest('The file needs a header row and at least one row.', 'EMPTY_FILE')
      const headers = head.map((h) => h.trim())
      if (headers.some((h) => !h) || new Set(headers).size !== headers.length) {
        throw badRequest('The header row needs distinct, non-empty names.', 'BAD_HEADER')
      }
      const suggestedMapping = {}
      for (const [field] of IMPORT_FIELDS[resource]) {
        const hit = headers.find((h) => (ALIASES[field] ?? [field]).includes(squash(h)))
        if (hit) suggestedMapping[field] = hit
      }
      const job = {
        _id: newId(),
        userId: actor.id,
        resource,
        filename: filename ?? '',
        state: 'uploaded',
        headers,
        rows,
        rowCount: rows.length,
        mapping: null,
        progress: { cursor: 0, processed: 0, created: 0, skippedDuplicates: 0, invalid: 0 },
        errors: [],
        createdAt: stamp(),
        finishedAt: null,
        actor,
      }
      imports.set(job._id, job)
      return { ...view(job), sample: rows.slice(0, 5), suggestedMapping }
    },
    get(actor, id) {
      const job = mine(actor, id)
      // The browser has no worker: the first poll of a queued import does the work and says "running", the next "done".
      if (job.state === 'running') {
        job.state = 'done'
        job.finishedAt = stamp()
      } else if (job.state === 'queued') {
        const rows = analyze(job, job.mapping)
        // Records are the importer's own: createRecord applies the usual ownership rules to the actor.
        for (const row of rows) if (row.status === 'valid') createRecord(PLURAL[job.resource], job.actor, row.data)
        const c = counts(rows)
        job.progress = {
          cursor: rows.length,
          processed: rows.length,
          created: c.valid,
          skippedDuplicates: c.duplicateInFile + c.duplicateExisting,
          invalid: c.invalid,
        }
        job.errors = rows
          .filter((r) => r.status === 'invalid')
          .slice(0, 100)
          .map((r) => ({ line: r.line, message: r.errors.join('; ') }))
        job.state = 'running'
      }
      return view(job)
    },
    preview(actor, id, mapping) {
      const job = mine(actor, id)
      if (job.state !== 'uploaded') throw conflict('This import has already been applied.', 'ALREADY_APPLIED')
      const rows = analyze(job, mapping)
      return { counts: counts(rows), rows: rows.slice(0, 20) }
    },
    apply(actor, id, { mapping, dryRun }) {
      const job = mine(actor, id)
      if (job.state !== 'uploaded') throw conflict('This import has already been applied.', 'ALREADY_APPLIED')
      const rows = analyze(job, mapping)
      if (dryRun) return [{ counts: counts(rows), issues: rows.filter((r) => r.status !== 'valid').slice(0, 200) }]
      if ([...imports.values()].some((j) => j.actor.orgId === actor.orgId && ['queued', 'running'].includes(j.state))) {
        throw conflict(
          'Another import is already running for this organization. Wait for it to finish.',
          'IMPORT_IN_PROGRESS',
        )
      }
      Object.assign(job, { state: 'queued', mapping })
      return [view(job), 202]
    },
  }

  return { webhooks, csvImport }
}

const EXPORT_COLUMNS = {
  leads: ['name', 'email', 'phone', 'source', 'status', 'score', 'ownerId', 'companyId', 'createdAt'],
  contacts: ['name', 'email', 'phone', 'title', 'tags', 'ownerId', 'companyId', 'createdAt'],
  companies: ['name', 'domain', 'industry', 'size', 'ownerId', 'createdAt'],
}

const cell = (value) => {
  if (value === null || value === undefined) return ''
  const text = Array.isArray(value) ? value.join(';') : String(value)
  // The backend's formula-injection escape (utils/csv.js): = + - @ tab and CR start a formula in a spreadsheet.
  const safe =
    ['=', '+', '-', '@', '\t', '\r'].some((c) => text.startsWith(c)) && typeof value !== 'number' ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

/** The CSV of an export: a byte order mark, the header, one line per record. */
export function exportCsv(resource, records) {
  const columns = EXPORT_COLUMNS[resource]
  const lines = [columns, ...records.map((r) => columns.map((c) => r[c]))]
  return `\uFEFF${lines.map((line) => line.map(cell).join(',')).join('\r\n')}\r\n`
}
