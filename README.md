# jenkins-mcp

[![npm](https://img.shields.io/npm/v/@fzdz/jenkins-mcp.svg)](https://www.npmjs.com/package/@fzdz/jenkins-mcp)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22.19-brightgreen.svg)](package.json)

把 Jenkins 的 REST API 收敛成一组**契约稳定、按环境隔离、按风险分级**的 MCP 工具。
既能 `npx` 本地起，也能内网 HTTP 常驻给团队共用；对 Jenkins 版本差异做能力探测与降级，
不写版本分支。

---

## 功能

- **25 个工具**：环境探测、任务与构建查询、日志、阶段、测试报告、产物下载、节点、队列，
  以及触发/停止/取消与 GitLab webhook 触发。
- **多环境**：默认环境 + 任意多个命名环境，环境之间凭证与策略隔离。
- **双传输**：stdio（本机客户端）与 Streamable HTTP（`POST /mcp`、`GET /healthz`、Bearer 鉴权）。
- **风险分级**：`read-only` / `standard` / `full` 三档模式，按工具集裁剪；写操作支持
  dryRun、确认令牌、触发者校验，webhook 触发默认关闭。
- **真实环境适配**：`X-Text-Size` 日志游标、console notes 剥离、tail 自适应窗口、
  `http://` URL 归一化、缺失端点降级为 `supported:false`。
- **基础设施**：出站代理（`NO_PROXY` 后缀/通配）、自签 CA、请求级凭证头、产物落盘白名单。

---

## 快速开始

需要 Node.js ≥ 22.19。

### 方式一：stdio（推荐，本机使用）

```json
{
  "mcpServers": {
    "jenkins": {
      "command": "npx",
      "args": ["-y", "@fzdz/jenkins-mcp"],
      "env": {
        "JENKINS_MCP_BASE_URL": "https://jenkins.example.com",
        "JENKINS_MCP_USER": "jenkins-bot",
        "JENKINS_MCP_API_TOKEN": "<your-api-token>"
      }
    }
  }
}
```

也可以全局安装：

```bash
npm i -g @fzdz/jenkins-mcp
jenkins-mcp --dry-run          # 查看发现到的环境与生效配置
```

### 方式二：HTTP 常驻（团队共享）

```bash
export JENKINS_MCP_HTTP_TOKEN="$(openssl rand -hex 32)"
jenkins-mcp --transport http --host 127.0.0.1 --port 8971 --path /mcp
```

- 端点：`POST /mcp`，健康检查：`GET /healthz`
- 鉴权：`Authorization: Bearer <token>`
- 监听非回环地址时必须设置令牌，否则拒绝启动（除非显式 `--allow-insecure-http`）

### 多环境

命名规则：`JENKINS_MCP_{ENV}_BASE_URL` 定义环境 `{ENV}`，配套 `_USER` 与 `_API_TOKEN`。

```bash
# 默认环境
export JENKINS_MCP_BASE_URL="https://jenkins.example.com"
export JENKINS_MCP_USER="jenkins-bot"
export JENKINS_MCP_API_TOKEN="<dev-token>"

# 环境 test
export JENKINS_MCP_TEST_BASE_URL="https://jenkins-test.example.com"
export JENKINS_MCP_TEST_USER="jenkins-bot"
export JENKINS_MCP_TEST_API_TOKEN="<test-token>"
export JENKINS_MCP_TEST_REQUIRE_CONFIRM="true"

jenkins-mcp
```

工具调用时传 `environment` 切换；`list_environments` 会列出所有环境及其策略。

---

## 配置

常用变量（完整清单见 [docs/deploy.md](docs/deploy.md)）：

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `JENKINS_MCP_BASE_URL` | — | 默认环境地址 |
| `JENKINS_MCP_USER` | — | 用户名 |
| `JENKINS_MCP_API_TOKEN` | — | API Token（优先于密码） |
| `JENKINS_MCP_DEFAULT_ENV` | `default` | 默认环境名 |
| `JENKINS_MCP_MODE` | `standard` | `read-only` / `standard` / `full` |
| `JENKINS_MCP_TOOLSETS` | 5 组 | `discovery,jobs,builds,artifacts,queue` |
| `JENKINS_MCP_HTTP_TOKEN` | — | HTTP Bearer 令牌 |
| `JENKINS_MCP_TIMEOUT_MS` | `30000` | 单次请求超时 |
| `JENKINS_MCP_DOWNLOAD_DIR` | `./downloads` | 产物落盘目录 |
| `JENKINS_MCP_HTTPS_PROXY` | 系统变量 | 出站代理 |
| `JENKINS_MCP_LABEL` / `_ALIASES` | — | 默认环境的展示名与别名（0.1.2+） |

每个环境的策略变量（前缀 `JENKINS_MCP_{ENV}_`）：

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `..._ALLOW_TRIGGER` | `true` | 允许触发构建 |
| `..._ALLOW_STOP` | `true` | 允许停止构建 |
| `..._ALLOW_WEBHOOK_TRIGGER` | `false` | 允许 GitLab webhook 触发 |
| `..._REQUIRE_CONFIRM` | `false` | 写操作需二次确认令牌 |
| `..._STRICT_OWN_BUILDS` | `false` | 只允许停止自己触发的构建 |
| `..._VERIFY_SSL` / `..._CA_FILE` | `true` / — | TLS 校验与自签 CA |
| `..._GITLAB_WEBHOOK_TOKEN` | — | GitLab webhook secret |
| `..._LABEL` / `..._ALIASES` | — | 环境展示名与别名（0.1.2+） |

### 模式与工具集

| 模式 | 可见工具 | 说明 |
|:---|:---:|:---|
| `read-only` | 16 | 只读，无写操作与管理员工具 |
| `standard` | 20 | 默认，含触发/停止/取消/webhook |
| `full` | 25 | 额外开放 admin 工具（配置、插件、系统信息） |

工具集：`discovery`、`jobs`、`builds`、`artifacts`、`queue`、`nodes`（需显式开启）、`admin`（仅 full）。

### 写操作安全

- `trigger_build`：参数校验 → `dryRun` 预览 → `requireConfirm` 环境二次确认 → 解析队列号；
- `stop_build`：先确认 `building`，`strictOwnBuilds` 校验触发者；
- `cancel_queue_item`：只能取消未开跑的排队条目；
- `trigger_webhook`：默认关闭；该通道由 Jenkins 插件以 SYSTEM 身份执行，开启需谨慎。

---

## 工具

### discovery（2）

| 工具 | 说明 |
|:---|:---|
| `jenkins_list_environments` | 列出可用环境、默认环境与策略 |
| `jenkins_probe_environment` | 探测可达性、版本、身份与能力 |

### jobs（6）

| 工具 | 说明 |
|:---|:---|
| `jenkins_list_projects` | 列出顶层目录/项目 |
| `jenkins_list_jobs` | 列出任务（可按目录、名称过滤） |
| `jenkins_search_jobs` | 按关键字搜索任务 |
| `jenkins_get_job` | 任务详情（状态、最近构建、健康度） |
| `jenkins_get_job_parameters` | 构建参数定义 |
| `jenkins_get_job_env` | 环境变量（`injectedEnvVars`，缺失时降级） |

### builds（8）

| 工具 | 说明 |
|:---|:---|
| `jenkins_list_builds` | 构建列表（分页、过滤） |
| `jenkins_get_build` | 单次构建详情与 cause |
| `jenkins_get_build_log` | 日志：head/tail/区间/搜索，游标基于 `X-Text-Size` |
| `jenkins_get_build_stages` | Pipeline 阶段（`wfapi`，缺失降级） |
| `jenkins_get_build_tests` | 测试报告（`testReport`，缺失降级） |
| `jenkins_trigger_build` | 触发构建（参数校验、dryRun、确认令牌） |
| `jenkins_stop_build` | 停止运行中的构建 |
| `jenkins_trigger_webhook` | 模拟 GitLab push 触发（默认关闭） |

#### `jenkins_trigger_webhook` 参数要点

| 参数 | 必填 | 说明 |
|:---|:---|:---|
| `job` | 是 | Jenkins 任务 fullName，仅用于拼接 webhook 端点 |
| `repositoryUrl` | 是 | 当前被推送仓库的 Git clone 地址（HTTP(S)/SSH），原样写入 `repository.url` 并用于解析仓库路径 |
| `gitlabBaseUrl` | `repositoryUrl` 为 SSH 时必填 | GitLab Web 根地址，用于生成 HTTP/Web 地址；仅本次调用生效 |
| `sshRepositoryUrl` | 否 | 可选；SSH clone 地址，覆盖自动派生的 `git_ssh_url`，仓库路径必须与 `repositoryUrl` 一致 |
| `projectId` | 是 | GitLab 项目 ID |
| `pathWithNamespace` | 否 | GitLab 项目路径；省略时由 `repositoryUrl` 解析，传入时必须一致 |
| `branch` / `ref` | 否 | 当前被推送仓库的分支；同时传入时必须一致 |
| `extraPayload` | 否 | 深合并其他 payload 字段；核心仓库字段不允许改写成不同值 |

`repositoryUrl` 为 HTTP(S) 地址时，自动派生 `git_ssh_url`（`git@<host>:<path>.git`），并始终写入 `project`/`repository` 两个 `git_ssh_url` 字段；实例 SSH 地址特殊时可用 `sshRepositoryUrl` 覆盖。

`dryRun: true` 返回完整 payload 及 `repository.url`、`repository.git_ssh_url`、`path_with_namespace`、`web_url` 摘要。完整契约见 [docs/tools.md](docs/tools.md)。

### artifacts / queue / nodes（6）

| 工具 | 说明 |
|:---|:---|
| `jenkins_list_artifacts` | 产物列表（大小、路径） |
| `jenkins_download_artifact` | 下载产物到白名单目录，返回 sha256 |
| `jenkins_list_queue` | 队列条目 |
| `jenkins_cancel_queue_item` | 取消未开跑的排队条目 |
| `jenkins_list_nodes` | 节点列表（仅显式开启 nodes） |
| `jenkins_get_node` | 节点详情 |

### admin（3，仅 full）

| 工具 | 说明 |
|:---|:---|
| `jenkins_get_job_config` | 任务 `config.xml`（默认脱敏） |
| `jenkins_list_plugins` | 插件清单（需 Overall/Administer） |
| `jenkins_get_system_info` | 系统属性/环境变量（需 Overall/Administer） |

---

## 部署

stdio 直接由客户端拉起；HTTP 常驻建议放在 TLS 之后，用 systemd 或容器运行。

```bash
# 自检
jenkins-mcp --dry-run
jenkins-mcp --print-tools
jenkins-mcp --probe-env default
curl -s http://127.0.0.1:8971/healthz
```

systemd、nginx、Docker 示例与完整环境变量清单见 [docs/deploy.md](docs/deploy.md)。

---

## 开发

```bash
npm install
npm run check     # biome + tsc + vitest
npm run build     # 产出 dist/
npm run dev -- --help
```

- 测试：`vitest`，123 个用例，覆盖客户端、配置发现、服务与工具契约；
- CI：`.github/workflows/ci.yml`（Node 22/24）、`security.yml`（CodeQL / 依赖审查 / audit）；
- 发布：tag `v*` 触发 `.github/workflows/publish.yml`，OIDC 可信发布 + provenance，见 [docs/release.md](docs/release.md)。

### 目录

```text
src/
  config/       配置发现与校验（环境变量 + 可选文件）
  jenkins/      HTTP 客户端、错误映射、DTO、日志与路径
  services/     业务服务（构建、任务、产物、队列、节点、写操作、webhook）
  tools/        MCP 工具定义与注册
  transports/   stdio 与 Streamable HTTP
  infra/        日志、代理、确认令牌
test/unit/      单元测试（MockAgent）
docs/           设计、契约、兼容性、部署、验收记录
```

---

## 文档

| 文档 | 内容 |
|:---|:---|
| [docs/design.md](docs/design.md) | 总体设计与关键决策 |
| [docs/tools.md](docs/tools.md) | 工具契约：参数、返回、错误码 |
| [docs/compat.md](docs/compat.md) | Jenkins 版本差异与降级策略 |
| [docs/configuration.md](docs/configuration.md) | 配置解析与多环境模型 |
| [docs/deploy.md](docs/deploy.md) | 部署与环境变量全表 |
| [docs/release.md](docs/release.md) | 发布与 OIDC 配置 |

---

## 许可证

[MIT](LICENSE)
