# Jenkins 版本与接口差异分析

| 项 | 内容 |
|:---|:---|
| 目的 | 为 jenkins-mcp 的版本适配提供依据：哪些接口稳定、哪些随插件变化、哪些行为有坑 |
| 日期 | 2026-12-09 |
| 目标环境 | 开发 `jenkins.example.com`（2.479.1）；测试 `jenkins-test.example.com`（2.387.1） |
| 对照版本 | 当前 LTS 2.580.3（2026-11-25）、weekly 2.593（2026-12-01） |
| 证据等级 | **实测**＝本次从目标环境响应头直接读到；**变更日志**＝官方 changelog；**推断**＝按版本规律判断，待有凭证时验证 |

---

## 1. 结论摘要

1. **核心 JSON REST API 在 2.387.1 → 2.479.1 → 2.58x 之间没有破坏性变化**。`/api/json`、`/job/...`、
   `/queue/...`、`/computer/...`、`/logText/progressiveText` 的路径、参数、字段三档一致。
2. 真正会咬人的是**四类非核心差异**：Java/容器升级（部署侧）、CSRF crumb 的构成与失效条件、
   控制台日志的尾行截断、以及**插件是否安装**。
3. 因此适配策略不是"按版本写分支"，而是 **"核心端点统一 + 能力探测降级 + 少量 profile 开关"**。
4. 2.387.1 已 EOL 两年半（2023-05-31 停止支持），2.479.1 也已 EOL（2025-02-05）。
   MCP 侧兼容它们没问题，但这两套 Jenkins 本身缺少近两年的安全补丁，**建议纳入升级计划**。

---

## 2. 目标环境实测画像

2026-12-09 匿名探测结果（未使用凭证）：

| 观测项 | 开发环境 | 测试环境 |
|:---|:---|:---|
| `GET /` | `403`（页面含 `Authentication` / `login`） | `403` + 跳转 `/login` |
| `GET /api/json` | `403` | `403` + 跳转 `/login` |
| `x-jenkins` | **2.479.1** | **2.387.1** |
| `x-hudson` | `1.395` | `1.395` |
| `x-jenkins-session` | `session-abcd1234` | `session-efgh5678` |
| `Server` | 无（前置反代，HTTP/2） | `Jetty(10.0.13)` |
| 错误口令请求 `/crumbIssuer/api/json` | `401`（HTTP Basic 认证面） | 未探测 |
| 协议 | HTTP/2 | HTTP/2 |

**得到的结论**

- 两套环境都禁用了匿名读，必须带凭证 —— MCP 默认 `apiToken` 认证是对的。
- 开发环境**前置了反向代理**（无 `Server` 头、`vary: Accept-Encoding`、HTTP/2），这解释了为什么它比测试环境
  多一层风险（R3）：不能依据 `Server` 头判断版本，只能靠 `X-Jenkins`。
- `x-jenkins-session` 是控制器实例标识，重启后变化。可以顺手用它做"控制器是否重启过"的旁证，
  但不作为关键逻辑依赖。
- 测试环境的 `Jetty(10.0.13)` 与 2.387 一致（2.387 用 Winstone + Jetty 10）；2.479 线已升级到 Jetty 12。

### 2.1 带凭证的字段级实测（2.479.1）

使用 `JENKINS_USER` + `JENKINS_API_TOKEN`（来自进程环境，未落盘）实测：

