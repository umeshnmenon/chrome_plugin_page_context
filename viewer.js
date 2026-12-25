import { initPRAgent } from './agent-ui.js';
import {
  GEMINI_MODELS,
  DEFAULT_MODEL,
  askPageContext,
  estimatePaidEquivalentUsd,
} from './llm.js';

const byId = id => document.getElementById(id);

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

// --- Tabs ---
const tabButtons = [
  { id: 'chat', tab: byId('tab-chat'), panel: byId('panel-chat') },
  { id: 'agent', tab: byId('tab-agent'), panel: byId('panel-agent') },
  { id: 'tree', tab: byId('tab-tree'), panel: byId('panel-tree') },
];

function selectTab(name, { focus = false } = {}) {
  for (const entry of tabButtons) {
    const active = entry.id === name;
    entry.tab.setAttribute('aria-selected', String(active));
    entry.tab.tabIndex = active ? 0 : -1;
    entry.panel.hidden = !active;
    if (active && focus) entry.tab.focus();
  }
}

for (const [index, entry] of tabButtons.entries()) {
  entry.tab.addEventListener('click', () => selectTab(entry.id));
  entry.tab.addEventListener('keydown', event => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      selectTab(tabButtons[(index + 1) % tabButtons.length].id, { focus: true });
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      selectTab(tabButtons[(index - 1 + tabButtons.length) % tabButtons.length].id, { focus: true });
    }
  });
}

function highlightNode(nodeId) {
  selectTab('tree');
  const target = document.getElementById(`ax-node-${nodeId}`);
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('node-highlight');
  void target.offsetWidth;
  target.classList.add('node-highlight');
  setTimeout(() => target.classList.remove('node-highlight'), 2200);
}

// --- Shared Header & Model Controls ---
const titleEl = byId('title');
const urlEl = byId('url');
const statusEl = byId('status');
const treeStatsEl = byId('tree-stats');
const modelSelect = byId('model');
const keyWarning = byId('key-warning');
const closeBtn = byId('close-panel');
const recaptureBtn = byId('recapture');

for (const model of GEMINI_MODELS) {
  const opt = document.createElement('option');
  opt.value = model.id;
  opt.textContent = model.label;
  modelSelect.append(opt);
}
modelSelect.value = DEFAULT_MODEL;

const apiKey = await loadApiKey();
if (!apiKey) {
  keyWarning.textContent = 'Gemini API key missing. Add GEMINI_API_KEY to .env, run .\\sync-env.ps1, then reload the extension.';
  keyWarning.hidden = false;
}

// --- Always-visible PR Review Agent ---
const prAgent = initPRAgent({ context: null, tokenCount: 0, apiKey, modelSelect });

// --- Chat UI ---
const chatNoCapture = byId('chat-no-capture');
const chatShell = byId('chat');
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
let currentCapture = null;
let currentTabId = null;
let validNodeIds = new Set();

const scrollToBottom = () => {
  chatMessages.scrollTop = chatMessages.scrollHeight;
};

const setBusy = busy => {
  sendBtn.disabled = busy;
  questionInput.disabled = busy;
  modelSelect.disabled = busy;
  stopBtn.hidden = !busy;
};

