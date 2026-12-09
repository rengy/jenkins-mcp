# 工具 → Jenkins 接口映射

| 项 | 内容 |
|:---|:---|
| 日期 | 2026-12-09 |
| 实测环境 | `https://jenkins.example.com`（2.479.1），使用 `JENKINS_USER` + `JENKINS_API_TOKEN` 真实调用 |
| 测试环境 | `https://jenkins-test.example.com`（2.387.1）尚未取凭证，标 ⏳ |
| 证据标记 | ✅ 实测通过｜⚠️ 实测返回不可用（权限/插件）｜⏳ 待验证 |
| 配套 | [`design.md`](./design.md)（决策）、[`tools.md`](./tools.md)（契约）、[`compat.md`](./compat.md)（版本差异） |

---

## 1. 实测基线

| 观测 | 值 |
|:---|:---|
| 顶层条目 | 64 个，全部是 `com.cloudbees.hudson.plugins.folder.Folder`（已装 cloudbees-folder） |
| 视图 | 1 个：`all`（`hudson.model.AllView`） |
| 任务类型 | `org.jenkinsci.plugins.workflow.job.WorkflowJob`、`hudson.matrix.MatrixProject` |
| 节点 | 22 个：`Hudson$MasterComputer`（0 执行器）、`DockerComputer`（动态）、`SlaveComputer`（静态） |
| 队列 | 12 条，`hudson.model.Queue$BlockedItem`，`params` 是字符串 |
| 认证 | API Token（Basic）可用，`crumbIssuer` 返回 200 但**不需要** crumb |
| 权限 | 无 `Overall/Administer`（`pluginManager` 403）、无 `Job/ExtendedRead`（`config.xml` 403） |
| 身份 | `whoAmI` → `{"name":"jenkins-bot","authenticated":true,"authorities":["<公司-信息安全小组>","authenticated","<部门>"]}` |

> 令牌只从进程环境读取用于本次探测，未写入任何文件、未出现在文档与日志中。

---

## 2. 主表（25 个工具）

