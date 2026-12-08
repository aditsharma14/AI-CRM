// Playwright global teardown: free the run's ports if anything still listens on them, and say what was killed. The
// servers are the run's own (reuseExistingServer is false and these ports are reserved for e2e), so killing is safe.
// Uses absolute System32 paths on Windows so it works even when PATH is the very thing that is broken.
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const SYSTEM32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')

/** Pids listening on `port`. */
function listeners(port) {
  if (process.platform === 'win32') {
    const out = spawnSync(path.join(SYSTEM32, 'netstat.exe'), ['-ano', '-p', 'tcp'], { encoding: 'utf8' }).stdout ?? ''
    const pids = new Set()
    for (const line of out.split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/)
      // Proto, Local address, Foreign address, State, PID
      if (cols[3] === 'LISTENING' && cols[1]?.endsWith(`:${port}`)) pids.add(Number(cols[4]))
    }
    return [...pids].filter((pid) => pid > 0)
  }
  const out = spawnSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout ?? ''
  return out.split('\n').filter(Boolean).map(Number)
}

function kill(pid) {
  if (process.platform === 'win32') spawnSync(path.join(SYSTEM32, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'])
  else process.kill(pid, 'SIGKILL')
}

/** @param {number[]} ports */
export function freePorts(ports) {
  for (const port of ports) {
    for (const pid of listeners(port)) {
      try {
        kill(pid)
        console.log(`[e2e teardown] port ${port} was still in use: killed pid ${pid} (and its children)`)
      } catch (err) {
        console.warn(`[e2e teardown] could not kill pid ${pid} on port ${port}: ${err.message}`)
      }
    }
  }
}