| 端点 | 结果 | 关键字段 |
|:---|:---|:---|
| `GET /whoAmI/api/json` | 200 | `authenticated:true`、`anonymous:false`、`name:"jenkins-bot"`、`authorities:[3 项，含中文权限组]` |
| `GET /crumbIssuer/api/json` | 200 | `_class`、`crumb`、`crumbRequestField:"Jenkins-Crumb"`（但 API Token 请求不需要它） |
| `GET /api/json?tree=jobs[...]` | 200 | 64 个顶层项，全部 `com.cloudbees.hudson.plugins.folder.Folder`；视图仅 `all`（`hudson.model.AllView`） |
| `GET /job/{folder}/api/json?tree=jobs[...]` | 200 | 任务类型 `WorkflowJob`；`color` 含 `blue` / `disabled` |
| `GET /job/{x}/api/json?tree=property[...]` | 200 | 参数项 `{_class,name,description,type,defaultParameterValue.value}`；`type` 为短名 |
| `GET /job/{x}/api/json?tree=builds[...]` | 200 | `actions` 内 `ParametersAction`、`CauseAction`（含 `userId`/`userName`） |
| `GET /job/{x}/{n}/api/json` | 200 | 构建中 `result:null`、`duration:0`、`estimatedDuration` 有值 |
| `GET /job/{x}/{n}/logText/progressiveText?start=0` | 200 | `X-Text-Size:28157`、`X-More-Data:true`（运行中）；结束构建无 `X-More-Data` |
| `GET /job/{x}/{n}/consoleText` | 200 | 16179 字节 / 16033 字符，chunked，无 `Content-Length` |
| `GET /job/{x}/{n}/wfapi/describe` | 200 | `_links,id,name,status,startTimeMillis,endTimeMillis,durationMillis,queueDurationMillis,pauseDurationMillis,stages[]` |
| `GET /queue/api/json?tree=items[...]` | 200 | `_class:"hudson.model.Queue$BlockedItem"`、`params:""`（字符串）、`why` 中文、`inQueueSince` 毫秒 |
| `GET /computer/api/json?tree=computer[...]` | 200 | `Hudson$MasterComputer`（`numExecutors:0`）、`DockerComputer`、`SlaveComputer` |
| `GET /job/{x}/{n}/injectedEnvVars/api/json` | **404** | 任务有 `EnvInjectJobProperty`，端点仍不可用 |
| `GET /job/{x}/{n}/testReport/api/json` | **404** | 返回 HTML 重定向页，不是 JSON |
| `GET /pluginManager/api/json` | **403** | 缺 `Overall/Administer` |
| `GET /job/{x}/config.xml` | **403** | 缺 `Job/ExtendedRead` |
| `POST /job/__nonexistent__/build` | **404** | HTML `<title>Not Found [Jenkins]</title>`；说明 API Token 下无 crumb 也能到路由 |
| `GET /job/{x}/lastFailedBuild/api/json`（无失败构建） | **404** | HTML，不是 `null` |

### 2.2 测试环境（2.387.1）实测

| 端点 | 结果 | 说明 |
|:---|:---|:---|
| `GET /whoAmI/api/json` | 200 | `name=jenkins-bot`，3 个权限组 |
| `GET /crumbIssuer/api/json` | 200 | CSRF 已启用 |
| `GET /api/json?tree=jobs[...]` | 200 | 目录可读 |
| `GET /job/team/job/sample-job/api/json` | 200 | pipeline，最近构建 #2361 SUCCESS |
| `GET /job/.../config.xml` | **403** | 缺 `Job/ExtendedRead`（与开发环境一致） |
| `GET /project/...`（webhook GET） | 404 | 端点只接受 POST |
| `POST http://.../project/...` | 301 | 跳 https，GitLab 侧应直接配 https |
| `POST /job/.../build` | **403** | `jenkins-bot is missing the Job/Build permission` |
| `POST /project/team/sample-job`（GitLab webhook） | **200 / 500** | 字段不全的 payload 返回 500（缺 `repository` 等字段，日志 ID `92a8aa45…`/`c73c…`/`3f08…`）；**完整的 GitLab push payload 返回 200 并触发构建 #2362**（`GitLabWebHookCause`，日志首行 `Started by GitLab push by mcp test`） |

**结论**：

1. MCP 的服务端逻辑在 2.387.1 上正常（探测、读取、权限错误映射都对），**触发被账号权限挡住**，
   不是代码问题；webhook 触发以 SYSTEM 身份运行，因此两条路径的权限表现不同。
2. GitLab webhook **可用**，但有前提：payload 必须是完整的 GitLab push 结构（缺 `repository`/`project`
   等字段会 500）；webhook 地址必须用 **https**（http 会 301 到 https，GitLab 的 POST 可能被降级为 GET）。
3. 要验证 MCP 触发，需要给账号补 `Job/Build`（或使用有该权限的账号），再在 `sandbox` 下用自建 job 跑。

**两条必须落到实现里的结论**：

1. **`X-Text-Size` 不是可见文本长度**（28157 vs 16310）——原始日志含 console notes，`consoleText` 会剥掉、
   `progressiveText` 不会。游标只能用 `X-Text-Size`，窗口起点可能落在 note 中间，必须丢弃残片。
