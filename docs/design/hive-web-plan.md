# Hive Web 详细设计（阶段 1：只读分析与详细设计）

| 项 | 内容 |
|---|---|
| 状态 | 阶段 1 交付，待 Antigravity 验收；**未改任何运行中服务配置，未写业务代码** |
| 基线 | `/root/docker-compose/dsh-Go` `main` @ `9a2c6fe1f1323c2e1cf013cd44e453a0ef8190f2` |
| 运行环境 | `192.168.8.31`：DSH web `:5090`（`/root/deepseek-harness`，0.3.0-rc.4） |
| 规划 | hive-web `:5095` → `.28` OpenResty `hive.cucc.734000.xyz:2083` |
| 日期 | 2026-12-26 |

> 阅读约定：标「实测」的是本轮通过 `cordis_inspect`、`docker inspect/exec`、`ss`、只读文件读取得到的；「源码」是静态读码所得；「未验证」是阶段 2 必须实测的。行号以本基线为准。

---

## 0. 一页结论（先看这里）

**方案**：新增独立模块 `runtime/hive-web/`。一个 Node 24 进程同时做三件事：
1. 托管零依赖静态 SPA（手机版蜂巢 1:1 复刻）；
2. 只在自己的边界做「局域网免密 / Token-Cookie 鉴权 / Origin 校验」；
3. 进程内 `startAgentHost()` 起一个只绑 `127.0.0.1` 的 `runtime/agent-host`，把 `/dsh-go/v1/agent-backends/*`（含 WebSocket `/channel` 的 `link` 节点帧）反向代理过去，并额外挂一个 `agy-suite` Peer Driver。

**复用**：后端不改 `runtime/agent-host` 的公开契约——`startAgentHost`（server.js:54）、`/dsh-go/v1/agent-backends/channel`、`createAgentCommands` 的 `room-* / ask-answer / link / attach / preview` 全套原样使用；前端把 `packages/dsh_client/lib/src/hive/{feed,node,room}.dart` 与 `app/lib/state/hive_state.dart` 的派生规则 1:1 移植为 ES Module。

**必须先裁决的 6 个兼容性风险 / 坑点**（详见 §4、§5）：

| # | 风险 | 一句话结论与处置 |
|---|---|---|
| R1 | 仓库 pin 的是 **0.3.0-rc.2**（`runtime/patches/pins.json` 151 条全为 rc.2），本机运行的是 **0.3.0-rc.4** | `web-hive-plugin`/`dsh-peer` 只用到 rc.4 仍存在的公开 API（§4.2 逐项证实），**不阻断**；但 **不能**拿 dsh-Go 的 DSH 源码补丁去应用于 rc.4（哈希 pin 对不上），只走「插件 + agent-host」路线。 |
| R2 | `web-hive-plugin.localEndpoint()` 只认 `http:` + `127.0.0.1/localhost/0.0.0.0` 的 `webServer.getOrigin()`（web-hive-plugin.js:10-21） | 当前 `--host 127.0.0.1 --port 5090`（实测进程参数）成立；若改成 HTTPS 或 `[::1]`，`endpoint` 会缺失。保持现状即可。 |
| R3 | agent-host 的 WS Upgrade 只接受 `Origin === http://${Host}`（server.js:192），反代后必拒 | 由 hive-web 的受控代理**改写 Origin/Host** 再回源（§6.4），不直接让浏览器连 agent-host。 |
| R4 | 反代后 `.31` 看到的 `req.socket.remoteAddress` 是 `.28`（RFC1918） | **必须先判「可信代理」再判 LAN**：凡来自 `HIVE_WEB_TRUSTED_PROXIES` 的连接一律按「非局域网」走 Token/Cookie；**绝不读 X-Forwarded-For 判权**；**绝不算 100.64.0.0/10 为内网**。 |
| R5 | 容器 → 宿主机 MCP：`peer-server.js` 只 `listen(0,'127.0.0.1')`，容器到 `172.21.0.1:5090` 拒、`host.docker.internal→172.17.0.1:5090` 拒（实测） | 在宿主 `172.21.0.1:<port>` 开转发 → `127.0.0.1:<peerPort>`（或加绑），并把 token 文件改写 url 后拷到共享卷；不能直接把 `peer-server` 当 MCP HTTP endpoint（它是 JSON-RPC-over-stdio 的 `peers-mcp.js` 后端）。 |
| R6 | Antigravity `ConversationService` 只有 Create/List/Get/Update/Delete 五方法（strings 枚举） | `stop / answer / setEffort` 无原生 API，`setModel` 既有会话生效性未知（§5.4 标「缺口」）；`deliver` 走 `agentapi send-message --as-user`（`--as-user` 是否适用于 docker exec 未实测）。 |

---

## 1. 约束、范围、术语

**硬约束（原样承接，不得打折）**
- 阶段 1 只读：只在 `docs/design/hive-web-plan.md` 写这一份文档；不改 `dsh-web.service`、`antigravity-web-suite`、`mcp_config.json` 等，不写业务代码。
- 阶段 2 起在独立分支 `feat/hive-web` 开发，新增独立模块 `runtime/hive-web/`；不破坏上游 `runtime/agent-host` 契约与既有测试。
- 默认 `.31:5095`；经 `.28` OpenResty 暴露 `*.cucc.734000.xyz:2083`（例：`hive.cucc.734000.xyz:2083`）。
- 安全红线：**局域网免密只认 `req.socket.remoteAddress`**；不盲信 `X-Forwarded-For`；不把 `100.64.0.0/10` 当内网；非局域网（含经反代入的公网请求）必须 Token/Cookie 鉴权；妥善处理反代后的 HTTPS Cookie 与 WebSocket Upgrade/Origin 校验。
- 前端：1:1 复刻手机版 dsh-Go 蜂巢；移动端优先 + 桌面自适应；Apple Design System 审美；零外部 CDN；跟随系统深浅色。

**术语**：节点（node）= 一台主机在蜂巢网中的一个身份；流（feed）= 单写者追加日志；群（room）= 一组记录派生的状态；席位（seat）= 群里一个成员（对应一个会话）；ask = 等人决定（权限/提问）；doing = 正在调用的工具与对象。

**Non-goals**：不改手机端；不重做 dsh-Go 的其它页面（agent 后端管理、模型渠道等）；不把 dsh-Go 的 DSH 源码 patch 机制带到 0.3.0-rc.4；不实现设备间文件传输（原设计明说「现在还没有的」，agent-hive.md:219-223）。

---

## 2. dsh-Go 蜂巢后端与协议全貌（第 1 项）

### 2.1 分层与文件

| 层 | 位置（`runtime/agent-host/lib/`） | 要点 |
|---|---|---|
| 流内核 | `hive/feed.js`（89 行）、`hive/node.js`（414 行） | 5 种帧、单向追加流、ack、分片预算 |
| 群 | `hive/room.js`（167 行）、`agents/rooms.js`（2521 行）、`room-sync.js`（64 行）、`room-view.js`（41 行） | 记录 → 派生状态；`log`/`live` 两流补齐 |
| 通道 | `agents/routes.js`（239 行）、`agents/commands.js`（614 行）、`agents/hub.js`（2679 行） | `/dsh-go/v1/agent-backends` HTTP/WS + 全部 op |
| 本地 DSH 连接 | `web-hive.js`（147 行）、`web-hive-link.js`（63 行）、`web-hive-plugin.js`（125 行）、`agents/dsh-peer.js`（324 行） | 127.0.0.1 私有 WS；Cordis 插件；审批/提问 waterfall |
| Agent 交谈 | `agents/peers.js`（811 行）、`peer-tools.js`、`peer-server.js`（80 行）、`peers-mcp.js`（50 行） | driver 接口、提问/回答、MCP stdio |
| 跨设备 | `agents/neighbours.js`、`peer-bodies.js` | 只在手机中继；本设计不展开 |

### 2.2 Feed 与 Node：五种帧

`hive/feed.js:3-12`：条目是 `[位置, 内容, 备注?]`；备注 `k` 是键，`x: k` 取代此前同键条目（压缩后的流「从任意位置接着读仍得到当前状态」）；落盘流每条带运行标记 `b`（`position+mark` 才判断两份拷贝一致，`agrees()` feed.js:64-67）。`Feed` 还有 `epoch`、`floor`、`head`、`after(pos, maxBytes)`、`trim(pos)`。

`hive/node.js:3-11` 五种帧（**link 之后**，同一个 Socket 上的 JSON 数组）：

