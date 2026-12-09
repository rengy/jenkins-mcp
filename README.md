# jenkins-mcp

把 Jenkins 的 REST API 收敛成一组契约稳定、按环境隔离、按风险分级的 MCP 工具：
既能 `npx` 本地起，也能内网 HTTP 常驻给团队共用；兼容 2.387.1 / 2.479.1 / 2.58x+。

> **当前状态：`0.1.0` 已发布到 npm；`main` 分支包含尚未发布的 `0.1.1` 变更。**
> 25 个工具（21 只读 + 触发/停止/取消 + webhook 触发），96 个单测通过，
> 开发环境（2.479.1）真机验证。验收记录：[M1](docs/m1-acceptance.md) · [M2](docs/m2-acceptance.md) · [M3](docs/m3-acceptance.md) · [M4](docs/m4-acceptance.md)。

## 设计文档

| 文档 | 内容 |
|:---|:---|
| [docs/design.md](docs/design.md) | 总体设计：目标、竞品分析、14 项关键决策、架构、多环境模型、传输、配置、安全、里程碑、风险 |
| [docs/tools.md](docs/tools.md) | 工具契约：24 个工具的参数、返回、错误码、需求映射与可见性矩阵 |
| [docs/api-mapping.md](docs/api-mapping.md) | 工具 → Jenkins 接口映射：主表 + 逐工具端点 + 12 条实测校准 |
| [docs/compat.md](docs/compat.md) | 版本差异：2.387.1 / 2.479.1 / 2.58x 实测画像、端点矩阵、插件依赖、10 个坑 |
| [docs/dependencies.md](docs/dependencies.md) | 三方依赖：运行时 6 个、开发 8 个、不引入清单、出品方与发布坐标 |
| [docs/configuration.md](docs/configuration.md) | 配置与多环境：启动必填项、全部环境变量、配置文件、解析算法、隔离与缓存 |
| [docs/m1-acceptance.md](docs/m1-acceptance.md) | M1 验收记录：构建/测试/真机探测/stdio/HTTP 的实测结果 |
| [docs/m2-acceptance.md](docs/m2-acceptance.md) | M2 验收记录：13 个工具的实测耗时、日志分块、降级行为 |
| [docs/m3-acceptance.md](docs/m3-acceptance.md) | M3 验收记录：写操作的安全路径、确认令牌与策略 |
| [docs/m4-acceptance.md](docs/m4-acceptance.md) | M4 验收记录：管理员只读工具与 24 工具全貌 |
| [docs/webhook-plan.md](docs/webhook-plan.md) | 规划：通过 GitLab webhook 触发构建（新工具、payload 构造、安全与模拟方案） |
| [docs/m5-acceptance.md](docs/m5-acceptance.md) | M5 验收：webhook 工具的单测、dryRun 与真机阻塞点 |
| [docs/release.md](docs/release.md) | 发布流程：tag 规则、首次发布与 OIDC 可信发布配置 |

## 目标环境

| 环境 | 地址 | 版本 | 状态 |
|:---|:---|:---|:---|
| 开发 | `https://jenkins.devx.fzyun.io` | 2.479.1 | 已 EOL（2025-02-05），建议升到 2.479.3 |
| 测试 | `https://jenkins.test.fzyun.io` | 2.387.1 | 已 EOL（2023-05-31），建议排期升级 |
| 主流参照 | — | 2.580.3（LTS）/ 2.593（weekly） | Java 21+ |

## 能力概览

**已实现（M2）**