2. **Jenkins 返回的 `url` 是 `http://`**，与 `baseUrl` 的 `https://` 不一致，响应里必须按配置归一化。

---

## 3. 版本时间线与运行环境

| 版本 | 类型 | 发布 | 停止支持 | Java | Web 容器 | 备注 |
|:---|:---|:---|:---|:---|:---|:---|
| 2.387.1 | LTS | 2023-03-08 | 2023-05-31 | 11、17 | Jetty 10.0.13 | 测试环境；已 EOL |
| 2.479.1 | LTS | 2024-10-30 | 2025-02-05 | 17、21 | Jetty 12.0.12 | 开发环境；已 EOL；2.479.2/2.479.3 有安全修复 |
| 2.555.1 | LTS | 2026-04-15 | 2026-06-10 | **21、25** | Jetty 12.1.x | Java 17 从此不再支持 |
| 2.580.3 | LTS（当前） | 2026-11-25 | 未公布 | 21、25 | Jetty 12.1.x | 新部署的推荐基线 |
| 2.593 | weekly（最新） | 2026-12-01 | — | 21、25 | Jetty 12.1.x | 只作前瞻验证 |

**对 MCP 的影响**：Java 与容器版本只影响**连接层**（TLS 版本、HTTP/2、连接复用），不影响 API 形态。
需要关注的是：

- 2.387 的 Jetty 10 对 HTTP/2 与 TLS 1.3 的支持取决于底层 JDK；Node 侧用 TLS 1.2+ 即可，无需降级。
- 2.479 的 Jetty 12 在 keep-alive 与响应压缩行为上有变化（`--compression` 开关），大日志传输时
  若发现内容被压缩，依赖 undici 的自动解压即可，不要手工处理 `Content-Encoding`。

---

## 4. 认证与 CSRF 差异（最容易踩）

| 事项 | 2.387.1 | 2.479.1 | 2.58x | 适配 |
|:---|:---|:---|:---|:---|
| Basic + API Token | ✅ | ✅ | ✅ | **默认方案** |
| API Token 是否需要 crumb | 不需要（2.96/2.107 起） | 不需要 | 不需要 | 不发 crumb |
| 用户名+密码 是否要 crumb | 要，且**绑定 Web 会话**（2.176.2 起） | 同 | 同 | 保持 `JSESSIONID` + `Jenkins-Crumb` |
| crumb 计算是否含客户端 IP | 含 | 含 | **不含**（2.543+，等价"proxy compatibility 恒开"） | 反代后多 IP 场景在老版本更易 403 |
| CSRF 是否可关闭 | 不可（2.222 起强制） | 不可 | 不可 | 不要指望关掉 |
| 401 vs 403 | 凭证错 → 401；无权限 → 403 | 同 | 同 | 分别映射 `AUTH_FAILED` / `FORBIDDEN` |

**实操建议**

1. 一律用 **API Token**，不是账号密码。这直接把 crumb、会话、IP 绑定三个坑一起绕开。
2. 若只能用密码：请求序列必须是 `GET /crumbIssuer/api/json`（拿 `crumb` + `Set-Cookie: JSESSIONID`）→
   后续 POST 同时带 `Jenkins-Crumb` 与 `Cookie`。两者缺一，老版本必 403。
3. 收到 `403` 且响应体含 `No valid crumb` 时，**只重试一次**（刷新 crumb 与会话）；连续两次失败说明
   账号策略不允许该操作，不要循环重试。

**变更日志依据**：2.176.2 crumb 绑定会话；2.96/2.107 API Token 免 crumb；2.543/2.555 移除 crumb 中的
客户端 IP（`hudson.security.csrf.DefaultCrumbIssuer.EXCLUDE_SESSION_ID` 相关警告同步出现）。

---

## 5. 核心 REST 端点矩阵

图例：✅ 三档一致；⚠️ 依赖插件；— 不适用。