| 帧 | 含义 |
|---|---|
| `['node', id, seq, links, boot]` | 节点名片（更新时转发，`#introduce` node.js:123） |
| `['open', ch, feed, {epoch, after, mark, done}]` | 从某位置读 `节点/名字`（node.js:205） |
| `['data', ch, entries, {head, epoch, floor}?]` | 内容；`entries:null` 表示没有这条流（node.js:266-271 / 411） |
| `['ack', ch, epoch, done]` | 接收到该位置（node.js:278-282）——**只表示流收到，不代表 Agent 接手/完成** |
| `['close', ch]` | 不读了 |

要点（做 Web 客户端必须一致）：
- 位置由写者给；路由可换、位置不变（node.js:13-15）。`after` 与 `done` 的差别只在路上。
- 一个 node 的流名：`hive`、`talk`、`t/<群>`、`t/<群>/log`、`t/<群>/live`、`to/<目标节点>`、`to/<节点>/body/<ref>`、`s/<会话key>`（hub.js:1362 等）。`RELAYED_FEED = ^(?:hive$|talk$|t/|to/)`——**不许转 `s/` 私聊**（hub.js:70-72）。
- `may(peer, feed)` 决定放行（hub.js:239）；`node.link(peer, write)` 后要互寄 `node` 名片才能算出 `#next` 路由（node.js:159-187）。
- 分块：CHUNK 16 KiB、DELAY 150ms、消息信箱 64 KiB（node.js:33）；收发两端都按 `JSON.stringify` 的 UTF-8 字节算预算。
- 群同步二段：索引带 `sync:1` 时先读 `t/<群>/log` 到已知末尾，再从同一 checkpoint 接 `t/<群>/live`（room-sync.js:1-64；agent-hive.md:174）。

### 2.3 通道：`/dsh-go/v1/agent-backends/channel`

**入口/鉴权**（server.js:63-67, 88-97）：Bearer，或 Cookie `dsh-go-agents-auth=...`；`GET /?token=<t>` → 303 并种 HttpOnly；`GET /dsh-go/v1/agent-backends`、`/sessions`、`/image`、WS `/channel`。
升级：`server.js:186-195` 先 `authenticated(req)`，再 `origin === undefined || origin === http://${req.headers.host}`，路径必须 `/dsh-go/v1/agent-backends/channel`。**单帧 4 MiB**（routes.js:26）。

**帧格式**：连上推 `{op:"ready",v:1}`（routes.js:238）。请求 `{id,op,...}` → `{id,ok:true,result}` 或 `{id,ok:false,error:{code,message}}`（routes.js:215-229）；未知 op → `unknown-op`。推送：`{op:"events",key,instanceId,activeTurn,cost,events}`（hub.js:2239）、`{op:"closed",key,reason}`（hub.js:2511）、`{op:"sessions",backend,cwd,sessions}`（routes.js:172）、`{op:"install-progress",...}`（commands.js:443）。

**link 协议（Web 前端必用）**：客户端先发 `{id,op:"link",node:<自己生成的 node id>}` → 回 `{v:1,node:<hub.node.id>}`（routes.js:184-189）；之后这同一条连接上**数组帧就是 node 帧**（routes.js:214）。客户端必须像 `hive/node.dart` 一样自己当一个小 Node（订阅、ack、维护 epoch/mark）。`agentBackends/watch|call` 的 Remote 版本（`{frames}`）是 App 的 Remote 通道替代，Web 不走。

**蜂巢 op 全集**（`commands.js:140-315`；另有 routes.js:184-203 的 `link/detach/close`）：

| op | 参数 → 返回 |
|---|---|
| `room-open` | `text, agents|members[], title?, cwd?, folders?, modes?, each?, first?` → `{room}` |
| `room-say` | `room, text, to?, files?:[{name,mediaType,data(base64)}]` → `{}` |
| `room-file` / `room-made` | `room,file` / `room,task,path` → `{name,mediaType,size,data}`（无字节 `not-found`，>4 MiB `too-large`） |
| `room-add` / `room-assign` / `room-answer` / `room-stop` | `room,title,to?` / `room,task,to` / `room,task,text` / `room` → `{}` |
| `room-seat-add` | `room, members[]` → `{seats}` |
| `room-seat-mode` / `room-seat-remove` / `room-seat-rename` | → `{}` |
| `room-seat-config` | `room,seat,name?,model?,effort?,cwd?,mode?,agent?,session?,reset?` → `{seat,reset}` |
| `room-seat-rebind` | → `{}` |
| `room-delete` | `room` → `{}` |
| `ask-answer` | `key,ask,option?,text?` → `{}`；已无人问 → `{already:true}`；选项错 → `bad-request` |
| `peer-defaults` | `defaults` → `{}` |

其它常用（非 hive 专属）：`list`、`sessions`、`preview`、`open`、`attach`、`submit`、`cancel`、`model/mode/effort`、`close`（commands.js:399-522）。`open`/`attach` 带 `feed:true` 时不回整份 `events`，只回 `hub.view(key)`：`{key, feed: "<nodeid>/s/<key>", ..., capabilities}`（hub.js:1443-1451）——然后从 link 的 node 流读 `s/<key>`。

**二进制/附件路由**：
- `GET|HEAD /dsh-go/v1/agent-backends/image?key=&id=` → 原始字节，`content-type=mediaType`、`content-length`、`cache-control: private, max-age=3600`、`x-content-type-options: nosniff`（routes.js:79-87；上限 25 MiB）；返回 200/404。
- 群附件：`room-say.files`（base64，每话 ≤6 个、每个 ≤2 MiB、合计 ≤2.5 MiB，`room-files.js:11,45,49-51`）；记录里只有 `files:[{id,name,mediaType,size,width?,height?,host}]`（room.js:182-190）；取回走 `room-file` / `room-made`；磁盘 `rooms/<群>/files/<id>-<名>`；`host` 不是本机 → 「知道有、取不到」。
- 群 `here.files = {maxFiles,maxFileBytes,maxMessageBytes}` 能力必须先看（agent-hive.md:190）；没这个字段的旧主机不要给附件。

### 2.4 蜂巢状态模型（Web 要读的流与字段）

- `节点/hive`：`{here:{id,name,agents,sessions,features?,files}}` + 每群一条 `{room,title,cwd,nodes,sync?}` 或 `{room,deleted:true}`；在忙会话带 `doing:{name,args}`（≤200 字），>90s 没动静带 `still`。`here.features` 各能力：`receipts, bodies, seatSession, roomSync` 为 `1` 才支持。
- `节点/talk`：`{time,from,to,kind,text,ask?}`，`kind` ∈ ask/answer/silent/note，最近 500 条。
- `节点/t/<群>`（旧）与 `t/<群>/log` + `t/<群>/live`（新，`sync:1` 时用）。
- **群记录**（room.js:7-26 的注释就是 schema）：`open`（title,cwd,each）、`seat`（id,agent,node,label,name,cwd?,mode?,model?,effort?）、`seatMode`、`seatRebind`、`seatRemove`、`say`（text,to[],start,about,files）、`add`（id,title,details,steps,needs）、`task`（id,on,change{state:open|doing|need|done,who,steps,step,result,made,question,options,answer,why}）、`paused`、`deleted`、`trouble`、`afresh`、`finished`。
- 派生：`seat` 的第一个有效；`seatMode/seatRebind` 以 `before` 序最后一条为准（room.js:32, 76-121）；任务链按「是否 done → 路径长 → 更早」选最优分支（room.js:124-160）；`ready()` = state open 且 needs 全 done（room.js:163-166）。
- 会话 `sessions` 行字段（`hive_watch.dart:26-62`）：`key,agent,label,title?,cwd,busy,waiting,asks[],room?,seat?,doing?,still?,mode?,model?,effort?,syntheticBypass?`；`ask` 形如 `{id,kind:'permission'|'question',title,text?,options:[{id,label,kind}],free}`（asks.js:75-88）。
- 页面状态 `HiveModel`（`hive_state.dart:743`）、`HiveCell`/`HiveEventKind`（:574/:650）、`HiveRoom`（:696）；`HiveModel.of(..., until)`（:809）与 `RoomLog.view({until})`（room.dart:273）做**时间回放**。
- 持久化（`agent-hive.md:178`）：`<数据目录>/hive/{id,talk.jsonl,rooms.jsonl,state.json}`，`rooms/<群>/files/...`；先写 `.new` 再改名；30 天无动静启动清掉。

### 2.5 现有接口对 Web 的缺口（Gap Analysis）

