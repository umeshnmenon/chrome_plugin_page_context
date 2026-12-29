"""Loopback-only bridge for the existing Chrome extension.

This does not replace the MCP server: it provides an HTTP adapter so MV3 can
invoke the same deterministic assessment service. Never expose on 0.0.0.0.
"""
from __future__ import annotations
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
from .core import assess, validate_target
from .github_api import GitHubClient
from .store import AssessmentStore
from .dashboard import render_dashboard
import asyncio
import secrets
import time
from pathlib import Path

HOST = '127.0.0.1'
PORT = int(os.getenv('READINESS_PORT', '8765'))
ORIGIN = 'chrome-extension://'
dashboards = {}  # ephemeral random tokens -> (expiry, HTML)
store = AssessmentStore(os.getenv('ASSESSMENT_DIR', str(Path(__file__).resolve().parent.parent / 'data' / 'assessments')))

class Handler(BaseHTTPRequestHandler):
    def _cors(self):
        origin = self.headers.get('Origin', '')
        if origin.startswith(ORIGIN) and len(origin) < 100 and origin[len(ORIGIN):].isalnum():
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')

    def _reply(self, code, result):
        payload = json.dumps(result, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self._cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        if self.path == '/health':
            return self._reply(200, {'ok': True, 'service': 'engineering-intelligence'})
        if self.path.startswith('/dashboard/'):
            key = self.path[len('/dashboard/'):]
            cached = dashboards.get(key)
            if not cached or cached[0] < time.time():
                return self._reply(404, {'error': 'Dashboard expired. Re-run the assessment.'})
            html = cached[1].encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Length', str(len(html)))
            self.end_headers()
            self.wfile.write(html)
            return
        return self._reply(404, {'error': 'Unknown route. Use /health, /dashboard/<token> or POST /assess.'})

    def do_POST(self):
        if self.path != '/assess':
            return self._reply(404, {'error': 'Unknown route. Use POST /assess.'})
        origin = self.headers.get('Origin', '')
        # Browsers without the extension origin cannot invoke the bridge.
        if not (origin.startswith(ORIGIN) and len(origin) < 100 and origin[len(ORIGIN):].isalnum()):
            return self._reply(403, {'error': 'Only the Chrome extension origin may invoke /assess.'})
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if length <= 0 or length > 4096:
                raise ValueError('Request must contain a JSON payload smaller than 4 KB.')
            data = json.loads(self.rfile.read(length))
            repo, number = validate_target(data.get('repo'), data.get('pr_number'))
            evidence = asyncio.run(GitHubClient(token="").read_pr_evidence(repo, number))
            result = assess(repo, number, evidence['pr'], evidence['checks'], evidence['statuses'],
                            evidence['reviews'], evidence['threads'], evidence['requirements'], incomplete=evidence['incomplete'])
            # Prefab's interactive HTML must open in a normal browser tab, since
            # Chrome extension pages cannot load scripts from remote CDNs.
            # The embedded side-panel preview is always static/sandboxed.
            prefab_url = None
            prefab_error = None
            try:
                from .dashboard import build_prefab
                prefab_html = build_prefab(result).html()
                token = secrets.token_urlsafe(24)
                # Bounded, short-lived in-memory dashboard. No persistence or write.
                for key in list(dashboards):
                    if dashboards[key][0] < time.time():
                        dashboards.pop(key, None)
                if len(dashboards) > 24:
                    dashboards.pop(next(iter(dashboards)))
                dashboards[token] = (time.time() + 600, prefab_html)
                prefab_url = f'http://{HOST}:{PORT}/dashboard/{token}'
            except Exception:
                prefab_error = 'Prefab UI unavailable. Check that prefab-ui and fastmcp are installed correctly.' 
            return self._reply(200, {'assessment': result, 'dashboard_html': render_dashboard(result),
                                     'prefab_dashboard_url': prefab_url, 'prefab_error': prefab_error,
                                     'message': 'Preview only. Use MCP create_assessment to persist with editor permission.'})
        except (ValueError, json.JSONDecodeError, KeyError) as exc:
            return self._reply(400, {'error': str(exc)})
        except Exception:
            return self._reply(502, {'error': 'Assessment failed. Check the backend logs and retry.'})

if __name__ == '__main__':
    print(f'Extension readiness bridge listening on http://{HOST}:{PORT} (loopback only)')
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
