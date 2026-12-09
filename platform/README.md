# Jing 家庭组 · 公用门户（platform）

在原版 agy-family 之上加的一层薄门户，由 **Jing** 维护。原项目一行不改，门户只做：

- **账号**：邮箱 + 密码注册/登录（scrypt 哈希、会话 Cookie、登录限流）
- **创建家庭组**：后台通过 Docker API 拉起一个原版实例（独立容器、独立数据卷、独立管理员密钥），并分配子域名 `g….hub.jingrouer.top`
- **邀请码**：组长生成 `JING-XXXXX` 短码；朋友注册登录后输入短码，门户调用该实例的管理员 API 创建成员并下发其专属同步命令
- **多组切换**：「我的家庭组」列表，点「打开看板」直达该组的原版看板

主号额度绑定（`agy-family master bind`）仍在组长自己电脑上完成，与原版流程一致。

## 运行

```bash
docker build -t agy-platform platform/
docker run -d --name agy-platform --restart unless-stopped --network host \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /etc/caddy:/etc/caddy \
  -v agy_platform_data:/data \
  -e BASE_DOMAIN=hub.jingrouer.top \
  agy-platform
```

宿主机 Caddy 主配置需包含一行 `import /etc/caddy/groups.caddy`（门户在建组时自动重写该文件并通过管理 API 热加载）；入口域名经前置 Caddy 反代到 `127.0.0.1:8900`。子域名证书由前置 Caddy 的 on-demand TLS 签发，`ask` 指向门户的 `/api/ondemand`，只允许已创建的组域名。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 8900 | 门户监听端口 |
| `DATA_DIR` | /data | SQLite 数据目录 |
| `BASE_DOMAIN` | hub.jingrouer.top | 组子域名的根域 |
| `INSTANCE_IMAGE` | ghcr.io/xy-tuoren/agy-family:latest | 家庭组实例镜像 |
| `INSTANCE_PORT_START` | 8811 | 实例宿主机端口起始 |
| `MAX_GROUPS` | 20 | 平台家庭组上限 |
| `ONE_GROUP_PER_USER` | 1 | 每账号限建 1 组（0 关闭） |
| `CADDY_DIR` | /etc/caddy | 宿主机 Caddy 配置目录 |
