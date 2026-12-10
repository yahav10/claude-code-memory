#!/usr/bin/env node
import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as readline from 'node:readline';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'url';
import { initDatabase, findProjectRoot } from './database.js';
import { handleGetStats } from './tools/get-stats.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- Init ---

interface InitOptions {
  scope: 'project' | 'global';
  force: boolean;
  registerUserMcp?: UserMcpRegistrar;
  /** Install the hooks that push decisions into context (default true). */
  pushHooks?: boolean;
  /** Also recall decisions on every prompt (default false; needs the local embedding model). */
  promptRecall?: boolean;
}

function homeDir(): string {
  return process.env.HOME || os.homedir();
}

function packageVersion(): string {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8')).version;
  } catch {
    return 'unknown';
  }
}

export const CAPTURE_COMMAND = 'npx -y claude-session-memory capture';
// Claude Code gives all SessionEnd hooks a shared 1.5s budget by default and cancels anything
// slower. `capture` itself only reads the payload and hands off to a detached worker, but the
// npx launch alone can exceed 1.5s, so the hook raises its own timeout (max honored is 60s).
export const CAPTURE_HOOK_TIMEOUT_SEC = 30;
// Matches every capture hook this tool has ever installed (pre-0.4.1 had no timeout).
const CAPTURE_HOOK_PATTERN = /claude-session-memory\s+capture/;

export interface HookSpec {
  event: string;
  command: string;
  timeout: number;
  matcher?: string;
}

/**
 * Add one hook to a Claude Code settings file, replacing any hook of ours for the same event
 * (including ones written by older versions) and leaving every other hook and setting alone.
 * Idempotent.
 */
export function ensureHook(settingsPath: string, spec: HookSpec): void {
  const settings: any = {};
  if (fs.existsSync(settingsPath)) {
    const raw = fs.readFileSync(settingsPath, 'utf-8');
    if (raw.trim() !== '') {
      try {
        Object.assign(settings, JSON.parse(raw));
      } catch (error) {
        // Rewriting from scratch would silently drop the user's permissions and other settings.
        throw new Error(`Could not parse ${settingsPath} (${(error as Error).message}). Fix the JSON and run init again. That file was left unchanged.`);
      }
    }
  }

  if (!settings.hooks) settings.hooks = {};
  if (!Array.isArray(settings.hooks[spec.event])) settings.hooks[spec.event] = [];

  const ours = spec.event === 'SessionEnd'
    ? CAPTURE_HOOK_PATTERN
    : new RegExp(`claude-session-memory\\S*\\s+hook\\s+${spec.event}\\b`);
  const isOurs = (h: any) => typeof h?.command === 'string' && ours.test(h.command);
  settings.hooks[spec.event] = settings.hooks[spec.event].flatMap((group: any) => {
    if (!Array.isArray(group?.hooks) || !group.hooks.some(isOurs)) return [group];
    const rest = group.hooks.filter((h: any) => !isOurs(h));
    return rest.length > 0 ? [{ ...group, hooks: rest }] : [];
  });

  const group: any = { hooks: [{ type: 'command', command: spec.command, timeout: spec.timeout }] };
  if (spec.matcher) group.matcher = spec.matcher;
  settings.hooks[spec.event].push(group);

  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
}

/**
 * Install a SessionEnd hook that auto-captures the just-ended session into memory.
 */
export function ensureSessionEndHook(settingsPath: string): void {
  ensureHook(settingsPath, { event: 'SessionEnd', command: CAPTURE_COMMAND, timeout: CAPTURE_HOOK_TIMEOUT_SEC });
}

// Runs on every file edit, so it must be fast. A global install starts in ~50ms; plain `npx -y`
// checks the registry on every call (~1.1-1.6s). --prefer-offline reuses the npx cache (~0.4-0.7s)
// and still downloads when nothing is cached. No absolute paths: project settings are committed.
// The agent is passed as an environment variable, not a flag: a global install older than the
// hook would reject an unknown flag and fail every session, but ignores an unknown variable.
const hookCommand = (event: string, env = '') => {
  const pre = env ? `${env} ` : '';
  return `command -v claude-session-memory >/dev/null 2>&1 && ${pre}exec claude-session-memory hook ${event} || ${pre}exec npx --prefer-offline -y claude-session-memory hook ${event}`;
};

/** Hooks that push decisions into Claude's context. UserPromptSubmit is opt-in (it runs on every prompt). */
export function pushHookSpecs(opts: { promptRecall: boolean }): HookSpec[] {
  const specs: HookSpec[] = [
    { event: 'SessionStart', command: hookCommand('SessionStart'), timeout: 15 },
    { event: 'PreToolUse', command: hookCommand('PreToolUse'), timeout: 15, matcher: 'Edit|Write|MultiEdit|NotebookEdit' },
    { event: 'PreCompact', command: hookCommand('PreCompact'), timeout: 15 },
    { event: 'PostCompact', command: hookCommand('PostCompact'), timeout: 15 },
  ];
  if (opts.promptRecall) {
    specs.push({ event: 'UserPromptSubmit', command: hookCommand('UserPromptSubmit'), timeout: 20 });
  }
  return specs;
}

