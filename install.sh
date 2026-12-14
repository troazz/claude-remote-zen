#!/bin/bash
# Registers the native messaging host for Firefox and Zen, and builds the extension XPI.
# Re-run after moving this folder or changing the Node install.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
NODE="$(command -v node)" || { echo "node not found on PATH" >&2; exit 1; }

# Zen is started from the desktop without mise on PATH, so pin node's absolute path.
cat > "$DIR/host/zen-claude-host" <<EOF
#!/bin/sh
exec "$NODE" "$DIR/host/host.mjs"
EOF
chmod +x "$DIR/host/zen-claude-host"

mkdir -p "$HOME/.mozilla/native-messaging-hosts"
cat > "$HOME/.mozilla/native-messaging-hosts/zen_claude_bridge.json" <<EOF
{
  "name": "zen_claude_bridge",
  "description": "Bridge between Claude Code (zen-claude MCP server) and the Agent Tabs for Claude Code extension",
  "path": "$DIR/host/zen-claude-host",
  "type": "stdio",
  "allowed_extensions": ["claude-remote-zen@troazz"]
}
EOF

(cd "$DIR" && npm install --silent && npm run --silent build:xpi)

echo "Native host registered: ~/.mozilla/native-messaging-hosts/zen_claude_bridge.json"
echo
echo "Install the add-on in Firefox or Zen, if you haven't:"
echo "  https://addons.mozilla.org/firefox/addon/claude-agent-tabs/"
echo "(Working on the add-on itself? Your unsigned build is $DIR/zen-claude.xpi; see the README.)"
echo
echo "Register the MCP server with Claude Code:"
echo "  claude mcp add zen-claude -s user -- \"$NODE\" \"$DIR/mcp/server.mjs\""
