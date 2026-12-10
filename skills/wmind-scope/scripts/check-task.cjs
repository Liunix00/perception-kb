#!/usr/bin/env node
// 校验课题输入 task.json：列出缺失与非法字段。只读，不写任何文件。
// 用法：node check-task.cjs <task.json 的路径>
// 退出码：0 = 可开跑；1 = 有缺失或非法；2 = 文件读不到或不是 JSON。
const fs = require('node:fs');
const path = require('node:path');

const DEPTHS = ['know', 'use', 'diagnose', 'derive'];
const MODES = ['preview-only', 'apply'];
const BUDGET_KEYS = ['maxMinutes', 'maxPrimarySources', 'maxHops', 'maxNewTopics'];
const REQUIRED = ['taskId', 'parent', 'question', 'audience', 'targetDepth', 'scope', 'deliverables', 'acceptance', 'budget', 'publishPolicy'];

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('用法：node check-task.cjs <task.json 的路径>');
    process.exit(2);
  }
  const abs = path.resolve(file);
  let raw;
  try {
    raw = fs.readFileSync(abs, 'utf8');
  } catch (err) {
    console.error('读不到文件：' + abs);
    process.exit(2);
  }
  let task;
  try {
    task = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (err) {
    console.error('不是合法 JSON：' + err.message);
    process.exit(2);
  }
  if (!task || typeof task !== 'object' || Array.isArray(task)) {
    console.error('顶层必须是对象');
    process.exit(2);
  }

  const missing = [];
  const invalid = [];
  const warnings = [];
  const has = (k) => task[k] !== undefined && task[k] !== null && String(task[k]).trim() !== '';

  for (const k of REQUIRED) {
    if (!has(k)) missing.push(k);
  }

  if (has('targetDepth') && !DEPTHS.includes(task.targetDepth)) {
    invalid.push('targetDepth 必须是 ' + DEPTHS.join(' / ') + '，当前为 ' + JSON.stringify(task.targetDepth));
  }

  const budget = task.budget && typeof task.budget === 'object' && !Array.isArray(task.budget) ? task.budget : {};
  if (has('budget')) {
    for (const k of BUDGET_KEYS) {
      if (budget[k] === undefined || budget[k] === null || String(budget[k]).trim() === '') {
        missing.push('budget.' + k);
      } else if (!Number.isFinite(Number(budget[k])) || Number(budget[k]) <= 0) {
        invalid.push('budget.' + k + ' 必须是正数，当前为 ' + JSON.stringify(budget[k]));
      }
    }
  }

  const policy = task.publishPolicy && typeof task.publishPolicy === 'object' && !Array.isArray(task.publishPolicy) ? task.publishPolicy : {};
  if (has('publishPolicy')) {
    if (!MODES.includes(policy.mode)) {
      invalid.push('publishPolicy.mode 必须是 ' + MODES.join(' / ') + '，当前为 ' + JSON.stringify(policy.mode));
    } else if (policy.mode === 'apply') {
      if (!policy.libraryPath) missing.push('publishPolicy.libraryPath（apply 模式必须给授权库的绝对路径）');
      if (!policy.libraryId) missing.push('publishPolicy.libraryId（apply 模式必须给授权库 ID）');
    } else {
      warnings.push('发布模式为 preview-only：本轮只交付批次预览，不写库');
    }
  }

  const parent = task.parent && typeof task.parent === 'object' && !Array.isArray(task.parent) ? task.parent : null;
  if (parent && !parent.id && !parent.title) {
    invalid.push('parent 至少要给 id 或 title');
  }

  if (!has('direction')) warnings.push('direction 未给：方向名只用于说明上下文，不影响执行');

  const out = {
    complete: missing.length === 0 && invalid.length === 0,
    file: abs,
    taskId: has('taskId') ? task.taskId : null,
    missing,
    invalid,
    warnings,
  };
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  process.exit(out.complete ? 0 : 1);
}

main();
