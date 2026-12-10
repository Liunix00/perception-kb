
// 端到端验收的公共部分：启动应用、界面操作、拖动、断言与收尾。
// 每个场景在 tests/.tmp/e2e/<编号>/ 下准备自己的库与用户数据目录，互不干扰。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { launchApp, freshDir, sleep, stubOpenDialogs, TMP } from './lib.mjs';

export { sleep, stubOpenDialogs };

export const T = (id) => '[data-testid="' + id + '"]';

export class Fail extends Error {}

export function ok(cond, what) {
  if (!cond) throw new Fail(what);
}

export function eq(actual, expected, what) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Fail(what + '：期望 ' + b + '，实际 ' + a);
}

export function includes(text, part, what) {
  if (!String(text ?? '').includes(part)) throw new Fail(what + '：应包含「' + part + '」，实际「' + text + '」');
}

export async function waitFor(fn, what, timeout = 8000, step = 60) {
  const t0 = Date.now();
  let last = null;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
      last = null;
    } catch (err) {
      last = err;
    }
    if (Date.now() - t0 > timeout) throw new Fail('等待超时：' + what + (last ? '（' + last.message + '）' : ''));
    await sleep(step);
  }
}

// ---------- 场景上下文 ----------

export function createCtx(id, fixtures) {
  const dir = freshDir(id);
  const apps = [];
  const ctx = {
    id,
    dir,
    fx: fixtures,
    apps,
    launches: 0,
    /** 启动应用。libraryDir 为空时停在欢迎页。 */
    async launch(libraryDir = null, opts = {}) {
      const userData = path.join(dir, 'ud' + ++ctx.launches);
      const { app, page, logs } = await launchApp({ libraryDir, userDataDir: userData, size: opts.size });
      const requests = [];
      page.on('request', (r) => requests.push(r.url()));
      const entry = { app, page, logs, requests, libraryDir, closed: false };
      apps.push(entry);
      await page.waitForSelector(libraryDir ? T('app') : T('welcome'), { timeout: 30000 });
      return entry;
    },
    async close(entry) {
      if (entry.closed) return;
      entry.closed = true;
      await entry.app.close();
      await sleep(250);
    },
    /** 场景通过后收尾：关闭所有应用，并要求界面没有任何错误输出。 */
    async finish() {
      const problems = ctx.consoleProblems();
      for (const e of apps) {
        if (!e.closed) {
          e.closed = true;
          try {
            await e.app.close();
          } catch {
            /* 关闭失败不影响结论 */
          }
        }
      }
      if (problems.length) throw new Fail('界面出现错误：\n' + problems.join('\n'));
    },
    consoleProblems() {
      const out = [];
      for (const e of apps) {
        for (const l of e.logs) {
          if (l.type === 'pageerror' || l.type === 'error') out.push((e.libraryDir ?? '欢迎页') + ' · ' + l.type + '：' + l.text);
        }
      }
      return out;
    },
    /** 场景失败时截图并关闭所有应用。 */
    async fail() {
      const shots = path.join(TMP, 'shots');
      fs.mkdirSync(shots, { recursive: true });
      const last = apps[apps.length - 1];
      if (last && !last.closed) {
        try {
          await last.page.screenshot({ path: path.join(shots, id + '.png') });
        } catch {
          /* 截图失败不影响结论 */
        }
      }
      for (const e of apps) {
        if (!e.closed) {
          e.closed = true;
          try {
            await e.app.close();
          } catch {
            /* 忽略 */
          }
        }
      }
      return ctx.consoleProblems();
    },
  };
  return ctx;
}

// ---------- 磁盘断言 ----------

export function readNodes(dir) {
  const root = path.join(dir, 'nodes');
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')));
}

export function childrenOf(dir, parentId) {
  return readNodes(dir)
    .filter((n) => n.placement.kind === 'child' && n.placement.parentId === parentId)
    .sort((a, b) => a.placement.order - b.placement.order || (a.id < b.id ? -1 : 1));
}

export function findByTitle(dir, title) {
  return readNodes(dir).find((n) => n.title === title) ?? null;
}

/** 结构与资料的指纹：相对路径、大小与内容哈希。 */
export function treeHash(dir, subs = ['nodes', 'topics', 'trash']) {
  const out = [];
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(abs, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) {
        const buf = fs.readFileSync(p);
        out.push(r + ' ' + buf.length + ' ' + crypto.createHash('sha1').update(buf).digest('hex'));
      }
    }
  };
  for (const sub of subs) {
    const abs = path.join(dir, sub);
    if (fs.existsSync(abs)) walk(abs, sub);
  }
  return out.join('\n');
}

