import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { runInit, runExport, runImport } from '../src/cli.js';
import { initDatabase } from '../src/database.js';

describe('CLI init', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-cli-')));
    fs.mkdirSync(path.join(tmpDir, '.git'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates .claude directory', () => {
    runInit(tmpDir, { scope: 'project', force: false });
    expect(fs.existsSync(path.join(tmpDir, '.claude'))).toBe(true);
  });

  it('creates database file', () => {
    runInit(tmpDir, { scope: 'project', force: false });
    expect(fs.existsSync(path.join(tmpDir, '.claude', 'project-memory.db'))).toBe(true);
  });

  it('creates .gitignore in .claude/', () => {
    runInit(tmpDir, { scope: 'project', force: false });
    const gitignore = fs.readFileSync(path.join(tmpDir, '.claude', '.gitignore'), 'utf-8');
    expect(gitignore).toContain('*.db');
    expect(gitignore).toContain('*.db-wal');
  });

  it('creates .mcp.json for project scope', () => {
    runInit(tmpDir, { scope: 'project', force: false });
    expect(fs.existsSync(path.join(tmpDir, '.mcp.json'))).toBe(true);

    const config = JSON.parse(fs.readFileSync(path.join(tmpDir, '.mcp.json'), 'utf-8'));
    expect(config.mcpServers['project-memory']).toBeDefined();
    expect(config.mcpServers['project-memory'].command).toBe('npx');
  });

  it('creates memory-instructions.md', () => {
    runInit(tmpDir, { scope: 'project', force: false });
    expect(fs.existsSync(path.join(tmpDir, '.claude', 'memory-instructions.md'))).toBe(true);
  });

  it('creates CLAUDE.md with project memory section', () => {
    runInit(tmpDir, { scope: 'project', force: false });
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).toContain('## Project Memory');
    expect(content).toContain('save_decision');
  });

  it('appends to existing CLAUDE.md without duplicating', () => {
    fs.writeFileSync(path.join(tmpDir, 'CLAUDE.md'), '# My Project\n\nExisting content.\n');
    runInit(tmpDir, { scope: 'project', force: false });

    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    expect(content).toContain('# My Project');
    expect(content).toContain('## Project Memory');

    // Run again — should not duplicate
    runInit(tmpDir, { scope: 'project', force: true });
    const content2 = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    const matches = content2.match(/## Project Memory/g);
    expect(matches?.length).toBe(1);
  });

  it('detects existing init and refuses without --force', () => {
    runInit(tmpDir, { scope: 'project', force: false });
    expect(() => runInit(tmpDir, { scope: 'project', force: false })).toThrow(/already initialized/i);
  });

  it('allows re-init with --force', () => {
    runInit(tmpDir, { scope: 'project', force: false });
    expect(() => runInit(tmpDir, { scope: 'project', force: true })).not.toThrow();
  });
});

describe('CLI export', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-export-')));
    fs.mkdirSync(path.join(tmpDir, '.git'));
    runInit(tmpDir, { scope: 'project', force: false });

    // Add test data
    const db = initDatabase(path.join(tmpDir, '.claude', 'project-memory.db'));
    db.prepare("INSERT INTO sessions (id) VALUES ('s1')").run();
    db.prepare(`
      INSERT INTO decisions (title, decision, rationale, session_id, tags)
      VALUES ('Use JWT', 'JWT tokens', 'Stateless', 's1', '["auth"]')
    `).run();
    db.close();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('exports to JSON', () => {
    const outPath = path.join(tmpDir, 'export.json');
    runExport(tmpDir, 'json', outPath);
    const data = JSON.parse(fs.readFileSync(outPath, 'utf-8'));
    expect(data.version).toBe('1.0');
    expect(data.decisions.length).toBeGreaterThan(0);
  });

  it('exports to Markdown', () => {
    const outPath = path.join(tmpDir, 'export.md');
    runExport(tmpDir, 'markdown', outPath);
    const content = fs.readFileSync(outPath, 'utf-8');
    expect(content).toContain('Use JWT');
  });

  it('exports to CSV', () => {
    const outPath = path.join(tmpDir, 'export.csv');
    runExport(tmpDir, 'csv', outPath);
    const content = fs.readFileSync(outPath, 'utf-8');
    expect(content).toContain('id,title');
    expect(content).toContain('Use JWT');
  });
});

