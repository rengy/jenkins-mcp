# M1 验收记录

| 项 | 内容 |
|:---|:---|
| 日期 | 2026-12-09 |
| 范围 | M1 骨架：配置/多环境/双传输/错误模型 + 2 个 discovery 工具 |
| 环境 | 开发 `https://jenkins.example.com`（2.479.1） |
| 凭证 | 取自运行进程环境的 `JENKINS_BASE_URL` / `JENKINS_USER` / `JENKINS_API_TOKEN`；未写入任何文件、未出现在输出中 |
| 版本 | 0.1.0 |

---

## 1. 构建与静态检查

| 检查 | 结果 |
|:---|:---|
| `npm run lint`（biome） | ✅ 0 error、0 warning |
| `npm run typecheck`（tsc strict） | ✅ 通过 |
| `npm run test`（vitest） | ✅ 34 个用例全部通过（4 个文件） |
| `npm run build`（tsc） | ✅ 产出 `dist/` |

测试覆盖：

| 文件 | 用例数 | 覆盖点 |
|:---|:---:|:---|
| `test/unit/config-discovery.test.ts` | 13 | 默认/自定义环境发现、别名、保留名、缺变量提示、环境级覆盖、baseUrl 归一化、legacy 回退、ENVIRONMENTS 过滤、ENV_REQUIRED、HTTP 令牌校验 |
| `test/unit/environment-resolver.test.ts` | 6 | 默认/显式/大小写/别名/未知环境/客户端复用 |
| `test/unit/jenkins-client.test.ts` | 11 | 版本与 profile、whoAmI、404 降级、401/403 错误映射、Basic 认证头、`profileFor` 边界 |
| `test/unit/tool-registry.test.ts` | 4 | 工具注册、toolset 门控、read-only 可见性、清单注解 |

---

## 2. 配置与多环境

**无配置时的报错**（`jenkins-mcp --dry-run`）：

```
valid: false
problems: [{"code":"CONFIG_ERROR","message":"未发现任何 Jenkins 环境",
            "hint":"至少设置 JENKINS_MCP_BASE_URL / JENKINS_MCP_USER / JENKINS_MCP_API_TOKEN，或 JENKINS_MCP_CONFIG"}]
exit code: 2
```

**两套环境发现**（`default` + `test`）：

```
valid: true
sources: {"environments":{"default":"env","test":"env"}}
default  https://jenkins.example.com  jenkins-bot  token=***  requireConfirm=false  source=env
test     https://jenkins.example.com  jenkins-bot  token=***  requireConfirm=true   source=env
```

- 命名约定生效：`JENKINS_MCP_TEST_BASE_URL` → 环境 `test`。
- 环境级开关生效：`JENKINS_MCP_TEST_REQUIRE_CONFIRM=true` → `test.policy.requireConfirm=true`。
- Token 在 `--dry-run` 中为 `***`。

---

## 3. 真机探测

`jenkins-mcp --probe-env default`：

```json
{
  "environment": "default",
  "baseUrl": "https://jenkins.example.com",
  "jenkinsVersion": "2.479.1",
  "profile": "mid",
  "sessionId": "session-abcd1234",
  "latencyMs": 527,
  "auth": { "authenticated": true, "user": "jenkins-bot", "authorities": ["<信息安全小组>", "authenticated", "<部门>"] },
  "capabilities": { "whoAmI": true, "crumb": true },
  "problems": []
}
```

- 第二次冷启动探测 175 ms（同一网络、连接复用后）。
- `X-Jenkins` 定档 `2.479.1 → mid` 与设计一致。
- `whoAmI`、`crumbIssuer` 均可用；与 `compat.md` §2.1 的结论一致。

---

## 4. MCP 协议（stdio）

用脚本拉起 `npx tsx src/index.ts` 并按 JSON-RPC 交互：

| 步骤 | 结果 |
|:---|:---|
| `initialize`（客户端请求 2026-07-28） | ✅ 协商为 `2025-11-25`，`serverInfo: jenkins-mcp/0.1.0` |
| `tools/list` | ✅ 返回 `jenkins_list_environments`、`jenkins_probe_environment` |
| `tools/call` `jenkins_list_environments` | ✅ "共 2 个环境，默认 default" + 两行环境摘要 |
| `tools/call` `jenkins_probe_environment{environment:"test"}` | ✅ "环境 test 可达：Jenkins 2.479.1（profile=mid），耗时 139ms；身份：jenkins-bot" |

stdout 只有 JSON-RPC；日志全部走 stderr（`server.start` / `transport.ready`）。

---

## 5. MCP 协议（Streamable HTTP）

启动：`jenkins-mcp --transport http --host 127.0.0.1 --port 8971`，`JENKINS_MCP_HTTP_TOKEN=***`。

| 请求 | 结果 |
|:---|:---|
| `GET /healthz` | ✅ `{"status":"ok","version":"0.1.0","transport":"http","uptime_s":2,"defaultEnvironment":"default","environments":["default"],"tools":2}` |
| `POST /mcp` 无 Authorization | ✅ 401 |
| `POST /mcp` 带 Bearer + `initialize` | ✅ `event: message` + `data: {...protocolVersion:"2025-11-25"...}` |
| 非回环监听缺令牌 | ✅ 启动即拒绝（配置校验，见单测） |

---

## 6. 已知限制（M1 有意为之）

| 项 | 说明 | 计划 |
|:---|:---|:---|
| 工具只有 2 个 | 仅 discovery；任务/构建/日志/触发在 M2–M3 | M2 |
| 密码 + crumb 会话模式 | 当前只支持 API Token / Bearer / 匿名 | M3 |
| 代理（`ProxyAgent`） | 依赖 `HTTPS_PROXY` 的代码尚未接 | M2 |
| 请求级凭证头 | 配置项已解析，中间件未实现 | M3（HTTP 多租户） |
| `test` 环境 | 本轮用同一 URL 伪装第二套环境，验证"多环境管道"；真实 2.387.1 待 Token | 拿到 Token 后补 |
| 启动探测 | 设计上不探测，`--probe-env` 与工具调用才连 | 保持 |

---

## 7. 下一步（M2）

- `jobs` 6 个工具：`list_projects` / `list_jobs` / `search_jobs` / `get_job` / `get_job_parameters` / `get_job_env`
- `builds` 5 个只读工具：`list_builds` / `get_build` / `get_build_log` / `get_build_stages` / `get_build_tests`
- 落地 `tree` 白名单、分页切片、URL 归一化（`http://` → `baseUrl`）
- 日志分块：`X-Text-Size` 游标 + console notes 剥离（见 `api-mapping.md` C2）
