# jenkins-mcp 设计说明书

| 项 | 内容 |
|:---|:---|
| 文档版本 | v0.2（设计评审稿，未开始编码） |
| 状态 | 0.1.0 已发布；main 为 0.1.1 未发布：25 个工具，96 测试通过；2.387.1 写侧待权限 |
| 日期 | 2026-12-09 |
| 目标仓库 | `git.example.com/team/jenkins-mcp` |
| 架构参考 | `workspace/mcp-servers/exchange-owa-mcp`（分层、双传输、配置、错误模型） |
| 目标环境 | 开发 `https://jenkins.example.com`（2.479.1）；测试 `https://jenkins-test.example.com`（2.387.1） |
| 本轮范围 | 只做设计：接口差异分析、工具契约、多环境模型、兼容策略、里程碑；**不写业务代码** |
| 本轮确认 | 包名 `@fzdz/jenkins-mcp`；开发环境实测完成 V1–V7/V10（见 `compat.md` §9） |

---

## 1. 背景与问题

团队把 CI/CD 放在两套相互隔离的 Jenkins 上：开发环境 `jenkins.example.com`（2.479.1）与
测试环境 `jenkins-test.example.com`（2.387.1）。日常"看构建、追日志、重跑、传参"全部依赖网页点击，
Agent（Claude Code / DSH / 自研）没有稳定入口。已有若干开源 `jenkins-mcp`，但都不解决我们的真实约束：

| 现状痛点 | 具体表现 | 影响 |
|:---|:---|:---|
| 双环境割裂 | 两套域名两套账号，网页标签页经常点错环境 | 误在测试环境重跑、误停开发环境构建 |
| 版本跨度大 | 2.387.1（2023-01 LTS，2023-05 EOL）与 2.479.1（2024-09 LTS，2025-02 EOL） | 插件集合、CSRF 行为、日志尾行处理不同，通用实现易踩坑 |
| 日志巨大 | 单次构建控制台几 MB 到几十 MB | 一次性塞进 LLM 会直接爆上下文 |
| 参数记不住 | 触发要填分支、镜像 Tag、部署目标 | 反复回网页抄参数，易错填 |
| 无审计 | 谁在什么时候触发了什么 | 问题回溯只能翻 Jenkins 自己的记录 |
| 现成方案不匹配 | 多为单环境、无版本探测、无写操作护栏 | 直接拿来用要么不够，要么太危险 |

**核心命题**：把 Jenkins 的 REST API 收敛成一组**契约稳定、按环境隔离、按风险分级**的 MCP 工具；
既能 `npx` 本地起，也能内网 HTTP 常驻给团队共用；在 2.387.1 / 2.479.1 / 2.58x+ 上都能工作。

---

## 2. 目标与非目标

### 2.1 目标

| 编号 | 目标 | 验收口径 |
|:---|:---|:---|
| G1 | 双启动方式 | `npm i -g` 后 `jenkins-mcp` 可直接运行；`npx` 可免安装运行（包名见 D14） |
| G2 | 双协议 | stdio 与 Streamable HTTP 均可工作；HTTP 提供 `/mcp` 与 `/healthz` |
| G3 | 多环境 | 一份配置声明 N 套 Jenkins（独立地址/凭证/超时/写策略）；工具级可选 `environment`；未指定时用默认环境；未知环境报错并回列可选值 |
| G4 | 场景覆盖 | 项目列表、任务列表、任务详情、任务参数、任务环境变量、构建记录、构建日志、触发构建、停止构建；扩展：阶段、测试报告、产物、队列、节点、插件 |
| G5 | 版本兼容 | 2.387.1 / 2.479.1 / 2.58x（当前 LTS 2.580.3）/ 2.59x（weekly 2.593）可用；缺失能力**降级而非报错** |
| G6 | 安全 | 只读模式；环境级写策略；写操作二次确认令牌；凭证不进日志与响应；无 Groovy 执行面 |
| G7 | 工程化 | TypeScript strict、单测 + 契约测试（双版本夹具）+ 传输测试、CI、npm 发布、MCP Registry 元数据 |

### 2.2 非目标

| 编号 | 非目标 | 说明 |
|:---|:---|:---|
| N1 | 不做任务配置写入 | 不创建/修改/删除 job XML（v1）；v2 再评估，且必须先解决"REST 创建的任务不进默认视图"（见 `compat.md` §7.3） |
| N2 | 不做 Groovy 脚本执行 | 不碰 `/scriptText`、`/script`。这是 RCE 面，MCP 暴露它等于把 Jenkins 控制器交给模型 |
| N3 | 不做网页抓取 / Blue Ocean | 只走官方 JSON REST API |
| N4 | 不做凭证与权限管理 | 不读 `credentials.xml`、不改授权策略 |
| N5 | 不做长轮询等待构建完成 | 单次工具调用 ≤ 60s；"等构建结束"由 Agent 多次调用 `jenkins_get_build` 完成 |
| N6 | 不做插件安装、重启、配置热改 | 管理员动作一律交给人工 |
| N7 | 不做多租户账号体系 | HTTP 模式用静态 Bearer + 可选请求级凭证透传，不实现 OAuth 授权服务器 |

---

## 3. 竞品分析与借鉴

2026-12 在 npm / GitHub 上检索到的活跃实现（按与我们的贴合度排序）：

| 实现 | 形态 | 关键做法 | 不足（对我们的意义） |
|:---|:---|:---|:---|
| `mcpland/jenkins-mcp`（npm `jenkins-mcp` 0.2.1） | TS，23 工具，stdio/sse/streamable-http | `--read-only`；HTTP 头 `x-jenkins-*` 请求级凭证；日志分 tail/chunk/search/failure-excerpt 并设字节上限；自动 crumb | 单环境；无版本探测；无环境级策略；SSE 已属淘汰传输 |
| `kud/mcp-jenkins` | TS，39 工具 | 多实例（逗号分隔 env）；Bearer/Basic 双认证；pipeline 阶段、测试、产物全覆盖 | 多实例是"扁平 URL 列表"，无命名环境与默认值；工具名前缀 `jenkins_` 值得沿用 |
| `rangertaha/jenkins-mcp` | Go 单二进制 | toolset 分组（jobs/builds/queue/nodes/views/plugins）；手写端点而非动态发现 | 二进制分发不符合 `npx` 要求；无环境概念 |
| `saurprince/jenkins-mcp-server` | TS | `read-only / standard / admin` 三档模式 | 无多环境；无兼容探测 |
| Jenkins 官方 `mcp-server` 插件 | Java，跑在控制器内 | 原生权限、`createPipeline` 等写能力 | 需要在每套 Jenkins 装插件；2.387.1 装不上新版插件；不解决跨环境 |
| `xhuaustc/jenkins-mcp` | Python | YAML 多服务器 + "场景"映射 | 依赖 Python 运行时，`npx` 体验差 |

**我们采用**：`jenkins_` 前缀（kud）、toolset/mode 门控（rangertaha + saurprince）、日志三模式与字节上限
（mcpland）、请求级凭证头（mcpland）、多环境命名 + 默认环境（本项目）。

**我们补齐**（竞品普遍缺失，且是我们环境的硬需求）：

1. **版本探测 + 能力探测**：读 `X-Jenkins` 定档，按需探测 `wfapi` / `injectedEnvVars` / `testReport` /
   `pluginManager` 是否存在，缺失就降级返回 `supported:false`，而不是抛 404。
2. **环境级写策略**：`allowTrigger` / `requireConfirm` / `strictOwnBuilds` 可逐环境配置，测试环境可强制二次确认。
3. **触发前参数校验 + dryRun**：先取参数定义，缺参直接列清单返回；不臆造默认值。
4. **构建日志不进上下文**：默认 tail 窗口 + 硬上限 + 服务端检索，返回 `nextStart` 而不是全量。

---

## 4. 关键决策

### D1 运行时：TypeScript + Node ≥ 22.15，HTTP 用 undici

- **结论**：ESM、`engines.node >= 22.15.0`（与 `exchange-owa-mcp` 对齐，便于共用 CI 与发布流程）。
- **HTTP 客户端用 `undici` 而非全局 `fetch`**：需要连接池、`ProxyAgent`（内网/反代场景）、`Agent` 级
  `ca` / `rejectUnauthorized`（自签证书）、以及可中断的流（日志 tail 只读头部就断开）。
