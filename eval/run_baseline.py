"""Baseline benchmark for AX Page Context Gemini models.

Mirrors the exact prompt, JSON schema, SSE streaming, validation, and single-retry
logic implemented in llm.js and schema.js. Reads GEMINI_API_KEY from .env without
printing it, runs eval/tasks.json on the two configured models, and writes:
  - eval/results.json
  - eval/BASELINE_RESULTS.md
"""

import argparse
import json
import re
import statistics
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TASKS_PATH = ROOT / "eval" / "tasks.json"
RESULTS_JSON_PATH = ROOT / "eval" / "results.json"
RESULTS_MD_PATH = ROOT / "eval" / "BASELINE_RESULTS.md"

RESPONSE_FIELDS = [
    "answer",
    "grounded",
    "confidence",
    "citedNodeIds",
    "followUpQuestions",
]
CONFIDENCE_VALUES = ["high", "medium", "low"]

RESPONSE_JSON_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": RESPONSE_FIELDS,
    "propertyOrdering": RESPONSE_FIELDS,
    "properties": {
        "answer": {
            "type": "string",
            "description": "Concise, direct answer grounded strictly in the provided page context.",
        },
        "grounded": {
            "type": "boolean",
            "description": "True if the answer is supported by the page context; false if missing from the page.",
        },
        "confidence": {
            "type": "string",
            "enum": CONFIDENCE_VALUES,
            "description": "Confidence level based strictly on the available page context.",
        },
        "citedNodeIds": {
            "type": "array",
            "description": "Exact integer node IDs from accessibilityTree.nodes that support the answer.",
            "items": {"type": "integer"},
        },
        "followUpQuestions": {
            "type": "array",
            "description": "Up to 3 short suggested follow-up questions answerable from this page.",
            "items": {"type": "string"},
        },
    },
}

RESPONSE_SCHEMA_TEXT = """{
  "answer": string (non-empty, direct answer grounded in the page context),
  "grounded": boolean (true if supported by page context, false otherwise),
  "confidence": "high" | "medium" | "low",
  "citedNodeIds": integer[] (each must exist in accessibilityTree.nodes[].id; empty array if ungrounded),
  "followUpQuestions": string[] (0 to 3 short non-empty strings)
}"""

# Standard paid-tier rates (USD per 1M tokens) for paid-equivalent cost estimation.
# Free tier billed cost is $0.00.
MODEL_PRICING = {
    "gemini-3.5-flash": (1.50, 9.00),
    "gemini-3.5-flash-lite": (0.30, 2.50),
    "gemini-3.6-flash": (1.50, 9.00),
    "gemini-3.7-flash": (1.50, 9.00),
    "gemini-3.8-flash": (1.50, 9.00),
    "gemini-3-flash-preview": (0.50, 3.00),
    "gemini-2.5-flash": (0.30, 2.50),
    "gemini-2.5-flash-lite": (0.10, 0.40),
    "gemma-4-26b-a4b-it": (0.00, 0.00),
    "gemma-4-31b-it": (0.00, 0.00),
}


def load_api_key(env_path: Path) -> str:
    if not env_path.exists():
        raise FileNotFoundError(f"Missing {env_path}")
    for line in env_path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if stripped.startswith("GEMINI_API_KEY="):
            val = stripped.split("=", 1)[1].strip()
            if (val.startswith('"') and val.endswith('"')) or (
                val.startswith("'") and val.endswith("'")
            ):
                val = val[1:-1]
            if val:
                return val
    raise ValueError("GEMINI_API_KEY not found or empty in .env")


def build_system_instruction(context_json: str) -> str:
    return "\n".join(
        [
            "You are a helpful, accurate page-context assistant for a Chrome extension.",
            "Answer the user question ONLY using the Accessibility Tree JSON page context provided below.",
            "Do not invent facts, prices, links, dates, or names not present in the page context.",
            'If the answer is not in the page context, set "grounded" to false, "confidence" to "low", "citedNodeIds" to [], and briefly explain that the information is not present on the captured page.',
            'Always cite the exact integer node "id" values from accessibilityTree.nodes that support your answer.',
            'Always output keys in order starting with "answer" so streaming works smoothly.',
            "Return ONLY a single raw JSON object matching this exact schema (no markdown fences, no extra keys):",
            RESPONSE_SCHEMA_TEXT,
            "",
            "PAGE CONTEXT JSON:",
            context_json,
        ]
    )