| # | 缺什么 | 证据 | 处置（做在 hive-web 层，不动 agent-host「契约」） |
|---|---|---|---|
| G1 | **无静态资源托管**：`server.js` 只回 JSON/路由，没有 SPA 的 HTML/CSS/JS | server.js:77-110 | hive-web `:5095` 自己读盘托管 `runtime/hive-web/web/`（带 CSP、断路径穿越） |
| G2 | **反代 Origin 不过**：WS 校验 `Origin === http://${Host}`（server.js:192） | 同上 | 服务端做受控反向代理：向上游请求设 `Host: 127.0.0.1:<port>`、**丢掉浏览器的 Origin**（server 允许无 Origin）→ 上游必过。不让浏览器直连内层。 |
| G3 | **无局域网免密**：agent-host 只有 Bearer/Cookie（server.js:63-67） | server.js:63 | hive-web 自己的鉴权门：`socket.remoteAddress` LAN 判定；**先判 trusted proxy**（§6.4） |
| G4 | **无登录/Cookie 会话**：agent-host 的 token 是 `host.json` 里的 host token（会被泄漏） | server.js:57,88-97 | hive-web 自有 access token + cookie，与 agent-host token 分离（内部 token 不出进程） |
| G5 | **无 base path / 无 Host 校验**（HTTP 不验 Host） | 无 | hive-web 加 `HIVE_WEB_PUBLIC_ORIGINS` host/origin allowlist，防 DNS rebinding |
| G6 | **无「历史拉取」HTTP**：读流从 `after=0` 拿现存 feed；feed 有 `maxEntries` 压缩 | feed.js:47-56 | 直接走 link/node 流读（App 同款）；冷会话用 `preview`；群整史依赖 `sync:1` 的 `t/<群>/log`+`live`（room-sync.js） |
| G7 | **无「单会话透视」聚合接口** | — | 走现成 `preview(backend,sessionId,{limit})`（commands.js:434-440，不起 Agent）与 `attach` `feed:true` → 读 `s/<key>`；hive-web 只做展示，不新造语义 |
| G8 | 多客户端：每个浏览器是新 node id | routes.js:184-189 | 每个 tab 建一个短命 client node，互不干扰；断线重连新建即从 `after=0` 重读（App 同） |
| G9 | 无 CORS 头/无 CSRF 处理 | — | 同源部署即可：不设 CORS，全部状态变更用 JSON + `X-Hive-CSRF` 自定义头，WS 验 Origin |

**并不缺的**：群 op、ask-answer、attachments、preview、feed 读取都已有；不需要为 Web 新造任何业务语义。

---

## 3. 手机版 dsh-Go 蜂巢 UI 与交互全集 → Web 对应（第 2 项）

依据：`docs/design/agent-hive.md:209-217`（§界面）、`app/lib/ui/hive/`（46 个 Dart 文件，16,782 行）、`app/lib/state/hive_state.dart`（1,491 行）、`hive_front_state.dart`、`hive_talk_style.dart`、`packages/dsh_client/lib/src/hive/*`、`hive_watch.dart`（892 行）。

### 3.1 视图 → Web 组件

- **蜂巢页 HivePage**（`hive_page.dart:49`；build 259-371，宽屏 386-525，`wideMin=960` :55）：手机单列 = 计数 306 → HiveMap+HiveTimeline 314 → 「等你决定」317 → 「正在进行」319-337 → 群卡 338-343 → 动态 351-363 → 空态 344-350；≥960 三栏（左 22% / 中地图 / 右 24%）。Web：`/hive` + CSS Grid。
- **蜂巢图 HiveMap**（`hive_map.dart:31`，三层画布 282-347：HiveGround→HiveCells→HiveOverlay）：一设备一片、一 Agent 一格；蜜=任务进度（`hive_comb.dart:71-75` hiveLevel）、转光=在忙、三点=被问（`hive_map_paint.dart:406-414`）、等人=格身染 accent 并撤蜜（:235-249）+ 格下注 `roomYourCall`（`hive_map_parts.dart:37`）、消息沿缝走（`hive_motion.dart:15` HiveDrop）。Web：双层 canvas + DOM 标记层，hit-test 用 `HiveLayout.cells`。
- **蜂巢面板 HivePanel**（`hive_panel.dart:23/55`）：从手指落点 `from` 长出（45-46,91）、下拖关（178-185）；点格选中、再点同格进会话（`hive_page.dart:137-159`）。
- **群页 RoomPage**（`room_page.dart:46`；窄 190-236、宽 204-226）：RoomHeader→RoomTalk→RoomDock→HiveAsks→RoomComposer；右侧抽屉 :180；宽屏右 360px RoomBoard。
- **群侧栏 RoomSide**（`room_side.dart:40`）：标题/分工·时间→HiveSegments→任务/发言/用时→**RoomDigest 小结**→成员→产出→附件→工作目录→聊天样式→**RoomChronicle 时间脉络**→全部停下/删除。
- 其它面板：`new_room_sheet.dart:31`、`new_room_who.dart:87`、`hive_how.dart:17`、`room_members.dart:41`、`hive_member_config_sheet.dart:109/137`、`hive_question.dart:15`、`second_look_sheet.dart:28`、`hive_entry.dart:20/75`、`hive_key.dart:28`；未读回底 `room_talk.dart:136,191-238`。
- **小结 RoomDigest**（`room_chronicle.dart:36`，`of` 44-80）：yours/held/done 三段，纯记录算（3-5），3 条 +「+N」（104-121）。
- **时间脉络 RoomChronicle**（`room_chronicle.dart:187`）：5 分钟合簇 195、30 分钟折虚线 198、先 8 条 201/272-286；方块=干活、圆环=说话，按权重取色 292-299。
- **停靠卡**（`room_dock.dart:33`）：双卡 DockStack（「谁在做什么」前、「任务进度」后），点开向上展开、上下滑换卡、`_Stop:388`、TextShimmer；堆叠阈值 48/300、peek 6/2、shrink .05、fade .18（`chat/dock/dock_stack.dart:65-83,219-224`）。
- **任务板 RoomBoard**（`room_board.dart:21`）：四态、点开 steps/详情/产出、补一句、指定（374-420）。
- **审批卡 HiveAskCard**（`hive_ask.dart:387-560`）：mono 命令块、拒绝/允许、More→始终允许/群内允许/带理由拒绝、≥2 时「全部允许一次」（209,252-265）；问题卡 HiveChoices:663 + 自由输入（`hive_question.dart`）。
- **长按 @ 轮盘 HiveDial**（`hive_recipient.dart:40`）：按住 180ms（84）→ 6°-84° 扇形 81、半径≥92 167、滑到谁松手选 356-373；右键/悬停/滚轮/Esc-Enter-Space 182-194。

### 3.2 状态（Web store 唯一来源，必须照搬）

`HiveModel`（`hive_state.dart:743`）：devices/cells/rooms/events；`HiveCell:574`（busy 610、waiting 613、asked 616、task 619、doing 623、still 626、asks 629）；`HiveEventKind:650` 八种（say/claim/step/done/need/back/trouble/afresh）；`HiveRoom:696`（over 730、finished 733、question 739、done 736）；派生 heldUp 784、stuck 793、away 723。任务四态 `RoomTaskState`（`hive/room.dart:11`）↔ `HiveSegments` 四态（`hive_bits.dart:137`）。回放 `HiveModel.of(..., until: head)` 809 + `RoomLog.view({until})`（room.dart:273），调用点 `hive_page.dart:261`。`HiveFront`（`hive_front_state.dart:5-23`）、`HiveTalkStyle`（`hive_talk_style.dart:8`，page/bubbles 同机持久化）、实时 `HiveWatch`/`HiveHostView`（`hive_watch.dart:150/213`）。
**原则：派生一律移植 `HiveModel.of` 与 `RoomLog.view(until)`，不得自造规则；同记录同答案、与到达序无关（room.js:1-6）。**

### 3.3 手势

点格→选中→再点同格进会话，点空白取消，点设备名选设备（`hive_page.dart:137-159`；`hive_map.dart:386-387,415-417`）；时间条横拖/点（`hive_timeline.dart:151-162` → `_seek` `hive_page.dart:99-103`），松手后 100ms 加 10 秒（100×）自动回放 106-117，「回到现在」235-248；面板下拖（hive_panel.dart:178-185）；群页左滑出右侧抽屉（`room_side_sheet.dart:69-116`，宽 86% clamp 280-380，:36）；点遮罩关、返回键先关 78-83；停靠卡滑动见 §3.1；长按 @ 轮盘见 §3.1。

### 3.4 动效（`hive_motion.dart:99`）

开巢 field 181、joined 184、named 187-188、pose 163-178；`ringSpan=1500、finishSpan=2600、kick 460、grow 520、ringStep 95、join 620、call 2800`（125-126）；弹簧 lift 300/25、back 220/30、level 70/11、lean 110/3.6、work 60/15、dy 150/21、badge 320/20（77-93）；`HiveDrop._pace` 27，时长 `min(1400, 460+3.6*路径长)` 291；**仅 `moving` 起 ticker**（193-209），`still` 直落终点 103-104；时间条 `_at` 79、thumbSpring 86、邻柱 `1+0.55*exp(-off²/9)` 289、未来柱灰 292-299；`HiveSegments` 光扫 900ms（hive_bits.dart:150）；轮盘 360ms 弹簧 87-94、选后 280ms 收 231；AppMotion quick 160 / standard 240 / emphasized 340 / slow 480、glide `Cubic(.32,.72,0,1)`（`theme/motion.dart:23-60`）。

