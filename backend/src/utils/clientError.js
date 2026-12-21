// @ts-check
// The answer to a request Node's HTTP parser refuses before Express sees it (an oversized request line or headers, a
// malformed request). Node would write a bare status line; this writes the one envelope every other error uses (audit N4-05).
// It is the only error written outside middleware/errorHandler.js, because no request object exists yet.

/**
 * @param {number} status
 * @param {string} statusText
 * @param {string} code
 * @param {string} message
 * @returns {string} A whole HTTP/1.1 response that closes the connection.
 */
function respond(status, statusText, code, message) {
  const body = JSON.stringify({ success: false, data: null, error: { code, message }, meta: null })
  return (
    `HTTP/1.1 ${status} ${statusText}\r\nContent-Type: application/json; charset=utf-8\r\n` +
    `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
  )
}

/**
 * Listener for the server's `clientError` event.
 * @param {Error & { code?: string }} err
 * @param {import('node:net').Socket} socket
 * @returns {void}
 */
export function handleClientError(err, socket) {
  if (!socket.writable) {
    socket.destroy()
    return
  }
  const tooLarge = err.code === 'HPE_HEADER_OVERFLOW'
  socket.end(
    tooLarge
      ? respond(
          431,
          'Request Header Fields Too Large',
          'HEADERS_TOO_LARGE',
          'The request line or its headers are too large.',
        )
      : respond(400, 'Bad Request', 'BAD_REQUEST', 'The request could not be understood.'),
  )
}
