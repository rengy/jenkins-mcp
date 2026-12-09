# 三方依赖与出品方

| 项 | 内容 |
|:---|:---|
| 日期 | 2026-12-09 |
| 结论 | 运行时依赖 **6 个**、开发依赖 **8 个**；全部纯 JS、无原生编译、无 postinstall |
| 出品方 | `@fzdz`（npm scope），`bin` 名 `jenkins-mcp` |
| 发布坐标 | `@fzdz/jenkins-mcp`；MCP Registry `io.github.fzdz/jenkins-mcp`（待定，见 §7） |

---

## 1. 结论先行

- **不引入 Jenkins SDK**：Jenkins 没有官方 JS SDK，社区包（`jenkins` npm）停留在旧 API 认知且长期不更新。
  我们只用 HTTP + 少量自写逻辑，端点见 [`api-mapping.md`](./api-mapping.md)。
- **不引入 axios / node-fetch / got**：统一用 `undici`，一份依赖同时解决连接池、代理、自签 CA、可中断流。
- **不引入 dotenv / pino / winston / yaml**：配置只读 env 与 JSON，日志自写 60 行，减少供应链面。
- 依赖总量控制：运行时 6 个包 + 其传递依赖约 30–40 个；冷启动 < 150ms。

---

## 2. 运行时依赖

| 包 | 版本 | 用途 | 为什么选它 | 风险 / 备注 |
|:---|:---|:---|:---|:---|
| `@modelcontextprotocol/server` | `^2.5.0` | MCP 服务端核心：`McpServer`、`serveStdio`、`createMcpHandler` | 官方 SDK v2 稳定线，实现 2026-07-28 规范 | 版本迭代快，需锁 minor 并跑契约测试 |
| `@modelcontextprotocol/node` | `^2.1.2` | `toNodeHandler`，把 MCP handler 接到 Node/Express | 官方提供的 Node 适配 | 与 server 版本需配套 |
| `@modelcontextprotocol/express` | `^2.0.2` | `createMcpExpressApp`：Host 校验、CORS、JSON 限制 | 省掉手写安全中间件 | 传递依赖 express 5 |
| `zod` | `^4.6.7` | 入参/配置 schema 校验、从 schema 生成 JSON Schema | MCP 工具 `inputSchema` 的事实标准；SDK 本身依赖它 | v4 与 v3 API 有差异，按 v4 写 |
| `undici` | `^8.14.1` | HTTP 客户端：连接池、`ProxyAgent`、自定义 CA、流式读取 | Node 内置 fetch 不暴露 Agent/Proxy，无法满足自签 CA 与代理需求 | **要求 Node ≥ 22.19.0**；若必须支持 22.15–22.18 则降到 `^7` |
| `fast-xml-parser` | `^5.12.1` | 解析 `config.xml`（取 `<envVars>`、`<triggers>`）与 `systemInfo` 片段 | 体积小、无 CVE 包袱、API 简单 | 仅 `jenkins_get_job_env` 的 `jobConfig` 源使用；解析失败降级 |

**传递依赖关注点**（`npm ls` 需要复核）：

| 传递包 | 来自 | 关注 |
|:---|:---|:---|
| `express@5` | `@modelcontextprotocol/express` | 5.x 与 4.x 中间件签名不同，不要混用 |
| `@opentelemetry/api` | `@modelcontextprotocol/server` | 未启用遥测时不应有运行时开销 |
| `zod` | 多处 | 只允许一个 zod 版本，用 `overrides` 锁定 |

### 2.1 版本策略

- `package.json` 用 `^`，但 `package-lock.json` 提交入库，CI 用 `npm ci`。
- `engines.node`: **`>=22.19.0`**（undici 8 的硬要求）。这一条比参考项目（22.15）更严，需要在 README 里写明；
  若目标用户群里有 22.15/22.16，则把 undici 降到 `^7` 并把 engines 放宽到 `>=22.15.0`。
- `overrides`：`zod`、`ws`（若出现）、`axios`（若传递引入）按需锁定，防止供应链飘移。

---

## 3. 开发依赖

| 包 | 版本 | 用途 |
|:---|:---|:---|
| `typescript` | `^7.0.2` | 编译（`tsc -p tsconfig.build.json`）与类型检查 |
| `@types/node` | `^22` | Node 类型 |
| `@biomejs/biome` | `^2.6.10` | lint + format（替代 eslint + prettier 两套） |
| `vitest` | `^5.1.2` | 单测 / 契约测试 |
| `tsx` | `^4.23.15` | `npm run dev` 直接跑 TS |
| `@modelcontextprotocol/client` | `^2.5.0` | 传输层测试的客户端 |
| `supertest` | `^7.3.2` | HTTP 传输测试（Bearer/Host/CORS/healthz） |
| `@types/supertest` | `^6` | 类型 |

**替代方案与取舍**

| 方案 | 不选的原因 |
|:---|:---|
| eslint + prettier | 两套配置、两倍安装体积；biome 一个二进制搞定 |
| jest + ts-jest | 启动慢、ESM 配置繁琐；vitest 原生 ESM |
| ts-node | 已被 tsx 取代 |
| nock | 对 undici 不生效；用 undici 自带的 `MockAgent` |

---

## 4. 显式不引入

