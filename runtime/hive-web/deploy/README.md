# 蜂巢 Web 服务部署与回滚

[dsh-hive-web.service.example](dsh-hive-web.service.example) 使用 **附加模式**。示例在 `192.168.8.31` 主机监听 `0.0.0.0:5095`，数据目录为 `/root/.dsh-go/agents`，仓库位于 `/root/docker-compose/dsh-Go`。替换为当前机器的路径、监听地址和站点配置后再使用。需要 Node.js 22 或更高版本。

## 先确认谁在管理 Agent Host

| 项目 | 附加模式 | 内嵌模式 |
| --- | --- | --- |
| 启用方式 | `--attach-host-json` 或 `HIVE_WEB_ATTACH_HOST=1` / `true` | 移除该参数，取消上述环境设置或设为 `0` |
| 主机与发现文件 | 独立 Agent Host 维护 `<data-root>/host.json`。Web 服务读取它来连接上游 | Web 进程调用 `startAgentHost`，在 `127.0.0.1` 启动内部服务并管理 `host.json` |
| DSH 集成 | 外部主机的 `webHive` 管理 `dsh/hive.yml` 与 `dsh/hive.json` | 内嵌主机的 `webHive` 管理这两个文件 |
| AGY | Web 进程可发现模型。驱动和 MCP 桥由外部环境管理 | Web 进程可启动驱动及独立配置的 MCP 桥 |
| 停止 Web 服务 | WebSocket 断开，外部 Agent Host 和它的发现文件保留 | 关闭可选桥及内嵌主机，正常退出时释放 `host.json`，移除 `dsh/hive.json`，保留 `dsh/hive.yml` |

每个数据目录只能有一个 Agent Host。切换模式时先核对依赖这个主机的客户端和会话，避免两个进程同时管理同一目录。`--data-root`、`HIVE_WEB_DATA_ROOT`、`$HOME/.dsh-go/agents` 按此顺序生效。

## 配置与启动

1. 记录当前部署版本、服务单元及本次将修改的代理或 DSH 配置，保留可恢复的副本。在仓库根目录运行 `(cd runtime/hive-web && npm test)`。
2. **附加模式**先启动既有的外部 Agent Host。确认服务用户能读取同一目录下的 `host.json`，保留模板的 `--attach-host-json`。**内嵌模式**使用未被占用的数据目录，按上表移除附加设置。Web 进程会自行启动主机。
3. 配置访问和 AGY 参数，按实际路径将服务单元安装到 `/etc/systemd/system/dsh-hive-web.service`。修改单元后执行 `systemctl daemon-reload`。首次启动用 `systemctl start dsh-hive-web.service`，更新后端代码或环境配置后用 `systemctl restart dsh-hive-web.service`。单独更新 `web/` 时刷新页面即可。重启前提醒正在编辑的用户保留草稿。
4. 按下方检查验证直连服务，再应用代理配置。仅在需要接入独立 WebDSH 或容器 MCP 时执行相应的可选步骤。

### 访问与代理

- Web 令牌优先使用非空 `HIVE_WEB_TOKEN`。否则读取 `HIVE_WEB_TOKEN_FILE` 指定的文件，默认路径为 `<data-root>/hive-web/access-token`。首次缺少文件时生成，文件权限为 `0600`。自定义父目录须已存在且服务用户可写。`host.json` 由 Agent Host 自行管理，Web 登录使用单独的令牌。请勿将令牌写进模板、日志或排查记录。
- 默认可信代理为 `192.168.8.28`、`192.168.8.228` 两台。[OpenResty 模板](openresty-hive.conf.example) 以 `.28` 为例。`--trusted-proxy` 覆盖环境配置，其次依次读取 `HIVE_WEB_TRUSTED_PROXY`、`HIVE_WEB_TRUSTED_PROXIES`、`TRUSTED_PROXIES`。经过代理的请求需登录，转发头仅供日志使用。
- 更换域名或端口时同步调整 `--public-origin` 或 `HIVE_WEB_PUBLIC_ORIGIN` 以及反向代理的 Host、证书和 WebSocket 转发。若设置 `HIVE_WEB_ALLOWED_ORIGINS` 或兼容变量 `ALLOWED_ORIGINS`，应列出所有需要的来源，包含协议和非默认端口。通过代理配置检查后再重载。

### AGY 与可选集成

- 模型发现与内嵌驱动优先使用 `HIVE_WEB_AGY_GEMINI_ROOT`、`HIVE_WEB_AGY_CONTAINER`，分别回退到 `AGY_GEMINI_ROOT`、`AGY_CONTAINER`。默认目录为 `/root/workspace/agy-web-suite/data/gemini`，默认容器为 `antigravity-web-suite`。附加模式修改 Web 单元的变量不会重新配置外部主机。
- 内嵌模式下，`HIVE_WEB_AGY_DISABLE=1` 关闭驱动。驱动可用 `HIVE_WEB_AGY_PROJECT_ID` 与 `HIVE_WEB_AGY_POLL_MS` 配置项目和轮询。启用 MCP 桥还需配置 `HIVE_WEB_AGY_BRIDGE_PORT` 和独立的 `HIVE_WEB_AGY_BRIDGE_TOKEN`，按容器网络设置 `HIVE_WEB_AGY_BRIDGE_HOST`。容器侧参考 [agy-peers](agy-peers/README.md)。
- 独立 `dsh-web.service` 需要接入时，先确认实际管理数据目录的 Agent Host 已生成 `<data-root>/dsh/hive.yml`，再参考 [drop-in 示例](dsh-web.service.d-hive.conf.example)。`--patch <hive.yml>` 必须放在 `--profile web` 之后、`--host` 之前，避免被当作应用参数。变更该服务会中断其会话，请在维护窗口单独应用。

## 验证

按示例端口在 Web 服务主机执行以下命令。若自定义了来源白名单，请改用其中的本机地址。

```sh
systemctl is-active dsh-hive-web.service
curl -fsS http://127.0.0.1:5095/api/health
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5095/api/auth/status
curl -fsSI http://127.0.0.1:5095/room/sample
curl -fsSI http://127.0.0.1:5095/main.js
```

健康接口应返回 `200`。允许直连的本机请求访问状态应为 `200`，需要登录的来源在登录前为 `401`。房间深链应返回 `text/html`，静态文件带有 `ETag` 和 `Cache-Control: no-cache`。浏览器使用真实可访问的房间或会话链接，登录后核对首页在线、房间消息、会话详情和刷新后的路由。健康检查只反映 Web 进程，上游缺失时页面仍可加载，请另外核对在线状态。

## 回滚

1. 恢复上一个 Web 版本及服务单元和环境配置。仅变更静态资源时恢复文件并刷新页面。若单元变更，执行 `systemctl daemon-reload`。
2. 附加模式保持外部 Agent Host 运行，核对数据目录后重启 Web 服务。内嵌模式先停止本次 Web 服务，确认内嵌主机已退出，再启动上一版本。若回退到附加模式，先恢复外部主机。保留数据目录和原有的 Web 访问令牌来源。
3. 只还原本次变更过的可选组件。代理恢复旧站点配置并检查、重载。DSH 恢复原 drop-in 后执行 `systemctl daemon-reload` 和 `systemctl restart dsh-web.service`。容器 MCP 按原备份恢复。
4. 重做上述验证，确认原有房间和会话可访问。
