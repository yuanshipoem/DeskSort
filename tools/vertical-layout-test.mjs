// 横竖排切换回归（mock 桌面，无头浏览器，可独立运行）：
//  a) 默认配置为横排，切换按钮状态与图例文案正确；
//  b) 切到竖排后：每组一列竖排、各组左右并排、整块居中，组内列优先填满块高 H 再折列；
//  c) 竖排留白模式组间空 1 列，紧凑 0 列，块宽超出网格时先收回空列；
//  d) 竖排溢出（W > C）提示「网格放不下」并禁用整理；
//  e) 竖排固定图标占住居中位置时整块避让；
//  f) 竖排预览面板 / 每列色带 / 分组标签 / 悬停联动正确；
//  g) 方向选择持久化（config.json / mock localStorage），重载后仍为竖排；
//  h) 竖排下按当前布局整理可用；运行期间无 JS 异常。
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
const profile = join(tmpdir(), 'desksort_vertical_' + Date.now());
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
    gapRows: L.gapRows, gapCells: L.gapCells, direction: L.direction
  };
})()`;

function nonEmptyGroups(L) {
  return L.order.map((rid) => ({ rid, items: L.groups[rid] || [] })).filter((g) => g.items.length > 0);
}

function expectedVertical(L, gapCells) {
  const C = L.gridCols;
  const R = L.gridRows;
  const groups = nonEmptyGroups(L);
  const H = groups.length ? Math.max(...groups.map((g) => Math.min(g.items.length, R))) : 0;
  const ks = groups.map((g) => (H > 0 ? Math.ceil(g.items.length / H) : 0));
  const W = ks.reduce((a, b) => a + b, 0) + gapCells * Math.max(0, groups.length - 1);
  return { C, R, groups, H, ks, W, c0: Math.floor((C - W) / 2), r0: Math.floor((R - H) / 2) };
}

function expectedColStarts(geo, gapCells) {
  const starts = [];
  let cur = geo.c0;
  for (let i = 0; i < geo.groups.length; i++) {
    starts.push(cur);
    cur += geo.ks[i] + gapCells;
  }
  return starts;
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

  async function resetApp() {
    await ev(`(function () { try { localStorage.clear(); } catch (e) {} return 1; })()`);
    await cmd('Page.reload', { ignoreCache: true });
    await sleep(320);
    await waitFor(readyExpr, 10000);
    await sleep(120);
  }
  async function getLayout() { return ev(LAYOUT_JS); }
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
  async function readDom() {
    return ev(`(function () {
      var canvas = document.getElementById('canvas');
      var block = document.querySelector('.desk-block');
      var bands = [].slice.call(document.querySelectorAll('.band')).map(function (b) {
        return { rule: b.dataset.rule, left: parseFloat(b.style.left), top: parseFloat(b.style.top), width: parseFloat(b.style.width), height: parseFloat(b.style.height) };
      });
      var chips = [].slice.call(document.querySelectorAll('.zone-chip')).map(function (c) {
        return { rule: c.dataset.rule, left: parseFloat(c.style.left), top: parseFloat(c.style.top) };
      });
      return {
        blockDisplay: block ? block.style.display : 'missing',
        blockWidth: block ? parseFloat(block.style.width) : 0,
        blockHeight: block ? parseFloat(block.style.height) : 0,
        cw: parseFloat(getComputedStyle(canvas).getPropertyValue('--cw')),
        bands: bands, chips: chips
      };
    })()`);
  }

  function checkVerticalGeometry(label, L, gapCells) {
    const geo = expectedVertical(L, gapCells);
    check(`${label}：方向为 vertical`, L.direction === 'vertical', `direction=${L.direction}`);
    check(`${label}：块高 H = max(min(n_g, R))`, L.rows === geo.H, `H=${L.rows} 期望=${geo.H}`);
    check(`${label}：gapCells = ${gapCells}（gapRows=0）`, L.gapCells === gapCells && L.gapRows === 0,
      `gapCells=${L.gapCells} gapRows=${L.gapRows}`);
    if (!L.overflow) {
      check(`${label}：块宽 W = Σk_g + 组间空列`, L.cols === geo.W, `W=${L.cols} 期望=${geo.W}`);
      check(`${label}：c0 = floor((C - W) / 2)`, L.c0 === geo.c0, `c0=${L.c0} 期望=${geo.c0}`);
      check(`${label}：r0 = floor((R - H) / 2)`, L.r0 === geo.r0, `r0=${L.r0} 期望=${geo.r0}`);
      check(`${label}：c1/r1 与块外接范围一致`, L.c1 === L.c0 + L.cols - 1 && L.r1 === L.r0 + L.rows - 1,
        `c1=${L.c1} r1=${L.r1}`);
    } else {
      check(`${label}：W > C 触发溢出`, geo.W > L.gridCols, `W=${geo.W} C=${L.gridCols}`);
    }
    return geo;
  }

  function checkVerticalPositions(label, L, geo, gapCells, grid) {
    const starts = expectedColStarts(geo, gapCells);
    let colMajorOk = true, firstOk = true, boundsOk = true, pixelOk = true;
    const intervals = [];
    for (let gi = 0; gi < geo.groups.length; gi++) {
      const grp = geo.groups[gi];
      const start = starts[gi];
      const cols = new Set();
      grp.items.forEach((it, i) => {
        const p = L.pos[it.id];
        if (!p) { colMajorOk = false; return; }
        const ec = start + Math.floor(i / geo.H);
        const er = L.r0 + (i % geo.H);
        if (p.c !== ec || p.r !== er || p.rule !== grp.rid) colMajorOk = false;
        if (p.c < 0 || p.c >= L.gridCols || p.r < 0 || p.r >= L.gridRows) boundsOk = false;
        if (p.x !== grid.ox + p.c * grid.cw || p.y !== grid.oy + p.r * grid.ch) pixelOk = false;
        cols.add(p.c);
      });
      const sortedCols = [...cols].sort((a, b) => a - b);
      const expCols = Array.from({ length: geo.ks[gi] }, (_, j) => start + j);
      if (sortedCols.join(',') !== expCols.join(',')) colMajorOk = false;
      intervals.push({ rid: grp.rid, start: sortedCols[0], end: sortedCols[sortedCols.length - 1], k: sortedCols.length });
      const f = L.first[grp.rid];
      if (!f || f.c !== start || f.r !== L.r0) firstOk = false;
    }
    check(`${label}：组内列优先（从上往下填满 H 再折列）`, colMajorOk);
    check(`${label}：各组列区间互不重叠、按规则顺序从左到右`,
      intervals.every((it, i) => i === 0 || it.start > intervals[i - 1].end),
      JSON.stringify(intervals));
    check(`${label}：分组标签位于该组首列顶格`, firstOk);
    check(`${label}：坐标不越界且等于网格原点 + 行列 × 格宽高`, boundsOk && pixelOk);
    let segOk = true;
    for (const grp of geo.groups) {
      const start = starts[geo.groups.indexOf(grp)];
      const segs = L.segments.filter((s) => s.rule === grp.rid);
      if (segs.length !== geo.ks[geo.groups.indexOf(grp)]) { segOk = false; continue; }
      for (let j = 0; j < geo.ks[geo.groups.indexOf(grp)]; j++) {
        const sliceLen = Math.min(geo.H, grp.items.length - j * geo.H);
        const s = segs[j];
        if (!s || s.c !== start + j || s.r0 !== L.r0 || s.r1 !== L.r0 + sliceLen - 1) segOk = false;
      }
    }
    check(`${label}：每列一段色带 r0..r1，与该列实际图标数一致`, segOk);
  }

  function checkVerticalDom(label, L, geo, dom, grid) {
    const cwPx = dom.cw;
    const chPx = cwPx * grid.ch / grid.cw;
    check(`${label}预览：整块面板尺寸为 W×H 网格`,
      dom.blockDisplay !== 'none' &&
      Math.abs(dom.blockWidth - (L.cols * cwPx + 2)) < 0.15 &&
      Math.abs(dom.blockHeight - (L.rows * chPx + 2)) < 0.15,
      `block=${dom.blockWidth}x${dom.blockHeight} 期望=${(L.cols * cwPx + 2).toFixed(1)}x${(L.rows * chPx + 2).toFixed(1)}`);
    check(`${label}预览：色带数量等于各列段数`, dom.bands.length === L.segments.length,
      `bands=${dom.bands.length} segments=${L.segments.length}`);
    let bandOk = dom.bands.length === L.segments.length;
    const detail = [];
    for (let i = 0; i < L.segments.length && bandOk; i++) {
      const seg = L.segments[i];
      const b = dom.bands[i];
      const eLeft = (seg.c - L.c0) * cwPx;
      const eTop = (seg.r0 - L.r0) * chPx;
      const eWidth = cwPx;
      const eHeight = (seg.r1 - seg.r0 + 1) * chPx;
      if (!b || b.rule !== seg.rule ||
        Math.abs(b.left - eLeft) > 0.15 || Math.abs(b.top - eTop) > 0.15 ||
        Math.abs(b.width - eWidth) > 0.15 || Math.abs(b.height - eHeight) > 0.15) {
        bandOk = false;
        detail.push(`#${i} ${JSON.stringify(b)} 期望 left=${eLeft} top=${eTop} width=${eWidth} height=${eHeight}`);
      }
    }
    check(`${label}预览：每列色带按列定位，宽一格、高为该列实际行数`, bandOk, detail.join(' | ') || `segments=${L.segments.length}`);
    let chipOk = dom.chips.length === geo.groups.length;
    const chipDetail = [];
    geo.groups.forEach((g) => {
      const f = L.first[g.rid];
      const chip = dom.chips.find((c) => c.rule === g.rid);
      const eLeft = (f.c - L.c0) * cwPx + 2.5;
      const eTop = (f.r - L.r0) * chPx + 1.2;
      if (!chip || Math.abs(chip.left - eLeft) > 0.2 || Math.abs(chip.top - eTop) > 0.2) {
        chipOk = false;
        chipDetail.push(`${g.rid}=${JSON.stringify(chip)} 期望 left=${eLeft.toFixed(2)} top=${eTop.toFixed(2)}`);
      }
    });
    check(`${label}预览：分组标签位于该组首列顶格`, chipOk, chipDetail.join(' | ') || `chips=${dom.chips.length}`);
  }

  // ── 1) 默认仍为横排 ──────────────────────────────────────────────
  let L = await getLayout();
  check('默认方向为横排（保持原布局不变）', L.direction === 'horizontal' && L.cols === 13 && L.rows === 6 && L.gapRows === 0,
    `dir=${L.direction} W=${L.cols} H=${L.rows}`);
  const ui0 = await ev(`({
    pressedH: document.querySelector('.spacing button[data-dir="horizontal"]').getAttribute('aria-pressed'),
    pressedV: document.querySelector('.spacing button[data-dir="vertical"]').getAttribute('aria-pressed'),
    foot: document.getElementById('legendFoot').textContent
  })`);
  check('默认切换按钮：横排按下、竖排未按，图例脚注为横排文案',
    ui0.pressedH === 'true' && ui0.pressedV === 'false' && /每组一行横排/.test(ui0.foot),
    JSON.stringify(ui0));

  // ── 2) 切到竖排：默认桌面几何 ─────────────────────────────────────
  await clickDir('vertical');
  L = await getLayout();
  let geo = checkVerticalGeometry('默认竖排紧凑', L, 0);
  check('默认竖排：folder 组 13 个图标在 11 行块里折成 11 + 2 两列',
    geo.H === 11 && geo.groups.find((g) => g.rid === 'folder').items.length === 13 &&
    L.rows === 11 && L.cols === 7 && L.c0 === 10 && L.r0 === 0,
    `W=${L.cols} H=${L.rows} c0=${L.c0} r0=${L.r0}`);
  checkVerticalPositions('默认竖排紧凑', L, geo, 0, DEFAULT_GRID);
  const posEntries = Object.values(L.pos);
  const keySet = new Set(posEntries.map((p) => `${p.c},${p.r}`));
  check('默认竖排：35 个图标坐标完整且互不重复',
    posEntries.length === 35 && keySet.size === 35 && L.count === 35,
    `count=${posEntries.length} unique=${keySet.size}`);
  const folderGrp = geo.groups.find((g) => g.rid === 'folder');
  const folderStart = expectedColStarts(geo, 0)[geo.groups.indexOf(folderGrp)];
  check('默认竖排：folder 第 12、13 个图标折到下一列顶部',
    folderGrp.items[11] && L.pos[folderGrp.items[11].id].c === folderStart + 1 && L.pos[folderGrp.items[11].id].r === L.r0 &&
    folderGrp.items[12] && L.pos[folderGrp.items[12].id].c === folderStart + 1 && L.pos[folderGrp.items[12].id].r === L.r0 + 1,
    JSON.stringify([L.pos[folderGrp.items[11].id], L.pos[folderGrp.items[12].id]]));
  const uiV = await ev(`({
    pressedH: document.querySelector('.spacing button[data-dir="horizontal"]').getAttribute('aria-pressed'),
    pressedV: document.querySelector('.spacing button[data-dir="vertical"]').getAttribute('aria-pressed'),
    foot: document.getElementById('legendFoot').textContent,
    looseTitle: document.querySelector('.spacing button[data-gap="loose"]').title,
    nearTitle: document.querySelector('.spacing button[data-gap="near"]').title
  })`);
  check('竖排切换即时生效：按钮状态与图例脚注同步',
    uiV.pressedH === 'false' && uiV.pressedV === 'true' && /每组一列竖排/.test(uiV.foot) && /空出/.test(uiV.looseTitle),
    JSON.stringify(uiV));
  const domV = await readDom();
  checkVerticalDom('默认竖排', L, geo, domV, DEFAULT_GRID);

  // 悬停竖排色带联动
  await ev(`(function () {
    var b = document.querySelector('.band[data-rule="folder"]');
    b.dispatchEvent(new MouseEvent('mouseenter'));
    return 1;
  })()`);
  await sleep(100);
  const hover = await ev(`({
    focusing: document.getElementById('canvas').classList.contains('focusing'),
    icons: document.querySelectorAll('.icon.is-hi').length,
    hiBands: document.querySelectorAll('.band.is-hi[data-rule="folder"]').length,
    hiChips: document.querySelectorAll('.zone-chip.is-hi[data-rule="folder"]').length
  })`);
  check('竖排预览联动：悬停色带高亮整组图标、两列色带与标签',
    hover.focusing && hover.icons === 13 && hover.hiBands === 2 && hover.hiChips === 1,
    JSON.stringify(hover));
  await ev(`(function () {
    var b = document.querySelector('.band[data-rule="folder"]');
    b.dispatchEvent(new MouseEvent('mouseleave'));
    return 1;
  })()`);

  // ── 3) 竖排留白：组间空 1 列 ─────────────────────────────────────
  await clickGap('loose');
  L = await getLayout();
  geo = checkVerticalGeometry('默认竖排留白', L, 1);
  check('默认竖排留白：块宽增加 组数-1 列',
    L.cols === 7 + (geo.groups.length - 1) && L.gapCells === 1,
    `W=${L.cols} gapCells=${L.gapCells} G=${geo.groups.length}`);
  checkVerticalPositions('默认竖排留白', L, geo, 1, DEFAULT_GRID);
  checkVerticalDom('默认竖排留白', L, geo, await readDom(), DEFAULT_GRID);
  await clickGap('near');
  L = await getLayout();
  check('竖排切回紧凑后组间恢复 0 列', L.gapCells === 0 && L.cols === 7, `W=${L.cols} gapCells=${L.gapCells}`);

  // ── 4) 切回横排 ──────────────────────────────────────────────────
  await clickDir('horizontal');
  L = await getLayout();
  check('切回横排后恢复横排几何与图例文案',
    L.direction === 'horizontal' && L.cols === 13 && L.rows === 6 && L.c0 === 7 && L.r0 === 2,
    JSON.stringify({ dir: L.direction, W: L.cols, H: L.rows, c0: L.c0, r0: L.r0 }));
  const footBack = await ev(`document.getElementById('legendFoot').textContent`);
  check('切回横排后图例脚注恢复横排文案', /每组一行横排/.test(footBack), footBack.slice(0, 60));

  // ── 5) 竖排选择持久化：重载后仍是竖排 ────────────────────────────
  await clickDir('vertical');
  await sleep(500); // 等 saveConfig 250ms 防抖落盘
  const saved = await ev(`(function () { try { return JSON.parse(localStorage.getItem('desksort.mock.config') || '{}').direction; } catch (e) { return ''; } })()`);
  check('竖排选择写入配置', saved === 'vertical', `saved=${saved}`);
  await cmd('Page.reload', { ignoreCache: true });
  await sleep(320);
  await waitFor(readyExpr, 10000);
  await sleep(160);
  L = await getLayout();
  const uiReload = await ev(`({
    pressedV: document.querySelector('.spacing button[data-dir="vertical"]').getAttribute('aria-pressed'),
    foot: document.getElementById('legendFoot').textContent
  })`);
  check('重载后仍保持竖排（方向持久化）',
    L.direction === 'vertical' && uiReload.pressedV === 'true' && /每组一列竖排/.test(uiReload.foot),
    JSON.stringify({ dir: L.direction, pressedV: uiReload.pressedV }));

  // ── 6) 小网格：留白空列自动收回 & 竖排溢出 ───────────────────────
  const grid2 = { cw: 90, ch: 120, ox: 10, oy: 20, cols: 4, rows: 4 };
  const specs2 = [
    { name: '回收站', kind: 'sys', ext: '', col: 0, row: 0 },
    { name: '此电脑', kind: 'sys', ext: 'lnk', col: 1, row: 0 },
    { name: '项目归档', kind: 'folder', ext: '', col: 2, row: 0 },
    { name: '浏览器', kind: 'app', ext: 'lnk', col: 3, row: 0 },
    { name: '即时通讯', kind: 'app', ext: 'lnk', col: 0, row: 1 },
    { name: '音乐', kind: 'app', ext: 'lnk', col: 1, row: 1 },
    { name: '小工具.py', kind: 'other', ext: 'py', col: 2, row: 1 }
  ];
  await setDesktop(mkItems(specs2, grid2), grid2);
  await clickGap('loose');
  L = await getLayout();
  geo = checkVerticalGeometry('小网格竖排留白收回', L, 0);
  check('小网格竖排：留白空列超出 C 时先收回空列重算，紧凑能放下则不溢出',
    L.overflow === false && L.gapCells === 0 && L.cols === 4 && L.rows === 3 && L.c0 === 0 && L.r0 === 0,
    `overflow=${L.overflow} W=${L.cols} H=${L.rows} c0=${L.c0} r0=${L.r0}`);
  checkVerticalPositions('小网格竖排', L, geo, 0, grid2);
  checkVerticalDom('小网格竖排', L, geo, await readDom(), grid2);
  await clickGap('near');

  const grid3 = { cw: 90, ch: 120, ox: 10, oy: 20, cols: 3, rows: 4 };
  await setDesktop(mkItems(specs2, grid3), grid3);
  L = await getLayout();
  check('竖排 W > C 时 overflow = true，不裁剪半个组',
    L.overflow === true && L.count === 0 && Object.keys(L.pos).length === 0 && L.segments.length === 0,
    `overflow=${L.overflow} W=${L.cols} C=${L.gridCols} count=${L.count}`);
  const overDom = await ev(`({
    disabled: document.getElementById('ctaBtn').disabled,
    text: document.getElementById('ctaBtn').textContent.trim(),
    tip: document.querySelector('.state-tip.is-on .tip-title') ? document.querySelector('.state-tip.is-on .tip-title').textContent : ''
  })`);
  check('竖排溢出沿用「网格放不下」提示并禁用整理',
    overDom.disabled === true && overDom.text === '网格放不下' && overDom.tip === '网格放不下',
    JSON.stringify(overDom));

  // ── 7) 竖排固定图标避让 ──────────────────────────────────────────
  await resetApp(); // 清配置后默认横排
  await clickDir('vertical');
  const grid4 = { cw: 80, ch: 100, ox: 0, oy: 0, cols: 8, rows: 5 };
  const specs4 = [
    { name: '回收站', kind: 'sys', ext: '', col: 0, row: 0 },
    { name: '此电脑', kind: 'sys', ext: 'lnk', col: 1, row: 0 },
    { name: '项目归档', kind: 'folder', ext: '', col: 2, row: 0 },
    { name: '影像素材', kind: 'folder', ext: '', col: 3, row: 0 },
    { name: '浏览器', kind: 'app', ext: 'lnk', col: 4, row: 0 },
    { name: '即时通讯', kind: 'app', ext: 'lnk', col: 5, row: 0 }
  ];
  await setDesktop(mkItems(specs4, grid4), grid4);
  const pinOk = await pinByName('回收站');
  L = await getLayout();
  geo = checkVerticalGeometry('竖排固定图标在块外', L, 0);
  check('竖排：固定图标在块外时整块保持居中并排除该图标',
    pinOk && L.overflow === false && L.cols === 3 && L.rows === 2 && L.c0 === 2 && L.r0 === 1 &&
    L.count === 5 && L.pos[0] === undefined,
    `W=${L.cols} H=${L.rows} c0=${L.c0} r0=${L.r0} count=${L.count}`);

  const specs4b = specs4.map((s) => s.name === '回收站' ? { ...s, col: 3, row: 2 } : s);
  await setDesktop(mkItems(specs4b, grid4), grid4);
  L = await getLayout();
  const center4 = { c: Math.floor((grid4.cols - L.cols) / 2), r: Math.floor((grid4.rows - L.rows) / 2) };
  const pinnedCell = { c: 3, r: 2 };
  let minDist = Infinity;
  for (let c0 = 0; c0 <= grid4.cols - L.cols; c0++) {
    for (let r0 = 0; r0 <= grid4.rows - L.rows; r0++) {
      const covers = pinnedCell.c >= c0 && pinnedCell.c < c0 + L.cols && pinnedCell.r >= r0 && pinnedCell.r < r0 + L.rows;
      if (covers) continue;
      const d = (c0 - center4.c) ** 2 + (r0 - center4.r) ** 2;
      if (d < minDist) minDist = d;
    }
  }
  const chosenDist = (L.c0 - center4.c) ** 2 + (L.r0 - center4.r) ** 2;
  const coversPinned = pinnedCell.c >= L.c0 && pinnedCell.c < L.c0 + L.cols &&
    pinnedCell.r >= L.r0 && pinnedCell.r < L.r0 + L.rows;
  check('竖排：固定图标占住居中位置时整块避让到离中心最近的可用起点',
    L.overflow === false && !coversPinned && chosenDist === minDist &&
    L.pos[0] === undefined && L.count === 5,
    `c0=${L.c0} r0=${L.r0} dist=${chosenDist} min=${minDist}`);

  // ── 8) 竖排下整理流程 ───────────────────────────────────────────
  await resetApp();
  await clickDir('vertical');
  const beforeApply = await getLayout();
  await ev(`document.getElementById('ctaBtn').click()`);
  await waitFor(`document.getElementById('ctaBtn').classList.contains('is-done') && !document.getElementById('app').classList.contains('is-busy')`, 9000);
  const afterApply = await getLayout();
  const applyDom = await ev(`({
    text: document.getElementById('ctaBtn').textContent.trim(),
    icons: document.querySelectorAll('.icon').length,
    blockDisplay: document.querySelector('.desk-block') ? document.querySelector('.desk-block').style.display : 'missing'
  })`);
  check('竖排整理流程：按竖排布局落位后显示已整理，几何不变',
    applyDom.text === '已整理' && applyDom.icons === 35 && applyDom.blockDisplay !== 'none' &&
    afterApply.direction === 'vertical' &&
    afterApply.c0 === beforeApply.c0 && afterApply.r0 === beforeApply.r0 &&
    afterApply.cols === beforeApply.cols && afterApply.rows === beforeApply.rows,
    JSON.stringify({ text: applyDom.text, dir: afterApply.direction, c0: afterApply.c0, r0: afterApply.r0 }));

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