- **依赖面**：`@modelcontextprotocol/server` + `/node` + `/express`（v2 稳定线）、`zod`、`undici`、
  `fast-xml-parser`（解析 `config.xml` 取环境变量，体积小、无 CVE 包袱）。不引入 Jenkins SDK——
  Jenkins 没有官方 JS SDK，社区封装普遍停留在 2019 年前的 API 认知。

### D2 MCP SDK：v2 稳定线，stdio + 无状态 Streamable HTTP

- **结论**：`@modelcontextprotocol/server@^2.4`，`serveStdio` + `createMcpHandler` + `toNodeHandler`。
- **理由**：与参考项目一致；2026-07-28 规范已把 Streamable HTTP 收敛为 POST-only，Jenkins 工具全是
  请求-响应型，无状态实现最简单也最稳。
- **代价**：不支持 2024-11-05 的纯 SSE 客户端；README 说明。

### D3 多环境是"一等模型"，不是"多实例 URL 列表"

- **结论**：环境有两个来源，**环境变量为主、配置文件可选**，同名环境按字段合并（环境变量优先）：
  - **默认环境（名 `default`）**：`JENKINS_MCP_BASE_URL` + `JENKINS_MCP_USER` + `JENKINS_MCP_API_TOKEN`
  - **自定义环境 `{ENV}`**：`JENKINS_MCP_{ENV}_BASE_URL` + `_USER` + `_API_TOKEN`
    （如 `JENKINS_MCP_TEST_BASE_URL` → 环境 `test`，`JENKINS_MCP_STAGE_BASE_URL` → 环境 `stage`）
  - 只有 `*_BASE_URL` 参与环境发现，`_MODE` / `_LOG_LEVEL` 等不会被误判成环境
  - 配置文件只用来补 `label` / `aliases` / 细粒度策略，**不是启动前提**
- **选择方式**（优先级从高到低）：
  1. 工具参数 `environment`
  2. HTTP 请求头 `x-jenkins-env`（仅当开启请求级凭证）
  3. `JENKINS_MCP_DEFAULT_ENV`，否则配置文件的 `defaultEnvironment`，再否则 `default`（若存在）
  4. 只有一个环境时自动用它
  5. 否则 `ENV_REQUIRED`，错误信息里列出全部可选环境名
- **别名**：`aliases: ["dev", "开发", "development"]` 参与解析，命中即用；不区分大小写。
- **隔离**：每个环境一个 `JenkinsClient` 实例（连接池、并发闸门、crumb 缓存、能力缓存互不共享）。
- **理由**：逗号分隔 URL 的方案（kud）无法表达"测试环境必须二次确认""测试环境只读"这类策略；
  而纯配置文件方案在 K8s/CI 里又要多挂一个 Secret。环境变量命名约定同时满足 12-factor 与
  "零配置文件跑多环境"。完整规则见 [`configuration.md`](./configuration.md) §2。

### D4 认证：API Token 为主，密码 + crumb + 会话为兼容路径

| 模式 | 配置 | 上游请求 | 说明 |
|:---|:---|:---|:---|
| `apiToken`（默认） | `username` + `token`（env 引用） | `Authorization: Basic base64(user:token)` | 自 2.96/2.107 起 **API Token 不需要 crumb**，两条目标环境都满足 |
| `password` | `username` + `password` | Basic + `GET /crumbIssuer/api/json` 取 crumb 与会话 Cookie，POST 带 `Jenkins-Crumb` | 2.176.2+ crumb 与会话绑定，必须保持 `JSESSIONID` |
| `bearer` | `token` | `Authorization: Bearer <token>` | 适配前置网关/反向代理鉴权 |
| `none` | — | 无 | 仅匿名可读的实例 |

- **默认 `crumb: "auto"`**：`apiToken` 模式不发 crumb；若 POST 收到 403 且响应体含 `No valid crumb`，
  自动降级为"取 crumb + 会话 Cookie 重试一次"，并记住该环境需要 crumb。
- **403 与 401 区分**：401 → `AUTH_FAILED`（凭证错）；403 → `FORBIDDEN`（无权限）或 `CSRF_FAILED`（有 crumb 特征）。
- **实测证据**：开发环境用错误口令请求 `/crumbIssuer/api/json` 返回 `401`（说明为 HTTP Basic 认证面），
  匿名访问 `/api/json` 返回 `403`；测试环境匿名访问返回 `403` 且重定向 `/login`。两者都可被 Basic 覆盖。

### D5 版本兼容：定档 + 能力探测 + 降级

- **定档**：任意响应读 `X-Jenkins`（无需权限，两套环境均已实测返回 `2.479.1` / `2.387.1`），
  解析为 `major.minor`，映射到 `profile`：
  - `legacy` < 2.400（2.387.1 归此类）
  - `mid` 2.400 – 2.499（2.479.1 归此类）
  - `modern` ≥ 2.500（2.580.3 / 2.593 归此类）
- `profile` 只影响三件事：crumb 策略、日志尾行补齐、`_class` 缺失时的类型推断。**其余端点三档一致**。
- **能力探测**（懒探测 + 10 分钟缓存）：`whoAmI`、`crumbIssuer`、`wfapi`、`injectedEnvVars`、
  `testReport`、`pluginManager`。探测失败的调用返回 `supported:false` + 原因 + 建议，不抛异常。
- 详细差异与证据见 [`compat.md`](./compat.md)。

### D6 工具模型：25 个工具，三档模式 × 七个 toolset

| 模式 | 可见工具数 | 含义 |
|:---|:---:|:---|
| `read-only` | 18 | 只读；不注册任何写工具（不是运行时拒绝，模型根本看不到） |
| `standard`（默认） | 21 | 读 + 触发/停止/取消 |
| `full` | 24 | 再加插件清单与系统信息（需 Overall/Administer） |

| toolset | 工具数 | 默认启用 |
|:---|:---:|:---|
| `discovery` | 2 | ✅ |
| `jobs` | 6 | ✅ |
| `builds` | 7 | ✅ |
| `artifacts` | 2 | ✅ |
| `queue` | 2 | ✅ |
| `nodes` | 2 | ❌ |
| `admin` | 3 | ❌（且仅 `full`；需要扩展读或管理员权限） |

> 上表三档计数（18/21/24）按**全部 6 组**统计；默认 5 组（不含 `nodes`/`admin`）下为 **16/19/19**。

### D7 "项目"与"任务"的语义映射

Jenkins 内部把 job 也叫 project，容易和业务语义混淆。本设计显式区分：

| 业务词 | Jenkins 实体 | 工具 | 返回要点 |
|:---|:---|:---|:---|
| 项目 | 视图（View）/ 文件夹（Folder）/ 顶层分组 | `jenkins_list_projects` | `kind: view/folder/root`、`path`、`jobCount` |
| 任务 | `hudson.model.Job` 子类（FreeStyle / Pipeline / MultiBranch / Matrix / Folder） | `jenkins_list_jobs`、`jenkins_search_jobs` | `fullName`、`type`、`color`、`lastBuild` |
| 任务详情 | 单个 job 的元数据 | `jenkins_get_job` | 参数、健康度、SCM、触发器、最近构建 |

**任务标识**统一用 `fullName`（`a/b/c`），服务端转成 URL 路径 `/job/a/job/b/job/c`；
每段 `encodeURIComponent`，拒绝 `..`、绝对路径与空段。同时接受 `job/a/job/b` 这种 URL 片段形态。

### D8 构建日志：默认只给尾巴，检索在服务端做

- 三种模式：`tail`（默认，末尾窗口）/ `range`（指定 `start` + `maxBytes`）/ `search`（关键词或正则，
  返回命中行 ± 上下文 + 位置）。
- **游标语义（已实测校正，见 `api-mapping.md` C2）**：`X-Text-Size` 是**原始日志的写入偏移**，
  既不是可见文本长度，也不是字节数。实测 sample-pipeline #15：`X-Text-Size = 28157`，而渲染后的可见文本只有
  16310 字符 —— 差额是 Timestamper 之类插件写入的 console notes（`\x1b[8mha:...\x1b[0m`），
  `progressiveText` 会原样返回，`consoleText` 会剥掉。
- **取游标**：`GET /job/x/{n}/logText/progressiveText?start=0`，读到响应头 `X-Text-Size` 后**立即取消响应体**，
  不下载正文。tail 起点 = `max(0, X-Text-Size - windowRaw)`；因为原始偏移 ≥ 可见文本，按原始预算取窗口
  再截断 `maxBytes` 字符，结果必然不超限。
- **残片处理**：从窗口中间开始可能落在一条 note 内部，需丢弃首个 `\x1b[0m` 之前的残片，否则会把 base64
  垃圾喂给模型。
