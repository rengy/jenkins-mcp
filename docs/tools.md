# jenkins-mcp 工具契约

| 项 | 内容 |
|:---|:---|
| 版本 | v0.1（与 [`design.md`](./design.md) v0.1 配套） |
| 范围 | 25 个工具的参数、返回、错误、上游端点与可见性 |
| 约定 | 所有工具名 `jenkins_` 前缀；参数 camelCase；时间 ISO-8601（`Asia/Shanghai`）+ 毫秒原值 |

---

## 0. 实现状态（2026-12-09）

| 状态 | 工具 |
|:---|:---|
| ✅ 已实现（25） | discovery 2；jobs 6；builds 8（含 `trigger_webhook`）；artifacts 2；queue 2；nodes 2；admin 3（仅 full） |
| ⏳ 规划中 | 无（v1 工具集已齐） |

> 本文其余部分是完整契约（25 个），已实现工具的行为以代码与验收记录为准。

## 1. 通用约定

### 1.1 环境参数

除 `jenkins_list_environments` 外，所有工具都接受可选 `environment: string`：

- 省略 → 用默认环境（配置 `defaultEnvironment`，或唯一环境）。
- 传入未知值 → `ENV_NOT_FOUND`，`message` 中列出全部可选环境名与别名。
- 多个环境但无默认 → `ENV_REQUIRED`。

### 1.2 任务标识

- `job: string`，取 `fullName`：`team/app/deploy`（**不含** `job/` 前缀）。
- 也接受 URL 片段 `job/team/job/app/job/deploy`，服务端归一化。
- 拒绝：空串、`..`、以 `/` 开头、含 `?` / `#`、超过 512 字符。

### 1.3 构建编号

`buildNumber?: number | "lastBuild" | "lastSuccessfulBuild" | "lastFailedBuild" |
"lastCompletedBuild" | "lastStableBuild" | "lastUnstableBuild"`，默认 `lastBuild`。
关键字对应的构建不存在时返回 `BUILD_NOT_FOUND`（不是空对象）。

### 1.4 返回信封

每个工具返回：

```jsonc
{
  "content": [{ "type": "text", "text": "中文摘要（首句结论）" }],
  "structuredContent": { /* 工具专属 schema */ },
  "isError": false
}
```

- 成功响应统一带 `environment` 与 `jenkinsVersion`（便于模型区分两套环境）。
- 列表统一 `{ items, total, hasMore, nextOffset? }`。
- 失败：`isError: true`，`structuredContent: { code, message, hint, retryable, environment }`，
  文本首行形如 `ENV_NOT_FOUND: 未知环境 "prod"`。

### 1.5 上限

| 限制 | 默认 | 配置项 |
|:---|:---|:---|
| 列表单页条数 | 50 | `limits.maxListItems`（硬上限 500） |
| 日志单次字节 | 64 KiB | `limits.maxLogBytes` |
| 日志单次扫描 | 64 MiB | `limits.maxScanBytes` |
| 配置 XML | 256 KiB | 固定 |
| 产物下载 | 50 MiB | `limits.maxArtifactMb` |
| base64 内联返回 | 5 MiB | 固定 |

---

## 2. discovery（2）

### 2.1 `jenkins_list_environments`

- **toolset / 模式**：`discovery` / `read-only`
- **注解**：`readOnlyHint:true, idempotentHint:true`
- **用途**：让模型知道"能操作哪些环境"，是所有对话的第一步。
- **上游**：无（纯本地配置视图，不联网、不返回凭证）

无入参（只返回当前进程已启用并校验通过的环境）。

```jsonc
{
  "defaultEnvironment": "default",
  "environments": [
    {
      "name": "default", "label": "开发环境", "aliases": ["dev", "development", "开发"],
      "baseUrl": "https://jenkins.example.com",
      "authType": "apiToken",
      "allowTrigger": true, "requireConfirm": false,
      "jenkinsVersion": "2.479.1", "reachable": true
    }
  ]
}
```

> `jenkinsVersion` / `reachable` 来自最近一次探测的缓存，可能为空；不确定时是 `null`，不是猜测值。

### 2.2 `jenkins_probe_environment`

