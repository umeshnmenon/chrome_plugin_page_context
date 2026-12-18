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
5. Open an HTTP or HTTPS page and click **AX Page Context** from the Extensions menu. The context and chatbot open in the next tab. Use **Copy context JSON** to copy the exact token-counted payload.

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
