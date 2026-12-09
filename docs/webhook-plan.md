# GitLab Webhook 触发构建：方案规划

| 项 | 内容 |
|:---|:---|
| 状态 | v0.1 已实施并**真机验证通过**（开发环境 `mbdp/jenkins-mcp-webhook-smoke2`，构建 #2 SUCCESS） |
| 日期 | 2026-12-09 |
| 背景 | 测试环境账号无 `Job/Build`，API 触发 403；GitLab webhook 以 SYSTEM 身份触发，实测可用 |
| 关联 | [`design.md`](./design.md)、[`tools.md`](./tools.md)、[`compat.md`](./compat.md) §2.2 |

---

## 1. 实测事实（可作为设计前提）

| 事实 | 证据 |
|:---|:---|
| API 触发受 `Job/Build` 限制 | `POST /job/mbd/job/010.mbd-common-v3/build` → 403 `rengy is missing the Job/Build permission` |
| Webhook 以 SYSTEM 触发 | 完整 payload → 构建 `#2362`，cause 为 `GitLabWebHookCause` |
| Webhook 不要求请求者权限 | 同一账号、同一 job，webhook 200 并出构建，API 却 403 |
| payload 必须完整 | 缺 `repository`/`project` 字段 → 500；完整结构 → 200 |
| 地址必须 https | `http://…/project/…` → 301；GitLab 的 POST 在 301 后可能降级为 GET |
| 端点只接受 POST | `GET /project/…` → 404 |
| secret token 未知 | 带 dummy `X-Gitlab-Token` 也返回 200，说明该 job 可能未配 secret |

> 结论：webhook 是一条**独立于用户权限**的触发通道，价值与风险都来自这一点。

---

## 2. 目标与非目标

### 2.1 目标

| 编号 | 目标 |
|:---|:---|
| G1 | 在账号无 `Job/Build` 时，仍能通过 webhook 触发（作为显式备选通道） |
| G2 | 支持传参：分支/ref、commit、触发者名、project 标识，必要时可覆盖整个 payload |
| G3 | 可模拟：`dryRun` 返回将发送的请求；单测用 MockAgent；真机有明确步骤 |
| G4 | 不破坏现有 API 触发：默认仍走 `/build`，webhook 是显式可选项 |
| G5 | 可关联到具体构建：返回 `buildNumber`，而不是只回一个 200 |

### 2.2 非目标

| 编号 | 非目标 |
|:---|:---|
| N1 | 不自动把 403 降级成 webhook（等于静默提权） |
| N2 | 不暴露 webhook secret token（只从环境/文件读） |
| N3 | 不替代 API 触发，也不改变现有 `trigger_build` 的语义 |
| N4 | 不实现 GitLab 侧配置（webhook 注册、secret 设置） |
| N5 | 不支持 merge request / tag / note 等其它 GitLab 事件（v1 只做 push） |

---

## 3. 方案对比

| 方案 | 做法 | 优点 | 缺点 |
|:---|:---|:---|:---|
| **A** 扩展现有工具 | `jenkins_trigger_build` 增加 `mode: "api" \| "webhook"` | 工具数量不增；调用方只记一个名字 | 语义混杂：权限模型、返回结构、失败原因都不同；注解无法表达"这条可能绕过权限" |
| **B** 新增工具 | `jenkins_trigger_webhook` | 语义清晰；可单独注解/门控/审计；不影响现有工具 | 多一个工具；需要额外文档 |
| **C** 403 自动回退 | 捕获 `FORBIDDEN` 后改发 webhook | 调用方无感 | **不可接受**：把"没权限"静默变成"绕过权限"，审计与预期全乱 |

**推荐 B**：新增 `jenkins_trigger_webhook`。

理由：

1. 权限模型不同（SYSTEM vs 用户），必须在工具描述与注解里讲清楚；
2. 失败模式不同（301/500/payload 校验），需要独立错误码；
3. 可以按环境单独开（`allowWebhookTrigger`），默认关闭，避免"人人可绕过 Job/Build"；
4. 现有 `trigger_build` 保持不变，回归风险最低。

