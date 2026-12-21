# lxmcpgl — 方中 MCP 网关

多上游 MCP 聚合中转网关：领星 ERP（元工具模式 `help → search → action`，289+ 业务工具）、西柚（广告/ABA 分析）、SIF（市场/流量）、NocoDB（数据层）等统一接入，对外以标准 MCP streamable HTTP 暴露。

**v1.7.0** — 店铺权限模型重做：调用校验改为「工具 schema 声明 + 请求携带」（防给全局工具塞 sid 绕过）、缺店铺参数返回真错误、session 身份每请求刷新 + 数量上限、`all_tools` 不再绕过 block_write、同步改先拉取后单事务写入、新增内置工具 `_tool_schema`、Chart.js 本地化、管理员 Key 恒定时间比较、Cookie Secure 条件化（`TRUST_PROXY`）。

**v1.8.0 加固** — code=102 自愈边界修正（区分参数错误与 schema 过期，`gateway_hint` 字段级提示）、HTTP 非 2xx 业务错误归一 + session 失效自动重连、店铺响应裁剪补漏（先剥围栏再裁剪 + 多 ID 字段/对象/映射全覆盖）、工具白名单改为 `(upstream, tool_id)` 复合键、新建账号店铺默认 fail-closed、同步统一互斥锁、block_write 默认种子 1、诊断日志改为 `GW_DIAG=1` 开关。

**v1.9.0** — 费用分摊支持**包月固费分摊**：按月买断的上游（如 SIF 50 元/2000 积分）按「月费 × (1 − 公司兜底%) × 个人有效调用 / 当月该上游总有效调用」分摊给使用者，公司兜底/无人使用/舍入差计入公司承担；报表与 CSV 增加计费模式、单次分摊、按量模拟对照与公司承担行；原按量计价保留，按上游切换、互斥不叠加。

> **升级到 v1.7.0 注意**：店铺校验改为按工具自身 schema 判定 ——
> ① 升级后执行一次 `UPDATE tools SET shop_scope='unreviewed' WHERE shop_scope='global_safe';` 重置历史例外值，之后只由管理员手工添加例外；
> ② 检查各运营的工具白名单，移出无店铺参数的工具，不要开 all_tools；
> ③ 全部旧 session 失效，客户端重新 initialize 即可（预期行为）。

## 设计原则（重要）

**一条判据：如果上游修好之后这段代码需要跟着改，它就不该在网关。**

网关只做四件事，其余一律透传：

| 能力 | 为什么属于网关 |
|------|----------------|
| **协议转换** | 领星元工具模式嵌套 `{toolId, params}`、标准扁平 MCP、REST 风格参数——不同上游有不同协议层，网关存在的基础就是抹平这些差异 |
| **错误通道归一** | 领星等上游用 HTTP 200 包装业务错误（外层 `success:true code:1`，内层才藏 `success:false code:0 msg:"参数非法"`），MCP 有标准错误通道（`isError:true` + 错误信封），这是协议适配不是数据加工 |
| **只读裁剪** | 运营用户白名单之外的工具不可见/不可调，write 类工具对运营默认拦截——安全边界，只有网关能守 |
| **可观测性** | `upstream_code` 回填上游原始码、`trace_id` 贯通全链路、调用日志入库 + CSV 导出 + Credits 追溯——只有网关能看到上下游全貌 |

**明确不做**：
- ❌ 响应数据加语义标记（如 `is_placeholder_row`、`_formulas`）
- ❌ 本地维护上游参数枚举清单（如 length 只能是 20/50/100...）
- ❌ 改上游字段名、改上游排序、改上游返回值
- ❌ 推断业务含义（汇总行识别、币种判断、空壳检测 → 已降级为 __gateway_warn 日志提示，不拦截）

上游给什么就透传什么，只在协议层做正确的错误转换。

## 核心能力一览

