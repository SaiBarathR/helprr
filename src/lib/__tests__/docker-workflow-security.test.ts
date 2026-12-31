import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Docker publish security gate', () => {
  const workflow = readFileSync(
    path.join(process.cwd(), '.github/workflows/docker-publish.yml'),
    'utf8',
  );

  it('scans each platform digest before it can reach the manifest job', () => {
    const build = workflow.indexOf('- name: Build and push by digest');
    const scan = workflow.indexOf('- name: Scan image for fixable high/critical vulnerabilities');
    const exportDigest = workflow.indexOf('- name: Export digest');

    expect(build).toBeGreaterThan(-1);
    expect(scan).toBeGreaterThan(build);
    expect(exportDigest).toBeGreaterThan(scan);
    expect(workflow).toContain('image-ref: ${{ env.IMAGE }}@${{ steps.build.outputs.digest }}');
    expect(workflow).toContain('TRIVY_PLATFORM: ${{ matrix.platform }}');
  });

  it('pins a safe Trivy action and fails on fixable high/critical OS or library findings', () => {
    expect(workflow).toContain(
      'aquasecurity/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25 # v0.36.0',
    );
    expect(workflow).toContain('version: v0.70.0');
    expect(workflow).toContain('scanners: vuln');
    expect(workflow).toContain('vuln-type: os,library');
    expect(workflow).toContain('severity: HIGH,CRITICAL');
    expect(workflow).toContain('ignore-unfixed: true');
    expect(workflow).toContain("exit-code: '1'");
    expect(workflow).toContain("TRIVY_EXIT_ON_EOL: '1'");

    const scanBlock = workflow.slice(
      workflow.indexOf('- name: Scan image for fixable high/critical vulnerabilities'),
      workflow.indexOf('- name: Export digest'),
    );
    expect(scanBlock).not.toContain('continue-on-error');
  });

  it('accepts a scan finding only through .trivyignore, and every entry expires', () => {
    expect(workflow).toContain('trivyignores: .trivyignore');
    const ci = readFileSync(path.join(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
    expect(ci.match(/trivyignores: \.trivyignore/g)).toHaveLength(2);

    const entries = readFileSync(path.join(process.cwd(), '.trivyignore'), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    for (const entry of entries) {
      expect(entry).toMatch(/^CVE-\d{4}-\d+ exp:\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('keeps package managers out of the final runtime image', () => {
    const dockerfile = readFileSync(path.join(process.cwd(), 'Dockerfile'), 'utf8');
    const entrypoint = readFileSync(path.join(process.cwd(), 'docker-entrypoint.sh'), 'utf8');

    expect(dockerfile).toContain('rm -rf /usr/local/lib/node_modules/npm');
    expect(dockerfile).toContain('/usr/local/lib/node_modules/corepack');
    expect(entrypoint).toContain('./node_modules/.bin/prisma migrate deploy');
    expect(entrypoint).not.toContain('npx prisma migrate deploy');
  });
});

describe('Docker promote security gate', () => {
  const read = (name: string) => readFileSync(path.join(process.cwd(), '.github/workflows', name), 'utf8');
  const promote = read('docker-promote.yml');
  const scanJob = promote.slice(promote.indexOf('\n  scan:'), promote.indexOf('\n  promote:'));

  // The scan step up to the next step or job, without the image it scans.
  const scanStep = (workflow: string) => {
    const step = workflow.slice(workflow.indexOf('- name: Scan image for fixable high/critical vulnerabilities'));
    return step
      .slice(0, step.search(/\n\s*\n/))
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => !line.startsWith('image-ref:'));
  };

  it('moves no alias until the scan job has passed', () => {
    expect(promote).toMatch(/\n  promote:\n    needs: scan\n/);
    expect(promote.slice(promote.indexOf('\n  promote:'))).not.toMatch(/\n    if:/);
    expect(scanJob).not.toMatch(/continue-on-error|\bif:/);
  });

  it('scans the digests it promotes, both images on both platforms', () => {
    expect(scanJob).toContain('image: [helprr, helprr-twitch-worker]');
    expect(scanJob).toContain('platform: [linux/amd64, linux/arm64]');
    expect(scanJob).toContain(
      "image-ref: ghcr.io/saibarathr/${{ matrix.image }}@${{ matrix.image == 'helprr' && inputs.source_digest || inputs.worker_digest }}",
    );
  });

  it('uses the same gate settings as the publish workflow', () => {
    const settings = scanStep(promote);
    expect(settings).toContain("exit-code: '1'");
    expect(settings).toEqual(scanStep(read('docker-publish.yml')));
  });
});

describe('PR CI gates', () => {
  const ci = readFileSync(path.join(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
  const imageScan = ci.slice(ci.indexOf('\n  image-scan:'));

  it('checks the whole change for whitespace errors and conflict markers', () => {
    expect(ci).toContain('fetch-depth: 2');
    expect(ci).toContain('run: git diff --check HEAD^1 HEAD');
  });

  // They skip themselves without a database or Redis, so one left out passes unseen.
  it('runs every integration test', () => {
    const files = readdirSync(path.join(process.cwd(), 'src'), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.integration.test.ts'))
      .map((file) => `src/${file.replaceAll(path.sep, '/')}`);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => !ci.includes(file))).toEqual([]);
  });

  // Listed is not enough: with a misspelled variable the test would still skip itself.
  it('fails an integration step in which a test was skipped', () => {
    const steps = ci.split(/^ {6}- /m).filter((step) => step.includes('.integration.test.ts'));
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.filter((step) => !step.includes("FAIL_ON_SKIPPED_TESTS: '1'"))).toEqual([]);
  });

  it('audits production dependencies', () => {
    expect(ci).toContain('run: npm audit --omit=dev --audit-level=high');
  });

  it('starts the built image with the stable Compose file until it is healthy and ready', () => {
    const build = imageScan.indexOf('- name: Build image (amd64, not pushed)');
    const smoke = imageScan.indexOf('- name: Smoke-test the image with the stable Compose file');
    const scan = imageScan.indexOf('- name: Scan image for fixable high/critical vulnerabilities');
    const step = imageScan.slice(smoke, scan);

    expect(smoke).toBeGreaterThan(build);
    expect(scan).toBeGreaterThan(smoke);
    expect(step).toContain('docker tag helprr-pr-scan:local ghcr.io/saibarathr/helprr:ci-smoke');
    expect(step).toContain('HELPRR_VERSION=ci-smoke docker compose --env-file .env -f docker-compose.yml up -d');
    expect(step).toContain('for path in /api/health /api/ready; do');
    expect(step).toContain("--max-time 5 \"http://127.0.0.1:3050$path\")\" = 200 ]");
    expect(step).toContain('exit 1');
  });

  it('validates both Compose scopes, then builds and scans the final image', () => {
    const compose = imageScan.indexOf('- name: Validate Compose files');
    const build = imageScan.indexOf('- name: Build image (amd64, not pushed)');
    const scan = imageScan.indexOf('- name: Scan image for fixable high/critical vulnerabilities');

    expect(imageScan).toContain("if: github.event_name == 'pull_request'");
    expect(compose).toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(compose);
    expect(scan).toBeGreaterThan(build);
    expect(imageScan).toContain('docker compose --env-file .env -f docker-compose.yml config --quiet');
    expect(imageScan).toContain('docker compose --env-file .env.dev -f docker-compose.dev.yml config --quiet');
    expect(imageScan.slice(build, scan)).toContain('load: true');
    expect(imageScan).not.toContain('continue-on-error');
  });
});

describe('GitHub Actions pins', () => {
  it('pins every action to a full commit SHA with its version', () => {
    const dir = path.join(process.cwd(), '.github/workflows');
    for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
      const uses = readFileSync(path.join(dir, file), 'utf8')
        .split('\n')
        .filter((line) => /^\s*(- )?uses:/.test(line));
      for (const line of uses) {
        expect(line, `${file}: ${line.trim()}`).toMatch(/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
      }
    }
  });
});
