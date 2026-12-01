#!/usr/bin/env node
/**
 * 模块：GD Painter 安装/更新器（macOS、Linux、Windows）
 * 业务：从公开仓库的同一个提交同时安装或更新 skill 和 CLI，并校验到位。
 * 核心：skill 与 CLI 版本必须一致，否则 skill 会引用 CLI 里不存在的命令；
 *       没装 CLI 时装到固定目录并 `npm install -g`（npm 对目录建的是链接，所以不能放临时目录）；
 *       备份放在 skills 目录之外；复制后逐文件比对哈希，不一致则回滚并报错。
 *       只改 skill/CLI 目录，不读取或触碰 API Key 与用户配置。
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';

const run = promisify(execFile);
const DEFAULT_REPO = 'https://github.com/aidenli/gd-painter-cli.git';
const DEFAULT_REF = 'main';
const SKILL_NAME = 'gd-painter';
const SKIP = new Set(['.git', '.DS_Store', 'node_modules']);
const DEFAULT_CLI_DIR = path.join(os.homedir(), '.gd-painter', 'cli');

// Windows 上 npm 是 npm.cmd，必须经过 shell；路径含空格时要自己加引号。
const npm = (args, extra = {}) => run('npm', args, { shell: process.platform === 'win32', timeout: 180000, ...extra });
const quote = value => (process.platform === 'win32' ? `"${value}"` : value);

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index < 0) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} 需要参数。`);
  return value;
}

function options(name) {
  const values = [];
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] !== name) continue;
    const value = process.argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${name} 需要参数。`);
    values.push(value);
  }
  return values;
}

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

function unique(items) {
  return [...new Set(items)];
}

// 各 agent 的 skill 根目录。~/.grok/skills 等是实际遇到过的安装位置。
function skillRoots() {
  const home = os.homedir();
  return unique([
    process.env.CODEX_HOME && path.join(process.env.CODEX_HOME, 'skills'),
    path.join(home, '.codex', 'skills'),
    path.join(home, '.agents', 'skills'),
    path.join(home, '.grok', 'skills'),
    path.join(home, '.claude', 'skills'),
    path.join(home, '.workbuddy', 'skills'),
    path.join(home, '.config', 'magpie', 'library', 'skills'),
  ].filter(Boolean));
}

async function installedSkills() {
  const explicit = options('--target');
  if (explicit.length) {
    return unique(explicit.map(value => {
      const resolved = path.resolve(value);
      return path.basename(resolved) === SKILL_NAME ? resolved : path.join(resolved, SKILL_NAME);
    }));
  }
  const found = [];
  for (const root of skillRoots()) {
    const candidate = path.join(root, SKILL_NAME);
    if (await exists(candidate)) found.push(candidate);
  }
  return unique(found);
}

// 可执行文件名：macOS/Linux 是无扩展名的软链接，Windows 的 npm 全局安装只生成 .cmd/.ps1 包装器。
const EXECUTABLES = process.platform === 'win32' ? ['gd-painter.cmd', 'gd-painter.ps1', 'gd-painter'] : ['gd-painter'];

// npm 全局目录里的 gd-painter-cli：`npm install -g .` 在 macOS/Linux 是指向源码的软链接，
// 在 Windows 是目录内的真实副本；两种情况下 realpath 都能得到可更新的仓库根。
async function npmGlobalCli() {
  try {
    const { stdout } = await npm(['root', '-g'], { timeout: 15000 });
    const root = await realpath(path.join(stdout.trim(), 'gd-painter-cli'));
    return (await exists(path.join(root, 'src', 'cli.mjs'))) ? [root] : [];
  } catch {
    return [];
  }
}

// CLI 安装位置：显式 --cli-target，其次是 npm 全局目录，最后是 PATH 与 ~/.grok/bin 上 gd-painter 指向的仓库根。
async function installedClis() {
  const explicit = options('--cli-target');
  if (explicit.length) return unique(explicit.map(value => path.resolve(value)));
  const found = await npmGlobalCli();
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  dirs.push(path.join(os.homedir(), '.grok', 'bin'));
  for (const dir of unique(dirs)) {
    for (const name of EXECUTABLES) {
      try {
        const real = await realpath(path.join(dir, name));
        const root = path.dirname(path.dirname(real));
        if (await exists(path.join(root, 'src', 'cli.mjs'))) found.push(root);
      } catch {
        // 该目录下没有这个可执行文件。
      }
    }
  }
  return unique(found);
}

async function files(root, prefix = '') {
  const result = [];
  for (const entry of await readdir(path.join(root, prefix), { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) result.push(...await files(root, relative));
    else result.push(relative);
  }
  return result.sort();
}

async function digest(root) {
  const hash = {};
  for (const relative of await files(root)) {
    const full = path.join(root, relative);
    const info = await lstat(full);
    const content = info.isSymbolicLink() ? await readlink(full) : await readFile(full);
    hash[relative] = createHash('sha256').update(content).digest('hex');
  }
  return hash;
}

function sameDigest(left, right) {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => left[key] === right[key]);
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
}

// 备份放在 skills/CLI 目录之外，避免 agent 把 gd-painter.bak-* 当成第二个 skill 加载。
function backupPath(backupRoot, label) {
  return path.join(backupRoot, `${label}.bak-${stamp()}`);
}

// rename 不能跨磁盘（Windows 的 skills 目录可能与用户目录不在同一盘符），失败时改为复制后删除。
async function move(from, to) {
  try {
    await rename(from, to);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await cp(from, to, { recursive: true });
    await rm(from, { recursive: true, force: true });
  }
}

async function replace(source, target, backupRoot, label, verify) {
  const previous = await exists(target);
  const backup = previous ? backupPath(backupRoot, label) : null;
  if (previous) await move(target, backup);
  await mkdir(path.dirname(target), { recursive: true });
  try {
    await cp(source, target, { recursive: true, filter: file => !SKIP.has(path.basename(file)) });
    if (!sameDigest(await digest(source), await digest(target))) {
      throw new Error(`${label} 更新后文件与远端不一致：${target}`);
    }
    // 自检在回滚范围内：新版不能运行时，恢复旧版而不是留下坏掉的 CLI。
    const checked = verify ? await verify(target) : undefined;
    return { target, backup, ...(checked === undefined ? {} : { models: checked }) };
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    if (previous) await move(backup, target);
    throw error;
  }
}

// 更新后真实运行一次，确认新 CLI 能启动并带有 models 命令。
async function selfCheck(root) {
  const { stdout } = await run(process.execPath, [path.join(root, 'bin', 'gd-painter.mjs'), 'models', 'list'], { timeout: 15000 });
  const parsed = JSON.parse(stdout);
  if (!parsed.ok || !Array.isArray(parsed.models) || !parsed.models.length) {
    throw new Error('CLI 自检失败：models list 没有返回模型。');
  }
  return parsed.models.length;
}

// 把固定目录里的 CLI 注册成全局命令。失败不算安装失败：`node <目录>/bin/gd-painter.mjs` 始终可用。
async function linkGlobal(target) {
  try {
    await npm(['install', '-g', quote(target)]);
    const { stdout } = await npm(['prefix', '-g'], { timeout: 15000 });
    const prefix = stdout.trim();
    const binDir = process.platform === 'win32' ? prefix : path.join(prefix, 'bin');
    const normalize = value => (process.platform === 'win32' ? value.toLowerCase() : value);
    const onPath = (process.env.PATH || '').split(path.delimiter).some(dir => normalize(dir) === normalize(binDir));
    return { linked: true, bin_dir: binDir, on_path: onPath };
  } catch (error) {
    const reason = String(error.stderr || error.message).trim().split('\n').slice(-3).join(' ');
    return { linked: false, link_error: reason };
  }
}

async function main() {
  const repo = option('--repo', DEFAULT_REPO);
  const ref = option('--ref', DEFAULT_REF);
  const skills = await installedSkills();
  const found = await installedClis();
  // 没装 CLI 就装到固定目录；skill 没装且没给 --target 时只能提示，因为各 agent 的 skills 目录不同。
  const clis = found.length ? found : [DEFAULT_CLI_DIR];
  const warnings = [];
  if (!skills.length) warnings.push('未找到已安装的 skill；用 --target "<agent 的 skills 目录>/gd-painter" 指定安装位置。');

  const temp = await mkdtemp(path.join(os.tmpdir(), 'gd-painter-update-'));
  const clone = path.join(temp, 'repo');
  const backupRoot = path.join(os.homedir(), '.gd-painter-backups');
  try {
    await run('git', ['clone', '--depth', '1', '--branch', ref, '--single-branch', repo, clone]);
    const { stdout: commit } = await run('git', ['-C', clone, 'rev-parse', '--short', 'HEAD']);
    const skillSource = path.join(clone, 'skills', SKILL_NAME);
    const text = await readFile(path.join(skillSource, 'SKILL.md'), 'utf8');
    if (!/^name:\s*gd-painter\s*$/m.test(text)) throw new Error('远端 skill 的 SKILL.md 名称不匹配。');
    await stat(path.join(clone, 'src', 'cli.mjs'));
    await mkdir(backupRoot, { recursive: true });

    const updated = { skills: [], clis: [] };
    // 先更新 CLI：skill 引用的命令必须已经存在。任一步失败都会回滚该目录并终止。
    for (const target of clis) {
      const fresh = !(await exists(target));
      const entry = await replace(clone, target, backupRoot, path.basename(target), selfCheck);
      entry.run = `node ${quote(path.join(target, 'bin', 'gd-painter.mjs'))}`;
      if (fresh) Object.assign(entry, await linkGlobal(target));
      updated.clis.push(entry);
    }
    for (const target of skills) updated.skills.push(await replace(skillSource, target, backupRoot, SKILL_NAME));
    console.log(JSON.stringify({ ok: true, repo, ref, commit: commit.trim(), backup_root: backupRoot, updated, warnings }, null, 2));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) }, null, 2));
  process.exitCode = 1;
});