- **toolset / 模式**：`discovery` / `read-only`
- **注解**：`readOnlyHint:true, idempotentHint:true`
- **用途**：连通性、身份、版本、插件能力一次性体检。
- **上游**：`GET /api/json`（取头）、`GET /whoAmI/api/json`、`GET /crumbIssuer/api/json`、
  按需 `wfapi` / `testReport` / `injectedEnvVars` / `pluginManager`

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认环境 | |
| `deep` | boolean | `false` | `true` 时额外探测插件相关能力（多发 2–4 个请求） |
| `job` | string | — | `deep` 时用于探测 `wfapi` 的样例任务 |

```jsonc
{
  "environment": "test",
  "baseUrl": "https://jenkins-test.example.com",
  "jenkinsVersion": "2.387.1",
  "profile": "legacy",
  "sessionId": "session-efgh5678",
  "latencyMs": 128,
  "auth": { "authenticated": true, "user": "jenkins-bot", "authorities": ["authenticated"] },
  "capabilities": {
    "whoAmI": true, "crumb": true, "pipeline": true,
    "testReport": false, "injectedEnv": false, "pluginManager": false
  },
  "problems": [{ "code": "CAPABILITY_UNSUPPORTED", "message": "未安装 junit 插件，测试报告不可用" }]
}
```

**错误**：`AUTH_FAILED` / `TLS_ERROR` / `TIMEOUT` / `ENV_NOT_FOUND`。

---

## 3. jobs（7）

### 3.1 `jenkins_list_projects`

- **toolset / 模式**：`jobs` / `read-only`
- **用途**：列出"项目"= 视图 / 文件夹 / 顶层分组（设计 D7）。
- **上游**：`GET /api/json?tree=views[name,url],jobs[_class,name,url]`，`includeJobCount` 时补 `GET /view/{n}/api/json?tree=jobs[name]`

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `kinds` | `("view"\|"folder"\|"root")[]` | 全部 | 过滤类型 |
| `includeJobCount` | boolean | `false` | 是否统计每个项目的任务数（多发 N 个请求） |
| `limit` | number | `100` | 上限 500 |

```jsonc
{ "items": [
    { "kind": "view", "name": "all", "path": "all", "url": "https://.../view/all/", "jobCount": 42 },
    { "kind": "folder", "name": "payment", "path": "payment", "url": "https://.../job/payment/" }
  ], "total": 2, "environment": "default", "jenkinsVersion": "2.479.1" }
```

### 3.2 `jenkins_list_jobs`

- **toolset / 模式**：`jobs` / `read-only`
- **用途**：列任务，最常见的入口。
- **上游**：`GET /api/json?tree=jobs[_class,name,url,color]`（或 folder 下的 `GET /job/a/job/b/api/json?tree=jobs[...]`）

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `folder` | string | 根 | 限定某个文件夹 |
| `recursive` | boolean | `false` | 递归展开子文件夹 |
| `nameContains` | string | — | 名称包含（不区分大小写） |
| `status` | `"success"\|"failure"\|"running"\|"unstable"\|"disabled"\|"any"` | `any` | 按最近构建状态过滤 |
| `includeLastBuild` | boolean | `true` | 是否补最近构建（按切片并发补查） |
| `limit` / `offset` | number | `50` / `0` | 服务端切片 |
| `refresh` | boolean | `false` | 跳过任何缓存（当前列表不缓存，保留兼容） |

```jsonc
{ "items": [
    { "name": "deploy", "fullName": "payment/deploy", "type": "pipeline", "url": "https://.../job/payment/job/deploy/",
      "status": "failure", "building": false,
      "lastBuild": { "number": 128, "result": "FAILURE", "timestamp": "2026-12-08T22:14:03+08:00", "durationMs": 184000 } }
  ], "total": 1, "hasMore": false, "nextOffset": null }
```

**错误**：`JOB_NOT_FOUND`（folder 不存在）、`FORBIDDEN`。

### 3.3 `jenkins_search_jobs`

- **toolset / 模式**：`jobs` / `read-only`
- **用途**：任务多时按名字/描述找。
- **上游**：复用 `jenkins_list_jobs` 的轻量全集 + 本地匹配；`fields` 含 `description` 时按 slice 补查

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `query` | string | — | 必填 |
| `fields` | `("name"\|"description")[]` | `["name"]` | 匹配字段 |
| `regex` | boolean | `false` | 是否按正则 |
| `limit` | number | `50` | |

```jsonc
{ "items": [{ "fullName": "payment/deploy", "type": "pipeline", "url": "..." }],
  "total": 3, "truncated": false }
```

**错误**：`INVALID_ARGUMENT`（正则非法）。

### 3.4 `jenkins_get_job`

