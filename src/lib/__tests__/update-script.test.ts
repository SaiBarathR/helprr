import { spawnSync } from 'child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = process.cwd();
const fixtureRoots: string[] = [];

function createFixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'helprr-update-'));
  fixtureRoots.push(root);
  mkdirSync(path.join(root, 'scripts'));
  for (const script of ['backup.sh', 'update.sh']) {
    copyFileSync(path.join(repoRoot, 'scripts', script), path.join(root, 'scripts', script));
    chmodSync(path.join(root, 'scripts', script), 0o755);
  }
  writeFileSync(path.join(root, 'docker-compose.yml'), 'services: {}\n');
  writeFileSync(path.join(root, '.env'), 'HELPRR_VERSION=1.6.3\n');

  const fakeBin = path.join(root, 'fake-bin');
  mkdirSync(fakeBin);
  // Health answers come from FAKE_HEALTH, one word per poll ("status" or
  // "restarts:status"); the last repeats.
  writeFileSync(
    path.join(fakeBin, 'docker'),
    `#!/bin/sh
{ printf '%s' "$*" | tr '\\n' ' '; printf '\\n'; } >> "$DOCKER_LOG"
case " $* " in
  *" pg_dump "*)
    [ "\${FAKE_DUMP_FAILURE:-}" != 1 ] || exit 41
    printf 'PGDMP'
    ;;
  *" pg_restore --list "*) cat >/dev/null ;;
  *" psql "*) printf '1\\n' ;;
  *" config --services "*) printf 'helprr\\nhelprr-db\\n%s\\n' "\${FAKE_SERVICES:-}" ;;
  *" pull helprr-twitch-worker "*) [ "\${FAKE_WORKER_FAILURE:-}" != 1 ] || exit 45 ;;
  *" up -d --no-build --no-deps helprr-twitch-worker "*) ;;
  *" pull helprr "*)
    realpath . > "$DOCKER_LOG.cwd"
    [ "\${FAKE_PULL_FAILURE:-}" != 1 ] || exit 44
    ;;
  *" up -d --no-build --no-deps helprr "*) ;;
  *" run --rm --no-deps helprr-init "*) [ "\${FAKE_INIT_FAILURE:-}" != 1 ] || exit 46 ;;
  *" run --rm --no-deps -T --entrypoint tar helprr-init "*) tar -cf - -C "\$(dirname "\$DOCKER_LOG")" docker-compose.yml ;;
  *" ps -q helprr "*) printf 'cid123\\n' ;;
  " inspect -f {{.RestartCount}} cid123 ") printf '0\\n' ;;
  " inspect -f {{.Config.Image}} cid123 ") printf 'ghcr.io/saibarathr/helprr:1.2.3\\n' ;;
  " inspect -f "*)
    # One more character per poll. Rewriting a counter instead makes ext4 flush it each time,
    # which on a busy disk takes the 60 polls of a timeout past the test's limit.
    printf x >> "$POLLS"
    read -r polls < "$POLLS" || :
    set -- \${FAKE_HEALTH:-healthy}
    while [ "\${#polls}" -gt 1 ] && [ "$#" -gt 1 ]; do polls=\${polls#x}; shift; done
    case $1 in *:*) printf '%s %s\\n' "\${1%%:*}" "\${1#*:}" ;; *) printf '0 %s\\n' "$1" ;; esac
    ;;
  *" exec -T helprr wget -qO- http://127.0.0.1:3050/api/ready "*)
    [ "\${FAKE_READY_FAILURE:-}" != 1 ] || exit 8
    printf '{"status":"ready"}'
    ;;
  *) exit 43 ;;
esac
`,
  );
  writeFileSync(path.join(fakeBin, 'date'), '#!/bin/sh\nprintf "%s\\n" 20260714-120000\n');
  writeFileSync(path.join(fakeBin, 'sleep'), '#!/bin/sh\nprintf "sleep %s\\n" "$1" >> "$DOCKER_LOG"\n');
  for (const name of ['docker', 'date', 'sleep']) chmodSync(path.join(fakeBin, name), 0o755);
  return root;
}

function runUpdate(root: string, args: string[] = [], extraEnv: Partial<NodeJS.ProcessEnv> = {}) {
  const result = spawnSync('/bin/sh', [path.join(root, 'scripts/update.sh'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      ...extraEnv,
      PATH: `${path.join(root, 'fake-bin')}:${process.env.PATH ?? ''}`,
      DOCKER_LOG: path.join(root, 'docker.log'),
      POLLS: path.join(root, 'polls'),
    },
  });
  const log = existsSync(path.join(root, 'docker.log')) ? readFileSync(path.join(root, 'docker.log'), 'utf8') : '';
  return { ...result, log };
}

