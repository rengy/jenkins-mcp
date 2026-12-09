# Changelog

## Unreleased

写操作（版本号未变更）：

- `trigger_build`：参数校验（未知/缺失/非参数化）、dryRun、确认令牌、队列号解析、可选等待构建号
- `stop_build`：先查 building，再 stop，回报停止后状态；`strictOwnBuilds` 校验触发者
- `cancel_queue_item`：取消未开跑的排队条目
- POST 遇 `403 No valid crumb` 自动刷新 crumb + 会话 Cookie 重试一次
- 测试：69 个用例（新增 15 个写操作与令牌用例）

## 0.3.0 (2026-12-09)

补齐剩余只读工具（共 19 个）：

- artifacts：`list_artifacts`、`download_artifact`（落盘白名单 + sha256 + 5 MiB base64 上限）
- queue：`list_queue`（阻塞原因、排队时长）
- nodes：`list_nodes`、`get_node`（执行器与标签）
- admin：`get_job_config`（full 模式、默认脱敏、403 返回 FORBIDDEN）
- 新增 `download` 配置（`JENKINS_MCP_DOWNLOAD_DIR` / `ALLOWED_DOWNLOAD_DIRS`）
- 测试：52 个用例（新增产物路径校验与 XML 脱敏）

## 0.2.0 (2026-12-09)

M2 只读主链：

- 新增 `jobs` 6 个工具：`list_projects` / `list_jobs` / `search_jobs` / `get_job` / `get_job_parameters` / `get_job_env`
- 新增 `builds` 5 个只读工具：`list_builds` / `get_build` / `get_build_log` / `get_build_stages` / `get_build_tests`
- 日志：`X-Text-Size` 游标、console notes 剥离、tail 窗口自适应扩展、search 走 `consoleText`
- DTO：`color` 解析、URL 归一化（http → baseUrl）、时间统一 ISO-8601（Asia/Shanghai）
- 路径：`fullName` ↔ `/job/a/job/b`、构建号白名单校验
- 测试：47 个用例（新增路径/DTO/时间/分页）

## 0.1.0 (2026-12-09)

M1 骨架：

- 多环境自动发现（`JENKINS_MCP_*` 与 `JENKINS_MCP_{ENV}_*`）、可选配置文件合并
- 双传输：stdio 与 Streamable HTTP（`POST /mcp`、`GET /healthz`、Bearer）
- 2 个 discovery 工具；`--dry-run` / `--print-tools` / `--probe-env`
