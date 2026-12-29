import { initReadinessUI } from './readiness-ui.js';
import { parsePR, runAgent } from './agent.js';

export function initPRAgent({ context = null, tokenCount = 0, apiKey, modelSelect }) {
  const el = id => document.getElementById(id);
  const form = el('agent-form');
  const input = el('agent-question');
  const run = el('agent-run');
  const stop = el('agent-stop');
  const download = el('agent-download');
  const status = el('agent-status');
  const events = el('agent-events');
  const traceCount = el('agent-trace-count');
  const answer = el('agent-answer');
  const output = el('agent-output');
  const targetRow = el('agent-target-row');
  const targetText = el('agent-target');
  const targetBadge = el('agent-target-badge');
  const changeUrlBtn = el('agent-change-url');
  const urlGroup = el('agent-url-group');
  const urlInput = el('agent-url-input');
  const usePageBtn = el('agent-use-page');
  const urlError = el('agent-url-error');
  const tabBadge = el('pr-tab-badge');

  let capturedContext = context;
  let capturedTokenCount = tokenCount;
  let capturedTarget = parsePR(context?.page?.url);
  let manualMode = false;
  let controller = null;
  let trace = null;
  let eventCount = 0;

  const getActiveTarget = () => {
    if (capturedTarget && !manualMode) {
      return { target: capturedTarget, source: 'captured' };
    }
    const parsed = parsePR(urlInput.value);
    return parsed ? { target: parsed, source: 'manual' } : null;
  };

  const syncTargetUI = () => {
    if (tabBadge) {
      if (capturedTarget) {
        tabBadge.textContent = `#${capturedTarget.number}`;
        tabBadge.hidden = false;
      } else {
        tabBadge.textContent = '';
        tabBadge.hidden = true;
      }
    }

    const showManualInput = !capturedTarget || manualMode;
    urlGroup.hidden = !showManualInput;
    usePageBtn.hidden = !(capturedTarget && manualMode);
    changeUrlBtn.hidden = showManualInput;

    const rawUrl = urlInput.value.trim();
    const parsedManual = rawUrl ? parsePR(rawUrl) : null;
    if (showManualInput && rawUrl && !parsedManual) {
      urlInput.setAttribute('aria-invalid', 'true');
      urlError.textContent = 'Enter a valid public PR URL (https://github.com/owner/repo/pull/123).';
      urlError.hidden = false;
    } else {
      urlInput.removeAttribute('aria-invalid');
      urlError.textContent = '';
      urlError.hidden = true;
    }

    const active = getActiveTarget();
    if (active) {
      targetRow.hidden = false;
      targetText.textContent = `${active.target.owner}/${active.target.repo} #${active.target.number}`;
      targetBadge.textContent = active.source === 'captured' ? 'This page' : 'Manual URL';
      targetBadge.className = active.source === 'captured' ? 'badge badge-ok' : 'badge';
    } else {
      targetRow.hidden = true;
      targetText.textContent = '';
    }

    const busy = Boolean(controller);
    run.disabled = busy || !apiKey || !active;
    urlInput.disabled = busy;
    changeUrlBtn.disabled = busy;
    usePageBtn.disabled = busy;
    input.disabled = busy;
    stop.hidden = !busy;

    if (!apiKey) {
      status.textContent = 'Configure GEMINI_API_KEY (sync-env.ps1) to enable the agent.';
    } else if (!busy && !active && !rawUrl) {
      status.textContent = 'Paste a public GitHub PR URL above to run a review.';
    } else if (!busy && status.textContent.startsWith('Paste a public GitHub PR URL')) {
      status.textContent = '';
    }
  };

  const eventTag = event => {
    switch (event.type) {
      case 'model_request': return { text: 'LLM', cls: 'tag-muted', label: `Request #${event.step}` };
      case 'model_response': return { text: 'RES', cls: 'tag-muted', label: `Response #${event.step}` };
      case 'tool_call': return { text: 'CALL', cls: 'tag-accent', label: event.tool };
      case 'tool_result':
        return event.result?.ok
          ? { text: 'OK', cls: 'tag-ok', label: event.tool }
          : { text: 'ERR', cls: 'tag-err', label: event.tool };
      case 'validation_error': return { text: 'FIX', cls: 'tag-warn', label: `Validation #${event.step}` };
      case 'finished': return { text: 'END', cls: event.status === 'completed' ? 'tag-ok' : 'tag-warn', label: event.status.replaceAll('_', ' ') };
      default: return { text: 'LOG', cls: 'tag-muted', label: event.type };
    }
  };

  const appendEventLine = event => {
    eventCount++;
    if (traceCount) traceCount.textContent = `(${eventCount})`;

    const details = document.createElement('details');
    details.className = 'trace-item';
    const summary = document.createElement('summary');
    const info = eventTag(event);
    const pill = document.createElement('span');
    pill.className = `trace-tag ${info.cls}`;
    pill.textContent = info.text;
    const label = document.createElement('span');
    label.className = 'trace-label';
    label.textContent = info.label;
    summary.append(pill, label);

    const body = document.createElement('pre');
    body.textContent = JSON.stringify(event, null, 2);
    details.append(summary, body);
    events.append(details);
  };

  const onEvent = event => {
    switch (event.type) {
      case 'model_request': status.textContent = `Gemini step ${event.step}…`; break;
      case 'tool_call': status.textContent = `Running ${event.tool}…`; break;
      case 'validation_error': status.textContent = `Refining step ${event.step}…`; break;
      case 'finished': status.textContent = `Review ${event.status.replaceAll('_', ' ')}.`; break;
    }
    appendEventLine(event);
  };

  urlInput.addEventListener('input', () => {
    syncTargetUI();
  });

  changeUrlBtn.addEventListener('click', () => {
    manualMode = true;
    syncTargetUI();
    urlInput.focus();
    urlInput.select();
  });

  usePageBtn.addEventListener('click', () => {
    if (!capturedTarget) return;
    manualMode = false;
    syncTargetUI();
  });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const active = getActiveTarget();
    if (controller || !apiKey || !active || !input.value.trim()) {
      if (!active) syncTargetUI();
      return;
    }

    const question = input.value;
    const model = modelSelect.value;
    controller = new AbortController();
    trace = null;
    eventCount = 0;
    download.disabled = true;
    events.replaceChildren();
    if (traceCount) traceCount.textContent = '(0)';
    answer.textContent = 'Running review…';
    output.hidden = false;
    status.textContent = 'Starting review…';
    syncTargetUI();

    try {
      trace = await runAgent({
        context: capturedContext,
        tokenCount: capturedTokenCount,
        prUrl: active.target.url,
        apiKey,
        model,
        question,
        signal: controller.signal,
        onEvent,
      });
      answer.textContent = trace.answer;
      download.disabled = false;
    } catch (err) {
      status.textContent = 'Could not start review.';
      answer.textContent = String(err?.message ?? err);
    } finally {
      controller = null;
      syncTargetUI();
    }
  });

  stop.addEventListener('click', () => controller?.abort());

  download.addEventListener('click', () => {
    if (!trace) return;
    const prNum = trace.target?.number ?? 'unknown';
    const url = URL.createObjectURL(new Blob([JSON.stringify(trace, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `pr-review-${prNum}-${Date.now()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  syncTargetUI();
  initReadinessUI(() => getActiveTarget()?.target?.url ?? '');

  return {
    updateContext({ context: nextContext = null, tokenCount: nextTokenCount = 0 }) {
      capturedContext = nextContext;
      capturedTokenCount = nextTokenCount;
      capturedTarget = parsePR(nextContext?.page?.url);
      if (capturedTarget && !controller) {
        manualMode = false;
      }
      if (!controller) {
        syncTargetUI();
      }
      return { hasCapturedPR: Boolean(capturedTarget), target: capturedTarget };
    },
  };
}
