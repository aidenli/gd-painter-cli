#!/usr/bin/env node
/**
 * 模块：GD Painter 更新器
 * 业务：从公开仓库的同一个提交同时更新已安装的 skill 和 CLI，并校验更新到位。
 * 核心：skill 与 CLI 版本必须一致，否则 skill 会引用 CLI 里不存在的命令；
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

// CLI 安装位置：显式 --cli-target，其次是 PATH 与 ~/.grok/bin 上 gd-painter 指向的仓库根。
async function installedClis() {
  const explicit = options('--cli-target');
  if (explicit.length) return unique(explicit.map(value => path.resolve(value)));
  const found = [];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  dirs.push(path.join(os.homedir(), '.grok', 'bin'));
  for (const dir of unique(dirs)) {
    try {
      const real = await realpath(path.join(dir, 'gd-painter'));
      const root = path.dirname(path.dirname(real));
      if (await exists(path.join(root, 'src', 'cli.mjs'))) found.push(root);
    } catch {
      // 该目录下没有 gd-painter 可执行文件。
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

async function replace(source, target, backupRoot, label, verify) {
  const previous = await exists(target);
  const backup = previous ? backupPath(backupRoot, label) : null;
  if (previous) await rename(target, backup);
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
    if (previous) await rename(backup, target);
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

async function main() {
  const repo = option('--repo', DEFAULT_REPO);
  const ref = option('--ref', DEFAULT_REF);
  const skills = await installedSkills();
  const clis = await installedClis();
  if (!skills.length && !clis.length) {
    throw new Error('未找到已安装的 gd-painter skill 或 CLI。请先安装，或用 --target / --cli-target 指定位置。');
  }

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
      updated.clis.push(await replace(clone, target, backupRoot, path.basename(target), selfCheck));
    }
    for (const target of skills) updated.skills.push(await replace(skillSource, target, backupRoot, SKILL_NAME));
    console.log(JSON.stringify({ ok: true, repo, ref, commit: commit.trim(), backup_root: backupRoot, updated }, null, 2));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) }, null, 2));
  process.exitCode = 1;
});
