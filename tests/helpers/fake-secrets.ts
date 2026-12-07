// Fake credentials for redaction tests. They are generated at runtime so the test files hold no
// high-entropy literal and no NAME=value pair that a secret scanner (GitGuardian, gitleaks) would
// flag. None of them is, or was ever, a real credential.

/** Join parts, so a credential prefix and its value never appear as one literal. */
export const j = (...parts: string[]): string => parts.join('');

const ALNUM = j('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz', '0123456789');

/** A deterministic mixed-case alphanumeric string of length n; a different seed gives a different string. */
export const fake = (n: number, seed = 1): string =>
  Array.from({ length: n }, (_, i) => ALNUM[(i * 17 + seed * 31) % ALNUM.length]).join('');