export function installPushHooks(settingsPath: string, opts: { promptRecall: boolean }): void {
  for (const spec of pushHookSpecs(opts)) ensureHook(settingsPath, spec);
}

// --- Other agents (Codex, Cursor) ---
// Session-start recall only, plus pre-edit recall for Codex, whose PreToolUse can add context.
// Cursor's only hook that adds context is sessionStart (it has no pre-edit context hook).
// Sessions in these agents are not captured: their transcripts are not Claude Code transcripts.

export type AgentHost = 'codex' | 'cursor';

export function agentHooksPath(host: AgentHost): string {
  if (host === 'codex') return path.join(process.env.CODEX_HOME || path.join(homeDir(), '.codex'), 'hooks.json');
  return path.join(homeDir(), '.cursor', 'hooks.json');
}

interface AgentHookEntry {
  event: string; // the agent's own event name
  ourEvent: string; // the `hook <event>` we run
  matcher?: string;
}

const AGENT_HOOKS: Record<AgentHost, AgentHookEntry[]> = {
  codex: [
    { event: 'SessionStart', ourEvent: 'SessionStart' },
    // apply_patch is Codex's edit tool; Codex also lets Edit|Write match it.
    { event: 'PreToolUse', ourEvent: 'PreToolUse', matcher: 'apply_patch' },
  ],
  cursor: [{ event: 'sessionStart', ourEvent: 'SessionStart' }],
};

const isPlainObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