def validate_response(raw_text: str, valid_node_ids: set[int]) -> tuple[bool, dict | None, str | None]:
    if not isinstance(raw_text, str) or not raw_text.strip():
        return False, None, "Response is empty; expected a JSON object."

    try:
        parsed = json.loads(raw_text)
    except json.JSONDecodeError as err:
        return False, None, f"Invalid JSON syntax: {err}. Return raw JSON only with no markdown fences."

    if not isinstance(parsed, dict):
        return False, None, "Root value must be a JSON object."

    missing = [f for f in RESPONSE_FIELDS if f not in parsed]
    if missing:
        return False, None, f"Missing required field(s): {', '.join(missing)}."

    extra = [k for k in parsed.keys() if k not in RESPONSE_FIELDS]
    if extra:
        return False, None, f"Unexpected extra field(s): {', '.join(extra)}."

    if not isinstance(parsed["answer"], str) or not parsed["answer"].strip():
        return False, None, 'Field "answer" must be a non-empty string.'

    if not isinstance(parsed["grounded"], bool):
        return False, None, 'Field "grounded" must be a boolean (true or false).'

    if parsed["confidence"] not in CONFIDENCE_VALUES:
        return False, None, f"Field \"confidence\" must be one of: {', '.join(CONFIDENCE_VALUES)}."

    if not isinstance(parsed["citedNodeIds"], list):
        return False, None, 'Field "citedNodeIds" must be an array of integers.'

    for node_id in parsed["citedNodeIds"]:
        if isinstance(node_id, bool) or not isinstance(node_id, int) or node_id < 1:
            return False, None, f'Field "citedNodeIds" contains invalid ID ({node_id!r}); must be positive integers.'
        if node_id not in valid_node_ids:
            return False, None, f'Field "citedNodeIds" contains node ID {node_id} which does not exist in accessibilityTree.nodes.'

    if not isinstance(parsed["followUpQuestions"], list):
        return False, None, 'Field "followUpQuestions" must be an array of strings.'
    if len(parsed["followUpQuestions"]) > 3:
        return False, None, f'Field "followUpQuestions" must have at most 3 items (got {len(parsed["followUpQuestions"])}).'
    for item in parsed["followUpQuestions"]:
        if not isinstance(item, str) or not item.strip():
            return False, None, 'Every entry in "followUpQuestions" must be a non-empty string.'

    return True, parsed, None


ANSWER_PREFIX_RE = re.compile(r'"answer"\s*:\s*"')


def has_answer_text(partial_json: str) -> bool:
    m = ANSWER_PREFIX_RE.search(partial_json)
    return bool(m and len(partial_json) > m.end())


def stream_once(api_key: str, model: str, system_instruction: str, contents: list[dict], timeout: int = 60) -> dict:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse"
    payload = {
        "systemInstruction": {"parts": [{"text": system_instruction}]},
        "contents": contents,
        "generationConfig": {
            "temperature": 0.2,
            "responseMimeType": "application/json",
            "responseJsonSchema": RESPONSE_JSON_SCHEMA,
        },
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )

    started = time.perf_counter()
    first_answer_at = None
    raw_text = ""
    usage = {
        "promptTokenCount": 0,
        "candidatesTokenCount": 0,
        "thoughtsTokenCount": 0,
        "totalTokenCount": 0,
    }

    with urllib.request.urlopen(req, timeout=timeout) as resp:
        for raw_line in resp:
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line.startswith("data:"):
                continue
            data_str = line[5:].strip()
            if not data_str or data_str == "[DONE]":
                continue
            try:
                chunk = json.loads(data_str)
            except json.JSONDecodeError:
                continue
            if chunk.get("error", {}).get("message"):
                raise RuntimeError(chunk["error"]["message"])
            um = chunk.get("usageMetadata")
            if um:
                for k in usage:
                    if k in um and isinstance(um[k], int):
                        usage[k] = um[k]
            for cand in chunk.get("candidates", []):
                for part in cand.get("content", {}).get("parts", []):
                    if part.get("thought"):
                        continue
                    txt = part.get("text")
                    if isinstance(txt, str) and txt:
                        raw_text += txt
                        if first_answer_at is None and has_answer_text(raw_text):
                            first_answer_at = time.perf_counter()

    ended = time.perf_counter()
    return {
        "rawText": raw_text,
        "latencyMs": round((ended - started) * 1000),
        "ttftMs": round((first_answer_at - started) * 1000) if first_answer_at is not None else None,
        "usage": usage,
    }


