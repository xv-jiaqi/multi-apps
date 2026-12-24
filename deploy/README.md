# Cardhub VPS deployment

This directory runs Cardhub on one Linux VPS with Docker Compose. Use the same
compose file for staging and production by changing the project name and env
file:

- production: `docker compose -p cardhub-prod --env-file /opt/cardhub/production/production.env ...`
- staging: `docker compose -p cardhub-staging --env-file /opt/cardhub/staging/staging.env ...`

Run one shared Caddy proxy from `deploy/edge/`. App projects start only API,
web, Postgres, and Redis. Postgres and Redis stay on each compose project's
private default network; only API and web also join the external `edge` network
with aliases derived from `ENV_NAME` (`prod-api`, `staging-api`, etc.). Only
Caddy publishes host ports.

## One-time server bootstrap

1. Create a key-only `deploy` user and install Docker Engine + the Compose
   plugin. Add `deploy` to the `docker` group, noting that Docker group access
   is root-equivalent:
   ```bash
   sudo adduser --disabled-password --gecos '' deploy
   sudo usermod -aG docker deploy
   sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
   # Install the deploy public key into /home/deploy/.ssh/authorized_keys.
   sudo chmod 600 /home/deploy/.ssh/authorized_keys
   sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys
   ```
2. Create the deploy layout:
   ```bash
   sudo mkdir -p /opt/cardhub/production/deploy /opt/cardhub/staging/deploy /opt/cardhub/edge/deploy /opt/cardhub/backups
   sudo chown -R deploy:deploy /opt/cardhub
   sudo chmod 750 /opt/cardhub /opt/cardhub/production /opt/cardhub/staging /opt/cardhub/edge /opt/cardhub/backups
   ```
   Nothing in this repo creates or writes `/opt/cardhub/migration-backups`.
   That directory is not part of the layout. A dump taken before a migration
   goes in the project backup directory the deploy user already owns:
   `/opt/cardhub/backups/cardhub-staging` or `/opt/cardhub/backups/cardhub-prod`.
3. Copy `deploy/docker-compose.yml`, `deploy/remote-deploy.sh`,
   `deploy/backup.sh`, and `deploy/check-backup-log.sh` into each app env's
   `deploy/` directory. Copy `deploy/edge/` into `/opt/cardhub/edge/deploy/edge/`.
4. Create app env files from `.env.example`:

   ```bash
   cp deploy/.env.example /opt/cardhub/production/production.env
   cp deploy/.env.example /opt/cardhub/staging/staging.env
   chown deploy:deploy /opt/cardhub/production/production.env /opt/cardhub/staging/staging.env
   chmod 600 /opt/cardhub/production/production.env /opt/cardhub/staging/staging.env
   ```

   Fill different domains, secrets, database names/passwords, and `IMAGE_TAG`
   values in each app env file. Set `ENV_NAME=prod` in `production.env` and
   `ENV_NAME=staging` in `staging.env`.

   `CORS_ORIGIN` is a comma-separated allowlist, matched exactly (CH-303). For the Tauri
   desktop and mobile apps, append `tauri://localhost,https://tauri.localhost,http://tauri.localhost`:
   production `https://card-hub.app,tauri://localhost,https://tauri.localhost,http://tauri.localhost`,
   staging `https://staging.card-hub.app,tauri://localhost,https://tauri.localhost,http://tauri.localhost`.
   Look-alike origins such as `https://tauri.localhost.evil.com` are not allowed. Changing the live
   env file is a release step; this repository only documents it.

   In `production.env`, also set
   `SENTRY_ENVIRONMENT=production` so Sentry events from both API and Web match
   production monitors while `ENV_NAME` remains `prod` for container and network
   names. Set `SENTRY_DSN` for API events and leave it empty to disable API
   events. `WEB_SENTRY_DSN` is the browser DSN. Deploy writes it from the
   GitHub Environment secret of the same name when that secret is a non-empty
   http(s) URL, for manual staging, manual production, and the staging
   auto-deploy. An unset secret leaves the line already in the env file.
   Leave that line empty to disable browser events until the secret is set.
   `TRPC_URL` should point at that environment's API `/trpc` endpoint. Use
   separate database names:
   `POSTGRES_DB=cardhub_prod` for production and
   `POSTGRES_DB=cardhub_staging` for staging. Database passwords are lowercase
   hex from `openssl rand -hex 32`.
   `PASSWORD_PREHASH_WRITE` must be the exact string `true` to store the
   pre-hashed password format. The API compose service lists the variable
   explicitly; putting it only in the env file does not inject it. Cardhub
   Deploy writes this key from the GitHub Environment variable
   `PASSWORD_PREHASH_WRITE` when that variable is `true` or `false`. An unset
   variable leaves the existing line unchanged. Do not hand-edit the key on
   the server.
   `POSTGRES_USER` / `POSTGRES_PASSWORD` are the admin superuser (data-directory
   init, restore, emergency admin). `DATABASE_URL` is the runtime role and
   `MIGRATE_DATABASE_URL` is the schema owner. Leave `MIGRATE_DATABASE_URL`
   empty, and keep `DATABASE_URL` on the superuser, until the cutover in
   [db/README.md](db/README.md). Do not put database passwords in GitHub
   Environments.

5. Create `/opt/cardhub/edge/edge.env` with only the edge routing vars:
   ```dotenv
   ENV_NAME=prod
   ROOT_WEB_DOMAINS=card-hub.app
   ROOT_WEB_REDIRECT_DOMAINS=www.card-hub.app
   ROOT_WEB_REDIRECT_TARGET=card-hub.app
   API_DOMAIN=api.card-hub.app
   STAGING_WEB_DOMAIN=staging.card-hub.app
   STAGING_API_DOMAIN=api-staging.card-hub.app
   ```
   Then lock it down:
   ```bash
   chown deploy:deploy /opt/cardhub/edge/edge.env
   chmod 600 /opt/cardhub/edge/edge.env
   ```
6. Log in to GHCR as the `deploy` user with a classic PAT scoped to
   `read:packages` only. Packages stay private; the server only needs pull
   access:
   ```bash
   sudo -iu deploy
   echo "$GHCR_READ_TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
   ```
7. Add DNS records:
   - Apex `card-hub.app` A -> VPS public IP with the Cloudflare proxy disabled
   - `www.card-hub.app` A -> VPS public IP as a DNS-only record; no AAAA record
     is needed because the VPS does not use IPv6. Caddy serves the HTTPS
     redirect and preserves the request path/query
   - `API_DOMAIN` A/AAAA -> VPS public IP
   - staging web/API domains -> VPS public IP

Create the shared proxy network idempotently and start Caddy once:

```bash
docker network inspect edge >/dev/null 2>&1 || docker network create edge
cd /opt/cardhub/edge/deploy/edge
docker compose -p cardhub-edge --env-file /opt/cardhub/edge/edge.env up -d
```

Caddy obtains and renews HTTPS certificates automatically.

The root domain route is enabled by `edge/optional/root-web.caddy`; keep
`ROOT_WEB_DOMAINS=card-hub.app` in `/opt/cardhub/edge/edge.env`. The Caddyfile
uses a disabled fallback hostname if `ROOT_WEB_DOMAINS` is unset so Caddy can
still start, but production should keep the apex value set. The same Caddyfile
redirects `ROOT_WEB_REDIRECT_DOMAINS=www.card-hub.app` to
`https://card-hub.app` with a permanent redirect; keep
`ROOT_WEB_REDIRECT_TARGET=card-hub.app` in `/opt/cardhub/edge/edge.env`.

The edge sends HSTS, `X-Content-Type-Options: nosniff`, and
`X-Frame-Options: DENY`. `card-hub.app` (`optional/root-web.caddy`) and
`staging.card-hub.app` send
`Strict-Transport-Security: max-age=31536000; includeSubDomains` (no
`preload`). The `www` 308 to the apex imports the same
`cardhub_web_headers` snippet, so that redirect carries the same HSTS
value, `nosniff`, `X-Frame-Options: DENY`, and the CSP fallback. Both API
hostnames send that same HSTS value and `nosniff`.
The handlers use `defer`, so they replace the same fields from upstream.
`?Content-Security-Policy` adds `frame-ancestors 'none'` only when the web
container did not send CSP. A current image sends the full policy, including
`connect-src` from `TRPC_URL` and `SENTRY_DSN`; rolling the web image back
still leaves `frame-ancestors`. `script-src` is `'self'` plus the sha256 of
each inline script in `index.html` (CH-255 A early-start), never
`'unsafe-inline'`. The web build writes those hashes to
`csp-script-hashes.txt`; `Dockerfile.web` copies it to
`/etc/nginx/cardhub/csp-script-hashes.txt`, and the entrypoint refuses to
start without it. The entrypoint also fills
`<meta name="cardhub-trpc-url">` in `index.html` from `TRPC_URL`. HTML,
hashes and the entrypoint ship in one image, so roll back by image, never by
editing the CSP or the HTML on the host. Ship the web image to staging and production
before recreating the edge. `lb_try_duration` is unchanged.
`deploy/web-security-headers.test.sh` checks these three web headers. CI
installs Caddy 2.11.7, the version currently reported by `caddy:2-alpine`,
and fails if that binary is missing.

The apex web site, staging web, and both API sites compress responses with
`zstd better` and `gzip 9` (`encode` prefers zstd). GET/HEAD retries stay at
5s. The www host remains a 308 redirect.

`GET /sitemap.xml` on the apex and on `staging.card-hub.app` is proxied to
that environment's API (`{$ENV_NAME}-api:4000` and `staging-api:4000`). The
web container still serves `/robots.txt`. `www` keeps the 308, so
`/sitemap.xml` and `/robots.txt` on `www` follow the same redirect as every
other path. An empty `PUBLIC_WEB_ORIGIN` becomes `https://${WEB_DOMAIN}`.
Compose refuses to render the file when `WEB_DOMAIN` is unset or empty, even
when `PUBLIC_WEB_ORIGIN` is set, so the origin cannot collapse to `https://`. That value is the absolute origin
in sitemap `<loc>` entries and in the `Sitemap` line the web entrypoint
writes. Recreate the edge container after this Caddyfile change;
until then the running proxy still sends `/sitemap.xml` to the web container,
and nginx falls through to the SPA. `deploy/sitemap-proxy.test.sh` checks the
route. Page descriptions and prerender are not part of this route.

After changing any edge env vars manually, recreate the Caddy container so
Compose injects the new environment; `caddy reload` does not pick up env-file
changes:

```bash
cd /opt/cardhub/edge/deploy/edge
docker compose -p cardhub-edge --env-file /opt/cardhub/edge/edge.env up -d caddy
```

Compose bind-mounts this directory at `/etc/caddy`. A push to `main` syncs
those files and reloads Caddy only when the running container already sees
them. An automatic deploy does not recreate the container. A manual run with
an older `image_tag` still syncs this directory from the workflow ref, not
from the image commit. The container still running from the old single-file
`Caddyfile` mount cannot see a replaced file; without `recreate_edge` the
deploy stops there, before the app rollout, and leaves that container
running.

