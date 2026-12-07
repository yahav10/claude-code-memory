import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createRequire } from 'module';
import { runInit } from '../src/cli.js';
import { initDatabase } from '../src/database.js';
import { runDoctor, formatChecks, type Check } from '../src/doctor.js';
import { j, fake } from './helpers/fake-secrets.js';

const require = createRequire(import.meta.url);

let root: string;
let home: string;

const byName = (checks: Check[], name: string) => checks.find(c => c.name === name);
const settingsPath = () => path.join(root, '.claude', 'settings.json');

function setHookCommand(event: string, command: string): void {
  const settings = JSON.parse(fs.readFileSync(settingsPath(), 'utf-8'));
  settings.hooks[event] = [{ hooks: [{ type: 'command', command, timeout: 15 }] }];
  fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-doctor-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-doctor-home-')));
  fs.mkdirSync(path.join(root, '.git'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

describe('doctor', () => {
  it('reports a freshly initialized project as wired up', async () => {
    runInit(root, { scope: 'project', force: false });
    const checks = await runDoctor(root, { home, skipHookRun: true });
    expect(byName(checks, 'Node.js')?.status).toBe('ok');
    expect(byName(checks, 'SQLite driver')?.status).toBe('ok');
    expect(byName(checks, 'Project database')?.status).toBe('ok');
    expect(byName(checks, 'Hooks')?.status).toBe('ok');
    expect(byName(checks, 'MCP server')?.status).toBe('ok');
  });

  describe('global install', () => {
    const stub = (dir: string, version: string) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'claude-session-memory'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
      return dir;
    };

    it('ignores the copy npx puts on PATH, which Claude Code hooks never see', async () => {
      // `npx claude-session-memory doctor` prepends npx's cache and a project's node_modules/.bin.
      const npxBin = stub(path.join(home, '.npm', '_npx', 'abc123', 'node_modules', '.bin'), '0.6.0');
      const localBin = stub(path.join(root, 'node_modules', '.bin'), '0.6.0');
      const check = byName(await runDoctor(root, { home, skipHookRun: true, version: '0.6.0', path: `${npxBin}:${localBin}:/usr/bin:/bin` }), 'Global install');
      expect(check?.status).toBe('warn');
      expect(check?.detail).toContain('not installed globally');
    });

    it('finds a real global install behind the npx copy', async () => {
      const npxBin = stub(path.join(home, '.npm', '_npx', 'abc123', 'node_modules', '.bin'), '0.6.0');
      const globalBin = stub(path.join(home, 'global', 'bin'), '0.6.0');
      const check = byName(await runDoctor(root, { home, skipHookRun: true, version: '0.6.0', path: `${npxBin}:${globalBin}:/usr/bin:/bin` }), 'Global install');
      expect(check?.status).toBe('ok');
      expect(check?.detail).toContain(path.join(globalBin, 'claude-session-memory'));
    });

    it('warns when the global install is an older version', async () => {
      const globalBin = stub(path.join(home, 'global', 'bin'), '0.5.1');
      const check = byName(await runDoctor(root, { home, skipHookRun: true, version: '0.6.0', path: `${globalBin}:/usr/bin:/bin` }), 'Global install');
      expect(check?.status).toBe('warn');
      expect(check?.detail).toContain('0.5.1');
    });
  });

  it('fails when the project was never initialized', async () => {
    const checks = await runDoctor(root, { home, skipHookRun: true });
    expect(byName(checks, 'Project database')?.status).toBe('fail');
    expect(byName(checks, 'Hooks')?.status).toBe('fail');
    expect(formatChecks(checks)).toContain('problem');
  });

  it('warns about hooks written by an older version', async () => {
    runInit(root, { scope: 'project', force: false });
    setHookCommand('PreToolUse', 'npx -y claude-session-memory hook PreToolUse');
    const hooks = byName(await runDoctor(root, { home, skipHookRun: true }), 'Hooks');
    expect(hooks?.status).toBe('warn');
    expect(hooks?.detail).toContain('PreToolUse');
  });

  it('reports the API key only as present or absent', async () => {
    runInit(root, { scope: 'project', force: false });
    const secret = j('sk-', 'ant-', fake(24, 42));
    const db = initDatabase(path.join(root, '.claude', 'project-memory.db'));
    db.prepare("INSERT INTO settings (key, value) VALUES ('anthropic_api_key', ?)").run(secret);
    db.close();
    const saved = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const checks = await runDoctor(root, { home, skipHookRun: true });
      expect(byName(checks, 'Decision extraction')?.status).toBe('ok');
      expect(JSON.stringify(checks)).not.toContain(secret);
    } finally {
      if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    }
  });

  it('runs the installed hook against a copy of the database, leaving the real one untouched', async () => {
    runInit(root, { scope: 'project', force: false });
    const dbPath = path.join(root, '.claude', 'project-memory.db');
    // A stand-in hook that writes to whatever database PROJECT_ROOT points at, the way the real
    // hook records an injection, and prints a valid hook response.
    const script = path.join(home, 'fake-hook.cjs');
    fs.writeFileSync(script, `
      const Database = require(${JSON.stringify(require.resolve('better-sqlite3'))});
      const db = new Database(require('path').join(process.env.PROJECT_ROOT, '.claude', 'project-memory.db'));
      db.prepare("INSERT INTO injection_log (session_id, decision_id, event) VALUES ('doctor', 7, 'SessionStart')").run();
      db.close();
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '- #7 Use X' } }));
    `);
    setHookCommand('SessionStart', `node ${JSON.stringify(script)} # claude-session-memory hook SessionStart`);

    const run = byName(await runDoctor(root, { home }), 'SessionStart hook run');
    expect(run?.status).toBe('ok');
    expect(run?.detail).toContain('showed 1 decision');

    const db = initDatabase(dbPath);
    expect((db.prepare('SELECT COUNT(*) AS n FROM injection_log').get() as { n: number }).n).toBe(0);
    db.close();
  });

  it('fails a hook that swallowed an error, which it reports when doctor turns on debug', async () => {
    runInit(root, { scope: 'project', force: false });
    setHookCommand('SessionStart', `node -e "if (process.env.CLAUDE_SESSION_MEMORY_DEBUG === '1') process.stderr.write('claude-session-memory hook error: boom\\n')" # claude-session-memory hook SessionStart`);
    const run = byName(await runDoctor(root, { home }), 'SessionStart hook run');
    expect(run?.status).toBe('fail');
    expect(run?.detail).toContain('boom');
  });

  it('warns when the session-start hook shows nothing although there are active decisions', async () => {
    runInit(root, { scope: 'project', force: false });
    const db = initDatabase(path.join(root, '.claude', 'project-memory.db'));
    db.prepare("INSERT INTO decisions (title, decision, rationale) VALUES ('A', 'B', 'C')").run();
    db.close();
    setHookCommand('SessionStart', 'true # claude-session-memory hook SessionStart');
    const run = byName(await runDoctor(root, { home }), 'SessionStart hook run');
    expect(run?.status).toBe('warn');
    expect(run?.detail).toContain('1 active decision');
  });

  it('fails a hook that prints output Claude Code cannot read', async () => {
    runInit(root, { scope: 'project', force: false });
    setHookCommand('SessionStart', 'echo not-json # claude-session-memory hook SessionStart');
    const run = byName(await runDoctor(root, { home }), 'SessionStart hook run');
    expect(run?.status).toBe('fail');
    expect(run?.detail).toContain('not-json');
  });
});
