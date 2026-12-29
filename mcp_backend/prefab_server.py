"""Actual Prefab MCP App tool. Served separately to keep backend MCP SDK decoupled."""
from fastmcp import FastMCP
from prefab_ui.app import PrefabApp
from .server import store
from .dashboard import build_prefab

mcp = FastMCP('engineering-intelligence-prefab')

@mcp.tool(app=True)
def show_prefab_readiness_dashboard(repo: str, pr_number: int, assessment_id: str) -> PrefabApp:
    """Show the persisted PR readiness assessment as an interactive Prefab table and metrics."""
    return build_prefab(store.read(repo, pr_number, assessment_id))

if __name__ == '__main__':
    mcp.run()