---

## 4. 工具契约（推荐方案 B）

### 4.1 基本信息

| 项 | 值 |
|:---|:---|
| 名称 | `jenkins_trigger_webhook` |
| toolset / 模式 | `builds` / `standard`（但默认被环境策略禁用） |
| 注解 | `readOnlyHint:false, destructiveHint:false, idempotentHint:false, openWorldHint:true` |

### 4.2 入参

| 参数 | 类型 | 默认 | 说明 |
|:---|:---|:---|:---|
| `environment` | string | 默认环境 | |
| `job` | string | — | 任务 fullName，用于推导 webhook 路径与默认值 |
| `ref` | string | `refs/heads/{branch}` | 完整 ref；与 `branch` 二选一 |
| `branch` | string | 任务默认分支（取不到则 `main`） | 便捷参数 |
| `commitSha` | string | 随机 40 位 hex | `after`/`checkout_sha` |
| `userName` | string | `mcp-<8hex>` | 进入 GitLab payload 的 `user_name`，**同时作为关联键** |
| `projectId` | number | `1` | payload 的 `project_id`/`project.id` |
| `pathWithNamespace` | string | 由 `job` 推导 | payload 的 `project.path_with_namespace` |
| `extraPayload` | object | `{}` | 深合并进 payload，用于补字段/覆盖 |
| `dryRun` | boolean | `false` | 只返回将发送的请求，不发 POST |
| `waitForBuildMs` | number | `0` | `>0` 时轮询并关联出 `buildNumber`（上限 60s） |

### 4.3 返回

```jsonc
{
  "endpoint": "https://jenkins.test.fzyun.io/project/mbd/010.mbd-common-v3",
  "httpStatus": 200,
  "buildNumber": 2362,          // waitForBuildMs>0 时
  "matchedBy": "cause:GitLabWebHookCause:Started by GitLab push by mcp-1a2b3c4d",
  "payloadHash": "sha256:…",    // 审计用，不含敏感信息
  "warnings": ["未配置 secret token，请求未带 X-Gitlab-Token"]
}
```

`dryRun` 返回：

```jsonc
{
  "dryRun": true,
  "endpoint": "https://…/project/mbd/010.mbd-common-v3",
  "method": "POST",
  "headers": { "X-Gitlab-Event": "Push Hook", "Content-Type": "application/json", "X-Gitlab-Token": "***" },
  "payload": { /* 完整 GitLab push 结构 */ }
}
```

### 4.4 错误码

| 码 | 触发 | hint |
|:---|:---|:---|
| `WEBHOOK_DISABLED` | 环境未开 `allowWebhookTrigger` | 打开配置或改用 `trigger_build` |
| `WEBHOOK_UNSUPPORTED` | 任务没有 `GitLabConnectionProperty`，或路径推导失败 | 该任务未接 GitLab 触发 |
| `WEBHOOK_AUTH_FAILED` | 401/403（secret 不匹配） | 检查 `GITLAB_WEBHOOK_TOKEN` |
| `WEBHOOK_BAD_PAYLOAD` | 400/500（payload 字段不全） | 用 `dryRun` 对比，或补 `extraPayload` |
| `WEBHOOK_REDIRECT` | 301/302 | webhook 地址必须用 https |
| `WEBHOOK_TIMEOUT` | `waitForBuildMs` 内未关联到构建 | 稍后用 `list_builds` 查 |

---

## 5. Payload 构造

### 5.1 实测必需字段

最小可用结构（缺 `repository` 或 `project` 会 500）：

