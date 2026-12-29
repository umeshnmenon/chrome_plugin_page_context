"""Session 4 Engineering Intelligence MCP server. Read-only GitHub tools; local writes require scope."""
from __future__ import annotations
import os
from pathlib import Path
from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from .core import assess
from .github_api import GitHubClient
from .store import AssessmentStore
from .dashboard import render_dashboard
from .auth import require_permission

mcp = MCPServer('engineering-intelligence', version='1.0.0')
store = AssessmentStore(os.getenv('ASSESSMENT_DIR', str(Path(__file__).resolve().parent.parent / 'data' / 'assessments')))

def _permission(write=False, delete=False):
    try:
        require_permission(write=write, delete=delete)
    except PermissionError as exc:
        raise ToolError(str(exc)) from exc

@mcp.tool()
async def get_pr_readiness(repo: str, pr_number: int) -> dict:
    """Fetch live PR, CI, review, and available protection evidence from GitHub. Never writes to GitHub."""
    try:
        evidence = await GitHubClient().read_pr_evidence(repo, pr_number)
        return assess(repo, pr_number, evidence['pr'], evidence['checks'], evidence['statuses'],
                      evidence['reviews'], evidence['threads'], evidence['requirements'], incomplete=evidence['incomplete'])
    except ValueError as exc:
        raise ToolError(str(exc)) from exc

@mcp.tool()
def create_assessment(repo: str, pr_number: int, assessment: dict) -> dict:
    """Create a local JSON assessment. Requires an editor caller and matching target and head SHA."""
    _permission(write=True)
    try:
        return store.create(repo, pr_number, assessment)
    except ValueError as exc:
        raise ToolError(str(exc)) from exc

@mcp.tool()
def get_assessment(repo: str, pr_number: int, assessment_id: str) -> dict:
    """Read a previously saved local assessment by its ID."""
    try:
        return store.read(repo, pr_number, assessment_id)
    except ValueError as exc:
        raise ToolError(str(exc)) from exc

@mcp.tool()
def list_assessments(repo: str, pr_number: int) -> list[dict]:
    """List locally saved assessments for a PR, newest first."""
    try:
        return store.list(repo, pr_number)
    except ValueError as exc:
        raise ToolError(str(exc)) from exc

@mcp.tool()
def update_assessment(repo: str, pr_number: int, assessment_id: str, expected_version: int, notes: str) -> dict:
    """Update local assessment notes with optimistic version check. Requires editor role."""
    _permission(write=True)
    try:
        return store.update(repo, pr_number, assessment_id, expected_version, notes)
    except ValueError as exc:
        raise ToolError(str(exc)) from exc

@mcp.tool()
def delete_assessment(repo: str, pr_number: int, assessment_id: str) -> dict:
    """Delete a local assessment. Requires editor role and separate delete approval."""
    _permission(write=True, delete=True)
    try:
        return store.delete(repo, pr_number, assessment_id)
    except ValueError as exc:
        raise ToolError(str(exc)) from exc

@mcp.tool()
def show_readiness_dashboard(repo: str, pr_number: int, assessment_id: str) -> dict:
    """Return HTML ready to display in the Chrome browser tab; a Prefab MCP App tool is offered separately."""
    try:
        assessment = store.read(repo, pr_number, assessment_id)
        return {'html': render_dashboard(assessment), 'verdict': assessment['verdict']}
    except ValueError as exc:
        raise ToolError(str(exc)) from exc

if __name__ == '__main__':
    mcp.run(transport='stdio')
