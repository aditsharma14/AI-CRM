// The observability stack's files: the compose profile leaves the default stack alone, only Grafana is published (on
// loopback, behind a login with no default password and no anonymous access), the metrics ports are published nowhere,
// and the provisioned datasources, dashboards, scrape targets and rules agree with each other and with the code.
import { readdirSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'
import YAML from 'yaml'

import { env } from '../src/config/index.js'

const root = new URL('../../', import.meta.url)
const read = (p) => readFileSync(new URL(p, root), 'utf8')
const compose = YAML.parse(read('docker-compose.yml'))
const OBS = ['otel-collector', 'jaeger', 'prometheus', 'grafana']
const published = (svc) => (compose.services[svc].ports ?? []).map(String)

describe('compose profile', () => {
  it('puts the whole stack in the observability profile and nothing else', () => {
    for (const name of OBS) expect(compose.services[name].profiles, name).toEqual(['observability'])
    for (const [name, svc] of Object.entries(compose.services)) {
      if (!OBS.includes(name)) expect(svc.profiles, name).toBeUndefined()
    }
  })
  it('default services depend on none of the observability ones', () => {
    for (const [name, svc] of Object.entries(compose.services)) {
      if (OBS.includes(name)) continue
      const deps = Array.isArray(svc.depends_on) ? svc.depends_on : Object.keys(svc.depends_on ?? {})
      for (const d of deps) expect(OBS, `${name} -> ${d}`).not.toContain(d)
    }
  })
  it('publishes no metrics port anywhere; only grafana publishes anything new, on loopback', () => {
    for (const name of Object.keys(compose.services)) {
      for (const p of published(name)) expect(p, `${name} ${p}`).not.toMatch(/(^|:)(9464|9465|9466)$/)
    }
    for (const name of ['otel-collector', 'jaeger', 'prometheus']) expect(published(name), name).toEqual([])
    expect(published('grafana')).toEqual(['127.0.0.1:3000:3000'])
  })
  it('grafana: no anonymous access, no sign-up, no default password', () => {
    const g = compose.services.grafana
    expect(g.environment.GF_AUTH_ANONYMOUS_ENABLED).toBe('false')
    expect(g.environment.GF_USERS_ALLOW_SIGN_UP).toBe('false')
    expect(String(g.environment.GF_SECURITY_ADMIN_PASSWORD)).toBe('${GRAFANA_ADMIN_PASSWORD:-}')
    const script = read('observability/grafana/entrypoint.sh')
    expect(script).toMatch(/-lt 12/)
    expect(script).toMatch(/= "admin"/)
    expect(script).toMatch(/exit 1[\s\S]*exec \/run\.sh/)
  })
  it('tracing is off in the default stack', () => {
    expect(compose.services.api.environment.OTEL_ENABLED).toBe('${OTEL_ENABLED:-false}')
    expect(compose.services.ai.environment.OTEL_ENABLED).toBe('${OTEL_ENABLED:-false}')
  })
})

describe('provisioning', () => {
  const datasources = YAML.parse(read('observability/grafana/provisioning/datasources/datasources.yml')).datasources
  const dir = new URL('observability/grafana/dashboards/', root)
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'))

  it('has three dashboards with unique uids, all on provisioned datasources', () => {
    expect(files.length).toBe(3)
    const uids = files.map((f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8')).uid)
    expect(new Set(uids).size).toBe(3)
    const known = new Set(datasources.map((d) => d.uid))
    for (const f of files) {
      const d = JSON.parse(readFileSync(new URL(f, dir), 'utf8'))
      expect(d.panels.length, f).toBeGreaterThan(4)
      for (const p of d.panels) {
        expect(known.has(p.datasource.uid), `${f}: ${p.title}`).toBe(true)
        for (const t of p.targets) expect(t.expr, `${f}: ${p.title}`).toBeTruthy()
      }
    }
  })
  it('every metric a dashboard or rule uses is one the code defines', () => {
    const defined = [
      ...readFileSync(new URL('backend/src/telemetry/metrics.js', root), 'utf8').matchAll(/name: '(\w+)'/g),
      ...readFileSync(new URL('AI/app/telemetry.py', root), 'utf8').matchAll(/"((?:ai|rag)_\w+)"/g),
    ].map((m) => m[1])
    const text = [
      read('observability/prometheus/rules.yml'),
      ...files.map((f) => readFileSync(new URL(f, dir), 'utf8')),
    ].join('\n')
    // Anything shaped like a metric (ends in a metric suffix); process_* come from the client library's defaults.
    const used = new Set(
      [...text.matchAll(/\b([a-z]+(?:_[a-z]+)+_(?:total|seconds|score|queued|bucket|count|sum))\b/g)]
        .map((m) => m[1])
        .filter((n) => !n.startsWith('process_')),
    )
    for (const name of used) {
      const base = name.replace(/_(bucket|count|sum)$/, '')
      expect(defined, name).toContain(base)
    }
  })
  it('prometheus scrapes the ports the services default to', () => {
    const cfg = YAML.parse(read('observability/prometheus/prometheus.yml'))
    const jobs = Object.fromEntries(cfg.scrape_configs.map((j) => [j.job_name, j]))
    expect(jobs.api.static_configs[0].targets).toEqual([`api:${env.metricsPort}`])
    expect(jobs.worker.dns_sd_configs[0].port).toBe(env.workerMetricsPort)
    expect(jobs.ai.static_configs[0].targets).toEqual(['ai:9466'])
  })
})

describe('rules', () => {
  const rules = YAML.parse(read('observability/prometheus/rules.yml'))
  const alerts = rules.groups.flatMap((g) => g.rules).filter((r) => r.alert)
  it('each SLO has fast, slow and two ticket burn-rate alerts', () => {
    for (const slo of ['api_availability', 'api_latency', 'job_completion', 'chat_ttft']) {
      expect(alerts.filter((a) => a.labels.slo === slo).length, slo).toBe(4)
    }
  })
  it('every alert points at the runbook section', () => {
    for (const a of alerts) expect(a.annotations.runbook, a.alert).toBe('docs/slo.md#responding-to-an-alert')
  })
})
