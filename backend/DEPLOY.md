# Deploying Quantara on one server

This runs the whole stack (Postgres, Redis, backend, frontend, daily backups) on a single VM,
behind Caddy for HTTPS. An Oracle Cloud "Always Free" Ampere VM is enough: the stack idles at
about 1 GB of RAM and every image has an ARM build.

## 1. The VM (Oracle Cloud)

1. Compute → Instances → Create: shape `VM.Standard.A1.Flex` (2 OCPU, 12 GB fits in the free
   tier), Ubuntu 24.04, boot volume 100 GB, and your SSH public key.
   "Out of host capacity" is common for A1: try another availability domain, or upgrade the
   account to Pay-As-You-Go (free-tier resources still cost nothing).
2. Open TCP 80 and 443 in **both** firewalls:
   - Console: the subnet's Security List → Add Ingress Rules, source `0.0.0.0/0`, ports 80 and 443.
   - On the VM (Oracle's Ubuntu image blocks everything but SSH):
     ```bash
     sudo iptables -I INPUT 6 -p tcp -m multiport --dports 80,443 -j ACCEPT
     sudo netfilter-persistent save
     ```
3. Point a domain at the VM's public IP (a free DuckDNS subdomain works). Caddy needs it to get
   the HTTPS certificate.

## 2. Check the data sources answer from this VM

NSE and Yahoo sometimes block cloud IP ranges. Before going further:

```bash
curl -s -o /dev/null -w "%{http_code}\n" -A "Mozilla/5.0" https://www.nseindia.com/api/marketStatus
curl -s -o /dev/null -w "%{http_code}\n" -A "Mozilla/5.0" "https://query1.finance.yahoo.com/v8/finance/chart/%5ENSEI"
```

Both should print `200`. A `403` means filings, corporate actions and prices from that source will
be empty from this server.

## 3. Install and configure

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER" && newgrp docker
git clone https://github.com/Signal-work-labs/Quantara.git && cd Quantara/backend
```

Copy your `.env` up from your machine (`scp backend/.env <vm>:Quantara/backend/.env`), then add
or change these lines in it on the server:

```bash
DOMAIN=your-name.duckdns.org
POSTGRES_PASSWORD=<openssl rand -hex 24>   # hex: it goes into a URL unescaped
SECRET_KEY=<openssl rand -hex 32>          # a new one, not your local key
CREDENTIAL_ENCRYPTION_KEY=<python3 -c "import base64,os;print(base64.urlsafe_b64encode(os.urandom(32)).decode())">
```

`POSTGRES_PASSWORD` only takes effect when the database volume is first created.

## 4. Start

```bash
docker network create edge   # once: Caddy's network for other apps (sites/README.md)
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
```

Open `https://<DOMAIN>` and register. Only ports 80 and 443 (Caddy) are open; Postgres, Redis and
the backend are reachable only inside Docker. The background jobs (prices, alerts, Slack digests,
the monthly plan) run inside the backend container.

To save typing: `alias dc='docker compose -f docker-compose.yml -f docker-compose.prod.yml'`.

## Moving your local data over (optional)

The `db-backup` service writes a daily dump to `backend/backups/`. Copy the newest one up and
restore it into the empty database before you register. For dumps at schema 0052 or newer,
provision the cluster role first as described in Database row isolation below:

```bash
scp backend/backups/quantara-<newest>.dump <vm>:Quantara/backend/backups/
# on the VM
dc exec -T postgres pg_restore -U quantara -d quantara --clean --if-exists --no-owner < backups/quantara-<newest>.dump
dc restart backend
```

With a new `SECRET_KEY`, everyone signs in again. Stored broker credentials need the same
`CREDENTIAL_ENCRYPTION_KEY` as before (or, if you never set one, your old `SECRET_KEY`) or they
can't be read; re-enter them otherwise.

## Database row isolation (revision 20261227_0052)

The API uses a transaction-local, non-login PostgreSQL role `quantara_api_request`.
A verified browser JWT or MCP token binds the account ID for each transaction.
PostgreSQL filters portfolios (including positions, funds, trades and value history),
other assets, watchlists, saved screens, price alerts, recommendations and private
chats. Listed chats intentionally remain readable by signed-in users; only their
owners may modify them. Anonymous requests have no actor and see none of these rows.
Existing application authorization checks still apply.

This layer catches missing ownership predicates, not arbitrary SQL injection or
a compromised service/DB owner. The current service credential still owns tables
and runs scheduled jobs. User profiles, credentials, goals stored on the user
row, API-token lookup and audit logs remain protected by application authorization;
they are not row-policy protected in this revision. Separating web and worker
credentials/processes is a subsequent hardening step.

**Rollout:** the guarded updater deliberately holds schema-changing releases.
Do not bypass it or auto-merge to deploy. Rehearse the upgrade from 0051 in a
disposable PostgreSQL database, including login, refresh, owner CRUD, exports,
MCP, scheduled work and account removal. Verify a fresh encrypted backup and an
exact old-image rollback before the separately reviewed migration. Apply the
migration as the existing database owner with role-creation authority, before
starting the candidate. On rollback, restore the old application first and use
the reviewed downgrade only if needed; the old owner-based app remains compatible
with the additive policies. Never downgrade while the scoped application is live.

A per-database dump does not contain cluster roles. When restoring a dump at or
after 0052 to a fresh cluster, create the non-login role **before** restoring it
with ACLs retained, using the database administrator (skip creation if the role
is already present and independently verified to have these exact attributes
and no inherited memberships):

```sql
CREATE ROLE quantara_api_request NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS
    NOCREATEDB NOCREATEROLE NOREPLICATION;
GRANT quantara_api_request TO quantara;
```

Restore as the intended database owner with `pg_restore --exit-on-error --no-owner`
(do not strip ACLs). Verify the role, grants, policies and synthetic request tests
before reopening traffic. No application secret belongs in the role definition.
The revision is reversible without deleting application data; downgrade retains
the cluster role and its membership because other databases may use it.

## The demo account

"Try the demo" (on /welcome/ and the sign-in page) opens one shared account with made-up sample holdings, no
password. Everyone who opens it is the same user, so it is read-only: anything that would save a change gets
"changes are turned off", Kosh can't propose changes, and it sees no one else's shared chats. Kosh answers still
count against that one account's hourly limit, which caps what the demo can spend.

To turn it on, set `DEMO_EMAIL` in `.env` to an address nobody uses (it is never emailed), restart the backend,
then create the account and its sample data (run it again any time to reset them):

```bash
cd ~/Quantara/backend
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec backend /app/.venv/bin/python -m app.services.demo
```

Empty `DEMO_EMAIL` turns it off (the button then says the demo isn't available).

## Inviting someone

Sign-up is invite-only (`INVITE_ONLY`, on by default). Create a single-use link, valid for 7 days:

```bash
cd ~/Quantara/backend
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec backend /app/.venv/bin/python -m app.services.invites --note "for Alex"
```

(The image's plain `python` lacks the app's packages; `/app/.venv/bin/python` has them.) A shortcut for
the server, once: `sudo install -m 755 ~/Quantara/backend/deploy/quantara-invite /usr/local/bin/`, then
`quantara-invite --note "for Alex"`.

Send them the printed `/register?invite=...` link. `--days N` changes how long it works. Existing accounts are
unaffected; set `INVITE_ONLY=false` in `.env` to open sign-up again.

## Access requests, admins and plans

Anyone can ask to join at `/request-access` (linked from the sign-in page and the welcome page). Requests wait
on the **Admin** page (account menu, then Admin), which only addresses in `ADMIN_EMAILS` (comma-separated, in
`.env`) can open. **Approve** creates the same one-time invite link as above and emails it when SMTP is set;
otherwise the page shows the link to copy. A Slack message (no address in it) says a new request is waiting.

Each user is on the **free** or **premium** plan, which an admin changes on the same page. Premium adds Kosh
(web chat and the Slack bot), AI assistants over MCP, and email alerts and digests; the list is `PLANS` in
`backend/app/core/plans.py`. New accounts start free. Revision 20261228_0054 moved everyone who already had an
account to premium, so nobody lost a feature. Downgrading someone stops their MCP tokens and alert emails at
once; their tokens come back if they're upgraded again.

## Updating

```bash
git pull && dc up -d --build backend frontend
```

Migrations run on backend start.

## Auto deploy

A systemd timer on the server checks `main` every 10 minutes. When it has moved and the merged
PR's required GitHub Actions jobs all passed, it backs up the database to `backups/quantara-*-predeploy.dump`, rebuilds, and
waits for the backend to report healthy and the site to answer. If that fails it rolls back to
the previous commit (code only: a migration the new commit ran stays applied). Each deploy,
refusal or rollback posts one line to `SLACK_WEBHOOK_URL` when that is set. Missing, skipped, or
incomplete checks do not authorize deployment. Use reviewed PRs for releases so a check suite is
available for each candidate; pause the timer before doing maintenance on the deploy system.

Install once, on the server:

```bash
sudo cp ~/Quantara/backend/deploy/quantara-deploy.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now quantara-deploy.timer
```

Watch it: `journalctl -u quantara-deploy -f`. Deploy now instead of waiting:
`sudo systemctl start quantara-deploy`. Pause: `sudo systemctl stop quantara-deploy.timer`.
Nothing logs in from outside, so no deploy key or secret is stored in GitHub.

## Health alerts

`deploy/healthcheck.py` runs every 5 minutes. It checks each site in `/srv/ops/health.conf` (and its
certificate), disk and memory, every container (unhealthy, exited or restarting), failed systemd units
and the age of the newest backups, and posts to `SLACK_WEBHOOK_URL`: once when a problem has shown up
on two runs in a row, every 6 hours while it lasts, and once when it clears. The config holds the
server's addresses, so it stays on the server:

```
site https://<DOMAIN>/ 200          # expected status; redirects aren't followed
backup /home/ubuntu/Quantara/backend/backups/quantara-*.dump 26   # hours
unit quantara-deploy.service
```

Install once: `sudo cp ~/Quantara/backend/deploy/quantara-health.{service,timer} /etc/systemd/system/ &&
sudo systemctl daemon-reload && sudo systemctl enable --now quantara-health.timer`. See what it sees:
`python3 ~/Quantara/backend/deploy/healthcheck.py --dry-run`.

When the whole server is down nothing on it can report that, so `.github/workflows/uptime.yml` also
calls the sites from GitHub every 15 minutes and fails (GitHub emails you) when one doesn't answer as
expected. Its addresses are in the `UPTIME_CHECKS` repository secret, one `url=status` per line.

## Backups

Dumps stay on the VM's disk for 14 days. Copy them off now and then, for example
`scp '<vm>:Quantara/backend/backups/*.dump' ~/quantara-backups/`.

### Guarded releases and exact rollback

The timer still uses the same deployment lock and GitHub CI gate. Its guarded
release path builds only the exact tracked Git tree, verifies both images, and
switches backend and frontend together without recreating dependencies or
touching volumes. The health gate checks the backend container, the public
frontend shell, and a signed-out API response through Caddy. It saves the exact
healthy image IDs under `quantara-rollback-{backend,frontend}:<old-sha>` and
checks that the pre-deploy dump is readable. It never rebuilds an old commit to
roll back.

Only releases whose Alembic head exactly matches the running database roll out
automatically. On failure the exact old pair is reapplied only if the database
still has that verified head; it must then pass the same smoke checks. A changed
or unreadable schema, missing healthy baseline, infrastructure configuration
change, or bad backup requires an operator. There is no automatic database
restore or downgrade. Review schema changes separately: rehearse the migration
and restore using an isolated database, retain verified backups, and schedule a
maintenance/recovery window before applying an approved migration. Check the
service journal before clearing a held release. Keep rollback images and review
disk use rather than pruning images blindly.

**First activation:** the old timer code cannot guard the upgrade to this
version itself. Before merging/activating, arrange a reviewed maintenance window
and pause the old timer using the host's normal operator procedure. Review the
running image pair and schema, then install/activate the reviewed controller
and verify timer state. Do not assume opening this PR changes production.

### Reviewed GitHub organization cutover

The launcher validates public GitHub metadata for immutable repository ID
`1159879100`. It accepts only `de-ansh/Quantara` or
`Signal-work-labs/Quantara`, requires the HTTPS origin to match GitHub's
canonical answer, and never trusts an old-name redirect for the CI lookup.
Historical PR metadata is eligible only for this same repository ID and
approved name. Missing or incomplete checks still block the release, and the
timer does not rerun workflows. No PAT, GitHub App, or deploy key is required
for this public repository.

Before merge, transfer or activation, arrange a separate operator-approved
maintenance window: hold the old timer, verify no deploy is in progress, and
record the live checkout, healthy app image IDs, and schema revision. Preserve
the running services, volumes, and backups. After transfer, verify GitHub's
canonical identity, rules, PRs, Actions and Pages, then update the VPS HTTPS
origin under separate approval. Do not rely on the old launcher reading the
new owner automatically. Use a clean, verified copy of the reviewed launcher
and its validator together, with `ROOT` pointing at the actual deployment
checkout, or install them as part of an approved release; do not advance the
live checkout just to install the launcher. Resume only after verifying the
exact candidate checks and compatible schema. Follow the existing backup
and rollback gate; a migration or unhealthy baseline still requires review.

### Research journal migration (20270101_0057)

This additive migration creates `research_journals` with an owner-only request
role policy and account-delete cascade. Apply via the normal pre-deployment
backup and migration gate before starting the new API. During a code/image
rollback, keep the additive migration installed; the previous app version
ignores the table. Do **not** downgrade 0057 against a database containing journal
data (the downgrade drops the table). Before any explicitly approved schema
downgrade, verify a database backup and inform users to export their notes.
The journal is included in the authenticated account export; review dates are
in-app only and notes are never automatically fetched, scored or transmitted.