| 能力 | 说明 |
|------|------|
| **协议转换** | 领星元工具模式嵌套 `{toolId, params}` 自动处理；flat-mcp（西柚/SIF/NocoDB）直接透传；URL query 认证（如 SIF `?secret-key=`）、API Key header、自定义 headers 三种认证方式自动识别 |
| **错误通道归一** | 领星双层响应（外层 `success:true code:1` 掩盖内层 `success:false code:0`）→ 挖到 MCP `isError:true`；HTTP 非 2xx（如 422）响应体里的业务错误码/`trace_id` 同样解析归一；西柚等 HTTP 风格 `status≥400 + error:true` → 同样归一，带 `upstream_code` / `trace_id`；业务错误成功码按 adapter 区分（领星双层 `code=1`，flat-mcp 兼容 `0/1/200`，不因业务对象里的数字 `code` 字段误判）；仅错误响应进入 102 自愈，避免成功正文含 `"code":102` 被误重放 |
| **只读裁剪** | write 工具对运营默认拦截（block_write=1，默认种子即开启），需管理员显式勾选该工具才放行；工具白名单按 `(upstream, tool_id)` 精确存储与校验，同名工具跨上游互不影响；受限运营的 `structuredContent` 不透传（防绕过裁剪） |
| **店铺隔离（仅领星）** | 由工具自身 schema 声明判定：递归扫描 input_schema（含嵌套/数组/联合类型）得出声明的店铺字段，请求必须在这些字段上携带店铺值，四种 ID（`sid / sids / store_id / profile_id / seller_id` 等）映射到 sid 后 every 校验，fail-closed 拒绝非白名单店铺调用 + 响应裁剪（响应侧先剥 markdown 代码围栏再裁剪；`sid/seller_id/profile_id/store_id/account_id/sids/...` 等字段、单店详情对象、以店铺 ID 为 key 的 map 全覆盖；无法解析为 JSON 的受限用户文本记 warn 告警）；无店铺参数的全局工具对受限运营默认拒绝，管理员可加例外清单（`shop_scope=global_safe`）；单店运营调 read 工具未传店铺时自动注入 schema 声明的字段；新建运营账号未指定店铺白名单时保持空权限（fail-closed，不再自动继承全部店铺） |
| **Token 优化** | schema 最小化（丢 description/title/pattern/additionalProperties/$defs，保留 type/enum/required/items 递归）+ description 截断 300 chars → tools/list 从 ~80K tokens 降到 ~69K tokens（-14%）；完整 schema 经内置工具 `_tool_schema` 按需获取（参数报错时自查，不占 tools/list 预算） |
| **可观测性** | `upstream_code` 回填上游原始码、`trace_id` 贯通全链路、调用日志入库 + CSV 导出 + Credits 追溯 |
| **MCP 标准能力** | session 模式：initialize 建立 `mcp-session-id`，GET `/mcp` 开 SSE 通知流，DELETE 关闭；工具定义变化向全部存活 session 推 `notifications/tools/list_changed`；`notifications/cancelled` 按 requestId abort 进行中的上游调用（AbortSignal 全链路透传，session/无状态双模式均可用）；上游 MCP session 失效（JSON-RPC session 错误或 HTTP 404/带 session 文案的异常）时 single-flight 自动重连并重试一次；session 身份每请求从 DB 刷新（后台改权限即时生效）+ 数量上限（全局 200 / 单身份 10，空闲 4h 清理，超限淘汰需重新 initialize）；`capabilities.tools.listChanged=true` 名副其实。不带 session 的请求走无状态路径，完全向后兼容 |
| **安全** | 下游 Key 随机生成 + SHA-256 存储 + 每次请求查库；管理员通用 Key 恒定时间比较（sha256 + timingSafeEqual）；管理员 Key 设置页默认 masked 显示 + 👁 按需明文；管理后台 Cookie HTTPS 下自动带 Secure（`TRUST_PROXY`）；店铺校验 fail-closed 兜底；SQLite 用预编译语句 |
| **Web 管理后台** | 上游配置 + 连通测试 + 工具同步启停；下游 Key 管理 + 店铺同步；工具列表筛选 + 批量启停 + 批量 write 分配；调用统计看板（KPI + 成功/失败堆叠趋势 + 成功率折线 + Top 工具按上游着色可切指标 + 上游健康度表 + 失败诊断下钻 + 调用者分布堆叠条）+ 调用日志浏览/筛选 + CSV 导出 |
| **费用分摊** | 月度对账看板：上游单价配置（Credits/按次/自建分三计费方式，防双重计费回退）、**包月固费分摊**（月费按成功调用量权重摊给使用者，可设公司兜底比例；无人使用/舍入差归公司）、按北京时间自然月聚合的运营 × 上游对账表、按量模拟对照与公司承担汇总、可视化图表（按人 × 上游堆叠分摊构成 + 实际 vs 按量模拟对比 + 包月卡片回本判断）、一键导出财务 CSV（UTF-8 BOM + CRLF）；纯聚合查询，不动 MCP 链路 |
| **定期同步 / 102 自愈** | `PERIODIC_SYNC_INTERVAL_MS` 驱动定时全量 sync + schema hash（canonicalize 后 SHA-256 前 16 位）对比；拉取与写入分离——全部拉完在单个 SQLite 事务里批量落库（请求读不到半同步状态），单工具失败保留旧 schema；全部同步入口（手动/定时/单上游/全上游）共用 single-flight 互斥锁，避免并发重复打上游；多上游同步后自动回填 `shop_scope_suggest`。**领星 code=102 自愈**：先按已同步 schema 本地校验定位——缺少必填直接判参数错误不刷新不重试；仅未知字段先刷新一次再按新 schema 判定（刷新后仍明确错误则不重试）；仅类型/枚举 warn 或本地通过时刷新 schema 并重试一次；刷新走 `upsertTool` 同步更新 `schema_hash`，schema 变更会把已审核的 `shop_scope` 退回 `unreviewed`；刷新/重试状态与字段级 `param_issues`/`missing_required` 等都放在错误信封的 `gateway_hint`，上游 `message`/`upstream_code`/`trace_id` 原样保留 |

