// @ts-check
// One signed POST, with the limits a webhook sender needs: the SSRF-guarded connect, no redirects (a 3xx is just a
// response), a total deadline, and a cap on how much of the answer is read. node:http(s) is used on purpose: it follows
// no redirects, and its `lookup` option is where the address check goes.
import http from 'node:http'
import https from 'node:https'

/**
 * @typedef {object} PostResult
 * @property {number} status
 * @property {number} bytes Response bytes read (at most the cap, plus one chunk).
 * @property {boolean} truncated The answer was longer than the cap and the rest was not read.
 */

/**
 * @param {object} request
 * @param {string} request.url
 * @param {string} request.body
 * @param {Record<string, string>} request.headers
 * @param {number} request.timeoutMs Total: connect, send and the whole answer.
 * @param {number} request.maxBytes
 * @param {import('node:net').LookupFunction | undefined} request.lookup Where addresses come from (the SSRF guard).
 * @returns {Promise<PostResult>}
 * @throws {Error} The connection failed, was refused by the guard, or timed out.
 */
export function postBody({ url, body, headers, timeoutMs, maxBytes, lookup }) {
  const target = new URL(url)
  const transport = target.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = transport.request(
      target,
      {
        method: 'POST',
        headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
        lookup,
        agent: false,
      },
      (res) => {
        let bytes = 0
        const finish = (/** @type {boolean} */ truncated) => {
          clearTimeout(deadline)
          resolve({ status: res.statusCode ?? 0, bytes, truncated })
        }
        res.on('data', (chunk) => {
          bytes += chunk.length
          if (bytes > maxBytes) {
            res.destroy()
            finish(true)
          }
        })
        res.on('end', () => finish(false))
        res.on('error', () => finish(bytes > maxBytes))
      },
    )
    const deadline = setTimeout(() => req.destroy(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs)
    req.on('error', (err) => {
      clearTimeout(deadline)
      reject(err)
    })
    req.end(body)
  })
}