// ---------- 界面读取 ----------

export async function canvasNodes(page) {
  return page.$$eval('[data-canvas] [data-node-id]', (els) =>
    els.map((el) => ({
      id: el.getAttribute('data-node-id'),
      title: el.getAttribute('data-node-title'),
      depth: Number(el.getAttribute('data-depth')),
      storage: el.getAttribute('data-storage'),
      free: el.classList.contains('free'),
      selected: el.classList.contains('selected'),
    })),
  );
}

export async function nodeBox(page, id) {
  const b = await page
    .locator('[data-canvas] [data-node-id="' + id + '"] [data-testid="node-box"]')
    .boundingBox({ timeout: 4000 })
    .catch(() => null);
  if (!b) throw new Fail('画布上看不到主题 ' + id);
  return b;
}

export const center = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

export async function levelText(page) {
  return (await page.textContent(T('level-badge'))).trim();
}

export async function crumbs(page) {
  return page.$$eval(T('crumb'), (els) => els.map((e) => e.textContent));
}

export async function topicTitle(page) {
  return (await page.textContent(T('topic-title'))).trim();
}

export async function topicLevel(page) {
  return (await page.textContent(T('topic-level'))).trim();
}

export async function toastText(page) {
  return page.$$eval(T('toasts') + ' .toast', (els) => els.map((e) => e.textContent).join(' | ')).catch(() => '');
}

export async function pdfReady(page) {
  await page.waitForSelector(T('preview-pdf'));
  await page.waitForFunction(
    () => {
      const c = document.querySelector('[data-testid="pdf-canvas"]');
      return !!c && c.width > 0;
    },
    null,
    { timeout: 15000 },
  );
}

// ---------- 界面操作 ----------

export async function clickNode(page, id) {
  let p = center(await nodeBox(page, id));
  const c = await page.locator('[data-canvas]').boundingBox();
  if (p.x < c.x || p.x > c.x + c.width || p.y < c.y || p.y > c.y + c.height) {
    // 主题被平移到画布外：先让画布适应窗口，再点。
    await page.click('button[title="适应窗口"]');
    await sleep(200);
    p = center(await nodeBox(page, id));
  }
  await page.mouse.click(p.x, p.y);
  await page.waitForSelector('[data-canvas] [data-node-id="' + id + '"].selected', { timeout: 5000 });
}

export async function openMenu(page, id) {
  const p = center(await nodeBox(page, id));
  await page.mouse.click(p.x, p.y, { button: 'right' });
  await page.waitForSelector(T('node-menu'));
}

export async function menuClick(page, label) {
  await page.getByRole('menuitem', { name: label, exact: true }).click();
}

export async function focusNode(page, id, title) {
  await openMenu(page, id);
  await menuClick(page, '设为中心');
  await page.waitForFunction((t) => document.querySelector('[data-testid="crumb"].current')?.textContent === t, title, { timeout: 5000 });
}

/** 在新建主题的输入框里填标题并按键确认。 */
export async function typeDraft(page, title, key = 'Enter') {
  await page.waitForSelector(T('node-editor'));
  await page.fill(T('node-editor'), title);
  await page.keyboard.press(key);
  if (key !== 'Tab') await page.waitForSelector(T('node-editor'), { state: 'detached', timeout: 5000 });
}

/** 等待主题落盘并在画布上被选中。 */
export async function waitCreated(page, dir, title) {
  const node = await waitFor(() => findByTitle(dir, title), '主题「' + title + '」落盘');
  await page.waitForSelector('[data-canvas] [data-node-id="' + node.id + '"].selected', { timeout: 5000 }).catch(() => {});
  return node;
}

/** 打开搜索并输入关键词，返回当前结果。 */
export async function search(page, query) {
  await page.keyboard.press('Control+f');
  await page.waitForSelector(T('search-input'));
  await page.fill(T('search-input'), query);
  await page.waitForTimeout(150);
  return page.$$eval(T('search-hit'), (els) =>
    els.map((e) => ({ kind: e.dataset.kind, nodeId: e.dataset.nodeId, itemId: e.dataset.itemId || null, text: e.textContent })),
  );
}

