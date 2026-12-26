# hive-web 部署参考（阶段 2 只写文档，不执行）

## 组成
- `dsh-hive-web.service.example`：:5095 的 hive-web 进程（内含 startAgentHost，127.0.0.1 临时端口）。
- `openresty-hive.conf.example`：.28 上 `https://hive.cucc.734000.xyz:2083` 的反代参考。
- `dsh-web.service.d-hive.conf.example`：给 dsh-web.service drop-in 的 `--patch` 示例（**安全窗口才用**）。
- `agy-peers/`：容器内 MCP 桥接模板与回滚步骤（不写 `/workspace`）。

## 顺序（安全窗口，经验收方）
1. `systemctl daemon-reload` 后启动 hive-web（不重启 dsh-web）；确认 `GET /api/health` 与 `GET /api/auth/status`。
2. hive-web 启动时 `webHive.start()` 会写 `/root/.dsh-go/agents/dsh/hive.yml` 与 `hive.json`（0600）。
   用 `dsh --profile web --patch <hive.yml> --dump-config` 先预览。
3. 改 `dsh-web.service.d/loopback-bind.conf`（照 `dsh-web.service.d-hive.conf.example`）：
   **`--patch <hive.yml>` 必须放在 `--profile web` 之后、`--host` 之前**（放末尾会被 `--no-open` 之后的 app 参数吞掉）；
   再 `systemctl daemon-reload && systemctl restart dsh-web.service`（**阶段 2 不做**）。
4. .28 加 OpenResty 配置并 reload；浏览器 /login?token=… 登录（.28 来源必须 Token/Cookie）。
5. agy-peers 按 `agy-peers/README.md` 进行（未验证 mcp 热加载）。

## 回滚
- dsh-web：恢复原 drop-in（无 --patch）→ daemon-reload → restart。hive-web 的 `close()` 会删 hive.json。
- hive-web：`systemctl stop dsh-hive-web`；删 `/root/.dsh-go/agents/hive-web/access-token`（可选，重生成）。
- OpenResty：移除 site 配置 reload。
- agy-peers：按 `agy-peers/README.md` 的回滚段。