def add_usage(a: dict, b: dict) -> dict:
    return {k: a.get(k, 0) + b.get(k, 0) for k in ("promptTokenCount", "candidatesTokenCount", "thoughtsTokenCount", "totalTokenCount")}


def check_task_success(data: dict, expect: dict) -> tuple[bool, list[str]]:
    reasons = []
    answer_lower = data["answer"].lower()

    if "grounded" in expect and data["grounded"] != expect["grounded"]:
        reasons.append(f"expected grounded={expect['grounded']}, got {data['grounded']}")

    if "confidence" in expect and data["confidence"] != expect["confidence"]:
        reasons.append(f"expected confidence={expect['confidence']}, got {data['confidence']}")

    if expect.get("emptyCitations") and data["citedNodeIds"]:
        reasons.append(f"expected empty citedNodeIds, got {data['citedNodeIds']}")

    if "validCitedIds" in expect:
        expected_ids = set(expect["validCitedIds"])
        if not (set(data["citedNodeIds"]) & expected_ids):
            reasons.append(f"expected at least one citation in {sorted(expected_ids)}, got {data['citedNodeIds']}")

    for key in ("containsAny", "containsAny2"):
        if key in expect:
            terms = [t.lower() for t in expect[key]]
            if not any(t in answer_lower for t in terms):
                reasons.append(f"answer missing any of {expect[key]}")

    for group in expect.get("containsAllAnyGroups", []):
        terms = [t.lower() for t in group]
        if not any(t in answer_lower for t in terms):
            reasons.append(f"answer missing any of {group}")

    return len(reasons) == 0, reasons


def estimate_cost_usd(model: str, input_tokens: int, output_tokens: int) -> float:
    in_rate, out_rate = MODEL_PRICING.get(model, (0.0, 0.0))
    return (input_tokens / 1_000_000.0) * in_rate + (output_tokens / 1_000_000.0) * out_rate


def run_task(api_key: str, model: str, task: dict, timeout: int = 60) -> dict:
    context_json = json.dumps(task["context"], separators=(",", ":"))
    valid_ids = {n["id"] for n in task["context"]["accessibilityTree"]["nodes"]}
    system_instruction = build_system_instruction(context_json)
    base_contents = [{"role": "user", "parts": [{"text": task["question"]}]}]

    overall_start = time.perf_counter()
    total_usage = {"promptTokenCount": 0, "candidatesTokenCount": 0, "thoughtsTokenCount": 0, "totalTokenCount": 0}

    try:
        first = stream_once(api_key, model, system_instruction, base_contents, timeout=timeout)
        total_usage = add_usage(total_usage, first["usage"])
        ok1, data1, err1 = validate_response(first["rawText"], valid_ids)

        retried = False
        first_valid = ok1
        final_ok = ok1
        final_data = data1
        final_err = err1
        ttft_ms = first["ttftMs"]
        raw_final = first["rawText"]

        if not ok1:
            retried = True
            retry_contents = base_contents + [
                {"role": "model", "parts": [{"text": first["rawText"] or "{}"}]},
                {
                    "role": "user",
                    "parts": [
                        {
                            "text": "\n".join(
                                [
                                    f"Your previous response failed schema validation with this error: {err1}",
                                    "Please fix the error and return ONLY a valid raw JSON object matching the exact schema:",
                                    RESPONSE_SCHEMA_TEXT,
                                    f"Original question: {task['question']}",
                                ]
                            )
                        }
                    ],
                },
            ]
            second = stream_once(api_key, model, system_instruction, retry_contents, timeout=timeout)
            total_usage = add_usage(total_usage, second["usage"])
            final_ok, final_data, final_err = validate_response(second["rawText"], valid_ids)
            ttft_ms = second["ttftMs"] if second["ttftMs"] is not None else ttft_ms
            raw_final = second["rawText"]

        latency_ms = round((time.perf_counter() - overall_start) * 1000)
        in_tok = total_usage["promptTokenCount"]
        out_tok = total_usage["candidatesTokenCount"] + total_usage["thoughtsTokenCount"]
        paid_est = estimate_cost_usd(model, in_tok, out_tok)

        success = False
        failure_reasons = []
        if final_ok and final_data is not None:
            success, failure_reasons = check_task_success(final_data, task["expect"])
        else:
            failure_reasons = [f"invalid JSON after retry: {final_err}"]

        return {
            "taskId": task["id"],
            "category": task["category"],
            "model": model,
            "error": None,
            "firstAttemptValid": first_valid,
            "retried": retried,
            "firstAttemptError": err1,
            "validJson": final_ok,
            "validationError": final_err,
            "success": success,
            "failureReasons": failure_reasons,
            "latencyMs": latency_ms,
            "ttftMs": ttft_ms,
            "inputTokens": in_tok,
            "outputTokens": out_tok,
            "thoughtsTokens": total_usage["thoughtsTokenCount"],
            "paidEstUsd": paid_est,
            "answer": final_data["answer"] if final_data else "",
            "rawText": raw_final[:500],
        }
    except Exception as exc:
        latency_ms = round((time.perf_counter() - overall_start) * 1000)
        return {
            "taskId": task["id"],
            "category": task["category"],
            "model": model,
            "error": f"{type(exc).__name__}: {exc}",
            "firstAttemptValid": False,
            "retried": False,
            "firstAttemptError": None,
            "validJson": False,
            "validationError": f"Request error: {exc}",
            "success": False,
            "failureReasons": [f"request error: {exc}"],
            "latencyMs": latency_ms,
            "ttftMs": None,
            "inputTokens": 0,
            "outputTokens": 0,
            "thoughtsTokens": 0,
            "paidEstUsd": 0.0,
            "answer": "",
            "rawText": "",
        }