`recreate_edge` always force-recreates `cardhub-edge-caddy-1`, including
when that container already sees the synced files. `apply-edge-config.sh`
reads the probe names before it recreates: `ROOT_WEB_DOMAINS`, `API_DOMAIN`,
`STAGING_WEB_DOMAIN`, `STAGING_API_DOMAIN`, `ROOT_WEB_REDIRECT_DOMAINS`, and
`ROOT_WEB_REDIRECT_TARGET`. An empty `ROOT_WEB_DOMAINS` fails there, and the
running container is not recreated. It then runs `caddy validate` and does
not recreate when validation fails.
After `docker compose up -d --no-deps --force-recreate caddy` the script
waits until Docker reports the container healthy. It then requires an HTTPS
status from 1 to 499 on `card-hub.app`, `api.card-hub.app`,
`staging.card-hub.app`, and `api-staging.card-hub.app`. `000` and `5xx`
fail, including `502` while the admin healthcheck on port 2019 is healthy.
`www.card-hub.app` must return `308` to `https://card-hub.app/`. A failed
health check or probe fails the workflow. Running the checkbox again
recreates again. Named volumes stay, so certificates and `/data/logs`
survive. Do this when a few seconds of downtime for every domain is
acceptable:

Actions → Cardhub Deploy → Run workflow → environment `staging`, image tag
`sha-<full git sha>` (staging also accepts `main`), `recreate_edge` checked.

If the container is recreated and a probe then fails, the previous process
is already gone. The workflow stops on the edge job and does not roll out
the app. Named volumes are not removed. The workflow log names the hostname
and the last status. On the VPS:

```bash
docker logs --tail 80 cardhub-edge-caddy-1
docker inspect --format '{{.State.Health.Status}} {{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' cardhub-edge-caddy-1
```

A healthy admin endpoint with `502` on the public names means Caddy is up
and an upstream name or the external `edge` network is wrong. Do not run
`docker compose down -v`; that deletes certificates in `caddy_data`.

To serve the last deployed edge config again, from a checkout of this repo: archive that SHA into a temp directory (the working tree stays as it is), ship it with tar over ssh the way Sync edge files does, replace the remote directory only after that extract succeeds so files added later are not left behind, remove the temp directory, then run `apply-edge-config.sh --recreate`. That validates first and does not recreate when validation fails. After recreate it waits until the container is healthy and probes the four hostnames and the www 308.

```bash
tmp=$(mktemp -d)
git archive <prev_sha> deploy/edge | tar -x -C "$tmp"
ssh <user>@<host> 'rm -rf /opt/cardhub/edge/deploy/edge.new && mkdir -p /opt/cardhub/edge/deploy/edge.new'
tar -C "$tmp/deploy/edge" -czf - . \
  | ssh <user>@<host> 'tar -xzf - -C /opt/cardhub/edge/deploy/edge.new && rm -rf /opt/cardhub/edge/deploy/edge && mv /opt/cardhub/edge/deploy/edge.new /opt/cardhub/edge/deploy/edge'
rm -rf "$tmp"
ssh <user>@<host> 'EDGE_ENVIRONMENT=<staging|production> EDGE_IMAGE_TAG=sha-<prev_sha> bash /opt/cardhub/edge/deploy/edge/apply-edge-config.sh --recreate'
```

Then repeat the four hostname checks and the www `308` from the host
(`curl --resolve <name>:443:127.0.0.1`). Certificates in `caddy_data` are
still there.

For GitHub Actions deploys, configure environment-scoped secrets:

- `DEPLOY_HOST`
- `DEPLOY_USER`
- `DEPLOY_SSH_KEY`
- `DEPLOY_KNOWN_HOSTS`
- `WEB_SENTRY_DSN` (optional browser Sentry DSN). Set this environment secret
  on both `staging` and `production`. The value must be an `http://` or
  `https://` URL. Unset leaves the server env file unchanged. The workflow
  passes it to `remote-deploy.sh` as an environment variable and masks it.
  The value is not printed.

`PASSWORD_PREHASH_WRITE` is an environment variable on that same GitHub
Environment, not a secret. Set `true` on staging and `false` on production
when deploys should own the key. Leave the variable unset to keep the value
already in `/opt/cardhub/<env>/<env>.env`. The workflow forwards only `true`
or `false` and does not print the env file.

`DEPLOY_KNOWN_HOSTS` must contain the pinned host key line for the VPS (for
example from a trusted console or first-party host-key inventory). The workflow
uses `StrictHostKeyChecking=yes` and does not run `ssh-keyscan`.

The `production` GitHub Environment must also require reviewers and restrict
deployment branches to `main`. The `staging` GitHub Environment must also
restrict deployment branches to `main`; staging deploys only main SHAs.

Staging and production can share one VPS for cost/convenience, but a staging
deploy key on the same host is not a hard security boundary: Docker group access
is root-equivalent and can read files such as production env files. Full key and
secret isolation requires a separate staging host.

## Ubuntu 24.04 hardening notes

- For fail2ban SSH protection on Ubuntu 24.04, use an `sshd` jail with
  `backend = auto` and `logpath = /var/log/auth.log`. The systemd unit is
  `ssh.service` on Ubuntu, not `sshd.service`.
- Some Alibaba Cloud images set `vm.swappiness=0` in `/etc/sysctl.conf`. Keep
  that in mind when comparing memory behavior with stock Ubuntu images.

## Deploy

Production and staging deploys go through `remote-deploy.sh`. A plain
`docker compose up -d` on `api` or `web` stops the old container before the new
one is listening, and the shared edge Caddy then has nothing to dial.

```bash
API_IMAGE_DIGEST=sha256:<api-manifest> WEB_IMAGE_DIGEST=sha256:<web-manifest> \
  /opt/cardhub/production/deploy/remote-deploy.sh production sha-<full-git-sha> <full-git-sha>
```

The two digests are required. Without them the script exits non-zero before
it pulls or recreates a container. GitHub Actions fills them in: staging
auto-deploy and the manual production (or staging) run both call
`deploy/resolve-image-digests.sh` before sync. That script waits until the
Cardhub Images run for that exact commit has succeeded, then reads the
`image-digest-api` and `image-digest-web` artifacts written from
`docker/build-push-action`'s digest output. Pulls and `compose up` use
`ghcr.io/xv-jiaqi/cardhub-api@sha256:...` and the same form for web, not the
`sha-<commit>` tag. A tag can be published while the Images run is still
going, or pushed again later; the artifact is the manifest that run actually
pushed.

After that push, and before the digest file is uploaded, the same job
pulls `image@digest` and starts it. Nothing in that step pushes or
retags. The API container gets a `JWT_SECRET` from `openssl rand -hex 32`
in the job, plus the job's Postgres 16 and Redis 7 services. Migrations
run in a one-shot container, the same way compose does, and the API
process does not receive `MIGRATE_DATABASE_URL`. Within 60 seconds
`/health` must be HTTP 200 with `status` ok and both `db` and `redis`
true. The web container gets a dummy `TRPC_URL` and must return 200 for
`/` and for a hashed `/assets/` file. `/` must also send the API
preconnect `Link` header, a `Content-Security-Policy`, and
`Cache-Control: no-cache`. Every inline `<script>` in `/` must have its
sha256 in `script-src`, `script-src` must not allow `'unsafe-inline'`, and
the `cardhub-trpc-url` meta must equal `TRPC_URL` in `/config.js`. The hashed asset must be `immutable` and
must not send a `Link` header. Failure prints `docker logs` and
fails the job, so the digest artifact is not uploaded. Deploy then
refuses the run and does not fall back to the tag. The tags themselves
are already pushed; deploy does not pull them. CI's `API image build`
and `Web image build` jobs boot the image they just loaded, under those
same check names, so a broken image fails the required check before
Images runs.

The newest Images run for that SHA is the one that counts. If it is still
in progress, failed, or missing, resolution exits and the VPS is not
contacted. A later failure wins over an older success for the same SHA:
deploy refuses, and does not ship the earlier digest. An artifact that is
not `sha256:` plus 64 hex is the same failure. If the artifact is listed
but cannot be downloaded, deploy refuses and does not resolve the tag. A
successful run that genuinely has no artifact (a build from before this
change, or one whose artifact aged out) is the only case that resolves
`sha-<commit>` to a digest, and only after that run has already succeeded.
A missing manifest fails the same way.

Before any file is synced to the VPS, the deploy job checks both digests
with `docker buildx imagetools inspect` on
`ghcr.io/xv-jiaqi/cardhub-api@sha256:...` and the same form for web, using
the workflow's GHCR login. A missing manifest fails that step. Sync and the
VPS deploy script are not started, and the running containers stay as they
are.

On the VPS, `docker pull` of each digest is tried 3 times. A resolve
failure, a registry `: not found` or `manifest unknown`, a 429 or
502/503/504, or a network error waits 5s and then 15s between tries (the
backoff schedule is 5s, 15s, 30s). `command not found` does not retry. Any
other pull error stops on the first try. When the tries are exhausted the
script exits before it replaces a container.

Use `staging` with `/opt/cardhub/staging/staging.env` for staging. If both run
on the same host, keep distinct `WEB_DOMAIN`, `API_DOMAIN`, Postgres DB names,
and passwords in each env file. Production deploys are manual; staging can be
redeployed automatically by GitHub Actions after CI on main. The image tag
names the git SHA. It is not the ref that is pulled. The workflow checks out
`github.sha` (the main commit this run is pinned to) and syncs
`deploy/docker-compose.yml`, `remote-deploy.sh`, and `deploy/edge/` from that
commit. It does not check out the image tag. Rolling an older image back
cannot replace the shared Caddyfile or the rolling deploy script with the
copies stored in that older commit. Manual rollback is the same workflow
with the older `sha-<full-git-sha>`: resolution loads that commit's digests.

Re-running a deploy for the same SHA recreates api and web when the
rendered compose config changed. Each service is left in place only when
its running image digest matches and `docker compose config --hash <service>`
equals that container's `com.docker.compose.config-hash` label. Writing
`PASSWORD_PREHASH_WRITE`, `WEB_SENTRY_DSN`, or `CATALOG_CACHE_HEADER` from
GitHub, or editing `DATABASE_URL` on the server, changes the hash, so the
next deploy of that same SHA rolls the containers and the new env is what
they start with. The run then checks the digests and the public `/health`
git SHA. `CARDHUB_FORCE_ROLLOUT=1` still forces that recreate when the
digest and the hash already match; env changes do not need it. After
`compose up`, each new api and web container's image digest (`RepoDigests`,
or `.Image` when the image has no repo digest) must equal the digest that
was pulled. A mismatch fails the deploy and the existing rollback starts
the previous digests. If an api or web container is already running and
either previous registry digest cannot be read, deploy exits before pull or
`compose up` and leaves those containers alone. `Config.Image` `@sha256`
and `RepoDigests` count. The local image id does not: rollback would pull
`name@<image id>`, which is not the GHCR manifest. Restore it with
`docker pull ghcr.io/xv-jiaqi/cardhub-api:sha-<40 hex>` and the same tag
for web before deploying again. A first deploy, with neither container
present, still starts them. A rollback `compose pull` that fails is printed
as a GitHub `::error::`. When both previous images are already on the
machine, rollback still runs `compose up -d --pull never`. If that up
fails, it is printed as `::error::` as well. The deploy still exits
non-zero.

### When deploy refuses before it replaces containers

`remote-deploy.sh` can exit before `docker pull` and before `compose up`.
Those exits leave the containers that are already running in place. The
cleanup further down is only for a service that has more than one
container, and for the previous-digest refusal. The other exits are fixed
by correcting the thing the message names.

Before the script looks at api or web containers, it exits for:

- `Docker network 'edge' does not exist. Start deploy/edge first.`
- `Missing env file: <path>`
- `ENV_NAME in <file> must be '<staging|prod>', got '<value>'`
- `PASSWORD_PREHASH_WRITE must be the exact string true or false`
- `WEB_SENTRY_DSN must be an http or https URL`
- `Refusing to update <file>: could not rewrite <key>`, and the same
  prefix when the rewrite is empty, the replace fails, or the DSN rewrite
  cannot keep the file owner
- `Refusing deploy: image digest for <sha> is unavailable. The running containers were not changed.`
- `flock is required so prod and staging do not roll out together`
- `Timed out waiting for <root>/.rollout.lock; another rollout is still adding a replica`

`Invalid image tag`, `Invalid expected SHA`, and
`Image tag and expected SHA disagree` exit even earlier, still with no
container change.

While it is checking containers that are already there, still before
`docker pull`, it exits for:

- `<service> already has N containers; refusing to add another replica`
- `Refusing deploy: could not list <service> containers. The running API was not replaced.`
- `Refusing deploy: docker ps failed while checking for a <service> container. The running API was not replaced.`
- `Refusing deploy: compose listed no <service> container, but docker ps still shows one. The running API was not replaced.`
- `Refusing deploy: docker ps failed while checking for a named <service> container. The running API was not replaced.`
- `Refusing deploy: leftover container <id> occupies <project>-<service> without another project's compose label. The running API was not replaced.`
- `Refusing deploy: <service> has N containers; cannot choose a rollback image. The running API was not replaced.`
- `Refusing deploy: docker inspect of the previous <service> container exited <rc>. The running API was not replaced.`
- `Refusing deploy: an api or web container is already running, but both previous image digests are required before any container is replaced. The running containers were not changed.`

`Previous api/web tags differ (...)` is printed and is not one of these
exits. A failed `docker pull`, the entrypoint probe, and a failed
migration are later: they also leave the running containers in place, and
they are not fixed by the loop below.

`remote-deploy.sh` counts api and web with `docker compose ps -aq`. Stopped
containers count. More than one id for a service prints
`<service> already has N containers; refusing to add another replica`.
The same count, if it is seen while reading the previous image, prints
`Refusing deploy: <service> has N containers; cannot choose a rollback image. The running API was not replaced.`

`Refusing deploy: an api or web container is already running, but both previous image digests are required before any container is replaced.`
means at least one of api and web still has a container, and
`digest_of_container` did not return a `sha256:` digest for both. That
function reads `@sha256` from `Config.Image`, then `RepoDigests`, then
`.Image` when that id is `sha256:` plus 64 hex. A service with no
container has no digest, so one empty side and one running side is this
refusal. More than one container is rejected by the count check first.
Do not delete the only container on a service to make both sides empty:
the next deploy still refuses while the other side is up, and you no
longer have a container to pull a digest onto.

Do not `docker compose down`, do not `down -v`, and do not
`up -d --force-recreate` on api or web while cleaning up. Those stop the
container that is serving, or delete the database volume. `up -d --no-deps`
on the one missing service is the exception in the digest steps below.

Set `ENV_NAME` to `staging` or `prod` before the commands below. The
project name, env file, and compose path follow from that value.
`IMAGE_TAG` is `sha-` plus the same 40 hex used for the image tag, and
`digest` is that service's own manifest. Later commands use those
variables. They do not name an environment of their own.

Only a service whose `ps -aq` count is greater than 1 is changed. A
service with one container, including one `exited` container, is left
alone. When the count is greater than 1, one container is kept and the
others are removed. The one kept is the only `healthy` container. If none
is `healthy`, the one kept is the `running` container with the latest
`StartedAt`. A stopped container is not a candidate while any container
is `running`: a newer replica that already `exited` must not replace the
older container that is still up. If none is `running`, the one kept is
the container with the latest `StartedAt` among all of them. If more than
one is `healthy`, the loop does not delete; use the `/health` or
`/healthz` commands to choose the one that is serving, then remove the
other ids yourself.

```bash
# staging or prod. production.env keeps ENV_NAME=prod.
ENV_NAME=staging
case "${ENV_NAME}" in
  staging)
    project=cardhub-staging
    env_file=/opt/cardhub/staging/staging.env
    compose=/opt/cardhub/staging/deploy/docker-compose.yml
    ;;
  prod)
    project=cardhub-prod
    env_file=/opt/cardhub/production/production.env
    compose=/opt/cardhub/production/deploy/docker-compose.yml
    ;;
  *)
    echo "ENV_NAME must be staging or prod" >&2
    exit 1
    ;;
esac

for svc in api web; do
  echo "---- ${svc} ----"
  docker compose -p "${project}" --env-file "${env_file}" -f "${compose}" ps -a "${svc}"
  mapfile -t ids < <(docker compose -p "${project}" --env-file "${env_file}" -f "${compose}" ps -aq "${svc}" | awk 'NF' | sort -u)
  if [ "${#ids[@]}" -le 1 ]; then
    echo "${svc} has ${#ids[@]} container; not removing it"
    continue
  fi
  healthy=()
  running=()
  for id in "${ids[@]}"; do
    [ -n "${id}" ] || continue
    state="$(docker inspect -f '{{.State.Status}}' "${id}")"
    health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "${id}")"
    started="$(docker inspect -f '{{.State.StartedAt}}' "${id}")"
    echo "${id:0:12} status=${state} health=${health} started=${started}"
    if [ "${state}" = "running" ]; then
      running+=("${id}")
      if [ "${health}" = "healthy" ]; then
        healthy+=("${id}")
      fi
    fi
  done
  keep=""
  if [ "${#healthy[@]}" -eq 1 ]; then
    keep="${healthy[0]}"
    echo "keeping the only healthy ${svc} ${keep:0:12}"
  elif [ "${#healthy[@]}" -eq 0 ]; then
    pool=("${ids[@]}")
    if [ "${#running[@]}" -ge 1 ]; then
      pool=("${running[@]}")
      echo "no healthy ${svc}; choosing among ${#running[@]} running"
    else
      echo "no healthy ${svc} and none running; choosing among all ${#ids[@]}"
    fi
    keep="$(docker inspect -f '{{.State.StartedAt}} {{.Id}}' "${pool[@]}" | sort | tail -n 1 | awk '{ print $2 }')"
    echo "keeping the most recently started ${keep:0:12}"
  else
    echo "more than one healthy ${svc}; not deleting. Pick the serving id with the probe below, then docker rm -f the others."
    continue
  fi
  keep_full="$(docker inspect -f '{{.Id}}' "${keep}")"
  for id in "${ids[@]}"; do
    [ "$(docker inspect -f '{{.Id}}' "${id}")" = "${keep_full}" ] && continue
    docker rm -f "${id}"
    echo "removed extra ${svc} ${id:0:12}"
  done
done
```

If more than one container is `healthy`, do not pick by name. For api,
the one that is serving is the one whose in-container `/health` git SHA
matches the live site. Read it, then remove only the other id:

```bash
docker exec <serving-id> node -e 'fetch("http://127.0.0.1:4000/health").then(async (r) => process.stdout.write(await r.text()))'
docker rm -f <extra-id>
```

For web, the serving container is the one that answers `/healthz`:

```bash
docker exec <serving-id> wget -qO- http://127.0.0.1:8080/healthz
docker rm -f <extra-id>
```

Check the count the script uses. A service that still has a container
must print one id. A service with no id is the empty side in the next
step, not something this loop should have deleted.

```bash
docker compose -p "${project}" --env-file "${env_file}" -f "${compose}" ps -aq api
docker compose -p "${project}" --env-file "${env_file}" -f "${compose}" ps -aq web
```

When the count is already one per service and deploy still prints the
digest refusal, one of those containers has no `sha256:` plus 64 hex that
`digest_of_container` can return. Read it the same way the script does:
`@sha256` on `Config.Image`, then each `RepoDigests` entry, then `.Image`
when that id is `sha256:` plus 64 hex. An empty `RepoDigests` on a normal
container is not itself the refusal, because `.Image` is already that
shape and the script accepts it. It does mean a later rollback would pull
`ghcr.io/xv-jiaqi/cardhub-api@sha256:<image id>`, which is not the GHCR
manifest. `docker pull` of the `sha-<40 hex>` tag records that manifest
on the same image id and does not recreate the container.

The tag is the `:sha-<40 hex>` in `Config.Image`. A container started by
digest has no tag there (`name@sha256:...`). The same 40 hex is then on a
`RepoTags` entry, or on the image label `org.opencontainers.image.revision`.
If none of those is set, use the git SHA of the last deploy that stayed up.

```bash
id="$(docker compose -p "${project}" --env-file "${env_file}" -f "${compose}" ps -aq api)"
docker inspect -f 'config={{.Config.Image}} image={{.Image}}' "${id}"
image_id="$(docker inspect -f '{{.Image}}' "${id}")"
docker image inspect -f '{{json .RepoDigests}}' "${image_id}"
sha="$(docker inspect -f '{{.Config.Image}}' "${id}" | sed -n 's/.*:sha-\([0-9a-f]\{40\}\).*/\1/p')"
if [ -z "${sha}" ]; then
  sha="$(docker image inspect -f '{{range .RepoTags}}{{.}}{{"\n"}}{{end}}' "${image_id}" | sed -n 's/.*:sha-\([0-9a-f]\{40\}\)$/\1/p' | head -n 1)"
fi
if [ -z "${sha}" ]; then
  sha="$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "${image_id}" | sed -n 's/^\([0-9a-f]\{40\}\)$/\1/p')"
fi
IMAGE_TAG="sha-${sha}"
docker pull "ghcr.io/xv-jiaqi/cardhub-api:${IMAGE_TAG}"
docker image inspect -f '{{json .RepoDigests}}' "${image_id}"
docker inspect -f '{{.Id}} {{.Image}}' "${id}"
```

Repeat for web and `ghcr.io/xv-jiaqi/cardhub-web:${IMAGE_TAG}`. After the pull, `.Image`
on the same container id must be unchanged, and `RepoDigests` must list
`@sha256:`. If `.Image` changed, the registry tag is a different image
than the one the container is running; leave that container up and do not
recreate it here.

When one of api or web has no container, that empty side is what makes
the next deploy print the digest refusal again. Start only that service.
`--no-deps` does not start postgres, redis, or the service that is already
up. Use that service's own `:sha-<40 hex>` tag. The 40 hex is the git SHA
of the last deploy that stayed up. Api and web share that commit and do
not share a manifest digest. Do not copy `RepoDigests` from the service
that is already up.

```bash
sha="<40 hex of the last deploy that stayed up>"
IMAGE_TAG="sha-${sha}"
ENV_NAME="${ENV_NAME}" IMAGE_TAG="${IMAGE_TAG}" \
  WEB_IMAGE="ghcr.io/xv-jiaqi/cardhub-web:${IMAGE_TAG}" \
  docker compose -p "${project}" --env-file "${env_file}" -f "${compose}" \
  up -d --no-deps web
```

When api is the empty side, set `API_IMAGE="ghcr.io/xv-jiaqi/cardhub-api:${IMAGE_TAG}"`
and change the service to `api`. Leave the running side's image variable
unset. Do not pass `--force-recreate`.

The tag is enough to start the missing container. To pin that same
service by its own manifest, read the tag with `docker buildx imagetools
inspect`. The server may not have `gh`. The `image-digest-web` and
`image-digest-api` artifacts are kept for 90 days; after they expire,
imagetools is the way to read that service's digest. Each artifact is
one file named `digest`. `gh run download` is only for a machine that
has `gh`, while the artifact is still there.

