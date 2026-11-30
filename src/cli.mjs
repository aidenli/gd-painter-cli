/**
 * 模块：GD Painter CLI 命令层
 * 业务：首次配置 API Key、生图/改图、任务查询和高清放大。
 * 核心：所有机器输出写 stdout JSON；提示和进度写 stderr；缺 Key 时给出获取路径并退出码 2。
 */
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { ApiError, request } from './http.mjs';
import { configPath, DEFAULT_BASE_URL, maskKey, normalizeBaseUrl, resolveConfig, saveConfig } from './config.mjs';

const VERSION = '0.1.0';
const HELP_URL = 'https://gdai.site/settings';

class CliError extends Error {
  constructor(message, { exitCode = 1, code = 'ERROR', details = {} } = {}) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
    this.code = code;
    this.details = details;
  }
}

function parseArgs(argv) {
  const positionals = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const [name, inline] = arg.slice(2).split('=', 2);
      let value = inline;
      if (value === undefined && argv[index + 1] && !argv[index + 1].startsWith('--')) value = argv[++index];
      if (value === undefined) value = true;
      if (options[name] === undefined) options[name] = value;
      else if (Array.isArray(options[name])) options[name].push(value);
      else options[name] = [options[name], value];
      continue;
    }
    if (arg === '-h') options.help = true;
    else if (arg === '-v') options.version = true;
    else positionals.push(arg);
  }
  return { positionals, options };
}

function value(options, name, fallback) {
  const current = options[name];
  if (Array.isArray(current)) return current[current.length - 1] ?? fallback;
  return current === undefined || current === true ? fallback : current;
}

function values(options, name) {
  const current = options[name];
  if (current === undefined || current === true) return [];
  return Array.isArray(current) ? current : [current];
}

function enabled(options, name) {
  return options[name] === true || options[name] === 'true' || options[name] === '1';
}

function required(options, name) {
  const current = value(options, name);
  if (!current) throw new CliError(`缺少 --${name}。`, { exitCode: 2, code: 'INVALID_ARGUMENT' });
  return current;
}

function printHelp() {
  console.log(`GD Painter CLI ${VERSION}

第一次使用：
  1. 打开 ${HELP_URL} 并登录（账号由管理员邀请创建，不开放注册）
  2. 进入「API Keys」，创建一个名为 AI Agent 的 key
  3. 复制 gdp_...，运行：gd-painter setup
  也可以设置环境变量：GD_PAINTER_API_KEY 和 GD_PAINTER_BASE_URL

命令：
  gd-painter setup                         配置并验证 API Key
  gd-painter status                        查看当前连接与脱敏 Key
  gd-painter generate --prompt <文本>      文生图
  gd-painter edit --image <文件> --prompt <文本>
                                           参考图编辑（--image 可重复）
  gd-painter upscale --project <id> --task <id>
                                           高清放大
  gd-painter task --project <id> [--task <id>]
                                           查询任务
  gd-painter presets list                  查看系统提示词预设

常用选项：
  --preset <id>          系统预设 id（例如 character-sheet）
  --model <name>         flare / sunburst
  --resolution <size>    1k / 2k
  --aspect-ratio <ratio> auto / 1:1 / 3:4 / 16:9 ...
  --output-format <fmt>  jpg / jpeg / png / webp
  --output <file>        下载第一张结果
  --project <id>         使用已有对话
  --idempotency-key <id> 手动指定幂等键
  --timeout <seconds>    等待任务超时，默认 600
  --no-wait              只提交任务，不等待结果

环境变量：
  GD_PAINTER_API_KEY     优先于配置文件
  GD_PAINTER_BASE_URL    默认 ${DEFAULT_BASE_URL}

配置路径：${configPath()}`);
}

function printKeyGuide() {
  process.stderr.write(`未配置 GD Painter API Key。

获取方式：
  1. 打开 ${HELP_URL} 并登录；没有账号时需要管理员邀请创建，项目不开放注册。
  2. 打开「API Keys」，点击「创建 API key」，名称建议填写 AI Agent。
  3. 复制以 gdp_ 开头的完整 Key。
  4. 运行 gd-painter setup，在本地终端粘贴 Key。

不要让 agent 把 Key 发到聊天消息里。也可以临时设置：
  export GD_PAINTER_API_KEY=gdp_...
  export GD_PAINTER_BASE_URL=${DEFAULT_BASE_URL}
`);
}

async function ask(label) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    return (await terminal.question(label)).trim();
  } finally {
    terminal.close();
  }
}

async function askHidden(label) {
  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, callback) {
      if (!muted) process.stdout.write(chunk);
      callback();
    },
  });
  const terminal = createInterface({ input: process.stdin, output, terminal: true });
  process.stdout.write(label);
  muted = true;
  try {
    return (await terminal.question('')).trim();
  } finally {
    muted = false;
    process.stdout.write('\n');
    terminal.close();
  }
}

