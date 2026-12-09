# M3 验收记录（写操作）

| 项 | 内容 |
|:---|:---|
| 日期 | 2026-12-09 |
| 范围 | `trigger_build`、`stop_build`、`cancel_queue_item` + 参数校验 / dryRun / 确认令牌 / 环境策略 |
| 环境 | 开发 `https://jenkins.devx.fzyun.io`（2.479.1） |
| 版本 | 0.3.0（未发版，版本号未再变更） |
| 工具数 | 22（19 只读 + 3 写） |

---

## 1. 安全检查（真机）

写操作对真实资源有副作用，本轮**只跑无副作用的路径**：

| 用例 | 参数 | 结果 |
|:---|:---|:---|
| dryRun 参数化任务 | `adp-git`，`{BRANCH:"branches"}`, `dryRun:true` | ✅ 返回 `buildWithParameters` + 参数，**未发 POST** |
| 未知参数 | `adp-git`，`{NOPE:"x"}` | ✅ `UNKNOWN_PARAM`，提示合法参数 `BRANCH` |
| 非参数化任务传参 | `cc_pubplatform`，`{X:"1"}` | ✅ `NOT_PARAMETERIZED` |
| 停止已结束构建 | `adp-git #15`（SUCCESS） | ✅ `BUILD_NOT_RUNNING`，未发 stop |
| 取消不存在的排队 | `queueId=999999999` | ✅ 404 → `NOT_FOUND` |

**未执行**（需要你确认冒烟任务后再做）：

- 真实触发一次构建（会在 Jenkins 上产生新构建）；
- 真实停止一个运行中的构建；
- 真实取消一个排队条目。

---

## 2. 单元测试覆盖（`test/unit/write-service.test.ts`，15 个用例）

| 场景 | 断言 |
|:---|:---|
| 参数化任务 | POST 走 `/buildWithParameters`，解析 `Location` → `queueId=77` |
| 非参数化任务 | POST 走 `/build`，`queueId=78` |
| dryRun | 只预览，`queued:false`，不发 POST |
| `requireConfirm` 首次 | 只返回 `confirmation.token`，不发 POST |
| 带正确令牌 | 携带 HMAC 令牌再触发成功 |
| 令牌参数不一致 | `CONFIRM_INVALID` |
| 未知参数 / 缺必填 / 非参数化 | 分别 `UNKNOWN_PARAM` / `MISSING_REQUIRED_PARAMS` / `NOT_PARAMETERIZED` |
| 环境策略 | `allowTrigger=false` → `POLICY_DENIED` |
| 停止：在跑 | 先查 `building`，POST stop，再查状态 → `ABORTED` |
| 停止：已结束 | `BUILD_NOT_RUNNING` |
| 取消排队 | POST `/queue/cancelItem?id=55` |
| 确认令牌 | 签名验证、篡改、参数不匹配、过期 |

---

## 3. 实现要点

- **参数校验顺序**：先判"是否参数化"，再判未知参数，再判必填，最后给默认值提醒。
- **端点选择**：参数化 → `buildWithParameters`；否则 → `build`。两者选错的后果（静默默认值 / `This build is not parameterized!`）都已规避。
- **dryRun**：只读参数定义并回预览，**不发任何 POST**。
- **确认令牌**：HMAC-SHA256（`env|job|paramsHash|exp`），TTL 120s，无状态；多副本只要 `JENKINS_MCP_CONFIRM_SECRET` 一致即可。
- **停止**：先查 `building`，已结束直接报 `BUILD_NOT_RUNNING`；`strictOwnBuilds` 时比对 `CauseAction.userId` 与 `whoAmI`。
- **crumb**：POST 遇到 `403 No valid crumb` 时，自动取 crumb + 会话 Cookie 重试一次（API Token 正常不触发）。
- **确认/策略错误码**：`CONFIRM_REQUIRED` / `CONFIRM_INVALID` / `POLICY_DENIED` / `NOT_BUILD_OWNER`。

---

## 4. 已知限制

| 项 | 说明 |
|:---|:---|
| `waitForStartMs` 轮询 | 500ms 间隔，最多 60s；超时报 `QUEUE_TIMEOUT`，可用 `queueId` 后续查询 |
| 参数类型 | 全部按字符串/字符串数组发送；`file` 参数（表单文件上传）不支持 |
| 真实冒烟 | 按仓库测试规约：**只在 `mbdp` 项目下、只操作自建的冒烟 job**；当前尚未创建该 job |
| 审计 | 写操作写 stderr 审计行；未落 `JENKINS_MCP_AUDIT_FILE` 文件（P2） |

---

## 5. 下一步

- 管理员只读：`list_plugins`、`get_system_info`（当前账号 403，需管理员）
- 基础设施：`ProxyAgent`、请求级凭证头、密码 + crumb 会话模式加固
- 测试环境 2.387.1 全量回归
- 专用冒烟 job + 真实触发/停止验收
