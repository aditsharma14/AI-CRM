// Redacts what looks like a secret in saved test output (docs/evidence). The pre-commit hook runs it on staged evidence
// files before the secret scan, so a signing secret a test printed in a failure message never reaches the history.
// Usage: node scripts/redact-secrets.mjs <file>...   (rewrites a file only when something matched)
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Each rule: a pattern, and what stays of it. */
const RULES = [
  [/whsec_[A-Za-z0-9_-]{8,}/g, 'whsec_[redacted]'],
  [/\bgsk_[A-Za-z0-9]{16,}/g, 'gsk_[redacted]'],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, 'sk-[redacted]'],
  [/\bghp_[A-Za-z0-9]{30,}/g, 'ghp_[redacted]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, 'eyJ[redacted jwt]'],
  [/([?&]token=)[0-9a-f]{32,}/gi, '$1[redacted]'], // a reset, invite or verification link the dev log printed
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/gi, '$1[redacted]'],
  [/(mongodb(?:\+srv)?:\/\/[^:\s/@]+:)[^@\s]+(@)/g, '$1[redacted]$2'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted private key]'],
]

/**
 * @param {string} text
 * @returns {string}
 */
export function redact(text) {
  return RULES.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const file of process.argv.slice(2)) {
    const before = readFileSync(file, 'utf8')
    const after = redact(before)
    if (after !== before) {
      writeFileSync(file, after)
      console.log(`redacted secrets in ${file}`)
    }
  }
}