const resetChat = () => {
  activeController?.abort();
  history.length = 0;
  for (const el of [...chatMessages.querySelectorAll('.msg')]) el.remove();
  chatEmpty.hidden = false;
  chatStatus.textContent = '';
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
  if (!question || activeController || !currentCapture) return;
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
      contextJson: currentCapture.json,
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
        ? `Done in ${reply.latencyMs} ms (recovered on retry)`
        : `Done in ${reply.latencyMs} ms`)
      : `Validation error after retry (${reply.latencyMs} ms)`;
  } catch (err) {
    body.classList.remove('streaming');
    if (err.name === 'AbortError') {
      body.textContent = streamedAny ? `${body.textContent} [stopped]` : '[Stopped by user]';
      chatStatus.textContent = 'Stopped.';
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

stopBtn.addEventListener('click', () => activeController?.abort());

clearBtn.addEventListener('click', () => {
  resetChat();
  questionInput.focus();
});

for (const chip of chatEmpty.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => void submitQuestion(chip.dataset.prompt ?? chip.textContent));
}

// --- Tree Rendering & Copy ---
const treeNoCapture = byId('tree-no-capture');
const captureSection = byId('capture');
const treeEl = byId('tree');
const jsonEl = byId('json');
const copyBtn = byId('copy');
let lastStats = '';

copyBtn.addEventListener('click', async () => {
  if (!currentCapture) return;
  try {
    await navigator.clipboard.writeText(currentCapture.json);
    statusEl.textContent = `Copied · ${lastStats}`;
  } catch {
    statusEl.textContent = 'Clipboard unavailable. Expand View context JSON below.';
  }
});

function renderCapture(result, { autoSelectTab = false } = {}) {
  if (!result) {
    currentCapture = null;
    validNodeIds = new Set();
    titleEl.textContent = 'AX Page Context';
    titleEl.title = '';
    urlEl.textContent = '';
    urlEl.title = '';
    statusEl.textContent = 'Click extension icon on any page to capture · PR Agent ready';
    chatNoCapture.hidden = false;
    chatShell.hidden = true;
    treeNoCapture.hidden = false;
    captureSection.hidden = true;
    prAgent.updateContext({ context: null, tokenCount: 0 });
    if (autoSelectTab) selectTab('agent');
    return;
  }

  if (result.state === 'loading') {
    titleEl.textContent = result.title || 'Capturing page…';
    titleEl.title = result.title || '';
    urlEl.textContent = result.url || '';
    urlEl.title = result.url || '';
    statusEl.textContent = 'Capturing accessibility tree…';
    return;
  }

  if (result.state === 'error' || result.error) {
    currentCapture = null;
    validNodeIds = new Set();
    titleEl.textContent = result.title || 'AX Page Context';
    titleEl.title = result.title || '';
    urlEl.textContent = result.url || '';
    urlEl.title = result.url || '';
    statusEl.textContent = result.error ?? 'Capture unavailable.';
    chatNoCapture.hidden = false;
    chatShell.hidden = true;
    treeNoCapture.hidden = false;
    captureSection.hidden = true;
    prAgent.updateContext({ context: null, tokenCount: 0 });
    if (autoSelectTab) selectTab('agent');
    return;
  }

  const { context, json, tokenCount, tabId } = result;
  if (tabId !== currentTabId) {
    resetChat();
    currentTabId = tabId;
  }
  currentCapture = { context, json, tokenCount };

  const { nodes, omittedNodes } = context.accessibilityTree;
  validNodeIds = new Set(nodes.map(node => node.id));

  titleEl.textContent = context.page.name;
  titleEl.title = context.page.name;
  urlEl.textContent = context.page.url ?? '';
  urlEl.title = context.page.url ?? '';

  const partial = nodes.filter(node => node.partial).length;
  lastStats = [
    `${tokenCount}/2,000 tok`,
    `${nodes.length} nodes`,
    omittedNodes ? `${omittedNodes} omitted` : '',
    partial ? `${partial} shortened` : '',
  ].filter(Boolean).join(' · ');
  statusEl.textContent = lastStats;
  treeStatsEl.textContent = lastStats;

  treeEl.replaceChildren();
  const branches = new Map();
  for (const node of nodes) {
    const parent = branches.get(node.parent) ?? treeEl;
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
  jsonEl.textContent = json;

  chatNoCapture.hidden = true;
  chatShell.hidden = false;
  treeNoCapture.hidden = true;
  captureSection.hidden = false;

  const { hasCapturedPR } = prAgent.updateContext({ context, tokenCount });
  if (autoSelectTab) {
    selectTab(hasCapturedPR ? 'agent' : 'chat');
  }
}

// --- Side Panel Window Binding & Port Lifecycle ---
const { id: windowId } = await chrome.windows.getCurrent();
const key = `window:${windowId}`;
let isClosing = false;
let port = null;

function connectPort() {
  if (isClosing) return;
  try {
    port = chrome.runtime.connect({ name: 'sidepanel' });
    port.postMessage({ type: 'register', windowId });
    port.onMessage.addListener(message => {
      if (message?.type === 'close') {
        isClosing = true;
        window.close();
      } else if (message?.type === 'recapture_error' && message.message) {
        statusEl.textContent = message.message;
      }
    });
    port.onDisconnect.addListener(() => {
      port = null;
      if (!isClosing) {
        setTimeout(connectPort, 150);
      }
    });
  } catch {
    port = null;
  }
}

connectPort();

window.addEventListener('pagehide', () => {
  isClosing = true;
  try { port?.disconnect(); } catch {}
});

closeBtn.addEventListener('click', () => {
  isClosing = true;
  window.close();
});

recaptureBtn.addEventListener('click', () => {
  if (!port) connectPort();
  try {
    port?.postMessage({ type: 'recapture', windowId });
  } catch {
    statusEl.textContent = 'Click the AX Page Context toolbar icon on this tab to capture it.';
  }
});

// Initial load
const initialData = (await chrome.storage.session.get(key))[key] ?? null;
renderCapture(initialData, { autoSelectTab: true });

// React to subsequent captures (e.g., clicking extension icon on another tab)
chrome.storage.session.onChanged.addListener(changes => {
  if (!Object.hasOwn(changes, key)) return;
  const next = changes[key].newValue ?? null;
  const isNewReady = next?.state === 'ready' && next?.tabId !== currentTabId;
  renderCapture(next, { autoSelectTab: isNewReady });
});