## 多上游接入

| 上游 | adapter | 工具数 | 认证方式 | 店铺隔离 |
|------|---------|--------|----------|----------|
| 领星 fangzhong-mcp | `lingxing-meta` | 289（212 read + 87 write） | API Key header | ✅ 强制 shop_scoped |
| 西柚 | `flat-mcp` | 58 | API Key header | ❌ 跳过（公共数据源） |
| SIF | `flat-mcp` | 34 | URL query `?secret-key=` | ❌ 跳过（公共数据源） |
| NocoDB | `flat-mcp` | 按需 | 自定义 headers | ❌ 跳过 |

> flat-mcp 上游的接入：在 Web 后台「上游配置」新增，选 adapter=flat-mcp，填 URL。URL query 里有 `key/token/secret/auth/access/api_key` 等关键词时自动识别为 URL 认证（api_key 字段留空即可）。
>
> **{caller} 占位符**：上游 Headers 的值可写 `{"X-Client-Id": "{caller}"}`，网关每次调用时替换为当前请求鉴权出的调用者用户名（admin 请求为 `admin`，工具同步为 `gateway`）。用于上游按调用者归因（如 amzkzc 要求的 `X-Client-Id` header）。

## 快速开始（群晖等 Docker 环境）

```bash
docker run -d --name lxmcpgl --restart unless-stopped \
  -p 8080:8080 \
  -v /volume1/docker/lxmcpgl/data:/app/data \
  -e ADMIN_USERNAME=admin \
  -e ADMIN_PASSWORD=请修改我 \
  -e LINGXING_MCP_URL=https://openmcp.lingxing.com/mcp-servers/lingxing-mcp \
  -e LINGXING_MCP_KEY=你的领星X-Mcp-Key \
  ghcr.io/linkoostar/lxmcpgl:latest
```

或使用 [docker-compose.yml](docker-compose.yml)：

```bash
mkdir -p data && docker compose up -d
```

