import * as fs from 'fs';
import * as path from 'path';
import { initDatabase } from './database.js';
import { handleSaveDecision, type SaveDecisionResult } from './tools/save-decision.js';

// Record a decision by hand: no transcript, no extraction, no API key.

/** Session row that owns every decision saved with `decide`. */
export const MANUAL_SESSION_ID = 'manual';

export interface DecideOptions {
  text: string;
  why?: string;
  title?: string;
  files?: string[];
  tags?: string[];
}

const TITLE_MAX = 80;

/**
 * A short title from free text: the first sentence, or the first 80 characters cut at a word.
 * A sentence ends at . ! or ? followed by whitespace or the end, so `src/app.ts` stays whole.
 */
export function deriveTitle(text: string): string {
  const flat = text.trim().replace(/\s+/g, ' ');
  const end = flat.search(/[.!?](\s|$)/);
  let title = end > 0 ? flat.slice(0, end) : flat;
  if (title.length > TITLE_MAX) {
    const cut = title.slice(0, TITLE_MAX + 1);
    const space = cut.lastIndexOf(' ');
    title = space > 0 ? cut.slice(0, space) : title.slice(0, TITLE_MAX);
  }
  return title.replace(/[\s.,;:!?]+$/, '');
}

/** Project-relative when the file is inside the project, like the paths capture records. */
function toProjectPath(file: string, projectRoot: string): string {
  const abs = path.isAbsolute(file) ? file : path.join(projectRoot, file);
  const rel = path.relative(projectRoot, abs);
  return rel.startsWith('..') ? abs : rel;
}

export function runDecide(projectRoot: string, opts: DecideOptions): SaveDecisionResult {
  const text = opts.text.trim();
  if (!text) throw new Error('Decision text is empty.');

  const dbPath = path.join(projectRoot, '.claude', 'project-memory.db');
  if (!fs.existsSync(dbPath)) {
    throw new Error('No project memory database found. Run "claude-session-memory init" first.');
  }

  const db = initDatabase(dbPath);
  try {
    db.prepare("INSERT OR IGNORE INTO sessions (id, project_path, source) VALUES (?, ?, 'cli')")
      .run(MANUAL_SESSION_ID, projectRoot);
    return handleSaveDecision(db, MANUAL_SESSION_ID, {
      title: opts.title?.trim() || deriveTitle(text),
      decision: text,
      rationale: opts.why?.trim() ?? '',
      files: opts.files?.map(f => toProjectPath(f, projectRoot)),
      tags: opts.tags && opts.tags.length > 0 ? opts.tags : undefined,
    });
  } finally {
    db.close();
  }
}
