# 部署与环境变量清单

| 项 | 内容 |
|:---|:---|
| 适用版本 | `0.1.0`（npm 已发布）；`main` 分支为 `0.1.1` 未发布变更 |
| 运行形态 | stdio（本机 MCP 客户端）或 Streamable HTTP（多客户端/远程） |
| 依赖 | Node.js ≥ 22.19（CI 覆盖 22 与 24），无数据库、无外部服务 |

---

## 1. 选择运行形态

| 形态 | 适用 | 鉴权 |
|:---|:---|:---|
| **stdio** | Claude Desktop / Cursor / 本机 agent，单用户 | 复用 Jenkins API Token |
| **HTTP** | 团队共享、容器部署、远程 MCP 客户端 | Bearer Token + Jenkins 凭证（可用请求级头） |

stdio 不需要监听端口，也没有额外鉴权层，**优先选 stdio**。

---

## 2. 最小启动

### 2.1 stdio

```bash
export JENKINS_MCP_BASE_URL="https://jenkins.example.com"
export JENKINS_MCP_USER="jenkins-bot"
export JENKINS_MCP_API_TOKEN="***"

npx -y @fzdz/jenkins-mcp
```

在 MCP 客户端里配置：

```json
{
  "mcpServers": {
    "jenkins": {
      "command": "npx",
      "args": ["-y", "@fzdz/jenkins-mcp"],
      "env": {
        "JENKINS_MCP_BASE_URL": "https://jenkins.example.com",
        "JENKINS_MCP_USER": "jenkins-bot",
        "JENKINS_MCP_API_TOKEN": "***"
      }
    }
  }
}
```

### 2.2 多环境

```bash
JENKINS_MCP_BASE_URL=...                 # 默认环境 default
JENKINS_MCP_TEST_BASE_URL=...            # 环境 test
JENKINS_MCP_TEST_USER=...
JENKINS_MCP_TEST_API_TOKEN=...
JENKINS_MCP_DEFAULT_ENV=default
```

工具参数里的 `environment` 可切换；`list_environments` 会列出所有可用环境与策略。

---

## 3. HTTP 部署

```bash
export JENKINS_MCP_HTTP_TOKEN="$(openssl rand -hex 32)"
jenkins-mcp --transport http --host 127.0.0.1 --port 8971 --path /mcp
```

- 端点：`POST /mcp`（Streamable HTTP）、`GET /healthz`
- 鉴权：`Authorization: Bearer <token>`；未设置令牌且监听非回环地址时默认拒绝启动（需显式 `--allow-insecure-http`）
- 反向代理终止 TLS，Jenkins 侧建议保持 https

### 3.1 nginx 示例

```nginx
server {
  listen 443 ssl;
  server_name jenkins-mcp.example.com;

  ssl_certificate     /etc/ssl/certs/jenkins-mcp.crt;
  ssl_certificate_key /etc/ssl/private/jenkins-mcp.key;

  location /mcp {
    proxy_pass http://127.0.0.1:8971;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 120s;
    proxy_buffering off;
  }

  location /healthz {
    proxy_pass http://127.0.0.1:8971;
  }
}
```

`--trust-proxy` 只在确认代理会覆盖 `X-Forwarded-For` 时开启。

### 3.2 systemd

```ini
[Unit]
Description=jenkins-mcp
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=jenkins-mcp
EnvironmentFile=/etc/jenkins-mcp/env
ExecStart=/usr/bin/node /opt/jenkins-mcp/dist/index.js --transport http --host 127.0.0.1 --port 8971
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/var/lib/jenkins-mcp/downloads

[Install]
WantedBy=multi-user.target
```

`/etc/jenkins-mcp/env` 权限应为 `600`：

```bash
JENKINS_MCP_BASE_URL=https://jenkins.example.com
JENKINS_MCP_USER=jenkins-bot
JENKINS_MCP_API_TOKEN=***
JENKINS_MCP_HTTP_TOKEN=***
JENKINS_MCP_DOWNLOAD_DIR=/var/lib/jenkins-mcp/downloads
JENKINS_MCP_ALLOWED_DOWNLOAD_DIRS=/var/lib/jenkins-mcp/downloads
```