> 环境变量仅在**首次启动**写入数据库，之后以 Web 后台配置为准；`/app/data` 必须持久化（SQLite 数据）。

## 首次使用流程

1. 浏览器打开 `http://<NAS-IP>:8080`，用 `ADMIN_USERNAME / ADMIN_PASSWORD` 登录（默认 `admin / admin123`，登录后请立即改密）
2. 「系统设置」→ 填写领星 MCP 地址与 `X-Mcp-Key` → **测试连通**（应显示 `lingxing-mcp-abstract-poc`）
3. 「工具列表」→ **同步工具**（全量拉取 289 个工具 + 入参 Schema，约 5 秒）
4. 「运营用户」→ 创建运营账号，发放独立 Key（弹窗一次性显示，请立即保存）
5. 「系统设置」→ 复制**下游接入配置**发给运营，或需要时**重置 Key**

## 运营用户与权限

「运营用户」页可创建多个运营账号，每个账号独立 Bearer Key（数据库只存 SHA-256 哈希）、可单独停用 / 重置 / 删除、限速（次/分钟）。点「权限」可为每个账号配置：

- **工具白名单**：全部工具（需注意：`admin123` 默认模板只填 read 类）或自定义勾选（支持搜索、全选、清空）；白名单外的工具在 `tools/list` 中不可见，调用也会被拒；白名单按 **`(upstream, tool_id)` 复合键**精确存储与校验（后台/接口用 `tool_keys: ["upstream::tool_id"]`，旧 `tool_ids` 裸 id 自动按 tools 表展开兼容；旧库首次启动自动迁移 `user_tools` 主键）；`tools/list` 与调用解析同口径——同名跨上游时只在「调用者可见集合」内判重名并加 `upstream__` 前缀；`_tool_search` 同样输出限定名、`total` 为真实命中数、上游范围为空时返回空结果（fail-closed）；`tools/list` 的 schema 最小化结果按原始 schema 缓存
- **店铺白名单**：全部店铺 或 自定义勾选（先在「系统设置」→「同步店铺」拉取领星店铺，从 `get_my_sids` + `ad_auth_shops` 双接口补全 `sid / seller_id / store_id / profile_id` 四值域）；新建运营账号若未显式指定店铺且默认模板为空，**保持空白名单（fail-closed）**，需管理员手动勾选；调用时按**工具 schema 自己声明的店铺字段**校验——请求必须在这些字段上携带店铺值且全部落在白名单内（未授权店铺直接拒绝），工具没声明的店铺参数（如手塞 `sid`）不作为放行依据；单店运营调 read 工具未传店铺时自动注入 schema 声明的字段
- **全局工具例外清单**：没有店铺参数的全局工具（供应商、采购价、汇率等）对受限运营默认**拒绝**；确需开放的由管理员在工具列表将该工具的店铺范围设为 `global_safe`
- **写操作管控**：全局默认开启（`block_write=1`，新库种子即开启），运营不能调用任何 write 类工具。需开放某一个时，在工具权限里**手动勾选**该 `(upstream, tool_id)` 即可放行（不影响其他 write 工具）；`all_tools=1` 只放宽读工具可见范围，**写操作必须显式勾选**。write 类型来自上游标记，缺失时按工具名动词归类（含驼峰切分），可在工具列表查看每行的类型标签

管理员通用 Key（系统设置页）拥有全部工具与店铺权限，不受白名单和写管控限制。**设置页默认 masked 显示，点击 👁 才显示明文**。

## 工具列表批量操作

289 个工具逐个点开关太费时，工具列表页支持：

- **本页全选**：表头复选框勾选/取消本页 50 行
- **全选搜索结果**：按当前搜索词跨页选中全部匹配工具（如搜 `ad` 选中所有广告类）
- **批量启用 / 批量停用**：对选中集合一键生效；也可配合搜索词按条件整体启停
- 点击行复选框可自由增减选中集合，批量栏实时显示已选数量
- 筛选支持：上游 / 类型 / 审核状态 / **启用状态**（「全选搜索结果」与批量启停均遵循全部筛选条件，不会误伤筛选外的工具）

