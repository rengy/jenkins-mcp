# Changelog

## 0.1.0 (2026-12-09)

M1 骨架：

- 多环境自动发现（`JENKINS_MCP_*` 与 `JENKINS_MCP_{ENV}_*`）、可选配置文件合并
- 双传输：stdio 与 Streamable HTTP（`POST /mcp`、`GET /healthz`、Bearer）
- 2 个 discovery 工具：`jenkins_list_environments`、`jenkins_probe_environment`
- 配置校验、环境解析、错误映射、日志脱敏
- `--dry-run` / `--print-tools` / `--probe-env`
