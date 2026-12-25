# Owner tasks

Things only the repository owner can do (accounts, secrets, DNS, settings). Everything else is in the repository.
Done items move to the table at the bottom.

## Open

| # | Task | Needed for | How |
|---|---|---|---|
| 1 | Create the Oracle Cloud Always Free account and the A1 VM (4 OCPU, 24 GB) | the live demo | [deploy.md §1](deploy.md#1-the-vm) |
| 2 | Open ports 80 and 443 (and 22 from your address only) in the security list and in the VM's iptables | the live demo | [deploy.md §1](deploy.md#1-the-vm) |
| 3 | Buy or choose a domain, point an `A` record at the VM, put it in `deploy/Caddyfile` | HTTPS | [deploy.md §4](deploy.md#4-first-boot) |
| 4 | Generate the production secrets into `deploy/.env.production` on the VM, and keep a copy in a password manager | the live demo | [deploy.md §3](deploy.md#3-the-code-and-the-secrets) |
| 5 | Create a private OCI Object Storage bucket, install the OCI CLI on the VM, allow the VM to write to the bucket, set `OCI_BACKUP_BUCKET`, enable the weekly timer, and run the restore drill once | backups | [deploy.md §6](deploy.md#6-backups-off-the-vm) |
| 6 | Optional: add the repository secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` (and the variable `DEPLOY_PATH`) to turn on deploys from GitHub | auto deploy | [deploy-ssh.yml](../.github/workflows/deploy-ssh.yml) |
| 7 | Set the repository variable `DEPLOY_URL` to the https address | uptime probe | [uptime.yml](../.github/workflows/uptime.yml) |
| 8 | Optional: add the two new CI jobs (`prod-overlay`, `arm64`) to the required checks in the repository ruleset once they have been green for a while | CI gate | [ci.md](ci.md) |
| 9 | `GROQ_API_KEY` in `deploy/.env.production` on the VM (a free key; the production overlay refuses to start without it), and optionally as the repository secret `GROQ_API_KEY` so the weekly Groq evals run. It is already in `AI/.env` locally | the live demo with real AI | [deploy.md §3](deploy.md#3-the-code-and-the-secrets), [ai.md](ai.md#groq-the-hosted-provider-free-tier-and-the-fallback) |
| 10 | For the hosted demo: set `DEMO_MODE=true`, `DEMO_SEED_ALLOWED=true` and the seven `DEMO_PASSWORD_*` values in `deploy/.env.production`, run `docker compose … exec api node scripts/seed-demo.js` once, then put the public URL in the readme's "hosted demo" section | the live demo | [ADR 0032](adr/0032-a-seeded-demo-mode-read-only-where-it-matters-reset-every-night.md) |
| 11 | Pick an SMTP provider with a free tier (any that gives SMTP credentials and lets you verify a sender domain), verify the sender, and set `EMAIL_ENABLED=true`, `EMAIL_TRANSPORT=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` and `APP_URL` in `deploy/.env.production`. Until then production keeps `EMAIL_ENABLED=false`. Not for the demo: its accounts are seeded verified | real verification, reset and invite mail | [ADR 0035](adr/0035-email-through-a-port-with-verification-reset-and-invite-links.md), [backend/.env.example](../backend/.env.example) |
| 12 | Decide about email templates (D20). I built the recommended option (a): "Email this lead" on the lead page opens your own mail app with a template filled in, no provider needed. If you would rather remove the feature, say so: delete the Email templates section in Settings → Pipeline, the `/org/email-templates` routes, and `EmailLead.jsx` (one commit, three files plus tests). Otherwise: open a lead with an email address, pick a template, click the link, and check your mail app fills subject and body | D20 | [ADR 0043](adr/0043-a-blank-clears-in-an-update-is-not-given-in-a-create-and-every-daily-field-has-a-control.md) |

## Done

| Task | When |
|---|---|
| Install Docker Desktop with WSL 2 (local drills, ARM builds, the prod-overlay boot) | 2026-12-19 |
| Repair the system PATH so `taskkill` and `wsl` resolve | 2026-12-19 |
