# 配置与多环境实现

| 项 | 内容 |
|:---|:---|
| 日期 | 2026-12-09（v0.2：改为"环境变量优先，配置文件可选"） |
| 范围 | 环境发现规则、必填变量、全部变量、合并优先级、解析与隔离、常见错误 |
| 配套 | [`design.md`](./design.md) §7（决策）、[`tools.md`](./tools.md)（工具契约） |

---

## 1. 设计原则

1. **零配置文件也能多环境**：每个 Jenkins 环境由一组以环境名命名的环境变量定义，启动即可用。
2. **默认环境固定叫 `default`**：用不带环境名的那组变量定义。
3. **配置文件可选**：只在需要 `label` / `aliases` / 细粒度策略时使用；与环境变量**按字段合并**，
   环境变量优先，不做"二选一"。
4. **启动只校验、不联网**：stdio 下不做探测，避免拖慢 MCP 握手。

---

## 2. 环境发现规则

### 2.1 两套命名

| 环境 | 变量前缀 | 示例 |
|:---|:---|:---|
| 默认环境（名 `default`） | `JENKINS_MCP_` | `JENKINS_MCP_BASE_URL` |
| 自定义环境（名 `test`） | `JENKINS_MCP_TEST_` | `JENKINS_MCP_TEST_BASE_URL` |
| 自定义环境（名 `stage`） | `JENKINS_MCP_STAGE_` | `JENKINS_MCP_STAGE_BASE_URL` |

每个环境三个必填变量：

| 语义 | 默认环境 | 自定义环境 `{ENV}` |
|:---|:---|:---|
| 地址 | `JENKINS_MCP_BASE_URL` | `JENKINS_MCP_{ENV}_BASE_URL` |
| 用户名 | `JENKINS_MCP_USER` | `JENKINS_MCP_{ENV}_USER` |
| API Token | `JENKINS_MCP_API_TOKEN` | `JENKINS_MCP_{ENV}_API_TOKEN` |

别名（等价，优先级低于主名）：`_USERNAME` ↔ `_USER`，`_TOKEN` ↔ `_API_TOKEN`。
保留旧写法只是为了迁移，新配置一律用 `_USER` / `_API_TOKEN`。

### 2.2 环境名如何得出

```
JENKINS_MCP_TEST_BASE_URL        →  环境名 test
JENKINS_MCP_STAGE_BASE_URL       →  环境名 stage
JENKINS_MCP_PRE_PROD_BASE_URL    →  环境名 pre_prod
JENKINS_MCP_BASE_URL             →  环境名 default
```

- 只有 **`*_BASE_URL`** 参与环境发现，避免和 `MODE` / `LOG_LEVEL` 等变量混淆。
- 环境名统一转小写；环境变量名本身大小写不敏感匹配（Linux 下实际按大写约定书写）。
- 环境名允许 `[a-z0-9]+(_[a-z0-9]+)*`；不支持连字符（环境变量名不允许）。

### 2.3 保留名（不能作为环境名）

| 保留名 | 冲突原因 |
|:---|:---|
| `default` | 与 `JENKINS_MCP_BASE_URL` 的隐式 `default` 重复 |
| `http` | 与 `JENKINS_MCP_HTTP_TOKEN` 等服务器变量语义冲突 |
| `server` | 同上 |
| `config` / `log` / `tools` / `limits` / `tls` / `proxy` / `env` | 与既有配置段前缀易混 |

出现 `JENKINS_MCP_HTTP_BASE_URL` 这类变量时，启动直接报 `CONFIG_ERROR`，并提示改名。

### 2.4 发现算法

```
discoverEnvironments(env):
  raw = {}
  # 1) 默认环境
  if env.JENKINS_MCP_BASE_URL:
      raw["default"] = { baseUrl: ..., user: env.JENKINS_MCP_USER ?? env.JENKINS_MCP_USERNAME,
                         token: env.JENKINS_MCP_API_TOKEN ?? env.JENKINS_MCP_TOKEN }
  # 2) 自定义环境：扫描 *_BASE_URL
  for (name, value) in env:
      m = /^JENKINS_MCP_([A-Z0-9_]+)_BASE_URL$/i.exec(name)
      if not m: continue
      e = m[1].toLowerCase()
      if e in RESERVED: throw CONFIG_ERROR
      raw[e] = { baseUrl: value,
                 user: ... , token: ... }        # 同名环境合并，环境变量优先
  # 3) 与环境变量 JENKINS_MCP_ENVIRONMENTS 求交集（若设置）
  # 4) 校验：每个环境三件套齐全、baseUrl 合法、名字唯一
  return raw
```

**校验失败信息必须指出确切变量名**，例如：