async function setupCommand(options) {
  const current = await resolveConfig({ apiKey: value(options, 'api-key'), baseUrl: value(options, 'base-url') });
  printKeyGuide();
  const providedKey = value(options, 'api-key') || process.env.GD_PAINTER_API_KEY;
  let apiKey = providedKey || '';
  let baseUrl = value(options, 'base-url', current.baseUrl);
  if (!providedKey) {
    if (!process.stdin.isTTY) {
      throw new CliError('当前不是交互终端。请使用 --api-key 或 GD_PAINTER_API_KEY。', { exitCode: 2, code: 'MISSING_API_KEY' });
    }
    const baseAnswer = await ask(`API Base URL [${current.baseUrl}]: `);
    const keyAnswer = current.apiKey
      ? await askHidden(`API Key [留空保留 ${maskKey(current.apiKey)}]: `)
      : await askHidden('API Key: ');
    apiKey = (keyAnswer || current.apiKey).trim();
    baseUrl = baseAnswer || current.baseUrl;
  }
  if (!apiKey) throw new CliError('API Key 不能为空。', { exitCode: 2, code: 'MISSING_API_KEY' });
  const config = { apiKey, baseUrl: normalizeBaseUrl(baseUrl) };
  process.stderr.write('正在验证 API Key…\n');
  try {
    await request(config, 'POST', '/projects/cli', { json: {}, timeoutMs: 30000 });
  } catch (error) {
    const message = error instanceof ApiError ? error.message : 'API Key 验证失败。';
    throw new CliError(`API Key 未保存：${message}`, { exitCode: 1, code: 'AUTH_FAILED' });
  }
  const file = await saveConfig(config);
  console.log(JSON.stringify({ ok: true, config_file: file, base_url: config.baseUrl, api_key: maskKey(config.apiKey) }, null, 2));
  return config;
}

async function ensureCredentials(options) {
  const config = await resolveConfig({ apiKey: value(options, 'api-key'), baseUrl: value(options, 'base-url') });
  if (config.apiKey) return config;
  if (process.stdin.isTTY && process.stdout.isTTY) {
    const answer = await ask('现在填写 API Key 吗？[Y/n] ');
    if (!/^n/i.test(answer)) return setupCommand(options);
  }
  printKeyGuide();
  throw new CliError('未配置 API Key。', { exitCode: 2, code: 'MISSING_API_KEY' });
}

async function statusCommand(options) {
  const config = await resolveConfig({ apiKey: value(options, 'api-key'), baseUrl: value(options, 'base-url') });
  if (!config.apiKey) {
    printKeyGuide();
    throw new CliError('未配置 API Key。', { exitCode: 2, code: 'MISSING_API_KEY' });
  }
  console.log(JSON.stringify({
    ok: true,
    base_url: config.baseUrl,
    api_key: maskKey(config.apiKey),
    source: config.source,
    config_file: config.configFile,
  }, null, 2));
}

async function projectIdFor(config, options) {
  const selected = value(options, 'project');
  if (selected) return selected;
  const project = await request(config, 'POST', '/projects/cli', { json: {} });
  return project.id;
}

async function upload(config, projectId, file) {
  const form = new FormData();
  form.append('projectId', projectId);
  form.append('image', new Blob([await readFile(file)]), path.basename(file) || 'image.png');
  const asset = await request(config, 'POST', '/assets', { body: form, timeoutMs: 120000 });
  return asset.id;
}