## 费用分摊（月度对账）

「费用分摊」页提供财务维度的月度对账：按运营账号 × 上游聚合当月调用量与费用，支持一键导出财务 CSV。页面上方为 KPI 卡片（运营分摊 / 公司承担 / 总成本 / 包月月费 / 按量模拟差额）与包月上游分摊卡片（分摊占比进度条 + 按量模拟对比的节省/超支/无人使用停订判断），中部双图（按人 × 上游堆叠分摊构成含公司承担柱、实际分摊 vs 按量模拟对比含包月月费虚线），下方为带计费徽标与金额占比条的对账表（含总计与公司承担行）。

**计费口径**（报表 / 前端 / CSV 三处一致，金额按查询时点单价对全历史重估——改单价会同步影响已往月份，非账单固化）。每个上游二选一，**互斥不叠加**：

**按量计价**（`mode` 缺省 / `metered`）：

```
金额 = 成功Credits × credit_price + 有效调用 × call_price + 自建分 × point_price
```

- **Credits 只计成功调用**——上游失败时是否扣费无法透传得知，默认不计费（fail-closed）
- **有效调用 = 成功且非空壳**——空壳行没有真实数据产出，不收按次费（自建分照计）
- **账期按北京时间自然月**切分（内部换算成 UTC 区间与日志时间比较），不是 UTC 月
- **防双重计费**：上游配置了任一非零单价后默认不再叠加自建分；确需叠加可为该上游单独填「分单价」

**包月分摊**（`mode='monthly'`，用于按月买断的上游，如 SIF 50 元/月 / 2000 积分）：

```
单次分摊额 = 月费 × (1 − 公司兜底%) / 当月该上游总有效调用数
个人应分摊 = 单次分摊额 × 此人当月该上游有效调用数（向下取整到分）
公司承担   = 月费 − 运营分摊合计（兜底比例 + 当月无人使用 + 舍入差）
```

- 月费是沉没成本：配额/积分不管用没用完整月都花掉了，所以按「参与度（成功调用量）」权重分摊，而不是按量单价——用的多摊的多，用的人/次数越多单次越便宜
- 分摊用量 = **有效调用（成功且非空壳）**，失败/空壳不参与；当月该上游 0 次有效调用 → 无法分摊，月费全额公司承担（长期无人用可考虑停订）
- **公司兜底比例** `company_bear_pct`（0–100，默认 0）：默认全部由使用者分摊（只有 1 个人用时他全额承担 50），公司若要承担一部分可设比例；「1 人用却全由他扛 50」的顾虑由这个旋钮调节
- **互斥**：包月模式下按量单价不再计费（防双重计费），仅用于报表「按量模拟价」对比列，方便财务看包月 vs 按量是省是超
- 报表增加「包月上游分摊明细」提示条：月费、总有效调用、单次分摊额、运营分摊、公司承担、按量模拟一目了然

单价在页内「设置单价」弹窗配置（存 `settings.billing_rates`），按上游动态生成输入项：每个上游可选「按量计价 / 包月分摊」，包月分摊填「包月费(元/月)」与可选的「公司兜底%」；`default_point_price` 是未配置任何单价的上游的自建分单价（领星免费自建 → 只算自建分的口径）。

**日志保留注意**：报表数据源就是 call_logs，「清理日志」会永久影响未导出月份的对账完整性（清理接口响应带 `billing_warning` 提示）。做财务分摊的部署建议日志保留 ≥ 13 个月，或每月导出 CSV 存档。

## 变更感知（tools_hash 契约）

网关在 `initialize._meta`、`tools/list._meta`、`_gateway_info` 三处输出**同一个** `tools_hash`（SHA-256 前 16 位）。计算口径**只覆盖客户端可见字段**：`(upstream, tool_id, description, tool_type, input_schema)` + enabled 过滤——不含 `updated_at`（sync 反复 touch 它不会翻 hash）。因此 **hash 变 = 客户端可见定义确实变了**，应重拉 `tools/list`；hash 不变则缓存可继续用。

