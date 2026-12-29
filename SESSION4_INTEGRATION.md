# Session 4 integration with the existing Chrome extension

The **Session 3 PR Review Agent remains unmodified**. This package adds an optional
"Assess merge readiness" control that uses the local, read-only bridge to the
same deterministic GitHub assessment engine exposed by the MCP server.

## Apply to `ax-page-context`

1. Copy `mcp_backend/`, `readiness-ui.js`, `requirements.txt` and `.env.example`
   into the root of the existing extension project.
2. In `agent-ui.js`, add this import:

   ```js
   import { initReadinessUI } from './readiness-ui.js';
   ```

3. Just before the `syncTargetUI();` call near the end of `initPRAgent`, add:

   ```js
   initReadinessUI(() => getActiveTarget()?.target?.url ?? '');
   ```

4. In `viewer.html`, immediately after the `</form>` closing `agent-form`, add:

   ```html
   <section class="readiness-section" aria-label="Merge readiness">
     <button id="readiness-run" class="btn-sm" type="button">Assess merge readiness</button>
     <button id="readiness-open" class="btn-sm" type="button" disabled>Open Prefab dashboard</button>
     <p id="readiness-output" role="status"></p>
     <iframe id="readiness-dashboard" title="PR readiness dashboard"
       sandbox="" style="width:100%;height:490px;border:1px solid #cbd5e1;border-radius:8px"
       hidden></iframe>
   </section>
   ```

5. Append `"http://127.0.0.1:8765/*"` to `manifest.json` `host_permissions`.
6. Run the bridge with `python -m mcp_backend.http_api`, then reload the unpacked extension.

The sidebar uses a static, sandboxed preview. Its **Open Prefab dashboard** control opens genuine Prefab-generated interactive HTML in a normal tab served from a short-lived, random localhost URL (needed because Chrome extension CSP prevents loading Prefab's remote scripts in extension pages).

The extension **does not send Gemini credentials to the backend**. The backend
always uses unauthenticated public GitHub API access. The independent MCP server can use a read-only `GITHUB_TOKEN` for authorized private-repo access. The HTTP bridge is localhost-only and GET-only to GitHub. Its
`POST /assess` never changes GitHub or local assessment history.

## MCP assignment workflow

Run `python -m mcp_backend.server` in another terminal. Via MCP Inspector or
an MCP-capable agent, use this single instruction:

> Fetch live merge-readiness evidence for `owner/repo` PR 123, create a local
> assessment after asking for approval, list historical assessments, and show
> the saved result with `show_prefab_readiness_dashboard`.

Start the Prefab server using `python -m mcp_backend.prefab_server`; it
exposes a real Prefab MCP App. The Inspector can exercise every tool without
an LLM; a compatible MCP host must connect to both servers for the single-prompt
end-to-end demo. **The existing Session 3 browser agent does not yet orchestrate
MCP tool calls from its Gemini reasoning loop**; its optional readiness button
uses the separate HTTP bridge instead. This distinction matters for the
assignment evaluation.
