/**
 * 模块：本地 API Key 设置页
 * 业务：启动只监听 127.0.0.1 的临时 HTTP 服务，让用户在浏览器中填写 Key。
 * 核心：一次性路径 token + 本机回环 + CSP + 不记录请求体；保存后立即关闭服务。
 */
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { normalizeBaseUrl, saveCredentials } from './config.mjs';
import { request } from './http.mjs';

const TOKEN_BYTES = 24;
const MAX_BODY = 32 * 1024;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function pageShell(title, body) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · GD Painter</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:28px;background:radial-gradient(ellipse at 15% 0,rgba(45,87,180,.2),transparent 44%),#0f1115;color:#eef2f8;font:15px/1.6 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
main{width:min(560px,100%);padding:28px;border:1px solid #343b48;border-radius:16px;background:#171a20;box-shadow:0 24px 80px #0008}
header{display:flex;gap:14px;align-items:center;margin-bottom:8px}
.mark{display:grid;place-items:center;width:42px;height:46px;border-radius:13px 5px 13px 5px;background:linear-gradient(140deg,#1f82ff,#6959eb);font-size:20px;font-weight:750}
h1{font-size:23px;line-height:1.25;margin:0 0 3px}
.sub{margin:0;color:#97a1b2;font-size:13px}
.steps{margin:20px 0;padding:14px 16px 14px 34px;border:1px solid #303845;border-radius:10px;background:#12161d;color:#b8c1d0;font-size:13px}
.steps li+li{margin-top:6px}
.steps a{color:#9bb8ff}
.field{display:grid;gap:6px;margin-top:18px}
label{font-weight:600;color:#dce3ef;font-size:13px}
.hint{margin:0;color:#8d98aa;font-size:12px;line-height:1.5}
input{width:100%;min-height:48px;padding:11px 13px;border:1px solid #4a5669;border-radius:9px;background:#10141b;color:#f1f5fb;font:inherit}
input:focus-visible{outline:3px solid #5b8cff;outline-offset:2px}
button{width:100%;min-height:48px;margin-top:24px;border:0;border-radius:10px;background:#3978ff;color:#fff;font:inherit;font-weight:650;cursor:pointer}
button:hover{background:#4a86ff}
.error{padding:10px 12px;border:1px solid #6b3f46;border-radius:8px;background:#2a1b1e;color:#f0a5ad;font-size:13px}
.success{padding:13px 14px;border:1px solid #355647;border-radius:9px;background:#17251f;color:#b9e8cf;font-size:13px}
code{display:block;margin:8px 0;padding:9px 10px;border-radius:7px;background:#10141b;color:#dce6f7;word-break:break-all;font-size:12px}
.note{margin:18px 0 0;color:#7f8a9d;font-size:12px}
.details{margin-top:20px;border-top:1px solid #2d3440;padding-top:14px;color:#9aa6b8;font-size:12px}
summary{cursor:pointer;color:#b9c8e6}
.details ol{padding-left:20px}
@media(max-width:520px){body{padding:14px}main{padding:20px}h1{font-size:20px}}
</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

function formPage({ token, baseUrl, error = '' }) {
  return pageShell('配置 API Key', `
<header><span class="mark" aria-hidden="true">G</span><div><h1 id="page-title">连接 GD Painter</h1><p class="sub">配置本机 CLI 的 API Key</p></div></header>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
<ol class="steps">
  <li>打开 <a href="https://gdai.site/settings" target="_blank" rel="noreferrer">GD Painter 个人设置</a> 并登录。</li>
  <li>进入「API Keys」，创建名为 <strong>AI Agent</strong> 的 key。</li>
  <li>复制以 <code>gdp_</code> 开头的完整 Key，粘贴到下方。</li>
</ol>
<form method="post" action="/setup/${token}" aria-labelledby="page-title">
  <input type="hidden" name="csrf" value="${token}">
  <div class="field">
    <label for="base-url">API Base URL</label>
    <p class="hint" id="base-hint">通常保持默认即可。</p>
    <input id="base-url" name="baseUrl" type="url" value="${escapeHtml(baseUrl)}" required autocomplete="url" spellcheck="false" aria-describedby="base-hint">
  </div>
  <div class="field">
    <label for="api-key">API Key</label>
    <p class="hint" id="key-hint">只提交到本机临时服务，不会写入页面 URL 或日志。</p>
    <input id="api-key" name="apiKey" type="password" required autocomplete="off" spellcheck="false" autocapitalize="none" aria-describedby="key-hint">
  </div>
  <button type="submit">保存并验证</button>
</form>
<div class="details">
  <details><summary>没有账号或找不到 API Keys？</summary><ol><li>GD Painter 不开放注册，账号需要管理员邀请创建。</li><li>登录后打开「个人设置」。</li><li>在「API Keys」中创建 key；如果看不到入口，请联系管理员。</li></ol></details>
</div>
<p class="note">此页面由本机临时服务提供；保存成功后服务会关闭。</p>`);
}

function successPage({ configFile, envFile }) {
  return pageShell('配置完成', `
<header><span class="mark" aria-hidden="true">G</span><div><h1>配置已保存</h1><p class="sub">GD Painter CLI 已可以使用</p></div></header>
<p class="success" role="status">API Key 已验证并保存。可以关闭此页面。</p>
<p class="hint">CLI 配置：</p><code>${escapeHtml(configFile)}</code>
<p class="hint">Shell 环境文件：</p><code>source ${escapeHtml(envFile)}</code>
<p class="note">在终端运行 <code>gd-painter status</code> 查看脱敏连接信息。</p>`);
}

function sendHtml(response, status, html) {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Connection': 'close',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  response.end(html);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('请求体过大。'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function openBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

/** 启动一次性设置页，成功返回 {apiKey, baseUrl, file, envFile}。 */
export async function runWebSetup({ baseUrl, timeoutSeconds = 600, open = true }) {
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  let settle;
  const result = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  let finish;

  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      if (pathname !== `/setup/${token}`) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      if (req.method === 'GET') {
        sendHtml(res, 200, formPage({ token, baseUrl }));
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'GET, POST' });
        res.end();
        return;
      }
      const form = new URLSearchParams(await readBody(req));
      if (form.get('csrf') !== token) {
        sendHtml(res, 400, formPage({ token, baseUrl, error: '页面校验失败，请刷新后重试。' }));
        return;
      }
      const apiKey = (form.get('apiKey') || '').trim();
      const submittedBase = normalizeBaseUrl(form.get('baseUrl') || baseUrl);
      if (!apiKey) {
        sendHtml(res, 400, formPage({ token, baseUrl: submittedBase, error: '请输入 API Key。' }));
        return;
      }
      const candidate = { apiKey, baseUrl: submittedBase };
      try {
        await request(candidate, 'POST', '/projects/cli', { json: {}, timeoutMs: 30000 });
        const saved = await saveCredentials(candidate);
        sendHtml(res, 200, successPage({ configFile: saved.file, envFile: saved.envFile }));
        setTimeout(() => finish(undefined, { ...candidate, ...saved }), 50);
      } catch (error) {
        sendHtml(res, 400, formPage({ token, baseUrl: submittedBase, error: `API Key 验证失败：${error instanceof Error ? error.message : '请重试。'}` }));
      }
    } catch (error) {
      sendHtml(res, 400, formPage({ token, baseUrl, error: error instanceof Error ? error.message : '请求无效。' }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('设置服务启动失败。');
  const url = `http://127.0.0.1:${address.port}/setup/${token}`;
  let timer;
  finish = (error, done) => {
    clearTimeout(timer);
    server.closeAllConnections?.();
    server.close(() => error ? settle.reject(error) : settle.resolve(done));
  };
  process.stderr.write(`API Key 设置页：${url}\n完成后会自动关闭本地服务。\n`);
  if (open) openBrowser(url);
  timer = setTimeout(() => finish(new Error('等待填写 API Key 超时。')), Math.max(30, Number(timeoutSeconds) || 600) * 1000);
  return await result;
}
