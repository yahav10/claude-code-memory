import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'node:child_process';
import { CAPTURE_COMMAND, pushHookSpecs } from './cli.js';

// `claude-session-memory doctor`: checks that a project's memory is wired up and that the hooks
// actually run. It changes nothing: the database is opened read-only, and the hooks are run
// against a temporary copy of it so no injection is recorded.

export type CheckStatus = 'ok' | 'warn' | 'fail';
export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface DoctorOptions {
  /** Home directory holding ~/.claude/settings.json and ~/.claude.json. */
  home?: string;
  /** Skip running the installed hook commands (tests). */
  skipHookRun?: boolean;
  /** Version of this package, compared with a global install. */
  version?: string;
  /** PATH to search for a global install (defaults to process.env.PATH). */
  path?: string;
}

const HOOK_RUN_TIMEOUT_MS = 30_000;
// An edit hook slower than this is felt on every edit.
const SLOW_EDIT_HOOK_MS = 1000;

function readJson(file: string): any | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return undefined;
  }
}

function checkNode(): Check {
  const major = Number(process.versions.node.split('.')[0]);
  return major >= 20
    ? { name: 'Node.js', status: 'ok', detail: `v${process.versions.node}` }
    : { name: 'Node.js', status: 'fail', detail: `v${process.versions.node}; version 20 or later is required` };
}

async function checkSqlite(): Promise<Check> {
  try {
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(':memory:');
    db.prepare('SELECT 1').get();
    db.close();
    return { name: 'SQLite driver', status: 'ok', detail: 'better-sqlite3 loads' };
  } catch (error) {
    return {
      name: 'SQLite driver',
      status: 'fail',
      detail: `better-sqlite3 does not load (${(error as Error).message.split('\n')[0]}). Reinstall with the Node version Claude Code uses.`,
    };
  }
}

interface DbInfo {
  check: Check;
  path?: string;
  apiKeyStored?: boolean;
  sampleFile?: string;
  activeDecisions?: number;
}

async function checkDatabase(projectRoot: string): Promise<DbInfo> {
  const dbPath = path.join(projectRoot, '.claude', 'project-memory.db');
  if (!fs.existsSync(dbPath)) {
    return { check: { name: 'Project database', status: 'fail', detail: `none at ${dbPath}. Run "claude-session-memory init".` } };
  }
  try {
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(r => r.name));
      const missing = ['decisions', 'decision_files', 'sessions', 'injection_log', 'settings'].filter(t => !tables.has(t));
      if (missing.length > 0) {
        return { path: dbPath, check: { name: 'Project database', status: 'warn', detail: `missing tables: ${missing.join(', ')}. Any command that opens the database adds them.` } };
      }
      const decisions = (db.prepare("SELECT COUNT(*) AS n FROM decisions WHERE status = 'active'").get() as { n: number }).n;
      const sessions = (db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n;
      const key = db.prepare("SELECT value FROM settings WHERE key = 'anthropic_api_key'").get() as { value?: string } | undefined;
      // A file with an active decision, so "nothing to show" before an edit means something.
      const file = db.prepare(`
        SELECT df.file_path FROM decision_files df JOIN decisions d ON d.id = df.decision_id
        WHERE d.status = 'active' ORDER BY d.id DESC LIMIT 1
      `).get() as { file_path?: string } | undefined;
      return {
        path: dbPath,
        apiKeyStored: Boolean(key?.value),
        sampleFile: file?.file_path,
        activeDecisions: decisions,
        check: { name: 'Project database', status: 'ok', detail: `${decisions} active decisions, ${sessions} sessions` },
      };
    } finally {
      db.close();
    }
  } catch (error) {
    return { path: dbPath, check: { name: 'Project database', status: 'fail', detail: `cannot open ${dbPath} (${(error as Error).message})` } };
  }
}

interface FoundHook {
  command: string;
  file: string;
}

/** Our hook command for an event, from project settings first, then user settings. */
function findHook(settingsFiles: string[], event: string): FoundHook | undefined {
  const ours = event === 'SessionEnd'
    ? /claude-session-memory\s+capture/
    : new RegExp(`claude-session-memory\\S*\\s+hook\\s+${event}\\b`);
  for (const file of settingsFiles) {
    const groups = readJson(file)?.hooks?.[event];
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      for (const h of Array.isArray(group?.hooks) ? group.hooks : []) {
        if (typeof h?.command === 'string' && ours.test(h.command)) return { command: h.command, file };
      }
    }
  }
  return undefined;
}