- 多环境：`JENKINS_MCP_BASE_URL/USER/API_TOKEN`（默认环境）与 `JENKINS_MCP_{ENV}_*`（自定义环境）自动发现
- 双传输：stdio 与 Streamable HTTP（`POST /mcp`、`GET /healthz`、Bearer 鉴权）
- 25 个工具：
  - discovery 2：`list_environments`、`probe_environment`
  - jobs 6：`list_projects`、`list_jobs`、`search_jobs`、`get_job`、`get_job_parameters`、`get_job_env`
  - builds 8：5 个只读 + `trigger_build`（校验/dryRun/确认）、`stop_build`、`trigger_webhook`（默认关闭）
  - artifacts 2：`list_artifacts`、`download_artifact`（落盘白名单 + sha256）
  - queue 2：`list_queue`、`cancel_queue_item`
  - nodes 2：`list_nodes`、`get_node`（需显式开启 nodes）
  - admin 3：`get_job_config`、`list_plugins`、`get_system_info`（full 模式）
- 日志：`X-Text-Size` 游标、console notes 剥离、tail 自适应窗口、search 走 `consoleText`
- 基础设施：`ProxyAgent` 代理（`--https-proxy` / `HTTPS_PROXY`，支持 `NO_PROXY`）、HTTP 请求级凭证头（默认关闭）
- 自检：`--dry-run`、`--print-tools`、`--probe-env <name>`

**规划（后续）**

- 基础设施：`ProxyAgent`、请求级凭证头、密码 + crumb 会话加固
- 测试环境 2.387.1 回归、专用冒烟 job 的真实触发/停止验收
- 三档模式：全量 18 / 21 / 24；默认 5 组（discovery/jobs/builds/artifacts/queue）下 16 / 19 / 19
- 版本适配：`X-Jenkins` 定档 + 插件能力探测 + 缺失降级，不写版本分支
- 日志：默认只取尾部，服务端检索；游标用 `X-Text-Size` 原始偏移，返回 `nextStart`
- URL 归一化：Jenkins 返回的 `url` 是 `http://`，统一按 `baseUrl` 改写

## 用法

```bash
# 本地免安装
npx -y @fzdz/jenkins-mcp@latest

# 全局安装
npm i -g @fzdz/jenkins-mcp && jenkins-mcp

# HTTP 常驻
jenkins-mcp --transport http --host 0.0.0.0 --port 8971 --auth-token-env JENKINS_MCP_HTTP_TOKEN
```

多环境**只靠环境变量**就能跑，不需要配置文件：

```bash
# 默认环境（名为 default）
export JENKINS_MCP_BASE_URL="https://jenkins.devx.fzyun.io"
export JENKINS_MCP_USER="rengy"
export JENKINS_MCP_API_TOKEN="<dev token>"

# 自定义环境 test / stage
export JENKINS_MCP_TEST_BASE_URL="https://jenkins.test.fzyun.io"
export JENKINS_MCP_TEST_USER="rengy"
export JENKINS_MCP_TEST_API_TOKEN="<test token>"
export JENKINS_MCP_TEST_REQUIRE_CONFIRM="true"

jenkins-mcp
```

命名规则：`JENKINS_MCP_{ENV}_BASE_URL` 定义环境 `{ENV}`（小写），配套 `_USER` 与 `_API_TOKEN`。
配置文件可选，只在需要 `label`/`aliases` 时补，完整规则见
[docs/configuration.md](docs/configuration.md)。

> 包名已定为 `@fzdz/jenkins-mcp`（`bin` 仍为 `jenkins-mcp`）。`@fzdz` scope 尚未在公共 npm 建组织，
> 因此上面的 `npx` 命令**在发布前不可用**，请先用本地方式运行（见下）。

## 开发

```bash
npm install
npm run check        # biome + tsc + vitest
npm run build        # 产出 dist/

# 本地运行（等价于安装后的 jenkins-mcp）
npm run dev -- --help
node dist/index.js --dry-run
node dist/index.js --probe-env default
```

自检命令：

| 命令 | 作用 |
|:---|:---|
| `jenkins-mcp --dry-run` | 打印发现到的环境、来源与生效配置（Token 掩码） |
| `jenkins-mcp --print-tools` | 打印当前 mode/toolset 下注册的工具 |
| `jenkins-mcp --probe-env <name>` | 连一次目标环境，输出版本/身份/能力后退出 |

## 许可证

MIT。