| # | 工具 | 用途 | 参数 | Jenkins 接口 | 实测 |
|:--:|:---|:---|:---|:---|:--:|
| 1 | `jenkins_list_environments` | 列出已配置环境 | `enabledOnly?` | 无（本地配置） | ✅ |
| 2 | `jenkins_probe_environment` | 版本/身份/能力体检 | `environment?, deep?, job?` | `GET /api/json`、`/whoAmI/api/json`、`/crumbIssuer/api/json`、`/job/{x}/wfapi/describe`、`/pluginManager/api/json` | ✅ |
| 3 | `jenkins_list_projects` | 列视图/文件夹 | `environment?, kinds?, includeJobCount?, limit?` | `GET /api/json?tree=jobs[...],views[...]` <br> `GET /view/{name}/api/json` | ✅ |
| 4 | `jenkins_list_jobs` | 列任务 | `environment?, folder?, recursive?, nameContains?, status?, includeLastBuild?, limit?, offset?` | `GET /api/json?tree=jobs[...]` <br> `GET /job/{folder}/api/json?tree=jobs[...]` | ✅ |
| 5 | `jenkins_search_jobs` | 按名称/描述搜任务 | `environment?, query, fields?, regex?, limit?` | 同 #4（本地匹配）<br> `GET /job/{x}/api/json?tree=description` | ✅ |
| 6 | `jenkins_get_job` | 任务详情 | `environment?, job, include?` | `GET /job/a/job/b/api/json?tree=...` | ✅ |
| 7 | `jenkins_get_job_parameters` | 参数定义 | `environment?, job, refresh?` | 同 #6 的 `property[_class,parameterDefinitions[...]]` | ✅ |
| 8 | `jenkins_get_job_env` | 任务环境变量 | `environment?, job, buildNumber?, sources?, includeValues?` | `property[...]`（参数）<br> `GET /job/x/{n}/injectedEnvVars/api/json`<br> `GET /job/x/config.xml`<br> `GET /systemInfo` | ⚠️ |
| 9 | `jenkins_get_job_config`（仅 full） | 任务配置 XML | `environment?, job, redactSecrets?, maxBytes?` | `GET /job/a/job/b/config.xml` | ⚠️ 403，默认不注册 |
| 10 | `jenkins_list_builds` | 构建记录 | `environment?, job, limit?, offset?, result?, since?, until?, includeParameters?` | `GET /job/x/api/json?tree=builds[...]{0,N}` | ✅ |
| 11 | `jenkins_get_build` | 单次构建详情 | `environment?, job, buildNumber?, include?` | `GET /job/x/{n}/api/json?tree=...` | ✅ |
| 12 | `jenkins_get_build_log` | 日志 tail/range/search | `environment?, job, buildNumber?, mode?, maxBytes?, start?, query?, regex?, contextLines?, maxMatches?, stripAnsi?` | `GET /job/x/{n}/logText/progressiveText?start=N`<br> `GET /job/x/{n}/consoleText` | ✅ |
| 13 | `jenkins_get_build_stages` | Pipeline 阶段 | `environment?, job, buildNumber?` | `GET /job/x/{n}/wfapi/describe` | ✅ |
| 14 | `jenkins_get_build_tests` | 测试报告 | `environment?, job, buildNumber?, onlyFailures?, limit?` | `GET /job/x/{n}/testReport/api/json` | ⚠️ 404 |
| 15 | `jenkins_trigger_build` | 触发构建 | `environment?, job, params?, useDefaults?, dryRun?, waitForStartMs?, confirmToken?` | `GET /job/x/api/json?tree=property[...]`<br> `POST /job/x/build`<br> `POST /job/x/buildWithParameters`<br> `GET /queue/item/{id}/api/json` | ⏳ 未实际触发 |
| 16 | `jenkins_stop_build` | 停止构建 | `environment?, job, buildNumber, reason?` | `GET /job/x/{n}/api/json?tree=building,result`<br> `POST /job/x/{n}/stop` | ⏳ 未实际停止 |
| 17 | `jenkins_list_artifacts` | 产物清单 | `environment?, job, buildNumber?` | `GET /job/x/{n}/api/json?tree=artifacts[...]` | ⏳ |
| 18 | `jenkins_download_artifact` | 下载产物 | `environment?, job, buildNumber?, relativePath, saveTo?, maxBytes?` | `GET /job/x/{n}/artifact/{relativePath}` | ⏳ |
| 19 | `jenkins_list_queue` | 构建队列 | `environment?, limit?` | `GET /queue/api/json?tree=items[...]` | ✅ |
| 20 | `jenkins_cancel_queue_item` | 取消排队 | `environment?, queueId` | `POST /queue/cancelItem?id={id}` | ⏳ |
| 21 | `jenkins_list_nodes` | 节点列表 | `environment?, includeOffline?` | `GET /computer/api/json?tree=computer[...]` | ✅ |
| 22 | `jenkins_get_node` | 节点详情 | `environment?, name` | `GET /computer/{name}/api/json?tree=...` | ⏳ |
| 23 | `jenkins_list_plugins` | 插件清单 | `environment?, filter?, onlyUpdates?, limit?` | `GET /pluginManager/api/json?depth=1` | ⚠️ 403 |
| 24 | `jenkins_get_system_info` | 系统信息 | `environment?, sections?` | `GET /systemInfo` | ⏳ 预期 403 |

---

## 3. 逐工具接口细节

### 3.1 discovery

**#1 `jenkins_list_environments`** — 无上游请求，读配置与探测缓存。

**#2 `jenkins_probe_environment`**

```
GET /api/json                              → 响应头 X-Jenkins / X-Jenkins-Session
GET /whoAmI/api/json                       → 身份与权限组
GET /crumbIssuer/api/json                  → CSRF 是否启用
GET /job/{job}/wfapi/describe              → deep 时探测 Pipeline 能力
GET /pluginManager/api/json?depth=0        → deep 且需要管理员
```

实测 `whoAmI` 返回：`{"_class":"hudson.security.WhoAmI","anonymous":false,"authenticated":true,
"authorities":[...],"name":"jenkins-bot"}`；`crumbIssuer` 返回 `_class` / `crumb` / `crumbRequestField`。

### 3.2 jobs

**#3 `jenkins_list_projects`**

```
GET /api/json?tree=jobs[_class,name,url,color],views[name,url]
GET /view/{name}/api/json?tree=jobs[name]          （includeJobCount 时）
```

实测：`views` 仅 `all`（`hudson.model.AllView`）；顶层 64 项全是 Folder。

**#4 `jenkins_list_jobs`**

```
GET /api/json?tree=jobs[_class,name,url,color]
GET /job/{folder}/api/json?tree=jobs[_class,name,url,color]     （folder 指定时）
GET /job/{full}/api/json?tree=name,color,lastBuild[number,result,timestamp,duration,url]  （includeLastBuild 按切片补查）
```