- **toolset / 模式**：`jobs` / `read-only`
- **上游**：`GET /job/a/job/b/api/json?tree=...`（`parameterDefinitions`、`healthReport`、`scm`、`property`、`builds{0,N}`）

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `include` | `("parameters"\|"health"\|"scm"\|"triggers"\|"recentBuilds")[]` | `["parameters","health","recentBuilds"]` | 按需取，减少请求体积 |

```jsonc
{
  "name": "deploy", "fullName": "payment/deploy", "type": "pipeline",
  "url": "https://.../job/payment/job/deploy/",
  "description": "支付服务部署", "buildable": true, "disabled": false, "inQueue": false,
  "status": "failure", "building": false,
  "parameters": [{ "name": "BRANCH", "type": "StringParameterDefinition", "defaultValue": "main" }],
  "health": [{ "score": 60, "description": "构建稳定性: 60%" }],
  "lastBuild": { "number": 128, "result": "FAILURE", "timestamp": "...", "durationMs": 184000 },
  "recentBuilds": [ { "number": 128, "result": "FAILURE" } ]
}
```

### 3.5 `jenkins_get_job_parameters`

- **toolset / 模式**：`jobs` / `read-only`
- **上游**：`GET .../api/json?tree=property[_class,parameterDefinitions[name,description,type,defaultParameterValue[value],choices]]`

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `refresh` | boolean | `false` | 跳过 60s 缓存 |

```jsonc
{ "job": "payment/deploy", "parameterized": true,
  "parameters": [
    { "name": "BRANCH", "type": "StringParameterDefinition", "defaultValue": "main", "trim": false },
    { "name": "ENV", "type": "ChoiceParameterDefinition", "choices": ["dev", "test"] }
  ] }
```

> 无参任务返回 `{ "parameterized": false, "parameters": [] }`，不报错。

### 3.6 `jenkins_get_job_env`

- **toolset / 模式**：`jobs` / `read-only`
- **用途**：回答"这个任务用哪些环境变量/参数"。
- **分层取源**（按顺序，命中即用，不命中则说明原因）：

| source | 端点 | 依赖 | 说明 |
|:---|:---|:---|:---|
| `parameters` | `.../api/json?tree=property[...]` | 无 | 构建参数定义（所有类型可用） |
| `injected` | `GET /job/x/{n}/injectedEnvVars/api/json` | `envinject` | 最近一次构建注入的实际变量 |
| `jobConfig` | `GET /job/x/config.xml` | 无 | 解析 `<envVars>` / `EnvironmentVariablesNodeProperty` |
| `system` | `GET /systemInfo` | 管理员 | 全局环境变量（仅 `full` 模式） |

> **实测（2.479.1 + 当前账号）**：`injectedEnvVars` 返回 404（即使任务上有 `EnvInjectJobProperty`），
> `config.xml` 返回 403（缺 `Job/ExtendedRead`）。因此 `auto` 口径下实际只能拿到 `parameters`。
> 工具必须如实返回 `supported:false` + 原因，不能把参数当作环境变量。

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `buildNumber` | number \| 关键字 | `lastBuild` | `injected` 源使用 |
| `sources` | `("parameters"\|"injected"\|"jobConfig"\|"system")[]` | `["parameters","injected"]` | 指定取源；`jobConfig`/`system` 需显式请求且预期失败 |
| `includeValues` | boolean | `true` | `false` 时只返回变量名 |

```jsonc
{
  "job": "payment/deploy", "buildNumber": 128,
  "sources": [
    { "source": "parameters", "supported": true, "variables": [
        { "name": "BRANCH", "value": "main", "masked": false } ] },
    { "source": "injected", "supported": false, "reason": "该构建未产生注入变量（未安装 envinject 或为 Pipeline 任务）" }
  ],
  "merged": { "BRANCH": "main" }
}
```

**关键约束**：拿不到就返回 `supported:false` + `reason`，**绝不编造**。Pipeline 任务的 `environment {}`
块不通过 REST 暴露，此时 `injected` 与 `jobConfig` 都会是 `supported:false`。

### 3.7 `jenkins_get_job_config`

- **toolset / 模式**：`admin` / `full`（当前账号无 `Job/ExtendedRead`，默认不注册）
- **上游**：`GET /job/a/job/b/config.xml`

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `redactSecrets` | boolean | `true` | 掩码 `<password>` / `<token>` / `credentialsId` |
| `maxBytes` | number | `262144` | 超出截断并置 `truncated:true` |