两条变更感知路径：

| 路径 | 前提 | 机制 |
|------|------|------|
| **推送** | 客户端 initialize 建立 session 并开着 GET SSE 流 | 定期同步 / 手动同步 / 启停导致 hash 变化时，网关向全部存活 session 推 `notifications/tools/list_changed`（通知不带数据，客户端收到后重拉自己的 tools/list） |
| **轮询** | 无（无 session 也能用） | 定期调 `_gateway_info`（轻量）比对 `tools_hash`，变了再拉全量 `tools/list` |

> 注意：上游工具变化要等一次 sync 才进入 hash（`PERIODIC_SYNC_INTERVAL_MS`，生产建议设 `600000`）。推送只达有 session 的客户端；不支持 session 的客户端退回轮询 hash，成本极低。

## 运营接入（Trae / 其他 MCP 客户端）

```json
{
  "mcpServers": {
    "lingxing-gateway": {
      "type": "streamableHttp",
      "url": "http://<NAS-IP>:8080/mcp",
      "headers": { "Authorization": "Bearer <网关下发的 Key>" }
    }
  }
}
```

也支持 `X-Mcp-Key` 头传 Key。未授权请求返回 401。

## 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PORT` | `8080` | 监听端口 |
| `DATA_DIR` | `/app/data` | SQLite 数据目录（务必挂载持久化） |
| `ADMIN_USERNAME` | `admin` | 初始管理员 |
| `ADMIN_PASSWORD` | `admin123` | 初始密码（仅首次生效，之后网页改密） |
| `LINGXING_MCP_URL` | 领星官方地址 | 上游地址（仅首次生效） |
| `LINGXING_MCP_KEY` | 空 | 领星 X-Mcp-Key（仅首次生效） |
| `LX_COOKIE_SUFFIX` | 端口号 | 管理后台 session cookie 后缀，同域名多实例**必须设不同值**（如 `prod1` / `gray`），否则互相踢下线 |
| `TRUST_PROXY` | 空 | 反代 TLS 终止场景设 `1`（或代理 IP/子网逗号分隔列表）启用 trust proxy，HTTPS 请求下管理后台 Cookie 自动带 Secure；默认关闭，局域网 HTTP 直连部署不受影响 |
| `PERIODIC_SYNC_INTERVAL_MS` | `0`（关闭） | 定期全量同步上游工具定义 + hash 对比；设为 `600000` 即每 10 分钟同步一次 |
| `GW_DIAG` | 空（关闭） | 设为 `1` 时打印 `[gw-diag]` 上游原始响应结构诊断日志（含响应长度/SSE 头部/响应字段摘要）；默认关闭避免热路径额外解析与日志放大 |

> 以上环境变量中，`LX_COOKIE_SUFFIX` / `PERIODIC_SYNC_INTERVAL_MS` / `TRUST_PROXY` 每次启动时读取（运行时可改）；其余几个仅首次启动写入数据库，之后以 Web 后台配置为准。

## 从源码构建

```bash
npm ci
npm run build
npm start
```

镜像为多阶段构建（builder `node:22-bookworm` / runtime `node:22-bookworm-slim`，x86 与 ARM 均可运行）。

## CI 发布

`.github/workflows/docker.yml` 在推送到 `main` 或打 `v*` 标签时自动构建并推送镜像：

- `ghcr.io/linkoostar/lxmcpgl:latest`（main 分支）
- `ghcr.io/linkoostar/lxmcpgl:1.x.y`（对应 tag）
- 平台：`linux/amd64` + `linux/arm64`

> 首次发布后，ghcr 包默认 **private**：到 GitHub 仓库 → Packages → 该包 → Package settings → 改为 Public（或拉取方 `docker login ghcr.io`）。

## 生产部署安全 Checklist