- **增量**：同一端点带 `start`，响应头 `X-More-Data` 表示是否还有后续（**已结束的构建没有该头，按 false 处理**）；
  把新的 `X-Text-Size` 作为 `nextStart` 返回，绝不拿返回文本长度去算偏移。
- **检索**：`search` 模式改走 `GET /job/x/{n}/consoleText`（渲染后、无 note 噪声），按字节流扫描，
  命中即记 `{byteOffset, lineNo, text}`；`tail`/`range` 才用 `progressiveText`。
- **硬上限**：单次返回 ≤ `maxBytes`（默认 64 KiB），单次检索扫描 ≤ `maxScanBytes`（默认 64 MiB）；
  超限返回 `truncated:true` + `nextStart`，让模型自己决定继续。
- **末行补齐**：2.582 之前尾随半行可能丢失，读取到 `X-More-Data:false` 时若末块无换行结尾，补一次
  `start = cursor - 4KiB` 的读取合并去重。
- 默认 `stripAnsi: true`（AnsiColor 插件的转义序列对模型是噪声）。

### D9 触发构建：先校验、再预览、后触发

流程：

```
resolve(env, job) → 取参数定义 → 判定参数化
  ├─ 非参数化：POST /job/{x}/build
  └─ 参数化：校验参数名与必填 → POST /job/{x}/buildWithParameters (form)
       └─ dryRun=true 时到此为止，只回 wouldTrigger
→ 解析 Location: .../queue/item/{id}
→ waitForStartMs>0 时轮询 queue item 取 buildNumber
```

- **参数校验**：参数名必须在定义内（否则 `UNKNOWN_PARAM` + 合法名单）；无默认值且未提供 → `MISSING_REQUIRED_PARAMS`
  + 缺失清单；除非显式 `useDefaults: true`，不用默认值"替用户决定"。
- **端点选择**：非参数化 job 调 `buildWithParameters` 会得到 `This build is not parameterized!`；参数化 job 调
  `build` 会用默认值静默构建。两者都算事故，所以必须先判定。
- **确认令牌**：环境配 `requireConfirm: true` 时，首次调用**不触发**，返回 `confirmation_required` +
  `preview`（环境/job/参数/将 POST 的端点）+ `confirmToken`（HMAC-SHA256(env|job|paramsHash|exp)，TTL 120s）。
  二次调用带同 token 且参数一致才执行。无状态，多副本只要 `JENKINS_MCP_CONFIRM_SECRET` 一致即可。
- **去重（可选）**：`JENKINS_MCP_TRIGGER_DEDUPE_MS > 0` 时，同 job+参数在窗口内已有排队项则直接返回既有
  `queueId`，避免 Agent 重试造成双跑；默认关闭（语义上触发就是新构建）。
- **注解**：`readOnlyHint:false`、`destructiveHint:false`、`idempotentHint:false`、`openWorldHint:false`。

### D10 停止构建：先确认在跑，再停，如实回报

- 先 `GET /job/x/{n}/api/json?tree=building,result`；`building:false` 直接返回 `BUILD_NOT_RUNNING`（不假装成功）。
- `POST /job/x/{n}/stop` → 200/302 视为已下发；随后再查一次 `building`，返回 `stopped` 与最终 `result`（可能仍为 null）。
- `strictOwnBuilds`：开启时比对构建 `CauseAction` 的 `userId` 与 `/whoAmI` 的 `name`，不匹配返回 `NOT_BUILD_OWNER`。
  共享账号（CI 机器人）场景下默认关闭。

### D11 错误模型：领域错误码 + `isError`

统一返回 `{ code, message, hint, retryable, environment, httpStatus? }`，并在 `isError:true` 的文本里给一句中文人话。

| 错误码 | 触发 | 可重试 |
|:---|:---|:---|
| `CONFIG_ERROR` | 配置缺失/非法 | 否 |
| `ENV_NOT_FOUND` / `ENV_REQUIRED` | 环境名未知 / 多环境未指定 | 否 |
| `AUTH_FAILED` | 401 | 否 |
| `FORBIDDEN` | 403 且非 crumb | 否 |
| `CSRF_FAILED` | 403 含 crumb 特征且重试后仍失败 | 否 |
| `NOT_FOUND` / `JOB_NOT_FOUND` / `BUILD_NOT_FOUND` | 404 | 否 |
| `NOT_PARAMETERIZED` | 对无参 job 调参数端点 | 否 |
| `UNKNOWN_PARAM` / `MISSING_REQUIRED_PARAMS` | 参数校验失败 | 否 |
| `POLICY_DENIED` | 环境策略禁止（只读/禁触发） | 否 |
| `CAPABILITY_UNSUPPORTED` | 插件缺失导致能力不可用 | 否 |
| `BUILD_NOT_RUNNING` | 停止一个已结束的构建 | 否 |
| `QUEUE_TIMEOUT` | 等待入队超时 | 是 |
| `RATE_LIMITED` | 429 | 是 |
| `TIMEOUT` / `UPSTREAM_ERROR` | 网络超时 / 5xx | 是 |
| `TLS_ERROR` | 证书校验失败 | 否（给出 `caFile` 建议） |

### D12 重试、超时、并发

- **GET**：网络错误与 502/503/504 最多重试 2 次（300ms、900ms + 抖动）；401/403/404 不重试。
- **POST**：默认不重试。仅在请求尚未发出（`ECONNREFUSED`/DNS 失败）时重试 1 次。
- **超时**：连接 5s，普通请求 30s，日志扫描 60s，可逐环境覆盖。
- **并发**：每环境信号量默认 4，全局 8；日志扫描按 2 个槽计（避免大日志把别的调用饿死）。

### D13 输出规范

- `structuredContent` 严格按 zod schema；`content` 附一段中文摘要（前 3 行内给出结论，如"共 12 个任务，3 个失败"）。
- 时间统一 ISO-8601 带时区（`Asia/Shanghai`），同时给 `durationMs` / `ageMs`，避免模型算时间。
- **URL 归一化**：Jenkins 返回的 `url` 是控制器配置的根地址（实测开发环境给的是 `http://jenkins.example.com/...`，
  而我们的 `baseUrl` 是 `https://...`）。统一把返回 URL 的 scheme + host 替换成配置的 `baseUrl`，
  否则模型会给出打不开的 http 链接。
- 列表统一 `{ items, total, hasMore, nextOffset }`；Jenkins 无游标，用 `offset/limit` 在服务端切片。
- 所有响应带 `environment` 与 `jenkinsVersion`，避免模型把两个环境的结果混着说。

### D14 分发与命名：`@fzdz/jenkins-mcp`，`bin` 为 `jenkins-mcp`

事实（2026-12-09 查询）：

| 名称 | 状态 |
|:---|:---|
| `jenkins-mcp` | **已占用**（0.2.1，mcpland，2026-03 最后更新） |
| `jenkins-mcp-server` | 已占用（1.0.3） |
| `mcp-jenkins` | 已占用（1.0.6） |

因此"`npx jenkins-mcp` 直接跑我们自己的服务"在公共 npm 上**做不到**。

**已确认（2026-12-09）**：包名 `@fzdz/jenkins-mcp`，`bin` 名 `jenkins-mcp`。

| 场景 | 命令 |
|:---|:---|
| 免安装 | `npx -y @fzdz/jenkins-mcp@latest` |
| 全局安装 | `npm i -g @fzdz/jenkins-mcp && jenkins-mcp` |
| 内网私服 | 客户端 `.npmrc` 指向私服后，同样可使用 `npx @fzdz/jenkins-mcp` |

公共 npm 上 `@fzdz` scope 目前检索到 0 个包（`@fzdz/jenkins-mcp` 返回 `Not found`），
发布前需确认该 scope 的归属与发布权限，见 [`dependencies.md`](./dependencies.md) §7。

### D15 账号权限边界：不补 ExtendedRead，特权工具收进 `admin`

- **结论（2026-12-09 确认）**：不为 MCP 账号补 `Job/ExtendedRead`，也不申请 `Overall/Administer`，保持最小权限。
- **实测边界**：开发环境账号 `jenkins-bot` 调 `pluginManager/api/json` → 403、`config.xml` → 403、
  `injectedEnvVars` → 404。
- **落点**：
  1. `jenkins_get_job_config` 从 `jobs` 移到 `admin`，只在 `full` 注册，**默认不注册**；
  2. `jenkins_list_plugins`、`jenkins_get_system_info` 保持 `admin`，403 时返回 `supported:false` + 原因；
  3. `jenkins_get_job_env` 默认 `sources = ["parameters","injected"]`，`jobConfig` / `system` 需显式请求，
     且预期失败时如实降级。
