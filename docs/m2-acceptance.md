# M2 验收记录

| 项 | 内容 |
|:---|:---|
| 日期 | 2026-12-09 |
| 范围 | M2 只读主链：`jobs` 6 个 + `builds` 5 个只读工具 |
| 环境 | 开发 `https://jenkins.example.com`（2.479.1），真实凭证（未落盘） |
| 版本 | 0.2.0（基础）/ 0.3.0（追加只读批次） |
| 工具数 | 19（discovery 2 + jobs 6 + builds 5 + artifacts 2 + queue 1 + nodes 2 + admin 1） |

---

## 1. 静态检查与测试

| 检查 | 结果 |
|:---|:---|
| `npm run lint` | ✅ 无 error / warning |
| `npm run typecheck` | ✅ 通过 |
| `npm run test` | ✅ 47 个用例（5 个文件） |
| `npm run build` | ✅ |

新增测试：

| 文件 | 覆盖 |
|:---|:---|
| `test/unit/paths-dto.test.ts`（13） | fullName → URL 路径、`job/a/job/b` 形态、URL 编码、`..`/`?` 拒绝、构建号白名单、任务类型、color → status、URL 归一化、参数/触发原因解析、时间格式、分页 |

---

## 2. 真机调用（MCP stdio）

| 工具 | 参数 | 耗时 | 结果 |
|:---|:---|:---:|:---|
| `jenkins_list_jobs` | `folder=team, limit=3` | 336ms | ✅ 共 25 个任务，返回 3 个，含最近构建 |
| `jenkins_get_job` | `team/other-job` | 31ms | ✅ pipeline / success / 可构建 / 排队中 |
| `jenkins_get_job_parameters` | `team/sample-pipeline` | 23ms | ✅ 1 个参数 `BRANCH: TextParameterDefinition = master` |
| `jenkins_list_builds` | `sample-pipeline, limit=3` | 23ms | ✅ #15 SUCCESS，时间已转 `+08:00` |
| `jenkins_get_build` | `sample-pipeline, 15` | 51ms | ✅ 耗时 431543ms，触发者 `guzhaoming(顾兆铭)` |
| `jenkins_get_build_log` | `sample-pipeline, 15, tail, 400` | 69ms | ✅ 返回末尾 400 字符，`nextStart=28157` |
| `jenkins_get_build_stages` | `sample-pipeline, 15` | 29ms | ✅ 4 个阶段 `checkout/build/push/deploy` 全 SUCCESS |
| `jenkins_get_build_log` | `sample-pipeline, 15, search "Finished"` | 37ms | ✅ 命中 1 处，第 278 行 |
| `jenkins_get_job_env` | `team/other-job` | 46ms | ✅ `parameters` 可用；`injected` 返回 `supported:false` + 原因 |

---

## 3. 与实测校准的对应

| 校准项（`api-mapping.md`） | M2 的处理 | 验证 |
|:---|:---|:---|
| C1 URL 是 `http://` | `normalizeUrl()` 统一替换为 `baseUrl` | 返回链接均为 `https://` |
| C2 `X-Text-Size` 是原始偏移 | 游标只用该头；tail 按行对齐并自适应扩展窗口 | 64 KiB 窗口 → 可见文本 16310 字符 → 取末 400 |
| C3 结束构建无 `X-More-Data` | 缺失按 false | `hasMore=false` |
| C4 404 是 HTML | 按状态码映射，不解析 body | `get_build_tests` / `wfapi` 404 → `supported:false` |
| C5 EnvInject 端点可能 404 | 以端点可达性为准 | `injected` 返回 `supported:false` |
| C6 `config.xml` 403 | 捕获 403 → `supported:false` + 权限说明 | 未触发（jobConfig 未默认开启） |
| C9 队列 params 是字符串 | M3 处理 | — |
| C12 构建中 `duration=0`、`result=null` | `durationMs` 输出 `null`，`building` 单独字段 | `get_build` 正确 |

---

## 4. 实现要点

- **列表分页**：Jenkins 无服务端分页，先取轻量全集，服务端 `slice`，`includeLastBuild` 只对当前页补查（并发 4）。
- **递归遍历**：只在 `recursive=true` 时展开文件夹，深度上限 3、节点上限 2000，避免大实例打爆。
- **日志分块**：
  - `tail`：以 `X-Text-Size` 为游标，窗口从 64 KiB 起，可见文本不足时 ×4 扩展（最多 3 次）。
  - 起点按行对齐，避免从 console note 中间开始把 base64 喂给模型。
  - `search` 走 `consoleText`（渲染后、无 note），按 `maxScanBytes` 截断。
- **错误降级**：`wfapi` / `testReport` / `injectedEnvVars` / `config.xml` 的 404/403 都转成 `supported:false` + 原因，
  不让工具崩掉。

---

## 5. 已知限制

| 项 | 说明 |
|:---|:---|
| `get_job` 的 `scm` / `triggers` | 未实现，返回 `note` 说明 |
| 搜索描述字段 | 需逐任务补查，限制前 200 个候选 |
| 日志 `range` 模式 | 按字符偏移，受 console notes 影响（文档已说明） |
| 构建参数默认值类型 | 统一转字符串，复杂类型（`$class` 结构）保留原值 |

---

## 6. 下一步（M3）

- 写操作：`trigger_build` / `stop_build` / `cancel_queue_item`
- 参数校验 + `dryRun` + 确认令牌（`requireConfirm` 环境）
- crumb + 会话 Cookie（密码认证模式）
- 代理与请求级凭证头

---

## 7. 追加批次（0.3.0）：产物 / 队列 / 节点 / 配置

| 工具 | 参数 | 结果 |
|:---|:---|:---|
| `jenkins_list_queue` | `limit=3` | ✅ 12 项排队，首项 `#420524 cc_pubplatform：Build #1,955 is already in progress` |
| `jenkins_list_nodes` | `limit=3` | ✅ 22 个节点，含 `Built-In Node（0/0）` 与 Docker/Slave 代理 |
| `jenkins_get_node` | `journal_dev_builder` | ✅ 在线，执行器 0/1 忙 |
| `jenkins_list_artifacts` | `cc_pubplatform #1954` | ✅ 0 个产物（示例构建无产物，端点与映射正常） |
| `jenkins_download_artifact` | `relativePath="../etc/passwd"` | ✅ 正确拒绝：`PATH_NOT_ALLOWED` |
| `jenkins_get_job_config` | `sample-pipeline`（full 模式） | ✅ 返回 `FORBIDDEN` + 权限提示（账号无 `Job/ExtendedRead`，与 D15 一致） |

说明：

- `nodes` 与 `admin` 默认不启用，验证时分别用 `JENKINS_MCP_TOOLSETS=...,nodes` 与 `--mode full --toolsets admin`。
- 产物下载的落盘白名单、sha256、5 MiB base64 上限均已实现；本批次未找到带产物的构建，
  下载正例待后续有产物时补测。
- `get_job_config` 默认脱敏 `<password>` / `<token>` / `credentialsId`，单测覆盖。
