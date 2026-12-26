# hive-web — DSH Go 蜂巢的独立 Web 后端（阶段 2）

只做后端：静态占位页、鉴权门、`runtime/agent-host` 的受控反向代理，以及
Antigravity Web Suite 的 `agy-suite` Peer Driver 与 MCP 桥。完整 Web UI 在阶段 3。

```sh
node runtime/hive-web/bin/hive-web.js \
  --host 0.0.0.0 --port 5095 --data-root /root/.dsh-go/agents \
  --public-origin https://hive.cucc.734000.xyz:2083 --trusted-proxy 192.168.8.28

node --test runtime/hive-web/test/*.test.mjs
```

- 监听 `:5095` 的 hive-web 进程内嵌 `startAgentHost`（127.0.0.1:0，`peerDrivers` 注入 `agy-suite`）。
- 入口：`/api/health`（无鉴权）、`/api/auth/status`、`/login?token=`、`/api/logout`；
  `/dsh-go/v1/agent-backends` `/sessions` `/image` 及 WS `/channel` 为白名单反代。
- 安全边界（见 docs/design/hive-web-plan.md §6.4）：可信代理（默认 192.168.8.28）先于 LAN 判定；
  不从 `X-Forwarded-For` 判权；100.64.0.0/10 不算内网；Host/Origin 白名单；HTTPS Secure Cookie；CSRF。
- 部署模板在 `deploy/`（阶段 2 不安装、不改 dsh-web.service、不改 mcp_config.json）。
