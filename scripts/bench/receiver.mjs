// A webhook receiver for the worker bench: answers every POST with 200 at once and counts them. GET /count reads the
// count and the time of the first and last delivery. Local only, so the bench measures the relay and not the internet.
//   node scripts/bench/receiver.mjs <port>
import http from 'node:http'

let count = 0
let first = 0
let last = 0
http
  .createServer((req, res) => {
    if (req.method === 'GET') {
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ count, first, last }))
    }
    req.resume()
    req.on('end', () => {
      count += 1
      last = Date.now()
      if (!first) first = last
      res.writeHead(200)
      res.end('ok')
    })
  })
  .listen(Number(process.argv[2]), '127.0.0.1')