```jsonc
{
  "object_kind": "push",
  "event_name": "push",
  "before": "0000000000000000000000000000000000000000",
  "after": "<commitSha>",
  "ref": "refs/heads/master",
  "checkout_sha": "<commitSha>",
  "user_id": 1,
  "user_name": "mcp-1a2b3c4d",
  "user_username": "mcp-1a2b3c4d",
  "user_email": "mcp@example.com",
  "project_id": 1,
  "project": {
    "id": 1,
    "name": "<job 名>",
    "web_url": "<pathWithNamespace 的 GitLab 地址>",
    "path_with_namespace": "<pathWithNamespace>",
    "default_branch": "<branch>",
    "git_http_url": "…",
    "git_ssh_url": "…",
    "namespace": "mbd",
    "visibility_level": 0,
    "ci_config_path": null
  },
  "repository": { "name": "<job 名>", "url": "…", "git_http_url": "…", "git_ssh_url": "…" },
  "commits": [{ "id": "<commitSha>", "message": "triggered by jenkins-mcp", "author": { "name": "jenkins-mcp" } }],
  "total_commits_count": 1
}
```

### 5.2 参数映射

| 入参 | payload 字段 |
|:---|:---|
| `branch` / `ref` | `ref` |
| `commitSha` | `after`、`checkout_sha`、`commits[0].id` |
| `userName` | `user_name`、`user_username` |
| `projectId` | `project_id`、`project.id` |
| `pathWithNamespace` | `project.path_with_namespace`、`project.web_url`（拼 GitLab 基地址） |
| `extraPayload` | 深合并（后者覆盖） |

### 5.3 与真实 push 的差异

模拟 payload 与真实 GitLab push 不可能完全一致（缺真实 commit 列表、diff 等）。**只用于验证触发链路**，不应当作"模拟一次真实提交"。

---

## 6. 构建关联（response 没有 body）

webhook 返回 200 时没有 `Location`，必须自己找构建。推荐：

1. 每次调用生成唯一 `userName = mcp-<8hex>`；
2. POST 后轮询 `GET /job/{job}/api/json?tree=builds[number,actions[causes[shortDescription]]]{0,5}`；
3. 匹配 `GitLabWebHookCause.shortDescription == "Started by GitLab push by mcp-<8hex>"`；
4. 命中即返回 `buildNumber`，超时返回 `WEBHOOK_TIMEOUT`（构建可能稍后才出现）。

备选：比较调用前后的 `lastBuild.number`，但并发 push 时会误判，只作为降级。

---

## 7. 安全模型

| 风险 | 对策 |
|:---|:---|
| **提权**：webhook 以 SYSTEM 触发，绕过 `Job/Build` | 环境级 `allowWebhookTrigger`，**默认 false**；工具描述首句写明 |
| 误触发 | 复用 `requireConfirm`：首次返回确认令牌，二次调用才发 |
| 触发洪水 | `JENKINS_MCP_WEBHOOK_MIN_INTERVAL_MS`（同 job 最小间隔，默认 0）与审计 |
| secret 泄漏 | 只从 `GITLAB_WEBHOOK_TOKEN` 读；`dryRun` 与日志掩码 |
| 冒充他人 | `userName` 默认自动生成，禁止传入已有真实用户名（可选黑名单） |
| SSRF | webhook 地址只能由 `baseUrl` + `/project/` 拼出，不接受任意 URL |

审计行：

```jsonc
{ "event": "audit.webhook_trigger", "env": "test", "job": "…", "ref": "refs/heads/master",
  "payloadHash": "sha256:…", "userName": "mcp-1a2b3c4d", "httpStatus": 200, "buildNumber": 2362 }
```

---

## 8. 配置项（拟）

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `JENKINS_MCP_{ENV}_ALLOW_WEBHOOK_TRIGGER` | `false` | 是否允许该环境走 webhook 触发 |
| `JENKINS_MCP_{ENV}_GITLAB_WEBHOOK_TOKEN` | 空 | secret token；设置后带 `X-Gitlab-Token` |
| `JENKINS_MCP_{ENV}_GITLAB_BASE_URL` | 由 `pathWithNamespace` 推导 | 仅用于填 payload 的 `web_url` |
| `JENKINS_MCP_WEBHOOK_MIN_INTERVAL_MS` | `0` | 同 job 最小间隔 |

---

## 9. 如何模拟（三层）

### 9.1 离线：`dryRun`

