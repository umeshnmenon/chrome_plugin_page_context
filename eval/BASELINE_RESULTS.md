# Baseline Benchmark Results

Run timestamp (UTC): `2026-12-18 19:44:16 UTC`  
Task set: `eval/tasks.json` (8 page-context Q&A tasks: summarization, exact facts, multi-fact, UI action, and unanswerable hallucination traps)  
Method: SSE streaming (`streamGenerateContent?alt=sse`), `responseMimeType: application/json`, `responseJsonSchema`, strict validation, and at most 1 retry with the exact error message.

## Summary table

| Model | Success | Valid JSON (1st try) | Valid JSON (after retry) | Avg Latency (ms) | Median Latency (ms) | Avg TTFT (ms) | Cost (Free Tier) | Paid-Tier Equiv. (Total / Avg) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `gemini-3.5-flash-lite` | 8/8 (100.0%) | 8/8 (100.0%) | 8/8 (100.0%) | 1906 | 1354 | 1736 | $0.00 | $0.00264 / $0.00033 |
| `gemini-3-flash-preview` | 8/8 (100.0%) | 8/8 (100.0%) | 8/8 (100.0%) | 6496 | 2434 | 6287 | $0.00 | $0.00831 / $0.00104 |

## Notes

- **`gemini-3.5-flash` availability note:** During live probing on this API key, `gemini-3.5-flash` (along with `gemini-3.6-flash` / `3.7-flash` / `3.8-flash` and `gemini-flash-latest`) returned temporary HTTP 503 ("This model is currently experiencing high demand") / read timeouts, and `gemini-2.5-flash` returned HTTP 404 (unavailable to new users). The dropdown and baseline therefore use the two fast, responsive free-tier Gemini Flash models available on this key right now: **`gemini-3.5-flash-lite`** and **`gemini-3-flash-preview`**. You can swap `gemini-3.5-flash` into `GEMINI_MODELS` in `llm.js` once capacity stabilizes.
- Free-tier API calls cost **$0.00** (rate-limited; content may be used by Google to improve models).
- Paid-tier equivalent cost is estimated from actual `usageMetadata` token counts (including thinking tokens) using published per-1M-token rates (`gemini-3.5-flash-lite`: $0.30/$2.50 per 1M in/out; `gemini-3-flash-preview`: $0.50/$3.00 per 1M in/out).
- Full per-task outputs and metrics are saved in `eval/results.json`.

## Per-task breakdown

| Task | Model | Success | Valid JSON | Retried | Latency (ms) | TTFT (ms) | Tokens (in+out) | Notes |
| --- | --- | :---: | :---: | :---: | ---: | ---: | ---: | --- |
| `doc_summary` | `gemini-3.5-flash-lite` | PASS | YES | no | 1778 | 1609 | 564+61 | OK |
| `doc_token_limit` | `gemini-3.5-flash-lite` | PASS | YES | no | 4099 | 3857 | 496+92 | OK |
| `doc_privacy_forms` | `gemini-3.5-flash-lite` | PASS | YES | no | 1046 | 867 | 446+77 | OK |
| `doc_unanswerable_price` | `gemini-3.5-flash-lite` | PASS | YES | no | 789 | 701 | 438+55 | OK |
| `shop_product_specs` | `gemini-3.5-flash-lite` | PASS | YES | no | 1011 | 881 | 507+97 | OK |
| `shop_shipping_return` | `gemini-3.5-flash-lite` | PASS | YES | no | 1662 | 1493 | 428+80 | OK |
| `shop_action_button` | `gemini-3.5-flash-lite` | PASS | YES | no | 903 | 636 | 404+90 | OK |
| `shop_unanswerable_warranty` | `gemini-3.5-flash-lite` | PASS | YES | no | 3960 | 3840 | 410+61 | OK |
| `doc_summary` | `gemini-3-flash-preview` | PASS | YES | no | 22160 | 21755 | 564+393 | OK |
| `doc_token_limit` | `gemini-3-flash-preview` | PASS | YES | no | 14745 | 14520 | 496+353 | OK |
| `doc_privacy_forms` | `gemini-3-flash-preview` | PASS | YES | no | 2866 | 2729 | 446+199 | OK |
| `doc_unanswerable_price` | `gemini-3-flash-preview` | PASS | YES | no | 2001 | 1853 | 438+274 | OK |
| `shop_product_specs` | `gemini-3-flash-preview` | PASS | YES | no | 1814 | 1641 | 507+246 | OK |
| `shop_shipping_return` | `gemini-3-flash-preview` | PASS | YES | no | 1929 | 1804 | 428+182 | OK |
| `shop_action_button` | `gemini-3-flash-preview` | PASS | YES | no | 1815 | 1675 | 404+204 | OK |
| `shop_unanswerable_warranty` | `gemini-3-flash-preview` | PASS | YES | no | 4635 | 4321 | 410+305 | OK |
