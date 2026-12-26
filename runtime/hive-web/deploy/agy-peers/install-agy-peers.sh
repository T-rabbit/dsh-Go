#!/bin/sh
# 阶段 2 只备模板，不要执行。阶段 3/验收后在安全窗口手动执行。
set -eu
BASE=/root/workspace/agy-web-suite/data/gemini/config/hive-peers
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC=$(CDPATH= cd -- "$HERE/../.." && pwd)

install -d -m 700 "$BASE"
install -m 600 "$SRC/mcp/agy-peers-mcp.js" "$BASE/agy-peers-mcp.js"
install -m 600 "$SRC/../agent-host/lib/agents/peer-tools.js" "$BASE/peer-tools.js"
printf '{"type":"module"}\n' > "$BASE/package.json"
chmod 600 "$BASE/package.json"

: "${HIVE_WEB_AGY_BRIDGE_TOKEN:?set the bridge token (same as hive-web env)}"
umask 077
printf '{"url":"http://172.21.0.1:5096/","token":"%s"}\n' "$HIVE_WEB_AGY_BRIDGE_TOKEN" > "$BASE/token.json"
chmod 600 "$BASE/token.json"

cp -p /root/workspace/agy-web-suite/data/gemini/config/mcp_config.json \
      /root/workspace/agy-web-suite/data/gemini/config/mcp_config.json.bak.before-hive-peers
cp "$HERE/mcp_config.template.json" /root/workspace/agy-web-suite/data/gemini/config/mcp_config.json
echo "installed; remember to restart the language server/container and verify before relying on it"
