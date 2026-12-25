# PR Review Agent — Live LLM Logs

This folder contains genuine, unedited live runs of `runAgent()` ([`agent.js`](../agent.js)) against public GitHub pull requests using `gemini-3.5-flash-lite` and the live GitHub REST API. Each example includes both the full exported JSON trace (same format as the sidebar's **Export JSON** button) and a readable Markdown transcript of the conversation, tool calls, tool results, and final answer.

## Examples & Tools Used

| Example | Pull Request | Target Mode | Status | Model Calls | Tools Used | Logs |
| --- | --- | --- | --- | ---: | --- | --- |
| 1 | [`vitejs/vite#23555`](https://github.com/vitejs/vite/pull/23555) — *fix(asset): rewrite references in SVG assets* | `captured` (from PR tab) | `completed` | 5 | `get_pr_details`, `get_pr_reviews`, `get_ci_checks`, `get_changed_files` | [Transcript (MD)](example-1-vitejs-vite-pr-23555.md) · [Raw Trace (JSON)](example-1-vitejs-vite-pr-23555.json) |
| 2 | [`expressjs/express#7626`](https://github.com/expressjs/express/pull/7626) — *fix: refresh cached views when render settings change* | `manual` (entered from `developer.mozilla.org`) | `completed` | 7 | `get_page_context`, `get_pr_details`, `get_pr_reviews`, `get_ci_checks`, `get_changed_files`, `calculate_pr_metrics` | [Transcript (MD)](example-2-expressjs-express-pr-7626.md) · [Raw Trace (JSON)](example-2-expressjs-express-pr-7626.json) |

## Tool Usage Breakdown

### Example 1 — `vitejs/vite#23555` (`captured`)
- **Prompt:** *"Review this PR. Check the latest reviews, CI, changed files and calculate the change size. Identify blockers and recommend what I should do next."*
- **Tools invoked (4 of 6):**
  1. `get_pr_details` — fetched PR metadata, author (`vjymisal0`), head SHA, mergeability, and `totals` (116 additions, 1 deletion, 6 files, 117 total lines changed).
  2. `get_pr_reviews` — fetched 3 reviews (all `onCurrentHead: false`) and inline comments showing the reviewer confirmed the fix on `7c6ad91b`.
  3. `get_ci_checks` — fetched 14 check runs for head SHA `6d21cc4279cf5df05882dd1324a9d6564cdda73e`.
  4. `get_changed_files` — fetched all 6 changed files and patch excerpts.
- **Note:** The model used the `totals` field already returned by `get_pr_details` rather than making a separate `calculate_pr_metrics` call, and did not call `get_page_context`.
- **Tokens:** 9,090 prompt + 418 output across 5 model calls.

### Example 2 — `expressjs/express#7626` (`manual`)
- **Prompt:** *"Start by checking page context metadata, then check PR details, reviews, CI checks, changed files, and calculate the change size. Summarize total lines changed, net change, mean lines per file, and any blockers or limitations."*
- **Tools invoked (6 of 6 — all registered tools):**
  1. `get_page_context` — confirmed `targetSource: "manual"` while the captured page was `MDN Web Docs` (`https://developer.mozilla.org/en-US/`).
  2. `get_pr_details` — fetched PR metadata, author (`klausarent`), head SHA, and mergeability (`unstable`).
  3. `get_pr_reviews` — fetched 1 review comment from `hvboq` flagged as `onCurrentHead: false`.
  4. `get_ci_checks` — fetched 2 Socket Security check runs (`success`) with `combinedState: "pending"`.
  5. `get_changed_files` — fetched both modified files (`lib/application.js`, `test/app.render.js`) and patch excerpts.
  6. `calculate_pr_metrics` — computed `totalLinesChanged: 390`, `netLinesChanged: 386`, and `meanLinesChangedPerFile: 195`.
- **Tokens:** 10,603 prompt + 250 output across 7 model calls.

## Secret & Redaction Check

- No API keys, bearer tokens, or credentials are included in either log (verified via `agent.js` redaction and a pattern scan across `llm-logs/`).
- No model thought parts are retained.