### 3.5 Web 对应实现清单（照此建）

- [ ] `/hive` HivePage：段序 + ≥960 三栏（hive_page.dart:259-371,386-525）
- [ ] HiveMap + HiveMotion：三层 canvas、仅 moving 起 ticker、still 简并
- [ ] HiveTimeline：48 柱分桶（hive_timeline.dart:97-104）、pointer 拖/点、100× 回放、回到现在
- [ ] HiveAsks/HiveAskCard：权限卡（hive_ask.dart:387-560）、问题卡 HiveChoices:663 + 自由输入
- [ ] HiveLive `room_live.dart:72`、HiveRoomCard `hive_rooms.dart:27`、HiveNewsList `hive_news.dart:55`
- [ ] RoomDock `room_dock.dart:33`：双卡 DockStack、点开向上、上下滑换卡、`_Stop:388`、TextShimmer
- [ ] RoomBoard `room_board.dart:21`：四态、步骤/详情/产出、补一句、指定（374-420）
- [ ] HiveDial `hive_recipient.dart:40`：长按 180ms 轮盘（同 3.1）
- [ ] RoomSideSheet/RoomSide/RoomDigest/RoomChronicle：右侧抽屉全集
- [ ] RoomTalk `room_talk.dart:24`：page/bubbles 两款 + `RoomTalkStylePick room_actions.dart:26`
- [ ] HivePanel、new_room_sheet、room_members、hive_question、second_look_sheet、hive_entry/hive_key、hive_doing 文案（hive_doing.dart:16-26）
- [ ] 验收：逐句对齐 agent-hive.md:211-217；派生必须移植 `HiveModel.of` + `RoomLog.view(until)`

### 3.6 视觉与技术基线（Apple Design System 落地）

- 字体用系统栈（`-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Noto Sans SC", sans-serif`），**不引外部字体/CDN**；图标为内联 SVG。
- 颜色用 `color-scheme: light dark` + CSS 变量，`@media (prefers-color-scheme: dark)` 全套双值；品牌「蜜色」来自 `HiveTint`（`hive_tint.dart`），各 Agent 标志色只做识别色（agent-hive.md:212 最后一句）。
- 材质：半透明底 `backdrop-filter`、大圆角 12/16/22、1px hairline 分隔符、44px 最小点击区、safe-area inset；动画 160/240/340/480ms + 弹簧近似，`prefers-reduced-motion` 退化为淡入。
- 响应式：`@media (min-width: 960px)` 三栏（同 Flutter wideMin），下方 ≤959 单列；方向、滚动和 sticky 顶部对齐 Flutter 布局。
- 状态：单 store；订阅 link 帧后**求值式重算**（`HiveModel.of`），不写乐观状态。
- 无障碍：按钮 `aria-label`、焦点顺序、颜色对比 ≥4.5:1。

---

## 4. WebDSH 0.3.0-rc.4 接入核验（第 3 项）

### 4.1 版本基线（关键）

- **实测**：`cordis_inspect` Host`Runtime.getVersion` → `0.3.0-rc.4`；`/root/deepseek-harness/package.json` 版本 `0.3.0-rc.4`；当前进程参数 `--profile web --host 127.0.0.1 --port 5090 --public-url http://192.168.8.31:5090/ --trusted-host 192.168.8.31:5090`；Node v24.24.0 有全局 `WebSocket`。
- **仓库 pin 是 0.3.0-rc.2：`runtime/patches/pins.json` 151 个 patch 条目全为 `0.3.0-rc.2`；`runtime/locks/` 也只有 rc.1/rc.2。**dsh-Go 的 DSH 源码补丁体系判定的哈希面对不上 rc.4** → 不要跑 `runtime/patches` 安装/打补丁；本方案仅用 `web-hive-plugin.js` + `web-hive-link.js` + `dsh-peer.js` 这些**纯 JS、无外部依赖**的模块（实测：直接 import 得 `['apply','name']`，`name='dsh-go-hive'`，`node --check` 通过）。

### 4.2 逐项接口对照（结论：兼容，无阻断性差异）

**实测（cordis_inspect）**：Host Service 目录含 `webServer`、`webApp`、`agents`、`sessionController`、`agentDefaultModel`、`llm`、`userQuestions`、`approval`；Host Event 目录含 `webserver/entry-url`、`approval/request`、`user-questions/request`、`session/event`、`agent/created`、`agent/status`、`agent/disposed`。

| web-hive-plugin / dsh-peer 用法 | 0.3.0-rc.4 证据（/root/deepseek-harness） | 判定 |
|---|---|---|
| `export const name='dsh-go-hive'; export function apply(ctx,config)`（web-hive-plugin.js:8,23） | Cordis Plugin.Object 常规（vendor/cordis） | ✅ |
| `ctx.inject(['agents','sessionController'], scope => …)`（:116）；`scope.effect(fn,'label')`（:119-123） | cordis registry/fiber（registry.ts:176、fiber.ts:443） | ✅ |
| `ctx.get('loader')?.await()`（:88） | vendor loader config/tree.ts:117（app-boot 同款） | ✅ |
| `ctx.on('approval/request', handler, true)`（dsh-peer.js:174） | events.ts:103-104（boolean 即 prepend），scope listener 放行 | ✅ |
| `ctx.get('webServer').getOrigin()`（:11-21） | host/webserver/src/index.ts:500-508；`webserver/entry-url` :48 | ✅ |
| `ctx.emit(web,'webserver/entry-url', origin, entries)` 找 `label==='dsh web'` 的 token | host/authentication-token/src/index.ts:200-202（label 'dsh web'），browser-auth.ts:383-387 把 `token` 放进 query | ✅ |
| `ctx.get('webApp')` | bundle/web-app/src/index.ts:208（provide webApp） | ✅ |
| `sessionController.resolveAgent(id)` → `{agent}\|{error}` | api/session-controller/src/index.ts:205；agent.ts:90-92 | ✅（`found?.session` 分支恒 undefined，无害） |
| `sessionController.create({cwd})` → `{sessionId}` | index.ts:241；types.ts:211-228 | ✅ |
| `sessionController.prompt({requestId,sessionId,mode:'queue',content}, signal)` | index.ts:300；types.ts:267-280（`mode` 存在） | ✅ |
| `sessionController.cancel({sessionId})` | index.ts:352 | ✅ |
| `agents.get(id)` / `agents.list()` | core/agent/src/index.ts:622,630 | ✅ |
| `agentDefaultModel.currentSelection()`、`llm.listModels/listProviders` | :68 | ✅ |
| `agent.model.current()/select()`、`agent.status`、`agent.session.header.cwd/origin`、`session.snapshotEvents()` | runtime-types.ts:61,71,201；session/src/types.ts:134；session.ts:90 | ✅（见 4.3-③） |
| `approval/request` 的 `{agent,signal,toolName,callId,reason}` | interaction/user-approval/src/types.ts:63-91 | ✅ |
| `user-questions/request` 的 `questions/signal/agent` | interaction/user-questions/src/types.ts:153-183 | ✅（见 4.3-①） |
| `ctx.on('session/event',(session,event)=>…)` 与 event.type 的 tool/call、turn/start、user/message、assistant/message、todo/write、turn/end | session/src/types.ts:290-362；实测事件目录有 session/event | ✅ |
| `ctx.on('agent/created'｜'agent/status'｜'agent/disposed')` 的 payload `{agent}`/`{agent,status}` | runtime-types.ts:310；index.ts | ✅ |
| `tools.register`（equip 用） | core/tools/src/contracts.ts:57-71,154,350 | ✅ |

**实测/推断的边界**：未真正加载 plugin、未做握手/审批 end-to-end（只读阶段不重启 DSH）→ 留给阶段 2 首日「冒烟」。

### 4.3 差异与风险（均不阻断）