describe('CLI import', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-import-')));
    fs.mkdirSync(path.join(tmpDir, '.git'));
    runInit(tmpDir, { scope: 'project', force: false });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('imports from JSON export', () => {
    const exportData = {
      version: '1.0',
      exported_at: new Date().toISOString(),
      decisions: [{
        title: 'Use JWT',
        decision: 'JWT tokens',
        rationale: 'Stateless',
        created_at: '2026-01-01 00:00:00',
        status: 'active',
      }],
      sessions: [],
    };
    const importPath = path.join(tmpDir, 'import.json');
    fs.writeFileSync(importPath, JSON.stringify(exportData));

    runImport(tmpDir, importPath);

    const db = initDatabase(path.join(tmpDir, '.claude', 'project-memory.db'));
    const count = db.prepare('SELECT COUNT(*) as c FROM decisions').get() as { c: number };
    expect(count.c).toBe(1);
    db.close();
  });

  it('maps superseded_by to the new local ids, not the ids from the exporting machine', () => {
    // This machine already has a decision, so imported ids shift by one.
    const pre = initDatabase(path.join(tmpDir, '.claude', 'project-memory.db'));
    pre.prepare("INSERT INTO decisions (title, decision, rationale) VALUES ('Local', 'Local only', 'x')").run();
    pre.close();

    const exportData = {
      version: '1.0',
      decisions: [
        { id: 1, title: 'Use npm', decision: 'npm', rationale: 'default', created_at: '2026-01-01 00:00:00', status: 'superseded', superseded_by: 2 },
        { id: 2, title: 'Use pnpm', decision: 'pnpm', rationale: 'faster', created_at: '2026-01-02 00:00:00', status: 'active' },
        { id: 3, title: 'Old idea', decision: 'gone', rationale: 'x', created_at: '2026-01-03 00:00:00', status: 'superseded', superseded_by: 99 },
      ],
      sessions: [],
    };
    const importPath = path.join(tmpDir, 'import.json');
    fs.writeFileSync(importPath, JSON.stringify(exportData));

    runImport(tmpDir, importPath);

    const db = initDatabase(path.join(tmpDir, '.claude', 'project-memory.db'));
    const byTitle = (t: string) => db.prepare('SELECT id, superseded_by FROM decisions WHERE title = ?').get(t) as { id: number; superseded_by: number | null };
    expect(byTitle('Use npm').superseded_by).toBe(byTitle('Use pnpm').id);
    // A target that is not in the export cannot be resolved, so it must not point at a random local row.
    expect(byTitle('Old idea').superseded_by).toBeNull();
    db.close();
  });

  it('maps superseded_by to an existing row when the target was skipped as a duplicate', () => {
    const decisions = [
      { id: 5, title: 'Use pnpm', decision: 'pnpm', rationale: 'faster', created_at: '2026-01-02 00:00:00', status: 'active' },
    ];
    const first = path.join(tmpDir, 'first.json');
    fs.writeFileSync(first, JSON.stringify({ version: '1.0', decisions, sessions: [] }));
    runImport(tmpDir, first);

    const second = path.join(tmpDir, 'second.json');
    fs.writeFileSync(second, JSON.stringify({
      version: '1.0',
      decisions: [
        ...decisions,
        { id: 4, title: 'Use npm', decision: 'npm', rationale: 'default', created_at: '2026-01-01 00:00:00', status: 'superseded', superseded_by: 5 },
      ],
      sessions: [],
    }));
    runImport(tmpDir, second);

    const db = initDatabase(path.join(tmpDir, '.claude', 'project-memory.db'));
    const pnpm = db.prepare("SELECT id FROM decisions WHERE title = 'Use pnpm'").get() as { id: number };
    const npm = db.prepare("SELECT superseded_by FROM decisions WHERE title = 'Use npm'").get() as { superseded_by: number | null };
    expect(npm.superseded_by).toBe(pnpm.id);
    db.close();
  });

  it('imports a decision whose session is not in the export', () => {
    const importPath = path.join(tmpDir, 'import.json');
    fs.writeFileSync(importPath, JSON.stringify({
      version: '1.0',
      decisions: [{ id: 1, title: 'Use pnpm', decision: 'pnpm', rationale: 'faster', created_at: '2026-01-02 00:00:00', session_id: 'ghost-session' }],
      sessions: [],
    }));

    runImport(tmpDir, importPath);

    const db = initDatabase(path.join(tmpDir, '.claude', 'project-memory.db'));
    const row = db.prepare("SELECT session_id FROM decisions WHERE title = 'Use pnpm'").get() as { session_id: string | null };
    expect(row.session_id).toBeNull();
    db.close();
  });

  it('skips duplicates on re-import', () => {
    const exportData = {
      version: '1.0',
      exported_at: new Date().toISOString(),
      decisions: [{
        title: 'Use JWT',
        decision: 'JWT tokens',
        rationale: 'Stateless',
        created_at: '2026-01-01 00:00:00',
        status: 'active',
      }],
      sessions: [],
    };
    const importPath = path.join(tmpDir, 'import.json');
    fs.writeFileSync(importPath, JSON.stringify(exportData));

    runImport(tmpDir, importPath);
    runImport(tmpDir, importPath);

    const db = initDatabase(path.join(tmpDir, '.claude', 'project-memory.db'));
    const count = db.prepare('SELECT COUNT(*) as c FROM decisions').get() as { c: number };
    expect(count.c).toBe(1);
    db.close();
  });
});