- **模式计数**：`read-only` 18 / `standard` 21 / `full` 24。
- **代价**：拿不到"任务配置里的环境变量"和插件清单。这两项恰好都需要扩展读/管理员权限，
  属于"账户策略"而非"工具缺陷"，文档里写清楚比硬补权限更安全。
- **将来要开**：只需给账号补权限并在配置里开启 `full` + `admin` toolset，**不改代码**。

---

## 5. 系统架构

### 5.1 分层

```
┌──────────────────────────── MCP Clients ────────────────────────────┐
│ Claude Code / Claude Desktop / DSH / VS Code / 自研 Agent            │
└─────────┬──────────────────────────────────────────┬────────────────┘
          │ stdio                                    │ Streamable HTTP
┌─────────▼──────────────────────────────────────────▼────────────────┐
│ transports/   stdio · http(POST /mcp, GET /healthz)                  │
│               Bearer 鉴权 · Host/Origin 校验 · CORS · 优雅关闭        │
├──────────────────────────────────────────────────────────────────────┤
│ server.ts     createMcpServer(ctx)：instructions + 按 mode/toolset 注册│
├──────────────────────────────────────────────────────────────────────┤
│ tools/        25 个工具：zod 入参 → 环境解析 → service → 结构化返回   │
├──────────────────────────────────────────────────────────────────────┤
│ services/     EnvironmentResolver · JobService · BuildService        │
│               LogService · QueueService · NodeService · PolicyService │
├──────────────────────────────────────────────────────────────────────┤
│ jenkins/      JenkinsClient（每环境一个）                             │
│               http(undici) · auth · crumb · paths · tree · errors     │
│               capabilities(探测) · compat(profile)                   │
├──────────────────────────────────────────────────────────────────────┤
│ infra/        config · logger · cache · semaphore · retry · confirm   │
└──────────────────────────────────────────────────────────────────────┘
                    │ HTTPS + Basic
                    ▼
   Jenkins dev 2.479.1 / test 2.387.1 / (2.58x 主流版本)
```

依赖方向严格单向：`tools → services → jenkins`；`infra` 被各层使用；`transports` 只依赖 `server.ts`。

### 5.2 模块职责

| 模块 | 职责 | 不做什么 |
|:---|:---|:---|
| `index.ts` | bin 入口：加载配置、装配、按 `--transport` 分发、信号处理 | 无业务逻辑 |
| `cli.ts` | 参数解析、帮助、`--dry-run` / `--print-tools` | 不连 Jenkins |
| `config/` | CLI/env/文件三源合并、zod 校验、凭证解析（`tokenEnv`/`tokenFile`） | 不持有连接 |
| `transports/` | 协议适配、HTTP 中间件、健康检查、请求上下文（请求级凭证） | 不懂 Jenkins |
| `tools/` | 入参 schema、调用 service、结果整形 | 不拼 URL |
| `services/` | 用例编排：环境解析、策略判断、分页切片、降级决策 | 不处理 HTTP |
| `jenkins/` | 端点构造、认证、crumb、错误映射、能力探测、日志分块 | 不关心 MCP |
| `infra/` | 日志、脱敏、缓存、信号量、重试、确认令牌 | — |

### 5.3 关键时序

**(a) 触发构建（`requireConfirm` 环境）**

```
Client → tools/call jenkins_trigger_build{environment:"test", job:"app/deploy", params:{BRANCH:"main"}}
  → EnvironmentResolver: 命中 test → PolicyService: allowTrigger=true, requireConfirm=true
  → JenkinsClient(test).getJobParameters()  ← GET /job/app/job/deploy/api/json?tree=property[...]
  → 校验 BRANCH 存在 → 首次无 confirmToken → 返回 { confirmation_required, preview, confirmToken }
Client → 同参数 + confirmToken → 校验 HMAC 与一致性 → POST buildWithParameters
  → 202 + Location: /queue/item/4711/ → 返回 { queued:true, queueId:4711, queueUrl }
```

**(b) 读构建日志尾部**

```
jenkins_get_build_log{environment:"dev", job:"svc/build", buildNumber:321, mode:"tail"}
  → GET /job/svc/job/build/321/logText/progressiveText?start=0 → 读头 X-Text-Size=18342112 → 取消响应体
  → start = 18342112 - 65536 → GET ...?start=18276576 → 读 64 KiB
  → stripAnsi → 返回 { content, totalBytes:18342112, nextStart:18342112, hasMore:false, truncated:true }
```

**(c) 版本与能力探测**

```
首次调用任一工具 → JenkinsClient.getVersion() ← 响应头 X-Jenkins → "2.387.1" → profile=legacy
  → capabilities.wfapi: 懒探测 GET /job/<最近访问的 job>/wfapi/describe
      200 → supported:true；404 → supported:false（缓存 10min，按 job 维度 5min）
```

### 5.4 目录结构

```
jenkins-mcp/
├── package.json / tsconfig.json / biome.json / vitest.config.ts
├── server.json                      # MCP Registry 元数据
├── Dockerfile
├── README.md / CHANGELOG.md / LICENSE
├── .github/workflows/{ci.yml,publish.yml}
├── docs/{design.md,tools.md,compat.md,dependencies.md,configuration.md,api-mapping.md,m1-acceptance.md,m2-acceptance.md,deploy.md}
├── src/
│   ├── index.ts cli.ts server.ts app.ts instructions.ts
│   ├── config/{schema.ts,load.ts,secrets.ts,environments.ts}
│   ├── transports/{stdio.ts,http.ts,request-context.ts}
│   ├── tools/
│   │   ├── registry.ts types.ts
│   │   ├── shared/{schemas.ts,result.ts,errors.ts,format.ts}
│   │   ├── discovery/{list-environments.ts,probe-environment.ts}
│   │   ├── jobs/{list-projects.ts,list-jobs.ts,search-jobs.ts,get-job.ts,
│   │   │         get-job-parameters.ts,get-job-env.ts,get-job-config.ts}
│   │   ├── builds/{list-builds.ts,get-build.ts,get-build-log.ts,
│   │   │          get-build-stages.ts,get-build-tests.ts,trigger-build.ts,stop-build.ts}
│   │   ├── artifacts/{list-artifacts.ts,download-artifact.ts}
│   │   ├── queue/{list-queue.ts,cancel-queue-item.ts}
│   │   ├── nodes/{list-nodes.ts,get-node.ts}
│   │   └── admin/{list-plugins.ts,get-system-info.ts}
│   ├── services/{environment-resolver.ts,job-service.ts,build-service.ts,
│   │             log-service.ts,queue-service.ts,node-service.ts,policy-service.ts}
│   ├── jenkins/
│   │   ├── client.ts            # 每环境实例：连接池、并发、超时
│   │   ├── auth.ts              # basic/bearer/none + crumb + 会话 Cookie
│   │   ├── paths.ts             # fullName ↔ URL 路径、buildNumber 白名单
│   │   ├── queries.ts           # tree 拼装（受 URL 长度约束）
│   │   ├── errors.ts            # HTTP → 领域错误
│   │   ├── capabilities.ts      # 能力探测 + 缓存
│   │   ├── compat.ts            # profile 判定
│   │   └── log-scan.ts          # tail/range/search 分块与末行补齐
│   ├── infra/{logger.ts,redact.ts,cache.ts,semaphore.ts,retry.ts,confirm-token.ts,version.ts}
│   └── security/{artifact-path.ts,redact-xml.ts}
└── test/
    ├── unit/ contract/ transport/ e2e/
    └── fixtures/jenkins/{2.387.1,2.479.1,2.593.0}/*.json
```

---

## 6. 传输与进程模型

### 6.1 启动方式

| 场景 | 命令 |
|:---|:---|
| 本地客户端（推荐） | `npx -y @fzdz/jenkins-mcp@latest` |
| 全局安装 | `npm i -g @fzdz/jenkins-mcp && jenkins-mcp` |
| 指定配置 | `jenkins-mcp --config ./jenkins-mcp.config.json` |
| HTTP 常驻 | `jenkins-mcp --transport http --host 0.0.0.0 --port 8971 --auth-token-env JENKINS_MCP_HTTP_TOKEN` |
| 自检 | `jenkins-mcp --print-tools` / `--dry-run` / `--probe-env dev` |

### 6.2 stdio