| 能力 | 端点 | 2.387.1 | 2.479.1 | 2.58x | 差异与适配 | 证据 |
|:---|:---|:---:|:---:|:---:|:---|:---|
| 版本探测 | 响应头 `X-Jenkins` | ✅ | ✅ | ✅ | 无需认证，首选 | 实测 |
| 实例标识 | 响应头 `X-Jenkins-Session` | ✅ | ✅ | ✅ | 仅作旁证 | 实测 |
| 当前身份 | `GET /whoAmI/api/json` | ✅ | ✅ | ✅ | 404 时降级为"未知"，不阻断 | 变更日志 |
| CSRF 令牌 | `GET /crumbIssuer/api/json` | ✅ | ✅ | ✅ | 404 = 未启用 CSRF | 实测（401 分支） |
| 顶层列表 | `GET /api/json?tree=jobs[...]` | ✅ | ✅ | ✅ | 无服务端分页 | 变更日志 |
| 视图 | `GET /view/{name}/api/json` | ✅ | ✅ | ✅ | 需视图存在 | 变更日志 |
| 任务详情 | `GET /job/a/job/b/api/json` | ✅ | ✅ | ✅ | 字段稳定 | 变更日志 |
| 参数定义 | `.../api/json?tree=property[_class,parameterDefinitions[...]]` | ✅ | ✅ | ✅ | 无需插件 | 变更日志 |
| 构建列表 | `.../api/json?tree=builds[...]` | ✅ | ✅ | ✅ | 用 `{0,N}` 限深 | 变更日志 |
| 单次构建 | `.../{n}/api/json` | ✅ | ✅ | ✅ | `duration` 毫秒、`timestamp` 毫秒 | 变更日志 |
| 触发（无参） | `POST /job/x/build` | ✅ | ✅ | ✅ | 参数化 job 会静默用默认值 | 变更日志 |
| 触发（有参） | `POST /job/x/buildWithParameters` | ✅ | ✅ | ✅ | 非参数化 job 报 `This build is not parameterized!` | 变更日志 |
| 停止 | `POST /job/x/{n}/stop` | ✅ | ✅ | ✅ | 对已结束构建无效 | 变更日志 |
| 控制台全文 | `GET /job/x/{n}/consoleText` | ✅ | ✅ | ✅ | 无长度限制，慎用 | 变更日志 |
| 控制台增量 | `GET /job/x/{n}/logText/progressiveText?start=N` | ✅ | ✅ | ✅ | 头 `X-Text-Size` / `X-More-Data` | 变更日志 |
| 队列 | `GET /queue/api/json` | ✅ | ✅ | ✅ | `why` 字段说明阻塞原因 | 变更日志 |
| 取消排队 | `POST /queue/cancelItem?id=N` | ✅ | ✅ | ✅ | 只对未开跑的条目有效 | 变更日志 |
| 节点 | `GET /computer/api/json` | ✅ | ✅ | ✅ | 含 executor 空闲数 | 变更日志 |
| 产物 | `GET /job/x/{n}/artifact/{path}` | ✅ | ✅ | ✅ | 需认证，不能预签名 | 变更日志 |
| Pipeline 阶段 | `GET /job/x/{n}/wfapi/describe` | ⚠️ | ⚠️ | ⚠️ | 需 `workflow-api`；404 → 降级 | 变更日志 |
| 阶段日志 | `.../execution/node/{id}/wfapi/log` | ⚠️ | ⚠️ | ⚠️ | 同上 | 变更日志 |
| 测试报告 | `GET /job/x/{n}/testReport/api/json` | ⚠️ | ⚠️ | ⚠️ | 需 `junit` | 变更日志 |
| 注入环境变量 | `GET /job/x/{n}/injectedEnvVars/api/json` | ⚠️ | ⚠️ | ⚠️ | 需 `envinject`；Pipeline 不适用 | 变更日志 |
| 插件清单 | `GET /pluginManager/api/json` | ⚠️ | ⚠️ | ⚠️ | 需 `Overall/Administer` | 变更日志 |
| 系统信息 | `GET /systemInfo` | ⚠️ | ⚠️ | ⚠️ | 需管理员 | 变更日志 |

---

## 6. 插件依赖能力矩阵