| 包 | 不引入的理由 |
|:---|:---|
| `jenkins`（npm SDK） | 2019 年后基本无维护，API 认知落后；端点简单，自写更可控 |
| `jenkins-api` / `node-jenkins` | 同上，且无 TypeScript 类型 |
| `axios` | undici 已覆盖，且 axios 在 Node 22 上是多余的一层 |
| `node-fetch` | Node 22 内置 fetch；且我们需要 Agent 级控制 |
| `dotenv` | MCP 客户端通过 `env` 注入，不需要读 `.env`；减少"配置来源不明"问题 |
| `pino` / `winston` | 我们只需要 JSON 行日志 + 脱敏，约 60 行代码足够，避免大依赖树 |
| `yaml` / `js-yaml` | 配置用 JSON + JSON Schema，避免 YAML 的隐式类型陷阱 |
| `keytar` / `dotenv-vault` | 凭证交给 MCP 客户端的环境变量注入或企业密钥管理 |
| `express-session` / `cookie-parser` | HTTP 传输无状态；Jenkins 的会话 Cookie 只在密码模式的客户端内部维护 |
| `@octokit/*` | 与 Jenkins 无关，不要为了"生态齐全"引入 |
| `openapi` 生成器 | Jenkins 没有官方 OpenAPI；手写 24 个端点比生成器更省 |

---

## 5. 体积与启动预算

| 指标 | 目标 | 测量方式 |
|:---|:---|:---|
| `npm i -g` 后 `node_modules` 体积 | < 40 MB | `du -sh` |
| 冷启动到 stdio 可响应 | < 300 ms | `time jenkins-mcp --print-tools` |
| 首次工具调用额外开销 | < 50 ms | 本地 mock |
| 发布包体积（tarball） | < 300 KB | `npm pack --dry-run` |

---

## 6. 安全与升级策略

| 项 | 做法 |
|:---|:---|
| 依赖审计 | CI 每次跑 `npm audit --omit=dev`；高危阻断合并 |
| 锁文件 | 提交 `package-lock.json`，CI 用 `npm ci` |
| 版本升级 | 每月一次 `npm outdated` 巡检；MCP SDK 升级必须跑契约测试 |
| 供应链 | 不使用 `postinstall`；`files` 只含 `dist` 与文档 |
| 代码扫描 | CodeQL（js/ts）+ `npm audit` 两个 workflow |
| 许可证 | 只允许 MIT / Apache-2.0 / BSD / ISC；CI 用 `license-checker` 断言 |

---

## 7. 出品方与发布坐标

| 项 | 值 | 状态 |
|:---|:---|:---|
| npm 包名 | `@fzdz/jenkins-mcp` | **已定**（你确认） |
| npm scope | `@fzdz` | **已定**：在公共 npm 新建 `fzdz` 组织后发布（2026-12-09 确认） |
| 可执行名 | `jenkins-mcp` | 已定（`bin` 字段） |
| 代码仓库 | `git.fzyun.io/media/bdc/mbd/ai-agent/jenkins-mcp` | 已有 remote |
| MCP Registry 名 | `io.github.fzdz/jenkins-mcp` | 待定：Registry 的 namespace 通常绑定 GitHub/GitLab 组织，需按实际托管平台调整 |
| Docker 镜像 | `registry.fzyun.io/fzdz/jenkins-mcp`（示例） | 待定 |
| 许可证 | MIT | 建议值与参考项目一致，待你确认 |

### 7.1 关于 `@fzdz` 的实测情况（2026-12-09）

- 公共 npm 上 `@fzdz/jenkins-mcp` → `{"error":"Not found"}`，`@fzdz` 作用域下检索到 **0 个包**。
- 含义：要么该组织尚未在 npmjs 注册，要么只在**内网私服**存在。
- **已选择：公共 npm**。落地步骤：

| 步骤 | 操作 | 备注 |
|:---|:---|:---|
| 1 | 在 npmjs 创建组织 `fzdz` | 组织名全局唯一；创建者账号需开启 2FA |
| 2 | 邀请发布者并设为 `developer`（或专用 CI 账号） | 不要给无关人员 `owner` |
| 3 | 本地 `npm login` 后 `npm publish --access public` | scoped 包**必须**显式 `--access public`，否则默认私有、npx 拉不到 |
| 4 | CI 用 Granular Access Token，scope 限定 `@fzdz`，只授 publish 权限 | 存 GitLab CI 变量，禁止写进仓库 |
| 5 | 校验 `npx -y @fzdz/jenkins-mcp@latest --version` | 发布后必做，确认公共源可拉 |

- 若组织名 `fzdz` 在 npmjs 已被他人占用，则退回"内网私服"或换 scope（需你重新拍板）。

### 7.2 与参考项目的命名差异

| 项 | exchange-owa-mcp | jenkins-mcp（本项目） |
|:---|:---|:---|
| 包名 | `exchange-owa-mcp`（无 scope，公共 npm 可用） | `@fzdz/jenkins-mcp`（带 scope） |
| `mcpName` | `io.github.rengy/exchange-owa-mcp` | `io.github.fzdz/jenkins-mcp`（待定） |
| 发布目标 | 公共 npm | 公共 npm（已定），scope `@fzdz` |

---

## 8. 待确认

| 编号 | 事项 | 影响 |
|:---|:---|:---|
| D1 | ~~`@fzdz` scope 归属~~ | **已定：公共 npmjs 组织 `fzdz`**；下一步是创建组织并拿到 publish 权限 |
| D2 | 是否需要 Docker 镜像与内网镜像仓库地址 | 决定 `Dockerfile` 与发布 workflow |
| D3 | MCP Registry 的 namespace 用 `io.github.fzdz` 还是企业内部命名 | 只影响 `server.json` 元数据 |
| D4 | 许可证是否用 MIT | 影响 `LICENSE` 与 `package.json.license` |
