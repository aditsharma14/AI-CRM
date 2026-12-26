// Per-file mutation floors (audit R1-16): the weekly job's total threshold is 90, but a file that cannot reach 90 has its own
// measured floor in mutation-floors.json, so it cannot slip below what was measured. Raise a floor when a score rises; never lower one.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Score per file as Stryker counts it: killed or timed out, of every mutant that was tried (ignored ones left out). */
export function fileScores(report) {
  const scores = {}
  for (const [file, { mutants }] of Object.entries(report.files)) {
    const tried = mutants.filter((m) => !['Ignored', 'CompileError'].includes(m.status))
    const killed = tried.filter((m) => m.status === 'Killed' || m.status === 'Timeout').length
    scores[file.replaceAll('\\', '/')] = tried.length === 0 ? 100 : (killed / tried.length) * 100
  }
  return scores
}

/** Every floor that is not met (a file missing from the report counts as not met). */
export function belowFloor(scores, floors) {
  return Object.entries(floors)
    .filter(([file, floor]) => !(scores[file] >= floor))
    .map(([file, floor]) => ({ file, floor, score: scores[file] ?? null }))
}

/** The floors of the files a report holds: a run of one file checks that file only. */
export function onlyPresent(floors, scores) {
  return Object.fromEntries(Object.entries(floors).filter(([file]) => file in scores))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'))
  const report = JSON.parse(
    readFileSync(new URL('../../backend/reports/mutation/mutation.json', import.meta.url), 'utf8'),
  )
  const scores = fileScores(report)
  const floors = read('./mutation-floors.json')
  const failed = belowFloor(scores, process.argv.includes('--present') ? onlyPresent(floors, scores) : floors)
  for (const f of failed)
    console.error(`${f.file}: ${f.score?.toFixed(2) ?? 'not in the report'} is under its floor ${f.floor}`)
  if (failed.length) process.exit(1)
  console.log('every mutation floor is met')
}
