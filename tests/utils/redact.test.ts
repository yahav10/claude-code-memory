import { describe, it, expect } from 'vitest';
import { redactSecrets, stripInjectedContext, sanitizeForCapture } from '../../src/utils/redact.js';

// Fixture values are assembled from parts so this file never contains a literal credential shape.
const j = (...parts: string[]) => parts.join('');

describe('redactSecrets', () => {
  const cases: Array<[string, string]> = [
    ['Anthropic key', j('sk-', 'ant-', 'api03-', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4')],
    ['OpenAI project key', j('sk-', 'proj-', 'Ab12Cd34Ef56Gh78Ij90Kl12')],
    ['GitHub token', j('gh', 'p_', 'aB3dE5gH7jK9mN1pQ3sT5vX7zA9cE1gH3jK5')],
    ['GitHub fine-grained PAT', j('github', '_pat_', '11ABCDEFG0123456789_abcdefghijklmnop')],
    ['Slack bot token', j('xox', 'b-', '1234567890-0987654321-AbCdEfGhIjKl')],
    ['AWS access key id', j('AK', 'IA', 'IOSFODNN7EXAMPLE')],
    ['Google API key', j('AI', 'za', 'SyD-1234567890abcdefghijklmnopqrstu')],
    ['Stripe live key', j('sk', '_live_', '51HabcdEFGHijklMNOPqrst')],
    ['npm token', j('np', 'm_', 'aB1cD2eF3gH4iJ5kL6mN7oP8qR9sT0uV1wX2')],
    ['JWT', j('eyJ', 'hbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0NSJ9', '.', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV')],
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
    const out = redactSecrets(j('Authorization: Bearer ', 'abc123DEF456ghi789JKL012mno'));
    expect(out).toBe('Authorization: Bearer [redacted]');
  });

  it('replaces the password in a URL and keeps the rest', () => {
    const out = redactSecrets(j('postgres://admin:', 'hunter2-Secret', '@db.internal:5432/app'));
    expect(out).toBe('postgres://admin:[redacted]@db.internal:5432/app');
  });

  it('replaces secret-named assignments, including quoted values with spaces', () => {
    expect(redactSecrets('API_KEY=abc123')).toBe('API_KEY=[redacted]');
    expect(redactSecrets('export GITHUB_TOKEN="x y z"')).toBe('export GITHUB_TOKEN=[redacted]');
    expect(redactSecrets("DB_PASSWORD='correct horse battery staple' next")).toBe('DB_PASSWORD=[redacted] next');
    expect(redactSecrets('stripe_secret: sk-value-1')).toBe('stripe_secret: [redacted]');
  });

  it('removes a whole PEM private key block', () => {
    const pem = j('-----BEGIN ', 'PRIVATE KEY-----\nMIIEvQIBADANBg\nkqhkiG9w0BAQEF\n-----END ', 'PRIVATE KEY-----');
    expect(redactSecrets(`before\n${pem}\nafter`)).toBe('before\n[redacted]\nafter');
  });

  it('replaces long mixed-case random tokens', () => {
    const tok = 'Zq8xLm2NvB7cRt5YhK3wPs9DfG4jQa6E';
    expect(redactSecrets(`token ${tok}`)).toBe('token [redacted]');
  });

  it('keeps content-hashed bundle file names from stack traces but still catches a token ending a sentence', () => {
    const trace = 'at scheduleTask @ polyfills-Zq8xLm2NvB7cRt5YhK3wPs9DfG4jQa6E.js?ts=1777 and main.Zq8xLm2NvB7cRt5YhK3wPs9DfG4jQa6E.css';
    expect(redactSecrets(trace)).toBe(trace);
    expect(redactSecrets('My key is Zq8xLm2NvB7cRt5YhK3wPs9DfG4jQa6E.')).toBe('My key is [redacted].');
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
    expect(redactSecrets('apiKey: abc123')).toBe('apiKey: [redacted]');
    expect(redactSecrets('AWS_ACCESS_KEY_ID=abc123')).toBe('AWS_ACCESS_KEY_ID=[redacted]');
  });

  it('redacts secret-named keys in JSON and quoted YAML', () => {
    const json = redactSecrets(j('{"password":"', 'hunter2hunter2', '","user":"bob"}'));
    expect(json).not.toContain('hunter2hunter2');
    expect(json).toContain('"user":"bob"');
    expect(redactSecrets(j("'api_key': '", "abcd1234efgh", "'"))).not.toContain('abcd1234efgh');
    // aws sts / export-credentials output: base64 with '/' and '+', which the random-token rule skips.
    const awsSecret = j('wJalrXUtnFEMI', '/K7MDENG/bPxRfiCY', '+EXAMPLEKEY12');
    const awsToken = j('IQoJb3JpZ2luX2Vj', 'EHY//////////wEaCX', 'VzLWVhc3QtMSJH');
    const out = redactSecrets(`{"AccessKeyId": "x", "SecretAccessKey": "${awsSecret}", "SessionToken": "${awsToken}"}`);
    expect(out).not.toContain(awsSecret);
    expect(out).not.toContain(awsToken);
  });

  it('catches more provider and header shapes', () => {
    const shapes = [
      j('X-Api-Key: ', 'Ab12Cd34Ef56Gh78'),
      j('Authorization: token ', 'abc123DEF456ghi789JKL012mno'),
      j('gl', 'pat-', 'aB3dE5gH7jK9mN1pQ3sT'),
      j('S', 'G.', 'abcdefghijklmnopqrstuv', '.', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg'),
      j('ya', '29.', 'a0AfH6SMBx1234567890abcdefgh'),
      j('wh', 'sec_', 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'),
      j('--password ', 's3cr3tvalue'),
    ];
    for (const s of shapes) {
      const secret = s.split(/[ :]+/).pop()!;
      expect(redactSecrets(`use ${s} now`), s).not.toContain(secret);
    }
  });

  it('redacts webhook URLs and Sentry DSN keys', () => {
    const slack = j('https://hooks.slack.com/services/', 'T0000/B0000/XXXXXXXXXXXXXXXXXXXXXXXX');
    expect(redactSecrets(slack)).not.toContain('XXXXXXXXXXXXXXXXXXXXXXXX');
    const discord = j('https://discord.com/api/webhooks/', '123456789/abcDEF-ghiJKL_mnoPQR');
    expect(redactSecrets(discord)).not.toContain('abcDEF-ghiJKL_mnoPQR');
    const dsn = j('https://', '0123456789abcdef0123456789abcdef', '@o12345.ingest.sentry.io/678');
    expect(redactSecrets(dsn)).not.toContain('0123456789abcdef0123456789abcdef');
  });

  it('handles URL passwords with an empty user name or an @ inside', () => {
    expect(redactSecrets(j('redis://:', 'secretpw', '@localhost:6379'))).toBe('redis://:[redacted]@localhost:6379');
    expect(redactSecrets(j('postgres://user:', 'p@ssw0rd', '@db:5432/app'))).toBe('postgres://user:[redacted]@db:5432/app');
    expect(redactSecrets('http://localhost:8080/path and git@github.com:org/repo')).toBe('http://localhost:8080/path and git@github.com:org/repo');
  });

  it('removes a truncated PEM private key with no END line', () => {
    const pem = j('-----BEGIN ', 'RSA PRIVATE KEY-----\nMIIEow+IBAAKCAQ/EAx\nkqhkiG9w0BAQEF+/aa');
    expect(redactSecrets(`${pem}\n\nafter`)).toBe('[redacted]\n\nafter');
  });

  it('keeps token counts, PWD paths, prose and code expressions', () => {
    const text = [
      'input_tokens: 1200 and cache_read_input_tokens=500',
      'Total tokens: 15000, MAX_TOKENS=4096, max_tokens: 1024',
      'design tokens: colors, spacing',
      'PWD=/Users/me/proj OLDPWD: /tmp',
      'Passwords: must be 12+ chars. Secrets: stored in Vault',
      'const token = getToken(); const secret = config.secret',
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
    const secret = j('gh', 'p_', 'aB3dE5gH7jK9mN1pQ3sT5vX7zA9cE1gH3jK5');
    const out = sanitizeForCapture(`<bash-stdout>${secret}</bash-stdout>\nMy token is ${secret}`);
    expect(out).toBe('My token is [redacted]');
  });
});