```bash
digest="$(docker buildx imagetools inspect "ghcr.io/xv-jiaqi/cardhub-web:${IMAGE_TAG}" | awk '/^Digest:/ { print $2; exit }')"
# Optional, before the 90 day expiry, where gh is installed:
# run_id="$(gh run list --repo xv-jiaqi/multi-apps --workflow images.yml --commit "${sha}" --json databaseId,conclusion --jq '[.[] | select(.conclusion=="success")][0].databaseId')"
# gh run download --repo xv-jiaqi/multi-apps "${run_id}" --name image-digest-web --dir /tmp/image-digest-web
# digest="$(tr -d '[:space:]' < /tmp/image-digest-web/digest)"
```

Use `image-digest-api` and `ghcr.io/xv-jiaqi/cardhub-api:${IMAGE_TAG}` when
api is the empty side. The `up` then names only that service, with the
same `ENV_NAME` and `IMAGE_TAG`:

```bash
ENV_NAME="${ENV_NAME}" IMAGE_TAG="${IMAGE_TAG}" \
  WEB_IMAGE="ghcr.io/xv-jiaqi/cardhub-web@${digest}" \
  docker compose -p "${project}" --env-file "${env_file}" -f "${compose}" \
  up -d --no-deps web
```

Both `ps -aq` commands must then print one id. Run the `docker pull` and
`RepoDigests` checks above on each id. Each id must show that service's
own `@sha256:` manifest.

Then run Cardhub Deploy again (Actions → Cardhub Deploy → Run workflow)
for that environment and SHA.

`remote-deploy.sh` writes `PASSWORD_PREHASH_WRITE` into that environment's
env file after `ENV_NAME` matches and before it replaces containers. The
value comes from the GitHub Environment variable of the same name. `true`
and `false` replace every assignment of that key, or append one when it is
missing. An unset or blank variable does not change the file. A later
failure leaves the new key on disk; containers that are already running keep
the environment they started with until a rollout recreates them. The script
does not print the rest of the env file.

It writes `WEB_SENTRY_DSN` the same way, from the GitHub Environment secret
of that name. A non-empty http(s) URL replaces every assignment of that key,
including a line with an `export` prefix, or appends one when the key is
missing. The rewrite keeps the file owner and mode (`600` on the server).
An unset or blank secret does not change the file. The script does not print
the DSN.

Both the edge job and the deploy job run `deploy/resolve-deploy-inputs.sh`
after that checkout. The script fetches `origin/main` and exits 1 unless
`git rev-parse HEAD:deploy` equals `git rev-parse origin/main:deploy`. An
image SHA that is merely an ancestor of main is not enough. GitHub re-runs an
old run on its original commit for 30 days, and a run queued on an older
commit can start after main has already published a newer `deploy/` tree.
Either case would otherwise sync old compose files, `remote-deploy.sh`, and
the shared edge, then reload Caddy.

The first check is not the one that guards the upload. The deploy job then
waits up to about 10 minutes for the Images run and its digests. The edge job configures SSH
before it packs `deploy/edge`. Each job runs `git fetch origin main` and
`deploy/resolve-deploy-inputs.sh --assert` again as the step immediately
before the step that syncs those files. The deploy job's next command is
the tar. The edge job first reads three values over ssh (the pending marker,
the applied hash, and the tree hash); those reads take seconds, then it
tars. If `deploy/` changed on main during the wait, the second
assert exits 1 and the job does not upload the checkout's compose,
`remote-deploy.sh`, or edge.

### Re-running Cardhub Deploy

