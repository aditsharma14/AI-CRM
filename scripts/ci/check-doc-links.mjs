// Docs checker: every relative link, #anchor, `path::symbol` and `path::"test title"` citation must resolve; ADRs must be complete.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_FILES = ['readme.md', 'CLAUDE.md', 'WORKLOG.md', 'CONTRIBUTING.md']
const SKIP_DIRS = new Set(['node_modules', '.venv', '__pycache__', '.git'])
const CODE_EXT = /\.(?:js|mjs|cjs|jsx|ts|tsx|py)$/
const MERMAID_TYPES = new Set(
  'graph flowchart sequenceDiagram classDiagram stateDiagram stateDiagram-v2 erDiagram journey gantt pie gitGraph mindmap timeline quadrantChart requirementDiagram C4Context sankey-beta xychart-beta architecture-beta block-beta'.split(
    ' ',
  ),
)
const ADR_SECTIONS = ['Context', 'Decision', 'Alternatives rejected', 'Consequences', 'Proof']

/** GitHub's heading slugs: lowercase, punctuation stripped, each space a hyphen, repeats get -1, -2. */
export function slugger() {
  const seen = new Map()
  return (heading) => {
    const text = heading
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/[`*]/g, '')
      .trim()
      .toLowerCase()
    const base = text.replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '').replace(/ /g, '-')
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return n === 0 ? base : `${base}-${n}`
  }
}

/** Splits a markdown file into prose lines (fences removed), headings, fences and unclosed-fence info. */
function parse(text) {
  const prose = []
  const headings = []
  const fences = []
  let open = null
  text.split(/\r?\n/).forEach((line, i) => {
    const n = i + 1
    const m = /^\s{0,3}(`{3,}|~{3,})\s*([\w-]*)/.exec(line)
    if (open) {
      if (m && m[1][0] === open.marker[0] && m[1].length >= open.marker.length && /^\s{0,3}[`~]+\s*$/.test(line)) {
        fences.push({ ...open, end: n })
        open = null
      } else open.lines.push(line)
      return
    }
    if (m) {
      open = { marker: m[1], lang: m[2], start: n, lines: [] }
      return
    }
    prose.push({ n, line })
    const h = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line)
    if (h) headings.push({ n, level: h[1].length, text: h[2] })
  })
  return { prose, headings, fences, unclosed: open }
}

const read = (file) => fs.readFileSync(file, 'utf8')

function collectFiles(root) {
  const out = []
  const walk = (dir, recursive) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) recursive && walk(full, true)
      else if (e.name.endsWith('.md')) out.push(full)
    }
  }
  for (const f of ROOT_FILES) if (fs.existsSync(path.join(root, f))) out.push(path.join(root, f))
  for (const [dir, rec] of [
    ['docs', true],
    ['bench', false],
    ['AI', true],
  ]) {
    if (fs.existsSync(path.join(root, dir))) walk(path.join(root, dir), rec)
  }
  return out
}

function declares(text, name) {
  const n = name.replace(/[$]/g, '\\$')
  const patterns = [
    `\\b(?:function\\*?|class|const|let|var|def|type|interface|enum)\\s+${n}\\b`,
    `^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+|static\\s+|get\\s+|set\\s+)*${n}\\s*\\([^)]*\\)\\s*\\{`,
    `^\\s*['"]?${n}['"]?\\s*:`,
    `^\\s*${n}\\s*=[^=]`,
    `export\\s*\\{[^}]*\\b${n}\\b[^}]*\\}`,
  ]
  return patterns.some((p) => new RegExp(p, 'm').test(text))
}

const AUDIT_REPORT = /^docs\/evidence\/final\/audit\/round-\d+\.md$/
const SHORT_ROOTS = ['backend/src', 'backend', 'AI/app', 'AI', 'frontend/src']

/**
 * Where a `path::symbol` citation points. Audit reports are an outside reviewer's words and are kept verbatim, so they
 * cite `services/x.js` or a bare `x.js` as they read it in the source; those are found under the source trees (a bare
 * name must be unique there). Everywhere else a citation must be the full path from the repository root.
 * @param {string} root
 * @param {string} file the document
 * @param {string} cited
 * @returns {string}
 */
function resolveCitation(root, file, cited) {
  const full = path.join(root, cited)
  if (fs.existsSync(full) || !AUDIT_REPORT.test(path.relative(root, file).split(path.sep).join('/'))) return full
  for (const prefix of SHORT_ROOTS) {
    const hit = path.join(root, prefix, cited)
    if (fs.existsSync(hit) && fs.statSync(hit).isFile()) return hit
  }
  if (!cited.includes('/')) {
    const matches = []
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules') continue
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.name === cited) matches.push(p)
      }
    }
    for (const prefix of SHORT_ROOTS.slice(0, 1))
      if (fs.existsSync(path.join(root, prefix))) walk(path.join(root, prefix))
    if (matches.length === 1) return /** @type {string} */ (matches[0])
  }
  return full
}

