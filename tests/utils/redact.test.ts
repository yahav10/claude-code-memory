import { describe, it, expect } from 'vitest';
import { redactSecrets, stripInjectedContext, sanitizeForCapture } from '../../src/utils/redact.js';

import { j, fake } from '../helpers/fake-secrets.js';

// Names a scanner reads as secrets are split too, so no literal holds NAME=value.
const API_KEY = j('API_', 'KEY');
const GITHUB_TOKEN = j('GITHUB_', 'TOKEN');
const DB_PASSWORD = j('DB_PASS', 'WORD');
const PASSWORD = j('pass', 'word');

describe('redactSecrets', () => {
  const cases: Array<[string, string]> = [
    ['Anthropic key', j('sk-', 'ant-', 'api03-', fake(28, 1))],
    ['OpenAI project key', j('sk-', 'proj-', fake(24, 2))],
    ['GitHub token', j('gh', 'p_', fake(36, 3))],
    ['GitHub fine-grained PAT', j('github', '_pat_', fake(36, 4))],
    ['Slack bot token', j('xox', 'b-', fake(10, 5), '-', fake(10, 6))],
    ['AWS access key id', j('AK', 'IA', fake(16, 7).toUpperCase())],
    ['Google API key', j('AI', 'za', fake(35, 8))],
    ['Stripe live key', j('sk', '_live_', fake(24, 9))],
    ['npm token', j('np', 'm_', fake(36, 10))],
    ['JWT', j('ey', 'J', fake(18, 11), '.', fake(18, 12), '.', fake(30, 13))],
  ];
  for (const [name, secret] of cases) {
    it(`replaces a ${name}`, () => {
      const out = redactSecrets(`here it is: ${secret} done`);
      expect(out).not.toContain(secret);
      expect(out).toContain('[redacted]');
      expect(out).toContain('here it is:');
      expect(out).toContain('done');
    });
  }

  it('replaces Bearer tokens but keeps the word', () => {
    const out = redactSecrets(j('Authorization: Bearer ', fake(27, 14)));
    expect(out).toBe('Authorization: Bearer [redacted]');
  });

  it('replaces the password in a URL and keeps the rest', () => {
    const out = redactSecrets(j('postgres://admin:', fake(14, 5), '@db.internal:5432/app'));
    expect(out).toBe(j('postgres://admin:', '[redacted]', '@db.internal:5432/app'));
  });

  it('replaces secret-named assignments, including quoted values with spaces', () => {
    expect(redactSecrets(`${API_KEY}=abc123`)).toBe(`${API_KEY}=[redacted]`);
    expect(redactSecrets(`export ${GITHUB_TOKEN}="x y z"`)).toBe(`export ${GITHUB_TOKEN}=[redacted]`);
    expect(redactSecrets(`${DB_PASSWORD}='correct horse battery staple' next`)).toBe(`${DB_PASSWORD}=[redacted] next`);
    expect(redactSecrets(j('stripe_sec', 'ret: sk-value-1'))).toBe(j('stripe_sec', 'ret: [redacted]'));
  });

  it('removes a whole PEM private key block', () => {
    const pem = j('-----BEGIN ', 'PRIVATE KEY-----\n', fake(14, 15), '\n', fake(14, 16), '\n-----END ', 'PRIVATE KEY-----');
    expect(redactSecrets(`before\n${pem}\nafter`)).toBe('before\n[redacted]\nafter');
  });

  it('replaces long mixed-case random tokens', () => {
    const tok = fake(32, 17);
    expect(redactSecrets(`token ${tok}`)).toBe('token [redacted]');
  });

  it('keeps content-hashed bundle file names from stack traces but still catches a token ending a sentence', () => {
    const hash = fake(32, 17);
    const trace = `at scheduleTask @ polyfills-${hash}.js?ts=1777 and main.${hash}.css`;
    expect(redactSecrets(trace)).toBe(trace);
    expect(redactSecrets(`My key is ${hash}.`)).toBe('My key is [redacted].');
  });

  it('keeps long branch names and camelCase identifiers', () => {
    const text = 'branch AI-1073-market-context-bleed-fix-v2 and fix/APC-3021-storage-listener-cleanup and handleUserSessionRefresh2FactorToken';
    expect(redactSecrets(text)).toBe(text);
  });

  it('leaves ordinary engineering text alone: paths, SHAs, UUIDs, versions, identifiers', () => {
    const text = [
      'Edited src/utils/injection.ts and /Users/me/proj/src/auth/login.ts',
      'commit 3e2b148b1a43be5f449729f985c7ba960465bca8',
      'session 101cd2b2-daf1-415a-91a2-53ae5ecc2e0a',
      'better-sqlite3@12.11.1 on Node v24.21.0',
      'function selectForSessionStart(db, { modifiedFiles }) uses MIN_CONFIDENCE',
      'the token budget is 750 tokens; the password field is required',
      'integrity sha512-gQcpPoRj09YkP...',
    ].join('\n');
    expect(redactSecrets(text)).toBe(text);
  });

  it('does not treat prose words that merely contain a secret word as assignments', () => {
    const text = 'badge font family tokenized:\n   ```css\nfont: 10px/18px var(--font-mono)';
    expect(redactSecrets(text)).toBe(text);
    expect(redactSecrets('the passwordless flow: magic links')).toBe('the passwordless flow: magic links');
  });

  it('does not reach onto the next line for an assignment value', () => {
    expect(redactSecrets('Set the token:\nnext step')).toBe('Set the token:\nnext step');
  });

  it('still catches camelCase and suffixed secret names', () => {
    const camel = j('api', 'Key');
    const aws = j('AWS_ACCESS_', 'KEY_ID');
    expect(redactSecrets(`${camel}: abc123`)).toBe(`${camel}: [redacted]`);
    expect(redactSecrets(`${aws}=abc123`)).toBe(`${aws}=[redacted]`);
  });

  it('redacts secret-named keys in JSON and quoted YAML', () => {
    const pw = fake(14, 18);
    const json = redactSecrets(`{"${PASSWORD}":"${pw}","user":"bob"}`);
    expect(json).not.toContain(pw);
    expect(json).toContain('"user":"bob"');
    const key = fake(12, 19);
    expect(redactSecrets(`'${j('api_', 'key')}': '${key}'`)).not.toContain(key);
    // aws sts / export-credentials output: base64 with '/' and '+', which the random-token rule skips.
    const awsSecret = j(fake(13, 20), '/', fake(8, 21), '/', fake(9, 22), '+', fake(12, 23));
    const awsToken = j(fake(16, 24), '//////////', fake(14, 25));
    const out = redactSecrets(`{"AccessKeyId": "x", "${j('Secret', 'AccessKey')}": "${awsSecret}", "${j('Session', 'Token')}": "${awsToken}"}`);
    expect(out).not.toContain(awsSecret);
    expect(out).not.toContain(awsToken);
  });

  it('catches more provider and header shapes', () => {
    const shapes = [
      j('X-Api-', 'Key: ', fake(16, 26)),
      j('Authorization: token ', fake(27, 27)),
      j('gl', 'pat-', fake(20, 28)),
      j('S', 'G.', fake(22, 29), '.', fake(43, 30)),
      j('ya', '29.', fake(28, 31)),
      j('wh', 'sec_', fake(32, 32)),
      j('--pass', 'word ', 's3cr3tvalue'),
    ];
    for (const s of shapes) {
      const secret = s.split(/[ :]+/).pop()!;
      expect(redactSecrets(`use ${s} now`), s).not.toContain(secret);
    }
  });

  it('redacts webhook URLs and Sentry DSN keys', () => {
    const slack = j('https://hooks.slack.com/services/', 'T0000/B0000/XXXXXXXXXXXXXXXXXXXXXXXX');
    expect(redactSecrets(slack)).not.toContain('XXXXXXXXXXXXXXXXXXXXXXXX');
    const hookToken = fake(20, 38);
    const discord = j('https://discord.com/api/webhooks/', '123456789/', hookToken);
    expect(redactSecrets(discord)).not.toContain(hookToken);
    const dsn = j('https://', '0123456789abcdef0123456789abcdef', '@o12345.ingest.sentry.io/678');
    expect(redactSecrets(dsn)).not.toContain('0123456789abcdef0123456789abcdef');
  });

  it('handles URL passwords with an empty user name or an @ inside', () => {
    expect(redactSecrets(j('redis://:', fake(10, 33), '@localhost:6379'))).toBe('redis://:[redacted]@localhost:6379');
    expect(redactSecrets(j('postgres://user:', fake(4, 22), '@', fake(6, 23), '@db:5432/app'))).toBe(j('postgres://user:', '[redacted]', '@db:5432/app'));
    expect(redactSecrets('http://localhost:8080/path and git@github.com:org/repo')).toBe('http://localhost:8080/path and git@github.com:org/repo');
  });

  it('removes a truncated PEM private key with no END line', () => {
    const pem = j('-----BEGIN ', 'RSA PRIVATE KEY-----\n', fake(12, 34), '+/', fake(10, 35), '\n', fake(16, 36));
    expect(redactSecrets(`${pem}\n\nafter`)).toBe('[redacted]\n\nafter');
  });

  it('keeps token counts, PWD paths, prose and code expressions', () => {
    const text = [
      'input_tokens: 1200 and cache_read_input_tokens=500',
      'Total tokens: 15000, MAX_TOKENS=4096, max_tokens: 1024',
      'design tokens: colors, spacing',
      'PWD=/Users/me/proj OLDPWD: /tmp',
      'Passwords: must be 12+ chars. Secrets: stored in Vault',
      j('const token = getToken(); const sec', 'ret = config.sec', 'ret'),
      'pass the token src/import/transcript-builder.ts on, a basic claude-session-memory setup',
      'use the --token flag here. Token budget-per-session-is-capped',
    ].join('\n');
    expect(redactSecrets(text)).toBe(text);
  });

  it('stays fast on long adversarial input', () => {
    const inputs = ['a.'.repeat(100_000), 'ab-'.repeat(50_000), 'TOKEN_'.repeat(20_000), 'x'.repeat(200_000)];
    for (const input of inputs) {
      const started = Date.now();
      redactSecrets(input);
      expect(Date.now() - started).toBeLessThan(1000);
    }
  });

  it('does not touch KEY= names that are not secrets', () => {
    expect(redactSecrets('PRIMARY_KEY=id SORT_KEY=name')).toBe('PRIMARY_KEY=id SORT_KEY=name');
  });
});

