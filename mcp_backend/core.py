"""Deterministic PR readiness logic. No LLM dependency or external side effects."""
from __future__ import annotations
from datetime import datetime, timezone
import re

REPO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}$")
SHA = re.compile(r"^[a-fA-F0-9]{40}$")
PASS = {'success', 'neutral', 'skipped'}
FAIL = {'failure', 'timed_out', 'action_required', 'cancelled', 'startup_failure'}


def validate_target(repo: str, number: int) -> tuple[str, int]:
    if not isinstance(repo, str) or not REPO.fullmatch(repo) or '..' in repo.split('/')[-1]:
        raise ValueError('Invalid repository. Supply owner/repo, using a GitHub repository name.')
    if type(number) is not int or not 0 < number <= 2147483647:
        raise ValueError('Invalid pull request number. Supply a positive integer.')
    return repo, number


def assess(repo: str, number: int, pr: dict, checks: list[dict], statuses: list[dict],
           reviews: list[dict], threads: list[dict] | None, requirements: dict | None,
           *, incomplete: list[str] | None = None) -> dict:
    validate_target(repo, number)
    head = pr.get('head', {}).get('sha')
    if not isinstance(head, str) or not SHA.fullmatch(head):
        raise ValueError('GitHub did not return a valid PR head SHA. Retry PR metadata retrieval.')
    blockers, unknown, warnings = [], [], []
    incomplete = incomplete or []
    if pr.get('state') != 'open' or pr.get('merged'):
        blockers.append('PR is not open')
    if pr.get('draft'):
        blockers.append('PR is in draft state')
    if pr.get('mergeable') is False:
        blockers.append('GitHub reports merge conflicts')
    elif pr.get('mergeable') is None:
        unknown.append('GitHub has not calculated mergeability')
    # Combine check runs and commit statuses; neither should imply requiredness.
    if not checks and not statuses:
        unknown.append('No CI check or status evidence was returned')
    for c in checks:
        name = c.get('name') or '(unnamed check)'
        if c.get('status') != 'completed':
            unknown.append(f'CI pending: {name}')
        elif c.get('conclusion') in FAIL:
            blockers.append(f'CI failed: {name}')
        elif c.get('conclusion') not in PASS:
            unknown.append(f'CI inconclusive: {name}')
    for s in statuses:
        name = s.get('context') or '(unnamed status)'
        if s.get('state') in {'failure', 'error'}:
            blockers.append(f'Commit status failed: {name}')
        elif s.get('state') != 'success':
            unknown.append(f'Commit status pending/unknown: {name}')
    # Evidence for review count is NOT a substitute for branch protection approval calculation.
    if requirements is None:
        unknown.append('Required approvals/checks and branch rules could not be verified')
    else:
        required = requirements.get('required_approving_review_count')
        if required is not None:
            latest = {}
            for r in sorted(reviews, key=lambda r: r.get('submitted_at') or ''):
                user = (r.get('user') or {}).get('login')
                if user and user != (pr.get('user') or {}).get('login') and r.get('state') in {'APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'}:
                    latest[user] = r.get('state')
            approved = sum(v == 'APPROVED' for v in latest.values())
            if approved < required:
                blockers.append(f'Approvals missing: {approved}/{required} observed')
        required_checks = requirements.get('required_checks') or []
        observed = {c.get('name'): c.get('conclusion') for c in checks if c.get('status') == 'completed'}
        observed.update({s.get('context'): 'success' if s.get('state') == 'success' else s.get('state') for s in statuses})
        for name in required_checks:
            if name not in observed:
                unknown.append(f'Required check not reported: {name}')
            elif observed[name] not in PASS:
                blockers.append(f'Required check not successful: {name}')
        if requirements.get('additional_rules_unverified'):
            unknown.append('Additional rulesets or merge queue requirements unverified')
    if threads is None:
        unknown.append('Review thread resolution unavailable')
    else:
        unresolved = sum(t.get('isResolved') is False for t in threads)
        if unresolved:
            blockers.append(f'Unresolved review threads: {unresolved}')
    for part in incomplete:
        unknown.append(f'Incomplete GitHub evidence: {part}')
    if any(r.get('state') == 'CHANGES_REQUESTED' for r in reviews):
        warnings.append('A changes-requested review exists; verify current effective review state')
    return {
        'schema_version': 1, 'repository': repo, 'pr_number': number, 'head_sha': head,
        'title': str(pr.get('title') or '')[:240],
        'captured_at': datetime.now(timezone.utc).isoformat(),
        'verdict': 'blocked' if blockers else ('unknown' if unknown else 'ready_candidate'),
        'blockers': sorted(set(blockers)), 'unknowns': sorted(set(unknown)),
        'warnings': sorted(set(warnings)),
        'checks': checks[:100], 'statuses': statuses[:100],
        'review_count': len(reviews), 'review_thread_count': len(threads) if threads is not None else None,
        'requirements_verified': requirements is not None,
        'note': 'Readiness is advisory. Revalidate current SHA and GitHub merge protection before merging.'
    }