function checkHooks(settingsFiles: string[], promptRecall: boolean): { checks: Check[]; found: Map<string, FoundHook> } {
  const expected = [
    { event: 'SessionEnd', command: CAPTURE_COMMAND },
    ...pushHookSpecs({ promptRecall }).map(s => ({ event: s.event, command: s.command })),
  ];
  const found = new Map<string, FoundHook>();
  const missing: string[] = [];
  const outdated: string[] = [];
  for (const { event, command } of expected) {
    const hook = findHook(settingsFiles, event);
    if (!hook) {
      missing.push(event);
      continue;
    }
    found.set(event, hook);
    if (hook.command !== command) outdated.push(event);
  }
  const checks: Check[] = [];
  if (missing.length > 0) {
    checks.push({ name: 'Hooks', status: 'fail', detail: `not installed: ${missing.join(', ')}. Run "claude-session-memory init --force".` });
  } else if (outdated.length > 0) {
    checks.push({ name: 'Hooks', status: 'warn', detail: `older command form for ${outdated.join(', ')}. Run "claude-session-memory init --force" to update them.` });
  } else {
    const files = [...new Set([...found.values()].map(h => h.file))];
    checks.push({ name: 'Hooks', status: 'ok', detail: `${found.size} installed (${files.join(', ')})` });
  }
  return { checks, found };
}

// Running doctor through npx (or an npm script) puts npx's cache and node_modules/.bin on PATH.
// Claude Code runs hooks without them, so a copy found there is not what hooks will start.
const TRANSIENT_BIN = /(?:^|\/)(?:_npx\/[^/]+\/)?node_modules\/\.bin\/?$/;

/** The claude-session-memory a hook's `command -v` would find, skipping npx and project-local copies. */
export function findGlobalBinary(searchPath: string): string | undefined {
  for (const dir of searchPath.split(path.delimiter)) {
    if (!dir || TRANSIENT_BIN.test(dir)) continue;
    const bin = path.join(dir, 'claude-session-memory');
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      if (fs.statSync(bin).isFile()) return bin;
    } catch { /* not here */ }
  }
  return undefined;
}

function checkGlobalInstall(version: string | undefined, searchPath: string): Check {
  const name = 'Global install';
  if (process.platform === 'win32') return { name, status: 'warn', detail: 'not checked on Windows' };
  const bin = findGlobalBinary(searchPath);
  if (!bin) {
    return {
      name,
      status: 'warn',
      detail: 'not installed globally, so every hook starts through npx (about 0.3-0.7s per edit, and longer when the npx cache is empty). Run "npm install -g claude-session-memory".',
    };
  }
  let globalVersion = 'unknown';
  try {
    globalVersion = execFileSync(bin, ['--version'], { encoding: 'utf-8', timeout: 10_000 }).trim();
  } catch { /* keep unknown */ }
  if (version && globalVersion !== 'unknown' && globalVersion !== version) {
    return { name, status: 'warn', detail: `${bin} is ${globalVersion}, this is ${version}. Hooks run the global one; update it with "npm install -g claude-session-memory".` };
  }
  return { name, status: 'ok', detail: `${bin} (${globalVersion})` };
}

function checkMcp(projectRoot: string, home: string): Check {
  const name = 'MCP server';
  if (readJson(path.join(projectRoot, '.mcp.json'))?.mcpServers?.['project-memory']) {
    return { name, status: 'ok', detail: 'registered in .mcp.json' };
  }
  const userName = `project-memory-${path.basename(projectRoot)}`;
  const claudeJson = readJson(path.join(home, '.claude.json'));
  if (claudeJson?.mcpServers?.[userName]) return { name, status: 'ok', detail: `registered at user scope as ${userName}` };
  if (claudeJson?.projects?.[projectRoot]?.mcpServers?.[userName] || claudeJson?.projects?.[projectRoot]?.mcpServers?.['project-memory']) {
    return { name, status: 'ok', detail: 'registered at local scope' };
  }
  return { name, status: 'warn', detail: 'not registered, so query_memory and the other tools are unavailable. Run "claude-session-memory init".' };
}

function checkApiKey(stored: boolean | undefined): Check {
  const name = 'Decision extraction';
  if (process.env.ANTHROPIC_API_KEY) return { name, status: 'ok', detail: 'ANTHROPIC_API_KEY is set' };
  if (stored) return { name, status: 'ok', detail: 'API key stored in project settings' };
  return { name, status: 'warn', detail: 'no Anthropic API key, so captured sessions are stored without extracting decisions' };
}

/** Run an installed hook command the way Claude Code would, against a copy of the database. */
function runHookCommand(command: string, payload: object, projectRoot: string): { ms: number; stdout: string; stderr: string; status: number | null; error?: string } {
  const started = Date.now();
  const res = spawnSync('sh', ['-c', command], {
    input: JSON.stringify(payload),
    encoding: 'utf-8',
    timeout: HOOK_RUN_TIMEOUT_MS,
    cwd: projectRoot,
    // DEBUG makes the hook report errors it otherwise swallows.
    env: { ...process.env, PROJECT_ROOT: projectRoot, CLAUDE_SESSION_MEMORY_DEBUG: '1' },
  });
  return { ms: Date.now() - started, stdout: res.stdout ?? '', stderr: res.stderr ?? '', status: res.status, error: res.error?.message };
}

