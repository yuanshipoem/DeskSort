// 仅供无头浏览器预览界面用（Tauri 运行时不会走到这里，window.__TAURI__ 存在时 app.js 直接用真后端）。
// 数据为演示用的桌面样例（结构、网格坐标与真实扫描一致），apply/undo 只在本文件里模拟位置变化。
window.__MOCK_SCAN__ = {"work":{"w":2560,"h":1380},"grid":{"cw":93,"ch":125,"ox":0,"oy":5,"cols":28,"rows":11},"autoArrange":true,"snapToGrid":true,"skipped":0,"total":35,"canUndo":false,"undoSnapshot":null,"items":[{"index":0,"name":"回收站","kind":"sys","ext":"","mtime":1740000000,"path":null,"icon":null,"x":0,"y":5},{"index":1,"name":"项目归档","kind":"folder","ext":"","mtime":1740259200,"path":null,"icon":null,"x":0,"y":130},{"index":2,"name":"影像素材","kind":"folder","ext":"","mtime":1740518400,"path":null,"icon":null,"x":0,"y":255},{"index":3,"name":"读书笔记","kind":"folder","ext":"","mtime":1740777600,"path":null,"icon":null,"x":0,"y":380},{"index":4,"name":"会议记录","kind":"folder","ext":"","mtime":1741036800,"path":null,"icon":null,"x":0,"y":505},{"index":5,"name":"选题资料","kind":"folder","ext":"","mtime":1741296000,"path":null,"icon":null,"x":0,"y":630},{"index":6,"name":"旧版备份","kind":"folder","ext":"","mtime":1741555200,"path":null,"icon":null,"x":0,"y":755},{"index":7,"name":"海边日落.jpg","kind":"media","ext":"jpg","mtime":1741814400,"path":null,"icon":null,"x":0,"y":880},{"index":8,"name":"项目说明.pdf","kind":"doc","ext":"pdf","mtime":1742073600,"path":null,"icon":null,"x":0,"y":1005},{"index":9,"name":"年度总结.pdf","kind":"doc","ext":"pdf","mtime":1742332800,"path":null,"icon":null,"x":0,"y":1130},{"index":10,"name":"会议纪要.docx","kind":"doc","ext":"docx","mtime":1742592000,"path":null,"icon":null,"x":0,"y":1255},{"index":11,"name":"学习计划.docx","kind":"doc","ext":"docx","mtime":1742851200,"path":null,"icon":null,"x":93,"y":5},{"index":12,"name":"读书笔记.docx","kind":"doc","ext":"docx","mtime":1743110400,"path":null,"icon":null,"x":93,"y":130},{"index":13,"name":"周报草稿.docx","kind":"doc","ext":"docx","mtime":1743369600,"path":null,"icon":null,"x":93,"y":255},{"index":14,"name":"活动方案.docx","kind":"doc","ext":"docx","mtime":1743628800,"path":null,"icon":null,"x":93,"y":380},{"index":15,"name":"写作提纲.docx","kind":"doc","ext":"docx","mtime":1743888000,"path":null,"icon":null,"x":93,"y":505},{"index":16,"name":"小工具.py","kind":"other","ext":"py","mtime":1744147200,"path":null,"icon":null,"x":93,"y":630},{"index":17,"name":"浏览器","kind":"app","ext":"lnk","mtime":1744406400,"path":null,"icon":null,"x":93,"y":755},{"index":18,"name":"即时通讯","kind":"app","ext":"lnk","mtime":1744665600,"path":null,"icon":null,"x":93,"y":880},{"index":19,"name":"音乐","kind":"app","ext":"lnk","mtime":1744924800,"path":null,"icon":null,"x":93,"y":1005},{"index":20,"name":"记事本","kind":"app","ext":"lnk","mtime":1745184000,"path":null,"icon":null,"x":93,"y":1130},{"index":21,"name":"设计工具","kind":"app","ext":"lnk","mtime":1745443200,"path":null,"icon":null,"x":93,"y":1255},{"index":22,"name":"终端","kind":"app","ext":"lnk","mtime":1745702400,"path":null,"icon":null,"x":186,"y":5},{"index":23,"name":"同步盘","kind":"app","ext":"lnk","mtime":1745961600,"path":null,"icon":null,"x":186,"y":130},{"index":24,"name":"此电脑","kind":"sys","ext":"lnk","mtime":1746220800,"path":null,"icon":null,"x":186,"y":255},{"index":25,"name":"工作台","kind":"folder","ext":"lnk","mtime":1746480000,"path":null,"icon":null,"x":186,"y":380},{"index":26,"name":"课程安排","kind":"doc","ext":"lnk","mtime":1746739200,"path":null,"icon":null,"x":186,"y":505},{"index":27,"name":"资料库","kind":"folder","ext":"lnk","mtime":1746998400,"path":null,"icon":null,"x":186,"y":630},{"index":28,"name":"设计稿","kind":"folder","ext":"lnk","mtime":1747257600,"path":null,"icon":null,"x":186,"y":755},{"index":29,"name":"写作","kind":"folder","ext":"lnk","mtime":1747516800,"path":null,"icon":null,"x":186,"y":880},{"index":30,"name":"学习","kind":"folder","ext":"lnk","mtime":1747776000,"path":null,"icon":null,"x":186,"y":1005},{"index":31,"name":"常用工具","kind":"folder","ext":"lnk","mtime":1748035200,"path":null,"icon":null,"x":186,"y":1130},{"index":32,"name":"灵感本","kind":"folder","ext":"lnk","mtime":1748294400,"path":null,"icon":null,"x":186,"y":1255},{"index":33,"name":"工具箱","kind":"app","ext":"lnk","mtime":1748553600,"path":null,"icon":null,"x":279,"y":5},{"index":34,"name":"界面草图.png","kind":"media","ext":"png","mtime":1748812800,"path":null,"icon":null,"x":279,"y":130}]};
(function () {
  var delay = function (v, ms) { return new Promise(function (res) { setTimeout(function () { res(v); }, ms || 160); }); };
  var cur, snap, undoGrid, hist;
  var HIST_KEY = 'desksort.mock.history';
  try { hist = JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); } catch (e) { hist = []; }
  function saveHist() { try { localStorage.setItem(HIST_KEY, JSON.stringify(hist)); } catch (e) {} }
  function reset() {
    cur = JSON.parse(JSON.stringify(window.__MOCK_SCAN__));
    snap = null; undoGrid = null;
    // R3 真实图标走查：若走查脚本写入了图标覆盖，则每次 reset 都套用，保证刷新后仍在
    try {
      var ov = JSON.parse(localStorage.getItem('desksort.mock.icons') || 'null');
      if (ov && Array.isArray(ov)) {
        cur.items.forEach(function (it, i) { if (ov[i]) it.icon = ov[i]; });
      }
    } catch (e) { /* 忽略 */ }
  }
  reset();
  // 与后端 MetricsOut.posSig / ScanOut.posSig 同语义：图标位置签名（变了 = 桌面被外部改动）
  function posSig() { return cur.items.map(function (it) { return it.x + ',' + it.y; }).join(';'); }
  window.__mockSetDesktop = function (patch) {
    if (patch.work) cur.work = patch.work;
    if (patch.grid) cur.grid = patch.grid;
    if (typeof patch.autoArrange === 'boolean') cur.autoArrange = patch.autoArrange;
    if (typeof patch.total === 'number') cur.total = patch.total;
    if (Array.isArray(patch.items)) { cur.items = JSON.parse(JSON.stringify(patch.items)); cur.total = patch.total == null ? patch.items.length : patch.total; }
  };
  var CFG_KEY = 'desksort.mock.config';
  window.__mockInvoke = function (cmd, args) {
    if (cmd === 'load_config') {
      var raw = null;
      try { raw = localStorage.getItem(CFG_KEY); } catch (e) {}
      var cfg = null;
      if (raw) { try { cfg = JSON.parse(raw); } catch (e) {} }
      return delay(cfg || {
        version: 1, scene: 'default', orders: {
          default: ['sys', 'folder', 'app', 'doc', 'media', 'pack', 'other'],
          work: ['folder', 'doc', 'app', 'pack', 'sys', 'media', 'other'],
          material: ['media', 'folder', 'pack', 'app', 'doc', 'sys', 'other']
        }, sorts: {}, gap: 'near', direction: 'horizontal', position: 'center', showZones: true, pinned: [], fit: 'focus', theme: 'system', customRules: []
      }, 40);
    }
    if (cmd === 'save_config') {
      try { localStorage.setItem(CFG_KEY, JSON.stringify((args && args.cfg) || {})); } catch (e) {}
      return delay(null, 40);
    }
    if (cmd === 'desk_metrics') {
      return delay({ work: cur.work, grid: cur.grid, autoArrange: cur.autoArrange, snapToGrid: cur.snapToGrid, total: cur.total, posSig: posSig() }, 40);
    }
    if (cmd === 'scan_desktop') {
      var out = JSON.parse(JSON.stringify(cur));
      out.undoSnapshot = snap ? snap.map(function (s) { return { index: s.index, name: s.name, x: s.x, y: s.y }; }) : null;
      out.canUndo = !!snap;
      out.posSig = posSig();
      return delay(out, 260);
    }
    if (cmd === 'apply_layout') {
      var moves = (args && args.moves) || [];
      var before = cur.items.map(function (it) { return { index: it.index, name: it.name, x: it.x, y: it.y }; });
      var wasAuto = cur.autoArrange;
      // 关掉自动排列后网格原点可能有小幅漂移；这里沿用当前网格（缩放/分辨率变化也能正确吸附）
      var tg = cur.grid;
      var moved = moves.map(function (m) {
        var nx = tg.ox + Math.round((m.x - tg.ox) / tg.cw) * tg.cw;
        var ny = tg.oy + Math.round((m.y - tg.oy) / tg.ch) * tg.ch;
        var it = cur.items.filter(function (x) { return x.index === m.index; })[0];
        if (it) { it.x = nx; it.y = ny; }
        return { index: m.index, name: m.name, x: nx, y: ny };
      });
      if (wasAuto) { undoGrid = JSON.parse(JSON.stringify(cur.grid)); cur.grid = tg; cur.autoArrange = false; }
      snap = before;
      hist.unshift({ id: String(Date.now()), ts: Date.now(), label: '整理 ' + moved.length + ' 个图标', moved: moved.length, snapshot: JSON.parse(JSON.stringify(before)) });
      hist = hist.slice(0, 10);
      saveHist();
      return delay({ applied: moved.length, mismatched: 0, moved: moved, snapshot: before, autoArrangeCleared: wasAuto }, 420);
    }
    if (cmd === 'reapply_layout') {
      // 布局守护：按目标位置重新落位，不写撤销快照、不追加整理记录
      var moves = (args && args.moves) || [];
      var tg = cur.grid;
      var moved = moves.map(function (m) {
        var nx = tg.ox + Math.round((m.x - tg.ox) / tg.cw) * tg.cw;
        var ny = tg.oy + Math.round((m.y - tg.oy) / tg.ch) * tg.ch;
        var it = cur.items.filter(function (x) { return x.index === m.index; })[0];
        if (it) { it.x = nx; it.y = ny; }
        return { index: m.index, name: m.name, x: nx, y: ny };
      });
      cur.autoArrange = false;
      return delay({ applied: moved.length, mismatched: 0, moved: moved, snapshot: [], autoArrangeCleared: false }, 420);
    }
    if (cmd === 'undo_layout') {
      if (!snap) return Promise.reject('没有可以撤销的整理');
      var byIdx = {};
      snap.forEach(function (s) { byIdx[s.index] = s; });
      cur.items.forEach(function (it) { var s = byIdx[it.index]; if (s) { it.x = s.x; it.y = s.y; } });
      var n = snap.length;
      if (undoGrid) { cur.grid = undoGrid; cur.autoArrange = true; undoGrid = null; }
      snap = null;
      if (hist.length) { hist.shift(); saveHist(); }
      return delay({ restored: n }, 360);
    }
    if (cmd === 'list_history') {
      return delay(hist.map(function (h) { return { id: h.id, ts: h.ts, label: h.label, moved: h.moved }; }), 40);
    }
    if (cmd === 'restore_history') {
      var id = args && args.id;
      var at = -1;
      hist.forEach(function (h, i) { if (h.id === id && at < 0) at = i; });
      if (at < 0) return Promise.reject('这条整理记录已经不在了');
      var s = hist[at].snapshot;
      var byIdx = {};
      s.forEach(function (x) { byIdx[x.index] = x; });
      cur.items.forEach(function (it) { var x = byIdx[it.index]; if (x) { it.x = x.x; it.y = x.y; } });
      hist = hist.slice(0, at + 1);
      saveHist();
      snap = null;
      if (undoGrid) { cur.grid = undoGrid; cur.autoArrange = true; undoGrid = null; }
      return delay({ restored: s.length }, 360);
    }
    if (cmd === 'clear_history') {
      hist = []; saveHist(); return delay(null, 40);
    }
    return Promise.reject('未知命令 ' + cmd);
  };
})();

// 浏览器预览截图时不要动画，避免截到过渡中间态
(function () {
  if (window.__TAURI__) return;
  var st = document.createElement('style');
  st.id = 'mock-static-style';
  st.textContent = '*,*::before,*::after{transition:none !important;animation:none !important}';
  document.head.appendChild(st);
})();