① **user-questions 活动事件改版**：rc.4 把 `AskUserQuestionRequestEvent` 改成 `{wait?}|{timeout:{id}}` 并新增 `watchTimeout/holdTimeout`（types.ts:153-168；index.ts:268-291）。dsh-peer 只读 `questions/signal/agent`，能过。
② **AskUserQuestionItem 字段缩水**：rc.4 无 `secret/purpose/link/hideCustomInput`（`asks.js:51,86` 的过滤变死代码）；`free = hideCustomInput !== true || options.length===0` → 恒 true。行为可接受，文档记一笔。
③ **`session.snapshotEvents()` 被标 deprecated**（「new calls are prohibited」注释，session.ts:90），但仍在 rc.4。短期可用；如未来升级要换 `readEvents`。
④ **`localEndpoint()` 只认 http 且 hostname∈['127.0.0.1','localhost','0.0.0.0']**（web-hive-plugin.js:14）：当前 `--host 127.0.0.1` 成立 → `endpoint` 有值；若 `--host [::1]`/TLS 则 `endpoint` undefined（`webHive.running()` 无值，但 `ready` 里的 source 仍在 → `driver.available()` 仍 true）。**确保保持现状启动参数**。
⑤ **`web-hive.js` 的 upgrade 只收「无 Origin」的 `ws://127.0.0.1:<port>/`**（web-hive.js:75，本机回环）；Node 全局 WebSocket 不发 Origin → 通。**不可通过反代访问这个端口**。
⑥ 若有人把 DSH Web 的 `--public-url` 当成了会改 getOrigin → 不会：`webApp.getAdvertisedUrl()` 才用 publicUrl（web-app/index.ts:208）；`webServer.getOrigin()` 仍是绑定地址（webserver:500-508）。

### 4.4 无侵入挂载 `hive.yml` 与回滚

- `createWebHive(dataRoot)` 在 `webHive.start()` 时写 `<dataRoot>/dsh/hive.yml`（JSON：`[{insert:[{id:'dsh-go-hive',name:<web-hive-plugin.js 绝对路径>,config:{dataRoot}}]}]`，0600；web-hive.js:119-123）和 `hive.json`（`{port,client,host}`，0600，启动时唯一；`rm` 重写）。dataRoot 缺省 `~/.dsh-go/agents`（web-hive-plugin.js:25-26，instance.js:10）。
- 挂载方式（**启动期 overlay，不写 profile**）：`dsh --profile web --patch <dataRoot>/dsh/hive.yml`。先预览：`dsh --profile web --patch <file> --dump-config`（args.ts:170-171）；再重启：`dsh web --patch ~/.dsh-go/agents/dsh/hive.yml`（docs agent-hive.md:17；`--patch` 只在 argv 层生效，profile-boot.ts:210-235）。
- 已启动而未加载插件的 Web：**必须重启 DSH 进程**（doc:17）。插件每 1.5s 轮询 hive.json（web-hive-plugin.js:80-92，web-hive.js:129 的 2s 窗口）；host 重启后自动重连。
- **回滚**：停带 `--patch` 的 Web → 去 `--patch` 重启 → `close()` 会删 `hive.json`（web-hive.js:133-138），删 `hive.yml`。全程未动 `cordis.patch.yml`、`cordis.yml`、任何 profile 持久层。
- 观察：`web-hive-plugin` 会在 DSH 侧注册 5 个 peers 工具（`peers`, `peers_send`, ... 见 dsh-peer.js:133-139）并拦 `approval/request`、`user-questions/request`（:160-179）——加载后要确认「未加入的会话（`skips: !joined.has(...)`）不受影响」，以及取消后事件恢复。属阶段 2 验证点。

---

## 5. Antigravity Web Suite 接入核验（第 4 项）

### 5.1 容器基线（实测，只读）

`antigravity-web-suite`：running/healthy，Up 11 天，RestartCount 0，policy=unless-stopped；唯一网络 `agy-web-suite_default`（容器 172.21.0.2，GW 172.21.0.1）；发布 8080/8443。挂载（宿主机 → 容器）：
`/root/workspace/agy-web-suite/data/gemini` → `/root/.gemini`（rw）、`.../data/workspace` → `/workspace`、`.../data/accounts` → `/accounts`、`.../data/config` → `/root/.agy-remote`、`.../certs` → `/certs`(ro)、`.../overrides/entrypoint.py` → `/opt/agy-server/entrypoint.py`(ro)。宿主可经共享卷直接读 hub/transcript/mcp_config（同 inode 实测）；容器有 node v24.21、python3.11，无 curl。

### 5.2 三个接入面

| 面 | 位置（容器 / 宿主等价） | 实测事实 |
|---|---|---|
| `agentapi` | `/root/.gemini/antigravity/bin/agentapi`（shell 包装 `exec /opt/agy-server/language_server agentapi "$@"`） | `new-conversation [--model|--title|--profile] <prompt>`；`send-message [--title] [--as-user [--model]] <recipient_id> <content>`；`get-conversation-metadata <id>`。裸调报 `ANTIGRAVITY_LS_ADDRESS is not set`；补 `ANTIGRAVITY_LS_ADDRESS=127.0.0.1:41987`+`ANTIGRAVITY_CSRF_TOKEN`（取自 hub）后 metadata 200。**无 cwd、无 --effort** |
| ConversationService | `.../antigravity/daemon/hub_41987.json`：`{pid,httpPort,httpsPort,lsVersion,csrfToken}`，文件名即 httpPort，142B | 仅 127.0.0.1 监听 41987(HTTP Connect) / 40041(TLS)。POST `http://127.0.0.1:41987/product.v1.ConversationService/<Method>`，头 `Content-Type: application/json`、`Connect-Protocol-Version: 1`、`x-antigravity-csrf-token`。实测 `ListConversations` 200：pageSize100→29 条，includeArchived=true→40；条目 `{id,annotations,metadata,state}`；state=`runState,summary,updateTime`（当次 28 IDLE /1 RUNNING）；metadata=`createTime,projectId,rootConversationId`。strings 只有 Create/List/Get/Update/Delete 五方法 |
| transcript | `brain/<conversationId>/.system_generated/logs/transcript.jsonl`（52/52 会话有，共 8307 行，中位 180KB、最大 1.2MB） | 每行 JSON：`step_index,source,type,status,created_at` 必有，另有 `content,model,input_tokens,cache_read_tokens,output_tokens,thinking,tool_calls[{name,args}],truncated_fields[],exit_code,error,media`。type：GENERIC 4412/PLANNER_RESPONSE 3039/SYSTEM_MESSAGE 455/USER_INPUT 327/ERROR_MESSAGE 70/CHECKPOINT 4；source：MODEL 7451/SYSTEM 529/USER_EXPLICIT 327；status：DONE 7994/RUNNING 270/ERROR 42/CANCELED 1；1487 行带 `truncated_fields:["content"]`，完整版 `transcript_full.jsonl`。**是落盘日志非推送流，需 tail 轮询**；4/52 文件 step_index 不连续，须按 step_index 排序。read 映射：USER_INPUT→asked，PLANNER_RESPONSE 的 content→said |
| mcp_config | 宿主 `.../data/gemini/config/mcp_config.json` ↔ 容器 `/root/.gemini/config/mcp_config.json`（现 0 字节） | 文档 schema：`{"mcpServers":{"name":{"command","args","env"} 或 {"url"}}}`，支持 stdio 与 Streamable HTTP（旧 SSE 不支持） |

### 5.3 容器 ↔ 宿主机：网络与 peers-mcp 路径（**最大坑点**）

- 事实（实测）：容器 default GW → `172.21.0.1`；`172.21.0.1:5090` **拒绝**（因 DSH 只绑了 127.0.0.1+192.168.8.31），`192.168.8.31:5090` **可达**；`host.docker.internal`→172.17.0.1:5090 **拒绝**（此环境 host.docker.internal 未通）；`172.21.0.1:8080`/`172.17.0.1:8080` 可达（docker-proxy）。
- `peer-server.js:35` 只 `listen(0, '127.0.0.1')`（源码）；它的握手不是 MCP JSON-RPC，是 `POST {tool,args}` + `Authorization: Bearer <token>`（peer-server.js:53-72）。**不能**把 `mcp_config.mcpServers` 的 `url` 直接指向它。
- `peers-mcp.js`（50 行）是真正的 MCP stdio server：读 argv[2] 的 JSON `{url,token}`（peer-server.js:40 写的 0600 文件），`fetch(url,{POST,authorization:Bearer,...})`。所以容器内应跑「`node peers-mcp.js <tokenfile>`」的 stdio 方式，而不是 HTTP。
- **推荐通路（阶段 2 首选，无需改 upstream）**：
  1. hive-web 进程监听 `172.21.0.1:<forwardPort>`（docker 网桥宿主侧），`net.connect → 127.0.0.1:<peerServerPort>` 做纯 TCP 转发（端口从 `<dataRoot>/peers/*.json` 的 `url` 中读，避免取私有字段）。
  2. 把 peer-server 的 `{url,token}` 文件改写成容器可见 `http://172.21.0.1:<forwardPort>/` 的拷贝（同 token），放在共享卷（`.../data/workspace/peers/…json`）。
  3. 把 `peers-mcp.js`+`peer-tools.js`(+`package.json {"type":"module"}`) 拷到共享卷（如 `/workspace/hive-peers/`）；`mcp_config.json` 加 `{"mcpServers":{"peers":{"command":"<容器内 node 路径>","args":["/workspace/hive-peers/peers-mcp.js","/workspace/hive-peers/token.json"]}}}`。
  4. 改完 mcp_config 的生效方式未验证（估计要重启 language server/会话）；mcp_config 容量 0 字节现无风险。
  - 备选：给 `PeerServer.listen` 加一个 `host`/`HIVE_WEB_PEER_BIND` 可选参数绑到 `172.21.0.1`（默认不变，属 additive）；或者用 `socat TCP-LISTEN:...,bind=172.21.0.1,fork TCP:127.0.0.1:<peerPort>`。**不要依赖 host.docker.internal（此处不通）**。
  - 安全：token 只放 0600 共享卷；转发 listener 只绑 docker 网桥地址（不 0.0.0.0）；每会话 token 用完即 `end()` 删文件。