```
配置错误：环境 test 缺少用户名
  提示：设置 JENKINS_MCP_TEST_USER（或 JENKINS_MCP_TEST_USERNAME）
```

---

## 3. 最小可用配置

### 3.1 只有一个环境

```bash
export JENKINS_MCP_BASE_URL="https://jenkins.example.com"
export JENKINS_MCP_USER="jenkins-bot"
export JENKINS_MCP_API_TOKEN="<token>"
jenkins-mcp
```

### 3.2 两套环境（本次的目标形态）

```bash
# default（不写环境名时用它）
export JENKINS_MCP_BASE_URL="https://jenkins.example.com"
export JENKINS_MCP_USER="jenkins-bot"
export JENKINS_MCP_API_TOKEN="<dev token>"

# test
export JENKINS_MCP_TEST_BASE_URL="https://jenkins-test.example.com"
export JENKINS_MCP_TEST_USER="jenkins-bot"
export JENKINS_MCP_TEST_API_TOKEN="<test token>"

# stage（示例：第三套）
export JENKINS_MCP_STAGE_BASE_URL="https://jenkins-stage.example.com"
export JENKINS_MCP_STAGE_USER="jenkins-bot"
export JENKINS_MCP_STAGE_API_TOKEN="<stage token>"

export JENKINS_MCP_DEFAULT_ENV="default"
jenkins-mcp
```

启动后 `jenkins_list_environments` 返回三个环境，`environment` 参数可填 `default` / `test` / `stage`。

### 3.3 只启用其中一部分

```bash
export JENKINS_MCP_ENVIRONMENTS="default,test"   # stage 的变量仍在，但不注册
```

---

## 4. 每个环境的可选变量

在环境前缀后追加，未设置则继承全局默认：

| 后缀 | 示例 | 默认 | 作用 |
|:---|:---|:---|:---|
| `_ALLOW_TRIGGER` | `JENKINS_MCP_TEST_ALLOW_TRIGGER=false` | `true` | 是否允许触发 |
| `_ALLOW_STOP` | `JENKINS_MCP_TEST_ALLOW_STOP=false` | `true` | 是否允许停止 |
| `_REQUIRE_CONFIRM` | `JENKINS_MCP_TEST_REQUIRE_CONFIRM=true` | `false` | 写操作二次确认 |
| `_STRICT_OWN_BUILDS` | `JENKINS_MCP_DEFAULT_STRICT_OWN_BUILDS=true` | `false` | 只能停自己触发的构建 |
| `_TIMEOUT_MS` | `JENKINS_MCP_TEST_TIMEOUT_MS=60000` | `30000` | 请求超时 |
| `_CONCURRENCY` | `JENKINS_MCP_TEST_CONCURRENCY=2` | `4` | 并发上限 |
| `_VERIFY_SSL` | `JENKINS_MCP_TEST_VERIFY_SSL=false` | `true` | 证书校验（关闭会告警） |
| `_CA_FILE` | `JENKINS_MCP_TEST_CA_FILE=/etc/ca.pem` | 空 | 自定义 CA |
| `_LABEL` | `JENKINS_MCP_TEST_LABEL=测试环境` | 空 | 展示名，便于人和模型识别 |
| `_ALIASES` | `JENKINS_MCP_TEST_ALIASES=测试,qa` | 空 | 别名列表（逗号分隔），匹配时大小写不敏感 |

> 这些后缀**不参与**环境发现（只有 `_BASE_URL` 参与），所以不会把 `ALLOW_TRIGGER` 误判成环境名。

---

## 5. 全局变量（不属于任何环境）

### 5.1 工具与模式

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `JENKINS_MCP_DEFAULT_ENV` | `default`（若存在） | 默认环境 |
| `JENKINS_MCP_ENVIRONMENTS` | 全部 | 启用子集，逗号分隔 |
| `JENKINS_MCP_MODE` | `standard` | `read-only` / `standard` / `full` |
| `JENKINS_MCP_TOOLSETS` | `discovery,jobs,builds,artifacts,queue` | 工具分组；`nodes`/`admin` 需显式加 |
| `JENKINS_MCP_TIMEOUT_MS` | `30000` | 全局超时（可被 `_TIMEOUT_MS` 覆盖） |
| `JENKINS_MCP_CONNECT_TIMEOUT_MS` | `5000` | 连接超时 |
| `JENKINS_MCP_CONCURRENCY` | `4` | 全局并发 |
| `JENKINS_MCP_VERIFY_SSL` | `true` | 全局证书校验 |
| `JENKINS_MCP_CA_FILE` | 空 | 全局 CA |
| `JENKINS_MCP_HTTPS_PROXY` / `NO_PROXY` | 回退同名系统变量 | 代理 |
| `JENKINS_MCP_MAX_LOG_BYTES` | `65536` | 单次日志上限 |
| `JENKINS_MCP_MAX_SCAN_BYTES` | `67108864` | 日志扫描上限 |
| `JENKINS_MCP_MAX_LIST_ITEMS` | `500` | 列表硬上限 |
| `JENKINS_MCP_MAX_ARTIFACT_MB` | `50` | 产物上限 |
| `JENKINS_MCP_CONFIRM_SECRET` | 进程随机 | 确认令牌密钥；多副本必须一致 |
| `JENKINS_MCP_TRIGGER_DEDUPE_MS` | `0` | 触发去重窗口 |
| `JENKINS_MCP_ACCEPT_LEGACY_ENV` | `false` | 为 `true` 时回退读取 `JENKINS_BASE_URL` / `JENKINS_USER` / `JENKINS_API_TOKEN` |

