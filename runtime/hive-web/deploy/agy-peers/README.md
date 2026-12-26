# agy-peers MCP 桥接（阶段 2 只备模板，不执行）

目标目录（宿主机 → 容器）：
`/root/workspace/agy-web-suite/data/gemini/config/hive-peers/` → `/root/.gemini/config/hive-peers/`
目录 `0700`，token 文件 `0600`。**绝不放到 `/workspace`**。

## 组成
- `agy-peers-mcp.js`：本目录 `../../mcp/agy-peers-mcp.js`（stdio MCP，读 argv[2] 的 `{url,token}`）。
- `peer-tools.js`：复制 `runtime/agent-host/lib/agents/peer-tools.js`。
- `package.json`：`{"type":"module"}`。
- `token.json`：`{"url":"http://172.21.0.1:5096/","token":"<HIVE_WEB_AGY_BRIDGE_TOKEN>"}`（0600）。

## 启用前检查（都要在安全窗口，经验收方批准）
1. 起 hive-web 时设 `HIVE_WEB_AGY_BRIDGE_PORT=5096`、`HIVE_WEB_AGY_BRIDGE_TOKEN=<随机 32B>`（与 token.json 相同）；
   `startMcpBridge` 只绑 `172.21.0.1:5096`（docker 网桥宿主侧），不是 0.0.0.0。
2. `cp .../config/mcp_config.json .../config/mcp_config.json.bak.before-hive-peers`（现在是 0 字节）。
3. 用 `mcp_config.template.json` 的内容写 `.../config/mcp_config.json`。
4. mcp_config 是 language_server 级全局共享：热加载**未验证**（估计需重启容器/会话），改后先验证再继续。
5. **回滚**：`cp mcp_config.json.bak.before-hive-peers mcp_config.json`；删 `hive-peers/`；去掉 hive-web 的两个 env 并重启 hive-web；按需重启容器。

## 为什么是桥，不是旧的 per-session peer-server 文件
`peer-server.js` 只 `listen(0,'127.0.0.1')`，token 文件 url 也是 127.0.0.1（容器内不可达）；
且 mcp_config 是全局的，无法按会话写不同 token。
新桥 `startMcpBridge`：独立 Bearer token，接收 `{tool,args,conversationId?}` →
`driver.resolveConversation()`（显式 id 优先；否则唯一 RUNNING；多个要 id；无活跃回退最近投递）→
`hub.peers.call('agy/'+id, tool, args)`。