| # | 项 | 严重度 | 说明 |
|---|------|--------|------|
| 1 | 改 admin 密码 | 🔴 必改 | docker-compose 默认 `admin123` |
| 2 | HTTPS 反代 | 🔴 必加 | Bearer key 明文传输；反代终止 TLS 时设 `TRUST_PROXY=1`，管理后台 Cookie 才会带 Secure |
| 3 | 数据目录权限 | 🔴 必锁 | `chmod 600 ./data/*.db`；明文 SQLite 含所有上游 Key + 下游 Key 哈希 |
| 4 | ghcr.io 换本地 build | 🟡 建议 | 别用 `pull_policy: always` + `:latest`，改成本地 `docker build` 固定 tag |
| 5 | LX_COOKIE_SUFFIX | 🟡 多实例必须 | 同域名多实例**必须设不同值**，否则 session 互相踢下线 |
| 6 | PERIODIC_SYNC_INTERVAL_MS | 🟡 建议 | 设 `600000`（10 分钟）定期同步上游工具定义 |
| 7 | 上游 api_key | 🟡 注意 | URL query 认证的上游（如 SIF）api_key 字段留空，否则自动加 Authorization header 可能触发 401 |
| 8 | 备份加密 | 🟢 建议 | SQLite 数据目录定期备份 + 加密存储 |
| 9 | /health /version 暴露 | 🟢 可选 | 如需隐藏，加 Bearer Key 校验或只绑内部端口 |

## 路线图