```jsonc
{ "job": "payment/deploy", "format": "xml", "redacted": true, "truncated": false,
  "xml": "<flow-definition>...<credentialsId>***</credentialsId>...</flow-definition>" }
```

**错误**：`FORBIDDEN`（无 `Job/ExtendedRead`；实测该账号即为此情况）。

---

## 4. builds（8）

### 4.1 `jenkins_list_builds`

- **toolset / 模式**：`builds` / `read-only`
- **上游**：`GET /job/x/api/json?tree=builds[number,result,building,timestamp,duration,displayName,url,actions[...]]{0,N}`

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `limit` / `offset` | number | `20` / `0` | |
| `result` | `"SUCCESS"\|"FAILURE"\|"UNSTABLE"\|"ABORTED"\|"IN_PROGRESS"` | — | 过滤 |
| `since` / `until` | string(ISO) | — | 时间范围 |
| `includeParameters` | boolean | `false` | 补 `ParametersAction` |

```jsonc
{ "items": [{ "number": 128, "result": "FAILURE", "building": false,
   "timestamp": "2026-12-08T22:14:03+08:00", "durationMs": 184000, "url": "..." }],
  "total": 128, "hasMore": true, "nextOffset": 20 }
```

### 4.2 `jenkins_get_build`

- **toolset / 模式**：`builds` / `read-only`
- **上游**：`GET /job/x/{n}/api/json?tree=...`（`actions[causes,parameters]`、`changeSet`、`artifacts`）

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `buildNumber` | number \| 关键字 | `lastBuild` | |
| `include` | `("causes"\|"parameters"\|"changes"\|"artifacts")[]` | `["causes","parameters"]` | |

```jsonc
{ "number": 128, "result": "FAILURE", "building": false, "url": "...",
  "timestamp": "2026-12-08T22:14:03+08:00", "durationMs": 184000, "estimatedDurationMs": 200000,
  "displayName": "#128", "description": null,
  "causes": [{ "type": "user", "userId": "jenkins-bot", "shortDescription": "由用户 jenkins-bot 启动" }],
  "parameters": [{ "name": "BRANCH", "value": "main" }] }
```

### 4.3 `jenkins_get_build_log`

- **toolset / 模式**：`builds` / `read-only`
- **用途**：默认只取尾部；检索在服务端做。
- **上游**：`tail`/`range` → `GET /job/x/{n}/logText/progressiveText?start=N`（头 `X-Text-Size` / `X-More-Data`）；
  `search` → `GET /job/x/{n}/consoleText`
- **游标语义**：`start` / `nextStart` 是**原始日志偏移**（`X-Text-Size`），与返回文本长度无关；
  已结束构建没有 `X-More-Data`，按 `false` 处理。实测证据见 [`api-mapping.md`](./api-mapping.md) C2/C3。

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `buildNumber` | number \| 关键字 | `lastBuild` | |
| `mode` | `"tail"\|"range"\|"search"` | `tail` | |
| `maxBytes` | number | `65536` | 单次返回上限 |
| `start` | number | — | `range` 必填 |
| `query` | string | — | `search` 必填 |
| `regex` | boolean | `false` | `search` 时按正则 |
| `contextLines` | number | `3` | `search` 命中上下文 |
| `maxMatches` | number | `20` | `search` 上限 |
| `stripAnsi` | boolean | `true` | 去 ANSI 转义 |

```jsonc
// mode=tail
{ "buildNumber": 128, "mode": "tail", "encoding": "utf-8",
  "content": "...最后一段...", "rawCursorEnd": 28157,
  "startOffset": 21857, "nextStart": 28157, "hasMore": false, "truncated": true }
```

```jsonc
// mode=search
{ "buildNumber": 128, "mode": "search",
  "matches": [{ "charOffset": 8123456, "lineNo": 1203, "text": "ERROR: connection refused" }],
  "scannedChars": 16033012, "truncated": false }
```

**错误**：`MISSING_QUERY`（search 缺 query）、`MISSING_START`（range 缺 start）、`BUILD_NOT_FOUND`。

### 4.4 `jenkins_get_build_stages`

- **toolset / 模式**：`builds` / `read-only`
- **上游**：`GET /job/x/{n}/wfapi/describe`（需 `workflow-api`）

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `buildNumber` | number \| 关键字 | `lastBuild` | |