def summarize_model(model: str, rows: list[dict]) -> dict:
    n = len(rows)
    passed = sum(1 for r in rows if r["success"])
    valid_first = sum(1 for r in rows if r["firstAttemptValid"])
    valid_final = sum(1 for r in rows if r["validJson"])
    retries = sum(1 for r in rows if r["retried"])
    errors = sum(1 for r in rows if r["error"] is not None)
    latencies = [r["latencyMs"] for r in rows if r["error"] is None]
    ttfts = [r["ttftMs"] for r in rows if r["ttftMs"] is not None]
    total_in = sum(r["inputTokens"] for r in rows)
    total_out = sum(r["outputTokens"] for r in rows)
    total_paid_est = sum(r["paidEstUsd"] for r in rows)

    return {
        "model": model,
        "tasks": n,
        "successCount": passed,
        "successRatePct": round((passed / n) * 100, 1) if n else 0.0,
        "validJsonFirstCount": valid_first,
        "validJsonFirstRatePct": round((valid_first / n) * 100, 1) if n else 0.0,
        "validJsonFinalCount": valid_final,
        "validJsonFinalRatePct": round((valid_final / n) * 100, 1) if n else 0.0,
        "retries": retries,
        "errors": errors,
        "avgLatencyMs": round(statistics.mean(latencies)) if latencies else None,
        "medianLatencyMs": round(statistics.median(latencies)) if latencies else None,
        "avgTtftMs": round(statistics.mean(ttfts)) if ttfts else None,
        "totalInputTokens": total_in,
        "totalOutputTokens": total_out,
        "freeTierCostUsd": 0.0,
        "paidEquivalentTotalUsd": round(total_paid_est, 6),
        "paidEquivalentAvgUsd": round(total_paid_est / n, 6) if n else 0.0,
    }


