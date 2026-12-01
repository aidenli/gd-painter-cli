/**
 * 模块：更新器回归测试
 * 业务：验证 skill 与 CLI 一起更新、备份不留在 skills 目录、旧 CLI 更新后能运行 models list。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';

const run = promisify(execFile);
const root = path.resolve('.');
const updater = path.join(root, 'skills', 'gd-painter', 'scripts', 'update.mjs');

async function sandbox() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'gd-painter-update-test-'));
  const repo = path.join(base, 'remote');
  await mkdir(repo);
  for (const name of ['bin', 'src', 'skills', 'package.json']) await cp(path.join(root, name), path.join(repo, name), { recursive: true });
  const git = (...args) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo });
  await git('init', '-q', '-b', 'main');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'test');
  return { base, repo, home: path.join(base, 'home') };
}

// 模拟一个旧版安装：CLI 没有 models 命令，skill 是旧内容。
async function installOld(home) {
  const cli = path.join(home, '.grok', 'opt', 'gd-painter-cli');
  const skill = path.join(home, '.grok', 'skills', 'gd-painter');
  await mkdir(path.join(cli, 'bin'), { recursive: true });
  await mkdir(path.join(cli, 'src'), { recursive: true });
  await writeFile(path.join(cli, 'bin', 'gd-painter.mjs'), 'console.log("old");\n');
  await writeFile(path.join(cli, 'src', 'cli.mjs'), '// old\n');
  await mkdir(skill, { recursive: true });
  await writeFile(path.join(skill, 'SKILL.md'), '---\nname: gd-painter\ndescription: old\n---\n');
  await mkdir(path.join(home, '.grok', 'bin'), { recursive: true });
  await run('ln', ['-s', path.join(cli, 'bin', 'gd-painter.mjs'), path.join(home, '.grok', 'bin', 'gd-painter')]);
  return { cli, skill };
}

test('updates skill and CLI together and keeps backups outside skills', async () => {
  const { base, repo, home } = await sandbox();
  try {
    const { cli, skill } = await installOld(home);
    const { stdout } = await run(process.execPath, [updater, '--repo', repo], { env: { ...process.env, HOME: home, CODEX_HOME: '' } });
    const result = JSON.parse(stdout);
    assert.equal(result.ok, true);
    assert.equal(result.updated.clis.length, 1);
    assert.equal(result.updated.clis[0].models, 4);
    assert.equal(result.updated.skills.length, 1);
    assert.match(await readFile(path.join(skill, 'SKILL.md'), 'utf8'), /models list/);
    const models = JSON.parse((await run(process.execPath, [path.join(cli, 'bin', 'gd-painter.mjs'), 'models', 'list'])).stdout);
    assert.equal(models.ok, true);
    assert.deepEqual(await readdir(path.join(home, '.grok', 'skills')), ['gd-painter']);
    assert.ok((await readdir(path.join(home, '.gd-painter-backups'))).length >= 2);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('rolls back and fails when the new CLI cannot run', async () => {
  const { base, repo, home } = await sandbox();
  try {
    const { cli } = await installOld(home);
    await writeFile(path.join(repo, 'src', 'cli.mjs'), 'throw new Error("broken");\n');
    await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'break'], { cwd: repo });
    await assert.rejects(run(process.execPath, [updater, '--repo', repo], { env: { ...process.env, HOME: home, CODEX_HOME: '' } }));
    assert.equal(await readFile(path.join(cli, 'bin', 'gd-painter.mjs'), 'utf8'), 'console.log("old");\n');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('fresh machine: installs CLI and skill, links the command into a temp npm prefix', async () => {
  const { base, repo, home } = await sandbox();
  try {
    await mkdir(home, { recursive: true });
    const skill = path.join(home, 'agent-skills', 'gd-painter');
    const prefix = path.join(base, 'npm-prefix');
    const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '', PATH: process.env.PATH, npm_config_prefix: prefix };
    const { stdout } = await run(process.execPath, [updater, '--repo', repo, '--target', skill], { env });
    const result = JSON.parse(stdout);
    assert.equal(result.ok, true);
    assert.deepEqual(result.warnings, []);
    const cli = result.updated.clis[0];
    assert.equal(cli.target, path.join(home, '.gd-painter', 'cli'));
    assert.equal(cli.backup, null);
    assert.equal(cli.models, 4);
    assert.equal(cli.linked, true);
    assert.match(await readFile(path.join(skill, 'SKILL.md'), 'utf8'), /name: gd-painter/);
    const installed = process.platform === 'win32' ? path.join(prefix, 'gd-painter.cmd') : path.join(prefix, 'bin', 'gd-painter');
    const listed = JSON.parse((await run(installed, ['models', 'list'], { shell: process.platform === 'win32' })).stdout);
    assert.equal(listed.ok, true);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('warns when no skill location is known instead of guessing one', async () => {
  const { base, repo, home } = await sandbox();
  try {
    await mkdir(home, { recursive: true });
    const prefix = path.join(base, 'npm-prefix');
    const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: '', npm_config_prefix: prefix };
    const result = JSON.parse((await run(process.execPath, [updater, '--repo', repo], { env })).stdout);
    assert.equal(result.updated.skills.length, 0);
    assert.match(result.warnings[0], /--target/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