async function waitForTask(config, projectId, taskId, timeoutSeconds) {
  const deadline = Date.now() + Math.max(1, Number(timeoutSeconds) || 600) * 1000;
  while (Date.now() < deadline) {
    const tasks = await request(config, 'GET', `/projects/${projectId}/tasks`);
    const task = tasks.find(item => item.id === taskId);
    if (task?.status === 'succeeded') return task;
    if (task?.status === 'failed') {
      throw new CliError(task.error || '任务失败。', {
        exitCode: 3,
        code: 'TASK_FAILED',
        details: { task_id: taskId, project_id: projectId },
      });
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new CliError('任务等待超时。', {
    exitCode: 4,
    code: 'TASK_TIMEOUT',
    details: { task_id: taskId, project_id: projectId },
  });
}

async function printTaskResult(task, projectId, options) {
  const assets = task.result?.assets || [];
  const output = value(options, 'output');
  if (output && assets[0]?.url) {
    const response = await fetch(assets[0].url);
    if (!response.ok) throw new CliError('结果图片下载失败。', { code: 'DOWNLOAD_FAILED' });
    await writeFile(output, Buffer.from(await response.arrayBuffer()));
  }
  console.log(JSON.stringify({
    ok: true,
    task_id: task.id,
    project_id: projectId,
    status: task.status,
    assets,
    ...(output && assets[0]?.url ? { output } : {}),
  }, null, 2));
}

async function submitTask(config, projectId, payload, options) {
  const task = await request(config, 'POST', '/tasks', { json: payload, timeoutMs: 60000 });
  if (enabled(options, 'no-wait')) {
    console.log(JSON.stringify({ ok: true, task_id: task.id, project_id: projectId, status: task.status }, null, 2));
    return;
  }
  const done = await waitForTask(config, projectId, task.id, value(options, 'timeout', 600));
  await printTaskResult(done, projectId, options);
}

function basePayload(projectId, options, inputAssetIds) {
  const payload = {
    projectId,
    idempotencyKey: value(options, 'idempotency-key') || randomUUID(),
    intent: 'create_image',
    prompt: value(options, 'prompt', ''),
    inputAssetIds,
    model: value(options, 'model', 'sunburst'),
    resolution: value(options, 'resolution', '1k'),
    aspectRatio: value(options, 'aspect-ratio', 'auto'),
    outputFormat: value(options, 'output-format', 'jpg'),
  };
  const preset = value(options, 'preset');
  if (preset) payload.recipeId = preset;
  return payload;
}

async function generateCommand(options) {
  const config = await ensureCredentials(options);
  if (!value(options, 'prompt') && !value(options, 'preset')) {
    throw new CliError('generate 需要 --prompt 或 --preset。', { exitCode: 2, code: 'INVALID_ARGUMENT' });
  }
  const projectId = await projectIdFor(config, options);
  await submitTask(config, projectId, basePayload(projectId, options, []), options);
}

async function editCommand(options) {
  const config = await ensureCredentials(options);
  const images = values(options, 'image');
  if (!images.length) throw new CliError('edit 至少需要一个 --image。', { exitCode: 2, code: 'INVALID_ARGUMENT' });
  if (!value(options, 'prompt') && !value(options, 'preset')) {
    throw new CliError('edit 需要 --prompt 或 --preset。', { exitCode: 2, code: 'INVALID_ARGUMENT' });
  }
  const projectId = await projectIdFor(config, options);
  const inputAssetIds = [];
  for (const image of images) inputAssetIds.push(await upload(config, projectId, image));
  await submitTask(config, projectId, basePayload(projectId, options, inputAssetIds), options);
}

async function upscaleCommand(options) {
  const config = await ensureCredentials(options);
  const projectId = required(options, 'project');
  const taskId = required(options, 'task');
  const index = Number(value(options, 'index', 0));
  const method = value(options, 'method', 'klein');
  const tasks = await request(config, 'GET', `/projects/${projectId}/tasks`);
  const source = tasks.find(item => item.id === taskId);
  const asset = source?.result?.assets?.[index];
  if (!asset?.url) throw new CliError('找不到要放大的结果图片。', { exitCode: 2, code: 'INVALID_ARGUMENT' });
  const task = await request(config, 'POST', '/tasks', {
    json: { intent: 'upscale', taskId, assetIndex: index, url: asset.url, method },
  });
  if (enabled(options, 'no-wait')) {
    console.log(JSON.stringify({ ok: true, task_id: task.id, project_id: projectId, status: task.status }, null, 2));
    return;
  }
  const done = await waitForTask(config, projectId, task.id, value(options, 'timeout', 600));
  await printTaskResult(done, projectId, options);
}

async function taskCommand(options) {
  const config = await ensureCredentials(options);
  const projectId = required(options, 'project');
  const taskId = value(options, 'task');
  const tasks = await request(config, 'GET', `/projects/${projectId}/tasks`);
  if (taskId) {
    const task = tasks.find(item => item.id === taskId);
    if (!task) throw new CliError('任务不存在。', { exitCode: 4, code: 'TASK_NOT_FOUND' });
    console.log(JSON.stringify({ ok: true, task }, null, 2));
    return;
  }
  console.log(JSON.stringify({ ok: true, tasks }, null, 2));
}

async function presetsCommand(options) {
  const config = await ensureCredentials(options);
  const data = await request(config, 'GET', '/recipes');
  console.log(JSON.stringify({
    ok: true,
    system: data.items,
    personal: null,
    note: '个人提示词预设当前只能在网页端管理；CLI 可使用已知的系统或个人预设 id 传给 --preset。',
  }, null, 2));
}

async function main(argv) {
  const { positionals, options } = parseArgs(argv);
  const command = positionals.shift();
  if (options.version || command === 'version' || command === '--version') {
    console.log(VERSION);
    return;
  }
  if (!command || options.help || command === 'help') {
    printHelp();
    if (!command) process.exitCode = 1;
    return;
  }
  if (command === 'setup') return setupCommand(options);
  if (command === 'status') return statusCommand(options);
  if (command === 'generate') return generateCommand(options);
  if (command === 'edit') return editCommand(options);
  if (command === 'upscale') return upscaleCommand(options);
  if (command === 'task') return taskCommand(options);
  if (command === 'presets') return presetsCommand(options);
  throw new CliError(`未知命令：${command}`, { exitCode: 2, code: 'UNKNOWN_COMMAND' });
}

export async function run(argv) {
  try {
    await main(argv);
  } catch (error) {
    if (error instanceof CliError) {
      console.error(JSON.stringify({ ok: false, code: error.code, message: error.message, ...error.details }, null, 2));
      process.exitCode = error.exitCode;
      return;
    }
    if (error instanceof ApiError) {
      console.error(JSON.stringify({ ok: false, code: error.code || 'API_ERROR', message: error.message }, null, 2));
      process.exitCode = error.status === 401 ? 2 : 1;
      return;
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
