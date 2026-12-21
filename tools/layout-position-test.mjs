// 排序位置回溯（mock 桌面，无头浏览器，可独立运行）：
//  a) 默认屏幕居中：横排 c0 = floor((C - W) / 2)、r0 = floor((R - H) / 2)，按钮与图例脚注正确；
//  b) 左侧 c0 = 0、右侧 c0 = C - W，与横排 / 竖排组合均生效，r0 始终垂直居中；
//  c) 竖排留白改变 W 后，左 / 右锚点基于最新 W 计算；
//  d) 固定图标占住所选锚点时，左 / 右优先贴所选侧边，垂直挡位时留在锚点列就近换行；
//  e) 排序位置持久化，重载后保持；旧配置缺省回落居中；
//  f) 切换排序位置使已整理态失效（stateSig 纳入 position）；
//  g) 运行期间无 JS 异常。
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { existsSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appHtml = join(repoRoot, 'app', 'index.html');
const CHROME = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe') : '',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft/Edge/Application/msedge.exe') : ''
].filter(Boolean).find((p) => existsSync(p));
if (!CHROME) { console.error('找不到 Chrome / Edge，可用环境变量 CHROME_PATH 指定'); process.exit(1); }

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const profile = join(tmpdir(), 'desksort_position_' + Date.now());
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
  '--window-size=1480,930', '--force-device-scale-factor=1',
  pathToFileURL(appHtml).href
], { stdio: 'ignore' });

async function getPage() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'));
      if (page) return page;
    } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error('devtools page not found');
}

let pass = 0, fail = 0;
const failedNames = [];
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log('PASS ' + name + (extra ? ' :: ' + extra : '')); }
  else { fail++; failedNames.push(name); console.log('FAIL ' + name + (extra ? ' :: ' + extra : '')); }
}

const DEFAULT_GRID = { cw: 93, ch: 125, ox: 0, oy: 5, cols: 28, rows: 11 };

function mkItems(specs, grid) {
  return specs.map((s, i) => ({
    index: i,
    name: s.name,
    kind: s.kind,
    ext: s.ext || '',
    mtime: 1740000000 + i * 3600,
    path: null,
    icon: null,
    x: grid.ox + (s.col || 0) * grid.cw,
    y: grid.oy + (s.row || 0) * grid.ch
  }));
}

const LAYOUT_JS = `(function () {
  var L = window.__desksortLayout();
  var pos = {};
  L.pos.forEach(function (p, id) { pos[id] = { x: p.x, y: p.y, rule: p.rule, c: p.c, r: p.r }; });
  var first = {};
  L.first.forEach(function (f, rid) { first[rid] = { c: f.c, r: f.r, gi: f.gi }; });
  var groups = {};
  Object.keys(L.groups).forEach(function (rid) {
    groups[rid] = L.groups[rid].map(function (it) { return { id: it.id, name: it.name, kind: it.kind, ext: it.ext }; });
  });
  return {
    pos: pos, first: first, groups: groups, segments: L.segments, alt: L.alt,
    order: L.order, cols: L.cols, rows: L.rows, c0: L.c0, r0: L.r0, c1: L.c1, r1: L.r1,
    overflow: L.overflow, count: L.count, gridCols: L.gridCols, gridRows: L.gridRows,
    gapRows: L.gapRows, gapCells: L.gapCells, direction: L.direction, position: L.position
  };
})()`;

function nonEmptyGroups(L) {
  return L.order.map((rid) => ({ rid, items: L.groups[rid] || [] })).filter((g) => g.items.length > 0);
}

function anchorExpected(C, W, position) {
  if (position === 'left') return 0;
  if (position === 'right') return C - W;
  return Math.floor((C - W) / 2);
}

