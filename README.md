<div align="center">

# 🧠 claude-session-memory

**Give Claude Code a memory. Never re-explain architectural decisions again.**

[![npm version](https://img.shields.io/npm/v/claude-session-memory?color=blue&label=npm)](https://www.npmjs.com/package/claude-session-memory)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-brightgreen)](https://nodejs.org)
[![Local-first](https://img.shields.io/badge/Privacy-Local--first-purple)](#-privacy)
[![No Telemetry](https://img.shields.io/badge/Telemetry-None-orange)](#-privacy)

*Save decisions. Auto-load context. Prove the ROI. Local-first, no telemetry.*

[Website](https://claude-session-memory.vercel.app) · [npm](https://www.npmjs.com/package/claude-session-memory) · [Changelog](CHANGELOG.md)

</div>

---

## 😤 The Problem

Every new Claude Code session starts from scratch.

> **Session 1**: "Let's use JWT for authentication because our microservices need stateless auth..."
>
> **Session 14**: "Why are we using JWT?" — Claude has no idea.
>
> **Session 27**: You're explaining the same decision *for the fifth time*.

`CLAUDE.md` helps but it's static, non-queryable, and becomes a dumping ground.

---

<div align="center">

## 💰 The Real Cost of Forgetting

</div>

Every time Claude doesn't know your project context, **you pay for it** — in tokens, in time, and in wrong answers.

```
  Without memory                          With memory
  ─────────────────                       ─────────────────
  You: "Add auth to /orders"              You: "Add auth to /orders"
        │                                       │
        ▼                                       ▼
  Claude: "What auth system                Claude calls query_memory("auth")
   do you use? JWT? Sessions?                    │
   OAuth? What middleware?"                      ▼
        │                                 Claude: "Adding JWT middleware
        ▼                                  using your existing auth pattern
  You: [5 minutes re-explaining]           from decision #12..."
        │                                       │
        ▼                                       ▼
  Claude: "Got it. And what                ✅ Correct implementation
   database? What ORM?"                      on first try
        │
        ▼
  You: [3 more minutes explaining]
        │
        ▼
  Claude builds it wrong anyway
   because context was incomplete
```

<table>
<tr>
<td width="50%">

**Without memory (session 30)**
- 🔄 Re-explain 3-5 decisions per session
- 💬 10-15 extra back-and-forth messages
- ❌ Wrong assumptions from missing context
- 🔥 Token burn on repeated explanations
- ⏱️ ~15 min wasted per session

</td>
<td width="50%">

**With memory (session 30)**
- ✅ Claude recalls all 47 decisions instantly
- 💬 Skip straight to implementation
- 🎯 Correct assumptions from day one
- 📉 Fewer tokens, faster completions
- ⏱️ Time saved compounds every session

</td>
</tr>
</table>

> **The math**: If you run 3 Claude Code sessions/day and waste ~15 min each re-explaining context, that's **5+ hours/week**. With a team of 4, that's **20 hours/week** — gone. Project memory eliminates this entirely.

---

## 💡 The Solution

An MCP server that gives Claude Code a **queryable SQLite database** of your project's architectural decisions — plus **automatic session intelligence** that loads the right context at the right time.

## ✨ Why Use It

| Benefit | What it means for you |
|---------|----------------------|
| 🧠 **Auto session continuity** | Claude knows what you worked on last session — branch, decisions, files changed |
| ✍️ **Automatic capture** | A `SessionEnd` hook saves decisions from every session — no need to remember to ask |
| 🔎 **Semantic search** | Paraphrased questions still find the right decision, even with zero shared keywords |
| 🎯 **Smart context loading** | Relevant decisions are surfaced automatically based on your current branch and files |
| 💰 **Proven ROI** | Track token savings, time saved, and hit rate — with real numbers |
| 🔁 **Never re-explain decisions** | Claude remembers what you decided and why, across every session |
| 📋 **Session review** | Get prompted to save decisions before ending a session — nothing slips through |
| 🔒 **Local-first, no telemetry** | Decisions live in SQLite on your machine. Network calls are limited to the Anthropic API with your own key and a one-time model download (see [Privacy](#-privacy)) |

## ⚡ Quick Start

```bash
npx claude-session-memory init
```

Restart Claude Code. **That's it.** 🎉

## 🧠 Session Intelligence

Every session is smarter than the last:

```
  Session Start (auto-injected)          Session End (review_session)
  ─────────────────────────              ────────────────────────────
  ✅ Last session context                ✅ Decisions saved this session
     Branch, decisions, files               What you captured
  ✅ Relevant decisions                  ✅ Files changed without decisions
     Matched by branch + files              What you might have missed
  ✅ Token savings ROI                   ✅ Suggestions
     Queries, hit rate, time saved          "Consider saving for auth.ts"
```

**How context matching works:**

1. **File matching** — decisions linked to files you're currently modifying
2. **Branch keywords** — `feature/auth` → finds decisions tagged `auth`
3. **Recent fallback** — always shows latest decisions if no specific match

## ✍️ Automatic Capture

`init` installs a `SessionEnd` hook so memory fills itself. When a session ends, decisions are extracted (via Haiku) and saved automatically — you don't have to remember to ask Claude to save them.

```
  Session ends ──▶ SessionEnd hook ──▶ extract decisions ──▶ save to memory
```

- **Idempotent** — sessions already captured are skipped, so nothing is double-saved.
- **Never slows Claude Code down** — the hook hands the session to a background worker and returns immediately, so extraction isn't cut off by Claude Code's SessionEnd time limit.
- **No key? No problem** — without an Anthropic API key it stores session metadata only (no extraction). Record decisions yourself instead (see below).

### Record a decision yourself

No API key needed. From the terminal:

```bash
npx claude-session-memory decide "Handlers return a Result object, never a bare number" --why "uniform error handling" --files src/app.ts
```

Or inside Claude Code, type `/decide handlers return a Result object`. `init` installs this slash command in `.claude/commands/decide.md`. Claude saves the decision through the `save_decision` tool, filling in the reason and the files from the conversation. Both paths redact credentials before storing, like automatic capture.
- **Secrets stay home** — before anything is sent for extraction or stored, the text Claude Code wraps around your messages (`!` command output, slash-command echoes, system reminders) is dropped, and API keys, tokens, passwords, private keys and connection-string passwords are replaced with `[redacted]`. File paths, commit SHAs and branch names are kept.
- **Pick the model** — extraction uses Claude Haiku by default; set `CLAUDE_SESSION_MEMORY_MODEL` to override.
- The 5-minute auto-import in the web dashboard still works too; the hook just makes capture immediate.
- **Upgrading from ≤0.4.0?** Re-run `npx claude-session-memory init --force` once to install the fixed hook (and, for `--scope global`, to register the server where Claude Code actually reads it).

## 📌 Decisions Loaded Automatically

Memory only helps if Claude sees it. `init` installs hooks that **push** the right decisions into context, so nothing depends on the agent remembering to ask:

| When | What Claude gets |
|------|------------------|
| Session start, resume and after compaction | Decisions for your branch and uncommitted files, newest first (about 750 tokens max) |
| Before `Edit` / `Write` on a file | Decisions recorded for that exact file (about 375 tokens max) |
| Every prompt *(opt-in: `init --prompt-recall`)* | Decisions semantically related to the request. Needs the local embedding model |
| Before compaction | Asks the summary to keep decisions, and saves the ones it finds |

- **Small and capped** — each block has a hard size limit, and every line carries an `#id`; Claude calls `get_decisions` only for the ones it needs.
- **Shown once** — a decision appears once per session, and again after compaction or `/clear` when the model has lost it.
- **Measured** — `get_stats` reports how many decisions were injected and the tokens spent, so you can judge the cost.
- **Switch off** — `init --no-push-hooks`, or delete the `SessionStart` / `PreToolUse` entries from `.claude/settings.json`.

### Codex and Cursor

The same decisions can follow you into other agents. `agent-hooks` adds recall hooks to that agent's user hooks file and leaves your other hooks alone:

```bash
npx claude-session-memory agent-hooks codex    # ~/.codex/hooks.json (or $CODEX_HOME), then run /hooks in Codex to trust them
npx claude-session-memory agent-hooks cursor   # ~/.cursor/hooks.json, then restart Cursor
npx claude-session-memory agent-hooks codex --remove
```

| Agent | Session start | Before an edit |
|-------|---------------|----------------|
| Codex | ✅ | ✅ (`apply_patch`, for each file in the patch) |
| Cursor | ✅ *(not yet tested in a live Cursor session)* | — Cursor has no hook that adds context before an edit |

Recall only: sessions in these agents are not captured, so decisions still come from your Claude Code sessions. The project is found from the agent's working folder, so it must have been set up with `init`.

### Health check

`npx claude-session-memory doctor` checks the setup and changes nothing: Node version, the SQLite driver, the project database, whether every hook is installed in its current form, whether hooks start fast (global install or `npx`), the MCP registration and the API key (reported as present or absent only). It then runs the installed `SessionStart` and `PreToolUse` hooks the way Claude Code would, against a temporary copy of the database, and reports what they showed and how long they took. It exits with status 1 when something needs fixing; `--json` prints the checks as JSON.

## 🔎 Semantic Search

`query_memory` blends keyword search with **vector similarity**, so questions match by *meaning*, not just shared words:

```
"How do users prove their identity to the API?"
        │
        ▼
✅ finds "Adopt stateless token authentication"  (zero keywords in common)
```

- Runs **100% locally** via a small sentence-embedding model (`multi-qa-MiniLM-L6-cos-v1`, 384-dim) — the model weights (~25MB) download once on first use, then everything stays on your machine.
- Keyword/FTS matches come first (they capture explicit intent like file paths and tags); semantic matches fill any remaining slots.
- Powered by the optional `@xenova/transformers` dependency. If it's not installed, search gracefully falls back to keyword-only. Run `reindex` to embed decisions saved before you enabled it.

## 🔄 How It Works

```
┌─────────────────────────────────────────────────────────┐
│  Claude Code Conversation                               │
│                                                         │
│  You: "Let's use PostgreSQL with Prisma ORM"            │
│                                                         │
│  Claude: "That sounds like an architectural decision.   │
│  Want me to save it?"                                   │
│                                                         │
│  You: "Yes"                                             │
│           │                                             │
│           ▼                                             │
│  ┌─────────────────┐    ┌──────────────────────────┐    │
│  │  save_decision   │───▶│  .claude/project-memory.db│   │
│  └─────────────────┘    └──────────────────────────┘    │
└─────────────────────────────────────────────────────────┘

             ···  Next session  ···

┌─────────────────────────────────────────────────────────┐
│  You: "Why did we choose PostgreSQL?"                   │
│           │                                             │
│           ▼                                             │
│  ┌─────────────────┐    ┌──────────────────────────┐    │
│  │  query_memory    │◀──│  .claude/project-memory.db│   │
│  └─────────────────┘    └──────────────────────────┘    │
│           │                                             │
│           ▼                                             │
│  Claude: "You chose PostgreSQL 16 with Prisma ORM      │
│  because of ACID compliance, JSON support, and strong   │
│  community. Alternatives considered: MySQL, MongoDB."   │
└─────────────────────────────────────────────────────────┘
```

## 🛠️ MCP Tools

| Tool | Description |
|------|-------------|
| `save_decision` | 💾 Save an architectural decision with title, rationale, alternatives. Auto-detects duplicates via Jaccard similarity |
| `query_memory` | 🔍 Search decisions using natural language. Returns a compact one-line-per-match index by default (`detail: "full"` for complete records). Logs every query for ROI tracking |
| `get_decisions` | 📖 Full record (rationale, alternatives, consequences, files) for specific decision ids, e.g. from a search or injected context |
| `list_recent` | 📋 List recent decisions across sessions |
| `update_decision` | ♻️ Deprecate or supersede a decision |
| `get_stats` | 🧠 Session intelligence — last session context, relevant decisions for current work, token savings ROI |
| `review_session` | 📋 Review current session before ending — shows files changed without decisions, suggests what to save |
| `sync_claude_md` | 📝 Export active decisions into your CLAUDE.md with auto-managed markers |

## 💬 Query Examples

```
"Why did we choose JWT?"
"What decisions affect src/auth.ts?"
"Show me recent decisions"
"Compare Pinia vs Vuex"
"Show deprecated decisions"
"What are the alternatives to Redis?"
```

## 🖥️ CLI Commands

| Command | Description |
|---------|-------------|
| `npx claude-session-memory init` | 🏁 Initialize project memory |
| `npx claude-session-memory decide "<text>"` | ✍️ Record a decision by hand (`--why`, `--files`, `--tags`, `--title`); no API key needed |
| `npx claude-session-memory workspace-setup [dir]` | 🔗 Share context memory across all sub-projects in a workspace |
| `npx claude-session-memory export` | 📤 Export decisions (JSON/Markdown/CSV) |
| `npx claude-session-memory import <file>` | 📥 Import decisions from JSON |
| `npx claude-session-memory sync-claudemd` | 📝 Sync active decisions into CLAUDE.md |
| `npx claude-session-memory reindex` | 🔎 Build semantic-search embeddings for existing decisions |
| `npx claude-session-memory stats` | 📊 Show memory statistics |
| `npx claude-session-memory doctor` | 🩺 Check that memory, hooks and the MCP server work (changes nothing) |
| `npx claude-session-memory agent-hooks <codex\|cursor>` | 🤝 Recall decisions in Codex or Cursor too |

### Workspace Setup

If you have a monorepo or workspace with multiple sub-projects (each with their own `.git`), use `workspace-setup` to share context memory across all of them:

```bash
npx claude-session-memory workspace-setup /path/to/workspace
npx claude-session-memory workspace-setup --dry-run   # Preview changes
npx claude-session-memory workspace-setup --force      # Overwrite existing configs
```

This symlinks the root `.mcp.json` into every git sub-project so they all share the same decision history.

### Export Formats

```bash
npx claude-session-memory export                          # JSON (default)
npx claude-session-memory export --format markdown        # Human-readable
npx claude-session-memory export --format csv             # Spreadsheet
npx claude-session-memory export --output ./backup.json   # Custom path
```

## 🧹 Smart Deduplication

When saving a new decision, the server automatically compares it against existing ones using **Jaccard similarity** on tokenized text:

| Similarity | Action |
|------------|--------|
| **> 0.8** | Auto-supersedes the older decision — you don't need to clean up |
| **0.6 – 0.8** | Returns a warning with similar decisions so you can decide |
| **< 0.6** | Saved without warnings |

No configuration needed — dedup runs on every `save_decision` call.

## ⏳ Confidence Decay

Decisions tagged `temporary` or `experimental` automatically **fade over 30 days**:

```
Day  0  → confidence 1.0 (full strength)
Day 15  → confidence 0.5 (half strength)
Day 30  → confidence 0.0 (fully faded)
```

Faded decisions (confidence < 0.3) are excluded from CLAUDE.md sync but remain queryable. Regular decisions **never decay** regardless of age.

## 📝 CLAUDE.md Sync

Auto-generate a structured decisions section in your `CLAUDE.md`:

```bash
npx claude-session-memory sync-claudemd
```

Or call `sync_claude_md` as an MCP tool during a conversation. The output is injected between markers:

```markdown
<!-- DECISIONS:START -->
## Architectural Decisions
_Auto-generated from project memory — 5 active decisions_

### Auth
- **Use JWT for authentication** — Stateless and scalable [auth, security]

### Database
- **Use PostgreSQL with Prisma** — ACID compliance [database]
<!-- DECISIONS:END -->
```

Any content **outside** the markers is preserved. If no markers exist, they're appended. If no `CLAUDE.md` exists, one is created.

## 📊 Token Savings & ROI

Every `query_memory` call is tracked. The dashboard shows real metrics:

| Metric | What it measures |
|--------|-----------------|
| **Total Queries** | How often Claude queries your memory |
| **Hit Rate** | % of queries that returned useful results |
| **Tokens Saved** | Estimated tokens saved vs re-explaining (~300/query) |
| **Time Saved** | Estimated minutes saved (~2 min/query) |

View these in the web dashboard at `/analytics` or via `get_stats` in any session.

## 🏗️ Architecture

```
claude-session-memory
├── Storage:      SQLite + FTS5 full-text search, WAL mode
├── Transport:    MCP stdio (spawned by Claude Code)
├── Intelligence: Session continuity, context matching, ROI tracking
├── Dashboard:    Built-in web UI with analytics and AI coach
├── Dependencies: better-sqlite3, @modelcontextprotocol/sdk, commander
└── Privacy:      local SQLite, no telemetry; Anthropic API only for extraction (your key)
```

## 🔒 Privacy

Decisions are stored in a SQLite file in your project (`.claude/project-memory.db`). Nothing is hosted and there is no telemetry. These are the only network calls:

- **Decision extraction** sends a redacted transcript to the Anthropic API (Claude Haiku) with your own key, when a session ends or compacts. With no key set it is skipped.
- **The web dashboard's analytics coach** (optional) sends aggregate session metrics to the same API.
- **Semantic search** downloads a ~25MB embedding model once, on first use, then runs locally.

Before extraction, the text Claude Code wraps around your messages (`!` command output, system reminders) is dropped, and API keys, tokens, passwords, private keys and connection-string passwords become `[redacted]`. Lower-case keys with no provider prefix can slip through, because they look like commit SHAs.

## 📋 Requirements

- **Node.js** >= 18
- **Claude Code**

## 🤝 Contributing

Contributions are welcome! Feel free to open issues or submit pull requests.

## 📄 License

MIT — use it however you like.

---

<div align="center">

### What using project memory actually feels like

**Session 1** — You save your first decision. Nothing special yet.<br>
**Session 5** — Claude stops asking what database you use. It knows.<br>
**Session 20** — Claude auto-loads your last session's context and relevant decisions before you say a word.<br>
**Session 50** — Dashboard shows 500+ tokens saved, 100+ minutes reclaimed. A new teammate asks "how does auth work?" — full history, instantly.<br>

**The more you use it, the more valuable it becomes.**

---

**Built with ❤️ for the Claude Code community**

*Stop re-explaining. Start remembering.*

</div>