Runs created before this guard merged (#110) use the old workflow file baked
into that run. That file has no `deploy/` tree check, and GitHub will keep
offering Re-run for about 30 days. Until roughly 2026-11-17, do not re-run any
Cardhub Deploy run created before #110's merge. After #110, re-running is safe
only because the guard rejects a stale `deploy/` tree.

### Zero-downtime rollout

`remote-deploy.sh` pulls the new API and web images, starts Postgres and Redis
if needed, and waits until those two are healthy. It then runs the one-shot
`migrate` container (`prisma migrate deploy`) and, only if that exits 0,
rolls API and web one service at a time:

1. `docker compose up -d --no-deps --scale <service>=2 --no-recreate` starts
   the new container next to the old one. Both attach to the external `edge`
   network with the same alias (`prod-api`, `staging-web`, and so on), so
   Docker DNS answers that name with both addresses.
2. The script waits until the new container's Docker healthcheck is `healthy`.
   It then probes that container directly: web must serve `/healthz`, and API
   `/health` must report `gitSha` equal to the deployed SHA. The probe does
   not go through Caddy, because Caddy can still reach the old replica.
3. It stops the old container by ID (`docker stop` with a 30s grace),
   copies that container's logs to disk, removes it, then returns the
   service to one replica with `--scale <service>=1 --no-recreate` so
   Compose does not recreate the survivor. The copy is described under
   "Saved container logs". A failed copy does not fail the deploy.
4. After both services are on the new tag, it still checks
   `https://<API_DOMAIN>/health` through Caddy until `gitSha` matches.

API is cut over before web, and web is not scaled up until API is back to one
container. The script holds `/opt/cardhub/.rollout.lock` for the whole
operation, so production and staging cannot add a replica at the same time.
The VPS is 4GB RAM plus 2GB swap and runs both environments; the peak extra
is one API container or one web container, not one of each and not one per
environment.

If the new container fails its healthcheck or SHA probe, the script deletes
that container and exits non-zero. The old container is still running. The
existing rollback then runs `docker compose up -d` with the previous
immutable `sha-` tag. A replica that is already on that tag is left in place,
and a mismatched extra replica is removed. If the failure happens after the
cutover (the public health check or `CATALOG_SEED_CMD`), rollback recreates
API and web on the previous tag. `previous-images.env` is written only after
that switch succeeds, and it records the tags that were running before the
switch. A rollback does not rewrite the file, so the real previous image
stays protected for the next cleanup.

### Schema compatibility

The one-shot `migrate` container runs `prisma migrate deploy` before the new
API container starts, while the previous API process is still serving. Before
Prisma runs it logs `Migrating as current_user=<role> rolsuper=<true|false>`.
That line is the role name and a boolean, not a URL or a password. A failed
migration aborts the deploy and leaves that previous container in place. Migrations have to be additive. The old release reads and writes the
database after the new migration has committed, for the whole overlap. Do not
rename, retype, or drop columns, tables, or constraints that the running
version uses. Ship that kind of change in a later release, after no running
code depends on the old shape. Prisma does not roll a migration back
automatically; a failed deploy that rolls the containers back does not undo
the schema. Do not delete or edit a migration directory after it has landed
on `main`. Roll a schema change back with a new forward migration in its own
pull request, and only after every release that still depends on the old
shape has stopped. Authoring steps and examples are in
[docs/Cardhub/development-backlog.md](../docs/Cardhub/development-backlog.md)
§1.3.

### Stopping the old API container

The API entrypoint `exec`s node, so the server is not left under a shell.
Migrations run in a separate one-shot container and are not in this process.
`main.ts` installs its own SIGTERM/SIGINT handlers instead of Nest's
`enableShutdownHooks()`, which would re-send the signal and exit with 143.
The first signal logs `开始 drain` and closes the HTTP listener before Prisma
or Redis disconnect; repeated signals are ignored. Node >=22's
`server.close()` stops new connections, closes already idle keep-alive sockets,
and waits for in-flight responses. A response `finish` listener closes connections
that become idle during drain, without changing `keepAliveTimeout` or adding delays.
After logging `drain complete`, `app.close()` runs Nest's resource shutdown
hooks and the process exits with code 0. `SHUTDOWN_TIMEOUT_MS` bounds the
entire sequence, including resource cleanup (default 25000 milliseconds;
must be a positive integer no greater than 2147483647). On timeout or error,
the process logs an error, force-closes remaining HTTP connections, and exits
with code 1. Keep this deadline below the container's grace period. Compose sets
`init: true` on `api` so tini is PID 1 and forwards SIGTERM to node. Without
init, node is PID 1 and the same listener still runs. `stop_grace_period` and
the script's `docker stop -t` are 30 seconds. This leaves 5 seconds beyond the
default application deadline before the container would send SIGKILL.

`rollout_service` in `remote-deploy.sh` starts the new container beside the
old one (`docker compose up -d --no-deps --scale <service>=2 --no-recreate`),
waits until that container is healthy and the in-container probe passes, and
only then runs `docker stop -t 30` on the old container id. A new container
that fails health or the probe is deleted. The old container keeps serving.

tini is the same uid as node and keeps the container environment, which is why
`MIGRATE_DATABASE_URL` is not set on the `api` service.

### Edge retries

The shared Caddy retries only GET and HEAD, for up to 5 seconds
(`lb_try_duration 5s`, `lb_try_interval 250ms`, `lb_retry_match` limited to
those methods). Dial failures are retried for every method when
`lb_try_duration` is non-zero, and `lb_retry_match` does not apply to them, so
every other method uses a second `reverse_proxy` with `lb_try_duration 0s`.
tRPC mutations are POST and are not retried. Hostnames and redirects are
unchanged.

The deploy workflow syncs `deploy/` files from the workflow ref (`github.sha`
on main), not from the image tag, to the VPS before
running `/opt/cardhub/<environment>/deploy/remote-deploy.sh`. The script polls
`https://<API_DOMAIN>/health` through Caddy with `curl --resolve
<API_DOMAIN>:443:127.0.0.1` until `gitSha` equals the deployed SHA and fails on
missing or mismatched SHA. This keeps the check independent of the VPS resolver
cache while still exercising Caddy, TLS, and routing. If verification fails
after switching containers, the script attempts to roll back to the previously
running immutable `sha-` tag and still fails the job.

Image builds use Docker Buildx's GitHub Actions cache with separate scopes for
API and Web images. The cache is configured with `mode=max` so intermediate
layers such as the API production dependency tree can be reused across fresh
GitHub runners. GitHub's Actions cache has a 10GB repository limit; because the
scopes are per image, older cache entries are evicted by GitHub's LRU policy when
the repo exceeds that limit.

After a switch succeeds, `remote-deploy.sh` records the API and web `sha-`
tags that were running before that switch in
`/opt/cardhub/<environment>/.deploy-state/`. A rollback leaves the file
unchanged.
After a successful deploy, `remote-deploy.sh` also tags the pulled digest
locally as `sha-<commit>` so cleanup can still see it. `image-cleanup.sh`
removes only stale
`ghcr.io/xv-jiaqi/cardhub-api:sha-*` and
`ghcr.io/xv-jiaqi/cardhub-web:sha-*` images. The running container's image
reference stays `name@sha256:<digest>`. Cleanup keeps, independently for
`cardhub-prod` and `cardhub-staging`:

- the images currently referenced by that compose project's containers;
- the previous API and web tags recorded in that environment's
  `.deploy-state/previous-images.env` (production's rollback point);
- the images for the most recent main commits, 5 by default and at least 1
  (`CARDHUB_CLEANUP_KEEP_MAIN_COMMITS` or `--keep-main`);
- any Cardhub image still referenced by any local Docker container, running or
  stopped, including both the old and new replica while a rollout overlaps; and
- any tag whose image ID is the image of such a container.

The deploy job passes those main SHAs into `remote-deploy.sh`. The script
writes `/opt/cardhub/.main-shas` as soon as the digests are accepted, before
it pulls and before cleanup. A later manual run reads that file.
`CARDHUB_GIT_DIR` is used only when neither the variable nor the file is set.

Cleanup deletes nothing unless production's `previous-images.env` has both
`PREVIOUS_API_TAG` and `PREVIOUS_WEB_TAG` as `sha-<40 hex>`, and unless the
main commit list has at least one full SHA with a keep-count of at least 1.
A missing file, an empty file, a short SHA, `keep-count=0`, or a failed
`docker ps` / `docker inspect` exits non-zero before `image rm`. That check
runs only after the new api and web are healthy and rollback has been
disarmed, so a cleanup failure does not roll the containers back. It does
fail the Deploy job (`::error::`), because a warning on a green job is how
a bad keep-set stayed invisible. Running cleanup again does not delete a tag
that is still protected.

This is intentionally cross-environment: a staging deploy scans both production
and staging state before deleting anything, so staging cannot remove production's
current image or production's rollback target. Cleanup takes
a non-blocking lock at `/opt/cardhub/.image-cleanup.lock`; if staging and
production deploy concurrently, whichever cleanup starts second skips and exits 0.
That skip is not a failed keep-set. The failed keep-set above still fails the job. The script is scoped to Cardhub API/Web
`sha-*` tags and does not run a machine-wide dangling image prune. Docker frees
layers that become unreferenced by the removed Cardhub tags, while unrelated
dangling images are left alone.

To inspect the decision without deleting images, run:

```bash
/opt/cardhub/staging/deploy/image-cleanup.sh --dry-run --root /opt/cardhub
```

Keep `CATALOG_SEED_CMD` empty for normal deploys so later catalog edits are not
overwritten. On the first deploy of an empty database, run the catalog-only seed
once after the API is healthy. The seed script only inserts missing series and
cards by slug; existing rows are left untouched.

```bash
docker compose -p cardhub-prod --env-file /opt/cardhub/production/production.env exec -T api node dist/scripts/seed-catalog.js
```

Staging should use the same one-time catalog seed. Test accounts are created
manually by ops with random passwords. Do not run `seed-demo` on staging. The
optional `CATALOG_SEED_CMD` hook remains available for controlled one-off use;
if set and it fails, it triggers the same rollback path and exits non-zero.

The web container receives runtime `TRPC_URL` and optional browser Sentry
settings (`WEB_SENTRY_DSN`, `SENTRY_ENVIRONMENT`, and the image `GIT_SHA`) via
the nginx entrypoint. The generated `/config.js` is uncached and validated at
container startup; a missing required field or malformed value makes the web
container exit and names the field (for example `TRPC_URL`) instead of
silently falling back to another API URL. The production web
image still does not ship source maps, and nginx answers `/assets/*.map`
with 404. CI uploads maps to Sentry when `SENTRY_AUTH_TOKEN` is set, and
skips without failing when it is not. See "Sentry source maps" below.
The same entrypoint writes `/etc/nginx/conf.d/api-preconnect.inc`, so SPA HTML
responses (only `location /`) carry
`Link: <API origin>; rel=preconnect; crossorigin`. The browser opens the API
TLS connection while the JS bundle downloads (CH-240 first card). A
`TRPC_URL` whose origin is not a plain `scheme://host[:port]` gets an empty
file and no hint.

### Same-origin API path (backlog item 19)

The web container also accepts `TRPC_URL=/api/trpc`. The browser then sends
API requests to the web domain under `/api/trpc/...`, so the series page's
first API request reuses the connection that loaded the HTML instead of
opening a second TLS connection to the API domain. The default stays the
absolute API URL; nothing changes until the env is switched.

- Accepted values: an absolute `http(s)://.../trpc` URL (unchanged), or
  exactly `/api/trpc`. Any other path is rejected and the web container exits
  with an error, including `/trpc`, upper case, dot segments (`..`, `.`) and
  repeated slashes (`//`).
- With `/api/trpc`, `/config.js` and `<meta name="cardhub-trpc-url">` carry
  the path, so the inline early-start request goes to the same origin too.
  CSP `connect-src` is `'self'` (plus the Sentry origin when set), and no API
  `Link: preconnect` hint is sent.
- The edge forwards only `/api/trpc/*` to the API and strips `/api`, because
  the API serves `/trpc/...`. Only `/api` is stripped, so the API still sees
  `/trpc/...`. `/health`, `/internal/*` and `/sitemap.xml` are not exposed
  under `/api/` on the web domain. The API domain stays for the miniapp,
  Tauri and old tabs; `CORS_ORIGIN` stays as it is. The edge route is in the
  repository since backlog item 34 (`deploy/edge/Caddyfile` for the staging
  web site, `deploy/edge/optional/root-web.caddy` for the prod web site),
  before the fallback `handle`:

  ```caddy
  handle /api/trpc/* {
      uri strip_prefix /api
      import cardhub_upstream {$ENV_NAME}-api:4000
  }
  ```

  The staging web site block names its upstream directly, so use
  `staging-api:4000` there. `cardhub_upstream` keeps the existing rule that
  GET and HEAD are retried for up to 5 seconds while other methods are sent
  once. Do not use `handle_path /api/trpc/*`: it strips the whole matched
  prefix `/api/trpc`, so the API receives `/<procedure>` and answers 404.

  Local check with Caddy 2.11.7 in front of the built API and a web stub
  that marks its responses `upstream=web`:

  ```
  api /health 200
  === :19501  handle /api/trpc/* { uri strip_prefix /api; import cardhub_upstream <api> }
  GET /api/trpc/series.bySlug,cards.listBySeries?batch=1&input=% -> 200  upstream=api  body: [{"result":{"data":{"id":"50ed7425-be24-4a98-884e-0e06a112cd
  POST /api/trpc/auth.login -> 415  upstream=api  body: {"error":{"message":"Missing content-type header","code":-32
  GET /api/health -> 200  upstream=web  body: <!doctype html><title>web</title>path /api/health
  GET /api/internal/x -> 200  upstream=web  body: <!doctype html><title>web</title>path /api/internal/x
  GET /api/internal/wechat/media-check -> 200  upstream=web  body: <!doctype html><title>web</title>path /api/internal/wechat/m
  GET /api/sitemap.xml -> 200  upstream=web  body: <!doctype html><title>web</title>path /api/sitemap.xml
  GET /series/celestial-dawn -> 200  upstream=web  body: <!doctype html><title>web</title>path /series/celestial-dawn
  === :19502  对照 handle_path /api/trpc/* { import cardhub_upstream <api> }
  GET /api/trpc/series.bySlug,cards.listBySeries?batch=1&input=% -> 404  upstream=api  body: {"message":"Cannot GET /series.bySlug,cards.listBySeries?bat
  POST /api/trpc/auth.login -> 404  upstream=api  body: {"message":"Cannot POST /auth.login","error":"Not Found","st
  GET /api/health -> 200  upstream=web  body: <!doctype html><title>web</title>path /api/health
  GET /api/internal/x -> 200  upstream=web  body: <!doctype html><title>web</title>path /api/internal/x
  GET /api/internal/wechat/media-check -> 200  upstream=web  body: <!doctype html><title>web</title>path /api/internal/wechat/m
  GET /api/sitemap.xml -> 200  upstream=web  body: <!doctype html><title>web</title>path /api/sitemap.xml
  GET /series/celestial-dawn -> 200  upstream=web  body: <!doctype html><title>web</title>path /series/celestial-dawn
  ```

- Rollback order: first set `TRPC_URL` back to the absolute API URL
  (`https://<api domain>/trpc`) and recreate the web container, then roll the
  web image back if needed. An older web image rejects `/api/trpc` and exits
  at startup, so rolling the image back while `TRPC_URL=/api/trpc` would keep
  the web container from starting. The edge `/api/trpc/*` route can stay; it
  is unused while the web calls the API domain.
- Auth is a bearer token from localStorage, not a cookie, so cookie Domain,
  SameSite, Secure and Path do not change. The browser Sentry SDK is loaded
  without tracing, so there is no `tracePropagationTargets` to extend.
- Proof: `node apps/cardhub/e2e/same-origin-connection.mjs` (needs built api
  and web, a migrated and seeded database, and `CADDY_BIN`) puts Caddy with
  TLS and HTTP/2 in front of both, uses the `/api/trpc/*` route above, and
  compares CDP `connectionId`s.
- CI: the `same-origin` job in `.github/workflows/ci.yml` (`Same-origin connection check`) runs this proof on every pull request and push to main, and uploads `connections.json` as the `same-origin-connections` artifact (backlog item 27 iii, batch F).

### Same-origin API path (backlog item 19, edge side, item 34)

The edge now routes `/api/trpc/*` on the web domains to the API. This PR adds
the route to the repository only: the server `TRPC_URL` is not changed, the
default stays the absolute API URL, and nothing is deployed by this PR.

- `deploy/edge/Caddyfile`, staging web site `{$STAGING_WEB_DOMAIN}`, before the
  fallback `handle`: `handle /api/trpc/* { uri strip_prefix /api; import cardhub_upstream staging-api:4000 }`.
- `deploy/edge/optional/root-web.caddy`, prod web site `{$ROOT_WEB_DOMAINS}`,
  before the fallback `handle`: the same block with
  `import cardhub_upstream {$ENV_NAME}-api:4000`.
- Only `/api` is stripped, so the API still receives `/trpc/...`. The route uses
  `handle`, not `handle_path`: `handle_path` strips the whole matched prefix
  `/api/trpc`, so the API would receive `/<procedure>` and answer 404.
- Other `/api/...` paths (`/api/health`, `/api/internal/...`,
  `/api/sitemap.xml`) and `/api/trpc` without a trailing slash still go to the
  web container. `/sitemap.xml` still goes to the API.
- The redirect site (`{$ROOT_WEB_REDIRECT_DOMAINS}`) and the API sites
  (`{$API_DOMAIN}`, `{$STAGING_API_DOMAIN}`) do not get this route. The API
  domain stays for the miniapp, Tauri and old tabs.
- `cardhub_upstream` keeps the existing retry rule: GET and HEAD are retried
  for up to 5 seconds, other methods are sent once.
- `deploy/sitemap-proxy.test.sh` checks that both web sites have the route
  before the fallback `handle`, and that the redirect and API sites do not.

### Sentry source maps

Browser events already have a DSN (`WEB_SENTRY_DSN` in `/config.js`). Uploading
source maps needs a separate Sentry auth token, which JQ-Boss keeps. The token
is not the DSN: `WEB_SENTRY_DSN` / `SENTRY_DSN` are project DSNs (safe to
expose in the browser for the public key part); `SENTRY_AUTH_TOKEN` is a secret
API token and must never go into the image, `config.js`, or compose env.

Configure these at the **repository** level (Actions secrets / variables), not
as deploy Environment secrets. They are used by the Web image CI job and by
Cardhub Images on `main`, not by `remote-deploy.sh`.

- Secret `SENTRY_AUTH_TOKEN` — Sentry auth token with source map upload
  permission. Leave it unset to skip the upload.
- Variable `SENTRY_ORG` — Sentry organization slug.
- Variable `SENTRY_PROJECT` — Sentry project slug for the Cardhub web app.
- Variable `SENTRY_URL` — optional. Only for self-hosted Sentry; leave unset
  for sentry.io.

The release name is the git SHA of the image (`GIT_SHA` build-arg). That is
the same value the nginx entrypoint writes to `/config.js`, and the same value
`readSentryRelease()` sends as the SDK `release`. Do not use `package.json`
version. If the two ever diverge, uploaded maps will not match events.

`Dockerfile.web` builds hidden source maps (`CARDHUB_WEB_SOURCEMAP=hidden`) in
the builder, then deletes `*.map` before copying dist into the nginx image.
CI exports the builder dist (JS + maps) into the job directory and runs
`apps/cardhub/web/scripts/upload-sentry-sourcemaps.sh`. When
`SENTRY_AUTH_TOKEN` is unset or blank, the script prints
`sentry sourcemaps: skip, SENTRY_AUTH_TOKEN unset` and exits 0, so PR and fork
CI stay green. When the token is set, a failed upload fails the job; the image
digest artifact is not published. The script never prints the token.

nginx continues to return 404 for `/assets/*.map`. This change does not
re-enable public maps.

## Rollback

Roll back through Cardhub Deploy with the older `sha-<full-git-sha>` tag, or
run `remote-deploy.sh` with that SHA and the digests the Images run recorded
for it. Do not `docker compose pull` the tag. The tag is mutable; the digest
is the manifest that deploy will run.

```bash
API_IMAGE_DIGEST=sha256:<older-api> WEB_IMAGE_DIGEST=sha256:<older-web> \
  /opt/cardhub/production/deploy/remote-deploy.sh production sha-<older-full-git-sha> <older-full-git-sha>
```

`IMAGE_TAG` in the env file is still what backup and a postgres-only compose
command interpolate when `API_IMAGE` / `WEB_IMAGE` are unset. Those commands
do not roll api or web. The shared edge job still receives the git SHA as
`EDGE_IMAGE_TAG` for the manual recreate hint. It does not pull the app images.

Prisma migrations are not automatically rolled back. Handle schema reversions
manually if a rollback crosses a database migration. Password hashes have no
schema change. While `PASSWORD_PREHASH_WRITE` is not the exact string `true`,
new hashes stay legacy bcrypt and a rolled-back API can still verify them.
After the flag has been `true`, hashes written as `sha256$...` do not verify
on the previous release until that release is restored or the password is
reset. Legacy passwords longer than 72 UTF-8 bytes are not upgraded on login.
During a normal rollout
the previous API keeps serving after `prisma migrate deploy` has committed, so
the migration itself has to stay compatible with that previous release. See
"Schema compatibility" above.

The content-safety migration (`20261118140000_add_content_safety`) is
expand-only: new columns have defaults, and a previous SHA still runs. After
rollback, that older API ignores `safetyStatus`, so rows already marked
`REVIEW` or `RISKY` show up again on the public web list. Do not roll back
across this migration while those rows exist unless that exposure is
accepted, or re-hide them first.

## Database roles

The API must not connect as the Postgres superuser. The cutover, grants, and
rollback are in [db/README.md](db/README.md). Short version: `cardhub` stays a
superuser for admin only; `cardhub_migrator` owns the schema and runs
`prisma migrate deploy` in the one-shot `migrate` container;
`cardhub_runtime` is the API (DML only); `cardhub_backup` is the read-only
`pg_dump` role. `pg_trgm` created before the split stays owned by `cardhub`
(PostgreSQL 16 has no `ALTER EXTENSION ... OWNER TO`);
`ALTER EXTENSION pg_trgm UPDATE` on that extension uses the admin account.

## Backups

Run a daily compressed `pg_dump`. The script writes to temporary files, verifies
the dump and gzip, then atomically renames the backup on success. It keeps the
latest 7 daily backups plus 4 weekly backups and never deletes the newest
successful backup.

Staging and production append to the same log. These cron times are
Asia/Shanghai (UTC+8): staging at 02:15, production at 02:20. No
`BACKUP_PING_URL` is configured in cron, in the env files, or in GitHub
Actions, so a missed run does not call healthchecks.io. Patrol the log
instead.

```cron
CRON_TZ=Asia/Shanghai
15 2 * * * PROJECT=cardhub-staging ENV_FILE=/opt/cardhub/staging/staging.env COMPOSE_FILE=/opt/cardhub/staging/deploy/docker-compose.yml /opt/cardhub/staging/deploy/backup.sh >> /opt/cardhub/backups/backup.log 2>&1
20 2 * * * PROJECT=cardhub-prod ENV_FILE=/opt/cardhub/production/production.env COMPOSE_FILE=/opt/cardhub/production/deploy/docker-compose.yml /opt/cardhub/production/deploy/backup.sh >> /opt/cardhub/backups/backup.log 2>&1
```

Every exit appends exactly one status line. Success:

```text
BACKUP_RESULT=ok project=cardhub-prod ts=2026-10-18T18:20:01Z file=cardhub-prod-20261018T182001Z.sql.gz
```

Failure:

```text
BACKUP_RESULT=fail project=cardhub-prod ts=2026-10-18T18:20:01Z rc=1 reason=offsite-env-missing
```

`ts` is UTC (`YYYY-MM-DDTHH:MM:SSZ`). `file` is the local dump name and appears
only on success. `reason` is one token, for example `offsite-env-missing`,
`offsite-env-unreadable`, `missing-OSS_BUCKET`, `pipefail`, `sigterm`,
`sigint`, or `command-failed`. `rc` is the script exit status.

Patrol over SSH once per project. A staging success does not cover production:
both jobs share `/opt/cardhub/backups/backup.log`, and the checker matches
`project=<name>` as a whole token (`cardhub-prod` does not match
`cardhub-prod-old`). A line counts only when it starts with exactly
`BACKUP_RESULT=ok` or `BACKUP_RESULT=fail`, and it contains one
`BACKUP_RESULT=` token, one `project=` token, and one `ts=` token. The
checker reads that line-start result and the first `ts=`. A duplicate
`BACKUP_RESULT=`, `project=`, or `ts=` token is malformed. So is a prefixed
line, an empty `BACKUP_RESULT=`, or any other status such as
`BACKUP_RESULT=FAILED`. Those lines fail the check instead of falling back
to an older ok.
`backup.log` lines must not be prefixed: no timestamps or other log prefixes
before `BACKUP_RESULT`. A line that contains `BACKUP_RESULT=` and that exact
`project=` token but does not start with `BACKUP_RESULT=` fails the check.
It exits 0 only when that project's latest well-formed line is `ok`, `ts` is
within the max age, and `ts` is not more than five minutes in the future. Use
26 hours so a missed night fails the next morning patrol, while a backup from
02:20 still passes a same-day check.

```bash
ssh deploy@<host> /opt/cardhub/production/deploy/check-backup-log.sh /opt/cardhub/backups/backup.log cardhub-staging 26
ssh deploy@<host> /opt/cardhub/production/deploy/check-backup-log.sh /opt/cardhub/backups/backup.log cardhub-prod 26
```

The checker exits non-zero, with a reason, when the log is missing or
unreadable, the project has no `BACKUP_RESULT` line, `ts` cannot be parsed,
the latest line is `fail`, that `ok` is older than the max age, `ts` is
more than five minutes in the future, or a line for that project is malformed
(unanchored, an unknown status, or a duplicate `BACKUP_RESULT=`, `project=`,
or `ts=` token).

A malformed-line failure is handled by the ops on-call (守夜人). Patrol
alerts, then inspect `backup.log` and run a fresh backup so a new anchored
ok is written. Never hand-edit or delete log lines to clear it. A later
anchored `BACKUP_RESULT=ok` for that project is what clears the alert.

The backup script can ping `BACKUP_PING_URL` on success and `<url>/fail` on
failure if that variable is set. This host does not set it. Do not treat a
missing ping as a healthy backup. A missing or unreadable off-site env, or a
missing OSS key, must not send the success ping. The ping is HTTP only.
Nothing else in this repo opens a monitoring session to Postgres. The
container healthcheck is `pg_isready` as `POSTGRES_USER` and does not
authenticate.

`backup.sh` dumps as `PGDUMP_USER` / `PGDUMP_PASSWORD` from the env file when
both are set (the read-only `cardhub_backup` role after the split). When both
are empty it uses `POSTGRES_USER` / `POSTGRES_PASSWORD`, which is the historical
superuser path. It does not print either password. `pg_dump` runs in a separate
container and connects to the compose service host `postgres`, so the password
is checked. A dump exec'd inside the postgres container would use the local
socket, which this image trusts, and a wrong password would still succeed. A
failed password check exits before the backup file is kept and before any OSS
upload. A dump taken as `cardhub_backup` includes table data, sequences,
`pg_trgm`, and `_prisma_migrations`. Restore still runs as the admin superuser,
because the backup role cannot replay DDL.

On a fresh cluster the migrator, runtime, and backup roles do not exist. A
dump taken after the split contains `OWNER TO` and `GRANT` for those roles.
Run `db/split-roles.sh` first so those statements succeed, then restore with
`ON_ERROR_STOP`, then run `db/split-roles.sh` again so grants match the
restored objects. The full order is in [db/README.md](db/README.md#backups-and-monitoring).

Restore example (admin superuser inside the postgres container, after the
roles exist):

```bash
gzip -dc /opt/cardhub/backups/cardhub-prod/cardhub-prod-YYYYMMDDTHHMMSSZ.sql.gz \
  | docker compose -p cardhub-prod --env-file /opt/cardhub/production/production.env -f /opt/cardhub/production/deploy/docker-compose.yml exec -T postgres sh -c \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -w -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

### API upload presigning (CH-245)

`uploads.createPresignedPut` is in the API. It does not talk to a bucket yet.
The api service reads these placeholders from the app env file (also listed
in `deploy/docker-compose.yml`; an env-file line alone never reaches the
container):

```dotenv
OSS_ENDPOINT=
OSS_BUCKET=
OSS_ACCESS_KEY_ID=
OSS_ACCESS_KEY_SECRET=
OSS_PUBLIC_BASE_URL=
```

Leave them empty until a Hong Kong bucket and RAM credentials exist. If any
value is missing or blank, the procedure returns tRPC `PRECONDITION_FAILED`
with `appCode` `UPLOADS_NOT_CONFIGURED` and does not call a cloud SDK. Do
not copy the backup off-site keys into this app env; those stay in
`/opt/cardhub/backups/offsite.env` (see below). `OSS_PUBLIC_BASE_URL` is the
public read base used to build `publicUrl`.

### API password-reset mail (CH-246)

`auth.requestPasswordReset` and `auth.resetPassword` are in the API. This cut
does not send real mail. The api service reads these placeholders from the
app env file (also listed in `deploy/docker-compose.yml`; an env-file line
alone never reaches the container):

```dotenv
MAIL_PROVIDER=
RESEND_API_KEY=
SMTP_HOST=
SMTP_PORT=
SMTP_USER=
SMTP_PASS=
SMTP_FROM=
```

Leave them empty until D4 picks a provider. If `MAIL_PROVIDER` is missing,
blank, or an explicit off value (`off`, `none`, `false`, `0`), or if the
chosen provider's required variables are missing, the request procedure
returns tRPC `PRECONDITION_FAILED` with `appCode` `MAIL_NOT_CONFIGURED` and
does not write a token. Setting `MAIL_PROVIDER=resend` plus `RESEND_API_KEY`,
or `MAIL_PROVIDER=smtp` plus `SMTP_HOST`, `SMTP_PORT`, and `SMTP_FROM`, is
treated as configured, but send is not wired and returns `NOT_IMPLEMENTED`.

### WeChat content security and mini-program login (CH-248 / CH-249)

`msgSecCheck`, `mediaCheckAsync`, and `contentSecurity.recordMiniappVisit`
share these placeholders from the app env file (also listed in
`deploy/docker-compose.yml`; an env-file line alone never reaches the
container):

```dotenv
WECHAT_APP_ID=
WECHAT_APP_SECRET=
WECHAT_MEDIA_CHECK_CALLBACK_TOKEN=
WECHAT_MEDIA_CHECK_CALLBACK_MODE=
WECHAT_MEDIA_CHECK_ENCODING_AES_KEY=
CONTENT_SECURITY_TEST_RESULT=
```

Leave them empty until JQ-Boss provides a real AppID and secret (CH-302).
Do not put real secrets in this repository. If `WECHAT_APP_ID` or
`WECHAT_APP_SECRET` is missing or blank, new writes are stored as unchecked
and `recordMiniappVisit` returns tRPC `PRECONDITION_FAILED` with `appCode`
`MINIAPP_NOT_CONFIGURED` without calling WeChat. The procedure accepts an
optional one-time `wx.login` `code` and an optional deprecated `openid`.
The server ignores any client-supplied `openid` (it is never written and
never used as identity). Only the openid from `code2Session` is stored on
`wechatOpenid` plus `miniappLastSeenAt`. Missing or invalid `code` fails
explicitly and does not write. The response is `{ ok: true }` only;
`session_key` is not stored or logged. `CONTENT_SECURITY_TEST_RESULT`
is staging/dev only and must stay unset when `NODE_ENV=production`.
Besides `pass`, `review` and `risky` it accepts `text_timeout`,
`text_errcode` and `media_submit_failed` to inject a failure (CH-254).

`WECHAT_MEDIA_CHECK_CALLBACK_TOKEN` is the Token entered in the mini-program
console's message push settings (JSON format; 3-32 letters or digits). WeChat calls `GET /internal/wechat/media-check` once to verify the
URL; the API checks `signature = sha1(sorted token, timestamp, nonce)` and
echoes `echostr`. Each media-check push (`POST`) is verified the same way.
With the token empty every callback gets 401. The `x-callback-token` header
is a test path accepted only when `NODE_ENV` is not production or
`ENV_NAME=staging`.

A signed request whose `timestamp` is more than 300 s from the server clock
gets 401 (`stale_timestamp`), so keep the API host on NTP. Before a push is
processed, the API claims `cardhub:wxcb:v1:<sha1(signature+timestamp+nonce)>`
in Redis with `SET key processing EX 600 NX` (atomic); a request that does
not get the claim answers 200 and is not processed, even with another
`trace_id`. A failed attempt (404, 5xx) deletes the claim so WeChat's retry is
processed. If Redis is unreachable the callback gets 503 (fail closed) and
WeChat retries later. Sentry events carry the request path without the query
string, so the signed parameters (and a tRPC GET's `?input=`) never reach it.
No Sentry event carries the request body: `request.data` is dropped from
every event, whatever the path, so the passwords of `auth.login` and
`auth.register` and the callback's `Encrypt` do not reach Sentry. Nor does an event
carry a credential: `request.cookies` is dropped, the values of `authorization`,
`proxy-authorization`, `cookie`, `set-cookie`, `x-api-key` and
`x-callback-token` in `request.headers` become `[Redacted]` (matched by lower-cased
name; the same list as the API request log), and the span attributes of those headers (`http.request.header.cookie.*`,
`...authorization`, `...x_api_key`, `...x_callback_token`) are deleted from the root span and
the child spans. URL, method and the other headers stay for debugging. Both the API request log and the Caddy access log
(`deploy/edge/Caddyfile`, `cardhub_access_log`) write `signature`,
`timestamp`, `nonce`, `echostr`, `msg_signature` (the security-mode
signature) and `openid` as `REDACTED`; Sentry scrubs the same keys wherever
they appear in an event. To roll back only the Caddy part, revert the six
`request>uri regexp` lines for those keys and run
`deploy/edge/apply-edge-config.sh`; the API keeps working either way.

**Message push mode (CH-257).** The mini-program console offers three message
encryption modes. The API supports two, chosen by `WECHAT_MEDIA_CHECK_CALLBACK_MODE`
(never by the request):

| Value                                       | Console setting          | Notes                                                                                                                        |
| ------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `plain` (default; empty also means `plain`) | plaintext mode, **JSON** | verified with `signature`, as above                                                                                          |
| `secure`                                    | security mode, **JSON**  | needs `WECHAT_MEDIA_CHECK_ENCODING_AES_KEY` (the 43-character EncodingAESKey from the same console page) and `WECHAT_APP_ID` |

Any other value makes the API refuse to start. The console must use **JSON**
as the data format, never XML, and compatible mode is not supported (WeChat
itself advises against it). `WECHAT_MEDIA_CHECK_ENCODING_AES_KEY` is a secret
like the token and the app secret: keep it only in the env file (and
`deploy/docker-compose.yml` lists it), never in this repository, and it is
never logged or sent to Sentry.

In `secure` mode a `POST` is checked in this order, and every failure is
refused without touching the database:

1. token, `WECHAT_APP_ID` and a valid EncodingAESKey (43 base64 characters,
   32 bytes) are all set, else 401 `secure_not_configured`. It never falls
   back to plain. A set but malformed key in secure mode makes the API refuse
   to start; a missing key does not (pushes get 401).
2. no `x-callback-token` header (also refused on staging), else 401
   `secure_header_refused`; the query has `msg_signature`, `timestamp`,
   `nonce` and the body a string `Encrypt`, else 401 `missing_msg_signature`.
   The plain `signature` WeChat also sends is ignored.
3. `msg_signature = sha1(sorted token, timestamp, nonce, Encrypt)`, compared
   in constant time, else 401 `bad_msg_signature`.
4. `timestamp` within 300 s, else 401 `stale_timestamp`.
5. AES-256-CBC decryption (IV = first 16 bytes of the key, PKCS#7 with block
   size 32) and the trailing appid equal to `WECHAT_APP_ID`, else 401
   `decrypt_failed` / `appid_mismatch`.
6. the decrypted JSON is a media-check push, else 400 `bad_plaintext` (no
   parser text).
7. `SET cardhub:wxcb:v2:<sha1(msg_signature+timestamp+nonce)> processing EX 600 NX`
   (Redis down: 503; already claimed: 200 without processing), then the same
   processing as plain mode. Success answers the text `success`.

Rejections log only `event`, `reason` and the client IP; never `Encrypt`,
`msg_signature`, the decrypted message or the key, and the callback's body is
not sent to Sentry. In `plain` mode a request with `msg_signature` in the
query or `Encrypt` in the body gets 401 and logs `mode_mismatch`, so a console
switched to security mode ahead of the env shows up in the logs. The `GET` URL
verification is the same in both modes (plain `signature`, `echostr` echoed);
an encrypted `echostr` is not supported (CH-257 decision 1).

Switching to security mode: deploy with `WECHAT_MEDIA_CHECK_CALLBACK_MODE=secure`,
the key and `WECHAT_APP_ID` first, then set the console to security mode +
JSON and submit. In the wrong order pushes only get 401 and WeChat retries;
nothing is let through.

### Off-site OSS copy (required)

After a local dump is finalized and before local retention pruning, the backup
script uploads that single `.sql.gz` file to Alibaba Cloud OSS using the
official `rclone/rclone:1.75.2` Docker image pinned by digest in the script.
The upload is mandatory. There is no switch to skip it. These four keys belong only in the off-site env file, not in the API app env used by `uploads.createPresignedPut`. If `OFFSITE_ENV_FILE`
is missing or unreadable, or if any of `OSS_ACCESS_KEY_ID`,
`OSS_ACCESS_KEY_SECRET`, `OSS_BUCKET`, or `OSS_ENDPOINT` is empty, the script
exits non-zero, writes `BACKUP_RESULT=fail`, and does not send a success ping.
The local dump stays. Upload and `rclone check` failures fail the same way.
The script never deletes or syncs remote objects; remote retention must be
handled by an OSS lifecycle rule.

The default path is `/opt/cardhub/backups/offsite.env`. Override
`OFFSITE_ENV_FILE` only when that file lives somewhere else. Both cron jobs
use this one file.

Create the off-site env file with placeholders replaced by real OSS values:

```bash
cat > /opt/cardhub/backups/offsite.env <<'EOF'
OSS_ACCESS_KEY_ID=replace-with-access-key-id
OSS_ACCESS_KEY_SECRET=replace-with-access-key-secret
OSS_BUCKET=replace-with-bucket-name
OSS_ENDPOINT=oss-cn-hongkong.aliyuncs.com
EOF
chown deploy:deploy /opt/cardhub/backups/offsite.env
chmod 600 /opt/cardhub/backups/offsite.env
```

Keep this file limited to the four `OSS_*` keys above. The backup script reads
only those values for the rclone env-file.

The OSS key needs object upload/read permissions for the backup prefix, plus
bucket-level `oss:ListObjects` restricted to that prefix because `rclone check`
lists the remote project directory before applying the single-file include. It
does not need `oss:DeleteObject` by design. It also does not need ListBuckets or
CreateBucket permissions; the script passes `--s3-no-check-bucket` because
ListBuckets is not granted. `oss:GetBucketInfo` is optional if an operator's
tooling needs bucket metadata outside this backup script.

Minimal RAM policy template, with placeholders only:

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["oss:PutObject", "oss:GetObject"],
      "Resource": ["acs:oss:*:*:<bucket>/<project>/*"]
    },
    {
      "Effect": "Allow",
      "Action": ["oss:ListObjects"],
      "Resource": ["acs:oss:*:*:<bucket>"],
      "Condition": {
        "StringLike": {
          "oss:Prefix": ["<project>/*"]
        }
      }
    }
  ]
}
```

Use `acs:oss:*:*:<bucket>/*` for the object resource only if the same key must
write/read multiple project prefixes in that bucket. Do not grant
`oss:DeleteObject`; remote cleanup is intentionally handled by OSS lifecycle
rules.

TODO(owner): configure an OSS lifecycle rule for remote backup retention, and
remove any temporary `_probe/` objects created while validating the bucket.

Restore from OSS by copying one object back to the VPS, then using the normal
local restore command:

```bash
HISTCONTROL=ignorespace
 cat > /tmp/cardhub-oss-rclone.env <<'EOF'
RCLONE_CONFIG_OSS_TYPE=s3
RCLONE_CONFIG_OSS_PROVIDER=Alibaba
RCLONE_CONFIG_OSS_ENDPOINT=oss-cn-hongkong.aliyuncs.com
RCLONE_CONFIG_OSS_ACCESS_KEY_ID=replace-with-access-key-id
RCLONE_CONFIG_OSS_SECRET_ACCESS_KEY=replace-with-access-key-secret
RCLONE_CONFIG_OSS_ACL=private
EOF
chmod 600 /tmp/cardhub-oss-rclone.env
docker run --rm --env-file /tmp/cardhub-oss-rclone.env \
  -v /opt/cardhub/backups/cardhub-prod:/restore \
  rclone/rclone:1.75.2@sha256:2687085f718d3c628f7fdfb77c52a1d344332aed543110bb88088f2c70d43eb5 \
  copyto oss:replace-with-bucket-name/cardhub-prod/cardhub-prod-YYYYMMDDTHHMMSSZ.sql.gz \
  /restore/cardhub-prod-YYYYMMDDTHHMMSSZ.sql.gz --s3-no-check-bucket
rm -f /tmp/cardhub-oss-rclone.env
```

## Logs and health

API logs are one JSON object per line (`nestjs-pino`). The HTTP logger is
mounted before the JSON body parser, so a 400 or 413 still carries `requestId`.
A request log contains `requestId` once. Lines emitted outside a request omit the key, so the root logger does not also bind `requestId: null` (pino would append the child id and emit the key twice). A request keeps the
incoming `X-Request-Id` when that value is 1–128 characters from
`[A-Za-z0-9._:-]` and starts with a letter or digit. Any other value, including
a missing header, is replaced with a UUID. The raw rejected header is not
written to the log. The response echoes the chosen id in `X-Request-Id`.

Sentry events for that request carry the same value as the tag `request_id`.
Only 5xx and tRPC `INTERNAL_SERVER_ERROR` are reported. `LOG_LEVEL` selects the
pino level (`info` when unset or invalid). The credential headers
(`authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`,
`x-callback-token`: one list, `apps/cardhub/api/src/common/credential-headers.ts`,
shared with Sentry) are logged as `[Redacted]`, and request bodies are not written. `x-forwarded-for` is kept:
rate limiting reads `req.ip` from the live request, and behind Caddy
`remoteAddress` is only the proxy. Query names `input`, `token`, `code`,
`access_token`, `refresh_token`, `id_token`, and `reset_token` are redacted
in both `url` and `query`. Matching is case-insensitive and decodes the
name once. A name matches when it equals one of those keys, or when that
key is immediately followed by `[` or `]` (`token[]`, `token[`, `token]`,
`TOKEN[0]`, `token%5B`, `token%5B%5D`). A broken percent-encoding such as
`%E0%A4%A` does not throw and does not skip the check: each complete `%XX`
is one byte. The logged value is `[Redacted]` (`%5BRedacted%5D` inside
`url`). The key keeps the spelling from the request. The edge log uses a
different placeholder; the names, the bracket rule, and the gaps are the
same and are listed in the edge section below.

```bash
docker compose -p cardhub-prod --env-file /opt/cardhub/production/production.env logs -f api
docker compose -p cardhub-prod --env-file /opt/cardhub/production/production.env ps
curl -H 'X-Request-Id: staging-check-1' https://api.cardhub.example.com/health
```

`docker compose logs` only shows the container that is still there. Removing
the old api or web container deletes its json-file logs. The sections below
are what remains after a release, and what the edge records for every site.

### Saved container logs

`remote-deploy.sh` copies api and web logs after `docker stop` and before
`docker rm`. `docker logs` is gzipped to:

```text
/opt/cardhub/logs/<project>/<service>-<12 hex>-<UTC stamp>.log.gz
```

`<project>` is `cardhub-prod` or `cardhub-staging`. `<service>` is `api` or
`web`. The 12 hex digits are the first 12 of the image git sha when the
image tag is `sha-<40 hex>`, otherwise the container id. The stamp is UTC
`YYYYMMDDTHHMMSSZ`. A second file in the same second is
`<service>-<12 hex>-<container id>-<stamp>.log.gz`. The script creates
`/opt/cardhub/logs/cardhub-prod` and `/opt/cardhub/logs/cardhub-staging`.
Staging and production both go through this script.

If `docker logs`, gzip, or the directory create fails, the script prints a
warning and continues. That failure does not fail the deploy and does not
roll it back.

Each deploy then cleans those two directories and no others. The script
builds the path only as `${CARDHUB_ROOT}/logs/cardhub-prod` and
`${CARDHUB_ROOT}/logs/cardhub-staging` (`CARDHUB_ROOT` defaults to
`/opt/cardhub`). An empty root, a relative root, a `..` component, or a
symlink in that path is skipped. Deletion uses
`find "$dir" -maxdepth 1 -type f -name '*.log.gz'` with symlinks not
followed. Incomplete `.partial` files
and temp files from a crashed copy are removed. Archives older than 14 days
are removed next. If what remains is still over 1 GiB (1073741824 bytes)
for both projects together, the oldest archives are removed until the total
is at or under 1 GiB. The byte cap wins over the 14 days. Files whose names
do not match the archive pattern are left in place. The cleanup only looks
at those two project directories.

The saved lines are the container's own stdout and stderr, without a
`docker logs --timestamps` prefix. API lines stay one JSON object per line.
Web lines are nginx's combined log, which already includes a time.

```bash
zgrep -F 'auth.login,auth.login' /opt/cardhub/logs/cardhub-prod/api-*.log.gz
zgrep -F 'auth.login,auth.login' /opt/cardhub/logs/cardhub-staging/api-*.log.gz
```

### Edge access log

Caddy writes one JSON access log for all five site blocks: `card-hub.app`,
`www.card-hub.app`, `api.card-hub.app`, `staging.card-hub.app`, and
`api-staging.card-hub.app`. The file is `/data/logs/access.log` on the
existing `caddy_data` volume (compose project `cardhub-edge`). The Caddyfile
directory is still mounted as a directory. No new bind mount is added, so a
reload starts the log. `apply-edge-config.sh` does not recreate Caddy when
the running container already sees that directory, which is why the log is
not a new host path that would need a recreate to attach.

The file rolls at 50 MiB (`roll_size`), keeps 9 rolled files (`roll_keep`),
and drops rolled files after 14 days (`roll_keep_for 336h`). Rolled files
are gzipped (`access-<timestamp>-size.log.gz` or `...-time.log.gz`). The
active file plus nine rolled files is at most about 500 MiB before gzip.
The log filter deletes request `Authorization`, `Proxy-Authorization`,
`Cookie`, `Set-Cookie`, `X-Api-Key`, `X-Callback-Token` (the key of the
WeChat callback's `msg_signature` in secure mode), and `Referer`, and response
`Set-Cookie`. `Referer` is removed so a copied query cannot keep a token.
The request headers other than `Referer` are the list in
`apps/cardhub/api/src/common/credential-headers.ts`, which the API request log
and Sentry use too; `credential-headers.spec.ts` fails when the two differ. A
new authentication header goes on both. Other headers (for example
`X-Auth-Token`) are not on the list.
On `request>uri`, the names are the same list as
`apps/cardhub/api/src/bootstrap/http-logger.ts`: `input`, `token`, `code`,
`access_token`, `refresh_token`, `id_token`, and `reset_token`. Matching
is case-insensitive. A once-encoded name such as `%54OKEN` is the same key
as `TOKEN`. The name matches when it equals one of those keys, or when
that key is immediately followed by `[`, `]`, `%5B`, or `%5D`, and the
rest of the name runs up to `=` or `&`. Paired and unpaired forms both
match: `token[]`, `TOKEN[0]`, `token%5B%5D`, `token[`, `token]`,
`token%5B`, and `token[a]b`. `input` and `input` plus that suffix are
deleted (`input[a]`, `input[`, `INPUT]`). The other keys keep the spelling
from the request and the value becomes the literal `REDACTED`. The API
keeps every matching key, including `input`, and writes `[Redacted]`.

These are left as sent. The name is not one of the secret keys, and the
character after a shorter key is not a bracket: `tokenize`, `token_type`,
`inputs`, `input_mode`, `code_challenge`, `mytoken`, `codex`, `tokens`,
`tokenx`, `tokens[]`, `filter[token]`, and `q=token`. `code[x]` is
redacted and `code_challenge[x]` is not.

Caddy's built-in query filter compares the name exactly, so the edge uses
a `(?i)` regexp instead. The path stays, so
`/trpc/auth.login,auth.login` is still visible. Other query keys, such as
`batch`, stay. Caddy does not log request bodies.

The default logger (admin and process lines, and the error-level line Caddy
writes to stderr when a proxied request fails, for example a 502 while the
API restarts) carries the full request URI too. The redaction filter is one
snippet, `cardhub_log_filter`, defined above the global block, and both
`log default` and `log cardhub_access` import it, so stderr shows the same
redacted URI as the access log. A new global logger must import
`cardhub_log_filter` as well; `deploy/edge-access-log.test.sh` checks that
every global logger imports it and that the adapted default encoder equals
the access log encoder.

Known gaps, for both the API log and this edge log:

- A name is decoded once. `%2574oken` and `%255B` stay literal. They are
  not treated as `token` or `[`.
- The bracket has to be the next character. `token_type` and `to[ken` stay.
- Request bodies are not logged, so a token in a JSON body is absent from
  the line rather than rewritten in place.
- Browsers do not send the URL fragment, so it is not in the edge line.
- `token[a&b]=SECRET` is split on `&` before the closing bracket. On Caddy
  2.11.7 the edge log is `token[a=REDACTED&b]=SECRET` (a neighboring `keep=1`
  stays). The API `url` is `token[a=%5BRedacted%5D&b]=SECRET`, and `query`
  is `{"token[a":"[Redacted]","b]":"SECRET"}`. The value remains on the
  second parameter. `token[a%26b]=SECRET` is one parameter and is fully
  redacted (`token[a%26b]=REDACTED` on the edge,
  `token[a%26b]=%5BRedacted%5D` in the API `url`).

`apply-edge-config.sh` creates `/data/logs` in the running container and
chmods it to 755. If that fails, the apply still reloads; Caddy creates the
directory itself (mode 0700).

```bash
cid="$(docker compose -p cardhub-edge --env-file /opt/cardhub/edge/edge.env -f /opt/cardhub/edge/deploy/edge/docker-compose.yml ps -q caddy)"
docker exec "${cid}" grep -F 'auth.login,auth.login' /data/logs/access.log
docker exec "${cid}" sh -c 'gzip -dc /data/logs/access-*.log.gz' | grep -F 'auth.login,auth.login'
```

Root on the host can read the same files in the volume:

```bash
sudo grep -F 'auth.login,auth.login' /var/lib/docker/volumes/cardhub-edge_caddy_data/_data/logs/access.log
sudo zgrep -F 'auth.login,auth.login' /var/lib/docker/volumes/cardhub-edge_caddy_data/_data/logs/access-*.log.gz
```

### How much disk

The new logs are capped at 1 GiB (api/web archives, both environments
together) plus about 500 MiB (edge access log). Worst case is 1.5 GiB.
That total does not grow with traffic. It is the whole extra disk this
change can use, so it does not climb toward the host's 80% disk alert on
its own. It only matters if the disk is already within 1.5 GiB of that
line.

Nothing in this logging has to be created by hand on the server. The
deploy script creates the archive directories. The edge apply creates
`/data/logs` inside the container.

Each service in `deploy/docker-compose.yml`, `deploy/edge/docker-compose.yml`,
and `docker/docker-compose.yml` uses the `json-file` driver with `max-size`
`10m` and `max-file` `5` (50MB per container). The edge service is already
at that same 10m×5; this logging change does not raise it further. Compose
applies the driver when the container is created. A container created
before that block was added keeps the daemon default until it is recreated.
That recreate is only for the json-file driver. The access log does not
need it, and recreating the edge container does not delete `/data/logs`,
because that directory is on the `caddy_data` volume. After a recreate,
confirm the driver:

```bash
docker inspect <container> --format '{{json .HostConfig.LogConfig}}'
```

Staging verification of that driver is for 守夜人. A merged commit does not
recreate containers that are already running.
