"""GitHub HTTP adapter. Access is GET-only, hosts/paths are fixed by the application."""
from __future__ import annotations
import os
import re
import httpx
from .core import validate_target


class GitHubClient:
    def __init__(self, token: str | None = None, transport=None):
        self.token = token if token is not None else os.environ.get('GITHUB_TOKEN', '')
        self.transport = transport

    async def _get(self, path: str, params: dict | None = None):
        headers = {'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'}
        if self.token:
            headers['Authorization'] = f'Bearer {self.token}'
        async with httpx.AsyncClient(base_url='https://api.github.com', headers=headers,
                                     timeout=15, follow_redirects=False, transport=self.transport) as client:
            try:
                resp = await client.get(path, params=params)
            except httpx.TimeoutException as exc:
                raise ValueError('GitHub request timed out. Retry after checking connectivity.') from exc
            except httpx.RequestError as exc:
                raise ValueError('GitHub unavailable. Verify connectivity and retry.') from exc
        if resp.status_code == 404:
            raise ValueError('GitHub returned 404. Confirm repository, PR, and token access.')
        if resp.status_code in (401, 403):
            raise ValueError('GitHub access denied or rate limited. Check token permissions and X-RateLimit-Reset.')
        if resp.status_code == 429:
            raise ValueError('GitHub rate limit reached. Retry after Retry-After or rate limit reset.')
        if not resp.is_success:
            raise ValueError(f'GitHub HTTP {resp.status_code}. Retry or inspect API permissions.')
        return resp.json(), 'next' in resp.links

    async def read_pr_evidence(self, repo: str, number: int) -> dict:
        validate_target(repo, number)
        prefix = '/repos/' + repo
        pr, _ = await self._get(prefix + f'/pulls/{number}')
        head = pr.get('head', {}).get('sha')
        if not isinstance(head, str) or not re.fullmatch('[a-fA-F0-9]{40}', head):
            raise ValueError('Invalid PR head SHA. Retry metadata retrieval.')
        incomplete = []
        async def optional(label, path, params=None):
            try:
                data, has_more = await self._get(path, params)
                if has_more:
                    incomplete.append(label + ' pagination')
                return data
            except ValueError:
                incomplete.append(label + ' endpoint unavailable')
                return None
        checks = await optional('check runs', prefix + f'/commits/{head}/check-runs', {'per_page': 100})
        statuses = await optional('commit statuses', prefix + f'/commits/{head}/status', {'per_page': 100})
        reviews = await optional('reviews', prefix + f'/pulls/{number}/reviews', {'per_page': 100})
        # REST review comments cannot establish resolution status. Thread status remains explicitly unknown.
        protection = await optional('branch protection', prefix + '/branches/' + pr['base']['ref'].replace('/', '%2F') + '/protection')
        requirements = None
        if protection is not None:
            required_checks = (protection.get('required_status_checks') or {}).get('contexts') or []
            required_reviews = protection.get('required_pull_request_reviews') or {}
            requirements = {
                'required_checks': required_checks,
                'required_approving_review_count': required_reviews.get('required_approving_review_count', 0),
                'additional_rules_unverified': True,
            }
        return {
            'pr': pr,
            'checks': (checks or {}).get('check_runs', []) if isinstance(checks, dict) else [],
            'statuses': (statuses or {}).get('statuses', []) if isinstance(statuses, dict) else [],
            'reviews': reviews or [],
            'threads': None,
            'requirements': requirements,
            'incomplete': incomplete,
        }
