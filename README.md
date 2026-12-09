# agy-family（Jing 维护的 fork）

> **本 fork 由 Jing 维护**：GitHub [@lijing6006](https://github.com/lijing6006) · 博客 [jingrouer.top](https://jingrouer.top)
>
> 在原版基础上新增 **公用平台门户**（[`platform/`](./platform)）：邮箱注册登录、创建 / 邀请码加入家庭组、每个组自动开通独立看板实例。在线体验：**hub.jingrouer.top**。原版核心代码未做改动。
>
> 本项目 fork 自 [xy-tuoren/agy-family](https://github.com/xy-tuoren/agy-family)，遵循 MIT 协议，感谢原作者的开源工作。

**专为 Google One AI Pro / Ultra（Antigravity）家庭组拼车打造的透明用量看板。**

<p>
  <a href="https://www.npmjs.com/package/agy-family"><img alt="npm version" src="https://flat.badgen.net/npm/v/agy-family?color=E85D04"></a>
  <img alt="Node 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-0EA5E9?style=flat-square">
  <img alt="Zero dependencies" src="https://img.shields.io/badge/dependencies-0-10B981?style=flat-square">
  <a href="./LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/license-MIT-6366F1?style=flat-square"></a>
  <a href="https://linux.do/"><img alt="LINUX DO" src="https://img.shields.io/badge/LINUX_DO-Community-1677FF?style=flat-square"></a>
</p>

**简体中文** · [English](./README.en.md)

> **解决什么痛点？**
> Google 家庭组（最多 6 人）共享同一个 Antigravity 额度池，但官方**只显示总剩余，不展示每个成员各用了多少**——额度提前见底时根本说不清是谁用超了。
>
> **它起什么作用？**
> 每位成员在本机装一个零依赖客户端，只读取本地**纯数值统计**（时间、模型、Token、参考金额）汇总到你们私有的看板里，把**每人用了多少、占共享池几成、有没有超过约定份额**算得明明白白；**绝不上传任何聊天内容、代码或账号密码**。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/xy-tuoren/agy-family)

![Antigravity 家庭组透明看板预览](https://raw.githubusercontent.com/xy-tuoren/agy-family/main/assets/dashboard-preview.png)

<details>
<summary><strong>查看更多界面截图（成员详情 · 暗色模式 · 防篡改审计 · 规则与版本门禁）</strong></summary>

| 成员详情抽屉（本轮限额 · 7 天走势） | 暗色模式 &amp; 24 小时用量节律 |
| :---: | :---: |
| ![成员详情](https://raw.githubusercontent.com/xy-tuoren/agy-family/main/assets/member-detail.png) | ![暗色模式](https://raw.githubusercontent.com/xy-tuoren/agy-family/main/assets/dashboard-dark.png) |

| 防篡改审计与跨时段异常排查 | 配额规则 · 三级定价 · 最低版本门禁 |
| :---: | :---: |
| ![防篡改审计](https://raw.githubusercontent.com/xy-tuoren/agy-family/main/assets/admin-audit.png) | ![配额与规则](https://raw.githubusercontent.com/xy-tuoren/agy-family/main/assets/admin-rules.png) |

</details>

---

## 针对哪些痛点？怎么解决？

- **额度用爆说不清是谁超额 → 看清每人用量与占比**：同时统计 Antigravity 桌面端与 `agy` CLI，对照家庭组共享 5h / 周池，直观展示每人用量占比、约定份额与超额倍数，支持超额群提醒（飞书 / 钉钉 / 企微 / Telegram / Discord）。
- **担心监控工具偷看隐私 → 只传纯数字，随时可自查**：仅只读提取时间桶、模型、Token 和参考金额，**绝不上传提示词、回复、代码、文件路径或 Google 凭据**，随时运行 `agy-family audit` 核对原始上报 JSON。
- **切号混算 / 删记录少报 → 自动免计 + 防篡改对账**：切到非家庭组 Gmail 自动暂停上报避免误算；服务端高水位锁定绝不少算，并内置删记录检测、跨时段异常掉额归因与最低客户端版本门禁。
- **不想专门花钱买服务器 → 零成本私有部署**：零依赖单包，可直接跑在 **Cloudflare Workers + D1 永久免费层**，也支持 **Docker / Node.js SQLite** 自托管。

---

## 快速上手（需 Node.js ≥ 22.13）

### 1. 管理员：部署看板（二选一）

#### 方式一：Cloudflare 免费部署（推荐 · 免服务器）

```sh
npm i -g agy-family
agy-family deploy
```

按终端向导选择本机家庭组主号，即可自动完成 **创建 D1 与 Worker 部署 → 绑定共享额度 → 免密打开看板**。

#### 方式二：Docker / VPS 自托管（内置 SQLite）

- **一行脚本部署**（自动生成管理员密钥，默认仅监听 `127.0.0.1:8787`）：
  ```sh
  curl -fsSL https://raw.githubusercontent.com/xy-tuoren/agy-family/main/scripts/docker-deploy.sh | bash
  ```
- **Docker Compose 部署**（适合配域名与反代）：
  ```sh
  git clone https://github.com/xy-tuoren/agy-family.git && cd agy-family
  cp .env.example .env
  # 在 .env 填写随机 AGY_FAMILY_ADMIN_KEY（可用 openssl rand -hex 32 生成）
  # 前置 Caddy / Nginx / Cloudflare Tunnel 反代时，建议设置 PUBLIC_BASE_URL 与 TRUST_PROXY=1
  docker compose up -d
  ```
- **关联本地 CLI**（用于发邀请和免密打开看板；升级只需 `docker compose pull && docker compose up -d`）：
  ```sh
  agy-family host link --url https://family.example.com --admin-key <AGY_FAMILY_ADMIN_KEY>
  ```

### 2. 管理员：邀请成员

```sh
agy-family invite "Alice" --email "alice@gmail.com" --quota 20
```

会同时生成**发给成员直接粘进 AI 聊天框的话术**，以及终端一行加入命令。

### 3. 成员：一行加入（之后自动同步）

```sh
npm i -g agy-family
agy-family join "agyfam://join?d=..."
```

加入后每轮对话自动同步，并可在 Antigravity IDE / `agy` CLI 中 **0 Token** 使用 `/family` 指令：

- `/family`（支持 `7d` / `cycle` / `30d`）— 查看排行与个人额度进度
- `/family open` — 免密打开网页看板
- `/family audit` — 查看最近一次上报的原始 JSON（验证无隐私）
- `/family sync` · `agy-family update` · `agy-family uninstall` — 手动同步 / 一键升级 / 彻底卸载

### 4. 让 AI 帮你部署与管理（Agent Skill）

一行安装到 Antigravity / Claude Code / Codex / Cursor（[`skills/agy-family/SKILL.md`](./skills/agy-family/SKILL.md)）：

```sh
npx skills add xy-tuoren/agy-family
```

装好后直接对 AI 说「帮我部署 agy-family 看板」或「帮我邀请新成员」即可。

---

## 更多选项与说明

<details>
<summary><strong>更多部署方式（Cloudflare 网页按钮 · <code>docker run</code> · Node.js 裸机 · 免 npm 脚本）</strong></summary>

- **Cloudflare 网页一键部署**（零命令行）：点击下方按钮，按提示设置 `AGY_FAMILY_ADMIN_KEY` 即可上线，之后可用 `agy-family host link` 关联本地 CLI。

  [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/xy-tuoren/agy-family)

- **直接 `docker run`**（前置反代设 `TRUST_PROXY=1` 或 `cloudflare`；仅确认直接暴露公网端口时才改 `BIND_HOST=0.0.0.0`）：
  ```sh
  export AGY_FAMILY_ADMIN_KEY="$(openssl rand -hex 32)"
  docker run -d --name agy-family --restart unless-stopped \
    --cap-drop ALL --security-opt no-new-privileges \
    -p 127.0.0.1:8787:8787 \
    -e AGY_FAMILY_ADMIN_KEY \
    -e BOARD_TITLE="Antigravity 家庭组" \
    -e PUBLIC_BASE_URL="https://family.example.com" \
    -e TRUST_PROXY=1 \
    -v agy_family_data:/data \
    ghcr.io/xy-tuoren/agy-family:latest
  ```
- **Node.js 22 裸机直跑**（免 Docker，使用内置 `node:sqlite`）：
  ```sh
  npm i -g agy-family
  agy-family serve --port 8787
  ```
- **macOS / Linux 免 npm 脚本加入**（支持 `AGY_FAMILY_VERSION` 与 `AGY_FAMILY_SHA256` 校验）：
  ```sh
  curl -fsSL https://raw.githubusercontent.com/xy-tuoren/agy-family/main/scripts/install.sh | bash -s -- "agyfam://join?d=..."
  ```

</details>

<details>
<summary><strong>多家庭组与进阶管理命令</strong></summary>

```sh
agy-family deploy --self --member "组长" --email "master@gmail.com" # 非交互部署
agy-family ls                           # 查看全部托管/加入的家庭组
agy-family host show [--reveal-key]     # 查看当前托管看板信息
agy-family host use <组名或序号>         # 切换当前托管的家庭组
agy-family open <组名或序号>             # 免密打开指定看板
agy-family open --link                  # 生成 5 分钟单次手机临时链接
agy-family master bind                  # 重新选择主号额度来源
agy-family update --server              # 管理员同时升级本地 CLI 与云端看板
```

</details>

<details>
<summary><strong>隐私保护与防篡改原理</strong></summary>

- **零隐私上报**：以只读方式解析本机 `conversations/*.db`（含 `.db-wal` 实时帧与压缩历史），只提取时间桶、模型、Token 与参考金额；Google 凭据仅在本机请求官方额度接口，绝不上传看板。
- **切号自动免计**：成员邮箱仅做 SHA-256 哈希比对，切到非家庭组号时自动跳过上报（看板显示 `非家庭组号 · 免计`）。
- **多层防篡改**：服务端按 `MAX()` 锁定单调高水位绝不少算；提供匿名会话级里程表（抓 `session.wipe` 删记录）、14 天跨时段掉额交集排查、**单人活跃时段掉额换算率对比**（`rate.underreport` 辅助排查按比例缩水上报）、协同额度离群拦截（`quota.outlier`）、设备指纹尾号 `#xxxx` 以及后台可配的最低客户端版本门禁（`426` 拒收旧版）。
- **低写入省额度**：增量脏桶同步 + D1 批量写入将写入量压缩 98%+，满员 6 人家庭组可稳跑 Cloudflare 免费层。

</details>

<details>
<summary><strong>项目结构与本地开发</strong></summary>

```text
packages/
├── core/          # 零依赖只读 SQLite+Protobuf 解析、定价、小时桶聚合、额度读取
├── server-core/   # 共享服务端（API + 明/暗中英看板 + 管理后台 + Webhook）
├── worker/        # Cloudflare Workers + D1 适配层
├── server-node/   # Node.js >=22.13 内置 SQLite 服务端
└── cli/           # 统一零依赖 CLI
skills/
└── agy-family/    # 标准 Agent Skill（SKILL.md + REFERENCE.md）
```

```sh
npm test                 # 运行全部单元、集成与 D1 适配测试
HOST=127.0.0.1 npm run serve
```

</details>

---

## 反馈、鸣谢与开源协议

- 遇到问题或有建议欢迎[提 Issue](https://github.com/xy-tuoren/agy-family/issues)，如果对你的家庭组有帮助欢迎点个 ⭐ Star！
- 感谢 [LINUX DO](https://linux.do/) 社区各位佬友的反馈、交流与支持。
- 采用 [MIT](./LICENSE) 协议完全开源。

## Star History

<a href="https://www.star-history.com/#xy-tuoren/agy-family&Date">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=xy-tuoren/agy-family&type=Date&theme=dark" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=xy-tuoren/agy-family&type=Date" />
   <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=xy-tuoren/agy-family&type=Date" />
 </picture>
</a>