### 3.3 Docker（示例）

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY dist ./dist
RUN addgroup -S app && adduser -S app -G app && mkdir -p /data/downloads && chown -R app /data
USER app
ENV JENKINS_MCP_DOWNLOAD_DIR=/data/downloads \
    JENKINS_MCP_ALLOWED_DOWNLOAD_DIRS=/data/downloads
EXPOSE 8971
ENTRYPOINT ["node", "dist/index.js", "--transport", "http", "--host", "0.0.0.0", "--port", "8971"]
```

> 注意：`--host 0.0.0.0` 必须同时设置 `JENKINS_MCP_HTTP_TOKEN`，否则会拒绝启动。

---

## 4. 环境变量清单

### 4.1 核心

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `JENKINS_MCP_BASE_URL` | — | 默认环境地址（必填其一） |
| `JENKINS_MCP_USER` / `_USERNAME` | — | 用户名 |
| `JENKINS_MCP_API_TOKEN` / `_TOKEN` | — | API Token（优先于密码） |
| `JENKINS_MCP_CONFIG` | 自动发现 | 配置文件路径（`jenkins-mcp.config.json`） |
| `JENKINS_MCP_ENVIRONMENTS` | 全部 | 只启用部分环境，逗号分隔 |
| `JENKINS_MCP_DEFAULT_ENV` | 单环境或 `default` | 默认环境名 |
| `JENKINS_MCP_MODE` | `standard` | `read-only` / `standard` / `full` |
| `JENKINS_MCP_TOOLSETS` | `discovery,jobs,builds,artifacts,queue` | 逗号分隔 |

### 4.2 每个环境的覆盖

前缀规则：默认环境 `JENKINS_MCP_{SUFFIX}`，命名环境 `JENKINS_MCP_{ENV}_...`（大写）。

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `..._BASE_URL` / `..._USER` / `..._API_TOKEN` | — | 连接信息 |
| `..._TIMEOUT_MS` | 30000 | 单次请求超时 |
| `..._VERIFY_SSL` | true | 是否校验证书 |
| `..._CA_FILE` | — | 自签 CA 路径 |
| `..._ALLOW_TRIGGER` | true | 允许触发 |
| `..._ALLOW_STOP` | true | 允许停止 |
| `..._ALLOW_WEBHOOK_TRIGGER` | false | 允许 webhook 触发（SYSTEM 身份，慎开） |
| `..._REQUIRE_CONFIRM` | false | 写操作需二次确认令牌 |
| `..._STRICT_OWN_BUILDS` | false | 只允许停止自己触发的构建 |
| `..._GITLAB_WEBHOOK_TOKEN` / `..._GITLAB_WEBHOOK_SECRET` | — | GitLab webhook secret |
| `..._GITLAB_BASE_URL` | — | 兼容保留；webhook 仓库地址改由调用参数 `repositoryUrl` / `gitlabBaseUrl` 提供 |
| `..._LABEL` | — | 环境展示名（如 `开发环境`） |
| `..._ALIASES` | — | 逗号分隔的别名（如 `开发,dev`），用于模型匹配 |

### 4.3 HTTP

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `JENKINS_MCP_TRANSPORT` | `stdio` | `stdio` / `http` |
| `JENKINS_MCP_HOST` | `127.0.0.1` | 监听地址 |
| `JENKINS_MCP_PORT` | `8971` | 端口 |
| `JENKINS_MCP_PATH` | `/mcp` | Streamable HTTP 路径 |
| `JENKINS_MCP_HTTP_TOKEN` | — | Bearer 令牌；非回环监听时必填 |
| `JENKINS_MCP_ALLOWED_HOSTS` | — | Host 白名单，逗号分隔 |
| `JENKINS_MCP_CORS_ORIGINS` | — | CORS 来源，逗号分隔 |
| `JENKINS_MCP_ALLOW_REQUEST_CREDENTIALS` | false | 允许 `x-jenkins-*` 请求级凭证 |

### 4.4 限流与下载

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `JENKINS_MCP_CONCURRENCY` | 4 | 每环境并发 |
| `JENKINS_MCP_MAX_LOG_BYTES` | 1 MiB | 单次日志上限 |
| `JENKINS_MCP_MAX_SCAN_BYTES` | 8 MiB | 搜索日志扫描上限 |
| `JENKINS_MCP_MAX_LIST_ITEMS` | 200 | 列表返回上限 |
| `JENKINS_MCP_MAX_ARTIFACT_MB` | 50 | 单产物下载上限 |
| `JENKINS_MCP_DOWNLOAD_DIR` | `./downloads` | 产物落盘目录 |
| `JENKINS_MCP_ALLOWED_DOWNLOAD_DIRS` | 同上 | 允许落盘的目录白名单 |

### 4.5 其他

| 变量 | 默认 | 说明 |
|:---|:---|:---|
| `JENKINS_MCP_CONFIRM_SECRET` | 随机 | 确认令牌 HMAC 密钥；多实例部署必须固定 |
| `JENKINS_MCP_HTTPS_PROXY` / `_NO_PROXY` | 系统同名变量 | 出站代理 |
| `JENKINS_MCP_LOG_LEVEL` | `info` | trace/debug/info/warn/error |
| `JENKINS_MCP_LOG_FORMAT` | `json` | json / pretty |
| `JENKINS_MCP_TIMEZONE` | 系统时区 | 时间展示 |
| `JENKINS_MCP_ACCEPT_LEGACY_ENV` | false | 兼容旧的 `JENKINS_BASE_URL` 等变量 |

---

## 5. 自检

```bash
jenkins-mcp --dry-run          # 环境与生效配置（Token 掩码）
jenkins-mcp --print-tools      # 当前模式注册的工具
jenkins-mcp --probe-env default # 连一次：版本/身份/能力
curl -s http://127.0.0.1:8971/healthz
```

`/healthz` 返回：状态、版本、传输、运行时长、默认环境、环境数、工具数、`allowRequestCredentials`。

---

## 6. 安全清单

- [ ] Jenkins 账号只给必要权限（`Overall/Read` + `Job/Read`，需要时再加 `Job/Build`）
- [ ] HTTP 部署必须设置 `JENKINS_MCP_HTTP_TOKEN`，并放在 TLS 之后
- [ ] `JENKINS_MCP_ALLOW_REQUEST_CREDENTIALS` 默认关闭，开启前确认网络边界
- [ ] `ALLOW_WEBHOOK_TRIGGER` 默认关闭；开启后建议同时 `REQUIRE_CONFIRM`
- [ ] 产物下载目录限制在 `ALLOWED_DOWNLOAD_DIRS` 内
- [ ] 多实例部署固定 `JENKINS_MCP_CONFIRM_SECRET`
- [ ] Token 不落仓库；用环境变量或 600 权限的 EnvironmentFile

---

## 7. 升级与回滚

```bash
npm view @fzdz/jenkins-mcp versions --json     # 可用版本
npm i -g @fzdz/jenkins-mcp@0.1.1               # 升级
npm i -g @fzdz/jenkins-mcp@0.1.0               # 回滚
```

发布由 `.github/workflows/publish.yml` 在 `v*` tag 上执行，详见 [`release.md`](./release.md)。

---

## 8. 常见问题

| 现象 | 排查 |
|:---|:---|
| 启动即报 `CONFIG_ERROR` | 缺 `BASE_URL`/`USER`/`API_TOKEN`，或 HTTP 非回环监听没设令牌 |
| 401/403 | Token 过期、账号权限不足；`--probe-env` 可看 whoAmI |
| TLS 报错 | 自签证书设 `..._CA_FILE`，或临时 `..._VERIFY_SSL=false`（不推荐） |
| 代理不生效 | 检查 `NO_PROXY` 后缀匹配；`*` 表示全部绕过 |
| 确认令牌总失效 | 多实例 `CONFIRM_SECRET` 不一致，或超过 120s TTL |
| 2.387.1 上部分工具 `supported:false` | 老版本缺 wfapi/testReport 等端点，属预期降级，见 [`compat.md`](./compat.md) |
