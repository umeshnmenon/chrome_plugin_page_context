"""Server-side authorization policy, separately testable without the MCP runtime."""
from __future__ import annotations
import os


def require_permission(*, write: bool = False, delete: bool = False):
    role = os.getenv('MCP_CALLER_ROLE', 'viewer')
    if write and role != 'editor':
        raise PermissionError('Permission denied: read-only caller. Use an authorized editor role to change assessments.')
    if delete and os.getenv('MCP_ALLOW_DELETE', 'false').lower() != 'true':
        raise PermissionError('Delete requires explicit approval. Configure MCP_ALLOW_DELETE=true for this trusted local session.')
