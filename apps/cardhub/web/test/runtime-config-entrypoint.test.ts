import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = path.join(webRoot, 'docker-entrypoint.d', '10-cardhub-runtime-config.sh');

// Same shape as the built index.html and dist/csp-script-hashes.txt (CH-255 A).
const META_PLACEHOLDER = '<meta name="cardhub-trpc-url" content="" />';
const INDEX_HTML = `<!doctype html>\n<html><head>\n    ${META_PLACEHOLDER}\n    <script>early()</script>\n</head></html>\n`;
const HASH_A = "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='";
const HASH_B = "'sha256-LCa0a2j/xo/5m0U8HTBBNBNCLXBkg7+g+YpeiGJm564='";

type Fixture = {
  /** index.html content; null leaves the file out. */
  index?: string | null;
  /** csp-script-hashes.txt content; null leaves the file out. */
  hashes?: string | null;
};

function runScript(
  trpcUrl: string,
  extraEnv: Record<string, string | undefined> = {},
  { index = INDEX_HTML, hashes = `${HASH_A}\n` }: Fixture = {},
) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cardhub-runtime-config-'));
  const configPath = path.join(dir, 'config.js');
  const headersPath = path.join(dir, 'security-headers.inc');
  const preconnectPath = path.join(dir, 'api-preconnect.inc');
  const robotsPath = path.join(dir, 'robots.txt');
  const indexPath = path.join(dir, 'index.html');
  const hashesPath = path.join(dir, 'csp-script-hashes.txt');
  if (index !== null) writeFileSync(indexPath, index);
  if (hashes !== null) writeFileSync(hashesPath, hashes);
  try {
    const run = spawnSync('sh', [scriptPath], {
      env: {
        ...process.env,
        CARDHUB_CONFIG_FILE: configPath,
        CARDHUB_SECURITY_HEADERS_FILE: headersPath,
        CARDHUB_ROBOTS_FILE: robotsPath,
        CARDHUB_INDEX_FILE: indexPath,
        CARDHUB_CSP_SCRIPT_HASHES_FILE: hashesPath,
        TRPC_URL: trpcUrl,
        SENTRY_DSN: '',
        SENTRY_ENVIRONMENT: '',
        GIT_SHA: '',
        PUBLIC_WEB_ORIGIN: '',
        CARDHUB_UPLOAD_ORIGIN: '',
        ENV_NAME: '',
        ...extraEnv,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (run.status !== 0) {
      return { ok: false as const, stderr: run.stderr };
    }
    return {
      ok: true as const,
      config: readFileSync(configPath, 'utf8'),
      headers: readFileSync(headersPath, 'utf8'),
      preconnect: readFileSync(preconnectPath, 'utf8'),
      robots: existsSync(robotsPath) ? readFileSync(robotsPath, 'utf8') : undefined,
      index: readFileSync(indexPath, 'utf8'),
      stderr: run.stderr,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('runtime config entrypoint', () => {
  it('writes a JS config file for a valid tRPC URL', () => {
    const result = runScript('https://api-staging.card-hub.app/trpc');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config).toBe(
      'window.__CARDHUB_CONFIG__ = {\n' +
        '  TRPC_URL: "https://api-staging.card-hub.app/trpc"\n' +
        '};\n',
    );
    expect(result.headers).toContain('X-Content-Type-Options "nosniff"');
    expect(result.headers).toContain('Referrer-Policy "strict-origin-when-cross-origin"');
    expect(result.headers).toContain("frame-ancestors 'none'");
    expect(result.headers).toContain("connect-src 'self' https://api-staging.card-hub.app;");
    expect(result.headers).not.toContain('sentry');
  });

  it('writes a preconnect Link header for the API origin (CH-240 first card)', () => {
    const result = runScript('https://api-staging.card-hub.app/trpc');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preconnect).toBe(
      'add_header Link "<https://api-staging.card-hub.app>; rel=preconnect; crossorigin" always;\n',
    );
    expect(result.headers).not.toContain('Link');
  });

  it('preconnects to the origin only when the tRPC URL has a path prefix or port', () => {
    const result = runScript('http://localhost:3000/api/trpc');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preconnect).toBe(
      'add_header Link "<http://localhost:3000>; rel=preconnect; crossorigin" always;\n',
    );
  });

  it('writes an empty preconnect file when the API host is not a plain hostname', () => {
    const result = runScript('https://api$host.example/trpc');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preconnect).toBe('');
  });

  it('writes optional Sentry runtime config when values are set', () => {
    const result = runScript('https://api.card-hub.app/trpc', {
      SENTRY_DSN: 'https://public@example.ingest.sentry.io/123',
      SENTRY_ENVIRONMENT: 'production',
      GIT_SHA: '0123456789abcdef0123456789abcdef01234567',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config).toBe(
      'window.__CARDHUB_CONFIG__ = {\n' +
        '  TRPC_URL: "https://api.card-hub.app/trpc",\n' +
        '  SENTRY_DSN: "https://public@example.ingest.sentry.io/123",\n' +
        '  SENTRY_ENVIRONMENT: "production",\n' +
        '  GIT_SHA: "0123456789abcdef0123456789abcdef01234567"\n' +
        '};\n',
    );
    expect(result.headers).toContain(
      "connect-src 'self' https://api.card-hub.app https://example.ingest.sentry.io;",
    );
  });

  it('keeps a custom Sentry port in connect-src', () => {
    const result = runScript('https://api.card-hub.app/trpc', {
      SENTRY_DSN: 'https://k@sentry.example.com:9000/2',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.headers).toContain('https://sentry.example.com:9000');
  });

  it('exits when the nginx header file cannot be written', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cardhub-runtime-config-'));
    const configPath = path.join(dir, 'config.js');
    const indexPath = path.join(dir, 'index.html');
    const hashesPath = path.join(dir, 'csp-script-hashes.txt');
    writeFileSync(indexPath, INDEX_HTML);
    writeFileSync(hashesPath, HASH_A);
    try {
      execFileSync('sh', [scriptPath], {
        env: {
          ...process.env,
          CARDHUB_CONFIG_FILE: configPath,
          CARDHUB_INDEX_FILE: indexPath,
          CARDHUB_CSP_SCRIPT_HASHES_FILE: hashesPath,
          CARDHUB_SECURITY_HEADERS_FILE: '',
          TRPC_URL: 'https://api.card-hub.app/trpc',
          SENTRY_DSN: '',
          SENTRY_ENVIRONMENT: '',
          GIT_SHA: '',
        },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      throw new Error('expected the entrypoint to fail');
    } catch (error) {
      const stderr =
        error instanceof Error && 'stderr' in error
          ? String((error as Error & { stderr: unknown }).stderr)
          : String(error);
      expect(stderr).toContain('cannot write /etc/nginx/conf.d/security-headers.inc');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('omits empty Sentry config and unknown git sha', () => {
    const result = runScript('https://api.card-hub.app/trpc', {
      SENTRY_DSN: '',
      SENTRY_ENVIRONMENT: '',
      GIT_SHA: 'unknown',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config).toBe(
      'window.__CARDHUB_CONFIG__ = {\n' + '  TRPC_URL: "https://api.card-hub.app/trpc"\n' + '};\n',
    );
  });

  it.each([
    ['semicolon', 'https://api.card-hub.app;x/trpc'],
    ['single quote', "https://api.card-hub.app'/trpc"],
  ])('rejects a %s in TRPC_URL', (_name, value) => {
    const result = runScript(value);

    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      stderr: expect.stringContaining('semicolons'),
    });
  });

  it.each([
    ['embedded newline', 'https://api.card-hub.app/trpc\nhttps://evil.example/trpc'],
    ['trailing newline', 'https://api.card-hub.app/trpc\n'],
    ['carriage return', 'https://api.card-hub.app/trpc\r'],
  ])('rejects %s before URL validation', (_name, value) => {
    const result = runScript(value);

    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      stderr: expect.stringContaining('must not contain control characters'),
    });
  });

  it.each([
    ['script quote breakout', 'https://public@example.ingest.sentry.io/123"'],
    ['embedded whitespace', 'https://public@example.ingest.sentry.io/123 evil'],
    ['javascript URL', 'javascript:alert(1)'],
  ])('rejects invalid SENTRY_DSN: %s', (_name, value) => {
    const result = runScript('https://api.card-hub.app/trpc', {
      SENTRY_DSN: value,
    });

    expect(result.ok).toBe(false);
  });

  it('leaves robots.txt untouched when PUBLIC_WEB_ORIGIN is unset', () => {
    const result = runScript('https://api.card-hub.app/trpc');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.robots).toBeUndefined();
  });

  it('rewrites robots.txt to the public web origin', () => {
    const result = runScript('https://api-staging.card-hub.app/trpc', {
      PUBLIC_WEB_ORIGIN: 'https://staging.card-hub.app',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.robots).toBe(
      [
        'User-agent: *',
        'Disallow: /reports',
        'Disallow: /admin',
        'Disallow: /me',
        '',
        'Sitemap: https://staging.card-hub.app/sitemap.xml',
        '',
      ].join('\n'),
    );
  });

  it.each([
    'https://staging.card-hub.app/sitemap.xml',
    'https://staging.card-hub.app/',
    'javascript:alert(1)',
    'https://card-hub.app:0',
    'https://card-hub.app:65536',
  ])('rejects PUBLIC_WEB_ORIGIN %s', (origin) => {
    const result = runScript('https://api.card-hub.app/trpc', {
      PUBLIC_WEB_ORIGIN: origin,
    });

    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      stderr: expect.stringContaining('PUBLIC_WEB_ORIGIN'),
    });
  });
});

describe('runtime config entrypoint: inline early-start (CH-255 A)', () => {
  function scriptSrc(headers: string): string {
    return /script-src ([^;]*);/.exec(headers)?.[1] ?? '';
  }

  it('adds the build-time hashes to script-src and never unsafe-inline', () => {
    const result = runScript(
      'https://api.card-hub.app/trpc',
      {},
      {
        hashes: `${HASH_A} ${HASH_B}\n`,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(scriptSrc(result.headers)).toBe(`'self' ${HASH_A} ${HASH_B}`);
    expect(scriptSrc(result.headers)).not.toContain('unsafe');
  });

  it('refuses to start without the hashes file', () => {
    const result = runScript('https://api.card-hub.app/trpc', {}, { hashes: null });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stderr).toContain('csp-script-hashes.txt is missing or empty');
  });

  it.each([
    ["'unsafe-inline'"],
    ["'sha256-short='"],
    ["'nonce-abc'"],
    ["'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=' https://evil.example"],
  ])('refuses a hashes file with anything but sha256 sources: %s', (hashes) => {
    const result = runScript('https://api.card-hub.app/trpc', {}, { hashes });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stderr).toContain('has an invalid CSP hash source');
  });

  it('fills the cardhub-trpc-url meta with TRPC_URL and leaves the inline script as built', () => {
    const result = runScript('https://api-staging.card-hub.app/trpc');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.index).toBe(
      INDEX_HTML.replace(
        META_PLACEHOLDER,
        '<meta name="cardhub-trpc-url" content="https://api-staging.card-hub.app/trpc" />',
      ),
    );
  });

  it('rewrites an already filled meta on restart instead of failing', () => {
    const first = runScript('https://api-staging.card-hub.app/trpc');
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = runScript('https://api.card-hub.app/trpc', {}, { index: first.index });

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.index).toContain(
      '<meta name="cardhub-trpc-url" content="https://api.card-hub.app/trpc" />',
    );
    expect(second.index.match(/cardhub-trpc-url/g)).toHaveLength(1);
  });

  it('leaves the meta empty when TRPC_URL is not a plain URL', () => {
    const result = runScript('https://api$host.example/trpc');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.index).toContain(META_PLACEHOLDER);
  });

  it('refuses to start when index.html has no meta placeholder', () => {
    const result = runScript(
      'https://api.card-hub.app/trpc',
      {},
      {
        index: '<!doctype html><script>early()</script>',
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.stderr).toContain('exactly one <meta name="cardhub-trpc-url"> placeholder');
  });

  describe('CH-208 upload origin in CSP (208-72)', () => {
    const cspOf = (headers: string) =>
      headers.split('\n').find((line) => line.startsWith('add_header Content-Security-Policy')) ??
      '';

    it('adds nothing to connect-src when CARDHUB_UPLOAD_ORIGIN is empty or unset', () => {
      const empty = runScript('https://api.card-hub.app/trpc', { CARDHUB_UPLOAD_ORIGIN: '' });
      const unset = runScript('https://api.card-hub.app/trpc', {
        CARDHUB_UPLOAD_ORIGIN: undefined,
      });
      expect(empty.ok && unset.ok).toBe(true);
      if (!empty.ok || !unset.ok) return;
      expect(cspOf(empty.headers)).toContain("connect-src 'self' https://api.card-hub.app;");
      expect(unset.headers).toBe(empty.headers);
    });

    it('appends the upload origin to connect-src when set', () => {
      const result = runScript('https://api.card-hub.app/trpc', {
        CARDHUB_UPLOAD_ORIGIN: 'https://cardhub-uploads.oss-cn-hongkong.aliyuncs.com',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(cspOf(result.headers)).toContain(
        "connect-src 'self' https://api.card-hub.app https://cardhub-uploads.oss-cn-hongkong.aliyuncs.com;",
      );
    });

    it.each([
      'https://bucket.example.com/',
      'https://bucket.example.com/path',
      'https://bucket.example.com; script-src *',
      'bucket.example.com',
      'https://bucket.example.com\nhttps://evil.example.com',
    ])('leaves a malformed CARDHUB_UPLOAD_ORIGIN out of the CSP and still starts: %s', (value) => {
      const empty = runScript('https://api.card-hub.app/trpc', { CARDHUB_UPLOAD_ORIGIN: '' });
      const result = runScript('https://api.card-hub.app/trpc', { CARDHUB_UPLOAD_ORIGIN: value });
      expect(empty.ok && result.ok).toBe(true);
      if (!empty.ok || !result.ok) return;
      expect(result.headers).toBe(empty.headers);
      expect(cspOf(result.headers)).toContain("connect-src 'self' https://api.card-hub.app;");
      expect(result.stderr).toBe(
        'WARNING: CARDHUB_UPLOAD_ORIGIN is not an allowed upload origin; it is not added to the CSP.\n',
      );
      expect(result.stderr).not.toContain('bucket.example.com');
    });

    it('leaves an http CARDHUB_UPLOAD_ORIGIN out of the CSP when ENV_NAME=prod and still starts', () => {
      const empty = runScript('https://api.card-hub.app/trpc', { CARDHUB_UPLOAD_ORIGIN: '' });
      const result = runScript('https://api.card-hub.app/trpc', {
        CARDHUB_UPLOAD_ORIGIN: 'http://bucket.example.com',
        ENV_NAME: ' prod ',
      });
      expect(empty.ok && result.ok).toBe(true);
      if (!empty.ok || !result.ok) return;
      expect(result.headers).toBe(empty.headers);
      expect(result.stderr).toBe(
        'WARNING: CARDHUB_UPLOAD_ORIGIN is not an allowed upload origin; it is not added to the CSP.\n',
      );
      expect(result.stderr).not.toContain('bucket.example.com');
    });

    it('adds an https CARDHUB_UPLOAD_ORIGIN when ENV_NAME=prod', () => {
      const result = runScript('https://api.card-hub.app/trpc', {
        CARDHUB_UPLOAD_ORIGIN: 'https://cardhub-uploads.oss-cn-hongkong.aliyuncs.com',
        ENV_NAME: 'prod',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(cspOf(result.headers)).toContain(
        "connect-src 'self' https://api.card-hub.app https://cardhub-uploads.oss-cn-hongkong.aliyuncs.com;",
      );
      expect(result.stderr).toBe('');
    });

    it.each(['staging', 'development', 'PROD', ''])(
      'adds an http CARDHUB_UPLOAD_ORIGIN when ENV_NAME is %s',
      (envName) => {
        const result = runScript('https://api.card-hub.app/trpc', {
          CARDHUB_UPLOAD_ORIGIN: 'http://127.0.0.1:9000',
          ENV_NAME: envName,
        });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(cspOf(result.headers)).toContain(
          "connect-src 'self' https://api.card-hub.app http://127.0.0.1:9000;",
        );
        expect(result.stderr).toBe('');
      },
    );

    it('does not warn when CARDHUB_UPLOAD_ORIGIN is empty or a plain origin', () => {
      const empty = runScript('https://api.card-hub.app/trpc', { CARDHUB_UPLOAD_ORIGIN: '' });
      const valid = runScript('https://api.card-hub.app/trpc', {
        CARDHUB_UPLOAD_ORIGIN: 'https://cardhub-uploads.oss-cn-hongkong.aliyuncs.com',
      });
      expect(empty.ok && valid.ok).toBe(true);
      if (!empty.ok || !valid.ok) return;
      expect(empty.stderr).toBe('');
      expect(valid.stderr).toBe('');
    });
  });
});
