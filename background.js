import { buildContext } from './context.js';

const capturing = new Set();

chrome.action.onClicked.addListener(async tab => {
  if (!tab.id || capturing.has(tab.id)) return;
  capturing.add(tab.id);
  const target = { tabId: tab.id };
  let attached = false;
  let result;

  try {
    if (!/^https?:\/\//i.test(tab.url ?? '')) {
      throw new Error('Open an HTTP or HTTPS page and try again.');
    }
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    const { nodes } = await chrome.debugger.sendCommand(target, 'Accessibility.getFullAXTree');
    const current = await chrome.tabs.get(tab.id);
    if (current.url !== tab.url || current.status === 'loading') {
      throw new Error('The page changed during capture. Try again after it loads.');
    }
    result = buildContext(tab, nodes);
  } catch (error) {
    result = { error: String(error.message ?? error) };
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
    capturing.delete(tab.id);
  }

  const viewer = await chrome.tabs.create({
    windowId: tab.windowId,
    openerTabId: tab.id,
    index: tab.index + 1,
    active: false,
  });
  await chrome.storage.session.set({ [String(viewer.id)]: result });
  await chrome.tabs.update(viewer.id, { url: chrome.runtime.getURL('viewer.html'), active: true });
});

chrome.tabs.onRemoved.addListener(tabId => {
  void chrome.storage.session.remove(String(tabId));
});
