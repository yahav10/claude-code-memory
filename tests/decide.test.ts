import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { runInit } from '../src/cli.js';
import { initDatabase } from '../src/database.js';
import { runDecide, deriveTitle, MANUAL_SESSION_ID } from '../src/decide.js';
import { selectForFile } from '../src/utils/injection.js';
import { j, fake } from './helpers/fake-secrets.js';

describe('deriveTitle', () => {
  it('uses the first sentence', () => {
    expect(deriveTitle('Handlers return a Result object. Never a bare number.')).toBe('Handlers return a Result object');
  });

  it('does not cut at the dot in a file name', () => {
    expect(deriveTitle('Handlers in src/app.ts return a Result. More text.')).toBe('Handlers in src/app.ts return a Result');
  });

  it('cuts long text at a word boundary within 80 characters', () => {
    const title = deriveTitle('word '.repeat(40).trim());
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith('word')).toBe(true);
  });

  it('drops trailing punctuation', () => {
    expect(deriveTitle('Use pnpm!')).toBe('Use pnpm');
  });
});

describe('runDecide', () => {
  let root: string;
  const dbPath = () => path.join(root, '.claude', 'project-memory.db');

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-decide-')));
    fs.mkdirSync(path.join(root, '.git'));
    runInit(root, { scope: 'project', force: false });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('stores a decision with a derived title in the manual session', () => {
    const result = runDecide(root, { text: 'Handlers return a Result object. Never a bare number.' });
    const db = initDatabase(dbPath());
    const row = db.prepare('SELECT * FROM decisions WHERE id = ?').get(result.id) as Record<string, string>;
    db.close();
    expect(row.title).toBe('Handlers return a Result object');
    expect(row.decision).toBe('Handlers return a Result object. Never a bare number.');
    expect(row.session_id).toBe(MANUAL_SESSION_ID);
    expect(row.status).toBe('active');
    expect(row.rationale).toBe('');
  });

  it('keeps an explicit title, rationale and tags', () => {
    const result = runDecide(root, { text: 'pnpm everywhere', title: 'Package manager', why: 'faster installs', tags: ['tooling'] });
    const db = initDatabase(dbPath());
    const row = db.prepare('SELECT * FROM decisions WHERE id = ?').get(result.id) as Record<string, string>;
    db.close();
    expect(row.title).toBe('Package manager');
    expect(row.rationale).toBe('faster installs');
    expect(JSON.parse(row.tags)).toEqual(['tooling']);
  });

  it('creates the manual session row once', () => {
    runDecide(root, { text: 'First decision here' });
    runDecide(root, { text: 'Second decision there' });
    const db = initDatabase(dbPath());
    const rows = db.prepare('SELECT source FROM sessions WHERE id = ?').all(MANUAL_SESSION_ID) as Array<{ source: string }>;
    db.close();
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe('cli');
  });

  it('stores files project-relative so the pre-edit hook finds them', () => {
    const result = runDecide(root, { text: 'Result objects only', files: [path.join(root, 'src/app.ts'), './src/b.ts'] });
    const db = initDatabase(dbPath());
    const files = (db.prepare('SELECT file_path FROM decision_files WHERE decision_id = ? ORDER BY file_path').all(result.id) as Array<{ file_path: string }>).map(r => r.file_path);
    const hits = selectForFile(db, 'src/app.ts', root).map(d => d.id);
    db.close();
    expect(files).toEqual(['src/app.ts', 'src/b.ts']);
    expect(hits).toContain(result.id);
  });

  it('redacts credentials before storing', () => {
    const key = j('sk-', 'ant-', 'api03-', fake(28, 9));
    const result = runDecide(root, { text: `Deploys use ${key} from the vault`, why: `not ${key}` });
    const db = initDatabase(dbPath());
    const row = db.prepare('SELECT decision, rationale FROM decisions WHERE id = ?').get(result.id) as Record<string, string>;
    db.close();
    expect(row.decision).not.toContain(key);
    expect(row.rationale).not.toContain(key);
    expect(row.decision).toContain('[redacted]');
  });

  it('refuses to run before init and creates no database', () => {
    const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-decide-bare-')));
    try {
      expect(() => runDecide(bare, { text: 'Anything' })).toThrow('Run "claude-session-memory init" first');
      expect(fs.existsSync(path.join(bare, '.claude', 'project-memory.db'))).toBe(false);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it('rejects empty text', () => {
    expect(() => runDecide(root, { text: '   ' })).toThrow(/empty/i);
  });
});