export function checkDocs(root = process.cwd()) {
  const errors = []
  const rel = (f) => path.relative(root, f).split(path.sep).join('/')
  const fail = (file, line, message) => errors.push({ file: rel(file), line, message })
  const slugCache = new Map()
  const slugsOf = (file) => {
    if (!slugCache.has(file)) {
      const slug = slugger()
      slugCache.set(file, new Set(parse(read(file)).headings.map((h) => slug(h.text))))
    }
    return slugCache.get(file)
  }

  const files = collectFiles(root)
  for (const file of files) {
    const doc = parse(read(file))
    if (doc.unclosed) fail(file, doc.unclosed.start, 'unclosed code fence')
    for (const f of doc.fences) {
      if (f.lang !== 'mermaid') continue
      let lines = f.lines.map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'))
      if (lines[0] === '---') lines = lines.slice(lines.indexOf('---', 1) + 1)
      const type = (lines[0] ?? '').split(/\s+/)[0]
      if (!MERMAID_TYPES.has(type)) fail(file, f.start, `mermaid block starts with "${type}", not a diagram type`)
    }

    for (const { n, line } of doc.prose) {
      const codes = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1])
      const bare = line.replace(/`[^`]+`/g, (m) => ' '.repeat(m.length))

      for (const m of bare.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const target = m[1]
        if (/^(?:[a-z][a-z0-9+.-]*:|<)/i.test(target)) continue
        const hash = target.indexOf('#')
        const pathPart = decodeURIComponent((hash < 0 ? target : target.slice(0, hash)).split('?')[0])
        const anchor = hash < 0 ? '' : decodeURIComponent(target.slice(hash + 1)).toLowerCase()
        const dest =
          pathPart === ''
            ? file
            : path.resolve(pathPart.startsWith('/') ? root : path.dirname(file), pathPart.replace(/^\//, ''))
        if (!fs.existsSync(dest)) {
          fail(file, n, `broken link: ${target} (no such file)`)
        } else if (anchor && dest.endsWith('.md') && !slugsOf(dest).has(anchor)) {
          fail(file, n, `broken anchor: ${target} (no heading #${anchor} in ${rel(dest)})`)
        }
      }

      for (const code of codes) {
        const c = /^([^\s:]+\.[A-Za-z0-9]+)::(.+)$/.exec(code)
        if (!c) continue
        const dest = resolveCitation(root, file, c[1])
        if (!fs.existsSync(dest) || fs.statSync(dest).isDirectory()) {
          fail(file, n, `citation ${code}: no such file ${c[1]}`)
          continue
        }
        const text = read(dest)
        const quoted = /^"(.+)"$/.exec(c[2])
        if (quoted) {
          const title = quoted[1]
          if (!text.includes(title) && !text.includes(title.replace(/'/g, "\\'")))
            fail(file, n, `proof ${code}: title "${title}" not found in ${c[1]}`)
          continue
        }
        const sym = c[2].replace(/\(\)$/, '').split('.').pop()
        if (!/^[A-Za-z_$][\w$]*$/.test(sym)) continue
        const found = CODE_EXT.test(dest)
          ? declares(text, sym)
          : new RegExp(`\\b${sym.replace(/\$/g, '\\$')}\\b`).test(text)
        if (!found) fail(file, n, `citation ${code}: ${c[1]} does not declare ${sym}`)
      }
    }

    if (/(?:^|\/)docs\/adr\/\d{4}-[^/]+\.md$/.test(rel(file))) checkAdr(file, doc, text0(file))
    if (rel(file) === 'docs/known-issues.md') checkKnownIssues(file, text0(file))
  }

  // An item cannot be open and resolved at once (audit R1-07, R2): the bold titles of the open entries (everything before the
  // "Resolved" heading) are compared with those of the Resolved table. They match when they share an inline-code token, or
  // when at least 80% of the words of the shorter one occur in the other.
  function checkKnownIssues(file, text) {
    const at = text.search(/^## Resolved\s*$/m)
    if (at < 0) return
    const titles = (part, pattern) =>
      [...part.matchAll(pattern)].map((m) => ({
        title: m[1],
        line: text.slice(0, text.indexOf(m[0])).split('\n').length,
      }))
    const open = titles(text.slice(0, at), /^- \*\*(.+?)\*\*/gm)
    const resolved = titles(text.slice(at), /^\|[^|]*\|\s*\*\*(.+?)\*\*/gm)
    const words = (t) =>
      new Set(
        t
          .toLowerCase()
          .replace(/`[^`]*`/g, ' ')
          .match(/[a-z0-9]{3,}/g) ?? [],
      )
    const codes = (t) => new Set([...t.matchAll(/`([^`]+)`/g)].map((m) => m[1]))
    const same = (a, b) => {
      if ([...codes(a)].some((c) => codes(b).has(c))) return true
      const [x, y] = [words(a), words(b)]
      const shared = [...x].filter((w) => y.has(w)).length
      return Math.min(x.size, y.size) >= 3 && shared / Math.min(x.size, y.size) >= 0.8
    }
    for (const o of open)
      for (const r of resolved)
        if (same(o.title, r.title))
          fail(
            file,
            o.line,
            `"${o.title.slice(0, 70)}" is both open and resolved (Resolved row: "${r.title.slice(0, 70)}")`,
          )
  }

  function text0(file) {
    return read(file)
  }

  function checkAdr(file, doc, text) {
    const names = doc.headings.filter((h) => h.level === 2).map((h) => h.text.trim().toLowerCase())
    for (const s of ADR_SECTIONS)
      if (!names.includes(s.toLowerCase())) fail(file, 1, `ADR is missing the "${s}" section`)
    const at = doc.headings.find((h) => h.level === 2 && h.text.trim().toLowerCase() === 'proof')
    if (at) {
      const lines = text.split(/\r?\n/).slice(at.n)
      const end = lines.findIndex((l) => /^##\s/.test(l))
      const body = (end < 0 ? lines : lines.slice(0, end)).join('\n')
      if (!/`[^`\s:]+\.[A-Za-z0-9]+::"[^`]+"`/.test(body) && !/No direct test/.test(body)) {
        fail(file, at.n, 'ADR Proof needs a `test-file::"title"` citation or the words "No direct test"')
      }
    }
    const index = path.join(path.dirname(file), 'README.md')
    if (!fs.existsSync(index) || !read(index).includes(`(${path.basename(file)})`)) {
      fail(file, 1, `ADR is not linked from the index (docs/adr/README.md)`)
    }
  }

  return errors
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  const errors = checkDocs(root)
  for (const e of errors) console.error(`${e.file}:${e.line}  ${e.message}`)
  console.log(errors.length ? `docs check: ${errors.length} problem(s)` : 'docs check: ok')
  process.exit(errors.length ? 1 : 0)
}