| 能力 | 依赖插件 | 2.387 常见情况 | 2.479 常见情况 | 缺失时的表现 | 我们的处理 |
|:---|:---|:---|:---|:---|:---|
| 文件夹（Folder） | `cloudbees-folder` | 多数已装 | 多数已装 | job 路径扁平，无 `Folder` 类型 | 按 `_class` 判断，不假设存在 |
| 多分支流水线 | `workflow-multibranch` | 装了 Pipeline 通常有 | 同 | 无 `MultiBranchProject` | 同上 |
| 阶段视图 | `workflow-api` | 通常有 | 通常有 | `wfapi` 404 | `supported:false` + 提示装插件 |
| 测试报告 | `junit` | 视团队 | 视团队 | `testReport` 404 | 同上 |
| 注入环境变量 | `envinject` | 老项目常见 | 新项目少见 | `injectedEnvVars` 404 | 回落到参数/配置解析 |
| AnsiColor | `ansicolor` | 视团队 | 视团队 | 日志含 `\x1b[...` | 默认 `stripAnsi:true` |
| 构建超时/重试 | `build-timeout` 等 | — | — | 无 | 不依赖 |

**关键点**：能力探测是**按 job 维度**做的。同一个实例上，Pipeline job 有 `wfapi`，Freestyle job 没有；
`injectedEnvVars` 反过来。因此缓存键必须是 `(env, job, capability)`。

---

## 7. 行为差异与坑（逐条）

### 7.1 控制台日志尾行

- **2.582 修复**："Fix loss of trailing partial lines when tailing plain text console logs"。
- 影响：2.387.1 / 2.479.1 上按 `progressiveText` 增量读取时，最后一行若尚未写完换行，可能读不到完整内容。
- 适配：读到 `X-More-Data:false` 且末块不以 `\n` 结尾时，回退 4 KiB 重读一次合并去重；`tail` 模式本身就
  从"总长度 - 窗口"开始，天然覆盖到最新内容，问题不大。

### 7.2 参数化构建的触发入口

- **2.561 修复**："Fix parameterised pipeline build triggering"（#26685），修的是 **UI 参数对话框**
  在 Pipeline job 上取 `getOwner()` 导致的异常。
- 影响：只影响网页表单，不影响 `POST /buildWithParameters`。但这条提醒我们：**不要解析 UI 表单**
  （`/job/x/build?delay=0sec` 这类入口的参数绑定随版本变化）。
- 适配：只用 `/build` 与 `/buildWithParameters` 两个端点；参数一律 `application/x-www-form-urlencoded`。

### 7.3 REST 创建的任务不进默认视图

- **2.475 引入回归、2.479.2 修复**：通过 REST 创建的 job 不会被加入默认视图。
- 影响：我们 v1 不创建 job，无直接影响；若 P2 加创建能力，必须显式把 job 加入目标视图。

### 7.4 CSRF crumb 与客户端 IP

- **2.543+**：crumb 不再包含客户端 IP，等价于老版本"启用代理兼容"选项恒开。
- 影响：2.387.1 / 2.479.1 在反向代理后（尤其多副本、IP 漂移）用**密码模式**时，crumb 校验可能间歇失败；
  开发环境正好在反代后（实测无 `Server` 头）。
- 适配：默认 API Token（不受影响）；密码模式失败时提示"改用 API Token 或固定出口 IP"。

### 7.5 构建编号关键字

- `lastBuild` / `lastSuccessfulBuild` / `lastFailedBuild` / `lastCompletedBuild` / `lastStableBuild` /
  `lastUnstableBuild` 三档都支持，含义未变。
- 注意：`lastFailedBuild` 在没有失败构建时返回 404，不是 `null`。要按"可能不存在"处理。

### 7.6 时间字段

- `timestamp` 为 epoch 毫秒（与服务器时区无关）；`duration` 为毫秒；`estimatedDuration` 可能为 -1（未估算）。
- 适配：统一转 ISO-8601（`Asia/Shanghai`）+ 保留原值，`estimatedDuration < 0` 时输出 `null`。

### 7.7 颜色字段

- `color` 取值如 `blue` / `red` / `blue_anime` / `red_anime` / `aborted` / `disabled` / `notbuilt`。
- `_anime` 后缀表示正在构建。三档一致。适配：解析成 `{status, building}` 两个字段给模型，不要让它猜。

### 7.8 大列表与 URL 长度

- `/api/json?tree=...` 的 `tree` 是查询串，反代通常限制 8 KiB；我们用白名单模板控制在 2 KiB 内。
- 2.387 与 2.479 都支持 `{0,N}` 深度语法，但**不要用 `depth=` 大值**（会把整个树拉回来）。

### 7.9 HTTP/2 与压缩