async function checkHookRuns(found: Map<string, FoundHook>, db: DbInfo, projectRoot: string): Promise<Check[]> {
  if (!db.path || db.check.status === 'fail') return [];
  if (process.platform === 'win32') return [{ name: 'Hook run', status: 'warn', detail: 'not checked on Windows' }];
  const runs: Array<{ event: string; payload: object }> = [
    { event: 'SessionStart', payload: { hook_event_name: 'SessionStart', session_id: 'doctor', source: 'startup' } },
  ];
  if (db.sampleFile) {
    const file = path.isAbsolute(db.sampleFile) ? db.sampleFile : path.join(projectRoot, db.sampleFile);
    runs.push({ event: 'PreToolUse', payload: { hook_event_name: 'PreToolUse', session_id: 'doctor', tool_name: 'Edit', tool_input: { file_path: file } } });
  }

  // A throwaway project holding a copy of the database: the hook records what it showed, and
  // that must not land in the real database.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-doctor-'));
  const checks: Check[] = [];
  try {
    fs.mkdirSync(path.join(tmp, '.claude'));
    const { default: Database } = await import('better-sqlite3');
    const src = new Database(db.path, { readonly: true, fileMustExist: true });
    try {
      await src.backup(path.join(tmp, '.claude', 'project-memory.db'));
    } finally {
      src.close();
    }

    for (const { event, payload } of runs) {
      const hook = found.get(event);
      if (!hook) continue;
      const name = `${event} hook run`;
      const res = runHookCommand(hook.command, { ...payload, cwd: tmp }, tmp);
      if (res.error || res.status !== 0) {
        checks.push({ name, status: 'fail', detail: `exited ${res.status ?? 'without a status'} after ${res.ms}ms${res.error ? ` (${res.error})` : ''}` });
        continue;
      }
      const hookError = res.stderr.match(/claude-session-memory hook error: (.*)/)?.[1];
      if (hookError) {
        checks.push({ name, status: 'fail', detail: `failed silently: ${hookError}` });
        continue;
      }
      const out = res.stdout.trim();
      let detail: string;
      if (!out) {
        // A hook from before 0.6 cannot report errors, so an empty result may hide one.
        if (event === 'SessionStart' && (db.activeDecisions ?? 0) > 0) {
          checks.push({ name, status: 'warn', detail: `showed nothing in ${res.ms}ms although there are ${db.activeDecisions} active decisions. The hook may be failing; check the global install.` });
          continue;
        }
        detail = 'ran, nothing to show';
      } else {
        let ctx: unknown;
        try {
          ctx = JSON.parse(out)?.hookSpecificOutput?.additionalContext;
        } catch { /* reported below */ }
        if (typeof ctx !== 'string') {
          checks.push({ name, status: 'fail', detail: `printed output Claude Code cannot read: ${out.slice(0, 120)}` });
          continue;
        }
        const shown = (ctx.match(/#\d+/g) || []).length;
        detail = `showed ${shown} decision${shown === 1 ? '' : 's'}`;
      }
      const slow = event === 'PreToolUse' && res.ms > SLOW_EDIT_HOOK_MS;
      checks.push({ name, status: slow ? 'warn' : 'ok', detail: `${detail} in ${res.ms}ms${slow ? '; every edit waits this long' : ''}` });
    }
  } catch (error) {
    checks.push({ name: 'Hook run', status: 'fail', detail: (error as Error).message });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return checks;
}

export async function runDoctor(projectRoot: string, opts: DoctorOptions = {}): Promise<Check[]> {
  const home = opts.home ?? (process.env.HOME || os.homedir());
  const settingsFiles = [
    path.join(projectRoot, '.claude', 'settings.local.json'),
    path.join(projectRoot, '.claude', 'settings.json'),
    path.join(home, '.claude', 'settings.json'),
  ];

  const checks: Check[] = [checkNode(), await checkSqlite()];
  const db = await checkDatabase(projectRoot);
  checks.push(db.check);

  const promptRecall = findHook(settingsFiles, 'UserPromptSubmit') !== undefined;
  const hooks = checkHooks(settingsFiles, promptRecall);
  checks.push(...hooks.checks);
  checks.push(checkGlobalInstall(opts.version, opts.path ?? process.env.PATH ?? ''));
  checks.push(checkMcp(projectRoot, home));
  checks.push(checkApiKey(db.apiKeyStored));
  if (!opts.skipHookRun) checks.push(...await checkHookRuns(hooks.found, db, projectRoot));
  return checks;
}

const MARK: Record<CheckStatus, string> = { ok: '✓', warn: '!', fail: '✗' };

export function formatChecks(checks: Check[]): string {
  const width = Math.max(...checks.map(c => c.name.length));
  const lines = checks.map(c => `${MARK[c.status]} ${c.name.padEnd(width)}  ${c.detail}`);
  const fails = checks.filter(c => c.status === 'fail').length;
  const warns = checks.filter(c => c.status === 'warn').length;
  lines.push('', fails > 0 ? `${fails} problem${fails === 1 ? '' : 's'} to fix.` : warns > 0 ? 'Working, with warnings.' : 'All good.');
  return lines.join('\n') + '\n';
}
