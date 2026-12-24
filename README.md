# token-saver

📘 **Hướng dẫn tiếng Việt (đọc cái này nếu quên):** [HUONG-DAN.md](HUONG-DAN.md)

One mod that cuts Claude Code token use:

1. **Cleans all Bash output**: strips colour codes, keeps only the last frame of progress bars, collapses repeated lines.
2. **Trims long Bash output** (>120 lines or >10,000 chars) to the first 40 + last 60 lines. The **full output is saved** under `.out/` in the mod folder and the model is told the path, so it can Grep it instead of re-running.
3. **Blocks whole-file reads** of lockfiles, minified files, source maps, `node_modules/`, `dist/`, `build/`, `.git/`, `.venv/`... (ranged reads still work). Images and PDFs are never blocked.
4. **Routes work by model**: `token-saver:reader` (Haiku) reads and summarizes, `token-saver:coder` (Sonnet) codes and tests; the main session (Opus) plans and reviews. The coder stops after 3 fix→test rounds with no fewer failures and never loosens a test to pass; Opus re-runs the tests, checks test-file changes, sends the stuck coder one hint, then fixes it itself.
5. A tiny system-prompt note asks for brief answers and targeted searches.

Commands: `/token-saver` (stats), `/token-saver safe` (clean only, never trim), `/token-saver normal`, `/token-saver route on|off`, `/token-saver graph on|off` (one graphify query before the first Grep/Glob of a session, on graphs of 200+ nodes). Settings persist across sessions. Tune limits at the top of `hooks/register.ts`.

In code mode (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`) Bash output is not cleaned or trimmed, `safe`/`normal` has no effect, and the graph-first rule only sees the Grep/Glob tools, not `grep` inside Bash.

## Install

If this repository is private, your machine needs a git credential for github.com first (an SSH key, or `gh auth login` then `gh auth setup-git`).

At the prompt of a Claude Code terminal session:

```
/plugin install token-saver --marketplace khanhnamnguyen1998-prog/mod_token_saver
```

Answer `y` to add the marketplace, then pick a scope (user = every project).

From a shell:

```bash
claude plugin install token-saver --marketplace khanhnamnguyen1998-prog/mod_token_saver
```

In the desktop app: click + next to the prompt box → Plugins → Add marketplace `khanhnamnguyen1998-prog/mod_token_saver` → Add plugin.

For the routing to pay off, run the main session on Opus (`/model`). Check it is working with `/token-saver`.