### 5.4 `agy-suite` Peer Driver 契约映射

driver 通过 `AgentHub` 的 `peers: [...drivers]` 注入（参照 `web-hive.js:32-52` driver 的写法），key 前缀 `agy/`。所有节点读写走上面三个接口；**不缓存 hub 端口/csrf**（切号即变）。

| 契约 | 映射 | 状态 |
|---|---|---|
| `owns(key)` | `key.startsWith('agy/')` | 约定 |
| `available()` | hub 文件可读 + `ListConversations` 200 → true | 已测 200 |
| `agents()` | `[{id:'agy', label:'Antigravity'}]`（无枚举接口） | 文档/help |
| `sessions()` | `ListConversations` 翻页 → `{key:'agy/<id>',agent:'agy',label:'Antigravity',title:annotations.title,cwd:…,busy:state.runState==='RUN_STATE_RUNNING'}` | 已测字段 |
| `describe(key)` | `GetConversation`/列表行；`busy=runState===RUN_STATE_RUNNING`；无 model/effort/asks | 已测字段 |
| `idle(key)` | `runState==='RUN_STATE_IDLE'` | 已测 |
| `open(agent,cwd,sessionId,options)` | 有 id：`get-conversation-metadata` 验证 → `agy/<id>`；无 id：`CreateConversation`（title/model/tags/prompt）或 `agentapi new-conversation` | 读已测，**写未测** |
| `join(key)` | 无原生概念：验证 id 存在即返回 | 推断 |
| `deliver(key,id,text,images)` | `agentapi send-message --as-user <id> <text>`（要注 `ANTIGRAVITY_LS_ADDRESS`+csrf env）；**无图片参数**（images 丢弃或报 unsupported） | help 已测，**未调用**；`--as-user` 是否适用于 docker exec 未知 |
| `read(key)` | 读 transcript（完整用 transcript_full）→ `[{id:step_index, who:'asked'|'said', text}]`；USER_INPUT→asked、PLANNER_RESPONSE.content→said；按 step_index 排序 | 已测 8307 行 |
| `stop(key)` | **无公开 stop/cancel 方法**（五方法已枚举） | 缺口 |
| `answer(key,ask,answer)` | 无结构化 answer，只能试 `send-message --as-user` 文本 | 缺口 |
| `setModel(key,model)` | 仅 `Create.model` 或 `send-message --as-user --model`；对既有会话是否生效未验 | 文档/help，**未知** |
| `setEffort(key,effort)` | 未发现 effort 参数/字段（help 无 --effort，state 无 effort） | **未支持** |
| 事件上报 | 轮询 transcript：新行出现时对 `hub.peers` 调 `started/said/ended/rested/doing` 等（与 dsh-peer.js:191-203 的映射一致）；Peers 的 driver 契约见 peers.js:58-61 | 设计 |

补充：`createdAt/updatedAt` 用 state.updateTime；`title` 用 annotations.title；`cwd` 未在列表里（可能 metadata.workspaces，未确认）；`sessions()` 要 `includeArchived` 分页。Driver `deliver` 必须带 `clientMessageId`/requestId 语义（与 Peers 的 `deliver(key,id,text,images)` 传的 id 对应）不可重发（Peers 自己会做一次）。

### 5.5 容器重启 / 切号自愈机制

- `entrypoint.py` 主循环每 2s `server_proc.poll()`；死→打印 `agy-server died unexpectedly, restarting...`，用 current_active_acc / accounts.active_id 重起。
- `/api/switch`（8766）：写 `accounts.active_id` → terminate 旧 proc → 扫 `/proc` 杀所有 `language_server`/`agy-server` → 复制 `/accounts/<id>.token.json` → `/root/.gemini/jetski-standalone-oauth-token`（0600）→ 设代理 env → `agy-server config --port 8765 --language-server...` → `passwd` → `agy-server serve --bind 0.0.0.0 --port 8765`。每 5 tick 拉 pool_api_ext(8767)/内置 nginx。
- ⇒ hub `pid/port/csrf` **每次都会变**：Driver **不得缓存**；每次操作或失败时 `glob hub_*.json` 重读，验 pid 活 + `ListConversations` 200；退避重试（1s→2s→5s→30s），恢复后重列 `sessions()`；8766 `/api/status` 的 `active_account` 可观测。切号后旧 hub 文件是否删、csrf 是否轮转、会话连续性**未实测**。
- 进程存活判断：宿主 pid ≠ 容器 pid（namespace），可用 `docker exec ... cat /proc/<pid>`/`kill -0`；文件 `hub_<port>.json` 里的 `pid` 是容器内 pid。
- 容器重启：挂载卷仍在 → `brain/<id>` 与 transcript 保留；`ListConversations` 重列可用；重新发现 hub 后 `available()` 恢复。

### 5.6 未验证清单（阶段 2 必须补测）

见 §5.2-5.5 的「未验证」；另：① 全程只读，Create/Update/Delete、new-conversation、send-message、/api/switch 均未调用；② `--as-user` sidecar 资格（docker exec 是否算）关键未验；③ 无 stop/cancel/answer/setEffort API；④ CreateConversation 无 cwd 字段；⑤ 切号后 hub/csrf/会话连续性；⑥ mcp_config 热加载；⑦ 未找到运行中的 agent-host peer-server 进程（沙箱只见自身进程），网络结论仅由源码+端口探测。

---

## 6. 推荐架构、目录结构、技术栈

### 6.1 总体拓扑（阶段 2）

```
                    .28 OpenResty (TLS, :2083)
                         |  Host: hive.cucc.734000.xyz:2083
                         v
 手机/桌面浏览器 -- https --> hive.cucc.734000.xyz:2083 --> 192.168.8.31:5095  hive-web 进程
                                                                 | 静态 SPA（web/）
                                                                 | 鉴权门（socket addr / cookie / token）
                                                                 | /dsh-go/v1/agent-backends/* 反向代理
                                                                 v
                                                       127.0.0.1:<ephemeral>  startAgentHost()
                                                          ├── AgentHub: node/peers/rooms/hub
                                                          ├── webHive(driver) ←→ DSH web 插件（127.0.0.1 WS）
                                                          └── agySuite driver → docker exec → antigravity-web-suite

 本机 DSH web :5090（原样）--patch <dataRoot>/dsh/hive.yml--> web-hive-plugin --ws---> web-hive.js(127.0.0.1)
```

- hive-web 默认：`--host 0.0.0.0 --port 5095`（可配 `HIVE_WEB_HOST/PORT`）；内层 `startAgentHost({host:'127.0.0.1', port:0, dataRoot})`（端口 0 即临时端口，不对外）。
- dataRoot：默认 `$HOME/.dsh-go/agents`（startAgentHost 默认 `instance.js:10`；也是 web-hive-plugin 的默认）。`host.json` 的模式是「一数据目录一主机」。
- 获取内层 token：`startAgentHost` 返回 `{url:"http://host:port/?token=…", close, gateway, dsh, remote, hub}`（server.js:242）→ `new URL(url).searchParams.get('token')`。
- 反向代理规则（白名单，不照抄整个 API）：`GET /dsh-go/v1/agent-backends`、`/sessions`、`/image`；`WS /dsh-go/v1/agent-backends/channel`。上游请求加 `Authorization: Bearer <inner token>`，`Host: 127.0.0.1:<innerport>`，**去掉浏览器的 Origin/Referer**（上游只允许同源或无 Origin）。返回的 `Set-Cookie` 不回流。
- 如需新增 agy driver：给 `startAgentHost` 加**可选** `peerDrivers: []`（默认空，行为不变）并 `new AgentHub({..., peers: [webHive.driver, ...peerDrivers]})`；这是全案唯一预期的 agent-host 小改（additive），也可不改而用组合 driver 包装（不碰 hub 私有字段的前提下较绕）。**首选 additive 参数**。