def write_markdown_report(timestamp: str, summaries: list[dict], all_rows: list[dict]) -> None:
    lines = [
        "# Baseline Benchmark Results",
        "",
        f"Run timestamp (UTC): `{timestamp}`  ",
        f"Task set: `eval/tasks.json` ({summaries[0]['tasks']} page-context Q&A tasks: summarization, exact facts, multi-fact, UI action, and unanswerable hallucination traps)  ",
        "Method: SSE streaming (`streamGenerateContent?alt=sse`), `responseMimeType: application/json`, `responseJsonSchema`, strict validation, and at most 1 retry with the exact error message.",
        "",
        "## Summary table",
        "",
        "| Model | Success | Valid JSON (1st try) | Valid JSON (after retry) | Avg Latency (ms) | Median Latency (ms) | Avg TTFT (ms) | Cost (Free Tier) | Paid-Tier Equiv. (Total / Avg) |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for s in summaries:
        avg_lat = str(s["avgLatencyMs"]) if s["avgLatencyMs"] is not None else "n/a"
        med_lat = str(s["medianLatencyMs"]) if s["medianLatencyMs"] is not None else "n/a"
        avg_ttft = str(s["avgTtftMs"]) if s["avgTtftMs"] is not None else "n/a"
        lines.append(
            f"| `{s['model']}` | {s['successCount']}/{s['tasks']} ({s['successRatePct']}%) "
            f"| {s['validJsonFirstCount']}/{s['tasks']} ({s['validJsonFirstRatePct']}%) "
            f"| {s['validJsonFinalCount']}/{s['tasks']} ({s['validJsonFinalRatePct']}%) "
            f"| {avg_lat} | {med_lat} | {avg_ttft} "
            f"| $0.00 | ${s['paidEquivalentTotalUsd']:.5f} / ${s['paidEquivalentAvgUsd']:.5f} |"
        )

    lines.extend(
        [
            "",
            "## Notes",
            "",
            "- Free-tier API calls cost **$0.00** (rate-limited; content may be used by Google to improve models).",
            "- Paid-tier equivalent cost is estimated from actual `usageMetadata` token counts (including thinking tokens) using published per-1M-token rates.",
            "- Full per-task outputs and metrics are saved in `eval/results.json`.",
            "",
            "## Per-task breakdown",
            "",
            "| Task | Model | Success | Valid JSON | Retried | Latency (ms) | TTFT (ms) | Tokens (in+out) | Notes |",
            "| --- | --- | :---: | :---: | :---: | ---: | ---: | ---: | --- |",
        ]
    )

    for r in all_rows:
        note = "; ".join(r["failureReasons"]) if r["failureReasons"] else "OK"
        if r["retried"] and r["validJson"]:
            note = f"recovered on retry ({r['firstAttemptError']})" + ("" if r["success"] else f"; {note}")
        ttft = str(r["ttftMs"]) if r["ttftMs"] is not None else "n/a"
        lines.append(
            f"| `{r['taskId']}` | `{r['model']}` | {'PASS' if r['success'] else 'FAIL'} "
            f"| {'YES' if r['validJson'] else 'NO'} | {'yes' if r['retried'] else 'no'} "
            f"| {r['latencyMs']} | {ttft} | {r['inputTokens']}+{r['outputTokens']} | {note} |"
        )

    RESULTS_MD_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--models",
        nargs="+",
        default=["gemini-3.5-flash-lite", "gemini-3.6-flash"],
        help="Model IDs to benchmark",
    )
    parser.add_argument("--timeout", type=int, default=60)
    args = parser.parse_args()

    api_key = load_api_key(ROOT / ".env")
    tasks = json.loads(TASKS_PATH.read_text(encoding="utf-8"))
    all_rows = []
    summaries = []

    for model in args.models:
        print(f"\n=== Running {len(tasks)} baseline tasks on {model} ===", flush=True)
        model_rows = []
        for task in tasks:
            r = run_task(api_key, model, task, timeout=args.timeout)
            model_rows.append(r)
            all_rows.append(r)
            status = "PASS" if r["success"] else "FAIL"
            vj = "valid" if r["validJson"] else "INVALID"
            rt = " (retried)" if r["retried"] else ""
            err = f" | {'; '.join(r['failureReasons'])}" if r["failureReasons"] else ""
            print(
                f"  [{status}] {task['id']:26s} json={vj}{rt}  lat={r['latencyMs']:5d}ms  "
                f"ttft={str(r['ttftMs']):>5s}ms  tok={r['inputTokens']}+{r['outputTokens']}{err}",
                flush=True,
            )
            time.sleep(0.35)
        summaries.append(summarize_model(model, model_rows))

    timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    RESULTS_JSON_PATH.write_text(
        json.dumps({"timestamp": timestamp, "summaries": summaries, "results": all_rows}, indent=2) + "\n",
        encoding="utf-8",
    )
    write_markdown_report(timestamp, summaries, all_rows)
    print(f"\nSaved {RESULTS_MD_PATH} and {RESULTS_JSON_PATH}", flush=True)


if __name__ == "__main__":
    main()
