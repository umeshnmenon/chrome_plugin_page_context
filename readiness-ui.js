// Optional Session 4 readiness action. Session 3 runAgent() and tests are unchanged.
import { parsePR } from './agent.js';

export function initReadinessUI(getTarget) {
  const button = document.getElementById('readiness-run');
  const output = document.getElementById('readiness-output');
  const dashboard = document.getElementById('readiness-dashboard');
  const open = document.getElementById('readiness-open');
  let prefabUrl = null;
  if (open) open.addEventListener('click', () => { if (prefabUrl) chrome.tabs.create({ url: prefabUrl }); });
  if (!button || !output || !dashboard) return;
  let busy = false;
  button.addEventListener('click', async () => {
    if (busy) return;
    const target = parsePR(getTarget());
    if (!target) { output.textContent = 'Select a valid GitHub PR first.'; return; }
    busy = true;
    button.disabled = true;
    output.textContent = 'Checking PR readiness against live GitHub evidence…';
    dashboard.hidden = true;
    prefabUrl = null;
    if (open) open.disabled = true;
    try {
      const response = await fetch('http://127.0.0.1:8765/assess', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: `${target.owner}/${target.repo}`, pr_number: target.number }),
        signal: AbortSignal.timeout(60000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Readiness backend HTTP ${response.status}`);
      const a = data.assessment;
      output.textContent = `${a.verdict.toUpperCase()} · ${a.blockers.length} blockers · ${a.unknowns.length} unknowns · SHA ${a.head_sha.slice(0,12)}. Assessment is advisory.`;
      // sandboxed iframe, without allow-scripts or allow-same-origin. No unsafe DOM insertion.
      prefabUrl = data.prefab_dashboard_url || null;
      if (open) open.disabled = !prefabUrl;
      if (!prefabUrl && data.prefab_error) output.textContent += ` Prefab: ${data.prefab_error}`;
      dashboard.srcdoc = data.dashboard_html;
      dashboard.hidden = false;
    } catch (error) {
      output.textContent = `Readiness unavailable: ${String(error.message || error)}. Start python -m mcp_backend.http_api and retry.`;
    } finally {
      busy = false;
      button.disabled = false;
    }
  });
}