### 6.2 推荐目录结构

```
runtime/hive-web/
  README.md
  package.json                  # type:module, private, engines node>=24, 无 runtime 依赖
  bin/hive-web.js               # CLI: --host --port --data-root --public-origin --trusted-proxy
  src/
    config.js                   # 默认端口 5095、allowed origins、trusted proxies、LAN CIDR
    lan-auth.js                 # socketAddr 判定 + token/cookie 会话 + CSRF
    server.js                   # HTTP 入口: 静态 + /api/* + 反代 + WS upgrade 桥
    agent-host.js               # startAgentHost 生命周期、inner token、close
    proxy.js                    # HTTP/WS 反代 + Origin/Host 重写
    agy-suite/
      driver.js                 # 第 5 节 Peer Driver
      discover.js               # hub_*.json 发现/校验/退避
      conversation.js           # ConversationService（docker exec node）
      transcript.js             # transcript 扫描（step_index 排序、full 优先）
  web/
    index.html
    styles/{tokens.css, hive.css, room.css, sheets.css}
    main.js
    lib/hive/{feed.js, node.js, room.js}       # 从 Dart 1:1 移植（+ conformance 测试）
    lib/state/{hive-model.js, hive-front.js, hive-talk-style.js}
    ui/{hive-page.js, hive-map.js, hive-timeline.js, hive-panel.js,
        hive-asks.js, hive-live.js, hive-rooms.js, hive-news.js,
        room-page.js, room-talk.js, room-dock.js, room-board.js,
        room-side.js, room-chronicle.js, hive-dial.js, new-room.js, ...}
  test/
    hive-web-auth.test.mjs
    hive-web-proxy.test.mjs
    hive-conformance.test.mjs   # 复用 packages/dsh_client/test/fixtures/hive_conformance.json
    room-conformance.test.mjs   # 复用 room_conformance.json
    agy-driver.test.mjs
```

约定：**不改 `runtime/agent-host` 的既有行为**；测试入口 `node --test runtime/hive-web/test/*.test.mjs`；`docs/architecture.md` 的登记在阶段 2 做（阶段 1 只交本文档）。

### 6.3 技术栈

- **后端**：Node 24 ESM，`node:http`、`node:net`、`node:crypto`、`node:child_process`（docker exec），**零第三方依赖**（与 agent-host 同风格）。测试 `node:test`。
- **前端**：原生 ES2022 Modules + DOM/CSS（**无构建、无 CDN、无第三方库**）；蜂巢图 `Canvas 2D` + `requestAnimationFrame`；边界用 `ResizeObserver`/`PointerEvent`；主题 CSS 自定义属性 + `prefers-color-scheme`；动效 `Web Animations API` + `cubic-bezier(.32,.72,0,1)`。若要组件化，用原生 Custom Elements。
- **数据**：全部来自同一条 WS channel + link 帧；**唯一状态源 = `HiveModel.of`（移植）**；不做本地 truth。
- **安全头**：`Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:; connect-src 'self' wss: ws:; style-src 'self'`；`X-Content-Type-Options: nosniff`；`Referrer-Policy: no-referrer`。

### 6.4 鉴权与安全设计（红线逐条落地）

**地址判定顺序（唯一准入算法）**：

```
p = normalize(req.socket.remoteAddress)      // 统一 ::ffff:x → x
if (p in HIVE_WEB_TRUSTED_PROXIES)  → 非局域网，必须认证   // ← 先于 LAN，堵 .28 反代
else if (isLanAddress(p))           → LAN 免密
else                                 → 必须认证（token/cookie）
```

- `isLanAddress` 白名单：`127.0.0.0/8`（loopback）、`10/8`、`172.16/12`、`192.168/16`、`169.254/16`、`fc00::/7`、`::1`、`fe80::/10`；**明确不含 `100.64.0.0/10`**（CGNAT 视同公网）。配置可覆写但默认如上。
- **永远不读 `X-Forwarded-For` 判权**（只在可信代理时写日志）；`X-Forwarded-Proto` 同。绝不把 `X-Forwarded-For: 127.0.0.1` 当做内网。
- **可信代理** `HIVE_WEB_TRUSTED_PROXIES=[192.168.8.28]`：命中 → 按公网客户对待，**必须** Cookie/Token。这是「.28 反代」能变成安全的关键——否则 `.28` 也是 RFC1918 会被 DOM。
- **Token**：启动生成 32B base64url，存 `<dataRoot>/hive-web/access-token`（0600），只打印一次；`GET /login?token=`（constant-time `timingSafeEqual`）→ 303 到 `/` 并种 Cookie，URL 不留 token（`Referrer-Policy: no-referrer`、`Cache-Control: no-store`）。也支持 `Authorization: Bearer`。
- **Cookie**：`hive_web_session=<HMAC(opaque, secret)>`，`HttpOnly; SameSite=Lax; Path=/`；**`Secure` 依 `HIVE_WEB_PUBLIC_ORIGIN`（https://…:2083）配置置位，不依 XFP**；同一 host 上 http 局域访问用另一 cookie 名（不 Secure）。Cookie 不设 Domain。
- **Origin/Host**：`HIVE_WEB_ALLOWED_ORIGINS = ['http://192.168.8.31:5095','http://localhost:5095','https://hive.cucc.734000.xyz:2083']`；HTTP 请求 Host 必须命中（防 DNS rebinding）。**WS Upgrade 必须带合法 Origin（缺省拒绝，除非 Bearer 的 CLI）**；`Origin` 检查独立于 Cookie。
- **CSRF**：所有变更用 `POST` + JSON + 自定义头 `X-Hive-CSRF: 1`；不设 `Access-Control-Allow-Origin`（无 CORS → 预检直接被浏览器拦）；同源检查仍保留。
- **反向代理下 Cookie/HTTPS**：`.28` 终止 TLS。hive-web 依 `HIVE_WEB_PUBLIC_ORIGIN` 开启 `Secure`、在 `/login` 返回 `303 Location: https://…`。不得用 `X-Forwarded-Proto` 覆盖；只有 peer ∈ trusted proxies 时才允许读取该头用于日志。
- **其他**：静态路径规范化（拒绝 `..`、单斜杠）；不记录 token（日志脱敏）；`Set-Cookie` 不转给上游；请求大小上限与 agent-host 一致（4 MiB 帧）；`/api/health` 无鉴权？就放一个无副作用的 `{ok:true,app:'hive-web'}`（不泄漏版本/路径）。
- **OpenResty**（.28）示例要点：`proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade"`（WebSocket 用 `map $http_upgrade`）；`proxy_set_header Host $host`（或 `$http_host` 保留 :2083）；`proxy_read_timeout 3600s`、`proxy_buffering off`；**`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for` 只给日志用**；`proxy_pass http://192.168.8.31:5095;`。证书/端口沿用 `*.cucc.734000.xyz:2083` 现有 vhost 体系。

### 6.5 数据流

1. 浏览器开 `/hive` → 读 SSR 静态 → JS 连 `wss://host/dsh-go/v1/agent-backends/channel`（cookie）。
2. WS 收到 `{op:'ready'}` → 发 `{op:'link',node:id}` → 收 `{node:hubNodeId}` → 造客户端 HiveNode。
3. 订阅 `hubNodeId/hive`、`/talk`（after=0）→ 得到 here + room 索引 + room 记录流 `t/<id>` → 用 `HiveModel.of(records)` 派生。
4. 操作（room-open/say/…）直接发 `{id,op,...}` → reply 结果，不本地预测；变更经 feed 回来再重算。
5. 点会话格 → 单会话透视：`attach {op:'attach',key,feed:true}` → 得到 `s/<key>` → node.subscribe；冷会话用 `preview`（不启动 Agent）。
6. 附件：`room-file`/`room-made` 取 base64 → Blob URL；图片消息走 `/dsh-go/v1/agent-backends/image?key=&id=`（同源代理）。

---

## 7. 分步实施清单（阶段 2）与验收