```jsonc
// tools/call jenkins_trigger_webhook { job: "mbd/010.mbd-common-v3", branch: "master", dryRun: true }
{ "dryRun": true, "endpoint": "https://…/project/mbd/010.mbd-common-v3",
  "headers": { "X-Gitlab-Event": "Push Hook", "X-Gitlab-Token": "***" },
  "payload": { ... } }
```

不发请求、不产生构建；用于核对字段与路径。

### 9.2 单测：MockAgent

- 断言 POST 的 URL、`X-Gitlab-Event`、`X-Gitlab-Token` 是否存在；
- 断言 payload 含 `project` / `repository` / `commits`（缺一不可）；
- 覆盖 301 → `WEBHOOK_REDIRECT`、403 → `WEBHOOK_AUTH_FAILED`、500 → `WEBHOOK_BAD_PAYLOAD`；
- 关联逻辑：mock `builds[...]` 返回带 `GitLabWebHookCause` 的构建。

### 9.3 真机：需要"带 GitLab trigger 的 mbdp job"

| 前提 | 说明 |
|:---|:---|
| 任务必须是 GitLab 触发 | 自建 `mbdp/...` job 需在 Jenkinsfile 或 job 配置里加 GitLab trigger（需要配置写权限） |
| 或复用已有 job | 如 `mbd/010.mbd-common-v3`，但它不在 `mbdp` 下，按仓库测试规约需你明确授权 |
| 会真实排队构建 | 每个 push payload 产生一次构建（本次实测 4 次推送产生 4 个串行构建） |

建议的真机步骤：

1. `dryRun` 核对；
2. `waitForBuildMs=60000` 发一次 `refs/heads/master`；
3. 校验返回的 `buildNumber` 与 cause；
4. 观察构建结束后清理排队（需 `Job/Cancel`）。

---

## 10. 兼容性

| 版本 | 状态 |
|:---|:---|
| 2.387.1（测试） | ✅ 完整 payload 可触发；插件类名 `GitLabWebHookCause` |
| 2.479.1（开发） | ⏳ 未验证；需确认是否装 gitlab-plugin、触发方式是否一致 |
| 2.58x | ⏳ 未验证 |

检测方式：读任务的 `property[_class]`，包含 `com.dabsquared.gitlabjenkins.connection.GitLabConnectionProperty`
才认为可能支持；否则返回 `WEBHOOK_UNSUPPORTED`（不猜测）。

---

## 11. 实施步骤（确认后）

| 步骤 | 内容 | 估时 |
|:---|:---|:---:|
| 1 | `webhook-payload.ts`：payload 构造 + 路径推导 + 校验 | 0.3 人日 |
| 2 | `webhook-client.ts`：POST、301/403/500 映射、secret header | 0.2 人日 |
| 3 | 关联逻辑：唯一 userName + 轮询 cause | 0.3 人日 |
| 4 | 配置与策略：`allowWebhookTrigger`、confirm 复用、审计 | 0.3 人日 |
| 5 | 工具注册 + 单测 + dryRun | 0.3 人日 |
| 6 | 真机验证（需授权 job） | 0.3 人日 |

合计约 **1.7 人日**。

---

## 12. 待确认

| 编号 | 问题 | 选项 | 建议 |
|:---|:---|:---|:---|
| W1 | 新工具 vs 扩展现有工具 | A. 新增 `jenkins_trigger_webhook`<br>B. `trigger_build` 加 `mode` | A |
| W2 | 默认是否开启 | A. 默认关，按环境显式开<br>B. 默认开 | A |
| W3 | 是否有 webhook secret token | A. 有，提供变量名<br>B. 没有 | 有则带上 |
| W4 | 真机验证目标 | A. 自建 `mbdp` job（需加 GitLab trigger）<br>B. 复用 `mbd/010.mbd-common-v3`（越出 mbdp 规约，需授权） | A |
| W5 | 是否需要 `waitForBuildMs` 关联 | A. 需要，默认 30s<br>B. 不需要，只回 200 | A |