- `serveStdio(factory)`，单连接，进程生命周期 = 会话生命周期。
- **stdout 只写 JSON-RPC**；所有日志走 stderr（`JENKINS_MCP_LOG_FORMAT=json|pretty`）。
- MCP 客户端会拉起进程，因此**不要在 stdio 模式做启动期网络探测**（会拖慢握手）；探测放在首次工具调用。

### 6.3 Streamable HTTP

| 项 | 值 |
|:---|:---|
| 端点 | `POST /mcp`（无状态）；`GET /healthz` |
| 鉴权 | `Authorization: Bearer <token>`；非回环监听时必须配置，否则拒绝启动 |
| Host 校验 | `--allowed-host` 白名单，默认只允许 `localhost/127.0.0.1` |
| CORS | `--cors-origin` 显式白名单，默认关闭 |
| 请求体上限 | 1 MiB（参数与 job 名足够） |
| 请求级凭证 | `--allow-request-credentials` 开启后接受 `x-jenkins-env` / `x-jenkins-url` / `x-jenkins-username` / `x-jenkins-token`，仅覆盖当次请求，**不落盘不缓存** |

### 6.4 优雅关闭

SIGINT/SIGTERM → 停止接受新请求 → 等待在途调用（≤ 10s）→ 关闭 undici 连接池 → 退出码 0。

### 6.5 客户端兼容矩阵

| 客户端 | stdio | HTTP | 备注 |
|:---|:---:|:---:|:---|
| Claude Code | ✅ | ✅ | `claude mcp add` |
| Claude Desktop | ✅ | ✅ | 配置文件 |
| DSH | ✅ | ✅ | 本仓库同族，优先验 |
| VS Code / Cursor | ✅ | ✅ | |
| 纯 SSE（2024-11-05）客户端 | ❌ | ❌ | 不支持已废弃传输 |

---

## 7. 多环境设计

> 完整的环境变量清单、解析算法与隔离机制见 [`configuration.md`](./configuration.md)，本节只讲决策。

### 7.1 配置文件（可选）

**不写配置文件也能多环境**（见 `configuration.md` §3）。配置文件只用于补 `label` / `aliases` /
细粒度策略，与环境变量**按字段合并、环境变量优先**。

路径解析顺序：`--config` > `JENKINS_MCP_CONFIG` > `./jenkins-mcp.config.json` >
`~/.config/jenkins-mcp/config.json`（Windows：`%APPDATA%\jenkins-mcp\config.json`）。

```jsonc
{
  "$schema": "./config.schema.json",
  "defaultEnvironment": "default",
  "timezone": "Asia/Shanghai",
  "tools": { "mode": "standard", "toolsets": ["discovery", "jobs", "builds", "artifacts", "queue"] },
  "environments": {
    "default": {
      "label": "开发环境",
      "aliases": ["dev", "development", "开发"],
      "baseUrl": "https://jenkins.example.com",
      "auth": { "type": "apiToken", "username": "jenkins-bot", "tokenEnv": "JENKINS_MCP_API_TOKEN" },
      "tls": { "verify": true, "caFile": null },
      "policy": {
        "allowTrigger": true,
        "allowStop": true,
        "requireConfirm": false,
        "strictOwnBuilds": false
      },
      "timeoutMs": 30000,
      "concurrency": 4,
      "compat": { "profile": "auto" }
    },
    "test": {
      "label": "测试环境",
      "aliases": ["testing", "测试"],
      "baseUrl": "https://jenkins-test.example.com",
      "auth": { "type": "apiToken", "username": "jenkins-bot", "tokenEnv": "JENKINS_MCP_TEST_API_TOKEN" },
      "policy": { "allowTrigger": true, "allowStop": true, "requireConfirm": true }
    }
  },
  "http": { "host": "127.0.0.1", "port": 8971, "path": "/mcp", "authTokenEnv": "JENKINS_MCP_HTTP_TOKEN" },
  "limits": { "maxLogBytes": 65536, "maxScanBytes": 67108864, "maxListItems": 500, "maxArtifactMb": 50 },
  "log": { "level": "info", "format": "json" }
}
```

- 凭证只出现在 `tokenEnv` / `tokenFile` 引用里；直接写明文 `token` 时启动打一条 stderr 警告。
- 提供 `config.schema.json` 供编辑器补全与 CI 校验。
- 敏感字段（token/password）在 `--dry-run` 与日志中一律 `***`。

### 7.2 环境变量

**服务面（统一 `JENKINS_MCP_` 前缀）**

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `JENKINS_MCP_CONFIG` | 空 | 配置文件路径 |
| `JENKINS_MCP_DEFAULT_ENV` | 配置值 | 默认环境 |
| `JENKINS_MCP_ENVIRONMENTS` | 全部 | 只启用部分环境（逗号分隔） |
| `JENKINS_MCP_TRANSPORT` | `stdio` | `stdio/http` |
| `JENKINS_MCP_HOST` / `PORT` / `PATH` | `127.0.0.1` / `8971` / `/mcp` | HTTP 监听 |
| `JENKINS_MCP_HTTP_TOKEN` | 空 | HTTP Bearer 令牌 |
| `JENKINS_MCP_ALLOWED_HOSTS` | 回环 | Host 白名单 |
| `JENKINS_MCP_CORS_ORIGINS` | 空 | CORS 白名单 |
| `JENKINS_MCP_ALLOW_REQUEST_CREDENTIALS` | `false` | 允许请求头传凭证 |
| `JENKINS_MCP_MODE` | `standard` | `read-only/standard/full` |
| `JENKINS_MCP_TOOLSETS` | `discovery,jobs,builds,artifacts,queue` | 工具分组 |
| `JENKINS_MCP_TIMEZONE` | `Asia/Shanghai` | 展示时区 |
| `JENKINS_MCP_TIMEOUT_MS` / `CONCURRENCY` | `30000` / `4` | 默认超时与并发（可被环境覆盖） |
| `JENKINS_MCP_CONFIRM_SECRET` | 进程随机 | 确认令牌 HMAC 密钥；多副本需一致 |
| `JENKINS_MCP_TRIGGER_DEDUPE_MS` | `0` | 触发去重窗口 |
| `JENKINS_MCP_MAX_LOG_BYTES` / `MAX_SCAN_BYTES` | `65536` / `67108864` | 日志上限 |
| `JENKINS_MCP_MAX_LIST_ITEMS` | `500` | 列表返回上限 |
| `JENKINS_MCP_MAX_ARTIFACT_MB` | `50` | 产物下载上限 |
| `JENKINS_MCP_DOWNLOAD_DIR` | `~/Downloads/jenkins-mcp` | 产物落盘目录（HTTP 默认禁用） |
| `JENKINS_MCP_ALLOWED_DOWNLOAD_DIRS` | stdio: `~`+cwd；http: 空 | 落盘白名单 |
| `JENKINS_MCP_HTTPS_PROXY` / `NO_PROXY` | 回退同名系统变量 | 代理；未绕过时使用 `ProxyAgent` |
| `JENKINS_MCP_LOG_LEVEL` / `LOG_FORMAT` | `info` / `json` | 日志 |

**环境发现（核心）**：只有 `*_BASE_URL` 参与，环境名由变量名中间段推导。

| 变量 | 说明 |
|:---|:---|
| `JENKINS_MCP_BASE_URL` / `_USER` / `_API_TOKEN` | 默认环境 `default`（`_USERNAME` / `_TOKEN` 为别名） |
| `JENKINS_MCP_{ENV}_BASE_URL` | 定义环境 `{ENV}`（小写，如 `JENKINS_MCP_TEST_BASE_URL` → `test`） |
| `JENKINS_MCP_{ENV}_USER` / `_API_TOKEN` | 该环境的用户名与 Token |
| `JENKINS_MCP_{ENV}_ALLOW_TRIGGER` / `_ALLOW_STOP` / `_REQUIRE_CONFIRM` / `_TIMEOUT_MS` / `_CONCURRENCY` / `_VERIFY_SSL` / `_CA_FILE` | 该环境的可选覆盖（不参与环境发现） |

**保留名**（不能当环境名）：`default`、`http`、`server`、`config`、`log`、`tools`、`limits`、`tls`、`proxy`、`env`。
出现 `JENKINS_MCP_HTTP_BASE_URL` 这类变量时启动直接报 `CONFIG_ERROR`。

**兼容**：`JENKINS_MCP_ACCEPT_LEGACY_ENV=true` 时，缺变量则回退读 `JENKINS_BASE_URL` / `JENKINS_USER` /
`JENKINS_API_TOKEN`（当前运行环境正好有这三个）；默认关闭。