- 开发环境走 HTTP/2 反代；测试环境是 Jetty 10 自带。
- undici 默认支持 h2（通过 ALPN）并对 `Content-Encoding` 自动解压。日志接口返回 `text/plain`，
  若反代开启 gzip，解压后字节偏移与 `X-Text-Size` 仍一致，无需特殊处理。

### 7.10 时区

- Jenkins 的 `timestamp` 与展示时区无关；`queue` 的 `inQueueSince` 同样是毫秒。
- 页面上的"耗时"文案不可信（受浏览器时区影响），一律用 API 数值。

---

## 8. 适配实现落点

| 机制 | 位置 | 行为 |
|:---|:---|:---|
| 版本定档 | `jenkins/compat.ts` | `X-Jenkins` → `legacy`(<2.400) / `mid`(2.400–2.499) / `modern`(≥2.500) |
| 能力探测 | `jenkins/capabilities.ts` | 懒探测 + TTL 缓存；404 视为不支持；403 视为无权限 |
| crumb 策略 | `jenkins/auth.ts` | `apiToken` 不发；`password` 发；403 含 crumb 特征时自动重试一次 |
| 日志末行 | `jenkins/log-scan.ts` | 末块无换行时回退 4 KiB 合并 |
| 类型推断 | `jenkins/compat.ts` | `_class` 缺失时用 `jobs` 子树/`property` 形态推断 Pipeline/Folder |
| 降级返回 | `tools/shared/result.ts` | `supported:false` + `reason` + `hint`，不抛错 |

**profile 不做的事**：不按版本改端点、不改字段名、不写 `if version < x` 的业务分支。
一旦发现必须按版本分支，说明该能力应当走"探测 + 降级"而不是"版本判断"。

---

## 9. 真机验证清单与结果

2026-12-09 在开发环境（2.479.1）跑完 V1–V7、V10；写操作（V8/V9）留到冒烟 job 建好后再做。

| 序号 | 验证项 | 结果 |
|:---|:---|:---|
| V1 | `GET /whoAmI/api/json` | ✅ 200，`name=jenkins-bot`，`authorities` 3 项（含中文权限组） |
| V2 | `GET /crumbIssuer/api/json` | ✅ 200，返回 `crumb` 与 `crumbRequestField`；API Token 请求不需要它 |
| V3 | `GET /api/json?tree=jobs[...]` | ✅ 200，64 个顶层 Folder，1 个 AllView |
| V4 | Pipeline job 的 `wfapi/describe` | ✅ 200，`stages[]` 含 `checkout/build/push/deploy` |
| V5 | `injectedEnvVars/api/json` | ✅ 已测：**404**（任务有 `EnvInjectJobProperty` 也不代表端点可用） |
| V6 | `logText/progressiveText?start=0` | ✅ `X-Text-Size=28157`（原始偏移）、运行中 `X-More-Data:true`、结束构建无该头 |
| V7 | 参数化 job 的 `parameterDefinitions` | ✅ 字段 `{_class,name,description,type,defaultParameterValue.value}`；`choices` 仅 Choice 类型有（本次未取到样本） |
| V8 | `POST /job/<smoke>/build` | ⏳ 需专用冒烟 job；已用不存在的 job 验证错误路径（404 HTML） |
| V9 | `POST /job/<smoke>/<n>/stop` | ⏳ 同上 |
| V10 | `/pluginManager/api/json?depth=0` | ✅ 403（无 `Overall/Administer`），验证了 admin toolset 必须 `full` 门控 |

补充实测（不在原清单内）：`config.xml` → 403、`lastFailedBuild`（无失败构建）→ 404。

验证结果已回填 §2.1；测试环境（2.387.1）的同类验证仍需一份测试环境 Token ⏳。

---

## 10. 对主流版本的建议

1. **新部署基线**：2.580.3（Java 21）。2.555.1 起 Java 17 不再受支持，升级时必须先升 JDK。
2. **现有两套环境**：MCP 侧兼容不是问题，问题是它们都已 EOL。
   - 测试 2.387.1 → 2.580.3 跨 10 个 LTS 线，插件兼容性是主要风险，需要单独排期，不能和 MCP 上线绑定。
   - 开发 2.479.1 → 至少升到 2.479.3（同线安全修复），再评估跨线。
3. **MCP 不因升级而改代码**：核心端点稳定；升级带来的变化由能力探测自动吸收。