```jsonc
{ "supported": true, "status": "FAILED",
  "stages": [
    { "id": "3", "name": "编译", "status": "SUCCESS", "durationMs": 42000,
      "startTime": "2026-12-08T22:14:05+08:00", "endTime": "2026-12-08T22:14:47+08:00" },
    { "id": "7", "name": "部署", "status": "FAILED", "durationMs": 12000 }
  ] }
```

```jsonc
// 插件缺失
{ "supported": false, "stages": [],
  "reason": "该环境未安装 workflow-api 插件，或该任务不是 Pipeline",
  "hint": "可改用 jenkins_get_build_log 的 search 模式定位失败步骤" }
```

### 4.5 `jenkins_get_build_tests`

- **toolset / 模式**：`builds` / `read-only`
- **上游**：`GET /job/x/{n}/testReport/api/json`（需 `junit`）

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `buildNumber` | number \| 关键字 | `lastBuild` | |
| `onlyFailures` | boolean | `true` | 只回失败用例 |
| `limit` | number | `50` | |

```jsonc
{ "supported": true, "total": 120, "passed": 117, "failed": 3, "skipped": 0,
  "durationMs": 8300,
  "cases": [{ "suite": "PaymentServiceTest", "name": "testRefund", "status": "FAILED",
              "durationMs": 120, "errorDetails": "Expected 200 but was 500" }] }
```

### 4.6 `jenkins_trigger_build`

- **toolset / 模式**：`builds` / `standard`
- **注解**：`readOnlyHint:false, destructiveHint:false, idempotentHint:false`
- **上游**：`GET .../api/json?tree=property[...]` → `POST /job/x/build` 或 `POST /job/x/buildWithParameters`
- **流程**：参数校验 → （可选）确认令牌 → 触发 → 解析 `Location` → （可选）等待入队

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `params` | `Record<string, string\|number\|boolean\|string[]>` | `{}` | 构建参数 |
| `useDefaults` | boolean | `false` | 允许对缺失参数使用默认值 |
| `dryRun` | boolean | `false` | 只校验与预览，不发 POST |
| `waitForStartMs` | number | `0` | `>0` 时轮询队列直到拿到构建号（上限 30000） |
| `confirmToken` | string | — | `requireConfirm` 环境的第二次调用凭证 |

```jsonc
// 正常触发
{ "queued": true, "queueId": 4711, "queueUrl": "https://.../queue/item/4711/",
  "buildNumber": 129, "buildUrl": "https://.../job/payment/job/deploy/129/",
  "endpoint": "buildWithParameters", "usedParameters": { "BRANCH": "main" } }
```

```jsonc
// requireConfirm 环境首次调用（不触发）
{ "queued": false,
  "confirmation": {
    "required": true, "token": "eyJ...", "expiresAt": "2026-12-09T11:02:00+08:00",
    "preview": { "environment": "test", "job": "payment/deploy",
                 "params": { "BRANCH": "main" }, "endpoint": "buildWithParameters" } } }
```

```jsonc
// dryRun
{ "queued": false, "dryRun": true, "endpoint": "buildWithParameters",
  "wouldTrigger": { "job": "payment/deploy", "params": { "BRANCH": "main" } },
  "warnings": ["参数 DEPLOY_TARGET 未提供，将使用默认值 test"] }
```

**错误**：

| 码 | 场景 |
|:---|:---|
| `POLICY_DENIED` | 环境 `allowTrigger=false`，或当前 `read-only` |
| `UNKNOWN_PARAM` | 参数名不在定义内（附合法名单） |
| `MISSING_REQUIRED_PARAMS` | 缺必填且未 `useDefaults`（附缺失清单） |
| `NOT_PARAMETERIZED` | 对无参任务传了 `params` |
| `CONFIRM_REQUIRED` | 需要确认但未带 token |
| `CONFIRM_INVALID` | token 过期或参数不一致 |
| `QUEUE_TIMEOUT` | `waitForStartMs` 内未拿到构建号 |

### 4.7 `jenkins_stop_build`

- **toolset / 模式**：`builds` / `standard`
- **注解**：`readOnlyHint:false, destructiveHint:true, idempotentHint:false`
- **上游**：`GET /job/x/{n}/api/json?tree=building,result` → `POST /job/x/{n}/stop` → 再查一次

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填 |
| `buildNumber` | number | — | 必填，不接受 `lastBuild` |
| `reason` | string | — | 仅记录到审计日志 |