### 5.2 传输

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `JENKINS_MCP_TRANSPORT` | `stdio` | `stdio` / `http` |
| `JENKINS_MCP_HOST` / `PORT` / `PATH` | `127.0.0.1` / `8971` / `/mcp` | HTTP 监听 |
| `JENKINS_MCP_HTTP_TOKEN` | 空 | Bearer；非回环监听时必填 |
| `JENKINS_MCP_ALLOWED_HOSTS` | 回环 | Host 白名单 |
| `JENKINS_MCP_CORS_ORIGINS` | 空 | CORS 白名单 |
| `JENKINS_MCP_ALLOW_REQUEST_CREDENTIALS` | `false` | 允许请求头传环境与凭证 |
| `JENKINS_MCP_DOWNLOAD_DIR` | `~/Downloads/jenkins-mcp` | 产物落盘目录 |
| `JENKINS_MCP_ALLOWED_DOWNLOAD_DIRS` | stdio: `~`+cwd；http: 空 | 落盘白名单 |
| `JENKINS_MCP_TIMEZONE` | `Asia/Shanghai` | 展示时区 |
| `JENKINS_MCP_LOG_LEVEL` / `LOG_FORMAT` | `info` / `json` | 日志 |
| `JENKINS_MCP_AUDIT_FILE` | 空 | 审计 JSONL |

---

## 6. 配置文件（可选）

仅在需要 `label` / `aliases` / 结构化策略时使用。**与环境变量按字段合并，环境变量优先**。

```jsonc
{
  "defaultEnvironment": "default",
  "environments": {
    "default": {
      "label": "开发环境",
      "aliases": ["dev", "开发"],
      "baseUrl": "https://jenkins.example.com",
      "auth": { "type": "apiToken", "username": "jenkins-bot", "tokenEnv": "JENKINS_MCP_API_TOKEN" },
      "policy": { "allowTrigger": true, "requireConfirm": false }
    },
    "test": {
      "label": "测试环境",
      "aliases": ["testing", "测试"],
      "baseUrl": "https://jenkins-test.example.com",
      "auth": { "type": "apiToken", "username": "jenkins-bot", "tokenEnv": "JENKINS_MCP_TEST_API_TOKEN" },
      "policy": { "allowTrigger": true, "requireConfirm": true }
    }
  }
}
```

合并规则：

| 字段 | 来源优先级 |
|:---|:---|
| `baseUrl` | `JENKINS_MCP_{ENV}_BASE_URL` > 文件 |
| 用户名 | `JENKINS_MCP_{ENV}_USER` > 文件 `auth.username` |
| Token | `JENKINS_MCP_{ENV}_API_TOKEN` > 文件 `auth.token/tokenEnv/tokenFile` |
| `policy` / `timeoutMs` / `concurrency` / `tls` | 环境变量（若设置）> 文件 > 全局默认 |
| `label` / `aliases` | 仅文件 |

配置文件只出现在文件里的环境也会被加载（例如只给 `stage` 写了 `aliases`），
所以"环境变量 + 文件"可以混用。

---

## 7. 解析与隔离

### 7.1 调用时解析

```
resolveEnvironment(args, req):
  1. args.environment               → 命中即用
  2. req.header['x-jenkins-env']    → 仅当 allowRequestCredentials
  3. JENKINS_MCP_DEFAULT_ENV
  4. 只有一个环境                    → 用它
  5. 否则 ENV_REQUIRED（列出可选）
  未命中 → ENV_NOT_FOUND（列出 name + aliases）
```

- 匹配顺序：`name` → `aliases` → `label`，忽略大小写；**不做模糊匹配**（`dev` 不会命中 `devx`）。
- 响应里回填实际使用的 `environment`，防止模型混用两个环境的结果。

### 7.2 运行时结构

