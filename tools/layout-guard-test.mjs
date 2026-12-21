// 布局守护（autoHeal）无头浏览器回归（mock 桌面）：
//  a) 整理 → 模拟桌面被刷新打回散乱 → 应自动恢复整理后的位置，且保持「已整理」
//  b) 新增一个文件 → 应自动按规则入队（落到 computeLayout 算出的位置），不写整理记录
//  c) 运行期间无 JS 异常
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
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean).find((p) => existsSync(p));
if (!CHROME) { console.error('no browser'); process.exit(1); }

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await freePort();
const profile = join(tmpdir(), 'desksort_heal_' + Date.now());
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
  throw new Error('page not found');
}

let pass = 0, fail = 0;
const failed = [];
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log('PASS ' + name + (extra ? ' :: ' + extra : '')); }
  else { fail++; failed.push(name); console.log('FAIL ' + name + (extra ? ' :: ' + extra : '')); }
}

const page = await getPage();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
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
  return new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
}
async function ev(expression) {
  const r = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
}
async function waitFor(expr, timeout = 9000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await ev(expr)) return true; } catch { /* retry */ }
    await sleep(120);
  }
  return false;
}

await cmd('Runtime.enable');
await cmd('Page.enable');
await cmd('Emulation.setDeviceMetricsOverride', { width: 1480, height: 930, deviceScaleFactor: 1, mobile: false });

const readyExpr = `!!window.__desksortLayout && document.querySelectorAll('.icon').length > 0 && !document.getElementById('app').classList.contains('is-busy')`;
await waitFor(readyExpr, 12000);
await sleep(200);

// 1) 整理
const n0 = await ev(`document.querySelectorAll('.icon').length`);
await ev(`document.getElementById('ctaBtn').click()`);
const applied = await waitFor(`document.getElementById('app').classList.contains('is-applied') && !document.getElementById('app').classList.contains('is-busy')`, 9000);
check('整理完成进入已整理态', applied, 'icons=' + n0);
const arranged = await ev(`window.__mockInvoke('scan_desktop').then(d => d.items.map(function(i){return [i.index,i.name,i.x,i.y];}))`);
check('整理后图标位置已变化', arranged.length === n0 && !(arranged[0][2] === 0 && arranged[0][3] === 5), JSON.stringify(arranged[0]));

// 2) 模拟「刷新把布局打回原样」：把位置改回 mock 初始散乱布局
const itemsNow = await ev(`window.__mockInvoke('scan_desktop').then(d => d.items)`);
const scrambled = itemsNow.map((it) => ({
  index: it.index, name: it.name, kind: it.kind, ext: it.ext, mtime: it.mtime, path: it.path, icon: it.icon,
  x: Math.floor(it.index / 11) * 93, y: 5 + (it.index % 11) * 125
}));
await ev(`window.__mockSetDesktop(${JSON.stringify({ items: scrambled, total: scrambled.length })})`);
const healed = await waitFor(`(function(){
  var els = document.querySelectorAll('.icon'); if (els.length !== ${n0}) return false;
  return !document.getElementById('app').classList.contains('is-busy');
})()`, 8000);
await sleep(1500);
const afterHeal = await ev(`window.__mockInvoke('scan_desktop').then(d => d.items.map(function(i){return [i.index,i.name,i.x,i.y];}))`);
let same = afterHeal.length === arranged.length;
for (let i = 0; same && i < arranged.length; i++) {
  if (afterHeal[i][0] !== arranged[i][0] || afterHeal[i][2] !== arranged[i][2] || afterHeal[i][3] !== arranged[i][3]) same = false;
}
check('刷新打乱后自动恢复原布局', same, JSON.stringify(afterHeal[0]) + ' vs ' + JSON.stringify(arranged[0]));
const stillApplied = await ev(`document.getElementById('app').classList.contains('is-applied')`);
check('恢复后仍是已整理态', stillApplied === true);
const noteAfterHeal = await ev(`document.getElementById('barNote').textContent`);
check('提示语说明了自动恢复', /自动/.test(noteAfterHeal), noteAfterHeal.slice(0, 60));

// 3) 新增文件 → 自动入队
const items2 = await ev(`window.__mockInvoke('scan_desktop').then(d => d.items)`);
const newItem = { index: items2.length, name: '新建文档.docx', kind: 'doc', ext: 'docx', mtime: 1749999999, path: null, icon: null, x: 800, y: 800 };
items2.push(newItem);
await ev(`window.__mockSetDesktop(${JSON.stringify({ items: items2, total: items2.length })})`);
await sleep(2600);
await waitFor(`!document.getElementById('app').classList.contains('is-busy')`, 6000);
const afterNew = await ev(`window.__mockInvoke('scan_desktop').then(d => d.items)`);
const newPos = afterNew.find((i) => i.name === '新建文档.docx');
const wantPos = await ev(`(function(){ var L = window.__desksortLayout(); var p = L.pos.get(${newItem.index}); return p ? {x:p.x,y:p.y} : null; })()`);
check('新增文件被自动挪进布局', !!newPos && !!wantPos && newPos.x === wantPos.x && newPos.y === wantPos.y,
  JSON.stringify(newPos && { x: newPos.x, y: newPos.y }) + ' want ' + JSON.stringify(wantPos));
const totalShown = await ev(`document.querySelectorAll('.icon').length`);
check('新图标出现在预览里', totalShown === n0 + 1, 'icons=' + totalShown);

// 4) 整理记录不应被自动守护刷出多余条目
const hist = await ev(`window.__mockInvoke('list_history')`);
check('整理记录仍只有最初 1 条', Array.isArray(hist) && hist.length === 1, 'len=' + (hist && hist.length));

// 5) 用户手动打开桌面「自动排列」：应尊重用户设置，普通重扫、不能自动把开关改回去
const items3 = await ev(`window.__mockInvoke('scan_desktop').then(d => d.items)`);
const userScrambled = items3.map((it) => ({
  index: it.index, name: it.name, kind: it.kind, ext: it.ext, mtime: it.mtime, path: it.path, icon: it.icon,
  x: Math.floor(it.index / 11) * 93, y: 5 + (it.index % 11) * 125
}));
await ev(`window.__mockSetDesktop(${JSON.stringify({ items: userScrambled, total: userScrambled.length, autoArrange: true })})`);
await waitFor(`!document.getElementById('app').classList.contains('is-applied') && !document.getElementById('app').classList.contains('is-busy')`, 6000);
await sleep(1500);
const afterToggle = await ev(`window.__mockInvoke('scan_desktop').then(d => ({ autoArrange: d.autoArrange, first: d.items[0] && { x: d.items[0].x, y: d.items[0].y } }))`);
const stillAppliedAfterToggle = await ev(`document.getElementById('app').classList.contains('is-applied')`);
check('手动开启自动排列后不强行改回（退出已整理态、开关保留）',
  stillAppliedAfterToggle === false && afterToggle.autoArrange === true &&
  afterToggle.first.x === userScrambled[0].x && afterToggle.first.y === userScrambled[0].y,
  JSON.stringify({ applied: stillAppliedAfterToggle, autoArrange: afterToggle.autoArrange, first: afterToggle.first }));

check('页面无未捕获异常', exceptions.length === 0, exceptions.slice(0, 3).join(' | '));

console.log(`\nRESULT pass=${pass} fail=${fail}` + (failed.length ? ' failed=' + failed.join(',') : ''));
try { ws.close(); } catch {}
try { chrome.kill(); } catch {}
await sleep(300);
try { rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(fail ? 1 : 0);
