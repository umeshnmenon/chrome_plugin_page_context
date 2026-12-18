import {
  GEMINI_MODELS,
  DEFAULT_MODEL,
  askPageContext,
  estimatePaidEquivalentUsd,
} from './llm.js';

const byId = id => document.getElementById(id);
const status = byId('status');
const { id } = await chrome.tabs.getCurrent();
const result = (await chrome.storage.session.get(String(id)))[id];

async function loadApiKey() {
  try {
    const config = await import('./config.js');
    return String(config.GEMINI_API_KEY ?? '').trim();
  } catch {
    return '';
  }
}

function makeBadge(text, variant = '') {
  const el = document.createElement('span');
  el.className = variant ? `badge badge-${variant}` : 'badge';
  el.textContent = text;
  return el;
}

function highlightNode(nodeId) {
  const target = document.getElementById(`ax-node-${nodeId}`);
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('node-highlight');
  void target.offsetWidth;
  target.classList.add('node-highlight');
  setTimeout(() => target.classList.remove('node-highlight'), 2200);
}

if (!result || result.error) {
  status.textContent = result?.error ?? 'Capture expired. Open a new capture from the source tab.';
} else {
  const { context, json, tokenCount } = result;
  const { nodes, omittedNodes } = context.accessibilityTree;
  const validNodeIds = new Set(nodes.map(node => node.id));

  byId('title').textContent = context.page.name;
  byId('url').textContent = context.page.url ?? '';
  const partial = nodes.filter(node => node.partial).length;
  const stats = [
    `${tokenCount} / 2,000 tokens`,
    `${nodes.length} nodes`,
    omittedNodes ? `${omittedNodes} omitted` : '',
    partial ? `${partial} shortened labels` : '',
  ].filter(Boolean).join(' · ');
  status.textContent = stats;

  // Render accessibility tree with stable node IDs for citations.
  const branches = new Map();
  for (const node of nodes) {
    const parent = branches.get(node.parent) ?? byId('tree');
    const item = document.createElement('li');
    item.id = `ax-node-${node.id}`;
    const nodeIdEl = document.createElement('span');
    nodeIdEl.className = 'node-id';
    nodeIdEl.textContent = `#${node.id}`;
    const role = document.createElement('span');
    role.className = 'role';
    role.textContent = node.role;
    item.append(nodeIdEl, role, document.createTextNode(node.name ? ` ${node.name}` : ''));
    const children = document.createElement('ol');
    item.append(children);
    parent.append(item);
    branches.set(node.id, children);
  }
  byId('json').textContent = json;
  byId('capture').hidden = false;
  byId('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(json);
      status.textContent = `Copied · ${stats}`;
    } catch {
      status.textContent = 'Clipboard unavailable. Expand View context JSON to copy manually.';
    }
  });

  // Initialize Chatbot UI.
  const apiKey = await loadApiKey();
  const modelSelect = byId('model');
  for (const model of GEMINI_MODELS) {
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = model.label;
    modelSelect.append(opt);
  }
  modelSelect.value = DEFAULT_MODEL;

  const keyWarning = byId('key-warning');
  if (!apiKey) {
    keyWarning.textContent = 'Gemini API key not loaded. Add GEMINI_API_KEY to .env, run .\\sync-env.ps1 to generate config.js, then reload the extension.';
    keyWarning.hidden = false;
  }

  const chatMessages = byId('chat-messages');
  const chatEmpty = byId('chat-empty');
  const chatForm = byId('chat-form');
  const questionInput = byId('question');
  const sendBtn = byId('send');
  const stopBtn = byId('stop');
  const clearBtn = byId('clear-chat');
  const chatStatus = byId('chat-status');

  const history = [];
  let activeController = null;

  const scrollToBottom = () => {
    chatMessages.scrollTop = chatMessages.scrollHeight;
  };

  const setBusy = busy => {
    sendBtn.disabled = busy;
    questionInput.disabled = busy;
    modelSelect.disabled = busy;
    stopBtn.hidden = !busy;
  };

  const appendUserMessage = text => {
    chatEmpty.hidden = true;
    const msg = document.createElement('article');
    msg.className = 'msg msg-user';
    const body = document.createElement('p');
    body.className = 'msg-text';
    body.textContent = text;
    msg.append(body);
    chatMessages.append(msg);
    scrollToBottom();
  };

  const createAssistantMessage = () => {
    chatEmpty.hidden = true;
    const msg = document.createElement('article');
    msg.className = 'msg msg-assistant';
    const body = document.createElement('p');
    body.className = 'msg-text streaming';
    body.textContent = 'Thinking…';
    msg.append(body);
    chatMessages.append(msg);
    scrollToBottom();
    return { msg, body };
  };

  const submitQuestion = async rawQuestion => {
    const question = rawQuestion.trim();
    if (!question || activeController) return;
    if (!apiKey) {
      chatStatus.textContent = 'Missing config.js. Run .\\sync-env.ps1 first.';
      return;
    }

    const model = modelSelect.value;
    questionInput.value = '';
    appendUserMessage(question);
    const { msg, body } = createAssistantMessage();

    activeController = new AbortController();
    setBusy(true);
    chatStatus.textContent = `Connecting to ${model}…`;

    let streamedAny = false;
    try {
      const reply = await askPageContext({
        apiKey,
        model,
        contextJson: json,
        validNodeIds,
        history,
        question,
        signal: activeController.signal,
        onStatus: text => {
          chatStatus.textContent = text;
        },
        onStreamText: (text, attempt) => {
          if (attempt === 2 && !text) {
            body.textContent = 'Retrying with schema error feedback…';
            streamedAny = false;
            return;
          }
          streamedAny = true;
          body.textContent = text;
          scrollToBottom();
        },
      });

      body.classList.remove('streaming');
      if (reply.ok && reply.data) {
        const data = reply.data;
        body.textContent = data.answer;
        history.push({ role: 'user', text: question });
        history.push({ role: 'model', text: reply.rawText });

        const meta = document.createElement('div');
        meta.className = 'msg-meta';
        meta.append(
          makeBadge(data.grounded ? 'Grounded' : 'Not on page', data.grounded ? 'ok' : 'warn'),
          makeBadge(`Confidence: ${data.confidence}`),
          makeBadge(reply.retried ? 'Valid JSON (retried)' : 'Valid JSON', reply.retried ? 'warn' : 'ok'),
          makeBadge(reply.model),
          makeBadge(`${reply.latencyMs} ms${reply.ttftMs != null ? ` (TTFT ${reply.ttftMs} ms)` : ''}`),
        );

        const inTok = reply.usage.promptTokenCount;
        const outTok = reply.usage.candidatesTokenCount + reply.usage.thoughtsTokenCount;
        const paidEst = estimatePaidEquivalentUsd(reply.model, inTok, outTok);
        meta.append(makeBadge(`${inTok}+${outTok} tok · $0.00 free (est $${paidEst.toFixed(5)})`));

        for (const nodeId of data.citedNodeIds) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cite-btn';
          btn.textContent = `Node #${nodeId}`;
          btn.addEventListener('click', () => highlightNode(nodeId));
          meta.append(btn);
        }
        msg.append(meta);

        if (data.followUpQuestions.length) {
          const followups = document.createElement('div');
          followups.className = 'followups';
          for (const fq of data.followUpQuestions) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'chip';
            chip.textContent = fq;
            chip.addEventListener('click', () => void submitQuestion(fq));
            followups.append(chip);
          }
          msg.append(followups);
        }
      } else {
        if (!streamedAny) body.textContent = 'Model response failed JSON schema validation even after retrying once.';
        const meta = document.createElement('div');
        meta.className = 'msg-meta';
        meta.append(
          makeBadge('Invalid JSON after retry', 'err'),
          makeBadge(reply.model),
          makeBadge(`${reply.latencyMs} ms`),
        );
        msg.append(meta);
        if (reply.validationError) {
          const errP = document.createElement('p');
          errP.className = 'warning';
          errP.textContent = `Validation error: ${reply.validationError}`;
          msg.append(errP);
        }
      }

      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = reply.retried ? 'View JSON (after retry)' : 'View JSON';
      const pre = document.createElement('pre');
      try {
        pre.textContent = JSON.stringify(JSON.parse(reply.rawText), null, 2);
      } catch {
        pre.textContent = reply.rawText || '(empty response)';
      }
      details.append(summary, pre);
      msg.append(details);

      chatStatus.textContent = reply.ok
        ? (reply.retried
          ? `Done in ${reply.latencyMs} ms (recovered on retry after: ${reply.firstAttemptError})`
          : `Done in ${reply.latencyMs} ms`)
        : `Completed with validation error after retry (${reply.latencyMs} ms)`;
    } catch (err) {
      body.classList.remove('streaming');
      if (err.name === 'AbortError') {
        body.textContent = streamedAny ? `${body.textContent} [stopped]` : '[Stopped by user]';
        chatStatus.textContent = 'Streaming stopped.';
      } else {
        body.textContent = String(err.message ?? err);
        msg.append(makeBadge('Request failed', 'err'));
        chatStatus.textContent = 'Error sending question.';
      }
    } finally {
      activeController = null;
      setBusy(false);
      scrollToBottom();
      questionInput.focus();
    }
  };

  chatForm.addEventListener('submit', event => {
    event.preventDefault();
    void submitQuestion(questionInput.value);
  });

  questionInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submitQuestion(questionInput.value);
    }
  });

  stopBtn.addEventListener('click', () => {
    activeController?.abort();
  });

  clearBtn.addEventListener('click', () => {
    activeController?.abort();
    history.length = 0;
    for (const el of [...chatMessages.querySelectorAll('.msg')]) el.remove();
    chatEmpty.hidden = false;
    chatStatus.textContent = '';
    questionInput.focus();
  });

  for (const chip of chatEmpty.querySelectorAll('.chip')) {
    chip.addEventListener('click', () => void submitQuestion(chip.dataset.prompt ?? chip.textContent));
  }

  byId('chat').hidden = false;
}
