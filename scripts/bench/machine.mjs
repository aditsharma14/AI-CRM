// The machine state every bench result file records first: power source, power plan, CPU performance and RAM, so a number is never read without it.
import { execFileSync } from 'node:child_process'
import os from 'node:os'

function ps(command) {
  try {
    return execFileSync(
      `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
      ['-NoProfile', '-Command', command],
      { encoding: 'utf8', timeout: 20000 },
    ).trim()
  } catch {
    return 'unknown'
  }
}

export function machineState() {
  const cpus = os.cpus()
  const onWindows = process.platform === 'win32'
  const battery = onWindows
    ? ps(
        "$b=Get-CimInstance Win32_Battery; if($b){ $src=if($b.BatteryStatus -eq 2){'AC'}else{'battery'}; \"$src $($b.EstimatedChargeRemaining)%\" } else {'AC (no battery)'}",
      )
    : 'unknown'
  const plan = onWindows ? ps('& "$env:SystemRoot\\System32\\powercfg.exe" /getactivescheme') : 'unknown'
  const perf = onWindows
    ? ps("[int](Get-Counter '\\Processor Information(_Total)\\% Processor Performance').CounterSamples.CookedValue")
    : 'unknown'
  return {
    power: battery,
    powerPlan: plan.replace(/^Power Scheme GUID: [\w-]+\s*/, ''),
    cpuPerformancePercent: perf,
    cpu: cpus[0].model.trim(),
    threads: cpus.length,
    ramGb: Math.round(os.totalmem() / 2 ** 30),
    freeRamGb: Math.round(os.freemem() / 2 ** 30),
    os: `${os.type()} ${os.release()}`,
    node: process.version,
  }
}