```jsonc
{ "stopped": true, "buildNumber": 128, "buildingAfter": false, "result": "ABORTED" }
```

**错误**：`BUILD_NOT_RUNNING`、`NOT_BUILD_OWNER`（开启 `strictOwnBuilds` 时）、`POLICY_DENIED`。

### 4.8 `jenkins_trigger_webhook`

- **toolset / 模式**：`builds` / `standard`（默认关闭，需环境 `allowWebhookTrigger`）
- **注解**：`readOnlyHint:false, destructiveHint:false, idempotentHint:false, openWorldHint:true`
- **上游**：`GET /job/x/config.xml` 或 `GET /job/x/api/json?tree=property[_class]`（检查 GitLab 触发器）→ `POST /project/{job}`

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` | string | — | 必填；Jenkins 任务 fullName，仅用于拼接 webhook 端点 |
| `repositoryUrl` | string | — | 必填；当前被推送仓库的 Git clone 地址（HTTP(S)/SSH），原样写入 `repository.url` 并解析仓库路径 |
| `gitlabBaseUrl` | string | — | `repositoryUrl` 为 SSH 时必填；GitLab Web 根地址，仅本次调用生效 |
| `sshRepositoryUrl` | string | — | 可选；SSH clone 地址，覆盖自动派生的 `git_ssh_url`，仓库路径必须与 `repositoryUrl` 一致 |
| `projectId` | number | — | 必填；GitLab 项目 ID |
| `pathWithNamespace` | string | 由 `repositoryUrl` 解析 | GitLab 项目路径；传入时必须与解析结果一致 |
| `branch` | string | `master` | 当前仓库分支；与 `ref` 同时传入时须一致 |
| `ref` | string | `refs/heads/{branch}` | 完整 Git ref，优先于 `branch` |
| `commitSha` | string | 随机 40 位 hex | |
| `userName` | string | `mcp-<8hex>` | payload 的 `user_name`，同时作为构建关联键 |
| `extraPayload` | object | — | 深合并其他字段；核心仓库字段不允许改写成不同值 |
| `dryRun` | boolean | `false` | 只返回请求摘要与 payload，不发 POST |
| `waitForBuildMs` | number | `0` | 轮询并关联构建号（上限 60s） |

HTTP(S) 地址示例（字段值使用占位地址）：

```jsonc
{
  "environment": "test",
  "job": "group/job",
  "repositoryUrl": "https://git.example.com/group/project.git",
  "projectId": 123,
  "branch": "main"
}
```

SSH 地址示例：

```jsonc
{
  "environment": "test",
  "job": "group/job",
  "repositoryUrl": "ssh://git@git.example.com:2222/group/project.git",
  "gitlabBaseUrl": "https://git.example.com",
  "projectId": 123,
  "branch": "main"
}
```

payload 生成规则：

- HTTP(S) 地址：`repository.url` 与 `git_http_url` 使用传入地址，`web_url`/`homepage` 去掉 `.git`；`git_ssh_url` 默认按 `git@<host>:<path>.git` 派生，可由 `sshRepositoryUrl` 覆盖；
- SSH 地址：`repository.url` 与 `git_ssh_url` 使用传入地址（`sshRepositoryUrl` 可覆盖 `git_ssh_url`），HTTP/Web 字段由 `gitlabBaseUrl` + 项目路径派生；
- `project.git_ssh_url` 与 `repository.git_ssh_url` 始终存在且为非空地址（gitlab-plugin 的 CauseData 要求 sourceRepoSshUrl 非空）；
- `project.path_with_namespace` 至少包含 `namespace/project` 两段，`job` 不参与仓库字段推导；
- `branch` 与 `ref` 同时传入时，`ref` 必须等于 `refs/heads/{branch}`；
- `extraPayload` 合并后再次校验，核心仓库字段被改写为不同值时拒绝发送。

**错误**：

| 码 | 场景 |
|:---|:---|
| `WEBHOOK_DISABLED` | 环境未开启 `allowWebhookTrigger` |
| `WEBHOOK_UNSUPPORTED` | 任务无 GitLab 触发器，或 webhook 端点不存在 |
| `WEBHOOK_BAD_PARAM` | 仓库地址缺失/非法、SSH 缺 `gitlabBaseUrl`、`sshRepositoryUrl` 非法或路径不一致、`pathWithNamespace` 不一致、`projectId` 非正整数、`branch`/`ref` 不一致、`extraPayload` 改写核心字段 |
| `WEBHOOK_AUTH_FAILED` | 401/403（secret 不匹配） |
| `WEBHOOK_BAD_PAYLOAD` | Jenkins 对 webhook 返回 4xx/5xx |
| `WEBHOOK_REDIRECT` | 301/302（webhook 地址必须使用 https） |
| `WEBHOOK_TIMEOUT` | `waitForBuildMs` 内未关联到构建 |

---

## 5. artifacts（2，默认关闭）

### 5.1 `jenkins_list_artifacts`

- **toolset / 模式**：`artifacts` / `read-only`
- **上游**：`GET /job/x/{n}/api/json?tree=artifacts[fileName,relativePath]`

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` / `buildNumber` | | `lastBuild` | |