- [x] **阶段 1**：中转 + Web 管理
- [x] **阶段 2**：多运营用户（独立 Key / 停用 / 重置 / 限流）、工具白名单、店铺级权限（四值域桥接 + fail-closed）、write 类管控、工具批量启停、上游 Schema 过期（code 102）自动刷新重试
- [x] **阶段 3**：多上游聚合（`lingxing-meta` / `flat-mcp` adapter 路由）、调用日志入库 + 筛选 + CSV 导出、Credits 追溯、双层响应内层业务错误检测、西柚 HTTP 风格 `status≥400 + error:true` 检测、定期同步 + canonicalize hash 对比
- [x] **阶段 4（v1.2.0）**：透传原则收尾（删掉响应数据语义标记、删掉本地 enum 校验、删掉 _upstream* 冗余字段）、schema 最小化 + description 截断 token 优化、block_write 默认禁 + 手动例外、管理员 Key masked、URL query 认证自动识别
- [x] **阶段 5（v1.3.0）**：网关自建消耗分 + 调用统计图表（双分展示 + 趋势 + Top 对比）
- [x] **阶段 6（v1.4.0）**：店铺可见性隔离（bypass 工具返回体也按 user_shops 裁剪，0 行回退 + warn）、网关注入式元工具 `_tool_search` / `_gateway_info`、`extractEmbeddedJson` 从纯文本错误挖出 `upstream_code/trace_id` 准确透传、code=102 自动刷新重试 + 缺 required 参数补注（只报 100% 可信的缺参，类型错不报防误导）、stripMarkdownFence 过滤、descPrefix 极简、版本号单一来源（package.json）
- [x] **阶段 7（v1.5.0–v1.6.1）**：MCP 标准能力——session 模式（混合路由，无 session 向后兼容）+ `list_changed` SSE 推送 + `cancelled` 取消透传（in-flight 注册表 + AbortSignal 透传上游 fetch）；tools_hash 契约（三处一致 + 纯暴露内容口径）；同步业务错误显式透出（领星 help 返回 code≠1 不再静默成 0/0）；工具列表启用状态筛选 + 批量操作筛选防护；annotations 语义修正（NocoDB callTool/exportCsv → `readOnlyHint:false + destructiveHint:true`）
- [x] **阶段 7.5（v1.7.0）**：店铺权限模型重做——调用校验改为「工具 schema 声明 + 请求携带」（递归扫描 input_schema 判定声明字段，防给全局工具塞 sid 绕过）、无店铺参数的全局工具对受限运营默认拒绝（例外清单 `global_safe`）、缺店铺参数返回真错误（`isError:true`，日志记拒绝）、session 身份每请求从 DB 刷新 + 数量上限（全局 200 / 单身份 10，空闲 4h）、`all_tools` 不再绕过 block_write + 白名单 id 口径统一（上游 tool_id）、同步改先拉取后单事务写入（请求读不到半同步状态）、内置工具 `_tool_schema`（agent 报参数错时自查完整入参说明）、Chart.js 本地化 + SRI、管理员 Key 恒定时间比较、Cookie Secure 条件化（`TRUST_PROXY`）、写动词表合并 + 驼峰漏判修复、stripMarkdownFence 不再重序列化（大整数精度）、嵌入式 JSON 提取仅限错误场景、店铺目录工具不再回退展示全部店铺
- [ ] **阶段 8**：write 操作审批（评估后不做）、告警（轻量 Webhook，待做）
- [x] **阶段 8.5（v1.8.0）**：运营费用分摊与月度对账看板——上游单价配置（防双重计费回退规则）、北京时间自然月聚合（运营 × 上游对账表 + 金额柱图）、财务 CSV 导出（UTF-8 BOM + CRLF + 总计行）、日志清理入口分摊影响提示；纯聚合层，不动 MCP 核心链路与表结构
- [x] **阶段 8.6（v1.8.0 加固）**：code=102 自愈边界修正（缺必填短路、仅未知字段先刷新再判、warn/通过走刷新重试、仅错误响应触发、gateway_hint 字段级问题与刷新/重试状态）、HTTP 非 2xx 业务错误归一与 session 自动重连、店铺裁剪补漏（围栏先剥、多 ID 字段/对象/映射、非 JSON warn）、工具白名单 `(upstream, tool_id)` 复合键 + 旧库迁移 + UI `tool_keys`、新建账号店铺 fail-closed、tools/list 与调用重名解析同口径、`_tool_search` total/空前缀修正、flat-mcp 成功码按 adapter 区分、同步统一 single-flight 锁、多上游同步回填 shop_scope_suggest、102 刷新走 `upsertTool`、`block_write` 默认种子 1、`GW_DIAG` 诊断日志开关与 schema 缓存/减少重复解析
- [x] **阶段 8.7（v1.9.0）**：费用分摊包月固费模式——上游 `mode: metered|monthly` 互斥切换；包月 = 月费 × (1 − 公司兜底%) × 个人有效调用/总有效调用（成功且非空壳口径，向下取整到分，舍入差+兜底+无人使用 → 公司承担）；报表/CSV 增加计费模式、单次分摊、按量模拟对照、公司承担汇总与包月上游明细条；前端可视化升级（按人 × 上游堆叠柱 + 公司承担柱、实际 vs 按量模拟对比柱图 + 包月月费虚线、包月卡片分摊进度条与节省/超支/无人使用判断、KPI 差额卡、表格计费徽标/占比条/公司承担行）；纯聚合层，不动 MCP 链路与表结构
- [x] **阶段 8.8（v1.10.0）**：调用统计页可视化升级——`/call-logs/stats` 补 `upstream_stats.success/failed`、`failed_tools`（失败次数 Top5）、`error_top`（错误消息前缀 Top5）、`top_callers` 全员（上限 50）+ `avg_ms`；页面新增「上游健康度表」（调用量 / 成功率条 / 平均耗时条，≥3s 标红，点击行按上游筛选）、「失败诊断」（失败最多的工具 + 高频错误，点击下钻失败记录）、「调用者分布」（全员横条排行，条内按上游堆叠，点击按人筛选）；趋势图改「成功/失败堆叠柱 + 成功率折线」，Top 工具图按上游着色 + 失败红色堆叠并支持 调用次数 / Gateway Points / Credits 指标切换；空 upstream 显示为「内置/未归属」；纯聚合查询 + 前端展示，不动调用链路与表结构
- ~~响应数据语义标记~~（is_placeholder_row / _formulas / 本地 enum 校验等）— **已关闭**，不符合网关设计原则