let ws;
try {
  const page = await getPage();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  let seq = 0;
  const pending = new Map();
  const exceptions = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      exceptions.push((d.exception?.description || d.text));
    }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  function cmd(method, params = {}) {
    return new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function ev(expression) {
    const r = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result?.result?.value;
  }
  async function waitFor(expr, timeout = 9000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try { if (await ev(expr)) return true; } catch { /* page reloading */ }
      await sleep(120);
    }
    throw new Error('waitFor 超时: ' + expr);
  }

  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1480, height: 930, deviceScaleFactor: 1, mobile: false });

  const readyExpr = `!!window.__desksortLayout && document.querySelectorAll('.icon').length > 0 && !document.getElementById('app').classList.contains('is-busy')`;
  await waitFor(readyExpr, 12000);
  await sleep(150);

  async function reloadApp() {
    await cmd('Page.reload', { ignoreCache: true });
    await sleep(320);
    await waitFor(readyExpr, 10000);
    await sleep(140);
  }
  async function resetApp() {
    await ev(`(function () { try { localStorage.clear(); } catch (e) {} return 1; })()`);
    await reloadApp();
  }
  async function reloadWithConfig(cfg) {
    await ev(`(function () {
      try {
        localStorage.clear();
        localStorage.setItem('desksort.mock.config', ${JSON.stringify(JSON.stringify(cfg))});
      } catch (e) {}
      return 1;
    })()`);
    await reloadApp();
  }
  async function getLayout() { return ev(LAYOUT_JS); }
  async function clickPos(mode) {
    await ev(`document.querySelector('.spacing button[data-pos="${mode}"]').click()`);
    await sleep(180);
  }
  async function clickDir(mode) {
    await ev(`document.querySelector('.spacing button[data-dir="${mode}"]').click()`);
    await sleep(180);
  }
  async function clickGap(mode) {
    await ev(`document.querySelector('.spacing button[data-gap="${mode}"]').click()`);
    await sleep(140);
  }
  async function setDesktop(items, grid) {
    const patch = { items, total: items.length };
    if (grid) patch.grid = grid;
    await ev(`window.__mockSetDesktop(${JSON.stringify(patch)})`);
    await ev(`document.getElementById('refreshBtn').click()`);
    await waitFor(`!document.getElementById('app').classList.contains('is-busy') && document.querySelectorAll('.icon').length === ${items.length}`, 9000);
    await sleep(140);
  }
  async function pinByName(name) {
    const ok = await ev(`(function () {
      var el = [].slice.call(document.querySelectorAll('.icon')).filter(function (x) {
        return x.querySelector('.icon-label').textContent === ${JSON.stringify(name)};
      })[0];
      if (!el) return false;
      el.querySelector('.pin').click();
      return true;
    })()`);
    await sleep(220);
    return ok;
  }
  async function readUi() {
    return ev(`(function () {
      var btn = function (attr, val) { return document.querySelector('.spacing button[data-' + attr + '="' + val + '"]'); };
      return {
        pressedLeft: btn('pos', 'left').getAttribute('aria-pressed'),
        pressedCenter: btn('pos', 'center').getAttribute('aria-pressed'),
        pressedRight: btn('pos', 'right').getAttribute('aria-pressed'),
        pressedH: btn('dir', 'horizontal').getAttribute('aria-pressed'),
        pressedV: btn('dir', 'vertical').getAttribute('aria-pressed'),
        foot: document.getElementById('legendFoot').textContent
      };
    })()`);
  }
  async function readBlockDom() {
    return ev(`(function () {
      var canvas = document.getElementById('canvas');
      var block = document.querySelector('.desk-block');
      var tf = block ? block.style.transform : '';
      var m = tf.match(/translate3d\\(([-\\d.]+)px/);
      return {
        blockDisplay: block ? block.style.display : 'missing',
        blockWidth: block ? parseFloat(block.style.width) : 0,
        blockHeight: block ? parseFloat(block.style.height) : 0,
        blockLeft: m ? parseFloat(m[1]) : NaN,
        canvasWidth: canvas.clientWidth,
        cw: parseFloat(getComputedStyle(canvas).getPropertyValue('--cw')),
        bands: document.querySelectorAll('.band').length,
        chips: document.querySelectorAll('.zone-chip').length
      };
    })()`);
  }

  // ── 1) 默认：屏幕居中，横排默认桌面几何 ──────────────────────────
  let L = await getLayout();
  let ui = await readUi();
  check('默认排序位置为居中（position=center）', L.position === 'center', `position=${L.position}`);
  check('默认横排居中：c0 = floor((C - W) / 2)，r0 = floor((R - H) / 2)',
    L.direction === 'horizontal' && L.cols === 13 && L.rows === 6 && L.c0 === 7 && L.r0 === 2 && L.c1 === 19 && L.r1 === 7,
    JSON.stringify({ W: L.cols, H: L.rows, c0: L.c0, r0: L.r0, c1: L.c1, r1: L.r1 }));
  check('默认控件：居中按下、左右未按，图例脚注为横排居中',
    ui.pressedLeft === 'false' && ui.pressedCenter === 'true' && ui.pressedRight === 'false' &&
    /每组一行横排/.test(ui.foot) && /整块居中/.test(ui.foot),
    JSON.stringify({ pressed: [ui.pressedLeft, ui.pressedCenter, ui.pressedRight], foot: ui.foot.slice(-30) }));
  const centerH = L;

  // ── 2) 横排三档：左侧 / 右侧 / 居中 ────────────────────────────────
  await clickPos('left');
  L = await getLayout();
  ui = await readUi();
  check('横排左侧：c0 = 0，r0 保持垂直居中',
    L.position === 'left' && L.c0 === 0 && L.r0 === 2 && L.c1 === centerH.cols - 1 &&
    L.cols === centerH.cols && L.rows === centerH.rows,
    JSON.stringify({ c0: L.c0, r0: L.r0, c1: L.c1 }));
  check('横排左侧：按钮与图例脚注切到「左侧 / 整块靠左」',
    ui.pressedLeft === 'true' && ui.pressedCenter === 'false' && ui.pressedRight === 'false' &&
    /每组一行横排/.test(ui.foot) && /整块靠左/.test(ui.foot),
    JSON.stringify({ pressed: [ui.pressedLeft, ui.pressedCenter, ui.pressedRight], foot: ui.foot.slice(-30) }));
  let posShiftOk = true;
  Object.keys(centerH.pos).forEach((id) => {
    const a = centerH.pos[id], b = L.pos[id];
    if (!b || b.c !== a.c - 7 || b.r !== a.r || b.x !== a.x - 7 * DEFAULT_GRID.cw || b.y !== a.y) posShiftOk = false;
  });
  const minCLeft = Math.min(...Object.values(L.pos).map((p) => p.c));
  check('横排左侧：所有图标整体左移 7 列，最左列贴 0', posShiftOk && minCLeft === 0,
    `minC=${minCLeft} count=${Object.keys(L.pos).length}`);
  const domL = await readBlockDom();
  check('横排左侧：整块面板尺寸仍为 W×H 网格，色带与标签已重绘',
    domL.blockDisplay !== 'none' &&
    Math.abs(domL.blockWidth - (L.cols * domL.cw + 2)) < 0.15 &&
    domL.bands === L.segments.length && domL.chips === nonEmptyGroups(L).length,
    JSON.stringify({ block: [domL.blockWidth, domL.blockHeight], bands: domL.bands, chips: domL.chips }));
  check('横排左侧预览：保留整张网格宽度，整块面板贴在画布左侧',
    domL.canvasWidth > domL.blockWidth + 100 && domL.blockLeft <= 12,
    JSON.stringify({ canvas: domL.canvasWidth, blockLeft: domL.blockLeft, blockW: domL.blockWidth }));

  await clickPos('right');
  L = await getLayout();
  ui = await readUi();
  check('横排右侧：c0 = C - W（28 - 13 = 15），r0 保持垂直居中',
    L.position === 'right' && L.c0 === 15 && L.r0 === 2 && L.c1 === 27 &&
    L.cols === centerH.cols && L.rows === centerH.rows,
    JSON.stringify({ c0: L.c0, r0: L.r0, c1: L.c1 }));
  check('横排右侧：按钮与图例脚注切到「右侧 / 整块靠右」',
    ui.pressedLeft === 'false' && ui.pressedCenter === 'false' && ui.pressedRight === 'true' &&
    /整块靠右/.test(ui.foot),
    JSON.stringify({ pressed: [ui.pressedLeft, ui.pressedCenter, ui.pressedRight], foot: ui.foot.slice(-30) }));
  posShiftOk = true;
  Object.keys(centerH.pos).forEach((id) => {
    const a = centerH.pos[id], b = L.pos[id];
    if (!b || b.c !== a.c + 8 || b.r !== a.r || b.x !== a.x + 8 * DEFAULT_GRID.cw || b.y !== a.y) posShiftOk = false;
  });
  const maxCRight = Math.max(...Object.values(L.pos).map((p) => p.c));
  check('横排右侧：所有图标整体右移 8 列，最右列贴 C - 1', posShiftOk && maxCRight === 27,
    `maxC=${maxCRight}`);
  const domR = await readBlockDom();
  check('横排右侧预览：整块面板贴在画布右侧，左移量与左侧明显不同',
    domR.canvasWidth > domR.blockWidth + 100 &&
    domR.blockLeft + domR.blockWidth >= domR.canvasWidth - 12 &&
    domR.blockLeft > domL.blockLeft + 100,
    JSON.stringify({ canvas: domR.canvasWidth, blockLeft: domR.blockLeft, blockW: domR.blockWidth }));

  await clickPos('center');
  L = await getLayout();
  ui = await readUi();
  check('横排切回居中：c0 / r0 与初始一致，脚注恢复「整块居中」',
    L.position === 'center' && L.c0 === centerH.c0 && L.r0 === centerH.r0 &&
    ui.pressedCenter === 'true' && /整块居中/.test(ui.foot),
    JSON.stringify({ c0: L.c0, r0: L.r0 }));

  // ── 3) 竖排三档 + 留白改变 W 后锚点重算 ──────────────────────────
  await clickDir('vertical');
  L = await getLayout();
  check('竖排居中：W = 7、H = 11，c0 = floor((28 - 7) / 2) = 10',
    L.direction === 'vertical' && L.position === 'center' && L.cols === 7 && L.rows === 11 && L.c0 === 10 && L.r0 === 0,
    JSON.stringify({ W: L.cols, H: L.rows, c0: L.c0, r0: L.r0 }));
  const centerV = L;

  await clickPos('left');
  L = await getLayout();
  check('竖排左侧：c0 = 0，r0 保持为 0',
    L.direction === 'vertical' && L.position === 'left' && L.c0 === 0 && L.r0 === 0 && L.cols === 7,
    JSON.stringify({ c0: L.c0, r0: L.r0 }));
  ui = await readUi();
  check('竖排左侧：图例脚注同时为竖排与靠左',
    /每组一列竖排/.test(ui.foot) && /整块靠左/.test(ui.foot), ui.foot.slice(-36));
  let vShiftOk = true;
  Object.keys(centerV.pos).forEach((id) => {
    const a = centerV.pos[id], b = L.pos[id];
    if (!b || b.c !== a.c - 10 || b.r !== a.r) vShiftOk = false;
  });
  check('竖排左侧：所有图标相对居中整体左移 10 列', vShiftOk);

  await clickPos('right');
  L = await getLayout();
  check('竖排右侧：c0 = C - W = 28 - 7 = 21，c1 = 27',
    L.position === 'right' && L.c0 === 21 && L.r0 === 0 && L.c1 === 27,
    JSON.stringify({ c0: L.c0, c1: L.c1 }));
  ui = await readUi();
  check('竖排右侧：图例脚注同时为竖排与靠右', /每组一列竖排/.test(ui.foot) && /整块靠右/.test(ui.foot), ui.foot.slice(-36));
  vShiftOk = true;
  Object.keys(centerV.pos).forEach((id) => {
    const a = centerV.pos[id], b = L.pos[id];
    if (!b || b.c !== a.c + 11 || b.r !== a.r) vShiftOk = false;
  });
  check('竖排右侧：所有图标相对居中整体右移 11 列', vShiftOk);
  const domVR = await readBlockDom();
  check('竖排右侧预览：整块面板贴在画布右侧',
    domVR.canvasWidth > domVR.blockWidth + 100 && domVR.blockLeft + domVR.blockWidth >= domVR.canvasWidth - 12,
    JSON.stringify({ canvas: domVR.canvasWidth, blockLeft: domVR.blockLeft, blockW: domVR.blockWidth }));

  // 竖排留白：组间空列让 W 变宽，左 / 右锚点要用新的 W 计算
  await clickGap('loose');
  L = await getLayout();
  const G = nonEmptyGroups(L).length;
  const Wloose = 7 + (G - 1);
  check('竖排留白右侧：W 增加 (组数 - 1) 列，c0 基于新 W 贴右',
    L.overflow === false && L.gapCells === 1 && L.cols === Wloose && L.c0 === 28 - Wloose && L.c1 === 27,
    JSON.stringify({ G, W: L.cols, c0: L.c0, c1: L.c1 }));
  await clickPos('left');
  L = await getLayout();
  check('竖排留白左侧：c0 = 0，块宽仍为留白后的 W',
    L.position === 'left' && L.cols === Wloose && L.c0 === 0 && L.r0 === 0 && L.gapCells === 1,
    JSON.stringify({ W: L.cols, c0: L.c0, r0: L.r0 }));
  await clickGap('near');
  await clickPos('right');
  L = await getLayout();
  check('竖排留白收回紧凑后，右侧锚点按紧凑 W = 7 重算 c0 = 21',
    L.cols === 7 && L.gapCells === 0 && L.position === 'right' && L.c0 === 21,
    JSON.stringify({ W: L.cols, c0: L.c0 }));

  // ── 4) 持久化 + 旧配置回落 ───────────────────────────────────────
  await sleep(500); // 等 saveConfig 250ms 防抖落盘
  const saved = await ev(`(function () {
    try {
      var c = JSON.parse(localStorage.getItem('desksort.mock.config') || '{}');
      return { direction: c.direction, position: c.position };
    } catch (e) { return {}; }
  })()`);
  check('竖排 + 右侧写入配置', saved.direction === 'vertical' && saved.position === 'right', JSON.stringify(saved));
  await reloadApp();
  L = await getLayout();
  ui = await readUi();
  check('重载后仍保持竖排 + 右侧（c0 = 21），按钮与脚注同步',
    L.direction === 'vertical' && L.position === 'right' && L.c0 === 21 &&
    ui.pressedV === 'true' && ui.pressedRight === 'true' && /整块靠右/.test(ui.foot),
    JSON.stringify({ dir: L.direction, pos: L.position, c0: L.c0 }));

  await reloadWithConfig({ version: 1, scene: 'default', direction: 'horizontal', gap: 'near', fit: 'focus' });
  L = await getLayout();
  ui = await readUi();
  check('旧配置缺 position 字段时回落居中（c0 = 7）',
    L.position === 'center' && L.c0 === 7 && L.r0 === 2 &&
    ui.pressedCenter === 'true' && /整块居中/.test(ui.foot),
    JSON.stringify({ pos: L.position, c0: L.c0 }));

  await reloadWithConfig({ version: 1, scene: 'default', direction: 'horizontal', position: 'left', gap: 'near', fit: 'focus' });
  L = await getLayout();
  check('配置中的 position=left 被正确读回（c0 = 0）', L.position === 'left' && L.c0 === 0,
    JSON.stringify({ pos: L.position, c0: L.c0 }));

  // ── 5) 切换排序位置使已整理态失效 ────────────────────────────────
  await resetApp();
  await ev(`document.getElementById('ctaBtn').click()`);
  await waitFor(`document.getElementById('ctaBtn').classList.contains('is-done') && !document.getElementById('app').classList.contains('is-busy')`, 9000);
  const beforeSwitch = await ev(`document.getElementById('app').classList.contains('is-applied')`);
  await clickPos('left');
  const afterSwitch = await ev(`({
    applied: document.getElementById('app').classList.contains('is-applied'),
    note: document.getElementById('barNote').textContent
  })`);
  check('已整理后切换排序位置：退出已整理态，提示语提到排序位置',
    beforeSwitch === true && afterSwitch.applied === false && /排序位置/.test(afterSwitch.note),
    JSON.stringify({ before: beforeSwitch, after: afterSwitch }));

  // ── 6) 固定图标避让：左侧从最左列起、右侧从最右列起（锚点内先换行） ──
  await resetApp();
  const gridA = { cw: 80, ch: 100, ox: 0, oy: 0, cols: 10, rows: 5 };
  const baseSpecs = [
    { name: '系统A', kind: 'sys', ext: '' },
    { name: '系统B', kind: 'sys', ext: '' },
    { name: '系统C', kind: 'sys', ext: '' },
    { name: '文件夹A', kind: 'folder', ext: '' },
    { name: '文件夹B', kind: 'folder', ext: '' },
    { name: '文件夹C', kind: 'folder', ext: '' },
    { name: '应用A', kind: 'app', ext: 'lnk' },
    { name: '应用B', kind: 'app', ext: 'lnk' },
    { name: '应用C', kind: 'app', ext: 'lnk' }
  ];
  function mkNine(pinCol, pinRow) {
    return baseSpecs.map((s, i) => ({
      ...s,
      col: i === 0 ? pinCol : (i + 1) % gridA.cols,
      row: i === 0 ? pinRow : 4
    }));
  }

  await setDesktop(mkItems(mkNine(0, 1), gridA), gridA);
  const pinA = await pinByName('系统A');
  await clickPos('left');
  L = await getLayout();
  check('固定图标挡在左侧锚点列：仍留在最左列 c0 = 0，垂直就近避让到 r0 = 2',
    pinA && L.overflow === false && L.position === 'left' && L.c0 === 0 && L.r0 === 2 &&
    L.cols === 3 && L.rows === 3 && L.pos[0] === undefined && L.count === 8,
    JSON.stringify({ pin: pinA, c0: L.c0, r0: L.r0, W: L.cols, H: L.rows, count: L.count }));

  await setDesktop(mkItems(mkNine(9, 3), gridA), gridA);
  await clickPos('right');
  L = await getLayout();
  check('固定图标挡在右侧锚点列：仍留在最右列 c0 = 7，垂直就近避让到 r0 = 0',
    L.overflow === false && L.position === 'right' && L.c0 === 7 && L.r0 === 0 &&
    L.cols === 3 && L.rows === 3 && L.c1 === 9 && L.pos[0] === undefined && L.count === 8,
    JSON.stringify({ c0: L.c0, r0: L.r0, c1: L.c1, count: L.count }));

  await setDesktop(mkItems(mkNine(0, 2), gridA), gridA);
  await clickPos('left');
  L = await getLayout();
  check('固定图标在左侧块内且垂直避不开时，整块水平避让到下一列 c0 = 1、r0 = 1',
    L.overflow === false && L.position === 'left' && L.c0 === 1 && L.r0 === 1 && L.pos[0] === undefined,
    JSON.stringify({ c0: L.c0, r0: L.r0 }));

  // ── 7) 满高块：左 / 右锚点列被完全挡住时向内侧逐列移动，横竖排都遵守 ──
  const gridB = { cw: 80, ch: 100, ox: 10, oy: 20, cols: 8, rows: 3 };
  const mkNineB = (pinCol) => baseSpecs.map((s, i) => ({
    ...s,
    col: i === 0 ? pinCol : (i + 1) % gridB.cols,
    row: i === 0 ? 0 : 2
  }));
  // 横排：C=8,R=3，W=3,H=3 占满整列高度，列 0 / 列 7 被固定图标挡住后必须换列
  await setDesktop(mkItems(mkNineB(0), gridB), gridB);
  await clickPos('left');
  L = await getLayout();
  check('横排满高块：固定图标挡住最左列，左侧锚点移到 c0 = 1',
    L.direction === 'horizontal' && L.position === 'left' && L.cols === 3 && L.rows === 3 && L.c0 === 1 && L.r0 === 0,
    JSON.stringify({ c0: L.c0, r0: L.r0, W: L.cols, H: L.rows }));
  await setDesktop(mkItems(mkNineB(7), gridB), gridB);
  await clickPos('right');
  L = await getLayout();
  check('横排满高块：固定图标挡住最右列，右侧锚点移到 c0 = C - W - 1 = 4',
    L.direction === 'horizontal' && L.position === 'right' && L.c0 === 4 && L.r0 === 0,
    JSON.stringify({ c0: L.c0, r0: L.r0 }));
  await setDesktop(mkItems(mkNineB(4), gridB), gridB);
  await clickPos('center');
  L = await getLayout();
  check('横排满高块：固定图标挡住居中位置，回退到离中心最近的可用起点 c0 = 1',
    L.direction === 'horizontal' && L.position === 'center' && L.c0 === 1 && L.r0 === 0,
    JSON.stringify({ c0: L.c0, r0: L.r0 }));

  // 竖排：同样满高块 W=3,H=3，三档锚点的固定图标避让一致
  await clickDir('vertical');
  await setDesktop(mkItems(mkNineB(0), gridB), gridB);
  await clickPos('left');
  L = await getLayout();
  check('竖排满高块：固定图标挡住最左列，左侧锚点移到 c0 = 1',
    L.direction === 'vertical' && L.position === 'left' && L.cols === 3 && L.rows === 3 && L.c0 === 1 && L.r0 === 0,
    JSON.stringify({ c0: L.c0, r0: L.r0, W: L.cols, H: L.rows }));
  await setDesktop(mkItems(mkNineB(7), gridB), gridB);
  await clickPos('right');
  L = await getLayout();
  check('竖排满高块：固定图标挡住最右列，右侧锚点移到 c0 = 4',
    L.direction === 'vertical' && L.position === 'right' && L.c0 === 4 && L.r0 === 0,
    JSON.stringify({ c0: L.c0, r0: L.r0 }));
  await setDesktop(mkItems(mkNineB(4), gridB), gridB);
  await clickPos('center');
  L = await getLayout();
  check('竖排满高块：固定图标挡住居中位置，回退到离中心最近的可用起点 c0 = 1',
    L.direction === 'vertical' && L.position === 'center' && L.c0 === 1 && L.r0 === 0,
    JSON.stringify({ c0: L.c0, r0: L.r0 }));

  check('运行期间无 JS 异常', exceptions.length === 0, exceptions.slice(0, 3).join(' | '));
} catch (err) {
  fail++;
  failedNames.push('runtime');
  console.log('FAIL runtime :: ' + (err && err.stack || err));
} finally {
  try { if (ws) ws.close(); } catch { /* ignore */ }
  try { chrome.kill(); } catch { /* ignore */ }
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\nRESULT pass=${pass} fail=${fail}` + (failedNames.length ? ' failed=' + failedNames.join('；') : ''));
process.exit(fail ? 1 : 0);
