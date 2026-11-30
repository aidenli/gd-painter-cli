/**
 * 模块：CLI 配置与凭据
 * 业务：读取/保存个人 API Key 和 Base URL，支持环境变量覆盖。
 * 核心：配置写入用户目录并尽量设为 0600；命令行输出永远只显示脱敏 key。
 */
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_BASE_URL = 'https://gdai.site/api';

function primaryConfigFile() {
  const root = process.platform === 'win32'
    ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(root, 'gd-painter', 'config.json');
}

export function configPath() {
  return process.env.GD_PAINTER_CONFIG_DIR
    ? path.join(process.env.GD_PAINTER_CONFIG_DIR, 'config.json')
    : primaryConfigFile();
}

export function configCandidates() {
  if (process.env.GD_PAINTER_CONFIG_DIR) return [path.join(process.env.GD_PAINTER_CONFIG_DIR, 'config.json')];
  return [...new Set([
    primaryConfigFile(),
    path.join(os.tmpdir(), 'gd-painter', 'config.json'),
    path.join(process.cwd(), '.gd-painter', 'config.json'),
  ])];
}

export function envPath() {
  return envFileFor(configPath());
}

export function envFileFor(configFile) {
  return path.join(path.dirname(configFile), process.platform === 'win32' ? 'env.ps1' : 'env.sh');
}

async function readConfigFile(file) {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'));
    return value && typeof value === 'object' ? value : {};
  } catch {
    return undefined;
  }
}

async function findConfig() {
  for (const file of configCandidates()) {
    const value = await readConfigFile(file);
    if (value) return { file, value };
  }
  return undefined;
}

export async function readConfig() {
  return (await findConfig())?.value || {};
}

async function writableConfigFile() {
  const errors = [];
  for (const file of configCandidates()) {
    try {
      await mkdir(path.dirname(file), { recursive: true });
      return file;
    } catch (error) {
      errors.push(error);
      if (!['EPERM', 'EACCES', 'EROFS', 'ENOTDIR'].includes(error?.code)) throw error;
    }
  }
  throw errors.at(-1) || new Error('没有可写的配置目录。');
}

export async function saveConfig(config) {
  const existing = await findConfig();
  const file = existing?.file || await writableConfigFile();
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600).catch(() => {});
  return file;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function powershellQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** 同一份凭据同时产出当前位置可 source/dot-source 的环境文件。 */
export function envFileContents(config, platform = process.platform) {
  if (platform === 'win32') {
    return `$env:GD_PAINTER_API_KEY = ${powershellQuote(config.apiKey)}\n$env:GD_PAINTER_BASE_URL = ${powershellQuote(config.baseUrl)}\n`;
  }
  return `export GD_PAINTER_API_KEY=${shellQuote(config.apiKey)}\nexport GD_PAINTER_BASE_URL=${shellQuote(config.baseUrl)}\n`;
}

/** 同时写 shell 环境文件，方便其他 CLI 或脚本 source 后复用。 */
export async function saveCredentials(config) {
  const file = await saveConfig(config);
  const envFile = envFileFor(file);
  await mkdir(path.dirname(envFile), { recursive: true });
  await writeFile(envFile, envFileContents(config), { mode: 0o600 });
  await chmod(envFile, 0o600).catch(() => {});
  return { file, envFile };
}

export function normalizeBaseUrl(value) {
  return String(value || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
}

export async function resolveConfig(overrides = {}) {
  const found = await findConfig();
  const file = found?.value || {};
  const apiKey = String(overrides.apiKey || process.env.GD_PAINTER_API_KEY || file.apiKey || '').trim();
  const baseUrl = normalizeBaseUrl(overrides.baseUrl || process.env.GD_PAINTER_BASE_URL || file.baseUrl || DEFAULT_BASE_URL);
  const source = overrides.apiKey ? 'flag' : process.env.GD_PAINTER_API_KEY ? 'env' : file.apiKey ? 'config' : 'missing';
  const configFile = found?.file || configPath();
  return { apiKey, baseUrl, source, configFile, envFile: envFileFor(configFile), stored: file };
}

export function maskKey(key) {
  if (!key) return '—';
  if (key.length <= 12) return `${key.slice(0, 3)}…${key.slice(-2)}`;
  return `${key.slice(0, 8)}…${key.slice(-4)}`;
}