完整规则、别名与合并策略见 [`configuration.md`](./configuration.md) §2、§6。

### 7.3 CLI 参数

| 参数 | 等价 | 说明 |
|:---|:---|:---|
| `--transport <stdio\|http>` | `JENKINS_MCP_TRANSPORT` | 传输 |
| `--host` / `--port` / `--path` | 对应 | HTTP 监听 |
| `--auth-token-env <VAR>` | `JENKINS_MCP_HTTP_TOKEN` | 避免令牌进进程列表 |
| `--config <file>` | `JENKINS_MCP_CONFIG` | 配置 |
| `--env <name>` | `JENKINS_MCP_DEFAULT_ENV` | 默认环境 |
| `--environments <list>` | `JENKINS_MCP_ENVIRONMENTS` | 启用子集 |
| `--mode <read-only\|standard\|full>` | 对应 | 模式 |
| `--toolsets <list>` | 对应 | 分组 |
| `--timeout-ms` / `--concurrency` | 对应 | 默认值 |
| `--max-log-bytes` / `--max-list-items` | 对应 | 上限 |
| `--allow-request-credentials` | 对应 | 请求级凭证 |
| `--log-level` / `--log-format` | 对应 | 日志 |
| `--dry-run` | — | 打印合并后配置（脱敏） |
| `--print-tools` | — | 打印工具清单 |
| `--probe-env <name>` | — | 连一次目标环境，输出版本/能力/身份后退出 |

### 7.4 启动校验（fail fast）

1. 扫描 `JENKINS_MCP_*_BASE_URL` 发现环境，至少一个；环境名唯一、不得命中保留名。
2. 每个环境的三件套齐全（`BASE_URL` / `USER` / `API_TOKEN`），缺哪个就报哪个变量名。
3. `baseUrl` 必须是 `http(s)`，去除尾部 `/`；禁止带 `/job` 之类的路径前缀。
4. `defaultEnvironment` 必须存在于发现结果中。
5. HTTP 非回环监听必须有 `authToken` 或 `--allow-insecure-http`。
6. `mode`/`toolsets` 枚举合法；`admin` 只有 `full` 才生效。
7. 配置文件（若有）的权限：POSIX 下 group/other 可读且含明文凭证 → 警告。

**stdio 下不做网络探测**；`--probe-env` 是显式动作。

---

## 8. 版本兼容策略

详细证据与端点矩阵见 [`compat.md`](./compat.md)，此处只给结论。

| 维度 | 2.387.1（测试） | 2.479.1（开发） | 2.58x / 2.59x（主流） |
|:---|:---|:---|:---|
| 发布 / EOL | 2023-01-17 / 2023-05-31 | 2024-09-27 / 2025-02-05 | 2.580.3（2026-11-25）/ 2.593（2026-12-01） |
| Java | 11、17 | 17、21 | **21、25**（2.555.1 起不再支持 17） |
| Web 容器 | Jetty 10.0.13（实测响应头） | Jetty 12.0.12（2.479.1 升级） | Jetty 12.1.x |
| 认证 | Basic + API Token | 同 | 同 |
| CSRF crumb | API Token 免 crumb；密码模式 crumb 绑定会话 | 同 | 2.543+ crumb 不再含客户端 IP |
| 核心 REST | 一致 | 一致 | 一致 |
| Pipeline 阶段 | 依赖 `workflow-api` | 同 | 同 |
| 环境变量注入 | 依赖 `envinject` | 同 | 同 |

**适配原则**

1. **只用跨版本稳定的核心端点**：`/api/json`、`/job/...`、`/queue/...`、`/computer/...`、`/logText/progressiveText`。
2. **插件能力一律探测**，缺失时返回 `supported:false` + 人话原因（如"该环境未安装 workflow-api 插件，无法读取阶段信息"）。
3. **不依赖 UI 表单与 HTML 结构**。
4. **不依赖 `/scriptText`**。
5. 版本差异只影响三个开关（crumb / 日志末行 / 类型推断），集中在 `compat.ts`，不散落各处。

---

## 9. 工具层

### 9.1 命名与粒度

- 全部 `jenkins_` 前缀 + 动词短语：`jenkins_list_jobs`、`jenkins_get_build_log`。
- 一个工具一件事；不提供"万能 `jenkins_api`"（会把 URL 拼接和鉴权风险交给模型）。
- 输入参数统一 camelCase；`job` 用 `fullName`；`buildNumber` 接受数字或 `lastBuild` 等白名单关键字。

### 9.2 输入 schema 约定

- `environment?: string`：所有工具都有（discovery 中 `list_environments` 除外）。
- 所有长度/条数参数都有服务端上限，schema 只写宽松上界。
- 枚举用 `z.enum`，错误信息带可选值。
- 字符串统一 `trim`；`job` 归一化后再校验。

### 9.3 输出约定

- 每工具定义 `outputSchema`（structuredContent 便于客户端程序化消费）。
- `content[0].text` 为中文摘要：首句给结论，随后 3–8 行要点；大列表只列前 10 条并注明总数。
- 失败：`isError:true`，文本首行 `错误码: 一句话`，次行给 `hint`。

### 9.4 注解

| 类别 | readOnlyHint | destructiveHint | idempotentHint | openWorldHint |
|:---|:---:|:---:|:---:|:---:|
| 查询类 | true | false | true | false |
| `jenkins_trigger_build` | false | false | false | false |
| `jenkins_stop_build` / `jenkins_cancel_queue_item` | false | true | false | false |
| `jenkins_download_artifact`（落盘） | false | false | true | false |

### 9.5 工具总览（24）

| 工具 | toolset | 最低模式 | 读/写 | 一句话 |
|:---|:---|:---:|:---:|:---|
| `jenkins_list_environments` | discovery | read-only | 读 | 列出已配置环境（不含凭证） |
| `jenkins_probe_environment` | discovery | read-only | 读 | 探测版本/身份/能力/延迟 |
| `jenkins_list_projects` | jobs | read-only | 读 | 列视图、文件夹、顶层分组 |
| `jenkins_list_jobs` | jobs | read-only | 读 | 列任务，支持文件夹范围与过滤 |
| `jenkins_search_jobs` | jobs | read-only | 读 | 按名称/描述关键字或正则搜索 |
| `jenkins_get_job` | jobs | read-only | 读 | 任务详情（参数/健康/SCM/触发器） |
| `jenkins_get_job_parameters` | jobs | read-only | 读 | 参数定义与默认值 |
| `jenkins_get_job_env` | jobs | read-only | 读 | 任务环境变量（分层取源，缺能力则说明） |
| `jenkins_get_job_config` | admin | full | 读 | 任务配置 XML（需 `Job/ExtendedRead`，当前账号 403，默认不注册） |
| `jenkins_list_builds` | builds | read-only | 读 | 构建记录分页 |
| `jenkins_get_build` | builds | read-only | 读 | 单次构建详情 |
| `jenkins_get_build_log` | builds | read-only | 读 | 日志 tail/range/search |
| `jenkins_get_build_stages` | builds | read-only | 读 | Pipeline 阶段状态 |
| `jenkins_get_build_tests` | builds | read-only | 读 | 测试报告（junit） |
| `jenkins_trigger_build` | builds | standard | 写 | 触发构建（参数校验/预览/确认） |
| `jenkins_stop_build` | builds | standard | 写 | 停止构建 |
| `jenkins_list_artifacts` | artifacts | read-only | 读 | 产物清单 |
| `jenkins_download_artifact` | artifacts | read-only | 读 | 下载产物（落盘或 base64） |
| `jenkins_list_queue` | queue | read-only | 读 | 构建队列 |
| `jenkins_cancel_queue_item` | queue | standard | 写 | 取消排队 |
| `jenkins_list_nodes` | nodes | read-only | 读 | 节点与执行器状态 |
| `jenkins_get_node` | nodes | read-only | 读 | 单节点详情 |
| `jenkins_list_plugins` | admin | full | 读 | 插件清单（需管理员） |
| `jenkins_get_system_info` | admin | full | 读 | 系统信息（需管理员） |

逐工具的参数、返回、错误见 [`tools.md`](./tools.md)。

### 9.6 server instructions（草案）

