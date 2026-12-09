# M4 验收记录（管理员只读工具）

| 项 | 内容 |
|:---|:---|
| 日期 | 2026-12-09 |
| 范围 | `jenkins_list_plugins`、`jenkins_get_system_info`（`admin` toolset，仅 `full` 模式） |
| 环境 | 开发 `https://jenkins.example.com`（2.479.1） |
| 版本 | 0.1.0（未发版） |
| 工具总数 | 24（M5 后为 25） |

---

## 1. 真机结果

当前账号（`jenkins-bot`）无 `Overall/Administer`，两个工具都走降级路径：

| 工具 | 耗时 | 结果 |
|:---|:---:|:---|
| `jenkins_list_plugins` | 169ms | ✅ `supported:false` + "需要 Overall/Administer 权限才能读取插件清单" |
| `jenkins_get_system_info` | 77ms | ✅ `supported:false` + "需要 Overall/Administer 权限才能读取系统信息" |
| `jenkins_get_job_config` | 37ms | ✅ `FORBIDDEN` + 权限提示（无 `Job/ExtendedRead`） |

**没有崩溃、没有假数据**：403 被映射成"能力不可用 + 原因"或领域错误，符合 D15 的权限边界决策。

---

## 2. 单元测试

| 用例 | 断言 |
|:---|:---|
| 插件列表解析 | 200 → 解析 `shortName/longName/version/hasUpdate`，按 `filter` 过滤、按 `onlyUpdates` 过滤 |
| 插件列表 403 | `supported:false` + 原因包含 `Overall/Administer` |
| systemInfo 解析 | 从 HTML `<h2>` + `<table><tr><td>` 提取段落与键值 |
| systemInfo 403 | `supported:false` |
| 结构未知 | 返回空段落数组，不抛异常 |

`parseSystemInfoHtml` 是**尽力解析**：Jenkins 页面改版时返回空段落，而不是给出错误数据。

---

## 3. 当前工具全貌（24）

| toolset | 数量 | 工具 |
|:---|:---:|:---|
| discovery | 2 | `list_environments`、`probe_environment` |
| jobs | 6 | `list_projects`、`list_jobs`、`search_jobs`、`get_job`、`get_job_parameters`、`get_job_env` |
| builds | 7 | `list_builds`、`get_build`、`get_build_log`、`get_build_stages`、`get_build_tests`、`trigger_build`、`stop_build` |
| artifacts | 2 | `list_artifacts`、`download_artifact` |
| queue | 2 | `list_queue`、`cancel_queue_item` |
| nodes | 2 | `list_nodes`、`get_node` |
| admin | 3 | `get_job_config`、`list_plugins`、`get_system_info` |

模式分布（全量 toolset）：`read-only` 18 / `standard` 21 / `full` 24。
默认 5 组（discovery/jobs/builds/artifacts/queue）下：`read-only` 16 / `standard` 19 / `full` 19。

---

## 4. 后续

- 管理员权限到位后回填 `list_plugins` / `get_system_info` 的正例
- 写操作真机验收限定：`sandbox` 项目下、仅自建 job（仓库测试规约）
- `ProxyAgent` 代理、请求级凭证头、密码 + crumb 会话加固
- 测试环境 2.387.1 全量回归
- 专用冒烟 job：真实跑一次触发 / 停止