afterEach(() => {
  for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('update.sh', () => {
  it('backs up, then pulls and restarts only the app container and waits until ready', () => {
    const root = createFixture();
    const result = runUpdate(root, [], { FAKE_HEALTH: 'starting starting healthy' });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Created and validated PostgreSQL backup: ${path.join(root, 'backups/stable/helprr-pre-upgrade-20260714-120000.dump')}`);
    expect(result.stdout).toContain('Helprr is healthy and ready: {"status":"ready"}');
    // A version left pinned in .env keeps the old release, so the image is named.
    expect(result.stdout).toContain('It runs ghcr.io/saibarathr/helprr:1.2.3 (HELPRR_VERSION in .env');
    const steps = result.log.split('\n').filter(Boolean).map((line) => {
      if (line.includes('pg_dump')) return 'dump';
      if (line.includes('pg_restore --list')) return 'validate';
      if (line.includes(' psql ')) return 'record';
      if (line.includes(' pull helprr')) return 'pull';
      if (line.includes(' up -d --no-build --no-deps helprr')) return 'up';
      if (line.includes(' ps -q helprr')) return 'ps';
      if (line.startsWith('inspect ')) return 'inspect';
      if (line.startsWith('sleep ')) return 'sleep';
      if (line.includes('/api/ready')) return 'ready';
      if (line.includes('config --services')) return 'services';
      return line;
    });
    // backup.sh asks for the services (to save generated secrets) and records the backup
    // time; update.sh asks for the services before and after the app.
    expect(steps).toEqual(['dump', 'validate', 'services', 'record', 'pull', 'services', 'up', 'ps', 'inspect', 'inspect', 'sleep', 'inspect', 'sleep', 'inspect', 'ready', 'inspect', 'services']);
    // Plain `docker compose` in the install directory, so overrides apply as they do by hand.
    expect(result.log).toMatch(/^compose pull helprr$/m);
    expect(result.log).toMatch(/^compose up -d --no-build --no-deps helprr$/m);
    expect(readFileSync(path.join(root, 'docker.log.cwd'), 'utf8').trim()).toBe(realpathSync(root));
  });

  it('refreshes the generated secrets before the app, when the Compose file has helprr-init', () => {
    const result = runUpdate(createFixture(), [], { FAKE_SERVICES: 'helprr-init' });
    expect(result.status).toBe(0);
    const lines = result.log.split('\n');
    expect(lines.indexOf('compose run --rm --no-deps helprr-init')).toBeGreaterThan(-1);
    expect(lines.indexOf('compose run --rm --no-deps helprr-init')).toBeLessThan(lines.indexOf('compose up -d --no-build --no-deps helprr'));
  });

  it('leaves the running app alone when preparing the secrets fails', () => {
    const result = runUpdate(createFixture(), [], { FAKE_SERVICES: 'helprr-init', FAKE_INIT_FAILURE: '1' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Preparing the secrets failed (see the message above); the running container was not changed.');
    expect(result.log).not.toContain('up -d --no-build --no-deps helprr');
  });

  it('leaves the worker alone without a profile for it', () => {
    const result = runUpdate(createFixture());

    expect(result.status).toBe(0);
    expect(result.log).not.toContain('helprr-twitch-worker');
  });

  it('updates the worker after the app is ready, with a profile for it on', () => {
    const result = runUpdate(createFixture(), [], { FAKE_SERVICES: 'helprr-twitch-worker' });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Worker updated.');
    const lines = result.log.split('\n');
    const ready = lines.findIndex((line) => line.includes('/api/ready'));
    expect(lines.indexOf('compose pull helprr-twitch-worker')).toBeGreaterThan(ready);
    expect(lines).toContain('compose up -d --no-build --no-deps helprr-twitch-worker');
  });

  it('says the app is fine when only the worker fails to update', () => {
    const result = runUpdate(createFixture(), [], { FAKE_SERVICES: 'helprr-twitch-worker', FAKE_WORKER_FAILURE: '1' });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Helprr is healthy and ready');
    expect(result.stderr).toContain('the app is updated and the old worker is still running');
  });

  it('pulls and restarts nothing when the backup fails', () => {
    const root = createFixture();
    const result = runUpdate(root, [], { FAKE_DUMP_FAILURE: '1' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('The backup failed; nothing was pulled or restarted.');
    expect(result.log).not.toContain('pull helprr');
    expect(result.log).not.toContain('up -d');
  });

  it('leaves the running container alone when the pull fails', () => {
    const root = createFixture();
    const result = runUpdate(root, [], { FAKE_PULL_FAILURE: '1' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Pulling the Helprr image failed');
    expect(result.log).not.toContain('up -d');
  });

  it('keeps waiting through "unhealthy", which a long migration can show', () => {
    const root = createFixture();
    const result = runUpdate(root, [], { FAKE_HEALTH: 'starting unhealthy unhealthy healthy' });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Helprr is healthy and ready');
  });

  it('names the last health when it gives up', () => {
    const root = createFixture();
    const result = runUpdate(root, [], { FAKE_HEALTH: 'starting unhealthy' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('did not become healthy within 5 minutes (last health: unhealthy)');
    expect(result.log).not.toContain('/api/ready');
  });

  it('fails as soon as the new container restarts', () => {
    const root = createFixture();
    const result = runUpdate(root, [], { FAKE_HEALTH: 'starting 1:starting' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Helprr restarted after the update.');
    expect(result.log.match(/^sleep 5$/gm)).toHaveLength(1);
  });

  it('gives up after five minutes without a healthy container', () => {
    const root = createFixture();
    const result = runUpdate(root, [], { FAKE_HEALTH: 'starting' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('did not become healthy within 5 minutes');
    expect(result.log.match(/^sleep 5$/gm)).toHaveLength(60);
  });

  it('fails when the healthy container does not report ready', () => {
    const root = createFixture();
    const result = runUpdate(root, [], { FAKE_READY_FAILURE: '1' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('/api/ready did not report ready');
  });

  it('passes --keep to the backup and stops on an invalid value', () => {
    const root = createFixture();
    const directory = path.join(root, 'backups/stable');
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'helprr-pre-upgrade-20260701-000000.dump'), 'OLD');

    expect(runUpdate(root, ['--keep', '1']).status).toBe(0);
    expect(readdirSync(directory)).toEqual(['helprr-pre-upgrade-20260714-120000.dump']);

    const invalid = createFixture();
    const result = runUpdate(invalid, ['--keep', 'all']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--keep must be a whole number');
    expect(result.log).toBe('');
  });
});
