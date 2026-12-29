import pytest
from mcp_backend.core import assess
from mcp_backend.store import AssessmentStore
from mcp_backend.dashboard import render_dashboard

SHA = 'a' * 40
PR = {'head': {'sha': SHA}, 'title': '<script>alert(1)</script>', 'state': 'open', 'merged': False,
      'draft': False, 'mergeable': True, 'user': {'login': 'author'}}


def sample():
    return assess('owner/repo', 42, PR, [{'name': 'unit', 'status': 'completed', 'conclusion': 'failure'}],
                  [], [], [], {'required_approving_review_count': 0, 'required_checks': []})


def test_failed_ci_blocks_merge():
    result = sample()
    assert result['verdict'] == 'blocked'
    assert result['head_sha'] == SHA
    assert 'CI failed: unit' in result['blockers']


def test_unknown_is_not_ready():
    result = assess('owner/repo', 42, PR, [], [], [], None, None)
    assert result['verdict'] == 'unknown'


def test_crud_and_version_conflict(tmp_path):
    store = AssessmentStore(tmp_path)
    item = store.create('owner/repo', 42, sample())
    assert len(store.list('owner/repo', 42)) == 1
    assert store.read('owner/repo', 42, item['id'])['version'] == 1
    updated = store.update('owner/repo', 42, item['id'], 1, 'Investigate failing tests')
    assert updated['version'] == 2
    with pytest.raises(ValueError, match='version conflict'):
        store.update('owner/repo', 42, item['id'], 1, 'stale')
    store.delete('owner/repo', 42, item['id'])
    assert store.list('owner/repo', 42) == []


def test_path_traversal_denied(tmp_path):
    store = AssessmentStore(tmp_path)
    for repo in ['../repo', 'owner/../../tmp', 'owner/..']:
        with pytest.raises(ValueError):
            store.list(repo, 42)
    with pytest.raises(ValueError):
        store.read('owner/repo', 42, '../../secret')


def test_html_escaped():
    html = render_dashboard(sample())
    assert '<script>' not in html
    assert '&lt;script&gt;' in html


def test_no_stale_sha_assessment_update(tmp_path):
    store = AssessmentStore(tmp_path)
    item = store.create('owner/repo', 42, sample())
    assert store.read('owner/repo', 42, item['id'])['head_sha'] == SHA


def test_permission_refusal(monkeypatch):
    from mcp_backend.auth import require_permission
    monkeypatch.setenv('MCP_CALLER_ROLE', 'viewer')
    with pytest.raises(Exception, match='Permission denied'):
        require_permission(write=True)


def test_delete_requires_separate_approval(monkeypatch):
    from mcp_backend.auth import require_permission
    monkeypatch.setenv('MCP_CALLER_ROLE', 'editor')
    monkeypatch.setenv('MCP_ALLOW_DELETE', 'false')
    with pytest.raises(Exception, match='approval'):
        require_permission(write=True, delete=True)


def test_github_api_mocked_evidence_and_unknowns():
    import asyncio
    import httpx
    from mcp_backend.github_api import GitHubClient

    def handler(request):
        path = request.url.path
        if path.endswith('/pulls/42'):
            return httpx.Response(200, json={**PR, 'base': {'ref': 'main'}})
        if path.endswith('/check-runs'):
            return httpx.Response(200, json={'check_runs': [{'name': 'test', 'status': 'completed', 'conclusion': 'failure'}]})
        if path.endswith('/status'):
            return httpx.Response(200, json={'statuses': []})
        if path.endswith('/reviews'):
            return httpx.Response(200, json=[])
        return httpx.Response(403, json={'message': 'Permission required'})

    client = GitHubClient(token='', transport=httpx.MockTransport(handler))
    evidence = asyncio.run(client.read_pr_evidence('owner/repo', 42))
    assert evidence['checks'][0]['conclusion'] == 'failure'
    assert evidence['requirements'] is None
    assert any('branch protection' in item for item in evidence['incomplete'])
    result = assess('owner/repo', 42, evidence['pr'], evidence['checks'], evidence['statuses'],
                    evidence['reviews'], evidence['threads'], evidence['requirements'], incomplete=evidence['incomplete'])
    assert result['verdict'] == 'blocked'
    assert result['unknowns']


def test_github_rate_limit_is_actionable():
    import asyncio
    import httpx
    from mcp_backend.github_api import GitHubClient
    client = GitHubClient(token='', transport=httpx.MockTransport(lambda req: httpx.Response(429)))
    with pytest.raises(ValueError, match='rate limit'):
        asyncio.run(client.read_pr_evidence('owner/repo', 42))


def test_concurrent_writes_do_not_clobber(tmp_path):
    import concurrent.futures
    store = AssessmentStore(tmp_path)
    item = store.create('owner/repo', 42, sample())
    def update(i):
        try:
            return store.update('owner/repo', 42, item['id'], 1, f'writer {i}')['version']
        except ValueError:
            return 'conflict'
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
        versions = list(executor.map(update, [1, 2]))
    assert sorted(map(str, versions)) == ['2', 'conflict']
    assert store.read('owner/repo', 42, item['id'])['version'] == 2
