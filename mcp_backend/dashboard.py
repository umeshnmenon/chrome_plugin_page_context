"""Prefab dashboard with a simple local HTML fallback for unsupported versions."""
from __future__ import annotations
from html import escape


def render_dashboard(assessment: dict) -> str:
    """Render a self-contained static dashboard. Used for Chrome-tab display and tests."""
    title = escape(str(assessment.get('title') or 'Pull request readiness'))
    verdict = escape(str(assessment.get('verdict', 'unknown')))
    def rows(name, items):
        return '<section><h2>' + name + '</h2><ul>' + ''.join('<li>' + escape(str(x)) + '</li>' for x in items) + '</ul></section>'
    return ('<!doctype html><html lang="en"><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>PR Readiness</title><style>body{max-width:850px;margin:3rem auto;padding:0 1.5rem;'
            'font:16px/1.6 system-ui;background:#f8fafc;color:#0f172a}section{background:white;'
            'border:1px solid #cbd5e1;border-radius:12px;padding:1rem;margin:1rem 0}'
            'h1{font-size:1.8rem}h2{font-size:1.2rem}.verdict{font-weight:700;color:#9a3412}'
            '</style><main><h1>' + title + '</h1><p class="verdict">Verdict: ' + verdict + '</p>'
            '<p>Commit: <code>' + escape(str(assessment.get('head_sha', ''))) + '</code></p>'
            + rows('Blockers', assessment.get('blockers', []))
            + rows('Unknowns', assessment.get('unknowns', []))
            + rows('Warnings', assessment.get('warnings', []))
            + '<p>Advisory only. Verify current SHA before merging.</p></main></html>')


def build_prefab(assessment: dict):
    """Build actual Prefab UI; caller may expose it as MCP App tool."""
    from prefab_ui.app import PrefabApp
    from prefab_ui.components import H3, Card, CardContent, Column, Grid, Metric, Muted, DataTable, DataTableColumn
    app = PrefabApp(title='PR Readiness')
    with app:
        with Column(gap=4, css_class='p-6'):
            H3(f"PR #{assessment['pr_number']}: {assessment['title']}")
            Muted(f"{assessment['repository']} · {assessment['head_sha'][:12]} · {assessment['verdict']}")
            with Grid(columns=3, gap=4):
                for label, value in [('Verdict', assessment['verdict']), ('Blockers', str(len(assessment['blockers']))), ('Unknowns', str(len(assessment['unknowns'])) )]:
                    with Card():
                        with CardContent(css_class='p-4'):
                            Metric(label=label, value=value)
            findings = ([{'type': 'Blocker', 'detail': x} for x in assessment['blockers']]
                        + [{'type': 'Unknown', 'detail': x} for x in assessment['unknowns']]
                        + [{'type': 'Warning', 'detail': x} for x in assessment['warnings']])
            DataTable(columns=[DataTableColumn(key='type', header='Type', sortable=True),
                               DataTableColumn(key='detail', header='Finding')],
                      rows=findings, search=True)
    return app
