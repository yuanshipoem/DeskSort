// 布局改造回归：每组一行横排 · 各组从上到下叠放 · 整块居中
// 覆盖：
//  a) 各组的行区间互不重叠、按规则顺序自上而下；
//  b) 同组图标行优先：从左到右填满块宽 W 再向下折行；
//  c) 整块外接矩形在网格里水平、垂直居中（c0、r0 与公式一致），所有组左对齐到 c0；
//  d) 留白模式组间空 1 行，紧凑模式 0 行；
//  e) 组大于 W 时折行正确（跨多行连续、每行实际宽度即色带宽度），全部坐标不越界；
//  f) H > R 时 overflow = true；固定图标占格时整块避让，避不开则 overflow；
//  g) 所有未固定图标都有坐标，且坐标互不重复。
// 另外检查 after 视图的整块面板 / 色带 / 分组标签 / 悬停联动与整理前视图不受影响。
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { existsSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appHtml = join(repoRoot, 'app', 'index.html');

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe') : '',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft/Edge/Application/msedge.exe') : ''
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || '';
}

const CHROME = findBrowser();
if (!CHROME) {
  console.error('找不到 Chrome / Edge，可用环境变量 CHROME_PATH 指定浏览器路径');
  process.exit(1);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

const port = await freePort();
const profile = join(tmpdir(), 'desksort_group_layout_' + Date.now());
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
  '--window-size=1480,930', '--force-device-scale-factor=1',
  pathToFileURL(appHtml).href
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

let pass = 0;
let fail = 0;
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
    overflow: L.overflow, count: L.count, gridCols: L.gridCols, gridRows: L.gridRows, gapRows: L.gapRows
  };
})()`;

function nonEmptyGroups(L) {
  return L.order.map((rid) => ({ rid, items: L.groups[rid] || [] })).filter((g) => g.items.length > 0);
}

function expectedGeometry(L, gapRows) {
  const C = L.gridCols;
  const R = L.gridRows;
  const groups = nonEmptyGroups(L);
  const W = groups.length ? Math.max(...groups.map((g) => Math.min(g.items.length, C))) : 0;
  const ks = groups.map((g) => (W > 0 ? Math.ceil(g.items.length / W) : 0));
  const H = ks.reduce((a, b) => a + b, 0) + gapRows * Math.max(0, groups.length - 1);
  return { C, R, groups, W, ks, H, c0: Math.floor((C - W) / 2), r0: Math.floor((R - H) / 2) };
}

function expectedGroupRows(geo, gapRows) {
  const starts = [];
  let cur = geo.r0;
  for (let i = 0; i < geo.groups.length; i++) {
    starts.push(cur);
    cur += geo.ks[i] + gapRows;
  }
  return starts;
}

function groupRowIntervals(L) {
  return nonEmptyGroups(L).map((g) => {
    const rows = [...new Set(g.items.map((it) => L.pos[it.id]).filter(Boolean).map((p) => p.r))].sort((a, b) => a - b);
    return { rid: g.rid, start: rows[0], end: rows[rows.length - 1], rows, n: g.items.length };
  });
}

let ws;
let chromeAlive = true;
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
      exceptions.push((d.exception?.description || d.text) + ' @ ' +
        (d.stackTrace?.callFrames || []).slice(0, 4).map((f) => (f.functionName || '?') + ':' + f.lineNumber).join(','));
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
    if (r.result?.exceptionDetails) {
      throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    }
    return r.result?.result?.value;
  }
  async function waitFor(expr, timeout = 9000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        if (await ev(expr)) return true;
      } catch { /* 页面刷新瞬间上下文可能切换，继续轮询 */ }
      await sleep(120);
    }
    throw new Error('waitFor 超时: ' + expr);
  }

  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1480, height: 930, deviceScaleFactor: 1, mobile: false });

  const readyExpr = `!!window.__desksortLayout && document.querySelectorAll('.icon').length > 0 && !document.getElementById('app').classList.contains('is-busy')`;
  await waitFor(readyExpr);

  async function resetApp() {
    await ev(`(function () { try { localStorage.clear(); } catch (e) {} return 1; })()`);
    await cmd('Page.reload', { ignoreCache: true });
    await sleep(350);
    await waitFor(readyExpr, 10000);
    await sleep(120);
  }

  async function getLayout() {
    return ev(LAYOUT_JS);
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
        bands: bands,
        chips: chips
      };
    })()`);
  }

  function checkLayoutAgainstGeometry(label, L, gapRows) {
    const geo = expectedGeometry(L, gapRows);
    check(`${label}：块宽 W = max(min(n_g, C))`, L.cols === geo.W, `W=${L.cols} 期望=${geo.W}`);
    check(`${label}：gapRows = ${gapRows}`, L.gapRows === gapRows, `gapRows=${L.gapRows}`);
    if (!L.overflow) {
      check(`${label}：块高 H = Σk_g + 组间空行`, L.rows === geo.H, `H=${L.rows} 期望=${geo.H}`);
      check(`${label}：c0 = floor((C - W) / 2)`, L.c0 === geo.c0, `c0=${L.c0} 期望=${geo.c0}`);
      check(`${label}：r0 = floor((R - H) / 2)`, L.r0 === geo.r0, `r0=${L.r0} 期望=${geo.r0}`);
      check(`${label}：c1/r1 与块外接范围一致`, L.c1 === L.c0 + L.cols - 1 && L.r1 === L.r0 + L.rows - 1,
        `c1=${L.c1} r1=${L.r1}`);
    } else {
      check(`${label}：H > R 触发溢出`, geo.H > L.gridRows, `H=${geo.H} R=${L.gridRows}`);
    }
    return geo;
  }

  // 检查整块预览 DOM：面板尺寸、每行色带几何、分组标签位置
  function checkPreviewDom(label, L, geo, dom, grid) {
    const cwPx = dom.cw;
    const chPx = cwPx * grid.ch / grid.cw;
    check(`${label}预览：整块面板可见且尺寸为 W×H 网格`,
      dom.blockDisplay !== 'none' &&
      Math.abs(dom.blockWidth - (L.cols * cwPx + 2)) < 0.15 &&
      Math.abs(dom.blockHeight - (L.rows * chPx + 2)) < 0.15,
      `block=${dom.blockWidth}x${dom.blockHeight} 期望=${(L.cols * cwPx + 2).toFixed(1)}x${(L.rows * chPx + 2).toFixed(1)}`);
    check(`${label}预览：色带数量等于各行段数`,
      dom.bands.length === L.segments.length,
      `bands=${dom.bands.length} segments=${L.segments.length}`);
    let bandOk = dom.bands.length === L.segments.length;
    const detail = [];
    for (let i = 0; i < L.segments.length && bandOk; i++) {
      const seg = L.segments[i];
      const b = dom.bands[i];
      const eLeft = (seg.c0 - L.c0) * cwPx;
      const eTop = (seg.r - L.r0) * chPx;
      const eWidth = (seg.c1 - seg.c0 + 1) * cwPx;
      if (!b || b.rule !== seg.rule ||
        Math.abs(b.left - eLeft) > 0.15 || Math.abs(b.top - eTop) > 0.15 ||
        Math.abs(b.width - eWidth) > 0.15 || Math.abs(b.height - chPx) > 0.15) {
        bandOk = false;
        detail.push(`#${i} ${JSON.stringify(b)} 期望 rule=${seg.rule} left=${eLeft} top=${eTop} width=${eWidth} height=${chPx}`);
      }
    }
    check(`${label}预览：每条色带按行定位，宽度等于该行实际图标数、高度一格`, bandOk, detail.join(' | ') || `segments=${L.segments.length}`);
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
    check(`${label}预览：分组标签位于该组第一行首格`, chipOk, chipDetail.join(' | ') || `chips=${dom.chips.length}`);
  }

  // ── 场景 1：默认演示桌面（28×11，35 个图标；W=13，6 组各 1 行） ──
  let L = await getLayout();
  let geo = checkLayoutAgainstGeometry('默认紧凑', L, 0);

  // a) 组行区间与顺序；b) 行优先；c) 居中（已由 checkLayoutAgainstGeometry 覆盖）；e) 左对齐与越界；g) 坐标完整唯一
  const starts = expectedGroupRows(geo, 0);
  let intervalOk = true;
  let rowMajorOk = true;
  let firstOk = true;
  let leftAlignOk = true;
  let boundsOk = true;
  let pixelOk = true;
  const intervals = [];
  for (let gi = 0; gi < geo.groups.length; gi++) {
    const grp = geo.groups[gi];
    const startRow = starts[gi];
    const rows = new Set();
    let minC = Infinity;
    grp.items.forEach((it, i) => {
      const p = L.pos[it.id];
      if (!p) { rowMajorOk = false; return; }
      const ec = L.c0 + (i % geo.W);
      const er = startRow + Math.floor(i / geo.W);
      if (p.c !== ec || p.r !== er) rowMajorOk = false;
      if (p.rule !== grp.rid) rowMajorOk = false;
      if (p.c < 0 || p.c >= L.gridCols || p.r < 0 || p.r >= L.gridRows) boundsOk = false;
      if (p.x !== DEFAULT_GRID.ox + p.c * DEFAULT_GRID.cw || p.y !== DEFAULT_GRID.oy + p.r * DEFAULT_GRID.ch) pixelOk = false;
      rows.add(p.r);
      if (p.c < minC) minC = p.c;
    });
    if (minC !== L.c0) leftAlignOk = false;
    const sortedRows = [...rows].sort((a, b) => a - b);
    const expectedRows = Array.from({ length: geo.ks[gi] }, (_, j) => startRow + j);
    if (sortedRows.join(',') !== expectedRows.join(',')) intervalOk = false;
    intervals.push({ rid: grp.rid, start: sortedRows[0], end: sortedRows[sortedRows.length - 1], k: sortedRows.length });
    const f = L.first[grp.rid];
    if (!f || f.c !== L.c0 || f.r !== startRow) firstOk = false;
  }
  check('a) 各组行区间互不重叠、按规则顺序自上而下',
    intervalOk && intervals.every((it, i) => i === 0 || it.start > intervals[i - 1].end),
    JSON.stringify(intervals));
  check('b) 同组图标行优先：从左到右填满 W 再折下一行', rowMajorOk, `W=${geo.W}`);
  check('c) 所有组左对齐到同一列 c0', leftAlignOk, `c0=${L.c0}`);
  check('d) 紧凑模式组间空 0 行',
    intervals.every((it, i) => i === 0 || it.start - intervals[i - 1].end - 1 === 0),
    intervals.map((it) => `${it.rid}[${it.start}-${it.end}]`).join(' '));
  check('分组标签 first 跟随每组新位置（第一行首格 c0）', firstOk, JSON.stringify(L.first));
  check('坐标不越界，且等于网格原点 + 行列 × 格宽高', boundsOk && pixelOk, `C=${L.gridCols} R=${L.gridRows}`);
  const folderGrp = geo.groups.find((g) => g.rid === 'folder');
  const folderStartRow = starts[geo.groups.indexOf(folderGrp)];
  const folderPos = folderGrp.items.map((it) => L.pos[it.id]);
  check('e) folder 组（13 个 = W）排成完整一行、不折行',
    folderGrp.items.length === 13 && geo.W === 13 &&
    folderPos.every((p, i) => p.c === L.c0 + i && p.r === folderStartRow) &&
    folderPos.every((p) => p.r < L.gridRows && p.c < L.gridCols),
    `row=${folderStartRow} cols=${L.c0}..${L.c0 + 12}`);
  const totalIcons = await ev(`document.querySelectorAll('.icon').length`);
  const posEntries = Object.values(L.pos);
  check('g) 所有未固定图标都有坐标（默认 35 个）',
    posEntries.length === totalIcons && totalIcons === 35 && L.count === totalIcons,
    `pos=${posEntries.length} icons=${totalIcons} count=${L.count}`);
  const cellKeys = posEntries.map((p) => `${p.c},${p.r}`);
  const pixelKeys = posEntries.map((p) => `${p.x},${p.y}`);
  check('g) 图标坐标互不重复（格坐标与像素坐标）',
    new Set(cellKeys).size === cellKeys.length && new Set(pixelKeys).size === pixelKeys.length,
    `${new Set(cellKeys).size}/${cellKeys.length}`);

  // 预览层联动：整块面板尺寸、每行色带、标签位置、悬停高亮
  const dom1 = await readDom();
  checkPreviewDom('默认', L, geo, dom1, DEFAULT_GRID);
  const folderBand1 = dom1.bands.filter((b) => b.rule === 'folder');
  check('预览：folder 组单行色带宽度为 13 格，短组 sys 宽度为 2 格',
    folderBand1.length === 1 && Math.abs(folderBand1[0].width - 13 * dom1.cw) < 0.15 &&
    dom1.bands.filter((b) => b.rule === 'sys').length === 1 &&
    Math.abs(dom1.bands.filter((b) => b.rule === 'sys')[0].width - 2 * dom1.cw) < 0.15,
    JSON.stringify({ folder: folderBand1[0], sys: dom1.bands.find((b) => b.rule === 'sys') }));

  await ev(`(function () {
    var b = document.querySelector('.band[data-rule="folder"]');
    b.dispatchEvent(new MouseEvent('mouseenter'));
    return 1;
  })()`);
  await sleep(100);
  const hover = await ev(`(function () {
    return {
      focusing: document.getElementById('canvas').classList.contains('focusing'),
      icons: document.querySelectorAll('.icon.is-hi').length,
      hiBands: document.querySelectorAll('.band.is-hi[data-rule="folder"]').length,
      hiChips: document.querySelectorAll('.zone-chip.is-hi[data-rule="folder"]').length
    };
  })()`);
  check('预览联动：悬停色带高亮整组图标、色带与标签',
    hover.focusing && hover.icons === folderGrp.items.length && hover.hiBands === 1 && hover.hiChips === 1,
    JSON.stringify(hover));
  await ev(`(function () {
    var b = document.querySelector('.band[data-rule="folder"]');
    b.dispatchEvent(new MouseEvent('mouseleave'));
    return 1;
  })()`);

  // d) 留白模式：组间空 1 行
  await clickGap('loose');
  L = await getLayout();
  geo = checkLayoutAgainstGeometry('默认留白', L, 1);
  const looseIntervals = groupRowIntervals(L);
  check('d) 留白模式组间空 1 行',
    looseIntervals.every((it, i) => i === 0 || it.start - looseIntervals[i - 1].end - 1 === 1),
    looseIntervals.map((it) => `${it.rid}[${it.start}-${it.end}]`).join(' '));
  check('d) 留白模式块高增加 组数-1 行',
    L.rows === 6 + (geo.groups.length - 1),
    `H=${L.rows} G=${geo.groups.length}`);
  const domLoose = await readDom();
  checkPreviewDom('默认留白', L, geo, domLoose, DEFAULT_GRID);
  await clickGap('near');
  L = await getLayout();
  check('d) 切回紧凑模式后组间恢复 0 行', L.gapRows === 0 && L.rows === 6, `H=${L.rows} gap=${L.gapRows}`);

  // 整理前视图不受影响
  await ev(`document.getElementById('tglBefore').click()`);
  await sleep(160);
  const beforeState = await ev(`({
    viewBefore: document.getElementById('app').classList.contains('view-before'),
    icons: document.querySelectorAll('.icon').length,
    bands: document.querySelectorAll('.band').length
  })`);
  check('整理前视图不受影响（图标保留、不画色带）',
    beforeState.viewBefore && beforeState.icons === 35 && beforeState.bands === 0,
    JSON.stringify(beforeState));
  await ev(`document.getElementById('tglAfter').click()`);
  await sleep(160);

  // ── 场景 2：小网格 + 不同组大小，验证行叠放、左对齐与留白行距 ──
  await resetApp();
  const grid2 = { cw: 90, ch: 120, ox: 10, oy: 20, cols: 10, rows: 8 };
  const specs2 = [
    { name: '回收站', kind: 'sys', ext: '', col: 0, row: 0 },
    { name: '此电脑', kind: 'sys', ext: 'lnk', col: 1, row: 0 },
    { name: '项目归档', kind: 'folder', ext: '', col: 2, row: 0 },
    { name: '浏览器', kind: 'app', ext: 'lnk', col: 3, row: 0 },
    { name: '即时通讯', kind: 'app', ext: 'lnk', col: 4, row: 0 },
    { name: '音乐', kind: 'app', ext: 'lnk', col: 5, row: 0 },
    { name: '小工具.py', kind: 'other', ext: 'py', col: 6, row: 0 }
  ];
  await setDesktop(mkItems(specs2, grid2), grid2);
  L = await getLayout();
  geo = checkLayoutAgainstGeometry('小网格紧凑', L, 0);
  const starts2 = expectedGroupRows(geo, 0);
  check('小网格：W=3、H=4，各组按规则顺序连续叠放、全部左对齐到 c0',
    geo.W === 3 && geo.H === 4 && L.cols === 3 && L.rows === 4 && L.c0 === 3 && L.r0 === 2 &&
    nonEmptyGroups(L).every((g, gi) => g.items.every((it, i) => {
      const p = L.pos[it.id];
      return p && p.c === L.c0 + i && p.r === starts2[gi];
    })),
    `W=${L.cols} H=${L.rows} c0=${L.c0} r0=${L.r0}`);
  check('小网格：坐标使用网格原点偏移 (ox/oy) 且在界内',
    Object.values(L.pos).every((p) => p.x === grid2.ox + p.c * grid2.cw && p.y === grid2.oy + p.r * grid2.ch &&
      p.c >= 0 && p.c < grid2.cols && p.r >= 0 && p.r < grid2.rows),
    JSON.stringify(Object.values(L.pos)[0]));
  const pos2 = Object.values(L.pos);
  check('小网格：g) 全部 7 个未固定图标有唯一坐标',
    pos2.length === 7 && new Set(pos2.map((p) => `${p.c},${p.r}`)).size === 7 && L.count === 7,
    `count=${pos2.length}`);
  await clickGap('loose');
  L = await getLayout();
  geo = checkLayoutAgainstGeometry('小网格留白', L, 1);
  const intervals2 = groupRowIntervals(L);
  check('小网格留白：组间空 1 行且各组仍左对齐到 c0',
    intervals2.every((it, i) => i === 0 || it.start - intervals2[i - 1].end - 1 === 1) &&
    nonEmptyGroups(L).every((g) => g.items.every((it) => L.pos[it.id] && L.pos[it.id].c >= L.c0)),
    intervals2.map((it) => `${it.rid}[${it.start}-${it.end}]`).join(' '));
  await clickGap('near');

  // e) 单组 7 个图标在 4 列网格里折成 2 行（4 + 3）
  const grid2b = { cw: 90, ch: 120, ox: 10, oy: 20, cols: 4, rows: 4 };
  const specs2b = Array.from({ length: 7 }, (_, i) => ({ name: `工具${i + 1}`, kind: 'app', ext: 'lnk', col: i % 4, row: Math.floor(i / 4) }));
  await setDesktop(mkItems(specs2b, grid2b), grid2b);
  L = await getLayout();
  geo = checkLayoutAgainstGeometry('单组折行', L, 0);
  const appGrp = geo.groups[0];
  const appPos = appGrp.items.map((it) => L.pos[it.id]);
  check('e) 组大于 W 时按行连续向下折行，全部坐标不越界',
    L.cols === 4 && L.rows === 2 && L.c0 === 0 && L.r0 === 1 &&
    appPos.every((p, i) => p.c === L.c0 + (i % 4) && p.r === L.r0 + Math.floor(i / 4)) &&
    appPos.every((p) => p.c >= 0 && p.c < grid2b.cols && p.r >= 0 && p.r < grid2b.rows),
    `rows=${[...new Set(appPos.map((p) => p.r))].join(',')} H=${L.rows}`);
  const seg2b = L.segments.filter((s) => s.rule === 'app');
  check('e) 跨行组的色带每行一段，宽度等于该行实际图标数（4 + 3）',
    seg2b.length === 2 &&
    seg2b[0].r === L.r0 && seg2b[0].c0 === L.c0 && seg2b[0].c1 === L.c0 + 3 &&
    seg2b[1].r === L.r0 + 1 && seg2b[1].c0 === L.c0 && seg2b[1].c1 === L.c0 + 2,
    JSON.stringify(seg2b));
  const dom2b = await readDom();
  checkPreviewDom('单组折行', L, geo, dom2b, grid2b);
  const appBands2b = dom2b.bands.filter((b) => b.rule === 'app');
  check('e) 跨行组渲染出两段色带：4 格宽 + 3 格宽，上下相邻',
    appBands2b.length === 2 &&
    Math.abs(appBands2b[0].width - 4 * dom2b.cw) < 0.15 &&
    Math.abs(appBands2b[1].width - 3 * dom2b.cw) < 0.15 &&
    Math.abs(appBands2b[1].top - appBands2b[0].top - dom2b.cw * grid2b.ch / grid2b.cw) < 0.2,
    JSON.stringify(appBands2b));
  await ev(`(function () {
    var b = document.querySelector('.band[data-rule="app"]');
    b.dispatchEvent(new MouseEvent('mouseenter'));
    return 1;
  })()`);
  await sleep(100);
  const hover2b = await ev(`({
    focusing: document.getElementById('canvas').classList.contains('focusing'),
    icons: document.querySelectorAll('.icon.is-hi').length,
    hiBands: document.querySelectorAll('.band.is-hi[data-rule="app"]').length,
    hiChips: document.querySelectorAll('.zone-chip.is-hi[data-rule="app"]').length
  })`);
  check('e) 预览联动：悬停跨行组时高亮整组图标与两行色带',
    hover2b.focusing && hover2b.icons === 7 && hover2b.hiBands === 2 && hover2b.hiChips === 1,
    JSON.stringify(hover2b));
  await ev(`(function () {
    var b = document.querySelector('.band[data-rule="app"]');
    b.dispatchEvent(new MouseEvent('mouseleave'));
    return 1;
  })()`);

  // e2) 短组 + 长组混排：短组独占一行，长组在其下方连续折两行，共用同一块宽 W=C
  const grid2c = { cw: 90, ch: 120, ox: 0, oy: 0, cols: 5, rows: 6 };
  const specs2c = [
    { name: '回收站', kind: 'sys', ext: '', col: 0, row: 0 },
    { name: '此电脑', kind: 'sys', ext: 'lnk', col: 1, row: 0 },
    ...Array.from({ length: 7 }, (_, i) => ({ name: `工具${i + 1}`, kind: 'app', ext: 'lnk', col: i % 5, row: Math.floor(i / 5) }))
  ];
  await setDesktop(mkItems(specs2c, grid2c), grid2c);
  L = await getLayout();
  geo = checkLayoutAgainstGeometry('短组+长组', L, 0);
  const starts2c = expectedGroupRows(geo, 0);
  const sysGrp = geo.groups.find((g) => g.rid === 'sys');
  const appGrp2c = geo.groups.find((g) => g.rid === 'app');
  check('e) 短组 + 长组：sys 一行、app 两行，互不重叠且顺序自上而下',
    geo.W === 5 && geo.H === 3 && L.c0 === 0 && L.r0 === 1 &&
    sysGrp.items.every((it, i) => { const p = L.pos[it.id]; return p.c === L.c0 + i && p.r === starts2c[0]; }) &&
    appGrp2c.items.every((it, i) => { const p = L.pos[it.id]; return p.c === L.c0 + (i % 5) && p.r === starts2c[1] + Math.floor(i / 5); }) &&
    starts2c[1] > starts2c[0],
    `starts=${starts2c.join(',')} W=${L.cols} H=${L.rows}`);
  const dom2c = await readDom();
  checkPreviewDom('短组+长组', L, geo, dom2c, grid2c);

  // ── 场景 3：溢出（H > R / 留白先收回空行重算） ──
  await resetApp();
  const grid3 = { cw: 90, ch: 120, ox: 0, oy: 0, cols: 2, rows: 2 };
  await setDesktop(mkItems(specs2, grid3), grid3);
  L = await getLayout();
  check('f) H > R 时 overflow = true，且不裁剪半个组（无坐标输出）',
    L.overflow === true && L.count === 0 && Object.keys(L.pos).length === 0 && L.segments.length === 0,
    `overflow=${L.overflow} W=${L.cols} H=${L.rows} R=${L.gridRows} count=${L.count}`);
  const overflowDom = await ev(`({
    disabled: document.getElementById('ctaBtn').disabled,
    text: document.getElementById('ctaBtn').textContent.trim(),
    tip: document.querySelector('.state-tip.is-on .tip-title') ? document.querySelector('.state-tip.is-on .tip-title').textContent : ''
  })`);
  check('f) 溢出沿用「网格放不下」提示并禁用整理',
    overflowDom.disabled === true && overflowDom.text === '网格放不下' && overflowDom.tip === '网格放不下',
    JSON.stringify(overflowDom));

  await resetApp();
  await clickGap('loose');
  const grid3b = { cw: 90, ch: 120, ox: 0, oy: 0, cols: 10, rows: 6 };
  await setDesktop(mkItems(specs2, grid3b), grid3b);
  L = await getLayout();
  check('f) 留白超高时先收回空行重算一次：紧凑能放下则不溢出',
    L.overflow === false && L.gapRows === 0 && L.cols === 3 && L.rows === 4 && L.c0 === 3 && L.r0 === 1,
    `overflow=${L.overflow} gap=${L.gapRows} W=${L.cols} H=${L.rows} c0=${L.c0} r0=${L.r0}`);
  const grid3c = { cw: 90, ch: 120, ox: 0, oy: 0, cols: 10, rows: 3 };
  await setDesktop(mkItems(specs2, grid3c), grid3c);
  L = await getLayout();
  check('f) 收回空行后仍 H > R 则 overflow = true',
    L.overflow === true && L.count === 0 && L.gapRows === 0,
    `overflow=${L.overflow} H=${L.rows} R=${L.gridRows} gap=${L.gapRows}`);

  // ── 场景 4：固定图标避让（可避让 / 避不开） ──
  await resetApp();
  const grid4 = { cw: 80, ch: 100, ox: 0, oy: 0, cols: 8, rows: 6 };
  const specs4 = [
    { name: '回收站', kind: 'sys', ext: '', col: 0, row: 0 },
    { name: '此电脑', kind: 'sys', ext: 'lnk', col: 1, row: 0 },
    { name: '项目归档', kind: 'folder', ext: '', col: 2, row: 0 },
    { name: '影像素材', kind: 'folder', ext: '', col: 3, row: 0 },
    { name: '浏览器', kind: 'app', ext: 'lnk', col: 4, row: 0 },
    { name: '即时通讯', kind: 'app', ext: 'lnk', col: 5, row: 0 }
  ];
  await setDesktop(mkItems(specs4, grid4), grid4);
  const pinOk1 = await pinByName('回收站');
  L = await getLayout();
  geo = checkLayoutAgainstGeometry('固定图标在块外', L, 0);
  check('f) 固定图标不在居中块内时，整块保持居中且排除固定图标',
    pinOk1 && L.overflow === false && L.c0 === 3 && L.r0 === 1 && L.cols === 2 && L.rows === 3 &&
    L.count === 5 && L.pos[0] === undefined,
    `c0=${L.c0} r0=${L.r0} W=${L.cols} H=${L.rows} count=${L.count}`);

  // 把固定图标挪到居中块内部 (3,2)：整块需要避让
  const specs4b = specs4.map((s) => s.name === '回收站' ? { ...s, col: 3, row: 2 } : s);
  await setDesktop(mkItems(specs4b, grid4), grid4);
  L = await getLayout();
  const center4 = { c: Math.floor((grid4.cols - L.cols) / 2), r: Math.floor((grid4.rows - L.rows) / 2) };
  const pinnedCell = { c: 3, r: 2 };
  let minDist = Infinity;
  for (let c0 = 0; c0 <= grid4.cols - L.cols; c0++) {
    for (let r0 = 0; r0 <= grid4.rows - L.rows; r0++) {
      const coversPinned = pinnedCell.c >= c0 && pinnedCell.c < c0 + L.cols && pinnedCell.r >= r0 && pinnedCell.r < r0 + L.rows;
      if (coversPinned) continue;
      const d = (c0 - center4.c) ** 2 + (r0 - center4.r) ** 2;
      if (d < minDist) minDist = d;
    }
  }
  const chosenDist = (L.c0 - center4.c) ** 2 + (L.r0 - center4.r) ** 2;
  const blockCoversPinned = pinnedCell.c >= L.c0 && pinnedCell.c < L.c0 + L.cols &&
    pinnedCell.r >= L.r0 && pinnedCell.r < L.r0 + L.rows;
  check('f) 固定图标占住居中位置时，整块避让到离中心最近的可用起点',
    L.overflow === false && !blockCoversPinned && chosenDist === minDist &&
    L.pos[0] === undefined && L.count === 5 &&
    Object.values(L.pos).every((p) => p.c >= 0 && p.c < grid4.cols && p.r >= 0 && p.r < grid4.rows) &&
    new Set(Object.values(L.pos).map((p) => `${p.c},${p.r}`)).size === 5,
    `c0=${L.c0} r0=${L.r0} dist=${chosenDist} min=${minDist} pinnedCovered=${blockCoversPinned}`);

  // 避不开：2×3 网格，块本身占满 2×3，固定图标占住任意格都会挡住唯一候选起点
  await resetApp();
  const grid4c = { cw: 80, ch: 100, ox: 0, oy: 0, cols: 2, rows: 3 };
  const specs4c = [
    { name: '回收站', kind: 'sys', ext: '', col: 0, row: 0 },
    { name: '此电脑', kind: 'sys', ext: 'lnk', col: 1, row: 0 },
    { name: '项目归档', kind: 'folder', ext: '', col: 0, row: 1 },
    { name: '影像素材', kind: 'folder', ext: '', col: 1, row: 1 },
    { name: '浏览器', kind: 'app', ext: 'lnk', col: 0, row: 2 },
    { name: '即时通讯', kind: 'app', ext: 'lnk', col: 1, row: 2 }
  ];
  await setDesktop(mkItems(specs4c, grid4c), grid4c);
  const fitBeforePin = await getLayout();
  check('f) 避让场景准备：固定前 6 个图标正好放进 2×3 网格',
    fitBeforePin.overflow === false && fitBeforePin.cols === 2 && fitBeforePin.rows === 3 && fitBeforePin.count === 6,
    `W=${fitBeforePin.cols} H=${fitBeforePin.rows} count=${fitBeforePin.count}`);
  const pinOk2 = await pinByName('回收站');
  L = await getLayout();
  const overDom2 = await ev(`({
    disabled: document.getElementById('ctaBtn').disabled,
    tip: document.querySelector('.state-tip.is-on .tip-title') ? document.querySelector('.state-tip.is-on .tip-title').textContent : ''
  })`);
  check('f) 固定图标挡住所有候选起点时 overflow = true 并禁用整理',
    pinOk2 && L.overflow === true && L.count === 0 && Object.keys(L.pos).length === 0 &&
    overDom2.disabled === true && overDom2.tip === '网格放不下',
    `overflow=${L.overflow} count=${L.count} cta=${JSON.stringify(overDom2)}`);

  // ── 场景 5：默认桌面按新布局整理，落位流程不回归 ──
  await resetApp();
  const beforeApply = await getLayout();
  await ev(`document.getElementById('ctaBtn').click()`);
  await waitFor(`document.getElementById('ctaBtn').classList.contains('is-done') && !document.getElementById('app').classList.contains('is-busy')`, 9000);
  const afterApply = await getLayout();
  const applyDom = await ev(`({
    text: document.getElementById('ctaBtn').textContent.trim(),
    icons: document.querySelectorAll('.icon').length,
    blockDisplay: document.querySelector('.desk-block') ? document.querySelector('.desk-block').style.display : 'missing'
  })`);
  check('整理流程：按新布局落位后显示已整理，布局几何不变',
    applyDom.text === '已整理' && applyDom.icons === 35 && applyDom.blockDisplay !== 'none' &&
    afterApply.c0 === beforeApply.c0 && afterApply.r0 === beforeApply.r0 &&
    afterApply.cols === beforeApply.cols && afterApply.rows === beforeApply.rows,
    JSON.stringify({ text: applyDom.text, icons: applyDom.icons, c0: afterApply.c0, r0: afterApply.r0 }));

  check('运行期间无 JS 异常', exceptions.length === 0, exceptions.join(' | '));
} catch (err) {
  fail++;
  failedNames.push('runtime');
  console.log('FAIL runtime :: ' + (err && err.stack || err));
} finally {
  try { if (ws) ws.close(); } catch { /* ignore */ }
  try { if (chromeAlive) chrome.kill(); } catch { /* ignore */ }
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\n${pass} PASS / ${fail} FAIL` + (fail ? ' — 失败：' + failedNames.join('；') : ' — ALL PASS'));
process.exit(fail ? 1 : 0);