function readHooksFile(file: string): any {
  if (!fs.existsSync(file)) return {};
  const raw = fs.readFileSync(file, 'utf-8');
  if (raw.trim() === '') return {};
  let config: unknown;
  try {
    config = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Could not parse ${file} (${(error as Error).message}). Fix the JSON and run again. That file was left unchanged.`);
  }
  // Anything but { hooks: { event: [...] } } is a shape we would lose data rewriting.
  const unexpected = !isPlainObject(config)
    || (config.hooks !== undefined && !isPlainObject(config.hooks))
    || (isPlainObject(config.hooks) && Object.values(config.hooks).some(v => !Array.isArray(v)));
  if (unexpected) {
    throw new Error(`${file} is not in the expected { "hooks": { "<event>": [ ... ] } } shape. That file was left unchanged.`);
  }
  return config;
}

/**
 * Add (or with `remove`, take out) our hooks in Codex's or Cursor's user hooks file, keeping every
 * other hook. Idempotent. Returns the file written.
 */
export function installAgentHooks(host: AgentHost, opts: { remove?: boolean } = {}): string {
  if (process.platform === 'win32') throw new Error('agent hooks use a POSIX shell command and are not supported on Windows yet');
  const file = agentHooksPath(host);
  if (opts.remove && !fs.existsSync(file)) return file;
  const config = readHooksFile(file);
  if (host === 'cursor' && config.version === undefined) config.version = 1;
  if (!config.hooks || typeof config.hooks !== 'object') config.hooks = {};

  for (const entry of AGENT_HOOKS[host]) {
    const ours = new RegExp(`claude-session-memory\\S*\\s+hook\\s+${entry.ourEvent}\\b`);
    const isOurs = (h: any) => typeof h?.command === 'string' && ours.test(h.command);
    const list: any[] = Array.isArray(config.hooks[entry.event]) ? config.hooks[entry.event] : [];
    // Codex reads Claude Code's output format, so only Cursor needs to be told who is calling.
    const command = hookCommand(entry.ourEvent, host === 'cursor' ? 'CLAUDE_SESSION_MEMORY_HOST=cursor' : '');
    let next: any[];
    if (host === 'cursor') {
      // Cursor: a flat list of { command, timeout } per event.
      next = list.filter(h => !isOurs(h));
      if (!opts.remove) next.push({ command, timeout: 15 });
    } else {
      // Codex: Claude Code's shape, matcher groups holding handlers.
      next = list.flatMap(group => {
        if (!Array.isArray(group?.hooks) || !group.hooks.some(isOurs)) return [group];
        const rest = group.hooks.filter((h: any) => !isOurs(h));
        return rest.length > 0 ? [{ ...group, hooks: rest }] : [];
      });
      if (!opts.remove) {
        const group: any = { hooks: [{ type: 'command', command, timeout: 15, statusMessage: 'Loading project decisions' }] };
        if (entry.matcher) group.matcher = entry.matcher;
        next.push(group);
      }
    }
    if (next.length > 0) config.hooks[entry.event] = next;
    else delete config.hooks[entry.event];
  }

  // Write a temp file and rename it, so an interrupted run never leaves a half-written file.
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return file;
}

/** Registers a user-scope MCP server. Injectable so tests don't touch the real Claude config. */
export type UserMcpRegistrar = (name: string, config: Record<string, unknown>) => void;

/**
 * User-scope MCP servers live in ~/.claude.json, which Claude Code rewrites constantly, so go
 * through its own CLI rather than editing that file. (`mcpServers` in ~/.claude/settings.json,
 * which older versions of this tool wrote, is ignored by Claude Code.)
 */
export const registerUserMcpViaClaudeCli: UserMcpRegistrar = (name, config) => {
  try {
    execFileSync('claude', ['mcp', 'remove', '--scope', 'user', name], { stdio: 'ignore' });
  } catch { /* not registered yet */ }
  execFileSync('claude', ['mcp', 'add-json', '--scope', 'user', name, JSON.stringify(config)], {
    stdio: 'pipe',
  });
};

/** Remove the dead `mcpServers` entry that pre-0.4.1 global init wrote into settings.json. */
function removeLegacySettingsMcpEntry(settingsPath: string, name: string): void {
  if (!fs.existsSync(settingsPath)) return;
  let settings: any;
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
  } catch {
    return; // never rewrite a settings file we can't parse
  }
  if (!settings?.mcpServers || !(name in settings.mcpServers)) return;
  delete settings.mcpServers[name];
  if (Object.keys(settings.mcpServers).length === 0) delete settings.mcpServers;
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
}

export function runInit(projectRoot: string, options: InitOptions): void {
  const claudeDir = path.join(projectRoot, '.claude');
  const dbPath = path.join(claudeDir, 'project-memory.db');
  const mcpJsonPath = path.join(projectRoot, '.mcp.json');

  // Check existing init
  if (!options.force && fs.existsSync(dbPath) && fs.existsSync(mcpJsonPath)) {
    throw new Error('Already initialized. Use --force to reinitialize.');
  }

  // 1. Create .claude directory
  fs.mkdirSync(claudeDir, { recursive: true });

  // 2. Initialize database
  const db = initDatabase(dbPath);
  db.close();

  // 3. Create .gitignore
  const gitignorePath = path.join(claudeDir, '.gitignore');
  fs.writeFileSync(gitignorePath, '*.db\n*.db-journal\n*.db-wal\n*.db-shm\n');

  // 4. Write MCP server registration
  if (options.scope === 'project') {
    const mcpConfig: any = {};
    if (fs.existsSync(mcpJsonPath)) {
      try {
        Object.assign(mcpConfig, JSON.parse(fs.readFileSync(mcpJsonPath, 'utf-8')));
      } catch { /* start fresh */ }
    }
    if (!mcpConfig.mcpServers) mcpConfig.mcpServers = {};
    mcpConfig.mcpServers['project-memory'] = {
      command: 'npx',
      args: ['claude-session-memory', 'serve'],
      env: { PROJECT_ROOT: projectRoot },
    };
    fs.writeFileSync(mcpJsonPath, JSON.stringify(mcpConfig, null, 2) + '\n');
  } else {
    const name = `project-memory-${path.basename(projectRoot)}`;
    const config = {
      type: 'stdio',
      command: 'npx',
      args: ['claude-session-memory', 'serve'],
      env: { PROJECT_ROOT: projectRoot },
    };
    const register = options.registerUserMcp ?? registerUserMcpViaClaudeCli;
    try {
      register(name, config);
    } catch (error) {
      throw new Error(
        `Could not register the MCP server with Claude Code (${(error as Error).message}). ` +
        `Register it manually:\n  claude mcp add-json --scope user ${name} '${JSON.stringify(config)}'`,
      );
    }
    removeLegacySettingsMcpEntry(path.join(homeDir(), '.claude', 'settings.json'), name);
  }

  // 4b. Install SessionEnd hook for automatic decision capture.
  // Project scope → committed project settings; global scope → user settings (one hook,
  // routed to the right project DB via the hook payload's cwd).
  const hookSettingsPath = options.scope === 'project'
    ? path.join(claudeDir, 'settings.json')
    : path.join(homeDir(), '.claude', 'settings.json');
  ensureSessionEndHook(hookSettingsPath);

  // 4c. Hooks that push decisions into context (session start, before edits, around compaction).
  const promptRecall = options.promptRecall ?? false;
  if (options.pushHooks ?? true) {
    installPushHooks(hookSettingsPath, { promptRecall });
  }
  const settingsDb = initDatabase(dbPath);
  settingsDb.prepare(`
    INSERT INTO settings (key, value) VALUES ('prompt_recall', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
  `).run(promptRecall ? 'on' : 'off');
  settingsDb.close();

  // 5. Create memory-instructions.md
  const templatePath = path.join(__dirname, '..', 'templates', 'memory-instructions.md');
  const instructionsPath = path.join(claudeDir, 'memory-instructions.md');
  fs.copyFileSync(templatePath, instructionsPath);

  // 5b. /decide slash command. Never overwrite: the user may have edited it. Under global scope
  // every project's server loads in every session, so the command names this project's server.
  const decideCommandPath = path.join(claudeDir, 'commands', 'decide.md');
  if (!fs.existsSync(decideCommandPath)) {
    const serverName = options.scope === 'project' ? 'project-memory' : `project-memory-${path.basename(projectRoot)}`;
    const template = fs.readFileSync(path.join(__dirname, '..', 'templates', 'commands', 'decide.md'), 'utf-8');
    fs.mkdirSync(path.dirname(decideCommandPath), { recursive: true });
    fs.writeFileSync(decideCommandPath, template.replaceAll('{{MCP_SERVER}}', serverName));
  }

  // 6. Update CLAUDE.md
  const claudeMdPath = path.join(projectRoot, 'CLAUDE.md');
  const snippetPath = path.join(__dirname, '..', 'templates', 'claude-md-snippet.md');
  const snippet = fs.readFileSync(snippetPath, 'utf-8');

  if (fs.existsSync(claudeMdPath)) {
    const existing = fs.readFileSync(claudeMdPath, 'utf-8');
    if (!existing.includes('## Project Memory')) {
      fs.appendFileSync(claudeMdPath, '\n\n' + snippet);
    }
  } else {
    fs.writeFileSync(claudeMdPath, `# ${path.basename(projectRoot)}\n\n${snippet}`);
  }
}

// --- Export ---

export function runExport(projectRoot: string, format: string, outputPath?: string): void {
  const dbPath = path.join(projectRoot, '.claude', 'project-memory.db');
  if (!fs.existsSync(dbPath)) {
    throw new Error('No project memory database found. Run "claude-session-memory init" first.');
  }

  const db = initDatabase(dbPath);

  const decisions = db.prepare(`
    SELECT d.*, GROUP_CONCAT(df.file_path, ';') as files
    FROM decisions d
    LEFT JOIN decision_files df ON d.id = df.decision_id
    GROUP BY d.id
    ORDER BY d.created_at
  `).all() as any[];

  for (const d of decisions) delete d.embedding; // binary blob, not useful in exports

  const sessions = db.prepare('SELECT * FROM sessions ORDER BY started_at').all();

  const ext = format === 'markdown' ? 'md' : format;
  const outPath = outputPath || `project-memory-export.${ext}`;

  if (format === 'json') {
    const data = { version: '1.0', exported_at: new Date().toISOString(), decisions, sessions };
    fs.writeFileSync(outPath, JSON.stringify(data, null, 2));
  } else if (format === 'markdown') {
    let md = '# Project Memory Export\n\n';
    md += `Exported: ${new Date().toISOString()}\n\n`;

    for (const status of ['active', 'deprecated', 'superseded']) {
      const filtered = decisions.filter(d => d.status === status);
      if (filtered.length === 0) continue;
      md += `## ${status.charAt(0).toUpperCase() + status.slice(1)} Decisions\n\n`;
      for (const d of filtered) {
        md += `### ${d.title}\n`;
        md += `**Decision**: ${d.decision}\n`;
        if (d.rationale?.trim()) md += `**Rationale**: ${d.rationale}\n`;
        if (d.alternatives) md += `**Alternatives**: ${d.alternatives}\n`;
        if (d.consequences) md += `**Consequences**: ${d.consequences}\n`;
        if (d.files) md += `**Files**: ${d.files}\n`;
        if (d.tags) md += `**Tags**: ${d.tags}\n`;
        md += `**Date**: ${d.created_at}\n\n`;
      }
    }
    fs.writeFileSync(outPath, md);
  } else if (format === 'csv') {
    const headers = 'id,title,context,decision,rationale,alternatives,consequences,status,tags,files,created_at,session_id';
    const rows = decisions.map(d => {
      const fields = [
        d.id, d.title, d.context || '', d.decision, d.rationale,
        (d.alternatives || '').replace(/"/g, '""'),
        d.consequences || '', d.status,
        (d.tags || '').replace(/"/g, '""'),
        d.files || '', d.created_at, d.session_id || '',
      ];
      return fields.map(f => `"${String(f).replace(/"/g, '""')}"`).join(',');
    });
    fs.writeFileSync(outPath, headers + '\n' + rows.join('\n'));
  }

  db.close();
  console.log(`Exported ${decisions.length} decisions to ${outPath}`);
}

// --- Import ---

export function runImport(projectRoot: string, filePath: string): void {
  const dbPath = path.join(projectRoot, '.claude', 'project-memory.db');
  if (!fs.existsSync(dbPath)) {
    throw new Error('No project memory database found. Run "claude-session-memory init" first.');
  }

  const raw = fs.readFileSync(filePath, 'utf-8');
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON file');
  }

  if (!data.version || !Array.isArray(data.decisions)) {
    throw new Error('Invalid export format: missing version or decisions array');
  }

  const db = initDatabase(dbPath);
  let imported = 0;
  let skipped = 0;

  // Import sessions
  if (Array.isArray(data.sessions)) {
    const insertSession = db.prepare(`
      INSERT OR IGNORE INTO sessions (id, started_at, ended_at, summary, decision_count)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const s of data.sessions) {
      insertSession.run(s.id, s.started_at, s.ended_at, s.summary, s.decision_count || 0);
    }
  }

  // Import decisions
  const findDuplicate = db.prepare(
    'SELECT id FROM decisions WHERE title = ? AND decision = ? AND created_at = ?'
  );
  const insertDecision = db.prepare(`
    INSERT INTO decisions (title, context, decision, rationale, alternatives, consequences, status, superseded_by, created_at, created_by, session_id, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertFile = db.prepare(
    'INSERT OR IGNORE INTO decision_files (decision_id, file_path) VALUES (?, ?)'
  );

  const sessionExists = db.prepare('SELECT 1 FROM sessions WHERE id = ?');
  const setSupersededBy = db.prepare('UPDATE decisions SET superseded_by = ? WHERE id = ?');

  // Ids in the file belong to the exporting machine. Map each one to this machine's row (new or
  // duplicate), then resolve superseded_by in a second pass, once every target has a local id.
  const localId = new Map<number, number>();
  const pendingSupersede: Array<{ row: number; target: number }> = [];

  db.transaction(() => {
    for (const d of data.decisions) {
      const existing = findDuplicate.get(d.title, d.decision, d.created_at) as { id: number } | undefined;
      if (existing) {
        if (d.id != null) localId.set(d.id, existing.id);
        skipped++;
        continue;
      }

      const sessionId = d.session_id && sessionExists.get(d.session_id) ? d.session_id : null;
      const result = insertDecision.run(
        d.title, d.context, d.decision, d.rationale, d.alternatives,
        d.consequences, d.status || 'active', null,
        d.created_at, d.created_by, sessionId, d.tags,
      );
      const row = Number(result.lastInsertRowid);
      if (d.id != null) localId.set(d.id, row);
      if (d.superseded_by != null) pendingSupersede.push({ row, target: d.superseded_by });

      // Import file links
      if (d.files && typeof d.files === 'string') {
        for (const fp of d.files.split(';')) {
          if (fp.trim()) insertFile.run(row, fp.trim());
        }
      }

      imported++;
    }

    // A target missing from the export stays NULL rather than pointing at an unrelated local row.
    for (const { row, target } of pendingSupersede) {
      setSupersededBy.run(localId.get(target) ?? null, row);
    }
  })();

  db.close();
  console.log(`Imported ${imported} decisions, skipped ${skipped} duplicates.`);
}

// --- Stats ---

export function runStats(projectRoot: string): void {
  const dbPath = path.join(projectRoot, '.claude', 'project-memory.db');
  if (!fs.existsSync(dbPath)) {
    throw new Error('No project memory database found. Run "claude-session-memory init" first.');
  }

  const db = initDatabase(dbPath);
  const stats = handleGetStats(db);
  db.close();

  console.log('Project Memory Statistics');
  console.log('─'.repeat(40));
  let line = `Decisions:  ${stats.totalDecisions} total`;
  if (stats.totalDecisions > 0) {
    line += ` (${stats.active} active, ${stats.deprecated} deprecated, ${stats.superseded} superseded)`;
  }
  console.log(line);
  console.log(`Sessions:   ${stats.totalSessions}`);
  console.log(`Last activity: ${stats.lastActivity || 'none'}`);
  if (stats.topTags.length > 0) {
    console.log(`Top tags:   ${stats.topTags.map(t => `${t.tag} (${t.count})`).join(', ')}`);
  }
}

// --- CLI Entry Point ---

async function promptChoice(question: string, choices: string[], defaultIdx: number): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const choiceStr = choices.map((c, i) => `${i === defaultIdx ? `[${c}]` : c}`).join(' / ');
  return new Promise((resolve) => {
    rl.question(`${question} ${choiceStr}: `, (answer) => {
      rl.close();
      const trimmed = answer.trim().toLowerCase();
      if (!trimmed) return resolve(choices[defaultIdx]);
      const match = choices.find(c => c.toLowerCase().startsWith(trimmed));
      resolve(match || choices[defaultIdx]);
    });
  });
}

const program = new Command();

program
  .name('claude-session-memory')
  .description('Persistent project memory for Claude Code')
  .version(packageVersion());

program
  .command('init')
  .description('Initialize project memory in the current project')
  .option('--force', 'Force reinitialize even if already set up', false)
  .option('--scope <scope>', 'MCP registration scope: project or global')
  .option('--no-push-hooks', 'Do not install the hooks that inject decisions into Claude\'s context')
  .option('--prompt-recall', 'Also recall decisions on every prompt (needs the local embedding model)', false)
  .action(async (opts) => {
    const projectRoot = findProjectRoot();
    let scope = opts.scope;

    if (!scope) {
      scope = await promptChoice(
        'MCP server registration scope?',
        ['project', 'global'],
        0,
      );
    }

    try {
      runInit(projectRoot, {
        scope,
        force: opts.force,
        pushHooks: opts.pushHooks,
        promptRecall: opts.promptRecall,
      });
      console.log('\nProject memory initialized successfully!');
      console.log(`  Database: ${path.join(projectRoot, '.claude', 'project-memory.db')}`);
      console.log(`  MCP config: ${scope === 'project' ? '.mcp.json' : 'user scope (claude mcp list)'}`);
      console.log('\n  Restart Claude Code to activate the memory system.');
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exit(1);
    }
  });

program
  .command('export')
  .description('Export decisions to a file')
  .option('--format <format>', 'Output format: json, markdown, csv', 'json')
  .option('--output <path>', 'Output file path')
  .action((opts) => {
    try {
      runExport(findProjectRoot(), opts.format, opts.output);
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exit(1);
    }
  });

program
  .command('import <file>')
  .description('Import decisions from a JSON export file')
  .action((file) => {
    try {
      runImport(findProjectRoot(), file);
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exit(1);
    }
  });

program
  .command('stats')
  .description('Show project memory statistics')
  .action(() => {
    try {
      runStats(findProjectRoot());
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exit(1);
    }
  });

const splitList = (value?: string): string[] =>
  (value ?? '').split(',').map(s => s.trim()).filter(Boolean);

program
  .command('decide <text...>')
  .description('Record a decision by hand (no API key needed)')
  .option('--why <text>', 'Why it was decided')
  .option('--title <text>', 'Short title (default: the first sentence)')
  .option('--files <list>', 'Comma-separated files the decision applies to')
  .option('--tags <list>', 'Comma-separated tags')
  .action(async (words: string[], opts: { why?: string; title?: string; files?: string; tags?: string }) => {
    try {
      const { runDecide } = await import('./decide.js');
      const result = runDecide(process.env.PROJECT_ROOT || findProjectRoot(), {
        text: words.join(' '),
        why: opts.why,
        title: opts.title,
        // Relative paths mean relative to where the user typed the command, not the project root.
        files: splitList(opts.files).map(f => path.resolve(f)),
        tags: splitList(opts.tags),
      });
      const lines = [`Saved #${result.id}: ${result.title}`];
      if (result.autoSuperseded) lines.push(`Replaced #${result.autoSuperseded.join(', #')} (very similar).`);
      for (const s of result.similarDecisions ?? []) lines.push(`Similar: #${s.id} ${s.title}`);
      process.stdout.write(lines.join('\n') + '\n');
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  });

program
  .command('agent-hooks <agent>')
  .description('Recall decisions in Codex or Cursor too: installs their session-start hook (and Codex\'s pre-edit hook) in your user hooks file')
  .option('--remove', 'Remove our hooks from that file instead')
  .action((agent: string, opts) => {
    try {
      if (agent !== 'codex' && agent !== 'cursor') throw new Error('agent must be "codex" or "cursor"');
      const file = installAgentHooks(agent, { remove: opts.remove });
      const next = opts.remove
        ? ''
        : agent === 'codex'
          ? ' Open Codex and run /hooks to review and trust them; Codex skips hooks until you do.'
          : ' Restart Cursor to load them. Not yet tested in a live Cursor session: if no decisions appear at the start of a chat, tell us.';
      process.stdout.write(`${opts.remove ? 'Removed our hooks from' : 'Installed hooks in'} ${file}.${next}\n` +
        (opts.remove ? '' : 'Sessions in this agent are not captured; decisions still come from Claude Code sessions.\n'));
    } catch (error) {
      process.stderr.write(`Error: ${(error as Error).message}\n`);
      process.exit(1);
    }
  });

program
  .command('doctor')
  .description('Check that memory, hooks and the MCP server are set up and working (changes nothing)')
  .option('--json', 'Print the checks as JSON')
  .action(async (opts) => {
    const { runDoctor, formatChecks } = await import('./doctor.js');
    const checks = await runDoctor(process.env.PROJECT_ROOT || findProjectRoot(), { version: packageVersion() });
    process.stdout.write(opts.json ? JSON.stringify(checks, null, 2) + '\n' : formatChecks(checks));
    if (checks.some(c => c.status === 'fail')) process.exitCode = 1;
  });

program
  .command('web')
  .description('Start the web dashboard')
  .option('-p, --port <number>', 'Server port', '3847')
  .option('--no-open', 'Do not auto-open browser')
  .action(async (opts) => {
    const { startWebServer } = await import('./web/server.js');

    const root = findProjectRoot();
    const dbPath = path.join(root, '.claude', 'project-memory.db');
    const db = initDatabase(dbPath);

    await startWebServer({ db, dbPath }, {
      port: parseInt(opts.port, 10),
      open: opts.open !== false,
    });
  });

program
  .command('import-sessions')
  .description('Import past Claude Code sessions from JSONL files')
  .option('--dry-run', 'Show what would be imported without writing to DB')
  .option('--skip-extraction', 'Only import session metadata, skip AI decision extraction')
  .option('--api-key <key>', 'Anthropic API key (defaults to ANTHROPIC_API_KEY)')
  .option('--concurrency <n>', 'Parallel AI extraction requests', '3')
  .action(async (opts) => {
    const root = findProjectRoot();
    const dbPath = path.join(root, '.claude', 'project-memory.db');
    const db = initDatabase(dbPath);

    const homeDir = process.env.HOME || os.homedir();
    const projectsDir = path.join(homeDir, '.claude', 'projects');

    if (opts.dryRun) {
      const { scanForSessions } = await import('./import/scanner.js');
      const existingRows = db.prepare('SELECT id FROM sessions').all() as Array<{ id: string }>;
      const importedIds = new Set(existingRows.map(r => r.id));
      const result = await scanForSessions(projectsDir, importedIds);

      console.log(`\nScan Results:`);
      console.log(`  Total sessions found: ${result.totalFound}`);
      console.log(`  New (not yet imported): ${result.newSessions}`);
      console.log(`  Already imported: ${result.alreadyImported}`);
      console.log(`\nProjects:`);
      for (const p of result.projects) {
        console.log(`  ${p.dirName}: ${p.sessionCount} sessions (${p.newCount} new)`);
      }
      db.close();
      return;
    }

    const { runImportPipeline } = await import('./import/pipeline.js');
    await runImportPipeline({
      db,
      projectsDir,
      skipExtraction: opts.skipExtraction,
      concurrency: parseInt(opts.concurrency, 10),
      apiKey: opts.apiKey,
      onProgress: (p) => {
        if (p.phase === 'scan') console.log(p.message);
        else if (p.phase === 'metadata') process.stdout.write(`\r  Importing sessions... ${p.current}/${p.total}`);
        else if (p.phase === 'extraction') process.stdout.write(`\r  Extracting decisions... ${p.current}/${p.total}`);
        else if (p.phase === 'done') {
          console.log(`\n\n  Import complete: ${p.sessionsImported} sessions, ${p.decisionsExtracted} decisions added.`);
        }
      },
    });

    db.close();
  });

program
  .command('workspace-setup [dir]')
  .description('Set up shared context memory across all sub-projects in a workspace')
  .option('--dry-run', 'Show what would be linked without making changes')
  .option('--force', 'Overwrite existing .mcp.json in sub-projects')
  .action(async (dir, opts) => {
    const { runWorkspaceSetup } = await import('./workspace-setup.js');
    try {
      runWorkspaceSetup(dir || process.cwd(), opts);
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exit(1);
    }
  });

program
  .command('sync-claudemd')
  .description('Sync active decisions into CLAUDE.md')
  .action(async () => {
    try {
      const root = findProjectRoot();
      const dbPath = path.join(root, '.claude', 'project-memory.db');
      if (!fs.existsSync(dbPath)) {
        throw new Error('No project memory database found. Run "claude-session-memory init" first.');
      }
      const db = initDatabase(dbPath);
      const { syncClaudeMd } = await import('./utils/claudemd-sync.js');
      const result = syncClaudeMd(root, db);
      db.close();

      console.log(`CLAUDE.md updated with ${result.decisionsCount} active decision(s)`);
      console.log(`  Path: ${path.join(root, 'CLAUDE.md')}`);
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exit(1);
    }
  });

program
  .command('hook <event>')
  .description('Claude Code hook entry point: reads the hook payload on stdin, prints context for Claude (called by hooks, not by hand)')
  .option('--foreground', 'Run PostCompact extraction in this process instead of a detached worker')
  .option('--host <agent>', 'Agent running the hook: claude (default), codex or cursor (or set CLAUDE_SESSION_MEMORY_HOST)')
  // Hooks must never fail a session: an option this version does not know is ignored, not an error.
  .allowUnknownOption()
  .allowExcessArguments()
  .action(async (event: string, opts) => {
    // Hooks must never break or slow a session: any failure prints nothing and exits 0.
    try {
      const { runHook, HOOK_EVENTS, HOOK_HOSTS } = await import('./hooks.js');
      if (!(HOOK_EVENTS as string[]).includes(event)) return;
      const chunks: Buffer[] = [];
      if (!process.stdin.isTTY) for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      const payload = raw ? JSON.parse(raw) : {};
      const wanted = opts.host ?? process.env.CLAUDE_SESSION_MEMORY_HOST;
      const host = (HOOK_HOSTS as string[]).includes(wanted) ? wanted : 'claude';
      const out = await runHook(event as any, payload, { foreground: opts.foreground, host });
      if (out) process.stdout.write(out + '\n');
    } catch (error) {
      // Silent by design; `doctor` sets CLAUDE_SESSION_MEMORY_DEBUG=1 to see why.
      const { reportHookError } = await import('./hooks.js');
      reportHookError(error);
    }
  });

program
  .command('capture')
  .description('Capture the just-ended session into memory (called by the SessionEnd hook)')
  .option('--transcript <path>', 'Transcript path (defaults to the hook payload on stdin)')
  .option('--skip-extraction', 'Store session metadata only, skip AI decision extraction')
  .option('--cwd <dir>', 'Directory used to locate the project (defaults to the hook payload cwd)')
  .option('--foreground', 'Run the capture in this process instead of a detached worker')
  .action(async (opts) => {
    // Never break Claude Code: any failure here exits 0 silently.
    try {
      let transcriptPath: string | undefined = opts.transcript;
      let cwd: string = opts.cwd || process.cwd();

      // Claude Code pipes hook JSON ({ transcript_path, cwd, ... }) on stdin.
      if (!opts.transcript && !process.stdin.isTTY) {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
        const raw = Buffer.concat(chunks).toString('utf-8').trim();
        if (raw) {
          try {
            const payload = JSON.parse(raw);
            transcriptPath = payload.transcript_path;
            if (payload.cwd && !opts.cwd) cwd = payload.cwd;
          } catch { /* not JSON; nothing to capture */ }
        }
      }

      if (!transcriptPath || !fs.existsSync(transcriptPath)) return;

      // The SessionEnd hook is cancelled once its time budget runs out, which a Haiku call
      // easily exceeds. Hand the real work to a detached worker and return immediately.
      if (!opts.foreground) {
        const args = [__filename, 'capture', '--foreground', '--transcript', transcriptPath, '--cwd', cwd];
        if (opts.skipExtraction) args.push('--skip-extraction');
        spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).unref();
        return;
      }

      const { findProjectRootFrom } = await import('./database.js');
      const root = process.env.PROJECT_ROOT || findProjectRootFrom(cwd);
      const dbPath = path.join(root, '.claude', 'project-memory.db');
      if (!fs.existsSync(dbPath)) return; // project not initialized

      const db = initDatabase(dbPath);

      const row = db.prepare("SELECT value FROM settings WHERE key = 'anthropic_api_key'").get() as { value?: string } | undefined;
      const apiKey = row?.value || process.env.ANTHROPIC_API_KEY;

      const { captureSession } = await import('./import/capture.js');
      const result = await captureSession({
        db,
        transcriptPath,
        apiKey,
        skipExtraction: opts.skipExtraction || !apiKey,
      });
      db.close();

      if (result.status === 'captured') {
        console.error(`[project-memory] Captured session ${result.sessionId?.slice(0, 8)} (${result.decisionsExtracted} decisions)`);
      }
    } catch (error) {
      console.error(`[project-memory] capture skipped: ${(error as Error).message}`);
    }
  });

program
  .command('reindex')
  .description('Build semantic-search embeddings for decisions that lack them')
  .action(async () => {
    try {
      const root = findProjectRoot();
      const dbPath = path.join(root, '.claude', 'project-memory.db');
      if (!fs.existsSync(dbPath)) {
        throw new Error('No project memory database found. Run "claude-session-memory init" first.');
      }
      const db = initDatabase(dbPath);
      const { ensureEmbeddings, embeddingsAvailable } = await import('./utils/embeddings.js');

      if (!(await embeddingsAvailable())) {
        console.error('Semantic search unavailable: install the optional dependency with "npm i @xenova/transformers".');
        db.close();
        process.exit(1);
      }

      let total = 0;
      process.stdout.write('  Embedding decisions...');
      // ensureEmbeddings is batched; loop until the backlog is drained.
      for (let n = await ensureEmbeddings(db); n > 0; n = await ensureEmbeddings(db)) {
        total += n;
        process.stdout.write(`\r  Embedding decisions... ${total}`);
      }
      db.close();
      console.log(`\n  Done. Embedded ${total} decision(s).`);
    } catch (error) {
      console.error(`Error: ${(error as Error).message}`);
      process.exit(1);
    }
  });

program
  .command('serve')
  .description('Start the MCP server (called by Claude Code)')
  .action(async () => {
    // Dynamic import to avoid loading MCP SDK for other commands
    await import('./server.js');
  });

// Only parse when run as CLI entry point (not when imported in tests)
export { program };

const isMainModule = process.argv[1] && (
  process.argv[1].endsWith('/cli.js') ||
  process.argv[1].endsWith('/claude-session-memory')
);
if (isMainModule) {
  program.parse();
}