```jsonc
{ "items": [{ "fileName": "app.tar.gz", "relativePath": "dist/app.tar.gz",
              "url": "https://.../artifact/dist/app.tar.gz", "sizeBytes": null }],
  "total": 1 }
```

> Jenkins 的 artifacts 接口不含大小；需要大小时在下载时从 `Content-Length` 取。

### 5.2 `jenkins_download_artifact`

- **toolset / 模式**：`artifacts` / `read-only`（落盘时视为写副作用）
- **上游**：`GET /job/x/{n}/artifact/{relativePath}`

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `job` / `buildNumber` | | `lastBuild` | |
| `relativePath` | string | — | 必填，来自 list 结果 |
| `saveTo` | string | — | 目标路径，必须在 `allowedDownloadDirs` 内 |
| `maxBytes` | number | `limit` | 上限 |

```jsonc
{ "fileName": "app.tar.gz", "relativePath": "dist/app.tar.gz", "sizeBytes": 1048576,
  "contentType": "application/gzip", "sha256": "9f2c...", "savedTo": "/home/u/Downloads/app.tar.gz" }
```

**错误**：`PATH_NOT_ALLOWED`、`TOO_LARGE`、`NOT_FOUND`。

---

## 6. queue（2，默认关闭）

### 6.1 `jenkins_list_queue`

- **上游**：`GET /queue/api/json?tree=items[id,task[name,url],why,stuck,inQueueSince,blocked,params,executable[number,url]]`

| 参数 | 类型 | 默认 |
|:---|:---|:---|
| `environment` | string | 默认 |
| `limit` | number | `50` |

```jsonc
{ "items": [{ "id": 4711, "taskName": "payment/deploy", "why": "等待可用执行器",
              "stuck": false, "inQueueSince": "2026-12-09T10:01:02+08:00", "blocked": true }],
  "total": 1 }
```

### 6.2 `jenkins_cancel_queue_item`

- **模式**：`queue` / `standard`，`destructiveHint:true`
- **上游**：`POST /queue/cancelItem?id={id}`

| 参数 | 类型 | 说明 |
|:---|:---|:---|
| `environment` | string | 默认 |
| `queueId` | number | 必填 |

```jsonc
{ "cancelled": true, "queueId": 4711 }
```

**错误**：`NOT_FOUND`（条目已被消费）、`FORBIDDEN`。

---

## 7. nodes（2，默认关闭）

### 7.1 `jenkins_list_nodes`

- **上游**：`GET /computer/api/json?tree=computer[displayName,offline,temporarilyOffline,offlineCause,assignedLabels[name],numExecutors,executors[idle]]`

| 参数 | 类型 | 默认 |
|:---|:---|:---|
| `environment` | string | 默认 |
| `includeOffline` | boolean | `true` |

```jsonc
{ "items": [{ "name": "linux-builder-1", "displayName": "linux-builder-1", "offline": false,
              "numExecutors": 4, "busyExecutors": 2, "idleExecutors": 2,
              "labels": ["linux", "docker"] }], "total": 1 }
```

### 7.2 `jenkins_get_node`

- **上游**：`GET /computer/{name}/api/json?tree=...`

| 参数 | 类型 | 说明 |
|:---|:---|:---|
| `environment` | string | 默认 |
| `name` | string | 必填，`(built-in)` 表示主节点 |

```jsonc
{ "name": "linux-builder-1", "offline": false, "numExecutors": 4,
  "executors": [{ "idle": false, "currentBuild": { "jobName": "payment/deploy", "number": 128 } }],
  "labels": ["linux", "docker"] }
```

---

## 8. admin（2，仅 full）

### 8.1 `jenkins_list_plugins`

- **上游**：`GET /pluginManager/api/json?depth=1`