实测 folder 内任务示例：`WorkflowJob cc_pubplatform blue`、`WorkflowJob cc_maas disabled`；
`color` 直接用 `blue/red/disabled/blue_anime`。

**#5 `jenkins_search_jobs`** — 复用 #4 的轻量全集，本地匹配；`description` 需按 job 补查。

**#6 `jenkins_get_job`**

```
GET /job/a/job/b/api/json?tree=
  name,fullName,displayName,_class,url,description,buildable,disabled,inQueue,color,
  property[_class,parameterDefinitions[name,description,type,defaultParameterValue[value],choices]],
  healthReport[score,description],
  lastBuild[number,result,timestamp,duration,url],
  builds[number,result,timestamp,url]{0,10}
```

实测字段：`property` 数组含 `JiraProjectProperty`、`GitLabConnectionProperty`、`EnvInjectJobProperty`、
`DisableConcurrentBuildsJobProperty`、`BuildDiscarderProperty`、`PipelineTriggersJobProperty`；
`healthReport: [{score:100, description:"Build stability: No recent builds failed."}]`；
`lastBuild.result` 在构建中为 `null`、`duration` 为 `0`。

**#7 `jenkins_get_job_parameters`** — 同 #6 的 `property` 子树。

实测参数项形态（Text/String 两种）：

```jsonc
{ "_class": "hudson.model.TextParameterDefinition", "name": "BRANCH",
  "description": "", "type": "TextParameterDefinition",
  "defaultParameterValue": { "_class": "hudson.model.TextParameterValue", "value": "master" } }
```

`type` 是短名，`_class` 是全名；`choices` 只有 `ChoiceParameterDefinition` 才有（本次样本未出现，⏳）。

**#8 `jenkins_get_job_env`**（分层取源）

| 层 | 接口 | 实测 |
|:---|:---|:---|
| `parameters` | `GET /job/x/api/json?tree=property[...]` | ✅ |
| `injected` | `GET /job/x/{n}/injectedEnvVars/api/json` | ⚠️ **404**（任务上有 `EnvInjectJobProperty`，但端点不存在） |
| `jobConfig` | `GET /job/x/config.xml` | ⚠️ **403**（缺 `Job/ExtendedRead`） |
| `system` | `GET /systemInfo` | ⏳ 预期 403（非管理员） |

结论：**在当前账号下，`jenkins_get_job_env` 实际只能给出参数定义**。工具必须如实返回
`supported:false` + 原因，不能把参数当"环境变量"糊弄过去。

**#9 `jenkins_get_job_config`**（`admin` / `full`，默认不注册）

```
GET /job/a/job/b/config.xml
```

实测 **403**（账号无 `Job/ExtendedRead`）。按 D15 的决策：该工具从 `jobs` 移到 `admin`，
只在 `full` 模式注册，默认工具集不含它；即使注册，403 也映射为 `FORBIDDEN` + hint，
不假装成功、不提示"换个参数试试"。

### 3.3 builds

**#10 `jenkins_list_builds`**

```
GET /job/x/api/json?tree=
  builds[number,result,building,timestamp,duration,displayName,url,
         actions[_class,parameters[name,value],causes[_class,shortDescription,userId,userName]]]{0,N}
```

**#11 `jenkins_get_build`**

```
GET /job/x/{n}/api/json?tree=
  number,result,building,timestamp,duration,estimatedDuration,displayName,description,
  actions[_class,parameters[name,value],causes[_class,shortDescription,userId,userName]],
  changeSet[items[commitId,msg,author[fullName]]],
  artifacts[fileName,relativePath]
```

实测构建中：`{"building":true,"result":null,"duration":0,"estimatedDuration":1066320}`；
已结束：`{"number":15,"result":"SUCCESS","building":false}`。
`actions` 里的 `ParametersAction` → `parameters:[{_class,name,value}]`；
`CauseAction` → `causes:[{_class:"hudson.model.Cause$UserIdCause",shortDescription:"Started by user guzhaoming(顾兆铭)",userId:"guzm",userName:"guzhaoming(顾兆铭)"}]`
—— `userId` 可用作 `strictOwnBuilds` 判定。

**#12 `jenkins_get_build_log`**

