// Jing 家庭组 — 公用门户（platform）
// 只做四件事：账号（邮箱注册/登录）、创建家庭组（自动拉起一个原版 agy-family 实例）、
// 输入邀请码加入家庭组、多组切换。看板与数据同步全部由原版实例提供，本门户不改动原项目。
// 零依赖：Node >= 22（node:sqlite / scrypt 均为内置）。

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT || 8900);
const DATA_DIR = process.env.DATA_DIR || '/data';
const BASE_DOMAIN = process.env.BASE_DOMAIN || 'hub.jingrouer.top';
const INSTANCE_IMAGE = process.env.INSTANCE_IMAGE || 'agy-family-jing:latest';
const INSTANCE_PORT_START = Number(process.env.INSTANCE_PORT_START || 8811);
const MAX_GROUPS = Number(process.env.MAX_GROUPS || 20);
const ONE_GROUP_PER_USER = process.env.ONE_GROUP_PER_USER !== '0';
const CADDY_DIR = process.env.CADDY_DIR || '/etc/caddy';
const DOCKER_SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
const PLATFORM_NAME = process.env.PLATFORM_NAME || 'Jing 家庭组';

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'portal.db'));
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  owner_id INTEGER NOT NULL,
  admin_key TEXT NOT NULL,
  port INTEGER NOT NULL,
  container_name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY,
  group_id INTEGER NOT NULL,
  created_by INTEGER NOT NULL,
  used_by INTEGER,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
  user_id INTEGER NOT NULL,
  group_id INTEGER NOT NULL,
  instance_member_id TEXT,
  join_uri TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, group_id)
);
`);

// ---------- helpers ----------
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const now = () => Date.now();

function hashPassword(pw) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + scryptSync(pw, salt, 64).toString('hex');
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const calc = scryptSync(pw, salt, 64);
  const orig = Buffer.from(hash, 'hex');
  return calc.length === orig.length && timingSafeEqual(calc, orig);
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function currentUser(req) {
  const tok = parseCookies(req).pf_session;
  if (!tok) return null;
  const row = db
    .prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?')
    .get(sha256(tok));
  return row || null;
}
function startSession(res, userId, req) {
  const tok = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)').run(sha256(tok), userId, now());
  const secure = (req.headers['x-forwarded-proto'] || '') === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `pf_session=${tok}; HttpOnly; Path=/; Domain=${BASE_DOMAIN}; SameSite=Lax; Max-Age=2592000${secure}`);
}
function endSession(req, res) {
  const tok = parseCookies(req).pf_session;
  if (tok) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(tok));
  res.setHeader('Set-Cookie', `pf_session=; HttpOnly; Path=/; Domain=${BASE_DOMAIN}; Max-Age=0`);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) reject(new Error('body too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readForm(req) {
  const body = await readBody(req);
  return Object.fromEntries(new URLSearchParams(body));
}

// ---------- docker (via unix socket API) ----------
function dockerReq(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        socketPath: DOCKER_SOCKET,
        method,
        path: p,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* ignore */ }
          resolve({ status: res.statusCode, json, text });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function createInstanceContainer({ slug, name, adminKey, port }) {
  const containerName = `agy-platform-${slug}`;
  const create = await dockerReq('POST', `/containers/create?name=${encodeURIComponent(containerName)}`, {
    Image: INSTANCE_IMAGE,
    Env: [
      `AGY_FAMILY_ADMIN_KEY=${adminKey}`,
      `PUBLIC_BASE_URL=https://${slug}.${BASE_DOMAIN}`,
      'TRUST_PROXY=1',
      `BOARD_TITLE=${name}`,
    ],
    HostConfig: {
      Binds: [`agy_platform_${slug}:/data`],
      PortBindings: { '8787/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }] },
      RestartPolicy: { Name: 'unless-stopped' },
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
    },
  });
  if (create.status !== 201) throw new Error(`docker create failed: ${create.status} ${create.text.slice(0, 200)}`);
  const id = create.json.Id;
  const start = await dockerReq('POST', `/containers/${id}/start`);
  if (start.status !== 204 && start.status !== 304) throw new Error(`docker start failed: ${start.status}`);
  return { containerName, containerId: id };
}
async function removeInstanceContainer(containerName) {
  await dockerReq('DELETE', `/containers/${encodeURIComponent(containerName)}?force=true`).catch(() => {});
  await dockerReq('DELETE', `/volumes/agy_platform_${containerName.replace('agy-platform-', '')}?force=true`).catch(() => {});
}

