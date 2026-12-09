# M5 验收记录（GitLab Webhook 触发工具）

| 项 | 内容 |
|:---|:---|
| 日期 | 2026-12-09 |
| 范围 | 新增 `jenkins_trigger_webhook`（默认关闭，按环境开启） |
| 版本 | 0.1.0（未发版） |
| 工具总数 | 25 |

---

## 1. 实现内容

| 组件 | 说明 |
|:---|:---|
| `services/webhook-service.ts` | payload 构造、路径推导、POST、错误映射、构建关联 |
| `tools/builds/trigger-webhook.ts` | 工具契约、dryRun、参数映射 |
| 配置 | `ALLOW_WEBHOOK_TRIGGER`、`GITLAB_WEBHOOK_TOKEN`、`GITLAB_BASE_URL` |
| 错误码 | `WEBHOOK_DISABLED` / `WEBHOOK_UNSUPPORTED` / `WEBHOOK_AUTH_FAILED` / `WEBHOOK_BAD_PAYLOAD` / `WEBHOOK_REDIRECT` / `WEBHOOK_TIMEOUT` |

---

## 2. 单测（96 个用例，10 个文件）

webhook 相关：

| 用例 | 断言 |
|:---|:---|
| payload 必需字段 | 含 `project` / `repository` / `commits` / `ref` |
| ref 与 branch 优先级、extraPayload 深合并 | `ref` 生效；`project.id` 被覆盖 |
| endpoint 推导 | `https://host/project/team/app` |
| 未开启 | `WEBHOOK_DISABLED` |
| 无 GitLab 连接 | `WEBHOOK_UNSUPPORTED` |
| dryRun | 返回 headers/payload，不发 POST |
| 200 + 关联 | 匹配 `Started by GitLab push by mcp-test` → `buildNumber=8` |
| 403 / 500 / 301 | 分别 `WEBHOOK_AUTH_FAILED` / `WEBHOOK_BAD_PAYLOAD` / `WEBHOOK_REDIRECT` |

---

## 3. 真机

### 3.1 dryRun（测试环境 `team/sample-job`）

```text
dryRun：将 POST https://jenkins-test.example.com/project/team/sample-job
headers：content-type, X-Gitlab-Event
commitSha：f89cee…
payloadHash：sha256:…
```

- 任务属性检查通过（有 `GitLabConnectionProperty`）；
- **没有发 POST**，构建列表保持不变（#2362–#2365 均为此前 curl 实验产生，已全部 SUCCESS，队列为空）。

### 3.2 机制验证（此前 curl 实验）

完整 payload → 200 → 构建 #2362 `GitLabWebHookCause`、SUCCESS；字段不全 → 500。说明底层链路成立。

### 3.3 工具级真实 POST（开发环境 `sandbox/jenkins-mcp-webhook-smoke2`）

在开发环境 sandbox 下自建了带 GitLab trigger 的 pipeline（echo），用工具真实调用：

```text
jenkins_trigger_webhook { job: "sandbox/jenkins-mcp-webhook-smoke2", branch: "master", waitForBuildMs: 60000 }
→ HTTP 200，6364ms 关联到构建 #2
→ cause: Started by GitLab push by mcp-628d70c9
→ 构建 #2 SUCCESS（5.5s）
```

说明：端到端（payload → webhook → 构建 → cause 关联）全部打通。

### 3.4 关键实现细节：pipeline 的 trigger 必须写在 `properties` 里

顶层 `<triggers>` 对 WorkflowJob **无效**（会被忽略），正确写法：

```xml
<properties>
  <org.jenkinsci.plugins.workflow.job.properties.PipelineTriggersJobProperty>
    <triggers>
      <com.dabsquared.gitlabjenkins.GitLabPushTrigger plugin="gitlab-plugin@1.9.6">
        <triggerOnPush>true</triggerOnPush>
        <branchFilterType>All</branchFilterType>
        ...
      </com.dabsquared.gitlabjenkins.GitLabPushTrigger>
    </triggers>
  </org.jenkinsci.plugins.workflow.job.properties.PipelineTriggersJobProperty>
</properties>
```

另一个坑：`property[triggers[...]]` 在 JSON API 里**不返回** trigger 详情，`property[triggers]` 树是空的；
只能读 `config.xml` 或看 `builds[].actions.causes` 判断。因此工具的触发器检测改成：

1. 先读 `config.xml`（自己能配置的 job 可读），匹配 `GitLabPushTrigger`；
2. 403/404 时回退到 `property[_class]` 含 `GitLabConnectionProperty` 的启发式。

---

## 4. 环境差异与解决过程

| 事实 | 影响 / 处理 |
|:---|:---|
| 测试环境没有 `sandbox`（只有 其他顶层目录） | 测试环境无法按规约建 job；改在**开发环境**验证 |
| 开发环境有 `sandbox`，且 `jenkins-bot` 有 Job/Create | 自建 `jenkins-mcp-webhook-smoke2` 成功 |
| 第一次 XML 用顶层 `<triggers>` | trigger 被忽略（WorkflowJob 不认） |
| 第二次改用 `PipelineTriggersJobProperty` | trigger 生效，webhook 可触发 |
| `config.xml` 对自建 job 可读（200） | 可自查 trigger 是否写入 |

结论：开发环境已验证通过；测试环境因无 `sandbox` 且无 `Job/Build`，只做了 dryRun。

---

## 5. 已知限制

| 项 | 说明 |
|:---|:---|
| 只能 push 事件 | 不支持 merge request / tag |
| payload 是模拟的 | 不代表真实提交内容 |
| 关联构建依赖 cause 文案 | 插件文案变化会导致匹配失败（已用唯一 `userName` 降低风险） |
| secret token | 未配置时不带 `X-Gitlab-Token`，会在 warnings 提示 |

---

## 6. 遗留资源

| 资源 | 状态 |
|:---|:---|
| `team/sample-job` #2362–#2365 | 4 个构建，全部 SUCCESS（webhook 实验产生） |
| `sandbox/jenkins-mcp-webhook-smoke`（开发） | 已创建，无有效 trigger，可删除（需 `Job/Delete`） |
| `sandbox/jenkins-mcp-smoke` / `-smoke-queue`（开发） | M3 遗留探针 job，保留 |