```
GET /job/x/{n}/logText/progressiveText?start={cursor}   → 正文 + X-Text-Size / X-More-Data
GET /job/x/{n}/consoleText                              → 渲染后的纯文本（无 Content-Length）
```

实测（sample-pipeline #15）：

| 端点 | 返回 |
|:---|:---|
| `consoleText` | 16179 字节 / 16033 字符，chunked，**无长度头** |
| `progressiveText?start=0` | 16456 字节 / 16310 字符，`X-Text-Size: 28157` |
| 运行中的构建 | `X-More-Data: true`；已结束的构建该头**缺失** |

**关键校正（与 v0.1 设计不同）**：`X-Text-Size` 是**原始日志的写入偏移**，不是"可见文本的长度"，
也不是字节数。28157 ≫ 16310 的原因是原始日志里包含 console notes（Timestamper 之类的 base64 注记），
`consoleText` 渲染时会剥掉，`progressiveText` 不会。因此：

1. `start` / `nextStart` 只能与 `X-Text-Size` 对齐，**不能**用返回文本的长度去算。
2. `tail` 用 `start = max(0, X-Text-Size - windowRaw)`，其中 `windowRaw` 是原始偏移预算；
   因为原始 ≥ 渲染，返回文本必然 ≤ 预算，再做一次 `maxBytes` 截断即可。
3. 从窗口中间开始可能落在一条 note 里，需要丢弃首个 `\x1b[0m` 之前的残片，否则会把 base64 垃圾喂给模型。
4. `search` 模式改用 `consoleText`（渲染后，无 note 噪声），按字节流扫描并在 `maxScanBytes` 处截断。
5. 已结束构建没有 `X-More-Data`，按 `false` 处理。

**#13 `jenkins_get_build_stages`**

```
GET /job/x/{n}/wfapi/describe
```

实测返回键：`_links, id, name, status, startTimeMillis, endTimeMillis, durationMillis,
queueDurationMillis, pauseDurationMillis, stages[]`；示例 stages：`checkout/build/push/deploy` 全 `SUCCESS`。
**这是 2.479.1 上带 workflow-api 的情形**；2.387.1 需另行验证 ⏳。

**#14 `jenkins_get_build_tests`**

```
GET /job/x/{n}/testReport/api/json
```

实测 404（未装 junit 或无测试）。返回是 HTML 重定向页，不是 JSON —— 解析前必须先看 `Content-Type`。

**#15 `jenkins_trigger_build`**

```
GET  /job/x/api/json?tree=property[_class,parameterDefinitions[name,type,defaultParameterValue[value]]]
POST /job/x/build                                  （非参数化）
POST /job/x/buildWithParameters                    （参数化，form: key=value）
GET  /queue/item/{id}/api/json?tree=executable[number,url],cancelled,why
```

本次**未实际触发**（避免污染真实环境）。待真机验证项见 `compat.md` V8。
已实测的旁证：`POST /job/__nonexistent_xyz__/build` → **404 + HTML `<title>Not Found [Jenkins]</title>`**
（说明 API Token 下不需要 crumb；错误页是 HTML 而非 JSON，错误映射要按状态码而非 body）。

**#16 `jenkins_stop_build`**

```
GET  /job/x/{n}/api/json?tree=building,result
POST /job/x/{n}/stop
```

本次未实际停止（⏳）。

### 3.4 artifacts / queue / nodes / admin

**#17–18**：`GET /job/x/{n}/api/json?tree=artifacts[fileName,relativePath]`、`GET /job/x/{n}/artifact/{path}`（⏳）。

**#19 `jenkins_list_queue`**

```
GET /queue/api/json?tree=items[id,task[name,url],why,stuck,blocked,inQueueSince,params,executable[number,url]]
```

实测：`_class: "hudson.model.Queue$BlockedItem"`，`params: ""`（字符串，不是对象），
`why: "Build #1,955 is already in progress"`，`inQueueSince` 为毫秒。12 条排队。

**#20**：`POST /queue/cancelItem?id={id}`（⏳）。

**#21–22**：

```
GET /computer/api/json?tree=computer[displayName,offline,temporarilyOffline,numExecutors,
                                  executors[idle],assignedLabels[name]]
GET /computer/{name}/api/json?tree=...
```

实测三类：`Hudson$MasterComputer`（displayName `Built-In Node`，`numExecutors:0`，`executors:[]`）、
`io.jenkins.docker.DockerComputer`（动态容器代理）、`hudson.slaves.SlaveComputer`（静态代理，含中文命名节点）。

