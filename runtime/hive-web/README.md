# DSH Go 蜂巢 Web

`hive-web` 通过同一站点提供蜂巢首页、房间、任务看板和会话详情。浏览器直接加载 `web/` 下的 ES 模块，HTTP 与 WebSocket 经 Web 服务转发到 Agent Host。需要 **Node.js 22 或更高版本**，在完整仓库中运行，保留相邻的 `runtime/agent-host/`。前端无需打包。

## 本地开发

从仓库根目录进入模块，运行测试并用独立临时目录启动内嵌主机。示例将 Web 服务和 Agent 网关绑定到本机，Web 端口使用 5097 以避开默认服务。

```sh
cd runtime/hive-web
node --version
npm test
data_root=$(mktemp -d)
DSH_GO_GATEWAY_HOST=127.0.0.1 HIVE_WEB_ATTACH_HOST=0 HIVE_WEB_AGY_DISABLE=1 \
  node bin/hive-web.js --host 127.0.0.1 --port 5097 --data-root "$data_root"
```

打开 `http://127.0.0.1:5097/`。`GET /api/health` 检查 Web 进程，`GET /api/auth/status` 检查当前浏览器的访问状态。首页显示在线后再核对 Agent 与房间。用 Ctrl+C 结束开发进程。临时目录可能含运行凭据，请按本地数据保留策略处理。

| 页面 | 直达路径 | 页面内导航 |
| --- | --- | --- |
| 蜂巢首页 | `/` 或 `/hive` | `#/hive` |
| 房间 | `/room/sample` | `#/room/sample` |
| 会话 | `/session/codex%2Fdemo` | `#/session/codex%2Fdemo` |

示例中的房间 ID 与会话 key 需替换为实际值。生成链接时对整个 ID 或 key 使用 `encodeURIComponent`。地址同时含路径与路由片段时，片段优先。未登录时先显示登录页，登录后回到原页面。静态资源使用 `Cache-Control: no-cache` 和弱 `ETag`，刷新时内容未变返回 `304`。已打开的标签页需要手动刷新才能载入新代码，请先保存草稿。

## 选择运行模式

同一数据目录只由一个 Agent Host 管理。`--data-root` 指向包含主机状态的目录。

- **内嵌模式**是默认模式。`hive-web` 调用 `startAgentHost`，在 `127.0.0.1` 上监听内部端口，随 Web 进程启动和关闭。可加载 AGY 驱动及可选的 MCP 桥。
- **附加模式**由 `--attach-host-json`、`HIVE_WEB_ATTACH_HOST=1` 或 `HIVE_WEB_ATTACH_HOST=true` 启用。先启动外部 Agent Host，Web 进程读取 `<data-root>/host.json`，仅负责页面、选项目录与代理。Agent Host、其驱动和桥由外部运行环境管理。停止 Web 服务会断开浏览器连接，外部主机继续运行。

在模块目录连接已有的本机 Agent Host，可运行以下命令。请按实际主机调整数据目录。

```sh
node bin/hive-web.js --host 127.0.0.1 --port 5095 \
  --data-root "$HOME/.dsh-go/agents" --attach-host-json
```

## 配置优先级

同一配置项按表中从左到右的顺序选取。命令行参数优先于环境变量。`--attach-host-json` 是开启开关，切回内嵌模式时要同时移除这个参数和启用附加模式的环境设置。

| 配置 | 参数或环境变量 | 默认值或行为 |
| --- | --- | --- |
| 监听 | `--host`、`HIVE_WEB_HOST` 和 `--port`、`HIVE_WEB_PORT` | `0.0.0.0:5095` |
| 数据目录 | `--data-root`、`HIVE_WEB_DATA_ROOT` | `$HOME/.dsh-go/agents` |
| 公开来源 | `--public-origin`、`HIVE_WEB_PUBLIC_ORIGIN` | `https://hive.cucc.734000.xyz:2083` |
| 来源白名单 | `HIVE_WEB_ALLOWED_ORIGINS`、`ALLOWED_ORIGINS` | 默认为公开来源、`192.168.8.31`、`localhost`、`127.0.0.1` 及具体监听 IP 对应的 HTTP 来源。显式配置替换整份列表，可用 JSON 数组、逗号或空格分隔 |
| 可信代理 | `--trusted-proxy`、`HIVE_WEB_TRUSTED_PROXY`、`HIVE_WEB_TRUSTED_PROXIES`、`TRUSTED_PROXIES` | 默认两台 `192.168.8.28` 和 `192.168.8.228`。支持 IP 或 CIDR，可重复传参或用逗号分隔 |
| Web 访问令牌 | 非空 `HIVE_WEB_TOKEN`、`HIVE_WEB_TOKEN_FILE` 指向的文件、默认文件 | `<data-root>/hive-web/access-token`，文件不存在时生成，权限 `0600`。自定义路径需有可写的父目录 |
| AGY 数据目录 | `HIVE_WEB_AGY_GEMINI_ROOT`、`AGY_GEMINI_ROOT` | `/root/workspace/agy-web-suite/data/gemini` |
| AGY 容器 | `HIVE_WEB_AGY_CONTAINER`、`AGY_CONTAINER` | `antigravity-web-suite` |
| 工作目录 | `HIVE_WEB_DEFAULT_CWD`、`HIVE_WEB_CWD_PRESETS` 分别配置初始目录与候选目录 | 初始目录依次尝试配置路径、`/root/workspace` 和用户主目录，候选目录用逗号或冒号分隔 |

两种模式的模型发现都读取上述 AGY 配置。内嵌模式还可设置 `HIVE_WEB_AGY_DISABLE=1` 关闭内嵌驱动，`HIVE_WEB_AGY_PROJECT_ID` 指定新建会话的项目，`HIVE_WEB_AGY_POLL_MS` 设置轮询间隔。可选桥由 `HIVE_WEB_AGY_BRIDGE_PORT` 启用，需同时启用驱动并配置独立的 `HIVE_WEB_AGY_BRIDGE_TOKEN`，`HIVE_WEB_AGY_BRIDGE_HOST` 默认 `172.21.0.1`。

## 访问与验证

- 公开站点和可信代理转发的请求需要登录。白名单中的本地 HTTP 站点可按直连地址判断 LAN 访问，代理地址优先判定，转发头不会授予 LAN 权限。`100.64.0.0/10` 不属于 LAN。Host 和 Origin 必须与站点配置相符。
- 首页和登录所需静态资源可在登录前加载。`/api/options/models` 提供模型和推理强度，目录读取使用 `/api/options/dirs`。模型缓存 5 秒，并发冷读合并，`?refresh=1` 可主动刷新。`/dsh-go/v1/agent-backends` 及其 `/sessions`、`/image`、WebSocket `/channel` 由代理按允许的路径转发。
- 修改 `src/`、`bin/` 或环境后需要重启 Web 进程。部署、检查与回滚见 [部署说明](deploy/README.md)。
