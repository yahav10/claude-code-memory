// Text leaves the machine for decision extraction (the Anthropic API) and is stored in the
// project database. Two passes run first:
//  1. stripInjectedContext drops what Claude Code wraps around a user message (slash-command
//     echoes, `!` command output, task notifications, system reminders). The user did not type it,
//     and `!` command output is the likeliest place for a secret to appear.
//  2. redactSecrets replaces credential-shaped strings with [redacted].
// Only known shapes are redacted: paths, commit SHAs, UUIDs, versions and prose must survive,
// because file paths drive which decisions are shown before an edit. Known gap: lower-case-only
// hex or alphanumeric keys with no provider prefix are kept, since they look like commit SHAs.

export const REDACTED = '[redacted]';

const WRAPPER_TAGS = [
  'system-reminder',
  'command-name',
  'command-message',
  'command-args',
  'command-contents',
  'local-command-stdout',
  'local-command-stderr',
  'local-command-caveat',
  'bash-input',
  'bash-stdout',
  'bash-stderr',
  'task-notification',
  'user-prompt-submit-hook',
];
const WRAPPER_BLOCK = new RegExp(`<(${WRAPPER_TAGS.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>`, 'g');
const IDE_BLOCK = /<(ide_[a-z_]+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g;

/** Remove the blocks Claude Code injects into user messages. Inline markup in prose is kept. */
export function stripInjectedContext(text: string): string {
  return text.replace(WRAPPER_BLOCK, '').replace(IDE_BLOCK, '').replace(/\n{3,}/g, '\n\n');
}

// The secret word must end the name or be followed by '_' or a digit (GITHUB_TOKEN, apiKey,
// AWS_ACCESS_KEY_ID, X-Api-Key), so words that only contain it (tokenized, passwordless) and token
// counts (max_tokens, input_tokens) do not count. Repeats are bounded so long runs stay linear.
const SECRET_WORD = String.raw`(?:(?:SECRET|PASSWORD|CREDENTIAL)S?|TOKEN|PASSWD|API[-_]?KEY|ACCESS[-_]?KEY|PRIVATE[-_]?KEY|CLIENT[-_]?SECRET)`;
const SECRET_NAME = String.raw`[A-Za-z0-9_-]{0,48}${SECRET_WORD}(?![A-Za-z])(?:[_0-9][A-Za-z0-9_]{0,48})?`;

// An unquoted value counts as a secret only if it looks like one: 6+ characters with a digit or
// symbol, not a plain number (max_tokens: 1024), not a call (getToken()), not a bare word or
// property path (config.secret, "Secrets: stored in Vault"). Quoted values always count.
const looksLikeSecretValue = (v: string) =>
  v.length >= 6 && !/^\d+$/.test(v) && !v.includes('(') && /[0-9\-_+/=!@#$%^&*~]/.test(v);

type Replacer = string | ((...m: string[]) => string);

const PATTERNS: Array<[RegExp, Replacer]> = [
  // Whole PEM private key blocks, then a pasted key cut off before its END line.
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?-----END [A-Z ]{0,40}PRIVATE KEY-----/g, REDACTED],
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----(?:\r?\n[A-Za-z0-9+/=]{1,128})*/g, REDACTED],
  // Webhook URLs and Sentry DSNs carry the secret in the URL itself.
  [/(https:\/\/hooks\.slack\.com\/services\/)[A-Za-z0-9/_-]+/g, `$1${REDACTED}`],
  [/(https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/)[A-Za-z0-9_-]+/g, `$1${REDACTED}`],
  [/(https?:\/\/)[a-f0-9]{32}(?::[a-f0-9]{32})?(@[a-z0-9.-]*sentry\.io)/gi, `$1${REDACTED}$2`],
  // Password in scheme://user:password@host. The user may be empty (redis://:pw@host), and the
  // password may itself contain '@', so it runs to the last '@' before the host.
  [/(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/@]{0,256}:)[^\s/]{1,256}(@[^\s@/]+)/gi, `$1${REDACTED}$2`],
  // NAME=value, NAME: value, "NAME": "value" where NAME looks secret, value on the same line.
  [new RegExp(String.raw`(\b${SECRET_NAME}["']?[ \t]*[=:][ \t]*)("[^"\n]*"|'[^'\n]*'|[^\s"',;]+)`, 'gi'),
    (m: string, lead: string, value: string) =>
      /^["']/.test(value) ? (value.length > 2 ? `${lead}${REDACTED}` : m) : looksLikeSecretValue(value) ? `${lead}${REDACTED}` : m],
  // Command-line flags: --password value, --token=value (not "the --token flag").
  [/(--(?:password|passwd|token|secret|api-key|api_key)[ =])(\S+)/gi,
    (m: string, lead: string, value: string) => (looksLikeSecretValue(value) ? `${lead}${REDACTED}` : m)],
  // Authorization headers, any case after "Authorization:" (GitHub documents lower-case "token").
  [/\b(Authorization:[ \t]*)(Bearer|Basic|Token)[ \t]+[A-Za-z0-9._~+/=-]{16,}/gi, `$1$2 ${REDACTED}`],
  // Elsewhere only the capitalized scheme followed by a value with a digit, so prose such as
  // "pass the token src/import/x.ts" or "a basic claude-session-memory setup" is kept.
  [/\b(Bearer|Basic|Token)[ \t]+(?=[A-Za-z0-9._~+/=-]{0,256}\d)[A-Za-z0-9._~+/=-]{16,}/g, `$1 ${REDACTED}`],
  // Provider key shapes.
  [/\bsk-ant-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g, REDACTED],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
  [/\bya29\.[0-9A-Za-z_-]{20,}/g, REDACTED],
  [/\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}/g, REDACTED],
  [/\bwhsec_[A-Za-z0-9+/=]{24,}/g, REDACTED],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bnpm_[A-Za-z0-9]{30,}/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
];

// 32+ characters of [A-Za-z0-9_-] mixing upper, lower and digits: random tokens. Hex SHAs (no upper
// case), UUIDs (lower case), paths (contain '/') and content-hashed file names (name.<hash>.js,
// name-<hash>.js) do not qualify.
const RANDOM_TOKEN = /(?<![A-Za-z0-9_\-/.])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_\-/])(?!\.(?:[cm]?[jt]sx?|css|map|json|html?|wasm|png|svg|webp|woff2?)\b)/g;
const count = (s: string, re: RegExp) => (s.match(re) || []).length;
// Random tokens mix several digits, upper and lower case letters, and contain no readable
// lowercase word between separators. Branch names (feature/market-context-fix-v2) and
// camelCase identifiers (one or two digits) do not qualify.
const looksRandom = (s: string) =>
  count(s, /[0-9]/g) >= 3 && count(s, /[A-Z]/g) >= 3 && count(s, /[a-z]/g) >= 3 &&
  !s.split(/[-_]/).some(seg => /^[a-z]{4,}$/.test(seg));

export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep as any);
  out = out.replace(RANDOM_TOKEN, m => (looksRandom(m) ? REDACTED : m));
  return out;
}

/** Everything that leaves the machine or is stored from a transcript goes through this. */
export function sanitizeForCapture(text: string): string {
  return redactSecrets(stripInjectedContext(text)).trim();
}
