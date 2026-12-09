# Changelog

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
