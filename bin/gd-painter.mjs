#!/usr/bin/env node
/**
 * 模块：CLI 可执行入口
 * 业务：把参数交给命令层，统一处理退出码和错误输出。
 */
import { run } from '../src/cli.mjs';

run(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