| 参数 | 类型 | 默认 |
|:---|:---|:---|
| `environment` | string | 默认 |
| `filter` | string | —（名称包含） |
| `onlyUpdates` | boolean | `false` |
| `limit` | number | `200` |

```jsonc
{ "items": [{ "shortName": "workflow-api", "longName": "Pipeline: API",
              "version": "1292.v27d8cc3e2602", "enabled": true, "hasUpdate": false }],
  "total": 87 }
```

**错误**：`FORBIDDEN`（无 Overall/Administer）→ 返回 `supported:false` + 提示。

### 8.2 `jenkins_get_system_info`

- **上游**：`GET /systemInfo`（HTML，需解析）或 `/api/json` 的 `systemMessage`

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认 | |
| `sections` | `("systemProperties"\|"environmentVariables"\|"plugins")[]` | `["systemProperties"]` | |

```jsonc
{ "jenkinsVersion": "2.479.1", "javaVersion": "17.0.11",
  "systemProperties": { "hudson.model.DirectoryBrowserSupport.CSP": "..." } }
```

> `systemInfo` 是 HTML 页面，解析用固定表格结构；结构变化时降级为 `supported:false`，不硬解析。

---

## 9. 需求映射

| 需求（原始描述） | 工具 | 说明 |
|:---|:---|:---|
| 获取项目列表 | `jenkins_list_projects` | 视图/文件夹/顶层分组 |
| 获取任务列表 | `jenkins_list_jobs` / `jenkins_search_jobs` | |
| 获取任务详情 | `jenkins_get_job` | 参数、健康、SCM、触发器 |
| 获取任务环境变量 | `jenkins_get_job_env` | 参数 + 注入变量 + 配置解析，分层降级 |
| 触发任务构建 | `jenkins_trigger_build` | 参数校验、dryRun、确认令牌 |
| 任务构建记录 | `jenkins_list_builds` / `jenkins_get_build` | |
| 获取任务构建日志 | `jenkins_get_build_log` | tail / range / search |
| 停止任务构建 | `jenkins_stop_build` | |
| 扩展：阶段 | `jenkins_get_build_stages` | |
| 扩展：测试报告 | `jenkins_get_build_tests` | |
| 扩展：产物 | `jenkins_list_artifacts` / `jenkins_download_artifact` | |
| 扩展：队列 | `jenkins_list_queue` / `jenkins_cancel_queue_item` | |
| 扩展：节点 | `jenkins_list_nodes` / `jenkins_get_node` | |
| 扩展：环境体检 | `jenkins_list_environments` / `jenkins_probe_environment` | |
| 扩展：管理员 | `jenkins_list_plugins` / `jenkins_get_system_info` | 仅 full |

---

## 10. 可见性矩阵

| 工具 | read-only | standard | full | 默认 toolset 开启 |
|:---|:---:|:---:|:---:|:---:|
| `jenkins_list_environments` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_probe_environment` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_list_projects` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_list_jobs` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_search_jobs` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_get_job` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_get_job_parameters` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_get_job_env` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_get_job_config` | ❌ | ❌ | ✅ | ❌ |
| `jenkins_list_builds` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_get_build` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_get_build_log` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_get_build_stages` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_get_build_tests` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_trigger_build` | ❌ | ✅ | ✅ | ✅ |
| `jenkins_trigger_webhook` | ❌ | ✅ | ✅ | ✅ |
| `jenkins_stop_build` | ❌ | ✅ | ✅ | ✅ |
| `jenkins_list_artifacts` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_download_artifact` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_list_queue` | ✅ | ✅ | ✅ | ✅ |
| `jenkins_cancel_queue_item` | ❌ | ✅ | ✅ | ✅ |
| `jenkins_list_nodes` | ✅ | ✅ | ✅ | ❌ |
| `jenkins_get_node` | ✅ | ✅ | ✅ | ❌ |
| `jenkins_list_plugins` | ❌ | ❌ | ✅ | ❌ |
| `jenkins_get_system_info` | ❌ | ❌ | ✅ | ❌ |

- `read-only` = 18 个；`standard` = 21 个；`full` = 24 个。
- 默认 toolset 为 `discovery,jobs,builds,artifacts,queue`（5 组 20 个工具）；`nodes` 与 `admin` 需显式开启。
- 默认 5 组下的三档：`read-only` 16 / `standard` 19 / `full` 19；全量 6 组才是 18 / 21 / 24。