```
你是 Jenkins CI/CD 助手。工作规则：
1. 先 jenkins_list_environments 确认环境，再操作；除用户明确指定，否则用默认环境。
2. 触发前必须：读任务详情与参数定义 → 复述「环境 / 任务 / 参数 / 分支」→ 用户确认后才调用 jenkins_trigger_build。
3. 需要确认的环境会返回 confirmation_required，请把 preview 原样给用户看，拿到同意后带 confirmToken 重试。
4. 读日志优先 tail 或 search，不要请求全量；content 被截断时用 nextStart 继续，不要反复拉全量。
5. 只要构建还在 building，就用 jenkins_get_build 轮询，不要用长等待参数。
6. 任何 supported:false 都如实告诉用户缺哪个插件，不要猜测数据。
7. 不要尝试 Groovy 脚本、不要改任务配置、不要碰生产环境写操作。
```

---

## 10. Jenkins 客户端层

### 10.1 连接与认证

- 每环境一个 `JenkinsClient`：一个 `undici.Agent`（keep-alive、最大连接数 = 并发 × 2）、一个信号量、一份 crumb 缓存。
- 认证头在请求阶段注入；`x-jenkins-token` 与 `Authorization` 在日志里脱敏。
- `tls.caFile` → `Agent({ connect: { ca, rejectUnauthorized } })`；`verify:false` 需显式配置并打警告。

### 10.2 URL 与 tree

- `jobPath(fullName)`：按 `/` 切段 → `job/<seg1>/job/<seg2>/...`，每段 `encodeURIComponent`。
- `buildPath(job, n)`：`.../<n>`，`n` 为数字或白名单关键字（`lastBuild` / `lastSuccessfulBuild` /
  `lastFailedBuild` / `lastCompletedBuild` / `lastStableBuild` / `lastUnstableBuild`）。
- `tree` 参数用白名单模板拼接（每个查询一份常量），并断言最终 URL 长度 < 2000 字符。
- 反代可能对 `%2F` 有特殊处理，因此**不使用编码斜杠**，只用路径分段。

### 10.3 分页

- Jenkins 列表接口无服务端分页：`/api/json?tree=jobs[...]` 一次全量。策略：
  1. 先用 `tree=jobs[name,url,_class]` 拿轻量全集（不含 lastBuild）；
  2. 在服务端切片 `offset/limit`（默认 50，上限 `maxListItems`）；
  3. 需要 `lastBuild` 时按 slice 结果并发补查（并发 ≤ 4），而不是一次拉全量带 builds。
- 大实例保护：全量 > `maxListItems` 时提示"请用 folder 或 nameContains 缩小范围"。

### 10.4 日志

见 D8。补充：

- 用 `progressiveText` 的字节偏移做游标，天然幂等，重试安全。
- `X-More-Data: true` 时即使未达上限也返回 `hasMore:true`，让模型决定是否继续。
- `search` 模式在 64 MiB 内流式扫描，命中即记 `{byteOffset, lineNo, text}`，最多 `maxMatches` 条。
- 非法 UTF-8 字节用 `TextDecoder({fatal:false})`，避免整段解码失败。

### 10.5 缓存

| 对象 | TTL | 失效方式 |
|:---|:---|:---|
| 版本 / profile | 10 min | 进程重启 |
| 能力探测 | 10 min | 探测到 404 后按 job 维度 5 min 缓存否定结果 |
| 任务参数定义 | 60 s | `refresh:true` 强制刷新 |
| 列表 / 构建 / 队列 | 不缓存 | 避免误导 |

缓存键必须带环境名；请求级凭证（不同用户）不共享缓存。

### 10.6 错误映射

| 上游 | 领域错误 | 附加处理 |
|:---|:---|:---|
| 401 | `AUTH_FAILED` | 提示检查 token 是否过期、用户名是否正确 |
| 403 + `No valid crumb` | `CSRF_FAILED` | 自动取 crumb 重试一次；仍失败提示换 API Token |
| 403 | `FORBIDDEN` | 提示权限矩阵（Overall/Read、Job/Read、Job/Build） |
| 404 | `NOT_FOUND` 家族 | 若 URL 含 `wfapi`/`injectedEnvVars`/`testReport` → `CAPABILITY_UNSUPPORTED` |
| 405 | `UPSTREAM_ERROR` | 通常是把 GET 端点当 POST 用 |
| 429 | `RATE_LIMITED` | 读 `Retry-After`，提示稍后重试 |
| 5xx | `UPSTREAM_ERROR` | 可重试 |

---

## 11. 安全设计

### 11.1 威胁模型（简化 STRIDE）

| 威胁 | 场景 | 对策 |
|:---|:---|:---|
| 越权触发 | 模型在测试/生产环境误触发 | 环境级 `allowTrigger`；`requireConfirm` + 确认令牌；instructions 强制复述 |
| 凭证泄漏 | token 进日志/响应/进程列表 | 只从 env/file 读；日志脱敏；`--dry-run` 掩码；禁用 `--token` 直传 |
| 误停构建 | 停了别人的构建 | `strictOwnBuilds`；先查 `building`；如实返回 |
| 路径穿越 | 产物名带 `../` | 归一化 + 拒绝 `..`/绝对路径 + 落盘目录白名单 |
| SSRF | 请求级 `x-jenkins-url` 打内网 | 默认关闭；开启时限制协议 + 可选域名白名单 |
| 上下文污染 | 大日志/大列表灌爆模型 | 字节上限 + 条数上限 + `nextStart` |
| RCE | Groovy 脚本 | 不实现 `/scriptText`（非目标 N2） |
| 供应链 | 依赖漏洞 | CI 跑 `npm audit` + CodeQL；锁版本 |

### 11.2 传输安全

- HTTP 非回环必须 Bearer；令牌用 `timingSafeEqual` 比较。
- `--allowed-host` 校验 `Host` 头，防 DNS rebinding。
- 默认不启用 CORS；启用时只回显白名单 Origin。

### 11.3 数据安全

- 响应中不返回 `Authorization`、Cookie、`crumb` 原文。
- `jenkins_get_job_config` 默认脱敏：`<password>`、`<token>`、`credentialsId` 的值替换为 `***`；
  需要原文时显式 `redactSecrets:false`（且仅 `full` 模式允许）。
- 产物下载默认不落盘（HTTP），返回 base64 需 ≤ 5 MiB；落盘需在 `allowedDownloadDirs` 内。

### 11.4 权限最小化

- 建议给 MCP 专用账号，权限矩阵：`Overall/Read` + 目标视图 `Job/Read` + `Job/Build` + `Job/Cancel`；
  不给 `Overall/Administer`（`admin` toolset 仅在确有需要时开）。
- Jenkins 侧建议为每个环境单独发 API Token，便于独立吊销。
- **实测现状（2026-12-09 开发环境）**：当前账号（`jenkins-bot`）无 `Overall/Administer`（`pluginManager` 403）、
  无 `Job/ExtendedRead`（`config.xml` 403），因此 `jenkins_get_job_config`、`jenkins_list_plugins`、
  `jenkins_get_system_info` 在该账号下必然失败，`jenkins_get_job_env` 只能取到参数定义。
  **已决定（D15）不补这些权限**：相关工具收进 `admin` 且默认不注册，403 时如实降级，
  而不是靠扩权换取"看起来完整"的工具面。

---

## 12. 可观测性

### 12.1 日志

- JSON 行到 stderr：`ts, level, event, env, tool, durationMs, upstreamStatus, requestId`。
- 不打印请求头与响应体；job 名与构建号可打印（非敏感）。
- `JENKINS_MCP_LOG_LEVEL=debug` 时打印 URL 模板（**不含 query 里的 token**）与重试次数。

### 12.2 审计

- 写操作（trigger/stop/cancel/download）额外输出 `event:"audit"`：`{env, job, buildNumber, paramsHash, user, outcome, queueId}`。
- 可选 `JENKINS_MCP_AUDIT_FILE` 追加写入 JSONL，便于事后追责。

### 12.3 指标（P2）

`/healthz` 扩展：每环境最近一次探测结果、平均延迟、失败计数。不引入 Prometheus 依赖。

---

## 13. 性能与容量

| 场景 | 目标 |
|:---|:---|
| `jenkins_list_jobs`（≤ 500 job） | p50 < 400ms，p95 < 1s |
| `jenkins_get_build` | p50 < 300ms |
| `jenkins_get_build_log`（tail 64 KiB） | p50 < 500ms（两次上游请求） |
| 触发到拿到 queueId | p50 < 500ms |
| 并发 | 单环境 4，全局 8；超出排队 |
| 内存 | 单次日志扫描峰值 < 16 MiB（流式，不整段驻留） |

---

## 14. 测试策略

### 14.1 分层