```
clients: Map<envName, JenkinsClient>
  ├── undici.Agent（keep-alive + CA + 代理）
  ├── Semaphore(concurrency)
  ├── crumbCache / capabilityCache / versionCache
  └── policy（只读引用）
```

- 每环境独立连接池与缓存；一个环境不可用不影响另一个。
- 懒创建：首次调用该环境才建连接、才读 `X-Jenkins` 定档。
- 缓存键必须带 env：`(env)`、`(env, job, capability)`、`(env, job)`。

### 7.3 启动校验

```
1. 发现环境 → 至少 1 个
2. 名字唯一、未使用保留名
3. 每个环境：baseUrl 合法 + user/token 可取到
4. defaultEnvironment 必须存在
5. HTTP 非回环 → 必须有 HTTP_TOKEN（或 --allow-insecure-http）
6. mode/toolsets 枚举合法
失败 → 退出码 2，第一条错误给可复制的修复命令
```

---

## 8. 示例

### 8.1 stdio（Claude Code / DSH）

```jsonc
{
  "mcpServers": {
    "jenkins": {
      "command": "npx",
      "args": ["-y", "@fzdz/jenkins-mcp@latest"],
      "env": {
        "JENKINS_MCP_BASE_URL": "https://jenkins.example.com",
        "JENKINS_MCP_USER": "jenkins-bot",
        "JENKINS_MCP_API_TOKEN": "***",
        "JENKINS_MCP_TEST_BASE_URL": "https://jenkins-test.example.com",
        "JENKINS_MCP_TEST_USER": "jenkins-bot",
        "JENKINS_MCP_TEST_API_TOKEN": "***",
        "JENKINS_MCP_TEST_REQUIRE_CONFIRM": "true"
      }
    }
  }
}
```

### 8.2 HTTP 常驻

```bash
JENKINS_MCP_BASE_URL=https://jenkins.example.com \
JENKINS_MCP_USER=jenkins-bot JENKINS_MCP_API_TOKEN=*** \
JENKINS_MCP_TEST_BASE_URL=https://jenkins-test.example.com \
JENKINS_MCP_TEST_USER=jenkins-bot JENKINS_MCP_TEST_API_TOKEN=*** \
JENKINS_MCP_HTTP_TOKEN=*** \
jenkins-mcp --transport http --host 0.0.0.0 --port 8971
```

### 8.3 自检

```bash
jenkins-mcp --dry-run      # 打印发现到的环境与来源（Token 掩码）
jenkins-mcp --print-tools  # 打印当前模式下注册的工具
jenkins-mcp --probe-env test  # 只连 test 一次，输出身份/版本/能力
```

`--dry-run` 输出示例：

```jsonc
{
  "environments": [
    { "name": "default", "baseUrl": "https://jenkins.example.com", "user": "jenkins-bot",
      "token": "***", "source": "env", "policy": { "requireConfirm": false } },
    { "name": "test", "baseUrl": "https://jenkins-test.example.com", "user": "jenkins-bot",
      "token": "***", "source": "env", "policy": { "requireConfirm": true } }
  ],
  "defaultEnvironment": "default",
  "mode": "standard",
  "toolsets": ["discovery", "jobs", "builds", "artifacts", "queue"],
  "tools": 19
}
```

---

## 9. 常见配置错误

| 现象 | 原因 | 提示 |
|:---|:---|:---|
| `未配置任何环境` | 三个核心变量都没设 | 打印最小 3 行示例 |
| `环境 test 缺少 API Token` | 只设了 `JENKINS_MCP_TEST_BASE_URL` | 指出 `JENKINS_MCP_TEST_API_TOKEN` |
| `环境名 default 被保留` | 设了 `JENKINS_MCP_DEFAULT_BASE_URL` | 用 `JENKINS_MCP_BASE_URL` |
| `环境名 http 被保留` | 设了 `JENKINS_MCP_HTTP_BASE_URL` | 改名，如 `jenkins_http` |
| `ENV_REQUIRED` | 多环境且未指定默认 | 列出可选环境，提示加 `environment` 参数 |
| `ENV_NOT_FOUND: "prod"` | 环境名拼错 | 列出可选名与 alias |
| `AUTH_FAILED` | Token 过期 | 指向具体变量名（不打印值） |
| `TLS_ERROR` | 自签证书 | 建议 `_CA_FILE`，不建议关校验 |

---

## 10. 安全注意

- Token 只从环境变量或文件读取，**不支持命令行参数传 Token**（会进进程列表与 shell 历史）。
- `--dry-run` / 日志 / 审计中 Token 恒为 `***`；`x-jenkins-token` 请求头同样脱敏。
- 建议为每个环境单独发 Token，便于独立吊销。
- 多副本部署时 `JENKINS_MCP_CONFIRM_SECRET` 必须一致，否则确认令牌在副本间不通用。
