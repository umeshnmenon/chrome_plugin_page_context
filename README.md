# AX Page Context

## Install in Chrome on Windows

1. Ensure `.env` exists with `GEMINI_API_KEY=...` (see `.env.example`).
2. Generate the gitignored local extension config from `.env`:
   ```powershell
   .\sync-env.ps1
   ```
   This writes `config.js` (ignored by `.gitignore`) without printing your API key.
3. Open `chrome://extensions`, turn on **Developer mode**, and select **Load unpacked**.
4. Select this `ax-page-context` directory containing `manifest.json` (or click **Reload** if already loaded).
5. Open an HTTP or HTTPS page and click **AX Page Context** from the Extensions menu. A toggleable Chrome sidebar opens on the right (click the extension icon again on the same tab—or the sidebar's **×** button—to close it; click on a different tab to capture that tab). Use **AX Tree → Copy JSON** to copy the exact token-counted payload.

Chrome may show a debugger banner while the extension reads the active tab. The extension detaches after capture. Chrome internal pages, the Chrome Web Store, and pages blocked by browser policy may be unavailable.

## Page-Context Chatbot

- **Model dropdown:** Switch between two free-tier Gemini Flash models that respond reliably on this key:
  - `gemini-3.5-flash-lite` (default)
  - `gemini-3-flash-preview`
  > Note: `gemini-3.5-flash` was tested first and returned temporary HTTP 503 ("experiencing high demand") / timeouts on this free-tier key. You can swap it back into `GEMINI_MODELS` in `llm.js` once capacity stabilizes.
- **Live streaming:** Uses Gemini's `streamGenerateContent?alt=sse` endpoint and incrementally unescapes the `"answer"` field so text appears while it arrives.
- **Structured JSON + validation + single retry:** Requests strict JSON matching `RESPONSE_JSON_SCHEMA` (`schema.js`), validates every reply (types, required/allowed keys, enum values, and verifying every `citedNodeIds` entry exists in the captured page), and automatically retries **once** with the exact validation error message when validation fails.
- **Secrets safety:** `.gitignore` ignores `.env`, `.env.*`, `*.env`, `*.key`, `*.pem`, `*.secret`, and generated `config.js`.

## Baseline Results

Run on `eval/tasks.json` (8 page-context Q&A tasks including unanswerable traps) via `uv run python eval/run_baseline.py`:

| Model | Success | Valid JSON (1st try) | Valid JSON (after retry) | Avg Latency (ms) | Median Latency (ms) | Avg TTFT (ms) | Cost (Free Tier) | Paid-Tier Equiv. (Total / Avg) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `gemini-3.5-flash-lite` | 8/8 (100.0%) | 8/8 (100.0%) | 8/8 (100.0%) | 1906 | 1354 | 1736 | $0.00 | $0.00264 / $0.00033 |
| `gemini-3-flash-preview` | 8/8 (100.0%) | 8/8 (100.0%) | 8/8 (100.0%) | 6496 | 2434 | 6287 | $0.00 | $0.00831 / $0.00104 |

See [eval/BASELINE_RESULTS.md](eval/BASELINE_RESULTS.md) and [eval/results.json](eval/results.json) for full per-task metrics and notes.

## Context schema

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Schema version |
| `page.name` | Cleaned tab title |
| `page.url` | HTTP(S) page URL with credentials, query and fragment removed, or null |
| `accessibilityTree.scope` | Top document only |
| `accessibilityTree.nodes` | Ordered nodes with capture-local `id`, `parent` ID or null, `role`, optional accessible `name`, and optional `partial` flag |
| `accessibilityTree.omittedNodes` | Eligible nodes omitted during budgeting |

The extension calls Chrome DevTools Protocol’s `Accessibility.getFullAXTree`. It skips ignored and redundant nodes, excludes form values and editable subtrees, and masks email addresses and common secret patterns. It displays strings as text. Sanitation is best-effort. Page text and URL paths can still contain sensitive information.

The limit applies to the complete compact JSON using the bundled `o200k_base` tokenizer. Long labels use a complete sentence when available. Rows that do not fit are omitted as whole units, so the copied JSON is always complete. Other tokenizers may count the same payload differently.

Capture runs on click, stays in browser session storage, and is removed when its output tab closes. When you ask a question in the chatbot, the captured page context JSON and your question are sent to the Google Gemini API (`generativelanguage.googleapis.com`). Embedded frame trees are outside the capture scope.

Tokenizer sources and licences are in `vendor/`.

## Session 3 Assignment — PR Review Agent

The Week 2 accessibility capture and page-context chatbot are now presented in a
compact, toggleable Chrome **Side Panel** with three tabs (**Chat**, **PR Agent**,
and **AX Tree**) so everything stays visible and accessible in a narrow sidebar.
The **PR Review Agent** tab is permanently visible on every page—auto-targeting
the current tab when it is a GitHub pull request, and letting you paste any public
GitHub PR URL manually otherwise (or click **Change PR** to override). No Node.js
server, npm install, Python backend or GitHub access token is required for normal
Chrome use.

### Run the agent

1. Follow the Windows installation steps above, using the existing local Gemini
   API key. Reload the extension at `chrome://extensions` after updating the code.
   Chrome may ask you to accept the `https://api.github.com/*` and `sidePanel` permissions.
2. Click the extension icon on any page to open the sidebar (or open it from Chrome's
   side panel picker). On a **public** GitHub pull request, **PR Agent** opens
   automatically with that PR targeted; on any other page, switch to **PR Agent**
   and paste a public GitHub PR URL (`https://github.com/owner/repo/pull/123`).
   The model cannot change the target PR or supply arbitrary external URLs.
3. In **PR Agent**, use the default question or edit it, select the Gemini
   model using the shared dropdown at the top, and click **Run review**.
4. Read the final **Review** directly at the top of the output, and expand any
   compact **Execution trace** row to view model requests, structured responses,
   tool calls, results and validation feedback.
5. Click **Export JSON** to save the actual run and inspect it before sharing.
   This is the Session 3 LLM log; do not submit a mock or fabricated log in its
   place. For the assignment video, show the PR, the captured context, the agent
   selecting tools, the returned evidence, and the final answer. Add your video
   URL and reviewed live log to your submission after recording.

### Live LLM Logs

Real run logs (readable Markdown transcripts + raw exported JSON traces) and a
tool-usage summary are available in [`llm-logs/`](llm-logs/README.md):

- [Example 1 — `vitejs/vite#23555` (`captured`)](llm-logs/example-1-vitejs-vite-pr-23555.md) · [JSON](llm-logs/example-1-vitejs-vite-pr-23555.json)
- [Example 2 — `expressjs/express#7626` (`manual`)](llm-logs/example-2-expressjs-express-pr-7626.md) · [JSON](llm-logs/example-2-expressjs-express-pr-7626.json)

### Tool registry

Every tool takes an empty JSON object (`{}`). Its target is bound to the
captured URL by the application. The definitions include descriptions and
JSON Schema input contracts (`additionalProperties: false`).

| Tool | Data or calculation |
| --- | --- |
| `get_page_context` | Captured PR URL, sanitized page name, AX node count and context token count |
| `get_pr_details` | GitHub REST PR endpoint: title, state, head SHA, requested reviewers, totals, mergeability |
| `get_pr_reviews` | REST reviews and inline comments, with review commit SHA compared against current head |
| `get_ci_checks` | REST check runs and combined commit status pinned to the PR head SHA |
| `get_changed_files` | REST changed files, additions/deletions and bounded patch excerpts |
| `calculate_pr_metrics` | Exact totals from PR metadata: churn = additions + deletions; net = additions – deletions; mean = churn / changed files |

The Gemini request uses a JSON action schema with `action`, `tool` and
`answer`. The application validates each response, dispatches a registered
tool (never arbitrary code), appends its result to the conversation, and
calls Gemini again with the original question and **all** prior turns in this
run. Tool selection is model-driven; three evidence tools (PR details,
reviews, CI) must be attempted before a final response is accepted. The model
can call the other tools in any order. Repeated calls return a friendly error;
invalid decisions are returned as feedback. At most nine model calls,
20-second GitHub request timeouts and 45-second Gemini request timeouts bound
each run. Stop cancels active requests. Each run starts fresh.

The exported log contains timestamps, the public target, redacted request
contents, structured model responses, usage metadata, tool call arguments,
tool results and outcome. It does not retain thought parts or API credentials.
The UI shows action descriptions and evidence rather than hidden model reasoning.

### Limitations and data handling

- Public GitHub only (unauthenticated REST API; rate limits apply). A private PR
  or unavailable endpoint is reported as an error, not a fabricated result.
- The PR metadata is cached for the run; CI evidence is pinned to the retrieved
  head SHA. PRs can change while a review runs: rerun before taking action.
- Review submissions and inline comments are bounded to the first 30 reviews
  and 20 comments. They do not establish thread resolution or required approvals.
- CI queries are bounded to 50 checks/statuses per endpoint and do not verify
  branch protection or merge queue requirements. No reported checks is not a pass.
- Changed files are bounded to 30; only the first eight have patch excerpts
  (up to 1,000 characters). Large or binary diffs may not be available.
  This is an evidence-based triage assistant, not a complete code audit.
- The original accessibility JSON remains capped at 2,000 tokens. The agent
  uses its page metadata and capture statistics rather than sending its entire
  AX tree; additional bounded GitHub evidence is separate from that budget.
- Public PR text, comments, excerpts and the question are sent to Gemini on
  Run review. Redaction is best effort, so do not include sensitive data.
  Treat exported traces as potentially sensitive and inspect them before posting.
- All GitHub requests are GET-only and credential-free. The extension never posts
  a review, approves, merges, modifies code, or runs scripts from a PR.
- Monitoring is on demand, not continuous. This assignment demonstrates external
  tool use, deterministic calculations and iterative tool-driven reasoning.

### Automated tests (optional Node.js)

For developers with Node.js 22 or newer:
```sh
node --test tests/agent.test.mjs
```
No dependencies or package installation. Nine tests use mock GitHub and Gemini
responses to verify target validation (including manual PR URLs), schemas, tool output and calculations,
history accumulation, premature final rejection, friendly failures, step cap,
cancellation, and the Gemini request adapter. These are automated integration
tests against fixtures, not evidence of a live API or Chrome UI run.

Architecture: `agent.js` contains the tool registry, API adapters and bounded
agent loop; `agent-ui.js` integrates the panel and log export;
`viewer.js` continues to initialize the original chatbot and AX viewer.