| 层 | 覆盖 | 手段 |
|:---|:---|:---|
| 单元 | 路径归一化、tree 拼装、参数校验、确认令牌、日志分块、错误映射、脱敏 | vitest |
| 契约 | 对 2.387.1 / 2.479.1 / 2.593 的真实响应夹具断言字段与降级分支 | `undici` `MockAgent` + `test/fixtures/jenkins/<ver>/*.json` |
| 传输 | stdio 握手与 tool list；HTTP Bearer/Host/CORS/healthz | `InMemoryTransport` + `supertest` |
| 冒烟（手动） | 两套真实环境：probe → list → get → trigger(smoke job) → log → stop | `docs/deploy.md` 记录步骤与截图；**写操作只在 `sandbox` 项目下、只碰自建 job** |

### 14.2 关键用例

1. 同一 `fullName` 在 2.387 与 2.479 下生成的 URL 完全一致。
2. 非参数化 job 调 `trigger` 走 `/build`；参数化走 `/buildWithParameters`；缺参返回缺失清单。
3. `requireConfirm` 环境首次调用不产生任何 POST（用 MockAgent 断言请求数为 0）。
4. 2.387 夹具下 `wfapi` 返回 404 → `supported:false`，且不抛出。
5. 日志 tail：给定 18 MB 假日志，只发出 2 次请求，返回 ≤ 64 KiB，`nextStart` 正确。
6. 403 `No valid crumb` → 自动 crumb 重试一次成功。
7. 环境名未知 → `ENV_NOT_FOUND` 且 error 文本包含可选环境列表。

### 14.3 兼容矩阵

CI 跑 Node 22 / 24；契约测试固定跑三套夹具；`--probe-env` 冒烟在手动验收阶段跑两套真实环境。

---

## 15. 工程化与发布

### 15.1 package.json 关键字段

```jsonc
{
  "name": "@fzdz/jenkins-mcp",           // 已确认（D14）
  "type": "module",
  "engines": { "node": ">=22.15.0" },
  "bin": { "jenkins-mcp": "dist/index.js" },
  "files": ["dist", "README.md", "CHANGELOG.md", "LICENSE", "config.schema.json"],
  "mcpName": "io.github.fzdz/jenkins-mcp",
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "check": "biome check . && tsc --noEmit && vitest run",
    "prepack": "npm run build"
  }
}
```

### 15.2 发布

- CI：GitHub/GitLab Actions，Node 22/24，`check` + `build` + 契约测试。
- npm：`npm publish --access public`（或私服）；tag 与 `package.json` 版本一致才允许发布。
- MCP Registry：`server.json` + `mcpName`。
- Docker：`node:22-alpine`，`ENTRYPOINT ["node","dist/index.js"]`，默认 `--transport http`。

### 15.3 文档

`README`（快速开始 + 客户端配置）、`docs/design.md`、`docs/tools.md`、`docs/compat.md`、`docs/configuration.md`、`docs/dependencies.md`、`docs/api-mapping.md`、`docs/deploy.md`。

---

## 16. 里程碑

| 阶段 | 内容 | 产出 | 估时 |
|:---|:---|:---|:---:|
| M0 | 设计评审（本轮） | 三份文档 + 待确认清单 | — |
| M1 | 骨架：配置/多环境/双传输/错误模型 + `discovery` 2 工具 | ✅ 已交付（34 测试，真机 probe 打通，见 [`m1-acceptance.md`](./m1-acceptance.md)） | 1.5 人日 |
| M2 | 只读主链：`jobs` 6 + `builds` 5 | ✅ 已交付（13 工具、47 测试、真机 9 项调用，见 [`m2-acceptance.md`](./m2-acceptance.md)） | 2.5 人日 |
| M3 | 写能力：`trigger` / `stop` / `cancel` + 确认令牌 + 策略 | 可在开发环境安全触发 | 2 人日 |
| M4 | 扩展：`queue` / `nodes` / `artifacts` / `stages` / `tests` + `admin`（3） | 24 工具齐 | 2 人日 |
| M5 | 兼容验收：2.387.1 + 2.479.1 真机；2.58x 冒烟；文档与发布 | npm 包 + 验收记录 | 1.5 人日 |

**合计约 9.5 人日**（不含等待凭证与联调排队）。

---

## 17. 风险登记册

| 编号 | 风险 | 概率 | 影响 | 应对 |
|:---|:---|:---:|:---:|:---|
| R1 | 2.387.1 已 EOL 两年半，存在未修复漏洞 | 高 | 高 | MCP 侧兼容但**建议尽快升级**；文档标注风险；不在测试环境存敏感数据 |
| R2 | 两套环境插件版本差异导致能力不一致 | 高 | 中 | 能力探测 + 降级；`docs/compat.md` 列清单；提供 `--probe-env` 一键体检 |
| R3 | 反向代理（dev 已见 HTTP/2 与非 Jetty 响应头）吞掉/改写头 | 中 | 中 | 不依赖 `Server` 头；只用 `X-Jenkins`；日志里记录实际状态码 |
| R4 | 大实例 `/api/json` 全量返回慢 | 中 | 中 | 轻量 tree + 服务端切片 + folder 限定 + 上限提示 |
| R5 | 超长日志把上下文撑爆 | 高 | 中 | D8 三模式 + 硬上限 + `nextStart` |
| R6 | 误触发/误停 | 中 | 高 | 环境策略 + 确认令牌 + 只读模式 + 审计 |
| R7 | API Token 权限过大 | 中 | 高 | 专用账号 + 最小权限矩阵 + 逐环境独立 token |
| R8 | `npx jenkins-mcp` 名称不可得 | 确定 | 低 | D14 方案 A；README 写清真实命令 |
| R9 | Jenkins 未来版本移除 JSON API 字段 | 低 | 中 | 契约测试三版本夹具；字段缺失走 `undefined` 分支而非崩溃 |
| R10 | 请求级凭证被滥用做 SSRF | 低 | 高 | 默认关闭 + 域名白名单 + 文档警示 |

---

## 18. 与参考项目（exchange-owa-mcp）的差异

| 维度 | exchange-owa-mcp | jenkins-mcp |
|:---|:---|:---|
| 账号模型 | 单账号 | **多环境**（本项目的核心差异） |
| 引擎 | EWS 库 | 自研 REST 客户端（无官方 JS SDK） |
| 版本兼容 | 单一 EWS 协议版本 | **多 Jenkins 版本**，需定档 + 探测 |
| 写操作 | 发信（`delivery` 必填） | 触发/停止（环境策略 + 确认令牌） |
| 大对象 | 附件（体积上限） | 构建日志（分块 + 检索） |
| 不可逆性 | 发信不可撤回 | 触发产生新构建、停止中断在跑构建 |
| 传输 | stdio + 无状态 HTTP | 同 |
| 配置 | 单份凭证 | 具名环境 + 逐环境策略 |

---

## 19. 确认记录（仅 Q5 的测试环境 Token 待提供）

| 编号 | 事项 | 选项 | 建议 |
|:---|:---|:---|:---|
| Q1 | "项目"的语义 | **已确认**：视图/文件夹（业务分组） | ✅ 2026-12-09 |
| Q2 | npm 包名 | **已确认**：`@fzdz/jenkins-mcp` + `bin: jenkins-mcp` | ✅ 2026-12-09 |
| Q3 | "任务环境变量"口径 | **已确认**：构建参数 + 注入变量 | ✅ 2026-12-09 |
| Q4 | 默认模式与工具集 | **已确认**：`standard` + `discovery,jobs,builds,artifacts,queue`（5 组 19 工具） | ✅ 2026-12-09 |
| Q5 | 是否提供 API Token 做真机验证 | **部分闭环**：开发环境已提供并完成 V1–V7/V10；测试环境待提供 | 测试环境 Token |
| Q6 | 发布渠道 | **已确认**：公共 npm 新建 `fzdz` 组织（D14/`dependencies.md` §7） | ✅ 2026-12-09 |
| Q7 | 特权工具权限 | **已确认**：不补 `Job/ExtendedRead`，`admin` 三件套默认不注册（D15） | ✅ 2026-12-09 |

---

## 20. 附：术语表

| 术语 | 含义 |
|:---|:---|
| fullName | Jenkins 任务的完整路径，`a/b/c`，不含 `job/` 前缀 |
| crumb | Jenkins 的 CSRF 令牌，密码模式必需；API Token 模式不需要 |
| profile | 由 `X-Jenkins` 推出的兼容档位：`legacy` / `mid` / `modern` |
| toolset | 工具分组，用于按需注册 |
| capability | 依赖插件的能力（阶段、环境变量注入、测试报告、插件清单） |
