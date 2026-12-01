/**
 * 模块：CLI 回归测试
 * 业务：用本地 mock server 验证首次缺 Key 引导、non-interactive setup 和生成任务 JSON。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { envFileContents } from '../src/config.mjs';

const execFileAsync = promisify(execFile);
const bin = path.resolve('bin/gd-painter.mjs');

async function listen(handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return { server, baseUrl: `http://127.0.0.1:${address.port}/api` };
}

async function close(server) {
  await new Promise(resolve => server.close(resolve));
}

async function tempHome() {
  return mkdtemp(path.join(os.tmpdir(), 'gd-painter-cli-'));
}

test('missing key opens setup page automatically and continues generation', async () => {
  const home = await tempHome();
  let taskPayload;
  const mock = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url === '/api/projects/cli') {
      res.end(JSON.stringify({ code: 0, data: { id: 'project-1' } }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/tasks') {
      taskPayload = body;
      res.end(JSON.stringify({ code: 0, data: { id: 'task-1', status: 'queued' } }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: 404, message: 'not found' }));
  });
  try {
    let stdout = '';
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [
        bin, 'generate', '--prompt', 'first run', '--no-wait',
        '--no-open', '--timeout', '30', '--base-url', mock.baseUrl,
      ], {
        env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), GD_PAINTER_API_KEY: '' },
      });
      let stderr = '';
      let submitted = false;
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('auto setup timed out'));
      }, 5000);
      child.stdout.on('data', chunk => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', chunk => {
        stderr += chunk.toString();
        const match = stderr.match(/http:\/\/127\.0\.0\.1:\d+\/setup\/[a-f0-9]+/);
        if (!match || submitted) return;
        submitted = true;
        const url = match[0];
        const token = url.split('/').pop();
        void (async () => {
          assert.equal((await fetch(url)).status, 200);
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ csrf: token, apiKey: 'gdp_auto_setup_key' }),
          });
          assert.equal(response.status, 200, await response.text());
        })().catch(error => {
          child.kill('SIGKILL');
          reject(error);
        });
      });
      child.on('error', reject);
      child.on('close', code => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`generate exited ${code}: ${stderr}`));
      });
    });
    assert.equal(taskPayload.prompt, 'first run');
    assert.equal(JSON.parse(stdout).task_id, 'task-1');
    const saved = JSON.parse(await readFile(path.join(home, '.config', 'gd-painter', 'config.json'), 'utf8'));
    assert.equal(saved.apiKey, 'gdp_auto_setup_key');
    assert.equal(saved.baseUrl, mock.baseUrl);
  } finally {
    await close(mock.server);
    await rm(home, { recursive: true, force: true });
  }
});

test('setup validates key and saves config', async () => {
  const home = await tempHome();
  let called = false;
  const mock = await listen((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url === '/api/projects/cli') {
      called = true;
      res.end(JSON.stringify({ code: 0, data: { id: 'project-1' } }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: 404, message: 'not found' }));
  });
  try {
    const { stdout } = await execFileAsync(process.execPath, [
      bin, 'setup', '--api-key', 'gdp_test_key_123456', '--base-url', mock.baseUrl,
    ], { env: { ...process.env, HOME: home } });
    assert.equal(called, true);
    assert.match(stdout, /"ok": true/);
    const saved = JSON.parse(await readFile(path.join(home, '.config', 'gd-painter', 'config.json'), 'utf8'));
    assert.equal(saved.apiKey, 'gdp_test_key_123456');
    assert.equal(saved.baseUrl, mock.baseUrl);
    assert.match(await readFile(path.join(home, '.config', 'gd-painter', 'env.sh'), 'utf8'), /GD_PAINTER_API_KEY='gdp_test_key_123456'/);
  } finally {
    await close(mock.server);
    await rm(home, { recursive: true, force: true });
  }
});

test('setup serves a local page and saves the submitted key', async () => {
  const home = await tempHome();
  const mock = await listen((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url === '/api/projects/cli') {
      res.end(JSON.stringify({ code: 0, data: { id: 'project-1' } }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: 404, message: 'not found' }));
  });
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [bin, 'setup', '--no-open', '--timeout', '30', '--base-url', mock.baseUrl], {
        env: {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: path.join(home, '.config'),
          GD_PAINTER_API_KEY: '',
          GD_PAINTER_BASE_URL: mock.baseUrl,
        },
      });
      let stderr = '';
      let submitted = false;
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('setup process timed out'));
      }, 5000);
      child.stderr.on('data', chunk => {
        stderr += chunk.toString();
        const match = stderr.match(/http:\/\/127\.0\.0\.1:\d+\/setup\/[a-f0-9]+/);
        if (!match || submitted) return;
        submitted = true;
        const url = match[0];
        const token = url.split('/').pop();
        void (async () => {
          const page = await fetch(url);
          assert.equal(page.status, 200);
          assert.match(await page.text(), /API Key/);
          const saved = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ csrf: token, apiKey: 'gdp_form_key_123456' }),
          });
          const savedText = await saved.text();
          assert.equal(saved.status, 200, savedText);
          assert.match(savedText, /配置已保存/);
        })().catch(error => {
          child.kill('SIGKILL');
          reject(error);
        });
      });
      child.on('error', reject);
      child.on('close', code => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`setup exited ${code}: ${stderr}`));
      });
    });
    const saved = JSON.parse(await readFile(path.join(home, '.config', 'gd-painter', 'config.json'), 'utf8'));
    assert.equal(saved.apiKey, 'gdp_form_key_123456');
    assert.match(await readFile(path.join(home, '.config', 'gd-painter', 'env.sh'), 'utf8'), /GD_PAINTER_API_KEY='gdp_form_key_123456'/);
  } finally {
    await close(mock.server);
    await rm(home, { recursive: true, force: true });
  }
});

test('windows environment file uses PowerShell assignments', () => {
  const text = envFileContents({ apiKey: "gdp_a'b", baseUrl: 'https://gdai.site/api' }, 'win32');
  assert.match(text, /^\$env:GD_PAINTER_API_KEY = 'gdp_a''b'/m);
  assert.match(text, /^\$env:GD_PAINTER_BASE_URL = 'https:\/\/gdai\.site\/api'/m);
});

test('config falls back to temp dir when home config is not writable', async () => {
  const home = await tempHome();
  const blocked = path.join(home, 'blocked-config');
  const temp = path.join(home, 'tmp');
  await Promise.all([
    writeFile(blocked, 'not a directory'),
    mkdir(temp, { recursive: true }),
  ]);
  const mock = await listen((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url === '/api/projects/cli') {
      res.end(JSON.stringify({ code: 0, data: { id: 'project-1' } }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: 404, message: 'not found' }));
  });
  try {
    const { stdout } = await execFileAsync(process.execPath, [
      bin, 'setup', '--api-key', 'gdp_fallback_key', '--base-url', mock.baseUrl,
    ], {
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: blocked, TMPDIR: temp, GD_PAINTER_API_KEY: '' },
    });
    const saved = JSON.parse(stdout);
    assert.match(saved.config_file, new RegExp(`${path.sep}tmp${path.sep}gd-painter${path.sep}config\\.json$`));
    assert.equal(JSON.parse(await readFile(path.join(temp, 'gd-painter', 'config.json'), 'utf8')).apiKey, 'gdp_fallback_key');
  } finally {
    await close(mock.server);
    await rm(home, { recursive: true, force: true });
  }
});

test('generate submits a preset task and returns result JSON', async () => {
  const home = await tempHome();
  let taskPayload;
  const mock = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST' && req.url === '/api/projects/cli') {
      res.end(JSON.stringify({ code: 0, data: { id: 'project-1' } }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/tasks') {
      taskPayload = body;
      res.end(JSON.stringify({ code: 0, data: { id: 'task-1', status: 'queued' } }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/projects/project-1/tasks') {
      res.end(JSON.stringify({ code: 0, data: [{ id: 'task-1', status: 'succeeded', result: { assets: [{ url: 'https://example.test/result.png', mime_type: 'image/png' }] } }] }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ code: 404, message: 'not found' }));
  });
  try {
    const { stdout } = await execFileAsync(process.execPath, [
      bin, 'generate', '--prompt', '补充蓝衣服', '--preset', 'character-sheet', '--no-wait',
    ], {
      env: {
        ...process.env,
        HOME: home,
        GD_PAINTER_API_KEY: 'gdp_test_key_123456',
        GD_PAINTER_BASE_URL: mock.baseUrl,
      },
    });
    assert.equal(taskPayload.recipeId, 'character-sheet');
    assert.equal(taskPayload.prompt, '补充蓝衣服');
    assert.equal(taskPayload.model, 'sunburst');
    assert.equal(taskPayload.provider, undefined);
    const result = JSON.parse(stdout);
    assert.equal(result.ok, true);
    assert.equal(result.task_id, 'task-1');
    assert.equal(result.project_id, 'project-1');
  } finally {
    await close(mock.server);
    await rm(home, { recursive: true, force: true });
  }
});

test('models list works without an API key', async () => {
  const home = await tempHome();
  try {
    const { stdout } = await execFileAsync(process.execPath, [bin, 'models', 'list'], { env: { ...process.env, HOME: home } });
    const result = JSON.parse(stdout);
    assert.deepEqual(result.models.map(item => item.name), [
      'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-lowprice', 'nano-banana-2.1-lowprice',
    ]);
    assert.equal(result.models.filter(item => item.default).length, 1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('generate maps a display model name to model id and provider', async () => {
  const home = await tempHome();
  let taskPayload;
  const mock = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/projects/cli') return res.end(JSON.stringify({ code: 0, data: { id: 'project-1' } }));
    taskPayload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    res.end(JSON.stringify({ code: 0, data: { id: 'task-1', status: 'queued' } }));
  });
  try {
    await execFileAsync(process.execPath, [
      bin, 'generate', '--prompt', '茶壶', '--model', 'nano-banana-2.1-lowprice', '--no-wait',
    ], { env: { ...process.env, HOME: home, GD_PAINTER_API_KEY: 'gdp_test_key_123456', GD_PAINTER_BASE_URL: mock.baseUrl } });
    assert.equal(taskPayload.model, 'zhenzhen-image-nb-2.1-lowprice');
    assert.equal(taskPayload.provider, 'seedance');
  } finally {
    await close(mock.server);
    await rm(home, { recursive: true, force: true });
  }
});

test('unknown models and unsupported reference images fail before any request', async () => {
  const home = await tempHome();
  const env = { ...process.env, HOME: home, GD_PAINTER_API_KEY: 'gdp_test_key_123456', GD_PAINTER_BASE_URL: 'http://127.0.0.1:9' };
  try {
    await assert.rejects(execFileAsync(process.execPath, [bin, 'generate', '--prompt', 'x', '--model', 'nope'], { env }), error => {
      assert.equal(error.code, 2);
      assert.match(error.stderr, /不支持的模型/);
      return true;
    });
    await assert.rejects(execFileAsync(process.execPath, [
      bin, 'edit', '--image', 'missing.png', '--prompt', 'x', '--model', 'gpt-image-2.6-lowprice',
    ], { env }), error => {
      assert.equal(error.code, 2);
      assert.match(error.stderr, /不支持参考图/);
      return true;
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
