import { buildContext } from './context.js';

const capturing = new Set();
const openPanels = new Map();
const lastCapturedTabByWindow = new Map();
const storageKey = windowId => `window:${windowId}`;

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});

async function captureAndStore(tab) {
  if (!tab?.id || tab.windowId == null || capturing.has(tab.id)) return;
  capturing.add(tab.id);
  lastCapturedTabByWindow.set(tab.windowId, tab.id);
  const key = storageKey(tab.windowId);
  const target = { tabId: tab.id };
  let attached = false;
  let result;

  await chrome.storage.session.set({
    [key]: {
      state: 'loading',
      tabId: tab.id,
      title: tab.title ?? '',
      url: tab.url ?? '',
      updatedAt: Date.now(),
    },
  });

  try {
    if (!/^https?:\/\//i.test(tab.url ?? '')) {
      throw new Error('Open an HTTP or HTTPS page to capture its accessibility context.');
    }
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    const { nodes } = await chrome.debugger.sendCommand(target, 'Accessibility.getFullAXTree');
    const current = await chrome.tabs.get(tab.id);
    if (current.url !== tab.url || current.status === 'loading') {
      throw new Error('The page changed during capture. Try again after it loads.');
    }
    result = {
      state: 'ready',
      tabId: tab.id,
      ...buildContext(tab, nodes),
      updatedAt: Date.now(),
    };
  } catch (error) {
    result = {
      state: 'error',
      tabId: tab.id,
      error: String(error.message ?? error),
      title: tab.title ?? '',
      url: tab.url ?? '',
      updatedAt: Date.now(),
    };
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
    capturing.delete(tab.id);
  }

  await chrome.storage.session.set({ [key]: result });
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'sidepanel') return;
  let registeredWindowId = null;

  port.onMessage.addListener(async message => {
    if (message?.type === 'register' && Number.isInteger(message.windowId)) {
      registeredWindowId = message.windowId;
      openPanels.set(registeredWindowId, port);
      return;
    }
    if (message?.type === 'recapture' && Number.isInteger(message.windowId)) {
      try {
        const [tab] = await chrome.tabs.query({ active: true, windowId: message.windowId });
        if (!tab?.id) {
          port.postMessage({ type: 'recapture_error', message: 'No active tab found.' });
          return;
        }
        if (!tab.url) {
          port.postMessage({
            type: 'recapture_error',
            message: 'Click the AX Page Context toolbar icon on this tab to capture it.',
          });
          return;
        }
        await captureAndStore(tab);
      } catch (error) {
        try {
          port.postMessage({ type: 'recapture_error', message: String(error?.message ?? error) });
        } catch {}
      }
    }
  });

  port.onDisconnect.addListener(() => {
    if (registeredWindowId != null && openPanels.get(registeredWindowId) === port) {
      openPanels.delete(registeredWindowId);
    }
  });
});

chrome.action.onClicked.addListener(tab => {
  if (!tab?.id || tab.windowId == null) return;

  const existingPort = openPanels.get(tab.windowId);
  if (existingPort && lastCapturedTabByWindow.get(tab.windowId) === tab.id) {
    try {
      existingPort.postMessage({ type: 'close' });
      return;
    } catch {
      openPanels.delete(tab.windowId);
    }
  }

  if (!existingPort) {
    // Must be called synchronously inside the click handler to preserve the user gesture.
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  }

  void captureAndStore(tab);
});

chrome.windows.onRemoved.addListener(windowId => {
  openPanels.delete(windowId);
  lastCapturedTabByWindow.delete(windowId);
  void chrome.storage.session.remove(storageKey(windowId));
});