function httpJson(method, urlStr, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname + u.search,
        method,
        headers: {
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* ignore */ }
          resolve({ status: res.statusCode, json, text });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function waitInstanceReady(port, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await httpJson('GET', `http://127.0.0.1:${port}/`, {}, null);
      if (r.status > 0) return true;
    } catch { /* not ready */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

// 调用某个组实例的管理员 API（创建成员 → 拿到该成员的 join 链接）
async function instanceCreateMember(group, { name, email, role }) {
  const origin = `https://${group.slug}.${BASE_DOMAIN}`;
  const r = await httpJson(
    'POST',
    `http://127.0.0.1:${group.port}/api/admin/members`,
    { 'x-admin-key': group.admin_key, Origin: origin },
    { name, email: email || undefined, role: role || 'member' },
  );
  if (r.status !== 201 || !r.json?.inviteUri) {
    throw new Error(`instance create member failed: ${r.status} ${r.text.slice(0, 200)}`);
  }
  return r.json; // { member, token, inviteUri }
}
async function instanceMemberCount(group) {
  try {
    const r = await httpJson('GET', `http://127.0.0.1:${group.port}/api/admin/overview`, { 'x-admin-key': group.admin_key }, null);
    if (r.status === 200 && r.json) {
      const members = r.json.members || r.json.overview?.members || [];
      return Array.isArray(members) ? members.length : null;
    }
  } catch { /* ignore */ }
  return null;
}

// 把请求代理到某个组的实例（board 子域名用：所有人同一个地址，登录后按所选组看自己的看板）
function proxyToInstance(req, res, group) {
  const headers = { ...req.headers, host: `${group.slug}.${BASE_DOMAIN}` };
  delete headers['accept-encoding'];
  const up = http.request(
    { hostname: '127.0.0.1', port: group.port, path: req.url, method: req.method, headers },
    (ur) => {
      res.writeHead(ur.statusCode || 502, ur.headers);
      ur.pipe(res);
    },
  );
  up.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('instance unavailable');
  });
  req.pipe(up);
}

// ---------- caddy ----------
function regenCaddy() {
  const groups = db.prepare('SELECT slug, port FROM groups ORDER BY id').all();
  const boardBlock = `board.${BASE_DOMAIN} {\n    tls internal\n    reverse_proxy 127.0.0.1:${PORT}\n}`;
  // 组子域名只供客户端同步（Bearer 令牌）与已登录浏览器使用，未登录一律跳回门户登录
  const groupBlocks = groups
    .map((g) => `${g.slug}.${BASE_DOMAIN} {
    tls internal
    @api header Authorization *
    handle @api {
        reverse_proxy 127.0.0.1:${g.port}
    }
    @adm header X-Admin-Key *
    handle @adm {
        reverse_proxy 127.0.0.1:${g.port}
    }
    handle /health {
        reverse_proxy 127.0.0.1:${g.port}
    }
    @logged header Cookie *pf_session=*
    handle @logged {
        reverse_proxy 127.0.0.1:${g.port}
    }
    handle {
        redir https://${BASE_DOMAIN}/login 302
    }
}`)
    .join('\n\n');
  fs.writeFileSync(path.join(CADDY_DIR, 'groups.caddy'), boardBlock + '\n\n' + groupBlocks + '\n');
  // 通过 Caddy 管理 API 热加载主配置（主配置里有一行 import groups.caddy）
  const main = fs.readFileSync(path.join(CADDY_DIR, 'Caddyfile'), 'utf8');
  const req = http.request(
    { hostname: '127.0.0.1', port: 2019, path: '/load', method: 'POST', headers: { 'Content-Type': 'text/caddyfile' } },
    (res) => res.resume(),
  );
  req.on('error', () => {});
  req.end(main);
}