**#23**：`GET /pluginManager/api/json?depth=1` → 实测 **403**（需 `Overall/Administer`）。
**#24**：`GET /systemInfo` → ⏳ 预期 403。

---

## 4. 实测校准（重要，直接影响实现）

| 编号 | 发现 | 影响 | 处理 |
|:---|:---|:---|:---|
| C1 | Jenkins 返回的 `url` 是 **`http://jenkins.example.com/...`**，与 `baseUrl` 的 `https://` 不一致 | 直接把 url 给模型会生成 http 链接，反代下可能打不开 | **统一按 baseUrl 归一化**：把返回 URL 的 scheme+host 替换为配置的 baseUrl |
| C2 | `X-Text-Size` 是原始偏移（含 console notes），≠ 可见文本长度 | 日志分块的游标算法 | 见 #12 的 4 条校正 |
| C3 | 已结束构建**没有** `X-More-Data` 头 | 判断"是否完整" | 缺失视为 `false` |
| C4 | 404 返回 HTML 重定向页，不是 JSON | 错误映射 | 按状态码映射，不看 body；`Content-Type` 不是 JSON 时给通用 `NOT_FOUND` |
| C5 | 任务上有 `EnvInjectJobProperty` 但 `injectedEnvVars` 仍 404 | 环境变量取源 | 以端点可达性为准，不以 property 是否存在为准 |
| C6 | `config.xml` 403（缺 `Job/ExtendedRead`） | 配置读取、jobConfig 取源 | 明确返回权限错误；`get_job_env` 的该源标 `supported:false` |
| C7 | `pluginManager` 403 | admin toolset | 保持 `full` 门控；403 时返回 `supported:false` + "需要 Overall/Administer" |
| C8 | `lastFailedBuild` 不存在时是 **404**（HTML） | 构建编号关键字 | 映射 `BUILD_NOT_FOUND`，不返回 `null` |
| C9 | 队列 `params` 是字符串（可能为空串） | 队列 DTO | 类型按 `string` 处理，必要时再解析 |
| C10 | `color` 为 `disabled` / `blue_anime` 等复合值 | 状态展示 | 解析为 `{status, building}`，`disabled` 单列 |
| C11 | `whoAmI.authorities` 是中文权限组名 | 权限判断 | 只用于展示；不做基于组名的策略 |
| C12 | 构建中 `duration: 0`、`result: null` | 构建 DTO | `durationMs: null`，`status: "RUNNING"` |

---

## 5. 当前账号下不可用的接口

| 接口 | 状态 | 原因 | 工具表现 |
|:---|:---|:---|:---|
| `GET /job/x/config.xml` | 403 | 缺 `Job/ExtendedRead` | `jenkins_get_job_config` 归入 `admin`，默认不注册；若注册 → `FORBIDDEN` |
| `GET /pluginManager/api/json` | 403 | 缺 `Overall/Administer` | `jenkins_list_plugins` → `supported:false` |
| `GET /systemInfo` | 预期 403 | 同上 | `jenkins_get_system_info` → `supported:false` |
| `GET /job/x/{n}/injectedEnvVars/api/json` | 404 | 未装 envinject 或该构建无注入动作 | `jenkins_get_job_env` 的 `injected` 源 → `supported:false` |
| `GET /job/x/{n}/testReport/api/json` | 404 | 未装 junit 或无测试 | `jenkins_get_build_tests` → `supported:false` |

**这五项都不应该让工具报错崩掉**，而是返回"能力不可用 + 原因 + 替代方案"。

---

## 6. 与 v0.1 文档的修订索引

| 文档 | 位置 | 修订 |
|:---|:---|:---|
| `design.md` | D8 | `X-Text-Size` 语义改为"原始偏移游标"；补 note 剥离与 search 走 `consoleText` |
| `design.md` | D13 | 增加"URL 按 baseUrl 归一化"（C1） |
| `design.md` | D14 / §6.1 / §15.1 | 包名改为 `@fzdz/jenkins-mcp` |
| `design.md` | §10.4 | 日志游标说明按 C2/C3 修订 |
| `compat.md` | §2 | 追加本次实测的字段级证据 |
| `tools.md` | 4.3 / 3.7 | 日志游标语义修订；`get_job_config` 移到 `admin` |
| `design.md` | D6 / §9.5 | 工具计数改为 18 / 21 / 24；`jobs` 6、`admin` 3 |
