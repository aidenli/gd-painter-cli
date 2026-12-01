#!/usr/bin/env node
/**
 * 模块：GD Painter Skill 更新器
 * 业务：从公开仓库拉取最新 skills/gd-painter，替换已安装版本并保留备份。
 * 核心：只改 skill 目录；复制失败回滚；不读取或触碰 API Key。
 */
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';

const run = promisify(execFile);
const DEFAULT_REPO = 'https://github.com/aidenli/gd-painter-cli.git';
const DEFAULT_REF = 'main';
const SKILL_NAME = 'gd-painter';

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

function searchRoots() {
  const roots = [
    process.env.CODEX_HOME && path.join(process.env.CODEX_HOME, 'skills'),
    path.join(os.homedir(), '.codex', 'skills'),
    path.join(os.homedir(), '.agents', 'skills'),
  ].filter(Boolean);
  return [...new Set(roots)];
}

async function installedTargets() {
  const explicit = options('--target');
  if (explicit.length) {
    return explicit.map(value => {
      const resolved = path.resolve(value);
      return path.basename(resolved) === SKILL_NAME ? resolved : path.join(resolved, SKILL_NAME);
    });
  }
  const found = [];
  for (const root of searchRoots()) {
    const candidate = path.join(root, SKILL_NAME);
    if (await exists(candidate)) found.push(candidate);
  }
  return [...new Set(found)];
}

function backupName(target) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  return `${target}.bak-${stamp}`;
}

async function main() {
  const repo = option('--repo', DEFAULT_REPO);
  const ref = option('--ref', DEFAULT_REF);
  const targets = await installedTargets();
  if (!targets.length) {
    throw new Error('未找到已安装的 gd-painter skill。请先安装 skills/gd-painter。');
  }

  const temp = await mkdtemp(path.join(os.tmpdir(), 'gd-painter-skill-'));
  const clone = path.join(temp, 'repo');
  try {
    await run('git', ['clone', '--depth', '1', '--branch', ref, '--single-branch', repo, clone]);
    const source = path.join(clone, 'skills', SKILL_NAME);
    const skillFile = path.join(source, 'SKILL.md');
    await stat(skillFile);
    const text = await readFile(skillFile, 'utf8');
    if (!/^name:\s*gd-painter\s*$/m.test(text)) throw new Error('远端 skill 的 SKILL.md 名称不匹配。');

    const updated = [];
    for (const target of targets) {
      const previous = await exists(target);
      const backup = previous ? backupName(target) : null;
      if (previous) await rename(target, backup);
      try {
        await cp(source, target, { recursive: true });
        updated.push({ target, backup });
      } catch (error) {
        await rm(target, { recursive: true, force: true });
        if (previous && backup) await rename(backup, target);
        throw error;
      }
    }
    console.log(JSON.stringify({ ok: true, repo, ref, updated }, null, 2));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(JSON.stringify({ ok: false, message: error instanceof Error ? error.message : String(error) }, null, 2));
  process.exitCode = 1;
});