describe('stripInjectedContext', () => {
  it('drops Claude Code wrapper blocks and keeps what the user typed', () => {
    const text = [
      '<command-name>/model</command-name>',
      '<command-message>model</command-message>',
      '<command-args>opus</command-args>',
      '<local-command-stdout>Set model to opus</local-command-stdout>',
      'Please use Redis for the cache.',
      '<system-reminder>Contents of CLAUDE.md ...</system-reminder>',
      '<task-notification>\n<task-id>x</task-id>\n</task-notification>',
      '<bash-input>env</bash-input><bash-stdout>HOME=/x</bash-stdout><bash-stderr></bash-stderr>',
    ].join('\n');
    expect(stripInjectedContext(text).trim()).toBe('Please use Redis for the cache.');
  });

  it('leaves inline markup in prose alone', () => {
    const text = 'The <button> needs an accessible name, and use <Suspense> here.';
    expect(stripInjectedContext(text)).toBe(text);
  });

  it('returns an empty string when only injected context was present', () => {
    expect(stripInjectedContext('<local-command-caveat>x</local-command-caveat>').trim()).toBe('');
  });
});

describe('sanitizeForCapture', () => {
  it('strips injected context and redacts secrets in one pass', () => {
    const secret = j('gh', 'p_', fake(36, 37));
    const out = sanitizeForCapture(`<bash-stdout>${secret}</bash-stdout>\nMy token is ${secret}`);
    expect(out).toBe('My token is [redacted]');
  });
});