// ---------- html ----------
const LOGO = '/assets/logo.png';
function layout(user, title, content) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(title)} · ${esc(PLATFORM_NAME)}</title>
<link rel="icon" href="${LOGO}"/>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;color:#232733;background:linear-gradient(180deg,#fffaf0,#fffdf6 220px);min-height:100vh;display:flex;flex-direction:column}
a{color:#b8860b;text-decoration:none}
header{display:flex;align-items:center;gap:10px;padding:14px 22px;border-bottom:1px solid #f0e7cd;background:rgba(255,253,246,.85)}
header img{width:34px;height:34px;object-fit:contain}
.brand{font-size:17px;font-weight:700}.brand small{display:block;font-size:11px;font-weight:400;color:#9a8f6d;letter-spacing:1.2px}
.hright{margin-left:auto;display:flex;gap:12px;align-items:center;font-size:13px;color:#6b7280}
main{flex:1;width:100%;max-width:880px;margin:0 auto;padding:24px 18px 34px}
footer{border-top:1px solid #f0e7cd;padding:12px 22px;display:flex;gap:14px;align-items:center;font-size:12.5px;color:#6b7280;flex-wrap:wrap}
footer img{width:20px;height:20px;object-fit:contain}
.credit{margin-left:auto;font-size:11px;color:#c9bd97}
.btn{border:none;cursor:pointer;border-radius:9px;font-size:14px;padding:9px 18px;background:#f5b301;color:#231a00;font-weight:700;display:inline-block}
.btn.ghost{background:transparent;border:1px solid #e3d9ba;color:#4b5563;font-weight:500}
.btn.sm{padding:7px 12px;font-size:13px}
.card{background:#fff;border:1px solid #f0e7cd;border-radius:14px;padding:18px}
.err{background:#fdf0f0;border:1px solid #f3c2c2;color:#a33;border-radius:10px;padding:10px 14px;font-size:13.5px;margin-bottom:14px}
.ok{background:#effaf1;border:1px solid #bfe6c8;color:#256b35;border-radius:10px;padding:10px 14px;font-size:13.5px;margin-bottom:14px}
.field{margin-bottom:13px}.field label{font-size:12.5px;color:#6b7280;display:block;margin-bottom:5px}
.field input{width:100%;border:1px solid #e3d9ba;border-radius:9px;padding:10px 12px;font-size:14px;background:#fffdf6}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px}
.badge{font-size:10.5px;padding:2px 8px;border-radius:999px;font-weight:600;background:#eef2ff;color:#4f46e5}
.badge.owner{background:#f5b301;color:#231a00}
.gmeta{font-size:12px;color:#9a8f6d;margin:6px 0 12px}
.actions{display:flex;gap:8px;flex-wrap:wrap}
.cmd{background:#232733;color:#e8eaf2;border-radius:12px;padding:14px 16px;font-family:ui-monospace,Consolas,monospace;font-size:12.5px;line-height:1.7;overflow-x:auto;white-space:nowrap;margin:10px 0}
.cmd .y{color:#ffc531}
.chip{display:inline-flex;gap:9px;align-items:center;background:#fff;border:1px solid #e3d9ba;border-radius:10px;padding:8px 12px;font-size:13.5px;letter-spacing:1px;font-weight:600;margin:0 8px 8px 0}
.chip small{font-weight:400;letter-spacing:0;color:#9a8f6d;font-size:11.5px}
.chip.used{opacity:.45}
h2{font-size:19px;margin-bottom:6px}h3{font-size:15.5px}
.hint{font-size:12.5px;color:#9a8f6d;margin-bottom:16px}
.login-wrap{flex:1;display:flex;align-items:center;justify-content:center;padding:34px 16px}
.login-card{width:350px;max-width:94%;background:#fff;border:1px solid #f0e7cd;border-radius:16px;padding:28px 26px 22px;box-shadow:0 10px 34px rgba(120,90,0,.07);text-align:center}
.login-card img{width:64px;height:64px;object-fit:contain}
.login-card h1{font-size:21px;margin:8px 0 4px}
.login-card .sub{font-size:12.5px;color:#9a8f6d;margin-bottom:18px}
.login-card .field{text-align:left}
.login-card .btn{width:100%;padding:11px}
</style></head>
<body>
${content}
<footer>
  <span style="display:flex;align-items:center;gap:7px;font-weight:600;color:#4b5563"><img src="${LOGO}" alt=""/>© 2026 Jing</span>
  <a href="https://github.com/lijing6006" target="_blank" rel="noopener">GitHub · lijing6006</a>
  <a href="https://jingrouer.top" target="_blank" rel="noopener">博客 · jingrouer.top</a>
  ${user ? `<span style="margin-left:6px">${esc(user.email)}</span>` : ''}
  <span class="credit">基于开源项目 agy-family 二次开发 · 原作者 xy-tuoren（MIT）</span>
</footer>
</body></html>`;
}
function headerHtml(user) {
  return `<header><img src="${LOGO}" alt="logo"/><div class="brand">${esc(PLATFORM_NAME)}<small>ANTIGRAVITY CARPOOL</small></div>
  <div class="hright">${user ? `<span>${esc(user.email)}</span><form method="post" action="/logout" style="display:inline"><button class="btn ghost sm" type="submit">退出</button></form>` : ''}</div></header>`;
}
function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}
function redirect(res, to) {
  res.writeHead(302, { Location: to });
  res.end();
}

// ---------- login rate limit ----------
const loginFails = new Map();
function loginBlocked(ip) {
  const e = loginFails.get(ip);
  if (!e) return false;
  if (Date.now() - e.ts > 10 * 60 * 1000) { loginFails.delete(ip); return false; }
  return e.n >= 10;
}
function loginFail(ip) {
  const e = loginFails.get(ip) || { n: 0, ts: Date.now() };
  e.n += 1; e.ts = Date.now();
  loginFails.set(ip, e);
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://internal');
    const p = url.pathname;
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();

    if (p === '/healthz') { res.writeHead(200); return res.end('ok'); }
    if (p === '/assets/logo.png') {
      const buf = fs.readFileSync(path.join(__dirname, '..', 'assets', 'logo.png'));
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
      return res.end(buf);
    }
    // Caddy on-demand TLS 校验：只允许已创建的组域名签证书
    if (p === '/api/ondemand') {
      const domain = (url.searchParams.get('domain') || '').toLowerCase();
      let okDomain = domain === BASE_DOMAIN || domain === 'board.' + BASE_DOMAIN;
      if (!okDomain && domain.endsWith('.' + BASE_DOMAIN)) {
        const slug = domain.slice(0, -(BASE_DOMAIN.length + 1));
        okDomain = !!db.prepare('SELECT 1 FROM groups WHERE slug = ?').get(slug);
      }
      res.writeHead(okDomain ? 200 : 404);
      return res.end(okDomain ? 'ok' : 'no');
    }

    const user = currentUser(req);

    // ---- board 子域名：所有人同一个看板地址，登录后按所选组（bg cookie）代理到对应实例 ----
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    if (host === 'board.' + BASE_DOMAIN) {
      if (!user) return redirect(res, `https://${BASE_DOMAIN}/login`);
      const gid = Number(parseCookies(req).bg || 0);
      const group = gid ? db.prepare('SELECT * FROM groups WHERE id = ?').get(gid) : null;
      const mem = group && db.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND group_id = ?').get(user.id, group.id);
      if (!group || !mem) return redirect(res, `https://${BASE_DOMAIN}/home`);
      return proxyToInstance(req, res, group);
    }

    // ---- auth pages ----
    if ((p === '/login' || p === '/register') && req.method === 'GET') {
      if (user) return redirect(res, '/home');
      const isReg = p === '/register';
      const err = url.searchParams.get('err');
      const content = `${headerHtml(null)}
      <div class="login-wrap"><div class="login-card">
        <img src="${LOGO}" alt="logo"/>
        <h1>${esc(PLATFORM_NAME)}</h1>
        <p class="sub">ANTIGRAVITY 拼车用量平台</p>
        ${err ? `<div class="err">${esc(err)}</div>` : ''}
        <form method="post" action="${isReg ? '/register' : '/login'}">
          ${isReg ? '<div class="field"><label>昵称（组内显示名）</label><input name="display_name" maxlength="30" placeholder="例如 Jing"/></div>' : ''}
          <div class="field"><label>邮箱</label><input name="email" type="email" required placeholder="you@example.com"/></div>
          <div class="field"><label>密码（至少 8 位）</label><input name="password" type="password" required minlength="8"/></div>
          <button class="btn" type="submit">${isReg ? '注 册' : '登 录'}</button>
        </form>
        <div style="margin-top:14px;font-size:12.5px;color:#6b7280">${isReg ? '已有账号？<a href="/login">去登录</a>' : '还没有账号？<a href="/register">立即注册</a>'}</div>
      </div></div>`;
      return sendHtml(res, 200, layout(null, isReg ? '注册' : '登录', content));
    }
    if (req.method === 'POST' && p === '/register') {
      const f = await readForm(req);
      const email = String(f.email || '').trim().toLowerCase();
      const password = String(f.password || '');
      const display = String(f.display_name || '').trim().slice(0, 30) || email.split('@')[0];
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return redirect(res, '/register?err=' + encodeURIComponent('邮箱格式不正确'));
      if (password.length < 8) return redirect(res, '/register?err=' + encodeURIComponent('密码至少 8 位'));
      if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return redirect(res, '/register?err=' + encodeURIComponent('该邮箱已注册，请直接登录'));
      const info = db.prepare('INSERT INTO users (email, display_name, pass_hash, created_at) VALUES (?, ?, ?, ?)')
        .run(email, display, hashPassword(password), now());
      startSession(res, Number(info.lastInsertRowid), req);
      return redirect(res, '/home');
    }
    if (req.method === 'POST' && p === '/login') {
      if (loginBlocked(ip)) return redirect(res, '/login?err=' + encodeURIComponent('尝试次数过多，请 10 分钟后再试'));
      const f = await readForm(req);
      const email = String(f.email || '').trim().toLowerCase();
      const password = String(f.password || '');
      const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      if (!u || !verifyPassword(password, u.pass_hash)) {
        loginFail(ip);
        return redirect(res, '/login?err=' + encodeURIComponent('邮箱或密码不正确'));
      }
      startSession(res, u.id, req);
      return redirect(res, '/home');
    }
    if (req.method === 'POST' && p === '/logout') {
      endSession(req, res);
      return redirect(res, '/login');
    }

    if (!user) return redirect(res, '/login');

    // ---- 选择当前组并跳到统一看板地址 ----
    const gt = p.match(/^\/goto\/(\d+)$/);
    if (gt && req.method === 'GET') {
      const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(Number(gt[1]));
      const mem = group && db.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND group_id = ?').get(user.id, group.id);
      if (!group || !mem) return redirect(res, '/home?err=' + encodeURIComponent('你不是该家庭组的成员'));
      const secure = (req.headers['x-forwarded-proto'] || '') === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `bg=${group.id}; HttpOnly; Path=/; Domain=${BASE_DOMAIN}; SameSite=Lax; Max-Age=2592000${secure}`);
      return redirect(res, `https://board.${BASE_DOMAIN}/`);
    }

    // ---- home ----
    if (p === '/' || p === '/home') {
      const rows = db.prepare(`
        SELECT g.*, m.role AS my_role, m.join_uri
        FROM groups g JOIN memberships m ON m.group_id = g.id AND m.user_id = ?
        ORDER BY g.id`).all(user.id);
      const cards = [];
      for (const g of rows) {
        const count = await instanceMemberCount(g);
        const isOwner = g.owner_id === user.id;
        cards.push(`<div class="card">
          <h3>${esc(g.name)} ${isOwner ? '<span class="badge owner">组长</span>' : '<span class="badge">成员</span>'}</h3>
          <div class="gmeta">成员 ${count ?? '—'} / 6</div>
          <div class="actions">
            <a class="btn sm" href="/goto/${g.id}">打开看板</a>
            ${isOwner ? `<a class="btn ghost sm" href="/groups/${g.id}/invites">邀请码</a>` : ''}
            <a class="btn ghost sm" href="/groups/${g.id}/sync">同步命令</a>
          </div>
          <div style="font-size:11.5px;color:#9a8f6d;margin-top:10px">首次使用需在本机运行一次同步命令完成绑定，之后自动同步</div></div>`);
      }
      const msg = url.searchParams.get('msg');
      const err = url.searchParams.get('err');
      const content = `${headerHtml(user)}
      <main>
        ${msg ? `<div class="ok">${esc(msg)}</div>` : ''}${err ? `<div class="err">${esc(err)}</div>` : ''}
        <h2>我的家庭组</h2>
        <p class="hint">点「打开看板」进入该组的看板（所有组共用一个看板地址，登录后显示你所在组的数据）</p>
        <div class="grid">
          ${cards.join('')}
          <form method="post" action="/groups" class="card" style="border-style:dashed">
            <h3 style="margin-bottom:10px">＋ 创建家庭组</h3>
            <div class="field"><label>家庭组名称</label><input name="name" maxlength="30" required placeholder="例如：Pro 拼车一号车"/></div>
            <button class="btn sm" type="submit">创 建</button>
            <div style="font-size:11.5px;color:#9a8f6d;margin-top:8px">${ONE_GROUP_PER_USER ? '每账号限建 1 个 · ' : ''}创建后自动开通专属看板</div>
          </form>
        </div>
        <form method="post" action="/join" class="card" style="margin-top:16px;display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
          <div class="field" style="flex:1;min-width:220px;margin:0"><label>加入家庭组 — 输入组长给你的邀请码</label><input name="code" placeholder="如 JING-8F3K" style="letter-spacing:1px"/></div>
          <button class="btn" type="submit">加 入</button>
        </form>
      </main>`;
      return sendHtml(res, 200, layout(user, '我的家庭组', content));
    }

    // ---- create group ----
    if (req.method === 'POST' && p === '/groups') {
      const f = await readForm(req);
      const name = String(f.name || '').trim().slice(0, 30);
      if (!name) return redirect(res, '/home?err=' + encodeURIComponent('请填写家庭组名称'));
      if (ONE_GROUP_PER_USER && db.prepare('SELECT 1 FROM groups WHERE owner_id = ?').get(user.id))
        return redirect(res, '/home?err=' + encodeURIComponent('每个账号只能创建一个家庭组'));
      const total = db.prepare('SELECT COUNT(*) AS n FROM groups').get().n;
      if (total >= MAX_GROUPS) return redirect(res, '/home?err=' + encodeURIComponent('平台家庭组数量已达上限，请稍后再试'));
      const slug = 'g' + randomBytes(5).toString('hex');
      const row = db.prepare('SELECT MAX(port) AS mp FROM groups').get();
      const port = (row.mp || INSTANCE_PORT_START - 1) + 1;
      const adminKey = randomBytes(24).toString('hex');
      let created;
      try {
        created = await createInstanceContainer({ slug, name, adminKey, port });
        const ready = await waitInstanceReady(port);
        if (!ready) throw new Error('instance did not become ready in time');
        const info = db.prepare('INSERT INTO groups (slug, name, owner_id, admin_key, port, container_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(slug, name, user.id, adminKey, port, created.containerName, now());
        const group = { id: Number(info.lastInsertRowid), slug, name, admin_key: adminKey, port };
        regenCaddy();
        const m = await instanceCreateMember(group, { name: user.display_name, email: user.email, role: 'manager' });
        db.prepare('INSERT INTO memberships (user_id, group_id, instance_member_id, join_uri, role, joined_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(user.id, group.id, m.member.id, m.inviteUri, 'owner', now());
        return redirect(res, `/goto/${group.id}`);
      } catch (e) {
        if (created) await removeInstanceContainer(created.containerName);
        db.prepare('DELETE FROM groups WHERE slug = ?').run(slug);
        return redirect(res, '/home?err=' + encodeURIComponent('创建失败：' + e.message.slice(0, 120)));
      }
    }

    // ---- join ----
    if (req.method === 'POST' && p === '/join') {
      const f = await readForm(req);
      const code = String(f.code || '').trim().toUpperCase();
      const inv = db.prepare('SELECT * FROM invites WHERE code = ? AND used_by IS NULL').get(code);
      if (!inv) return redirect(res, '/home?err=' + encodeURIComponent('邀请码无效或已被使用'));
      const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(inv.group_id);
      if (!group) return redirect(res, '/home?err=' + encodeURIComponent('邀请码对应的家庭组不存在'));
      if (db.prepare('SELECT 1 FROM memberships WHERE user_id = ? AND group_id = ?').get(user.id, group.id))
        return redirect(res, '/home?err=' + encodeURIComponent('你已经是该家庭组的成员'));
      try {
        const m = await instanceCreateMember(group, { name: user.display_name, email: user.email, role: 'member' });
        db.prepare('INSERT INTO memberships (user_id, group_id, instance_member_id, join_uri, role, joined_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(user.id, group.id, m.member.id, m.inviteUri, 'member', now());
        db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE code = ?').run(user.id, now(), code);
        return redirect(res, `/goto/${group.id}`);
      } catch (e) {
        return redirect(res, '/home?err=' + encodeURIComponent('加入失败：' + e.message.slice(0, 120)));
      }
    }

    // ---- group subpages ----
    const gm = p.match(/^\/groups\/(\d+)\/(sync|invites)$/);
    if (gm && req.method === 'GET') {
      const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(Number(gm[1]));
      const mem = group && db.prepare('SELECT * FROM memberships WHERE user_id = ? AND group_id = ?').get(user.id, group.id);
      if (!group || !mem) return redirect(res, '/home?err=' + encodeURIComponent('你不是该家庭组的成员'));
      if (gm[2] === 'sync') {
        const joinCmd = `npm i -g agy-family && agy-family join "${mem.join_uri || ''}"`;
        const content = `${headerHtml(user)}
        <main>
          ${url.searchParams.get('msg') ? `<div class="ok">${esc(url.searchParams.get('msg'))}</div>` : ''}
          <h2>「${esc(group.name)}」· 我的同步命令</h2>
          <p class="hint">在本机终端运行一次（需 Node ≥ 22.13），之后每轮对话自动同步用量；换电脑/重装后重新运行即可。</p>
          <div class="cmd">${esc(joinCmd)}</div>
          <div class="actions">
            <button class="btn sm" onclick="navigator.clipboard.writeText(document.querySelector('.cmd').innerText)">复制命令</button>
            <a class="btn ghost sm" href="/goto/${group.id}">打开看板</a>
            <a class="btn ghost sm" href="/home">返回我的家庭组</a>
          </div>
          <p class="hint" style="margin-top:16px">主号额度绑定：在运行过上面命令的电脑上执行 <b>agy-family master bind</b> 并选择家庭组主号（仅组长需要）。</p>
        </main>`;
        return sendHtml(res, 200, layout(user, '同步命令', content));
      }
      // invites (owner only)
      if (group.owner_id !== user.id) return redirect(res, '/home?err=' + encodeURIComponent('只有组长可以管理邀请码'));
      const list = db.prepare(`
        SELECT i.*, u.email AS used_email FROM invites i LEFT JOIN users u ON u.id = i.used_by
        WHERE i.group_id = ? ORDER BY i.created_at DESC`).all(group.id);
      const chips = list.map((i) =>
        i.used_by
          ? `<span class="chip used">${esc(i.code)}<small>已被 ${esc(i.used_email || '')} 使用</small></span>`
          : `<span class="chip">${esc(i.code)}<small>未使用</small></span>`).join('');
      const content = `${headerHtml(user)}
      <main>
        ${url.searchParams.get('msg') ? `<div class="ok">${esc(url.searchParams.get('msg'))}</div>` : ''}
        <h2>「${esc(group.name)}」· 邀请码</h2>
        <p class="hint">把邀请码发给朋友，对方在本平台注册登录后，在首页输入邀请码即可加入（家庭组最多 6 人，含组长）。</p>
        <div style="margin-bottom:16px">${chips || '<span style="color:#9a8f6d;font-size:13px">还没有邀请码</span>'}</div>
        <form method="post" action="/groups/${group.id}/invites"><button class="btn" type="submit">＋ 生成邀请码</button>
        <a class="btn ghost" href="/home" style="margin-left:8px">返回</a></form>
      </main>`;
      return sendHtml(res, 200, layout(user, '邀请码', content));
    }
    const gi = p.match(/^\/groups\/(\d+)\/invites$/);
    if (req.method === 'POST' && gi) {
      const group = db.prepare('SELECT * FROM groups WHERE id = ?').get(Number(gi[1]));
      if (!group || group.owner_id !== user.id) return redirect(res, '/home');
      const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      let code;
      do {
        code = 'JING-' + Array.from(randomBytes(5)).map((b) => alphabet[b % alphabet.length]).join('');
      } while (db.prepare('SELECT 1 FROM invites WHERE code = ?').get(code));
      db.prepare('INSERT INTO invites (code, group_id, created_by, created_at) VALUES (?, ?, ?, ?)').run(code, group.id, user.id, now());
      return redirect(res, `/groups/${group.id}/invites?msg=` + encodeURIComponent(`邀请码 ${code} 已生成，发给朋友即可`));
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('not found');
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('server error: ' + e.message);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`platform listening on :${PORT}, base domain ${BASE_DOMAIN}`);
  try { regenCaddy(); } catch (e) { console.log('regenCaddy at startup failed:', e.message); }
});