| 步骤 | 内容 | 产物 / 验收 | 估时 |
|---|---|---|---|
| S0 | 建 `feat/hive-web` 分支（从 main）；分支上只 add `runtime/hive-web/` | `git diff --stat` 无 agent-host 改动 | 0.5d |
| S1 | `bin/hive-web.js` + `src/agent-host.js`：`startAgentHost` 嵌入、token 解析、`close` | 启动后 `GET /api/health` = 200 | 1d |
| S2 | `src/lan-auth.js` + `server.js`：socketAddr 判定、token、Cookie、Origin/Host、CSRF | 单测全绿（含 R4 表：.28 代理→必须认証；XFF 不生效；100.64 不内网） | 1.5d |
| S3 | `src/proxy.js`：HTTP + WS 反代 + Origin/Host 重写 | WS 端到端 `ready→link→data` 握手成功 | 1d |
| S4 | 移植 `hive/{feed,node,room}.js`，跑原 `hive_conformance.json`、`room_conformance.json` 回放 | 与原 Dart 同输出 | 2d |
| S5 | `lib/state/hive-model.js`（HiveModel.of、until 回放）+ HivePage 地图/时间轴 | 与 `hive_state.dart` 派生对照表通过 | 3d |
| S6 | RoomPage + RoomTalk + RoomDock + RoomBoard + HiveAsks（审批/问题） | 对齐 `agent-hive.md:211-217` | 3d |
| S7 | RoomSide/RoomDigest/RoomChronicle、成员配置、new_room、@ 轮盘 | 同上 | 2d |
| S8 | Apple Design System 视觉、深色、响应式(960)、无障碍、reduced-motion | 像素验收（设计稿/截图） | 2d |
| S9 | `agy-suite` driver（§5.4）+ hub discovery/自愈 + mcp 转发 | `agy/...` 出现在 hive 的 sessions/agents 列表 | 3d |
| S10 | 端到端：DSH 0.3.0-rc.4 加载 `--patch` 冒烟（read-only 期间的唯一 live 试验）；文档登记 `docs/architecture.md`、`check_docs_hygiene.py` | 全绿 | 2d |

合计约 18–20 人日（可并行 S4/S5 与 S9）。

### 7.2 验收标准（DoD）

- `node --test runtime/hive-web/test/*.test.mjs` 全绿；`node --test runtime/tests/*.test.mjs` 原样全绿（未改 agent-host 契约）。
- 安全自测：(a) 非 LAN 直连被 401/403；(b) `X-Forwarded-For: 127.0.0.1` 不改变结果；(c) 来自 `192.168.8.28` 的请求即使地址属 RFC1918 也被要求认证；(d) `100.64.0.1` 不成 LAN；(e) 错 Origin 的 WS 被拒；(f) 合法 cookie 在 HTTPS 下带 Secure；(g) 恶意 Host 被拒。
- 功能：Web 上开群/发言/接单/交活/ask 作答，可与手机端看到同一记录；`room-conformance` fixtures 不变。
- 0.3.0-rc.4 挂载：`--patch` 后 `web-hive-plugin` 连上 `hive.json`，`here.agents` 出现 DSH，`peers` 工具只对已加入会话可见。
- 回滚演练：停插件的 Web -> 去 `--patch` 重启 -> 蜂巢消失 -> 恢复。
- 唯一变更范围：`git status` 只有新增 hive-web 文件 + docs（阶段 1 仅 doc）。

---

## 8. 待 Antigravity 裁决的问题

1. `startAgentHost` 加一个可选 `peerDrivers` 参数（默认 []、行为不变）以挂 `agy-suite` driver —— 是否接受这一点 additive 改动？还是要求 driver 另起独立聚合层？
2. hive-web 的 `:5095` 监听面：是否只允许 `0.0.0.0` 且依赖 `HIVE_WEB_TRUSTED_PROXIES` 紧自环；还是要再缩到「仅 .28 + LAN 白名单」？
3. `hive.cucc.734000.xyz:2083` 的证书/域名/HTTPS 终止是否你方侧 (.28 vhost) 已定？需要给的 `Host`/Origin 值。
4. 是否把 `agy-suite` driver 放入阶段 2 的同一 PR，还是拆出按 S9 单列（依赖容器改 mcp_config 属运行配置，需另一道审批）。
5. 手机版 UI 的 l10n 文案是否照抄 `app/lib/l10n/parts/*` 的 zh 文案（还是只用英文）？

---

## 附录 A：关键字段速查（Web 客户端）

- `HiveSession`: `{key,agent,label,title,cwd,busy,waiting,asks:[{id,kind,title,text,options[{id,label,kind}],free}],room?,seat?,doing?{name,args,title?},still?,mode?,model?,effort?,syntheticBypass?}`。
- `doing.args`：只保留 `file_path|path|command|cmd|query|pattern|url|description` 里的对象（`hive_doing.dart:16-26`，peers.js 的 ABOUT）。
- `HiveEvent`: `say|claim|step|done|need|back|trouble|afresh`（hive_state.dart:650）。
- `-RoomTask`: `{id,title,details,steps[],needs[],state,who,step,result,made[{path,size,host}],question,options,answer,why,rev,time,others[]}`（room.js:124-160）。
- 会话 key：`<agent>/<session>`（如 `dsh/<id>`、`acp:agy/<id>`、`agy/<conversationId>`）；`room/<群>/<成员>` 用于 `read` 取任务全文。
- 帧大小：单帧 4 MiB；流块 16 KiB。

## 附录 B：证据索引

- `docs/design/agent-hive.md:1-236`（v1 全貌；UI §209-217；op §194-207）
- `runtime/agent-host/lib/hive/{feed,node,room}.js`；`agents/{routes,commands,hub,peers,peer-server,peers-mcp,dsh-peer,rooms,room-sync,room-view}.js`；`web-hive*.js`
- `packages/dsh_client/lib/src/{hive/*.dart,hive_watch.dart}`；`app/lib/ui/hive/*.dart`；`app/lib/state/hive_state.dart`；`app/lib/state/hive_front_state.dart`
- `/root/deepseek-harness`：`packages/api/session-controller/src/{index,types,agent}.ts`；`packages/core/agent/src/{index,runtime-types}.ts`；`packages/core/session/src/{types,session}.ts`；`packages/host/webserver/src/index.ts`；`packages/host/authentication-token/src/{index,browser-auth}.ts`；`packages/bundle/web-app/src/index.ts`；`packages/interaction/{user-approval,user-questions}/src/types.ts`
- 实测：`cordis_inspect` Runtime.getVersion=0.3.0-rc.4；Host Service/Event/Config 列表（webServer/webApp/agents/sessionController/agentDefaultModel/llm/userQuestions/approval；webserver/entry-url…）；`ss -ltnp`；`/root/deepseek-harness/package.json`；DSH 进程 args（`--profile web --host 127.0.0.1 --port 5090 --public-url http://192.168.8.31:5090/ --trusted-host 192.168.8.31:5090`）
- 容器：`docker inspect antigravity-web-suite`（挂载/网络）；`hub_41987.json` 字段；`ListConversations` 200 实证；transcript 统计 8307 行；`ss`/端口探测（172.21.0.1:5090 拒 / 192.168.8.31:5090 通 / host.docker.internal→172.17.0.1 拒）
- dsh-Go patch 基线：`runtime/patches/pins.json`（151 条全 0.3.0-rc.2）；`runtime/locks/dsh-0.3.0-rc.1|rc.2`。

---

## 阶段 2 实测补记（2026-12-26）

阶段 1 §5.4 的 `deliver` 一行原为未验证推断；阶段 2 用带 `tags:["hive-poc-test"]` 的临时对话（测完 `DeleteConversation`）实测后更正：

- `agentapi send-message --as-user <id> <text>` 在 `docker exec` 下返回 1：`--as-user can only be used by a sidecar, such as a scheduled automation` → 不可用。
- `agentapi send-message <id> <text>`（无 --as-user）返回 200，但消息只落到 `.../messages/undelivered/`，会话仍 RUN_STATE_IDLE、transcript 无新行 → 不能当用户投递。
- **可用替代（已验证）**：`POST http://127.0.0.1:<httpPort>/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage`，同 `x-antigravity-csrf-token` 头，body `{cascadeId:<conversationId>, items:[{text:"..."}]}` → 200 `{}`；随后 GetConversation RUN_STATE_RUNNING，transcript 出现 `USER_INPUT`（content 是 `<USER_REQUEST>\n<text>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>…` 的包裹文本，不是逐字原文）、`tool_calls`、`PLANNER_RESPONSE`，最终回 RUN_STATE_IDLE。只传 `messageText` 字段 200 但无效果。
- 实测 `CreateConversation`：只传 `{projectId,title,tags}`（省略 prompt）即可创建，state RUN_STATE_IDLE；无 prompt 不自动跑；内嵌文档标 all fields optional。
- `startAgentHost` 的 `peerDrivers` 必须同时进入 `Peers` 的 driver 数组并让内置 catch-all driver 的 `owns` 排它，否则内置 `!nativeDshKey(key)` 先认领 `agy/`。已按此改 `runtime/agent-host/lib/agents/hub.js`（bridge 副本逐字节一致）+ `server.js` 可选 `peerDrivers`。
- 2 个临时 POC 对话均 `DeleteConversation`→200，随后 `GetConversation`→404 `not_found`，`ListConversations(tags:['hive-poc-test'])` 无残留。
