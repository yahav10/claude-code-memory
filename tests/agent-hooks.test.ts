import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync, spawnSync } from 'node:child_process';
import { initDatabase } from '../src/database.js';
import { runHook, editedFiles } from '../src/hooks.js';
import { installAgentHooks, agentHooksPath } from '../src/cli.js';

let root: string;
let home: string;
const saved = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME };

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-agents-')));
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-agents-home-')));
  fs.mkdirSync(path.join(root, '.claude'));
  execSync('git init -q', { cwd: root });
  const db = initDatabase(path.join(root, '.claude', 'project-memory.db'));
  const res = db.prepare(
    "INSERT INTO decisions (title, decision, rationale, tags) VALUES ('Use JWT', 'Stateless JWT for auth', 'Services must stay stateless', '[]')",
  ).run();
  db.prepare('INSERT INTO decision_files (decision_id, file_path) VALUES (?, ?)').run(res.lastInsertRowid, 'src/auth.ts');
  db.close();
  process.env.HOME = home;
  delete process.env.CODEX_HOME;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
  process.env.HOME = saved.HOME;
  if (saved.CODEX_HOME === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = saved.CODEX_HOME;
});

const patch = (...lines: string[]) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');

describe('editedFiles', () => {
  it('reads every file an apply_patch touches, once each', () => {
    const command = patch(
      '*** Update File: src/auth.ts', '@@', '-a', '+b',
      '*** Add File: src/new.ts', '+x',
      '*** Delete File: src/old.ts',
      '*** Update File: src/a.ts', '*** Move to: src/b.ts',
      '*** Update File: src/auth.ts', '@@', '-c', '+d',
    );
    expect(editedFiles({ tool_input: { command } })).toEqual(['src/auth.ts', 'src/new.ts', 'src/old.ts', 'src/a.ts', 'src/b.ts']);
  });

  it('prefers file_path when the agent gives one', () => {
    expect(editedFiles({ tool_input: { file_path: 'a.ts', command: patch('*** Update File: b.ts') } })).toEqual(['a.ts']);
  });
});

describe('Codex', () => {
  it('shows the decisions for a file before an apply_patch edit, in the JSON Codex reads', async () => {
    const out = await runHook('PreToolUse', {
      session_id: 'codex-1', cwd: root, tool_name: 'apply_patch',
      tool_input: { command: patch('*** Update File: src/auth.ts', '@@', '-a', '+b') },
    }, { host: 'codex' });
    const ctx = JSON.parse(out!).hookSpecificOutput;
    expect(ctx.hookEventName).toBe('PreToolUse');
    expect(ctx.additionalContext).toContain('Use JWT');
    expect(ctx.additionalContext).toContain('src/auth.ts');
  });

  it('ignores Codex shell commands', async () => {
    expect(await runHook('PreToolUse', {
      session_id: 'codex-1', cwd: root, tool_name: 'Bash', tool_input: { command: 'ls' },
    }, { host: 'codex' })).toBeNull();
  });
});

describe('Cursor', () => {
  it('prints a flat additional_context, finds the project from workspace_roots and dedups by conversation_id', async () => {
    // Cursor runs hooks from its own directory, not the project.
    const payload = { conversation_id: 'conv-1', workspace_roots: [root], cwd: home };
    const out = JSON.parse((await runHook('SessionStart', payload, { host: 'cursor' }))!);
    expect(Object.keys(out)).toEqual(['additional_context']);
    expect(out.additional_context).toContain('Use JWT');
    expect(await runHook('SessionStart', payload, { host: 'cursor' })).toBeNull();
    expect(await runHook('SessionStart', { ...payload, conversation_id: 'conv-2' }, { host: 'cursor' })).not.toBeNull();
  });
});

describe('installAgentHooks', () => {
  it('adds Codex hooks next to existing ones, is idempotent, and removes only ours', () => {
    process.env.CODEX_HOME = path.join(home, 'codex');
    const file = agentHooksPath('codex');
    expect(file).toBe(path.join(home, 'codex', 'hooks.json'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const theirs = { type: 'command', command: 'bash ~/.codex/other.sh session' };
    fs.writeFileSync(file, JSON.stringify({ description: 'mine', hooks: { SessionStart: [{ hooks: [theirs] }] } }));

    installAgentHooks('codex');
    installAgentHooks('codex');
    const config = JSON.parse(fs.readFileSync(file, 'utf-8'));
    expect(config.description).toBe('mine');
    expect(config.hooks.SessionStart).toHaveLength(2);
    expect(config.hooks.SessionStart[0].hooks[0]).toEqual(theirs);
    expect(config.hooks.SessionStart[1].hooks[0].command).toContain('hook SessionStart');
    // No flags: an older global install would reject them and fail every session.
    expect(config.hooks.SessionStart[1].hooks[0].command).not.toContain('--host');
    expect(config.hooks.PreToolUse).toHaveLength(1);
    expect(config.hooks.PreToolUse[0].matcher).toBe('apply_patch');
    expect(config.hooks.PreToolUse[0].hooks[0].timeout).toBe(15);

    installAgentHooks('codex', { remove: true });
    const after = JSON.parse(fs.readFileSync(file, 'utf-8'));
    expect(after.hooks).toEqual({ SessionStart: [{ hooks: [theirs] }] });
  });

  it('writes Cursor hooks in its flat, versioned shape', () => {
    const file = agentHooksPath('cursor');
    expect(file).toBe(path.join(home, '.cursor', 'hooks.json'));
    installAgentHooks('cursor');
    installAgentHooks('cursor');
    const config = JSON.parse(fs.readFileSync(file, 'utf-8'));
    expect(config.version).toBe(1);
    expect(config.hooks.sessionStart).toHaveLength(1);
    expect(config.hooks.sessionStart[0].command).toContain('CLAUDE_SESSION_MEMORY_HOST=cursor');
    expect(config.hooks.sessionStart[0].command).not.toContain('--host');
  });

  it('passes the agent to the global binary as an environment variable', () => {
    installAgentHooks('cursor');
    const command = JSON.parse(fs.readFileSync(agentHooksPath('cursor'), 'utf-8')).hooks.sessionStart[0].command;
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'claude-session-memory'), '#!/bin/sh\necho "$CLAUDE_SESSION_MEMORY_HOST $*"\n', { mode: 0o755 });
    const res = spawnSync('sh', ['-c', command], { encoding: 'utf-8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    expect(res.stdout.trim()).toBe('cursor hook SessionStart');
  });

  it('refuses hooks files in a shape it would lose data rewriting', () => {
    const file = agentHooksPath('cursor');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const raw of ['[]', '{"hooks": []}', '{"hooks": {"sessionStart": {"weird": true}}}', 'null']) {
      fs.writeFileSync(file, raw);
      expect(() => installAgentHooks('cursor'), raw).toThrow(/left unchanged/);
      expect(fs.readFileSync(file, 'utf-8')).toBe(raw);
    }
  });

  it('--remove with no hooks file writes nothing', () => {
    installAgentHooks('cursor', { remove: true });
    expect(fs.existsSync(path.join(home, '.cursor'))).toBe(false);
  });

  it('refuses to rewrite a hooks file it cannot parse', () => {
    const file = agentHooksPath('cursor');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ "version": 1, // comment\n}');
    expect(() => installAgentHooks('cursor')).toThrow(/left unchanged/);
    expect(fs.readFileSync(file, 'utf-8')).toBe('{ "version": 1, // comment\n}');
  });
});
