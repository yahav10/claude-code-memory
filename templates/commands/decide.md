---
description: Record a decision for this project
argument-hint: <what was decided>
---

Record this decision in project memory: $ARGUMENTS

Call the `save_decision` tool from the `{{MCP_SERVER}}` MCP server with:

- `decision`: the decision above, in one or two plain sentences.
- `title`: a short title, at most eight words.
- `rationale`: why it was decided, taken from this conversation. If the conversation does not say why, ask the user once before saving.
- `files`: the project files this decision applies to, as project-relative paths, if any are clear from the conversation. Leave it out otherwise.
- `alternatives` and `tags`: only if the conversation names them.

Then reply in one line with the saved id and title. If the tool reports similar or replaced decisions, mention them.