/** 搜索并回车打开第一条结果。 */
export async function searchGo(page, query) {
  const hits = await search(page, query);
  ok(hits.length > 0, '搜索「' + query + '」应有结果');
  await page.keyboard.press('Enter');
  await page.waitForSelector(T('search-panel'), { state: 'detached' });
  return hits;
}

/**
 * 按住 from 拖到 to。expect 是松手前应出现的落点提示（drop-child / drop-insert / drop-free / drop-invalid）。
 */
export async function drag(page, from, to, opts = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 7, from.y + 7, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: opts.steps ?? 16 });
  if (opts.expect) {
    try {
      await page.waitForSelector(T(opts.expect), { timeout: 5000 });
    } catch {
      const ghost = await page.$(T('drag-ghost'));
      throw new Fail(
        '拖到 (' + Math.round(to.x) + ', ' + Math.round(to.y) + ') 后应出现 ' + opts.expect + (ghost ? '，当前提示：' + (await ghost.textContent()) : '，但没有拖动提示'),
      );
    }
  }
  if (opts.beforeUp) await opts.beforeUp();
  await page.mouse.up();
}

/** 画布上离所有主题和边缘都足够远的一点，用于“放到画布”。 */
export async function emptySpot(page, margin = 60, minDist = 60) {
  const spot = await page.evaluate(
    ({ margin: m, minDist: d0 }) => {
      const c = document.querySelector('[data-canvas]').getBoundingClientRect();
      const boxes = [...document.querySelectorAll('[data-canvas] [data-testid="node-box"]')].map((el) => el.getBoundingClientRect());
      let best = null;
      for (let y = c.bottom - m; y >= c.top + m; y -= 20) {
        for (let x = c.right - m; x >= c.left + m; x -= 20) {
          let d = Infinity;
          for (const b of boxes) {
            const dx = x < b.left ? b.left - x : x > b.right ? x - b.right : 0;
            const dy = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
            d = Math.min(d, Math.hypot(dx, dy));
          }
          if (d >= d0) return { x, y, d };
          if (!best || d > best.d) best = { x, y, d };
        }
      }
      return best;
    },
    { margin, minDist },
  );
  if (!spot) throw new Fail('画布上找不到空白处');
  return spot;
}

/** 在总览里找一个上方已有同级的方向，返回它的上部落点（插入线）与上一个同级。 */
export async function insertPoint(page, exclude = []) {
  const nodes = await page.evaluate(() => {
    const c = document.querySelector('[data-canvas] [data-depth="0"] [data-testid="node-box"]').getBoundingClientRect();
    const cx = c.left + c.width / 2;
    return [...document.querySelectorAll('[data-canvas] [data-depth="1"]')].map((g) => {
      const r = g.querySelector('[data-testid="node-box"]').getBoundingClientRect();
      return {
        id: g.dataset.nodeId,
        title: g.dataset.nodeTitle,
        side: r.left + r.width / 2 < cx ? 'left' : 'right',
        top: r.top,
        left: r.left,
        width: r.width,
        height: r.height,
      };
    });
  });
  const usable = nodes.filter((n) => !exclude.includes(n.id));
  for (const side of ['right', 'left']) {
    const group = usable.filter((n) => n.side === side).sort((a, b) => a.top - b.top);
    if (group.length >= 2) {
      const target = group[1];
      return { prev: group[0], target, point: { x: target.left + target.width / 2, y: target.top + target.height * 0.12 } };
    }
  }
  throw new Fail('找不到可用于插入线测试的同级');
}

// ---------- 输入法 ----------

/** 开始组字：优先用真实的输入法通道，失败时退回合成事件。 */
export async function imeStart(page, text) {
  let cdp = null;
  try {
    cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    if ((await page.inputValue(T('node-editor'))) === text) return { cdp };
    await cdp.detach().catch(() => {});
    cdp = null;
  } catch {
    cdp = null;
  }
  await page.evaluate((t) => {
    const el = document.querySelector('[data-testid="node-editor"]');
    el.focus();
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, t);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: t, inputType: 'insertCompositionText' }));
  }, text);
  return { cdp: null };
}

/** 结束组字并提交候选词。 */
export async function imeEnd(page, session, text) {
  if (session.cdp) {
    await session.cdp.send('Input.insertText', { text });
    return;
  }
  await page.evaluate((t) => {
    const el = document.querySelector('[data-testid="node-editor"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, t);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: t, inputType: 'insertText' }));
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: t }));
  }, text);
}
