# Changelog

## 0.1.4（2026-12-26）

### Webhook 仓库字段修复
- `jenkins_trigger_webhook` 在 HTTP(S) 仓库地址下自动派生 `git_ssh_url`（`git@<host>:<path>.git`），始终写入 `project.git_ssh_url` 与 `repository.git_ssh_url`
- 修复 gitlab-plugin 因 `repository.git_ssh_url` 缺失触发 NPE、导致 webhook 返回 500 的问题
- 新增可选 `sshRepositoryUrl` 参数，用于覆盖自动派生的 SSH 地址（仓库路径必须与 repositoryUrl 一致）
- 两个 `git_ssh_url` 字段纳入 `extraPayload` 合并后的核心字段校验；dryRun 摘要增加 `repository.git_ssh_url`
- 更新单测与 README / `docs/tools.md`（123 个用例）

## 0.1.3（2026-12-23）

### Webhook 触发参数加固
- `jenkins_trigger_webhook` 必填 `repositoryUrl` 与 `projectId`，支持 HTTP(S)、`ssh://` 与 `git@host:path` 仓库地址
- SSH 地址需传调用级 `gitlabBaseUrl`（仅本次调用生效），自动派生 `git_http_url` / `web_url`；不再用 `job` 推导 GitLab 路径，不再默认 `projectId=1`
- `pathWithNamespace` 可选，传入时必须与 `repositoryUrl` 解析结果一致；`branch` 与 `ref` 同时传入时必须一致
- `extraPayload` 合并后复检核心仓库字段，不允许改写成与参数不同的值
- 新增 `WEBHOOK_BAD_PARAM` 错误码；dryRun 输出仓库字段摘要与 `payloadHash`
- 更新工具参数说明、README、`docs/tools.md` 与 `config.schema.json`

## 0.1.2（2026-12-09）

- 环境变量支持 `JENKINS_MCP_{ENV}_LABEL` / `JENKINS_MCP_{ENV}_ALIASES`（默认环境为 `JENKINS_MCP_LABEL` / `JENKINS_MCP_ALIASES`）
- 别名唯一性校验：与其他环境的名称/别名冲突时启动报错
- `list_environments` 文本同时展示 label 与别名
- 环境变量优先于配置文件里的 label/aliases

## 0.1.1（2026-12-09）

未发版阶段的功能累积：

### 多环境与传输
- 环境变量自动发现：`JENKINS_MCP_BASE_URL/USER/API_TOKEN` 与 `JENKINS_MCP_{ENV}_*`
- 可选配置文件按字段合并，环境变量优先
- stdio + Streamable HTTP（`/mcp`、`/healthz`、Bearer）
- 环境级策略：`allowTrigger` / `allowStop` / `requireConfirm` / `strictOwnBuilds`

### 只读工具（19）
- discovery 2：`list_environments`、`probe_environment`
- jobs 6：`list_projects`、`list_jobs`、`search_jobs`、`get_job`、`get_job_parameters`、`get_job_env`
- builds 5：`list_builds`、`get_build`、`get_build_log`、`get_build_stages`、`get_build_tests`
- artifacts 2：`list_artifacts`、`download_artifact`
- queue 1：`list_queue`；nodes 2：`list_nodes`、`get_node`
- admin 1：`get_job_config`

### 管理员只读（3，仅 full）
- `get_job_config`（默认脱敏）
- `list_plugins`、`get_system_info`（无管理员权限时降级为 supported:false）

### Webhook 触发（1，默认关闭）
- `trigger_webhook`：模拟 GitLab push payload 调用 `/project/{path}`，可按环境开启
- payload 构造、唯一 user_name 关联构建、301/403/500 错误映射、dryRun
- 开发环境真机验证：HTTP 200 → 构建 #2 SUCCESS，cause 关联成功

### 写操作（3）
- `trigger_build`：参数校验、dryRun、确认令牌、队列号解析、可选等待构建号
- `stop_build`：先查 building 再 stop；`strictOwnBuilds`
- `cancel_queue_item`

### 测试环境实测（2.387.1）
- 探测/读取/权限错误映射正常；`POST /build` 因账号缺 `Job/Build` 返回 403
- GitLab webhook：完整 push payload 可触发构建（#2362，GitLabWebHookCause）；字段不全时 500；http 地址 301

### 真机冒烟
- 在 `sandbox` 下自建探针 job：触发 → 拿到构建号 → 停止（ABORTED）；排队 → 取消 → 队列消失

### 基础设施
- 代理：`JENKINS_MCP_HTTPS_PROXY` / `--https-proxy`，支持 `NO_PROXY` 后缀与 `*` 通配；未绕过时用 `ProxyAgent`
- 请求级凭证（HTTP，默认关闭）：`--allow-request-credentials` + `x-jenkins-env` / `x-jenkins-url` / `x-jenkins-username` / `x-jenkins-token`
- 临时环境只允许 https、客户端缓存上限 20、按 url+user 隔离
- 日志：`X-Text-Size` 游标、console notes 剥离、tail 自适应窗口、search 走 `consoleText`
- DTO：color 解析、URL 归一化、ISO 时间
- 错误码：策略、参数校验、确认令牌、队列超时等
- 自检：`--dry-run` / `--print-tools` / `--probe-env`

## 0.1.0

首个公开发布版本（npm `@fzdz/jenkins-mcp`）：

- 多环境配置、stdio + Streamable HTTP 双传输
- 只读工具：discovery / jobs / builds / artifacts / queue / nodes / admin
- 写操作：触发、停止、取消排队（确认令牌与策略门控）
- 确认令牌、日志分块、DTO 归一化、错误码体系
