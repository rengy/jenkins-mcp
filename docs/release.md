# 发布与 OIDC 可信发布

| 项 | 内容 |
|:---|:---|
| 工作流 | [`.github/workflows/publish.yml`](../.github/workflows/publish.yml) |
| 触发 | 推送 `v*` tag，或手动 `workflow_dispatch` 指定 tag |
| 鉴权 | **OIDC 可信发布**（`id-token: write`），不需要 `NPM_TOKEN` 长期密钥 |
| 产物 | 带 [provenance](https://docs.npmjs.com/generating-provenance-statements) 的 npm 包 |
| 已发布 | `@fzdz/jenkins-mcp@0.1.0`（2026-12-09 手工发布）；下一次发布版本 **0.1.1** |

---

## 1. 版本规则（与仓库 AGENTS.md 一致）

1. **不 tag 发版就不改版本号**；
2. 发版前先改 `package.json` 版本并提交；
3. tag 必须是 `v<version>`，与 `package.json` 完全一致（工作流会校验，不一致直接失败）；
4. 禁止默认打 tag 或触发发布。

---

## 2. 一次性前置条件

OIDC 可信发布**只能用于已存在于 npm 的包**。`0.1.0` 已手工发布，因此从 `0.1.1` 起可以走 OIDC。

### 2.1 首次发布（已完成，留档）

```bash
# 1) 确认 npm 上已创建 fzdz 组织（公共包、免费）
npm login

# 2) 本地校验内容
npm pack --dry-run
npm publish --dry-run

# 3) 首次真实发布（需要 automation token 或交互登录）
npm publish --access public
```

### 2.2 配置 Trusted Publisher（若尚未配置）

npm 包页面 → **Settings → Trusted Publisher**：

| 字段 | 值 |
|:---|:---|
| Provider | GitHub Actions |
| Owner | `jenkins-bot` |
| Repository | `jenkins-mcp` |
| Workflow file | `publish.yml` |
| Environment | 留空 |

配置后，`publish.yml` 里的 `npm publish --provenance` 会用 OIDC 换取短期凭证，无需任何 secret。

---

## 3. 常规发版流程

```bash
# 1) 改版本（只在这一步改，且先提交）
npm version 0.1.1 --no-git-tag-version
git add package.json package-lock.json
git commit -m "chore(release) 0.1.1"

# 2) 推代码
git push origin main
git push github main

# 3) 打 tag 并只推到 github（Actions 在 github 上运行）
git tag v0.1.1
git push github v0.1.1
```

工作流会依次：校验 tag 与版本 → lint/typecheck/test/build → 查重 → `npm publish --provenance --access public`。

### 3.1 手动触发

GitHub → Actions → **Publish npm** → Run workflow，输入 `v0.1.1`。

### 3.2 已发布版本

工作流会 `npm view` 查重，已存在则跳过，不会失败。
