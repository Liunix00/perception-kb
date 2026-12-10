
// 端到端验收入口：node tests/e2e/run.mjs [A01 A07 ...]
// 先把 tests/e2e/fixtures.ts 打包，再逐个场景启动打包后的应用并核对界面与磁盘。

import fs from 'node:fs';
import path from 'node:path';
import { loadFixtures, TMP } from './lib.mjs';
import { createCtx } from './harness.mjs';
import { scenarios } from './scenarios.mjs';

const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const fixtures = await loadFixtures();
fs.mkdirSync(TMP, { recursive: true });

const results = [];
for (const sc of scenarios) {
  if (only.length && !only.includes(sc.id)) continue;
  const ctx = createCtx(sc.id, fixtures);
  const t0 = Date.now();
  let error = null;
  let consoleProblems = [];
  try {
    await sc.run(ctx);
    await ctx.finish();
  } catch (err) {
    error = err;
    consoleProblems = await ctx.fail();
  }
  const ms = Date.now() - t0;
  results.push({ id: sc.id, title: sc.title, ok: !error, ms, error: error ? String(error.message ?? error) : null, consoleProblems });
  const head = (error ? '✖ ' : '✔ ') + sc.id + ' ' + sc.title + '（' + (ms / 1000).toFixed(1) + ' 秒）';
  console.log(error ? head + '\n    ' + String(error.message ?? error).split('\n').join('\n    ') : head);
  if (consoleProblems.length) console.log('    界面错误：\n    ' + consoleProblems.join('\n    '));
}

fs.writeFileSync(path.join(TMP, 'report.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log('\n' + results.length + ' 个场景，' + (results.length - failed.length) + ' 个通过，' + failed.length + ' 个失败');
process.exit(failed.length ? 1 : 0);