describe('decide command', () => {
  let root: string;
  let saved: string | undefined;
  let out: string[];
  let err: string[];
  let spies: Array<{ mockRestore: () => void }>;

  async function decide(...args: string[]) {
    const { program } = await import('../src/cli.js');
    program.exitOverride();
    program.commands.find(c => c.name() === 'decide')!.exitOverride();
    await program.parseAsync(['decide', ...args], { from: 'user' });
  }

  beforeEach(async () => {
    const { vi } = await import('vitest');
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-decide-cli-')));
    fs.mkdirSync(path.join(root, '.git'));
    saved = process.env.PROJECT_ROOT;
    process.env.PROJECT_ROOT = root;
    out = [];
    err = [];
    spies = [
      vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => { out.push(...String(chunk).split('\n').filter(Boolean)); return true; }) as any),
      vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { err.push(a.join(' ')); }),
    ];
    process.exitCode = undefined;
  });

  afterEach(() => {
    spies.forEach(s => s.mockRestore());
    if (saved === undefined) delete process.env.PROJECT_ROOT;
    else process.env.PROJECT_ROOT = saved;
    process.exitCode = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('saves the decision and prints its id', async () => {
    runInit(root, { scope: 'project', force: false });
    await decide('Use', 'pnpm', '--why', 'faster installs', '--files', `${path.join(root, 'package.json')}, `, '--tags', 'tooling');
    expect(out[0]).toMatch(/^Saved #\d+: Use pnpm$/);
    const db = initDatabase(path.join(root, '.claude', 'project-memory.db'));
    const row = db.prepare("SELECT rationale, tags FROM decisions WHERE title = 'Use pnpm'").get() as { rationale: string; tags: string };
    const files = db.prepare('SELECT file_path FROM decision_files').all() as Array<{ file_path: string }>;
    db.close();
    expect(row.rationale).toBe('faster installs');
    expect(JSON.parse(row.tags)).toEqual(['tooling']);
    expect(files.map(f => f.file_path)).toEqual(['package.json']);
  });

  it('resolves --files against the directory the command runs in', async () => {
    const { vi } = await import('vitest');
    runInit(root, { scope: 'project', force: false });
    fs.mkdirSync(path.join(root, 'src'));
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(path.join(root, 'src'));
    try {
      await decide('Result objects only', '--files', 'app.ts');
    } finally {
      cwd.mockRestore();
    }
    const db = initDatabase(path.join(root, '.claude', 'project-memory.db'));
    const files = db.prepare('SELECT file_path FROM decision_files').all() as Array<{ file_path: string }>;
    db.close();
    expect(files.map(f => f.file_path)).toEqual(['src/app.ts']);
  });

  it('says which decision a near-duplicate replaced', async () => {
    runInit(root, { scope: 'project', force: false });
    await decide('Use pnpm for installs');
    out.length = 0;
    await decide('Use pnpm for installs');
    expect(out.join('\n')).toMatch(/Replaced #1 \(very similar\)\./);
  });

  it('exits 1 with the init hint when the project has no memory', async () => {
    await decide('Use pnpm');
    expect(process.exitCode).toBe(1);
    expect(err.join('\n')).toContain('Run "claude-session-memory init" first');
    expect(fs.existsSync(path.join(root, '.claude', 'project-memory.db'))).toBe(false);
  });
});

describe('hook command', () => {
  it('ignores flags and arguments it does not know, so a newer hook config never fails a session', async () => {
    const { program } = await import('../src/cli.js');
    const hook = program.commands.find(c => c.name() === 'hook')!;
    // Throw instead of exiting the process on a commander error.
    program.exitOverride();
    hook.exitOverride();
    const saved = { tty: process.stdin.isTTY, root: process.env.PROJECT_ROOT };
    (process.stdin as any).isTTY = true; // no payload on stdin
    process.env.PROJECT_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-hookcli-')); // nothing to show
    try {
      await expect(program.parseAsync(['hook', 'SessionStart', '--bogus', 'extra'], { from: 'user' })).resolves.toBeDefined();
    } finally {
      (process.stdin as any).isTTY = saved.tty;
      if (saved.root === undefined) delete process.env.PROJECT_ROOT;
      else process.env.PROJECT_ROOT = saved.root;
    }
  });
});
