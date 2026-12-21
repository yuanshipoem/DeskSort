/* 桌序 DeskSort — 前端控制器
 * 规则引擎与网格布局都在这里；坐标一律是「主屏工作区相对像素」，与真实桌面 1:1。
 * 后端（Tauri 命令）：scan_desktop / apply_layout / undo_layout
 */
(function () {
  'use strict';

  var TAURI = window.__TAURI__;
  var invoke = TAURI
    ? TAURI.core.invoke
    : (window.__mockInvoke || function () { return Promise.reject(new Error('没有连接到桌序后台')); });

  var GLYPHS = {
    monitor: '<rect x="3.5" y="4.5" width="17" height="11.5" rx="2"/><path d="M9 20h6M12 16v4"/>',
    bin: '<path d="M4.5 7h15M9.5 7V4.8h5V7M6.8 7l.9 12.2h8.6L17.2 7M10 10.8v5M14 10.8v5"/>',
    sliders: '<path d="M4.5 6.5h5.2M13.3 6.5h6.2M4.5 12h11.1M19.5 12h.1M4.5 17.5h3.3M11.7 17.5h7.8"/><circle cx="11.5" cy="6.5" r="1.9"/><circle cx="17.1" cy="12" r="1.9"/><circle cx="9.5" cy="17.5" r="1.9"/>',
    folder: '<path d="M3.5 7.6a2 2 0 0 1 2-2h4.1l2 2.4h6.9a2 2 0 0 1 2 2v7.4a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.9 2.5 2.9 14.5 0 17M12 3.5c-2.9 2.5-2.9 14.5 0 17"/>',
    apps: '<rect x="4" y="4" width="7" height="7" rx="1.9"/><rect x="13" y="4" width="7" height="7" rx="1.9"/><rect x="4" y="13" width="7" height="7" rx="1.9"/><rect x="13" y="13" width="7" height="7" rx="1.9"/>',
    doc: '<path d="M6.6 3.5H14l4 4V19a1.6 1.6 0 0 1-1.6 1.6H6.6A1.6 1.6 0 0 1 5 19V5.1a1.6 1.6 0 0 1 1.6-1.6z"/><path d="M14 3.5v4.4h4.1M8.6 12h6.8M8.6 15.6h4.6"/>',
    image: '<rect x="3.5" y="5" width="17" height="14" rx="2.2"/><circle cx="9" cy="10" r="1.5"/><path d="M4.6 17.2l4.3-4.3 3.5 3.4 2.5-2.4 4.4 4.2"/>',
    archive: '<rect x="4" y="4.5" width="16" height="15" rx="2.2"/><path d="M12 4.5v4.2M10 8.7h4M10 11.4h4M10 14.1h4"/>',
    note: '<path d="M5.2 5A1.7 1.7 0 0 1 6.9 3.3h6.8L19 8.6V19a1.7 1.7 0 0 1-1.7 1.7H6.9A1.7 1.7 0 0 1 5.2 19z"/><path d="M13.7 3.3v5.3H19M8.7 12.6h6.2M8.7 15.7h4"/>',
    data: '<rect x="3.6" y="4.6" width="16.8" height="14.8" rx="2.2"/><path d="M3.6 9.4h16.8M3.6 14.4h16.8M9.4 4.6v14.8M14.8 4.6v14.8"/>',
    other: '<rect x="4" y="4" width="16" height="16" rx="3" stroke-dasharray="2.6 3.2"/><path d="M9 12h.01M12 12h.01M15 12h.01" stroke-width="2.5"/>',
    pin: '<path d="M9.3 4.2h5.4v1.5l-1 1.1v4.1l2.4 3v1.3H7.9v-1.3l2.4-3V6.8l-1-1.1zM12 15.2v5.6"/>',
    tag: '<path d="M12.6 3.5H19a1.5 1.5 0 0 1 1.5 1.5v6.4a1.5 1.5 0 0 1-.44 1.06l-7.9 7.9a1.5 1.5 0 0 1-2.12 0L3.6 15.9a1.5 1.5 0 0 1 0-2.12l7.9-7.9a1.5 1.5 0 0 1 1.1-.38z"/><circle cx="16.4" cy="7.6" r="1.2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    chevUp: '<path d="M6.5 14.5 12 9.5l5.5 5"/>',
    chevDown: '<path d="M6.5 9.5 12 14.5l5.5-5"/>',
    check: '<path d="M4.5 12.5 9.8 17.6 19.5 6.8"/>'
  };

  function icon(name, size, sw) {
    return '<svg viewBox="0 0 24 24" width="' + (size || 22) + '" height="' + (size || 22) + '" fill="none" stroke="currentColor" stroke-width="' + (sw || 1.7) + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + GLYPHS[name] + '</svg>';
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // 图钉：按显示名记录，桌面图标索引会因增删而变，名字才是稳定身份。
  function isPinned(it) { return state.pinned.indexOf(it.name) >= 0; }
  function togglePin(it) {
    hidePinHint();
    var i = state.pinned.indexOf(it.name);
    var was = i >= 0;
    if (was) state.pinned.splice(i, 1);
    else state.pinned.push(it.name);
    state.applied = false;
    state.appliedSig = '';
    barFlash = '';
    renderRules();
    syncStrip();
    paint();
    saveConfig();
    announce(was ? '已松开「' + it.name + '」，它重新参与整理。' : '已把「' + it.name + '」钉在原位，整理时会绕开它。');
  }

  function errText(err) {
    if (err == null) return '未知错误';
    if (typeof err === 'string') return err;
    return err.message || String(err);
  }

  var RULES = {
    sys: { name: '系统图标', cap: '此电脑、回收站、控制面板' },
    folder: { name: '文件夹', cap: '含指向文件夹的快捷方式' },
    app: { name: '软件快捷方式', cap: '浏览器、微信、办公套件…' },
    doc: { name: '文档', cap: 'Word、WPS、Excel、PDF' },
    media: { name: '图片与音频', cap: 'JPG、PNG、WAV…' },
    pack: { name: '压缩包与安装包', cap: 'ZIP、RAR、EXE、MSI' },
    other: { name: '其他 / 未匹配', short: '其他', cap: '没命中上面规则的图标', catchAll: true },
    note: { name: '文本与笔记', cap: 'TXT、MD · 可随时加入', opt: true },
    data: { name: '表格与数据', cap: 'CSV · 可随时加入', opt: true }
  };
  var RULE_GLYPH = { sys: 'monitor', folder: 'folder', app: 'apps', doc: 'doc', media: 'image', pack: 'archive', other: 'other', note: 'note', data: 'data' };
  // 自定义规则：用户填关键词或扩展名，命中任一即归入此组，优先级由它在 order 里的位置决定
  function customRule(rid) {
    if (!rid || rid.indexOf('c:') !== 0) return null;
    return state.customRules.filter(function (r) { return r.id === rid; })[0] || null;
  }
  function ruleMeta(rid) {
    var c = customRule(rid);
    if (!c) return RULES[rid];
    var cond = [];
    if (c.keywords && c.keywords.length) cond.push('名称含 ' + c.keywords.join(' / '));
    if (c.exts && c.exts.length) cond.push('.' + c.exts.join(' / .'));
    return { name: c.name, cap: cond.length ? cond.join('，或 ') : '还没设匹配条件', short: c.name, custom: true };
  }
  function ruleGlyph(rid) { return customRule(rid) ? 'tag' : (RULE_GLYPH[rid] || 'other'); }
  function ruleColor(rid) { return RULE_COLOR[rid] || (customRule(rid) ? RULE_COLOR.custom : null) || ''; }
  function matchCustom(c, it) {
    var name = (it.name || '').toLowerCase();
    var ext = (it.ext || '').toLowerCase();
    var i;
    for (i = 0; i < (c.keywords || []).length; i++) {
      var kw = String(c.keywords[i] || '').trim().toLowerCase();
      if (kw && name.indexOf(kw) >= 0) return true;
    }
    for (i = 0; i < (c.exts || []).length; i++) {
      var ex = String(c.exts[i] || '').trim().toLowerCase().replace(/^\./, '');
      if (ex && ext === ex) return true;
    }
    return false;
  }
  function matchRule(rid, it) {
    var c = customRule(rid);
    if (!c) return it.kind === rid;
    return matchCustom(c, it);
  }
  function splitTerms(text) {
    return String(text || '').split(/[,，、\s]+/).map(function (s) { return s.trim().replace(/^\./, '').toLowerCase(); })
      .filter(function (s) { return !!s; });
  }
  // 试算：一条规则会命中哪些图标（不改变任何状态，不依赖规则已创建）
  function hitTest(keywords, exts) {
    var probe = { keywords: keywords, exts: exts };
    return ITEMS.filter(function (it) { return matchCustom(probe, it); });
  }
  var KIND_GLYPH = { sys: 'monitor', folder: 'folder', app: 'apps', doc: 'doc', media: 'image', pack: 'archive', note: 'note', data: 'data', other: 'other' };

  // 规则分类色板：CSS 变量是唯一来源，色带 / 图例 / 左栏图标共用同一份，
  // 形成「颜色即分类」的视觉记忆。这里在 DOM 就绪后读取一次缓存。
  var RULE_KEYS = ['sys', 'folder', 'app', 'doc', 'media', 'pack', 'other', 'note', 'data', 'custom'];
  var RULE_COLOR = {};
  function loadRuleColors() {
    var cs = getComputedStyle(document.documentElement);
    RULE_KEYS.forEach(function (k) {
      var v = cs.getPropertyValue('--r-' + k).trim();
      if (v) RULE_COLOR[k] = v;
    });
  }
  loadRuleColors();
  // 主题切换后 CSS 变量会变：分类色缓存要跟着重读，再重绘左栏与预览（色带 / 图例同步换色）
  document.addEventListener('desksort:theme', function () {
    loadRuleColors();
    lastRuleColor = RULE_COLOR;
    renderRules();
    if (scan) paint();
  });

  var ADD_TPL = [
    { id: 'note', title: '文本与笔记', desc: '.txt / .md 的零散笔记' },
    { id: 'data', title: '表格与数据', desc: '.csv 表格文件' }
  ];
  var SCENE_NAME = { default: '默认', work: '工作', material: '素材' };

  var state = {
    scene: 'default',
    orders: {
      default: ['sys', 'folder', 'app', 'doc', 'media', 'pack', 'other'],
      work: ['folder', 'doc', 'app', 'pack', 'sys', 'media', 'other'],
      material: ['media', 'folder', 'pack', 'app', 'doc', 'sys', 'other']
    },
    sorts: {},
    gap: 'near',
    // 排列方向：horizontal = 每组一行横排、各组上下叠放（默认）；vertical = 每组一列竖排、各组左右并排
    direction: 'horizontal',
    // 排序位置：整块图标的水平锚点 left / center（默认）/ right，垂直方向始终居中
    position: 'center',
    showZones: true,
    // 固定图标的显示名集合：它们在原位不动，其余图标整理时绕开这些格子
    pinned: [],
    // 用户自建规则 [{id:'c:xxx', name, keywords:[], exts:[]}]
    customRules: [],
    fit: 'focus',
    view: 'after',
    expanded: null,
    applied: false,
    appliedSig: '',
    popOpen: false,
    aboutOpen: false,
    editingRule: null,
    canUndo: false,
    busy: true,
    busyLabel: '正在读取桌面…',
    applying: false
  };

  // P0-2 · 区分「读取 / 还原」与「正在落位」：只有落位阶段才显示进度线与对应文案
  function beginBusy(label, isApplying) {
    state.busy = true;
    state.busyLabel = label || '正在读取桌面…';
    state.applying = !!isApplying;
  }
  function endBusy() {
    state.busy = false;
    state.applying = false;
    state.busyLabel = '正在读取桌面…';
  }

  // ── 真实桌面数据 ────────────────────────────────────────────────
  var ITEMS = [];        // {id(=index), index, name, kind, ext, mtime, path, icon, x, y}
  var scan = null;       // 最近一次 scan_desktop 返回
  var beforePos = {};    // id -> {x, y} 整理前的位置（工作区相对像素）

  // ── DOM ────────────────────────────────────────────────────────
  var app = document.getElementById('app');
  var live = document.getElementById('live');
  var ruleList = document.getElementById('ruleList');
  var addBtn = document.getElementById('addBtn');
  var pop = document.getElementById('pop');
  var popReturn = null;
  var canvas = document.getElementById('canvas');
  var surface = document.getElementById('surface');
  var surfaceView = document.getElementById('surfaceView') || surface;
  var rulesPanel = document.querySelector('.rules-panel');
  var legendEl = document.getElementById('legend');
  var legendRows = document.getElementById('legendRows');
  var legendFocusId = null; // P2-7 · 图例区单一 Tab 停靠，方向键在组内移动
  var legendFoot = document.getElementById('legendFoot');
  var stampTime = document.getElementById('stampTime');
  var viewToggle = document.getElementById('viewToggle');
  var tglBefore = document.getElementById('tglBefore');
  var tglAfter = document.getElementById('tglAfter');
  var statsLeft = document.getElementById('statsLeft');
  var zoneSwitch = document.getElementById('zoneSwitch');
  var barNote = document.getElementById('barNote');
  var ctaBtn = document.getElementById('ctaBtn');
  var undoBtn = document.getElementById('undoBtn');
  var historyList = document.getElementById('historyList');
  var historyCount = document.getElementById('historyCount');
  var historyBox = document.getElementById('historyBox');
  var onboard = document.getElementById('onboard');
  var onboardClose = document.getElementById('onboardClose');
  var onboardThird = document.getElementById('onboardThird');

  var iconEls = new Map();
  var rovingId = null;
  var ARROW_DIR = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
  var blockEl = null;
  var bandsEl = null;
  var chipsEl = null;
  var drag = null;
  var lastW = -1;
  var lastH = -1;
  var barFlash = '';
  var stateTip = null;

  // 插画式状态提示：空桌面 / 网格放不下。纯装饰，pointer-events 由 CSS 关闭。
  var TIP_ART_EMPTY = '<svg class="tip-art" viewBox="0 0 76 64" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="8" y="10" width="60" height="44" rx="4"/>' +
    '<rect x="14" y="16" width="11" height="13" rx="2" stroke-dasharray="3 3"/>' +
    '<rect x="32" y="16" width="11" height="13" rx="2" stroke-dasharray="3 3"/>' +
    '<rect x="50" y="16" width="12" height="13" rx="2" stroke-dasharray="3 3"/>' +
    '<path d="M20 42h36M20 47h24"/>' +
    '<circle cx="38" cy="30" r="9" class="accent" stroke-width="1.4"/>' +
    '<path d="M38 26v8M34 30h8" class="accent" stroke-width="1.4"/>' +
    '</svg>';
  var TIP_ART_OVERFLOW = '<svg class="tip-art" viewBox="0 0 76 64" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="8" y="12" width="38" height="40" rx="3"/>' +
    '<rect x="13" y="17" width="8" height="8" rx="1.5"/><rect x="24" y="17" width="8" height="8" rx="1.5"/><rect x="35" y="17" width="7" height="8" rx="1.5"/>' +
    '<rect x="13" y="28" width="8" height="8" rx="1.5"/><rect x="24" y="28" width="8" height="8" rx="1.5"/><rect x="35" y="28" width="7" height="8" rx="1.5"/>' +
    '<rect x="13" y="39" width="8" height="8" rx="1.5"/><rect x="24" y="39" width="8" height="8" rx="1.5"/><rect x="35" y="39" width="7" height="8" rx="1.5"/>' +
    '<rect x="53" y="17" width="13" height="11" rx="2" class="accent" stroke-dasharray="3 2"/>' +
    '<path d="M59.5 32v7M56 36l3.5 3 3.5-3" class="accent"/>' +
    '</svg>';

  function ensureStateTip() {
    if (stateTip) return stateTip;
    stateTip = document.createElement('div');
    stateTip.className = 'state-tip';
    stateTip.innerHTML = '<div class="tip-inner"><span class="tip-art-slot"></span><span class="tip-title"></span><span class="tip-sub"></span></div>';
    canvas.appendChild(stateTip);
    return stateTip;
  }
  function showStateTip(kind, title, sub) {
    var t = ensureStateTip();
    t.className = 'state-tip is-on' + (kind === 'overflow' ? ' is-overflow' : '');
    t.querySelector('.tip-art-slot').innerHTML = kind === 'overflow' ? TIP_ART_OVERFLOW : TIP_ART_EMPTY;
    t.querySelector('.tip-title').textContent = title;
    t.querySelector('.tip-sub').textContent = sub;
  }
  function hideStateTip() { if (stateTip) stateTip.classList.remove('is-on'); }
  var lastLayout = null;
  var lastRuleColor = null;
  var applying = false;
  var metricsBusy = false;
  var WATCH_MSG = '检测到桌面图标大小、缩放或分辨率有变化，已按新的网格重新排好预览。';
  var PIN_HINT_KEY = 'desksort.pinHint';
  var ONBOARD_KEY = 'desksort.onboardDone';
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 忽略 */ } }

  function announce(msg) {
    live.textContent = '';
    window.setTimeout(function () { live.textContent = msg; }, 30);
  }

  // R2 · 三步上手：默认显示，用户关闭或完成首次整理后写盘不再出现；
  // 关于页提供「重新显示上手提示」入口，随时可以叫回来。
  function syncOnboard() {
    if (!onboard) return;
    onboard.hidden = lsGet(ONBOARD_KEY) === '1';
  }
  function dismissOnboard() {
    lsSet(ONBOARD_KEY, '1');
    syncOnboard();
  }
  window.__desksortOnboard = {
    reset: function () { try { localStorage.removeItem(ONBOARD_KEY); } catch (e) { /* 忽略 */ } syncOnboard(); }
  };

  function activeOrder() { return state.orders[state.scene]; }

  function stateSig() {
    var order = activeOrder();
    return order.map(function (id) {
      var c = sortCfg(id);
      return id + ':' + c.by + ':' + (c.sub === false ? '0' : '1') + ':' + ((c.sub === false ? [] : c.order) || []).join('.');
    }).join(',') + '|' + state.gap + '|' + state.direction + '|' + state.position;
  }

  function syncToggle() {
    var after = state.view === 'after';
    viewToggle.classList.toggle('before', !after);
    tglAfter.setAttribute('aria-pressed', after ? 'true' : 'false');
    tglBefore.setAttribute('aria-pressed', after ? 'false' : 'true');
  }

  function syncScenes() {
    document.querySelectorAll('.scene').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.scene === state.scene ? 'true' : 'false');
    });
  }

  function syncStrip() {
    if (!scan) {
      statsLeft.innerHTML = '<span>正在读取桌面…</span>';
      return;
    }
    var parts = ['共 ' + ITEMS.length + ' 个图标'];
    var pinCount = ITEMS.filter(isPinned).length;
    if (pinCount) parts.push(pinCount + ' 个已固定');
    parts.push(scan.autoArrange ? '自动排列开启' : '可自由摆放');
    if (scan.skipped > 0) parts.push(scan.skipped + ' 个在别的显示器上，未参与');
    statsLeft.innerHTML = icon('monitor', 12, 1.8) + '<span>' + esc(parts.join(' · ')) + '</span>' +
      '<button class="refresh" id="refreshBtn" type="button"' + (state.busy ? ' disabled' : '') + '>重新扫描</button>';
    var rb = document.getElementById('refreshBtn');
    if (rb) rb.addEventListener('click', doRefresh);
    zoneSwitch.setAttribute('aria-checked', state.showZones ? 'true' : 'false');
    document.querySelectorAll('.spacing button').forEach(function (b) {
      if (b.dataset.gap) b.setAttribute('aria-pressed', b.dataset.gap === state.gap ? 'true' : 'false');
      if (b.dataset.fit) b.setAttribute('aria-pressed', b.dataset.fit === state.fit ? 'true' : 'false');
      if (b.dataset.dir) b.setAttribute('aria-pressed', b.dataset.dir === state.direction ? 'true' : 'false');
      if (b.dataset.pos) b.setAttribute('aria-pressed', b.dataset.pos === state.position ? 'true' : 'false');
    });
    // 组间距的单位随方向变：横排是空行，竖排是空列
    var nearBtn = document.querySelector('.spacing button[data-gap="near"]');
    var looseBtn = document.querySelector('.spacing button[data-gap="loose"]');
    var verticalDir = state.direction === 'vertical';
    if (nearBtn) nearBtn.title = verticalDir ? '相邻规则组之间不留空列' : '相邻规则组之间不留空行';
    if (looseBtn) looseBtn.title = verticalDir ? '相邻规则组之间空出一列' : '相邻规则组之间空出一行';
    // R4 · 视图取舍说明随尺度切换：全览一眼看全，放大标签更大
    var fitDesc = document.getElementById('fitDesc');
    if (fitDesc) fitDesc.textContent = state.fit === 'fill'
      ? '放大：标签更大好认，可上下滚动'
      : '全览：整块桌面一眼看全，小标签悬停看全名';
    canvas.classList.toggle('no-zones', !state.showZones);
    canvas.classList.toggle('fit-fill', state.fit === 'fill' && state.view === 'after');
  }

  // ── 组内细分：同一规则里再按格式/形态分小段 ────────────────────────
  // 每个小段的键就是扩展名（无扩展名的实体文件夹用空串，lnk 是快捷方式）。
  // 默认先后可被用户在规则设置里上下调整；没列到的格式按内置优先级补在后面。
  var SUB_DEFAULT_ORDER = {
    sys: ['lnk', ''],
    folder: ['lnk', ''],
    app: ['lnk', 'url', 'exe', 'msi', 'bat', 'cmd'],
    // 文档默认顺序：PDF/OFD 版式 → Word 与 WPS 文字 → Excel 与 WPS 表格 → PPT 与 WPS 演示 → 文本/快捷方式
    doc: ['pdf', 'ofd', 'docx', 'doc', 'docm', 'dot', 'dotx', 'dotm', 'wps', 'wpt',
      'xlsx', 'xls', 'xlsm', 'xlsb', 'xlt', 'xltx', 'xltm', 'et', 'ett',
      'pptx', 'ppt', 'pptm', 'pps', 'ppsx', 'ppsm', 'pot', 'potx', 'potm', 'dps', 'dpt',
      'rtf', 'odt', 'ods', 'odp', 'epub', 'txt', 'md', 'lnk'],
    media: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'wav', 'mp3', 'flac', 'm4a', 'mp4', 'lnk'],
    pack: ['zip', 'rar', '7z', 'tar', 'gz', 'exe', 'msi', 'lnk'],
    other: [],
    note: ['txt', 'md', 'lnk'],
    data: ['csv', 'xlsx', 'xls', 'json', 'lnk']
  };

  function subKey(it) { return (it.ext || '').toLowerCase(); }

  // 把细分格式键翻译成人话：优先按「形态」（快捷方式 / 文件夹），再按常见格式中文名，
  // 最后才退回大写扩展名。这样细分排序列表里不再是冷冰冰的 PDF、XLSX、LNK。
  var SUB_LABEL_ZH = {
    pdf: 'PDF 文档', ofd: 'OFD 版式文档',
    doc: 'Word 文档', docx: 'Word 文档', docm: 'Word 文档（含宏）',
    dot: 'Word 模板', dotx: 'Word 模板', dotm: 'Word 模板（含宏）',
    wps: 'WPS 文字', wpt: 'WPS 文字模板',
    xls: 'Excel 表格', xlsx: 'Excel 表格', xlsm: 'Excel 表格（含宏）', xlsb: 'Excel 二进制工作簿',
    xlt: 'Excel 模板', xltx: 'Excel 模板', xltm: 'Excel 模板（含宏）',
    et: 'WPS 表格', ett: 'WPS 表格模板',
    ppt: 'PPT 演示', pptx: 'PPT 演示', pptm: 'PPT 演示（含宏）',
    pps: 'PPT 放映', ppsx: 'PPT 放映', ppsm: 'PPT 放映（含宏）',
    pot: 'PPT 模板', potx: 'PPT 模板', potm: 'PPT 模板（含宏）',
    dps: 'WPS 演示', dpt: 'WPS 演示模板',
    rtf: 'RTF 文档', odt: 'ODT 文字文档', ods: 'ODS 表格文档', odp: 'ODP 演示文档', epub: 'EPUB 电子书',
    csv: 'CSV 表格', json: 'JSON 数据', txt: '文本文档', md: 'Markdown 笔记',
    jpg: 'JPG 图片', jpeg: 'JPG 图片', png: 'PNG 图片', gif: 'GIF 图片',
    webp: 'WebP 图片', bmp: 'BMP 图片', svg: 'SVG 图片',
    wav: 'WAV 音频', mp3: 'MP3 音频', flac: 'FLAC 音频', m4a: 'M4A 音频',
    mp4: 'MP4 视频', mkv: 'MKV 视频', mov: 'MOV 视频',
    zip: 'ZIP 压缩包', rar: 'RAR 压缩包', '7z': '7z 压缩包',
    exe: 'EXE 程序', msi: 'MSI 安装包', bat: 'BAT 脚本', cmd: 'CMD 脚本'
  };
  function subLabel(rid, key) {
    if (key === 'lnk') return rid === 'folder' ? '文件夹快捷方式' : '快捷方式';
    if (key === 'url') return '网址快捷方式';
    if (key === '') return rid === 'folder' ? '实体文件夹' : (rid === 'sys' ? '系统项' : '无扩展名');
    if (SUB_LABEL_ZH[key]) return SUB_LABEL_ZH[key];
    return key.toUpperCase();
  }

  // 细分排序列表的可读小标题：把当前分段顺序念成人话，
  // 例如「文件夹优先：文件夹快捷方式 → 实体文件夹」。
  function subHeadline(rid, buckets) {
    if (!buckets.length) return '';
    var chain = buckets.map(function (b) { return subLabel(rid, b.key); }).join(' → ');
    var lead = { folder: '文件夹优先', app: '启动快捷方式优先', sys: '系统项优先' }[rid];
    return (lead ? lead + '：' : '先后顺序：') + chain;
  }

  function sortCfg(rid) {
    var c = state.sorts[rid];
    if (!c || typeof c !== 'object') {
      c = { by: c === 'time' ? 'time' : 'name', sub: true, order: [] };
      state.sorts[rid] = c;
    }
    if (!Array.isArray(c.order)) c.order = [];
    return c;
  }

  // 按「用户已排的顺序 → 内置默认顺序 → 剩余字母序」给出当前这组实际存在的细分段
  // v0.2.2 文档细分补入 WPS 家族与 OFD 并重排默认顺序：老版本会自动把当时桌面上存在的格式
  // 写进 sorts.doc.order（旧默认顺序的子序列 + 字母序尾巴），这类「非手动」顺序按新默认重算，
  // 免得 WPS 文件被永久排在快捷方式后面；用户真正拖过的顺序原样保留。
  var LEGACY_DOC_SUB_ORDER = ['pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'wps', 'txt', 'md', 'lnk'];
  function isLegacyAutoDocOrder(order) {
    if (!Array.isArray(order) || !order.length) return true;
    var last = -1, cut = 0;
    for (var i = 0; i < order.length; i++) {
      var at = LEGACY_DOC_SUB_ORDER.indexOf(order[i]);
      if (at < 0) break;
      if (at <= last) return false;
      last = at;
      cut = i + 1;
    }
    for (var j = cut; j < order.length; j++) {
      if (LEGACY_DOC_SUB_ORDER.indexOf(order[j]) >= 0) return false;
      if (j > cut && order[j] < order[j - 1]) return false;
    }
    return true;
  }

  function orderedBuckets(rid, items) {
    var cfg = sortCfg(rid);
    var counts = {};
    items.forEach(function (it) {
      var k = subKey(it);
      counts[k] = (counts[k] || 0) + 1;
    });
    var present = Object.keys(counts);
    // 桌面还没读回来（首次 renderRules 早于 scan_desktop）时不要动已保存的顺序，
    // 否则重启后 sorts.*.order 会在看到图标之前被清成空数组，手动调过的细分顺序就丢了。
    if (!present.length) return [];
    var stored = cfg.order || [];
    if (rid === 'doc' && isLegacyAutoDocOrder(stored)) stored = [];
    var out = [];
    stored.forEach(function (k) { if (counts[k] && out.indexOf(k) < 0) out.push(k); });
    (SUB_DEFAULT_ORDER[rid] || []).forEach(function (k) { if (counts[k] && out.indexOf(k) < 0) out.push(k); });
    present.sort().forEach(function (k) { if (out.indexOf(k) < 0) out.push(k); });
    cfg.order = out.slice();
    return out.map(function (k) { return { key: k, label: subLabel(rid, k), count: counts[k] }; });
  }

  // ── 分组 ────────────────────────────────────────────────────────
  function computeGroups() {
    var order = activeOrder();
    var groups = {};
    order.forEach(function (id) { groups[id] = []; });
    var ruleOf = new Map();
    ITEMS.forEach(function (it) {
      // 固定图标不进入任何规则分组：既不占布局格子，也不参与整理
      if (isPinned(it)) return;
      var target = null;
      for (var i = 0; i < order.length; i++) {
        var rid = order[i];
        if (rid === 'other') continue;
        if (matchRule(rid, it)) { target = rid; break; }
      }
      if (!target) target = order.indexOf('other') >= 0 ? 'other' : order[order.length - 1];
      if (!groups[target]) groups[target] = [];
      groups[target].push(it);
      ruleOf.set(it.id, target);
    });
    order.forEach(function (rid) {
      var cfg = sortCfg(rid);
      var arr = groups[rid] || [];
      var cmp = function (a, b) {
        return cfg.by === 'time' ? (b.mtime - a.mtime) : a.name.localeCompare(b.name, 'zh-Hans-CN');
      };
      if (arr.length > 1 && cfg.sub !== false) {
        var buckets = orderedBuckets(rid, arr);
        if (buckets.length > 1) {
          var merged = [];
          buckets.forEach(function (b) {
            var part = arr.filter(function (it) { return subKey(it) === b.key; });
            part.sort(cmp);
            merged = merged.concat(part);
          });
          groups[rid] = merged;
          return;
        }
      }
      arr.sort(cmp);
    });
    return { groups: groups, ruleOf: ruleOf };
  }

  // ── 布局：横排（默认）/ 竖排 两套几何，整块按排序位置水平锚定、垂直居中 ──
  // 横排（horizontal）：每个非空规则组占一组连续的行，组内行优先（从左到右填满块宽 W 再向下折行）；
  //   各组按规则顺序从上到下叠放，留白模式组间空 1 行、紧凑 0 行；
  //   块宽 W = max(min(n_g, C))，组行数 k_g = ceil(n_g / W)，块高 H = Σk_g + 组间空行数。
  // 竖排（vertical）：每个非空规则组占一组连续的列，组内列优先（从上往下填满块高 H 再向右折列）；
  //   各组按规则顺序从左到右并排，留白模式组间空 1 列、紧凑 0 列；
  //   块高 H = max(min(n_g, R))，组列数 k_g = ceil(n_g / H)，块宽 W = Σk_g + 组间空列数。
  // 排序位置（state.position）：左侧 c0 = 0、居中 c0 = floor((C - W) / 2)、右侧 c0 = C - W；
  //   垂直始终 r0 = floor((R - H) / 2)，所有组对齐到同一起点（c0 / r0）。
  // 固定图标占住的格子不参与整理：先试所选锚点起点；被挡住时，左侧从最左列起、右侧从最右列起
  //   按列距优先再按垂直偏心距离避让，居中仍按离中心由近到远搜索；
  // 块超出网格（留白先收回间距重算一次）或找不到可用起点时标记溢出，沿用「提示并禁用整理」的机制，不裁剪半个组。
  function computeLayout() {
    var g = computeGroups();
    var grid = scan.grid;
    var C = Math.max(1, grid.cols);
    var R = Math.max(1, grid.rows);
    var order = activeOrder();
    var vertical = state.direction === 'vertical';
    var position = (state.position === 'left' || state.position === 'right') ? state.position : 'center';

    // 固定图标占住的格子不参与整理：按实际像素矩形判重叠，
    // 既不会把别的图标排到固定图标身上，也兼容没对齐网格的自由摆放。
    var pinnedRects = ITEMS.filter(isPinned).map(function (it) {
      return { x: it.x, y: it.y, w: grid.cw, h: grid.ch };
    });
    function cellBlocked(c, r) {
      if (!pinnedRects.length) return false;
      var x = grid.ox + c * grid.cw, y = grid.oy + r * grid.ch;
      for (var i = 0; i < pinnedRects.length; i++) {
        var p = pinnedRects[i];
        if (x < p.x + p.w && x + grid.cw > p.x && y < p.y + p.h && y + grid.ch > p.y) return true;
      }
      return false;
    }
    function blockFree(c0, r0, W, H) {
      for (var dc = 0; dc < W; dc++) {
        for (var dr = 0; dr < H; dr++) {
          if (cellBlocked(c0 + dc, r0 + dr)) return false;
        }
      }
      return true;
    }

    // 非空分组按规则顺序排列；空组不占行/列，也不计入组间距
    var groupList = [];
    order.forEach(function (rid, gi) {
      var arr = g.groups[rid] || [];
      if (arr.length) groupList.push({ rid: rid, gi: gi, items: arr });
    });

    var gapSize = state.gap === 'loose' ? 1 : 0;
    var gapRows = 0, gapCells = 0;
    var W = 0, H = 0;

    if (vertical) {
      // 块高 H = max(min(n_g, R))；所有组共享同一块高，列数 k_g = ceil(n_g / H)
      groupList.forEach(function (gr) {
        H = Math.max(H, Math.min(gr.items.length, R));
      });
      var measureCols = function (gc) {
        var total = 0;
        groupList.forEach(function (gr, idx) {
          gr.k = H > 0 ? Math.ceil(gr.items.length / H) : 0;
          total += gr.k;
          if (idx > 0) total += gc;
        });
        return total;
      };
      // 留白模式先按 1 列间距算；块宽超出网格列数时自动收回间距重算一次
      gapCells = gapSize;
      W = groupList.length ? measureCols(gapCells) : 0;
      if (W > C && gapCells > 0) {
        gapCells = 0;
        W = measureCols(gapCells);
      }
    } else {
      // 块宽 W = max(min(n_g, C))；所有组共享同一块宽，行数 k_g = ceil(n_g / W)
      groupList.forEach(function (gr) {
        W = Math.max(W, Math.min(gr.items.length, C));
      });
      var measureRows = function (gr) {
        var total = 0;
        groupList.forEach(function (grp, idx) {
          grp.k = W > 0 ? Math.ceil(grp.items.length / W) : 0;
          total += grp.k;
          if (idx > 0) total += gr;
        });
        return total;
      };
      // 留白模式先按 1 行间距算；块高超出网格行数时自动收回间距重算一次
      gapRows = gapSize;
      H = groupList.length ? measureRows(gapRows) : 0;
      if (H > R && gapRows > 0) {
        gapRows = 0;
        H = measureRows(gapRows);
      }
    }

    var overflow = vertical ? W > C : H > R;
    var c0 = 0, r0 = 0;
    if (!overflow && groupList.length) {
      var centerC = Math.floor((C - W) / 2);
      var centerR = Math.floor((R - H) / 2);
      // 水平锚点：左贴工作区左边、右贴右边、居中取剩余空间一半（默认）。
      // 注意：W / H 已按方向确定，竖排留白改变 W 后锚点需基于最新 W 计算。
      var anchorC = position === 'left' ? 0 : (position === 'right' ? C - W : centerC);
      if (blockFree(anchorC, centerR, W, H)) {
        c0 = anchorC;
        r0 = centerR;
      } else {
        // 固定图标挡住了所选锚点：枚举网格内所有合法起点。
        // 左 / 右锚点先按离所选侧边的列距（越靠锚点列越优先），再按离垂直中心的距离；
        // 居中保持离中心（列、行）由近到远。距离相同再按行、列稳定排序，保证每次结果一致。
        var candidates = [];
        for (var cc = 0; cc <= C - W; cc++) {
          for (var rr = 0; rr <= R - H; rr++) {
            if (position === 'center') {
              var ddc = cc - centerC, ddr = rr - centerR;
              candidates.push({ c: cc, r: rr, d: ddc * ddc + ddr * ddr, dr: 0 });
            } else {
              var colDist = position === 'left' ? cc : (C - W) - cc;
              candidates.push({ c: cc, r: rr, d: colDist, dr: Math.abs(rr - centerR) });
            }
          }
        }
        candidates.sort(function (a, b) {
          if (position === 'center') return a.d - b.d || a.r - b.r || a.c - b.c;
          return a.d - b.d || a.dr - b.dr || a.r - b.r || a.c - b.c;
        });
        var found = null;
        for (var ci = 0; ci < candidates.length; ci++) {
          var cand = candidates[ci];
          if (blockFree(cand.c, cand.r, W, H)) { found = cand; break; }
        }
        if (found) { c0 = found.c; r0 = found.r; }
        else overflow = true;
      }
    }

    var pos = new Map();
    var first = new Map();
    var alt = {};
    var segments = [];
    var count = 0;

    if (!overflow && groupList.length && vertical) {
      var colCursor = c0;
      groupList.forEach(function (gr) {
        var rid = gr.rid;
        var arr = gr.items;
        for (var j = 0; j < gr.k; j++) {
          var c = colCursor + j;
          var slice = arr.slice(j * H, Math.min((j + 1) * H, arr.length));
          // 组内每一列各出一段色带：从块顶行 r0 开始，到该列真正用到的行结束
          segments.push({ rule: rid, c: c, r0: r0, r1: r0 + slice.length - 1 });
          for (var si = 0; si < slice.length; si++) {
            var it = slice[si];
            var r = r0 + si;
            pos.set(it.id, {
              x: grid.ox + c * grid.cw,
              y: grid.oy + r * grid.ch,
              rule: rid, c: c, r: r
            });
            count++;
          }
        }
        if (!first.has(rid)) first.set(rid, { c: colCursor, r: r0, gi: gr.gi });
        alt[rid] = (gr.gi % 2) === 1;
        colCursor += gr.k + gapCells;
      });
    } else if (!overflow && groupList.length) {
      var rowCursor = r0;
      groupList.forEach(function (gr) {
        var rid = gr.rid;
        var arr = gr.items;
        for (var j = 0; j < gr.k; j++) {
          var r = rowCursor + j;
          var slice = arr.slice(j * W, Math.min((j + 1) * W, arr.length));
          // 组内每一行各出一段色带：从块左列 c0 起，宽度为该行实际图标数
          segments.push({ rule: rid, r: r, c0: c0, c1: c0 + slice.length - 1 });
          for (var si = 0; si < slice.length; si++) {
            var it = slice[si];
            var c = c0 + si;
            pos.set(it.id, {
              x: grid.ox + c * grid.cw,
              y: grid.oy + r * grid.ch,
              rule: rid, c: c, r: r
            });
            count++;
          }
        }
        if (!first.has(rid)) first.set(rid, { c: c0, r: rowCursor, gi: gr.gi });
        alt[rid] = (gr.gi % 2) === 1;
        rowCursor += gr.k + gapRows;
      });
    }

    return {
      pos: pos, groups: g.groups, ruleOf: g.ruleOf, segments: segments,
      first: first, alt: alt, order: order,
      direction: vertical ? 'vertical' : 'horizontal',
      position: position,
      // cols / rows 是整块外接矩形的列数 × 行数；c0/r0 是块左上角格，c1/r1 是块右下角格（含）
      cols: W, rows: H,
      c0: c0, r0: r0,
      c1: W > 0 ? c0 + W - 1 : c0,
      r1: H > 0 ? r0 + H - 1 : r0,
      overflow: overflow, count: count,
      gridCols: C, gridRows: R, gapRows: gapRows, gapCells: gapCells
    };
  }

  // 自检钩子：无头浏览器回归脚本读取当前布局（只读，不改变任何状态）
  window.__desksortLayout = computeLayout;

  // 聚焦预览要覆盖的范围：参与整理后的图标块（真实起止行列 c0/r0 到 c1/r1）+ 固定图标所在格子
  function focusBox(L) {
    var grid = scan.grid;
    var C = Math.max(1, grid.cols);
    var R = Math.max(1, grid.rows);
    var minC = null, minR = null, maxC = null, maxR = null;
    function include(c, r) {
      if (minC === null || c < minC) minC = c;
      if (maxC === null || c > maxC) maxC = c;
      if (minR === null || r < minR) minR = r;
      if (maxR === null || r > maxR) maxR = r;
    }
    if (!L.overflow && L.cols > 0 && L.rows > 0) {
      include(L.c0, L.r0);
      include(L.c0 + L.cols - 1, L.r0 + L.rows - 1);
      // 排序位置选左侧 / 右侧时保留整张网格的水平范围，让预览能直接看出整块靠哪边；
      // 默认居中沿用原有聚焦裁剪，不改变既有预览尺度。
      if (L.position === 'left' || L.position === 'right') {
        minC = 0;
        maxC = C - 1;
      }
    }
    ITEMS.filter(isPinned).forEach(function (it) {
      var c = Math.floor((it.x - grid.ox) / grid.cw);
      var r = Math.floor((it.y - grid.oy) / grid.ch);
      // 自由摆放的固定图标若略出网格，也夹回网格范围，避免聚焦框无限扩张
      c = Math.max(0, Math.min(C - 1, c));
      r = Math.max(0, Math.min(R - 1, r));
      include(c, r);
    });
    if (minC === null) {
      // 没有可排的块（空桌面或溢出）：溢出时铺满整张网格，空桌面按 1×1
      if (L.overflow && ITEMS.length) { minC = 0; maxC = C - 1; minR = 0; maxR = R - 1; }
      else { minC = 0; maxC = 0; minR = 0; maxR = 0; }
    }
    var cols = maxC - minC + 1;
    var rows = maxR - minR + 1;
    return {
      minC: minC, minR: minR, cols: cols, rows: rows,
      w: cols * grid.cw, h: rows * grid.ch
    };
  }

  // 全览下标签过小时的全名气泡（悬停 / 聚焦图标显示）
  var iconTip = null;
  function ensureIconTip() {
    if (iconTip) return iconTip;
    iconTip = document.createElement('div');
    iconTip.className = 'icon-tip';
    iconTip.setAttribute('role', 'tooltip');
    document.body.appendChild(iconTip);
    return iconTip;
  }
  function showIconTip(el) {
    if (!scan || state.view !== 'after' || !canvas.classList.contains('hide-labels') || drag) return;
    var label = el.querySelector('.icon-label');
    if (!label) return;
    var tip = ensureIconTip();
    tip.textContent = label.textContent;
    tip.classList.add('is-on');
    var r = el.getBoundingClientRect();
    var tw = tip.offsetWidth || 60;
    var left = r.left + r.width / 2;
    var minLeft = 12 + tw / 2;
    var maxLeft = Math.max(minLeft, window.innerWidth - 12 - tw / 2);
    tip.style.left = Math.max(minLeft, Math.min(maxLeft, left)).toFixed(1) + 'px';
    tip.style.top = Math.max(44, r.top - 6).toFixed(1) + 'px';
  }
  function hideIconTip() { if (iconTip) iconTip.classList.remove('is-on'); }

  // 图钉一次性轻提示（U5）：首次进入整理后视图时，在第一个未固定图标旁点出它
  var pinHintEl = null, pinHintTimer = 0, pinHintIcon = null;
  function hidePinHint() {
    if (pinHintTimer) { window.clearTimeout(pinHintTimer); pinHintTimer = 0; }
    if (pinHintIcon) { pinHintIcon.classList.remove('is-pin-hint'); pinHintIcon = null; }
    if (pinHintEl) { pinHintEl.remove(); pinHintEl = null; }
  }
  function maybePinHint() {
    if (pinHintEl || !scan || state.busy || state.view !== 'after' || state.applied) return;
    if (!ITEMS.length || !iconEls.size) return;
    if (lastLayout && lastLayout.overflow) return;
    if (lsGet(PIN_HINT_KEY) === '1') return;
    var target = null;
    for (var i = 0; i < ITEMS.length; i++) {
      if (!isPinned(ITEMS[i])) { target = iconEls.get(ITEMS[i].id) || null; break; }
    }
    if (!target) return;
    var r = target.getBoundingClientRect();
    var host = canvas.getBoundingClientRect();
    if (!r.width || r.right < host.left || r.left > host.right || r.bottom < host.top || r.top > host.bottom) return;
    lsSet(PIN_HINT_KEY, '1');
    target.classList.add('is-pin-hint');
    pinHintIcon = target;
    pinHintEl = document.createElement('div');
    pinHintEl.className = 'pin-hint is-on';
    pinHintEl.setAttribute('aria-hidden', 'true');
    pinHintEl.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + GLYPHS.pin + '</svg><span>点右上角图钉，把它留在原位</span>';
    canvas.appendChild(pinHintEl);
    var hw = pinHintEl.offsetWidth || 190;
    var left = r.right - host.left + 8;
    if (left + hw > host.width - 8) left = Math.max(8, r.left - host.left - hw - 8);
    var top = r.top - host.top + 2;
    if (top + 30 > host.height - 8) top = Math.max(8, host.height - 36);
    pinHintEl.style.left = left.toFixed(1) + 'px';
    pinHintEl.style.top = top.toFixed(1) + 'px';
    pinHintTimer = window.setTimeout(hidePinHint, 8000);
  }

  // ── 预览渲染（真实像素坐标 × 缩放）───────────────────────────────
  // 画布 = 主屏工作区的一部分等比缩放。图标按当前方向（横排：每组一行、各组上下叠放；
  // 竖排：每组一列、各组左右并排）和排序位置（左 / 居中 / 右）排成一块；
  // 全部图标共用一块圆角面板，面板内部用交替的浅色带和细线标出规则的先后。
  function paint() {
    clearFocus();
    hideIconTip();
    hidePinHint();
    if (!scan) return;
    var L = computeLayout();
    lastLayout = L;
    // 用内层滚动区 .surface-view 的尺寸作基准：聚焦模式下 canvas 会收缩居中，若用 canvas.clientWidth
    // 会造成"画布越窄→缩放越小→画布更窄"的反馈震荡。高度也取可视区，尺度才能封顶在预览框里。
    var viewClientW = surfaceView && surfaceView.clientWidth ? surfaceView.clientWidth : 840;
    var viewClientH = surfaceView && surfaceView.clientHeight ? surfaceView.clientHeight : 640;
    var surfW = viewClientW - 32;
    var availH = Math.max(160, viewClientH - 32);
    var W = surfW;
    var P = 8;
    var before = state.view === 'before';

    // 两种视图：
    //  整理前 = 真实桌面比例（整块工作区等比缩放），保留"桌面到底什么样"的空间感；
    //  整理后 = 聚焦视图，只把图标实际占用的块放大到画布，消除 85% 的空白。
    // 两种模式都只改 scale 与原点的映射，图标/色带/标签统一走 X()/Y()，所见即所得不变。
    lastRuleColor = RULE_COLOR;

    var scale, viewW, viewH, baseX, baseY, focusW;
    if (before) {
      viewW = scan.work.w;
      viewH = scan.work.h;
      scale = (W - 2 * P) / viewW;
      baseX = 0;
      baseY = 0;
      canvas.style.width = '100%';
    } else {
      // 聚焦范围要同时容下参与整理的图标块（真实起止行列）与钉在原位的图标，否则固定图标会被裁在画布外。
      var fb = focusBox(L);
      viewW = fb.w;
      viewH = fb.h;
      // R4 · 两种尺度都封顶在预览框内：
      //   全览 = 整块等比缩进可视区（宽高都放下，不滚动）；
      //   放大 = 放大到标签 12px 好认为止（画布封顶在可视区 1.75 倍），
      //          不再「铺满宽度」把整块拉成超出预览框的巨幅长卷。
      var scaleFit = Math.min((W - 2 * P - 8) / viewW, (availH - 2 * P) / viewH);
      if (state.fit === 'fill') {
        var labelScale = 12 / (0.24 * scan.grid.cw);
        var zoomCap = (availH * 1.75 - 2 * P) / viewH;
        scale = Math.min((W - 2 * P - 8) / viewW, Math.max(scaleFit, Math.min(labelScale, zoomCap)));
      } else {
        scale = scaleFit;
      }
      if (!(scale > 0.05)) scale = 0.05;
      focusW = viewW * scale + 2 * P;
      canvas.style.width = Math.ceil(focusW) + 'px';
      // 图标块已按 c0/r0 落位，聚焦原点跟随聚焦框左上角格，块与固定图标保持真实相对位置
      baseX = scan.grid.ox + fb.minC * scan.grid.cw;
      baseY = scan.grid.oy + fb.minR * scan.grid.ch;
    }
    var cwPx = scan.grid.cw * scale;
    var chPx = scan.grid.ch * scale;
    var clamp = function (lo, hi, v) { return Math.max(lo, Math.min(hi, v)); };

    // 读下限：图标标签自然尺寸不足 9.8px 时不再硬缩，隐藏文字（悬停看全名气泡）；
    // 分组标签最小 10px，自然尺寸不足 10px 时不再缩字，只留一枚分类色点。
    var iconNatural = cwPx * 0.24;
    var iconFs = clamp(9.5, 12, iconNatural);
    var hideLabels = !before && iconNatural < 9.8 - 0.005;
    var zoneNatural = cwPx * 0.22;
    var zoneDotOnly = zoneNatural < 10 - 0.005;
    var zoneFs = 10;
    var chipH = zoneFs + 3.5;
    var iconLh = iconFs * 1.2;
    var igap = 2;
    var topPad = chipH + 2;                      // 单元格顶部留给分组标签的细带
    var tile = clamp(10, 28, chPx - topPad - igap - iconLh - 1);
    var tileR = clamp(4, 9, tile * 0.28);
    var zdot = clamp(3, 4.5, zoneFs * 0.42);

    var X = function (x) { return P + (x - baseX) * scale; };
    var Y = function (y) { return P + (y - baseY) * scale; };

    canvas.style.height = Math.round(viewH * scale + 2 * P) + 'px';
    canvas.style.setProperty('--cw', cwPx.toFixed(2) + 'px');
    canvas.style.setProperty('--tile', tile.toFixed(2) + 'px');
    canvas.style.setProperty('--tile-r', tileR.toFixed(2) + 'px');
    canvas.style.setProperty('--ifs', iconFs.toFixed(2) + 'px');
    canvas.style.setProperty('--zfs', zoneFs.toFixed(2) + 'px');
    canvas.style.setProperty('--zdot', zdot.toFixed(2) + 'px');
    canvas.style.setProperty('--chip-h', chipH.toFixed(2) + 'px');
    canvas.classList.toggle('hide-labels', hideLabels);

    var hasItems = ITEMS.length > 0;

    // 整块面板：刚好包住整块外接矩形（c0/r0 到 c1/r1），不再是「从网格原点起」
    var hasBlock = hasItems && !L.overflow && L.cols > 0 && L.rows > 0;
    var blockX0 = scan.grid.ox + L.c0 * scan.grid.cw;
    var blockY0 = scan.grid.oy + L.r0 * scan.grid.ch;
    if (blockEl) {
      blockEl.style.display = hasBlock ? '' : 'none';
      if (hasBlock) {
        var blockW = L.cols * cwPx;
        var blockH = L.rows * chPx;
        blockEl.style.width = (blockW + 2).toFixed(2) + 'px';
        blockEl.style.height = (blockH + 2).toFixed(2) + 'px';
        blockEl.style.transform = 'translate3d(' + (X(blockX0) - 1).toFixed(2) + 'px,' + (Y(blockY0) - 1).toFixed(2) + 'px,0)';
      }
    }

    if (bandsEl) {
      bandsEl.innerHTML = '';
      chipsEl.innerHTML = '';
      if (!before && hasItems) {
        var verticalSeg = L.direction === 'vertical';
        L.segments.forEach(function (seg) {
          var b = document.createElement('div');
          b.dataset.rule = seg.rule;
          b.style.setProperty('--rc', ruleColor(seg.rule));
          if (verticalSeg) {
            var relC = seg.c - L.c0;
            b.className = 'band' + (L.alt[seg.rule] ? ' alt' : '');
            b.style.left = (relC * cwPx).toFixed(2) + 'px';
            b.style.top = ((seg.r0 - L.r0) * chPx).toFixed(2) + 'px';
            b.style.width = cwPx.toFixed(2) + 'px';
            b.style.height = ((seg.r1 - seg.r0 + 1) * chPx).toFixed(2) + 'px';
          } else {
            var relR = seg.r - L.r0;
            b.className = 'band' + (L.alt[seg.rule] ? ' alt' : '') + (relR > 0 ? ' sep' : '');
            b.style.left = ((seg.c0 - L.c0) * cwPx).toFixed(2) + 'px';
            b.style.top = (relR * chPx).toFixed(2) + 'px';
            b.style.width = ((seg.c1 - seg.c0 + 1) * cwPx).toFixed(2) + 'px';
            b.style.height = chPx.toFixed(2) + 'px';
          }
          b.addEventListener('mouseenter', function () { if (state.view === 'after' && !drag) focusRule(seg.rule); });
          b.addEventListener('mouseleave', function () { if (!drag) clearFocus(); });
          bandsEl.appendChild(b);
        });

        var chips = [];
        L.order.forEach(function (rid) {
          var f = L.first.get(rid);
          if (!f) return;
          var el = document.createElement('div');
          el.className = 'zone-chip' + (zoneDotOnly ? ' is-dot' : '');
          el.dataset.rule = rid;
          el.style.setProperty('--rc', ruleColor(rid));
          var em = ruleMeta(rid);
          var chipLabel = em.short || em.name;
          if (zoneDotOnly) el.title = chipLabel;
          el.innerHTML = '<i></i>' + (zoneDotOnly ? '' : '<span>' + esc(chipLabel) + '</span>');
          var left = (f.c - L.c0) * cwPx + 2.5;
          el.style.left = left.toFixed(2) + 'px';
          el.style.top = ((f.r - L.r0) * chPx + 1.2).toFixed(2) + 'px';
          var chipRight = (before ? W : (focusW || W)) - 2 - (X(blockX0) + left);
          el.style.maxWidth = Math.max(18, chipRight).toFixed(2) + 'px';
          el.addEventListener('mouseenter', function () { if (state.view === 'after' && !drag) focusRule(rid); });
          el.addEventListener('mouseleave', function () { if (!drag) clearFocus(); });
          chipsEl.appendChild(el);
          chips.push({ el: el, c: f.c, r: f.r, left: left });
        });
        // 同一行右边还有别的分组标签时，别让名字压过去
        chips.forEach(function (a) {
          chips.forEach(function (b) {
            if (b === a || b.r !== a.r || b.left <= a.left) return;
            a.el.style.maxWidth = Math.min(parseFloat(a.el.style.maxWidth), b.left - a.left - 2).toFixed(2) + 'px';
          });
        });
      }
    }

    ITEMS.forEach(function (it) {
      var el = iconEls.get(it.id);
      if (!el) return;
      var pinned = isPinned(it);
      el.classList.toggle('is-pinned', pinned);
      el.setAttribute('aria-pressed', pinned ? 'true' : 'false');
      el.setAttribute('aria-label', '固定「' + it.name + '」，留在原位不参与整理');
      var pinBtn = el.querySelector('.pin');
      if (pinBtn) {
        pinBtn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
        pinBtn.setAttribute('aria-label', (pinned ? '松开「' : '固定「') + it.name + '」' + (pinned ? '，让它重新参与整理' : '，让它留在原位不参与整理'));
        pinBtn.title = pinned ? '已固定：点击松开' : '固定在这个位置';
      }
      var p;
      if (before || pinned) {
        // 「整理前」与已固定的图标都画在真实原位，整理时也不会移动它们
        p = beforePos[it.id] || it;
        if (pinned) p = it;
        // 也夹在工作区内，桌面缩放后旧位置不会画到画布外
        var bx = Math.max(0, Math.min(Math.max(0, scan.work.w - scan.grid.cw), p.x));
        var by = Math.max(0, Math.min(Math.max(0, scan.work.h - scan.grid.ch), p.y));
        el.dataset.rule = '';
        el.style.transform = 'translate3d(' + X(bx).toFixed(2) + 'px,' + Y(by).toFixed(2) + 'px,0)';
      } else {
        var ideal = L.pos.get(it.id) || it;
        // 整理已完成、且顺序没有再改动时，直接画重新扫描回来的真实坐标。
        // 这样预览永远等于桌面实际；即便个别图标因系统原因没能到位，也不会“假装整齐”。
        var settled = state.applied && state.appliedSig === stateSig();
        var px = settled ? it.x : ideal.x;
        var py = settled ? it.y : ideal.y;
        p = ideal; // 分组/配色仍用理想布局的归属，保证色带、标签对得上
        el.dataset.rule = p.rule || '';
        el.style.transform = 'translate3d(' + X(px).toFixed(2) + 'px,' + (Y(py) + topPad).toFixed(2) + 'px,0)';
      }
    });

    if (!hasItems) {
      showStateTip('empty',
        state.busy ? '正在读取桌面…' : '桌面空空如也',
        state.busy ? '正在读取桌面图标，请稍候。' : '桌面上没有可整理的图标。把文件、快捷方式放上桌面，再来试试。');
    } else if (L.overflow) {
      showStateTip('overflow', '网格放不下',
        '当前网格只有 ' + L.gridCols + ' 列 × ' + L.gridRows + ' 行，装不下 ' + ITEMS.length + ' 个图标。把桌面图标调小，或减少图标后再整理。');
    } else {
      hideStateTip();
    }

    app.classList.toggle('view-before', before);
    syncActions();
    // 键盘切换固定后 paint() 开头会先清掉聚焦高亮，这里按仍持有的图标焦点补回来
    var ae = document.activeElement;
    if (ae && ae.classList && ae.classList.contains('icon') && canvas.contains(ae) && state.view === 'after' && !drag) focusRule(ae.dataset.rule);
  }

  function syncActions() {
    renderLegend();
    var isDone = state.applied && state.appliedSig === stateSig();
    var over = !!(lastLayout && lastLayout.overflow);
    app.classList.toggle('is-applied', isDone);
    app.classList.toggle('is-busy', state.busy);
    ctaBtn.classList.toggle('is-done', isDone);
    ctaBtn.classList.toggle('is-applying', state.busy && state.applying);
    ctaBtn.disabled = state.busy || isDone || !ITEMS.length || over;
    // P2-5 · 空桌面时「就按这样整理」本就禁用，上手条第三步不能引导去点它
    var onboardEmpty = !ITEMS.length && !!scan;
    app.classList.toggle('onboard-empty', onboardEmpty);
    onboardThird.textContent = onboardEmpty ? '扫描到图标后，就能按规则整理' : '点「就按这样整理」完成';
    ctaBtn.innerHTML = state.busy
      ? '<span>' + esc(state.busyLabel) + '</span>'
      : isDone
        ? icon('check', 15, 2.3) + '<span>已整理</span>'
        : over
          ? '<span>网格放不下</span>'
          : '<span>就按这样整理</span>';
    undoBtn.disabled = state.busy || !(state.applied || state.canUndo);
    undoBtn.title = undoBtn.disabled
      ? '撤销整理（Ctrl+Z）· 暂无可撤销的整理'
      : '撤销整理，回到整理前的位置（Ctrl+Z）';
    ctaBtn.title = state.busy
      ? (state.applying ? '正在按规则把图标摆到预览位置，请稍候' : '正在读取或还原桌面，请稍候')
      : isDone
        ? '已按当前预览整理完成'
        : over
          ? '图标数超过网格容量，无法整理'
          : !ITEMS.length
            ? '桌面上没有可整理的图标'
            : '按当前预览把桌面图标排好';
    var note;
    if (!scan) {
      note = '正在读取桌面…';
    } else if (over) {
      note = '当前网格只有 ' + lastLayout.gridCols + ' 列 × ' + lastLayout.gridRows + ' 行，放不下 ' + ITEMS.length + ' 个图标。请把桌面图标调小一些，或减少桌面上的图标。';
    } else if (barFlash) {
      note = barFlash;
    } else if (isDone) {
      note = '桌面已按这套规则摆好。改动规则后可再整理一次，或随时撤销。';
    } else if (state.applied) {
      note = '规则、排法或排序位置有改动，再整理一次才会生效。';
    } else if (state.canUndo && state.view === 'before') {
      note = '这是上次整理前的位置，点「撤销整理」就能还原。';
    } else if (state.view === 'before') {
      note = '这是桌面现在的位置。';
    } else {
      var pinCount = ITEMS.filter(isPinned).length;
      note = '整理前会自动存一份快照，随时能还原。' + (scan.autoArrange ? '「自动排列图标」会在整理时关闭。' : '') +
        (pinCount ? ' ' + pinCount + ' 个已固定图标留在原位。' : ' 悬停图标点图钉，可让它留在原位。');
    }
    barNote.textContent = note;
  }

  // ── 图标元素 ────────────────────────────────────────────────────
  // P1-1 · 预览区只保留一个 Tab 停靠点（roving tabindex）：Tab 进出整块预览，
  // 方向键在图标间按位置移动，回车 / 空格切换该图标的图钉；图钉按钮退为纯指针命中区。
  function findIcon(id) {
    var key = String(id), found = null;
    iconEls.forEach(function (el, k) { if (String(k) === key) found = el; });
    return found;
  }
  function setRoving(id) {
    var target = findIcon(id);
    if (!target) return; // id 可能是 0，不能用 !id 判空
    rovingId = String(id);
    iconEls.forEach(function (el, key) { el.tabIndex = String(key) === rovingId ? 0 : -1; });
  }
  function iconCenter(el) {
    var r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  function nearestIconInDir(fromEl, dx, dy) {
    var a = iconCenter(fromEl), best = null, bestScore = Infinity;
    iconEls.forEach(function (el) {
      if (el === fromEl) return;
      var b = iconCenter(el), ddx = b.x - a.x, ddy = b.y - a.y;
      var along = ddx * dx + ddy * dy;
      if (along <= 3) return;
      var side = Math.abs(ddx * dy) + Math.abs(ddy * dx);
      if (side > along * 2.2) return; // 只认同行 / 同列的近邻，不跨列乱跳
      var score = along + side * 2.4;
      if (score < bestScore) { bestScore = score; best = el; }
    });
    return best;
  }
  function rebuildIcons() {
    hideIconTip();
    hidePinHint();
    iconEls.forEach(function (el) { el.remove(); });
    iconEls.clear();
    ITEMS.forEach(function (it) {
      var el = document.createElement('div');
      el.className = 'icon';
      el.dataset.id = it.id;
      el.dataset.rule = '';
      el.dataset.sub = (it.ext || '').toLowerCase();
      el.tabIndex = -1;
      el.setAttribute('role', 'button');
      el.title = it.name + (it.ext ? ' · .' + it.ext : '') + '（方向键移动，回车固定或松开）';
      var inner;
      if (it.icon) {
        inner = '<img class="app-icon" alt="" draggable="false" src="' + it.icon + '">';
      } else {
        inner = icon(KIND_GLYPH[it.kind] || 'other', 16, 1.6);
      }
      var pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'pin';
      pin.tabIndex = -1;
      pin.setAttribute('aria-hidden', 'true');
      pin.innerHTML = icon('pin', 11, 2);
      pin.addEventListener('click', function (e) {
        e.stopPropagation();
        togglePin(it);
        try { el.focus({ preventScroll: true }); } catch (err) { el.focus(); }
      });
      el.innerHTML = '<span class="tile">' + inner + '</span><span class="icon-label">' + esc(it.name) + '</span>';
      el.appendChild(pin);
      el.addEventListener('mouseenter', function () {
        if (state.view === 'after' && !drag) focusRule(el.dataset.rule);
      });
      el.addEventListener('mouseleave', function () { if (!drag) clearFocus(); });
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
          e.preventDefault();
          togglePin(it);
          return;
        }
        var dir = ARROW_DIR[e.key];
        if (!dir) return;
        var next = nearestIconInDir(el, dir[0], dir[1]);
        if (next) {
          e.preventDefault();
          setRoving(next.dataset.id);
          next.focus();
        }
      });
      el.addEventListener('focus', function () {
        setRoving(it.id);
        if (state.view === 'after' && !drag) focusRule(el.dataset.rule);
      });
      el.addEventListener('blur', function () { if (!drag) clearFocus(); });
      canvas.appendChild(el);
      iconEls.set(it.id, el);
    });
    if (!rovingId || !findIcon(rovingId)) rovingId = ITEMS.length ? String(ITEMS[0].id) : null;
    if (rovingId) setRoving(rovingId);
  }

  function initStage() {
    blockEl = document.createElement('div');
    blockEl.className = 'desk-block';
    bandsEl = document.createElement('div');
    bandsEl.className = 'desk-bands';
    chipsEl = document.createElement('div');
    chipsEl.className = 'desk-chips';
    blockEl.appendChild(bandsEl);
    blockEl.appendChild(chipsEl);
    canvas.appendChild(blockEl);
  }

  function renderLegend() {
    if (!legendRows) return;
    var order = activeOrder();
    var g = computeGroups();
    legendRows.innerHTML = '';
    legendRows.setAttribute('role', 'list');
    legendRows.setAttribute('aria-label', '分组图例，方向键逐组查看');
    if (legendFocusId && order.indexOf(legendFocusId) < 0) legendFocusId = null;
    var legendRowEls = [];
    order.forEach(function (rid) {
      var meta = ruleMeta(rid);
      if (!meta) return;
      var n = (g.groups[rid] || []).length;
      var color = lastRuleColor && lastRuleColor[rid] || RULE_COLOR.other || '';
      var row = document.createElement('div');
      row.className = 'legend-row';
      row.dataset.rule = rid;
      if (!n) row.dataset.empty = '1';
      row.innerHTML = '<i class="legend-dot" style="background:' + color + '"></i>' +
        '<span class="legend-name">' + esc(meta.short || meta.name) + '</span>' +
        '<span class="legend-num">' + n + '</span>';
      // P2-7 · roving tabindex：整组只占 1 个 Tab 停靠点，方向键在组内移动，悬停/聚焦联动高亮
      row.tabIndex = rid === (legendFocusId || order[0]) ? 0 : -1;
      row.setAttribute('role', 'listitem');
      row.setAttribute('aria-label', meta.name + '，' + n + ' 个图标');
      row.addEventListener('mouseenter', function () { if (state.view === 'after' && !drag) focusRule(rid); });
      row.addEventListener('mouseleave', function () { if (!drag) clearFocus(); });
      row.addEventListener('focus', function () {
        legendFocusId = rid;
        legendRowEls.forEach(function (r) { r.tabIndex = r.dataset.rule === rid ? 0 : -1; });
        if (!drag) focusRule(rid);
      });
      row.addEventListener('blur', function () { if (!drag) clearFocus(); });
      row.addEventListener('keydown', function (e) {
        var idx = legendRowEls.indexOf(row);
        var next = null;
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = legendRowEls[(idx + 1) % legendRowEls.length];
        else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = legendRowEls[(idx - 1 + legendRowEls.length) % legendRowEls.length];
        if (next) { e.preventDefault(); next.focus(); }
      });
      legendRowEls.push(row);
      legendRows.appendChild(row);
    });
    var total = ITEMS.length;
    var pinCount = ITEMS.filter(isPinned).length;
    var cols = lastLayout ? lastLayout.cols : 0;
    var rows = lastLayout ? lastLayout.rows : 0;
    // P1-4 · 每行一个短语，窄栏（1280 宽下图例 168px）也不会把「列。」这类单字甩到下一行
    // P2-5 · 0 图标时「0 个图标 · 1 列 × 1 行」没有意义，给一句空态说明
    legendFoot.innerHTML = !total
      ? '<span class="lf">桌面暂时没有图标，扫描后这里会显示分组。</span>'
      : '<span class="lf">共 <b>' + total + '</b> 个图标</span>' +
        (cols > 0 && rows > 0 ? '<span class="lf"><b>' + cols + ' 列 × ' + rows + ' 行</b></span>' : '') +
        '<span class="lf">' + (state.direction === 'vertical'
          ? '每组一列竖排，各组左右并排，'
          : '每组一行横排，各组从上到下叠放，') +
          (state.position === 'left' ? '整块靠左' : state.position === 'right' ? '整块靠右' : '整块居中') + '</span>' +
        (pinCount ? '<span class="lf">其中 <b>' + pinCount + '</b> 个已固定</span>' : '');
  }

  function focusRule(rid) {
    if (!rid || state.view === 'before') return;
    canvas.classList.add('focusing');
    if (blockEl) {
      blockEl.querySelectorAll('.band,.zone-chip').forEach(function (el) {
        el.classList.toggle('is-hi', el.dataset.rule === rid);
      });
    }
    iconEls.forEach(function (el) { el.classList.toggle('is-hi', el.dataset.rule === rid); });
    ruleList.querySelectorAll('.rule').forEach(function (r) { r.classList.toggle('is-peer', r.dataset.id === rid); });
    if (legendRows) legendRows.querySelectorAll('.legend-row').forEach(function (r) { r.classList.toggle('is-hi', r.dataset.rule === rid); });
  }

  function clearFocus() {
    canvas.classList.remove('focusing');
    if (blockEl) {
      blockEl.querySelectorAll('.is-hi').forEach(function (el) { el.classList.remove('is-hi'); });
    }
    iconEls.forEach(function (el) { el.classList.remove('is-hi'); });
    ruleList.querySelectorAll('.rule.is-peer').forEach(function (r) { r.classList.remove('is-peer'); });
    if (legendRows) legendRows.querySelectorAll('.legend-row.is-hi').forEach(function (r) { r.classList.remove('is-hi'); });
  }

  // ── 规则面板 ────────────────────────────────────────────────────
  function renderRules() {
    var order = activeOrder();
    var g = computeGroups();
    ruleList.innerHTML = '';
    order.forEach(function (rid, idx) {
      var meta = ruleMeta(rid);
      var items = g.groups[rid] || [];
      var open = state.expanded === rid;
      var cfg = sortCfg(rid);
      var buckets = orderedBuckets(rid, items);
      var el = document.createElement('div');
      el.className = 'rule' + (open ? ' is-open' : '');
      el.dataset.id = rid;
      el.style.setProperty('--rc', ruleColor(rid));
      var listText;
      if (items.length) {
        listText = '包含：' + items.map(function (i) { return i.name; }).join('、');
      } else {
        listText = meta.catchAll ? '现在每个图标都命中了规则，这里空着。' : '还没有图标命中这条规则。';
      }
      el.innerHTML =
        '<div class="rule-row">' +
          '<span class="grip" title="第 ' + (idx + 1) + ' 优先级 · 拖动调整顺序" aria-hidden="true"><span class="grip-num">' + (idx + 1) + '</span></span>' +
          '<button class="rule-toggle" type="button" aria-expanded="' + (open ? 'true' : 'false') + '" aria-label="' + meta.name + '，' + items.length + ' 个图标，' + (open ? '收起设置' : '展开设置') + '">' +
            '<span class="rule-glyph">' + icon(ruleGlyph(rid), 18, 1.6) + '</span>' +
            '<span class="rule-text"><span class="rule-name">' + meta.name + '</span><span class="rule-cap">' + meta.cap + '</span></span>' +
            '<span class="rule-count">' + items.length + '</span>' +
          '</button>' +
          '<span class="rule-btns">' +
            '<button class="mini up" type="button" aria-label="上移「' + meta.name + '」" title="提高「' + meta.name + '」优先级"' + (idx === 0 ? ' disabled' : '') + '>' + icon('chevUp', 13, 2) + '</button>' +
            '<button class="mini down" type="button" aria-label="下移「' + meta.name + '」" title="降低「' + meta.name + '」优先级"' + (idx === order.length - 1 ? ' disabled' : '') + '>' + icon('chevDown', 13, 2) + '</button>' +
          '</span>' +
        '</div>' +
        '<div class="rule-extra">' +
          '<div class="extra-line"><span>组内排法</span><span class="seg" role="group" aria-label="' + meta.name + ' 组内排法">' +
            '<button type="button" data-sort="name" aria-pressed="' + (cfg.by === 'name' ? 'true' : 'false') + '">按名称</button>' +
            '<button type="button" data-sort="time" aria-pressed="' + (cfg.by === 'time' ? 'true' : 'false') + '">按修改时间</button>' +
          '</span>' + (meta.opt || meta.custom
            ? (meta.custom ? '<button class="link-edit" type="button" data-edit>编辑条件</button>' : '') +
              '<button class="link-danger" type="button" data-remove>移除规则</button>'
            : '') + '</div>' +
          (meta.custom ? '<div class="extra-line cr-cond">' + esc(meta.cap) + '</div>' : '') +
          (buckets.length > 1
            ? '<div class="extra-line sub-line"><span>细分顺序</span><button class="switch sub-sw" type="button" role="switch" aria-checked="' + (cfg.sub === false ? 'false' : 'true') + '" aria-label="' + meta.name + ' 先按细分格式排"><i></i></button><span class="sub-tip">' + (cfg.sub === false ? '已关闭，整组直接按上面的排法' : '先按这里的分段，再按名称或时间') + '</span></div>' +
              '<div class="sub-headline' + (cfg.sub === false ? ' is-off' : '') + '">' + esc(subHeadline(rid, buckets)) + '</div>' +
              '<div class="sub-list' + (cfg.sub === false ? ' is-off' : '') + '" role="group" aria-label="' + meta.name + ' 细分顺序">' +
                buckets.map(function (b, bi) {
                  return '<div class="sub-row" data-sub="' + esc(b.key) + '">' +
                    '<span class="sub-name">' + esc(b.label) + '</span>' +
                    '<span class="sub-count">' + b.count + '</span>' +
                    '<span class="sub-btns">' +
                      '<button class="mini sub-up" type="button" aria-label="上移「' + esc(b.label) + '」"' + (bi === 0 ? ' disabled' : '') + '>' + icon('chevUp', 12, 2) + '</button>' +
                      '<button class="mini sub-down" type="button" aria-label="下移「' + esc(b.label) + '」"' + (bi === buckets.length - 1 ? ' disabled' : '') + '>' + icon('chevDown', 12, 2) + '</button>' +
                    '</span>' +
                  '</div>';
                }).join('') +
              '</div>'
            : '') +
          '<div class="extra-line extra-items">' + esc(listText) + '</div>' +
        '</div>';

      el.querySelector('.rule-toggle').addEventListener('click', function () {
        state.expanded = open ? null : rid;
        renderRules();
      });
      var up = el.querySelector('.up');
      if (up) up.addEventListener('click', function () { moveRule(idx, -1); });
      var down = el.querySelector('.down');
      if (down) down.addEventListener('click', function () { moveRule(idx, 1); });
      el.querySelectorAll('[data-sort]').forEach(function (b) {
        b.addEventListener('click', function () {
          var c = sortCfg(rid);
          c.by = b.dataset.sort;
          barFlash = '';
          renderRules();
          paint();
          saveConfig();
          announce('「' + meta.name + '」改为' + (b.dataset.sort === 'time' ? '按修改时间排。' : '按名称排。'));
        });
      });
      var subSw = el.querySelector('.sub-sw');
      if (subSw) subSw.addEventListener('click', function () {
        var c = sortCfg(rid);
        c.sub = c.sub === false;
        barFlash = '';
        renderRules();
        paint();
        saveConfig();
        announce(c.sub === false
          ? '「' + meta.name + '」不再按细分格式分段，整组一起排。'
          : '「' + meta.name + '」重新按细分格式分段排。');
      });
      el.querySelectorAll('.sub-row').forEach(function (row, bi) {
        var upB = row.querySelector('.sub-up');
        var downB = row.querySelector('.sub-down');
        if (upB) upB.addEventListener('click', function () { moveSub(rid, bi, -1); });
        if (downB) downB.addEventListener('click', function () { moveSub(rid, bi, 1); });
        row.addEventListener('mouseenter', function () { if (!drag && state.view === 'after') focusSub(rid, row.dataset.sub); });
        row.addEventListener('mouseleave', function () { if (!drag) clearFocus(); });
      });
      var rm = el.querySelector('[data-remove]');
      if (rm) rm.addEventListener('click', function () { removeRule(rid); });
      var eb = el.querySelector('[data-edit]');
      if (eb) eb.addEventListener('click', function (e) {
        e.stopPropagation(); // 弹层从规则行里打开，别被 document 的「点外面收起」立刻关掉
        editCustomRule(rid);
      });
      el.querySelector('.grip').addEventListener('pointerdown', function (e) { startDrag(e, rid, el); });
      el.addEventListener('mouseenter', function () { if (!drag) focusRule(rid); });
      el.addEventListener('mouseleave', function () { if (!drag) clearFocus(); });
      ruleList.appendChild(el);
    });
    syncPop();
  }

  function moveRule(idx, dir) {
    var order = activeOrder();
    var j = idx + dir;
    if (j < 0 || j >= order.length) return;
    var t = order[idx];
    order[idx] = order[j];
    order[j] = t;
    barFlash = '';
    var rid = order[j];
    renderRules();
    paint();
    saveConfig();
    var nb = ruleList.querySelector('.rule[data-id="' + rid + '"] .' + (dir < 0 ? 'up' : 'down'));
    if (nb && !nb.disabled) nb.focus();
    announce('「' + ruleMeta(rid).name + '」已' + (dir < 0 ? '上移' : '下移') + '到第 ' + (j + 1) + ' 位。');
  }

  function moveSub(rid, idx, dir) {
    var cfg = sortCfg(rid);
    var items = computeGroups().groups[rid] || [];
    var buckets = orderedBuckets(rid, items); // 先把存在的细分段同步进 cfg.order
    var j = idx + dir;
    if (j < 0 || j >= cfg.order.length) return;
    var t = cfg.order[idx];
    cfg.order[idx] = cfg.order[j];
    cfg.order[j] = t;
    barFlash = '';
    renderRules();
    paint();
    saveConfig();
    var nb = ruleList.querySelector('.rule[data-id="' + rid + '"] .sub-row:nth-child(' + (j + 1) + ') .' + (dir < 0 ? 'sub-up' : 'sub-down'));
    if (nb && !nb.disabled) nb.focus();
    announce('「' + ruleMeta(rid).name + '」的细分顺序已调整，第 ' + (j + 1) + ' 段是「' + subLabel(rid, cfg.order[j]) + '」。');
  }

  function focusSub(rid, key) {
    if (!rid || state.view === 'before') return;
    canvas.classList.add('focusing');
    if (blockEl) {
      blockEl.querySelectorAll('.band,.zone-chip').forEach(function (el) {
        el.classList.toggle('is-hi', el.dataset.rule === rid);
      });
    }
    iconEls.forEach(function (el) {
      el.classList.toggle('is-hi', el.dataset.rule === rid && el.dataset.sub === key);
    });
    ruleList.querySelectorAll('.rule').forEach(function (r) { r.classList.toggle('is-peer', r.dataset.id === rid); });
  }

  function removeRule(rid) {
    var removedName = ruleMeta(rid) ? ruleMeta(rid).name : '';
    Object.keys(state.orders).forEach(function (sc) {
      state.orders[sc] = state.orders[sc].filter(function (id) { return id !== rid; });
    });
    state.customRules = state.customRules.filter(function (r) { return r.id !== rid; });
    delete state.sorts[rid];
    if (state.expanded === rid) state.expanded = null;
    state.popOpen = false;
    barFlash = '';
    renderRules();
    paint();
    saveConfig();
    announce('已移除「' + removedName + '」，它的图标回到了「其他」。');
  }

  function addRule(rid) {
    if (activeOrder().indexOf(rid) >= 0) return;
    Object.keys(state.orders).forEach(function (sc) {
      var arr = state.orders[sc];
      var i = arr.indexOf('other');
      arr.splice(i < 0 ? arr.length : i, 0, rid);
    });
    state.sorts[rid] = { by: 'name', sub: true, order: [] };
    state.popOpen = false;
    popReturn = null;
    barFlash = '';
    renderRules();
    paint();
    saveConfig();
    announce('已加入「' + ruleMeta(rid).name + '」，排在「其他」前面。');
    // 选项按钮随弹层收起而隐藏，焦点回到稳定可见的触发按钮
    if (addBtn) addBtn.focus();
  }

  // 编辑自建规则：复用「加规则」弹层，预填原条件，保存时原地更新
  function editCustomRule(rid) {
    var rule = customRule(rid);
    if (!rule) return;
    popReturn = document.activeElement && document.activeElement !== document.body ? document.activeElement : addBtn;
    state.editingRule = rid;
    state.popOpen = true;
    syncPop();
    var nameI = pop.querySelector('#crName');
    var kwI = pop.querySelector('#crKw');
    var extI = pop.querySelector('#crExt');
    if (!nameI) return;
    nameI.value = rule.name;
    kwI.value = (rule.keywords || []).join(', ');
    extI.value = (rule.exts || []).join(', ');
    pop.querySelector('.pop-cap').textContent = '编辑「' + rule.name + '」的匹配条件';
    var save = pop.querySelector('#crSave');
    save.textContent = '保存修改';
    save.disabled = false;
    function recalcEdit() {
      var hits = hitTest(splitTerms(kwI.value), splitTerms(extI.value));
      var labels = hits.slice(0, 4).map(function (it) { return it.name; });
      if (hits.length > 4) labels.push('等 ' + hits.length + ' 个');
      pop.querySelector('#crHit').innerHTML = hits.length
        ? '<b>' + hits.length + '</b> 个图标会命中：' + esc(labels.join('、'))
        : '当前桌面上没有图标命中这组条件。';
      save.disabled = !nameI.value.trim() || !(splitTerms(kwI.value).length || splitTerms(extI.value).length);
    }
    [nameI, kwI, extI].forEach(function (i) { i.addEventListener('input', recalcEdit); });
    recalcEdit();
    // 替换创建按钮的处理器
    var fresh = save.cloneNode(true);
    save.parentNode.replaceChild(fresh, save);
    fresh.addEventListener('click', function () {
      var name = nameI.value.trim();
      if (!name) return;
      var kws = splitTerms(kwI.value), exts = splitTerms(extI.value);
      rule.name = name; rule.keywords = kws; rule.exts = exts;
      state.editingRule = null;
      state.popOpen = false;
      popReturn = null;
      state.expanded = null;
      barFlash = '';
      renderRules();
      paint();
      saveConfig();
      announce('「' + name + '」的条件已更新，命中 ' + hitTest(kws, exts).length + ' 个图标。');
      var row = ruleList.querySelector('.rule[data-id="' + rid + '"] .rule-toggle');
      if (row) row.focus();
    });
    nameI.focus();
  }

  // P1-2 · 自建规则弹层收起：可选把焦点还给打开它的触发按钮（Esc / Shift+Tab 边界）
  function closePop(returnFocus) {
    if (!state.popOpen) return;
    state.popOpen = false;
    state.editingRule = null;
    syncPop();
    if (!returnFocus) { popReturn = null; return; }
    var back = popReturn && document.contains(popReturn) && popReturn.offsetParent !== null ? popReturn : addBtn;
    popReturn = null;
    try { back.focus(); } catch (err) { addBtn.focus(); }
  }
  // 弹层关闭后 Tab 应自然落到它后面最近的可聚焦元素（设计稿里是「整理记录」）
  function nextTabbableAfter(el) {
    var f = [].slice.call(document.querySelectorAll('button,summary,input,select,textarea,a[href],[tabindex]')).filter(function (x) {
      return !x.disabled && x.tabIndex >= 0 && x.offsetParent !== null && !x.closest('[inert]');
    });
    for (var i = 0; i < f.length; i++) {
      if (f[i] !== el && (f[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING)) return f[i];
    }
    return null;
  }
  pop.addEventListener('keydown', function (e) {
    if (e.key !== 'Tab' || !state.popOpen) return;
    var f = [].slice.call(pop.querySelectorAll('button,input')).filter(function (x) { return !x.disabled && x.offsetParent !== null; });
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      closePop(true);
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      var anchor = last;
      closePop(false);
      var nx = nextTabbableAfter(anchor);
      if (nx) nx.focus();
    }
  });
  pop.addEventListener('focusout', function (e) {
    if (!state.popOpen) return;
    var to = e.relatedTarget;
    if (!to) return; // 点空白等不可聚焦区域时交给 document click 收起
    if (pop.contains(to) || to === addBtn) return;
    closePop(false);
  });
  function syncPop() {
    addBtn.setAttribute('aria-expanded', state.popOpen ? 'true' : 'false');
    pop.hidden = !state.popOpen;
    if (!state.popOpen) return;
    var order = activeOrder();
    var editing = !!state.editingRule;
    var html = '<div class="pop-head"><b id="popHeadTitle">' + (editing ? '编辑自建规则' : '再加一条规则') + '</b>' +
      '<span id="popHeadHint">' + (editing ? '改条件' : '自建 · 优先匹配') + '</span></div>' +
      '<div class="pop-cap">自建规则排在最前面，优先于内置分类</div>';
    ADD_TPL.forEach(function (t) {
      var added = order.indexOf(t.id) >= 0;
      var n = ITEMS.filter(function (it) { return it.kind === t.id; }).length;
      html += '<button class="pop-opt" type="button" data-add="' + t.id + '"' + (added ? ' disabled' : '') + '>' +
        '<span class="g">' + icon(RULE_GLYPH[t.id], 16, 1.6) + '</span>' +
        '<span class="tx"><span class="t1">' + t.title + '</span><span class="t2">' + t.desc + '</span></span>' +
        '<span class="tag' + (!n ? ' is-zero' : '') + '">' + (added ? '已加入' : n + ' 个可归入') + '</span></button>';
    });
    html += '<div class="pop-div"></div>' +
      '<div class="pop-cap">或者，按名字 / 格式自己定一条</div>' +
      '<div class="cr-form">' +
        '<label class="cr-field"><span>规则名</span><input id="crName" type="text" maxlength="12" placeholder="例如：截图、合同、临时文件"></label>' +
        '<label class="cr-field"><span>文件名含</span><input id="crKw" type="text" placeholder="截图, 临时, Screenshot"></label>' +
        '<label class="cr-field"><span>扩展名</span><input id="crExt" type="text" placeholder="png, jpg, pdf"></label>' +
        '<div class="cr-hit" id="crHit" role="status" aria-live="polite">填入条件后，这里会试算会命中哪些图标。</div>' +
        '<button class="cr-save" id="crSave" type="button" disabled>建立这条规则</button>' +
      '</div>';
    pop.innerHTML = html;
    pop.querySelectorAll('[data-add]').forEach(function (b) {
      b.addEventListener('click', function () { if (!b.disabled) addRule(b.dataset.add); });
    });
    if (state.editingRule) return; // 编辑态由 editCustomRule 接管表单
    var nameI = pop.querySelector('#crName');
    var kwI = pop.querySelector('#crKw');
    var extI = pop.querySelector('#crExt');
    var hit = pop.querySelector('#crHit');
    var save = pop.querySelector('#crSave');
    function recalc() {
      var kws = splitTerms(kwI.value);
      var exts = splitTerms(extI.value);
      var name = nameI.value.trim();
      var hits = (kws.length || exts.length) ? hitTest(kws, exts) : [];
      var labels = hits.slice(0, 4).map(function (it) { return it.name; });
      if (hits.length > 4) labels.push('等 ' + hits.length + ' 个');
      hit.innerHTML = !name
        ? '先给这条规则起个名字。'
        : !(kws.length || exts.length)
          ? '填入文件名或扩展名后会实时试算命中数量。'
          : hits.length
            ? '<b>' + hits.length + '</b> 个图标会命中：' + esc(labels.join('、'))
            : '当前桌面上没有图标命中这组条件。';
      save.disabled = !name || !(kws.length || exts.length);
    }
    [nameI, kwI, extI].forEach(function (i) { i.addEventListener('input', recalc); });
    save.addEventListener('click', function () {
      var kws = splitTerms(kwI.value), exts = splitTerms(extI.value);
      var name = nameI.value.trim();
      if (!name || !(kws.length || exts.length)) return;
      var id = 'c:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      state.customRules.push({ id: id, name: name, keywords: kws, exts: exts });
      Object.keys(state.orders).forEach(function (sc) {
        state.orders[sc].unshift(id);
      });
      state.sorts[id] = { by: 'name', sub: true, order: [] };
      state.expanded = id;
      state.popOpen = false;
      barFlash = '';
      renderRules();
      paint();
      saveConfig();
      var hits = hitTest(kws, exts).length;
      announce('已建立「' + name + '」规则，命中 ' + hits + ' 个图标，排在最前面优先匹配。');
      popReturn = null;
      var created = ruleList.querySelector('.rule[data-id="' + id + '"] .rule-toggle');
      if (created) created.focus();
    });
    recalc();
  }

  // ── 规则拖拽排序 ────────────────────────────────────────────────
  function startDrag(e, rid, rowEl) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    clearFocus();
    var grip = e.currentTarget;
    try { grip.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    var rows = Array.prototype.slice.call(ruleList.children).filter(function (el) { return el.classList.contains('rule'); });
    var from = rows.indexOf(rowEl);
    var line = document.createElement('div');
    line.className = 'drop-line';
    ruleList.appendChild(line);
    drag = { rid: rid, from: from, to: from, rows: rows, line: line, rowEl: rowEl };
    rowEl.classList.add('is-dragging');
    updateDrop(e.clientY);

    function move(ev) { if (drag) updateDrop(ev.clientY); }
    function finish() {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', finish);
      grip.removeEventListener('pointercancel', cancel);
      if (!drag) return;
      var d = drag;
      var to = d.to;
      d.line.remove();
      d.rowEl.classList.remove('is-dragging');
      drag = null;
      var insert = to > from ? to - 1 : to;
      insert = Math.max(0, Math.min(rows.length - 1, insert));
      if (insert !== from) {
        var arr = activeOrder();
        var moved = arr.splice(from, 1)[0];
        arr.splice(insert, 0, moved);
        barFlash = '';
        renderRules();
        paint();
        saveConfig();
        announce('「' + ruleMeta(moved).name + '」已移到第 ' + (insert + 1) + ' 位。');
      }
    }
    function cancel() {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', finish);
      grip.removeEventListener('pointercancel', cancel);
      if (drag) { drag.line.remove(); drag.rowEl.classList.remove('is-dragging'); drag = null; }
    }
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', finish);
    grip.addEventListener('pointercancel', cancel);
  }

  function updateDrop(clientY) {
    if (!drag) return;
    var rows = drag.rows;
    var to = rows.length;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i].getBoundingClientRect();
      if (clientY < r.top + r.height / 2) { to = i; break; }
    }
    drag.to = to;
    var listRect = ruleList.getBoundingClientRect();
    var y;
    if (to < rows.length) y = rows[to].getBoundingClientRect().top - listRect.top + ruleList.scrollTop;
    else y = rows[rows.length - 1].getBoundingClientRect().bottom - listRect.top + ruleList.scrollTop;
    drag.line.style.top = (y - 1) + 'px';
  }

  // ── 与桌面同步 ──────────────────────────────────────────────────
  function setScan(data, beforeOverride) {
    scan = data;
    ITEMS = (data.items || []).map(function (it) {
      return {
        id: it.index, index: it.index, name: it.name, kind: it.kind,
        ext: it.ext || '', mtime: it.mtime || 0, path: it.path || null,
        icon: it.icon || null, x: it.x, y: it.y
      };
    });

    // 整理前位置：优先用本次传入的快照，其次是后台留在磁盘上的快照，最后是当前位置
    var snap = beforeOverride || data.undoSnapshot || null;
    beforePos = {};
    if (snap && snap.length) {
      var byIdx = {}, byName = {};
      snap.forEach(function (s) { byIdx[s.index] = s; byName[s.name] = s; });
      ITEMS.forEach(function (it) {
        var s = null;
        if (byIdx[it.id] && byIdx[it.id].name === it.name) s = byIdx[it.id];
        else if (byName[it.name]) s = byName[it.name];
        beforePos[it.id] = s ? { x: s.x, y: s.y } : { x: it.x, y: it.y };
      });
    } else {
      ITEMS.forEach(function (it) { beforePos[it.id] = { x: it.x, y: it.y }; });
    }

    state.canUndo = !!data.canUndo;
    endBusy();
  }

  // ── 整理记录：每次整理留一份可回去的位置，按稿纸日期签呈现 ──────
  var history = [];
  function fmtHistoryTime(ts) {
    var d = new Date(ts);
    var p2 = function (n) { return String(n).length < 2 ? '0' + n : String(n); };
    return (d.getMonth() + 1) + '.' + d.getDate() + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
  }
  async function loadHistory() {
    try {
      history = await invoke('list_history') || [];
    } catch (err) { history = []; }
    renderHistory();
  }
  function renderHistory() {
    if (!historyList) return;
    clearConfirm();
    historyCount.textContent = history.length + ' 条';
    // R2 · 折叠态给出最近一次整理时间，展开态独立滚动不撑爆左栏（R4 精简为「最近 …」）
    if (historyBox) {
      var cue = historyBox.querySelector('.history-peek');
      if (history.length && cue) {
        cue.textContent = '最近 ' + fmtHistoryTime(history[0].ts);
        cue.hidden = false;
      } else if (cue) {
        cue.hidden = true;
      }
    }
    if (!history.length) {
      historyList.innerHTML = '<p class="history-empty">还没有整理记录。整理一次后，这里会留下可以回去的位置。</p>';
      return;
    }
    var html = '';
    history.forEach(function (h, i) {
      var full = fmtHistoryTime(h.ts);
      var short = full.split(' ');
      // P2-9 · 日期由印章承担，行内只留时刻；完整日期放进 title，不丢信息
      html += '<div class="history-row" data-id="' + esc(h.id) + '" title="整理于 ' + esc(full) + '">' +
        '<span class="history-seal" aria-hidden="true">' + esc(short[0]) + '</span>' +
        '<span class="history-info"><span class="history-time">' + esc(short[1]) + (i === 0 ? ' · 最近' : '') + '</span>' +
        '<span class="history-label">' + esc(h.label || '') + '</span></span>' +
        '<button class="history-back" type="button" data-back="' + esc(h.id) + '"' + (state.busy ? ' disabled' : '') +
        ' title="回到这次整理之前">回到这里</button></div>';
    });
    html += '<div class="history-foot"><button class="history-clear" id="historyClear" type="button">清空记录</button></div>';
    historyList.innerHTML = html;
    historyList.querySelectorAll('[data-back]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (state.busy) return;
        armConfirm(b, 'restore:' + b.dataset.back, '回到这里', function () { doRestoreHistory(b.dataset.back); });
      });
    });
    var clear = historyList.querySelector('#historyClear');
    if (clear) clear.addEventListener('click', function () {
      armConfirm(clear, 'clear', '清空记录', doClearHistory);
    });
  }

  // 「回到这里」「清空记录」都会改桌面或抹掉可撤销记录：行内两步确认，不弹窗；
  // 第一次点击后按钮变为「再点一次确认」，3 秒无操作（或按 Esc / 点其它按钮）自动复位。
  var confirmPending = null;
  function clearConfirm() {
    if (!confirmPending) return;
    var p = confirmPending;
    confirmPending = null;
    window.clearTimeout(p.timer);
    if (p.btn && p.btn.isConnected) {
      p.btn.textContent = p.label;
      p.btn.classList.remove('is-confirm');
      p.btn.removeAttribute('aria-label');
    }
  }
  function armConfirm(btn, key, label, run) {
    if (confirmPending && confirmPending.key === key) {
      clearConfirm();
      run();
      return;
    }
    clearConfirm();
    confirmPending = {
      key: key, btn: btn, label: label,
      timer: window.setTimeout(clearConfirm, 3000)
    };
    btn.textContent = '再点一次确认';
    btn.classList.add('is-confirm');
    btn.setAttribute('aria-label', label + '（再点一次确认）');
    announce('再点一次确认' + label + '，3 秒内有效。');
  }

  async function doRestoreHistory(id) {
    if (state.busy) return;
    beginBusy('正在还原桌面…');
    barFlash = '';
    renderHistory();
    syncStrip();
    paint();
    try {
      await invoke('restore_history', { id: id });
      var data = await invoke('scan_desktop');
      setScan(data);
      state.applied = false;
      state.appliedSig = '';
      state.view = 'before';
      barFlash = '已回到那次整理之前。';
      rebuildIcons();
      syncStrip();
      renderRules();
      paint();
      await loadHistory();
      announce('已回到那次整理之前，之后的整理记录一并作废。');
    } catch (err) {
      endBusy();
      barFlash = '还原失败：' + errText(err);
      syncStrip();
      paint();
      announce(barFlash);
    }
  }

  async function doClearHistory() {
    try {
      await invoke('clear_history');
      history = [];
      renderHistory();
      announce('整理记录已清空。');
    } catch (err) { announce('清空记录失败：' + errText(err)); }
  }

  // ── 桌面变化监听：缩放、分辨率、图标大小、自动排列、图标增减 ──────
  // ── 配置持久化：场景 / 规则顺序 / 组内排法 / 分组偏好 / 图钉 ──────────
  // 写盘做 250ms 合并，拖拽或连点式调整不会反复落盘。
  var saveTimer = null;
  function configSnapshot() {
    return {
      version: 1,
      scene: state.scene,
      orders: state.orders,
      sorts: state.sorts,
      gap: state.gap,
      direction: state.direction,
      position: state.position,
      showZones: state.showZones,
      fit: state.fit,
      pinned: state.pinned.slice(),
      theme: themeMode(),
      customRules: state.customRules.map(function (r) {
        return { id: r.id, name: r.name, keywords: r.keywords.slice(), exts: r.exts.slice() };
      })
    };
  }
  function themeMode() {
    return window.__desksortTheme ? window.__desksortTheme.getMode() : 'system';
  }
  function saveConfig() {
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(function () {
      saveTimer = null;
      invoke('save_config', { cfg: configSnapshot() }).catch(function (err) {
        announce('保存设置失败：' + errText(err));
      });
    }, 250);
  }
  // 用户在主题菜单里选定后（镜像已写），按既有节流把选择并入设置落盘
  document.addEventListener('desksort:themechange', function () { saveConfig(); });

  // 原生窗口的 DWM 边框与首帧底色也跟随主题（浏览器预览没有 Tauri，跳过）
  function syncNativeTheme(eff) {
    if (!TAURI || !TAURI.core || !TAURI.core.invoke) return;
    var theme = eff || (window.__desksortTheme ? window.__desksortTheme.effective() : 'pine');
    invoke('set_window_theme', { theme: theme }).catch(function () { /* 旧后端或预览忽略 */ });
  }
  document.addEventListener('desksort:theme', function (e) {
    syncNativeTheme(e && e.detail && e.detail.theme);
  });
  function applyConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') return;
    // 先恢复自定义规则，订单里才知道哪些 c: id 是合法的
    if (Array.isArray(cfg.customRules)) {
      state.customRules = cfg.customRules.filter(function (r) {
        return r && typeof r.id === 'string' && typeof r.name === 'string';
      }).map(function (r) {
        var id = r.id.indexOf('c:') === 0 ? r.id : 'c:' + r.id;
        return {
          id: id, name: r.name,
          keywords: Array.isArray(r.keywords) ? r.keywords.filter(function (s) { return typeof s === 'string'; }) : [],
          exts: Array.isArray(r.exts) ? r.exts.filter(function (s) { return typeof s === 'string'; }) : []
        };
      });
    }
    if (cfg.scene && state.orders[cfg.scene]) state.scene = cfg.scene;
    if (cfg.orders && typeof cfg.orders === 'object') {
      Object.keys(state.orders).forEach(function (sc) {
        var arr = cfg.orders[sc];
        if (!Array.isArray(arr)) return;
        var valid = arr.filter(function (id) { return !!ruleMeta(id); });
        var seen = {};
        valid = valid.filter(function (id) { if (seen[id]) return false; seen[id] = 1; return true; });
        if (!seen.other) valid.push('other');
        if (valid.length) state.orders[sc] = valid;
      });
    }
    if (cfg.sorts && typeof cfg.sorts === 'object') {
      Object.keys(cfg.sorts).forEach(function (rid) {
        var c = cfg.sorts[rid];
        if (!ruleMeta(rid) || !c || typeof c !== 'object') return;
        var by = c.by === 'time' ? 'time' : 'name';
        state.sorts[rid] = {
          by: by,
          sub: c.sub === false ? false : true,
          order: Array.isArray(c.order) ? c.order.filter(function (k) { return typeof k === 'string'; }) : []
        };
      });
    }
    if (cfg.gap === 'near' || cfg.gap === 'loose') state.gap = cfg.gap;
    // 旧配置没有 direction 字段时保持默认横排
    if (cfg.direction === 'horizontal' || cfg.direction === 'vertical') state.direction = cfg.direction;
    // 旧配置没有 position 字段时保持默认居中
    if (cfg.position === 'left' || cfg.position === 'center' || cfg.position === 'right') state.position = cfg.position;
    if (typeof cfg.showZones === 'boolean') state.showZones = cfg.showZones;
    if (cfg.fit === 'focus' || cfg.fit === 'fill') state.fit = cfg.fit;
    if (Array.isArray(cfg.pinned)) state.pinned = cfg.pinned.filter(function (n) { return typeof n === 'string'; });
    // 后端配置是主题的最终依据（旧配置无 theme 字段时同步为默认 system，不报错）
    if (window.__desksortTheme && typeof cfg.theme === 'string') window.__desksortTheme.syncFromConfig(cfg.theme);
  }

  function metricSig(m) {
    if (!m || !m.work || !m.grid) return '';
    var g = m.grid, w = m.work;
    return [w.w, w.h, g.cw, g.ch, g.ox, g.oy, g.cols, g.rows, m.total,
      m.autoArrange ? 1 : 0, m.snapToGrid ? 1 : 0, m.posSig || ''].join('|');
  }

  function scanSig(s) {
    if (!s) return '';
    return metricSig({ work: s.work, grid: s.grid, total: s.total, autoArrange: s.autoArrange, snapToGrid: s.snapToGrid, posSig: s.posSig });
  }

  async function autoRescan(msg) {
    if (state.busy) return false;
    beginBusy('正在读取桌面…');
    barFlash = '';
    paint();
    try {
      var data = await invoke('scan_desktop');
      setScan(data);
      state.applied = false;
      state.appliedSig = '';
      rebuildIcons();
      syncStrip();
      renderRules();
      barFlash = msg || WATCH_MSG;
      paint();
      maybePinHint();
      announce(barFlash);
      return true;
    } catch (err) {
      endBusy();
      barFlash = '刷新失败：' + errText(err);
      paint();
      return false;
    }
  }

  async function checkDesktop(msg) {
    if (!scan || state.busy || applying || metricsBusy) return false;
    metricsBusy = true;
    try {
      var m = await invoke('desk_metrics');
      metricsBusy = false;
      if (!scan || state.busy || applying) return false;
      if (metricSig(m) === scanSig(scan)) return false;
      // 已整理且规则未改：桌面被系统刷新重排（Shell 按它保存的布局重放）、新增/删除图标 →
      // 不打断「已整理」状态，自动按当前规则重新落位（刷新后恢复横排、新图标入队）。
      // 若「自动排列 / 对齐到网格」开关本身变了（用户右键手动切换或外部程序改动），
      // 尊重用户设置改为普通重扫，不能被布局守护强行改回去。
      var flagsSame = m.autoArrange === scan.autoArrange && m.snapToGrid === scan.snapToGrid;
      if (flagsSame && state.applied && state.appliedSig === stateSig()) return await autoHeal();
      return await autoRescan(msg);
    } catch (err) {
      metricsBusy = false;
      return false;
    }
  }

  // ── 布局守护：整理完成后自动保持横排布局 ─────────────────────────
  // Windows 11 的 Shell 把图标位置记在它自己的视图状态里（IconLayouts）；桌面被刷新
  // （F5 / 右键刷新）、增删图标或被拖动后，Shell 会按那份保存的布局重排，把整理好的
  // 横排打回原样。整理完成且规则没再改动时（appliedSig === stateSig()），一旦监控到
  // 桌面签名变化（位置 posSig / 图标数 / 网格 / 标志），就自动按当前规则重新落位：
  // 刷新被重排 → 恢复横排；新增文件 → 按规则入队。走 reapply_layout，不写撤销快照、
  // 不追加整理记录（撤销仍回到最初整理前）。
  async function autoHeal() {
    if (state.busy || applying) return false;
    applying = true;
    beginBusy('正在保持桌面布局…');
    barFlash = '';
    paint();
    try {
      // 读最新桌面：包含新增 / 删除的图标，以及被刷新重排后的真实位置
      var data = await invoke('scan_desktop');
      setScan(data);
      rebuildIcons();
      syncStrip();
      renderRules();
      var L = computeLayout();
      lastLayout = L;
      if (L.overflow) {
        state.applied = false;
        state.appliedSig = '';
        barFlash = '桌面图标变化后当前网格放不下了，已停止自动保持布局。请调整后再点「就按这样整理」。';
        paint();
        announce(barFlash);
        return true;
      }
      var grid = scan.grid, work = scan.work;
      var moves = [];
      var outOfBounds = 0;
      activeOrder().forEach(function (rid) {
        (L.groups[rid] || []).forEach(function (it) {
          var p = L.pos.get(it.id);
          if (!p) return;
          var x = Math.round(p.x), y = Math.round(p.y);
          if (x < 0 || y < 0 || x + grid.cw > work.w || y + grid.ch > work.h) { outOfBounds++; return; }
          moves.push({ index: it.index, name: it.name, x: x, y: y });
        });
      });
      if (!moves.length || outOfBounds) {
        state.applied = false;
        state.appliedSig = '';
        barFlash = '桌面变化后无法自动落位，请重新扫描后再整理。';
        paint();
        announce(barFlash);
        return true;
      }
      beginBusy('正在保持桌面布局…', true);
      paint();
      var res = await invoke('reapply_layout', { moves: moves });
      var data2 = await invoke('scan_desktop');
      setScan(data2);
      state.applied = true;
      state.appliedSig = stateSig();
      // barFlash 要在 paint() 之前写好：syncActions 里它优先于「已整理」默认文案
      barFlash = '桌面布局被系统重排，已自动按当前规则恢复（新图标已按规则入队）。';
      if (res && res.mismatched) barFlash = '有 ' + res.mismatched + ' 个图标没能摆到预期位置。';
      rebuildIcons();
      syncStrip();
      renderRules();
      paint();
      announce(barFlash);
      return true;
    } catch (err) {
      state.applied = false;
      state.appliedSig = '';
      barFlash = '自动保持布局失败：' + errText(err);
      syncStrip();
      paint();
      announce(barFlash);
      return false;
    } finally {
      applying = false;
      endBusy();
    }
  }

  function startWatch() {
    window.setInterval(function () {
      if (drag) return;
      // 已整理且规则未改时（布局守护），窗口最小化也继续巡检；其它情况不可见就不轮询
      if (document.hidden && !(state.applied && state.appliedSig === stateSig())) return;
      checkDesktop(WATCH_MSG);
    }, 900);
    ['focus', 'visibilitychange'].forEach(function (ev) {
      window.addEventListener(ev, function () { if (!document.hidden) checkDesktop(WATCH_MSG); });
    });
  }

  async function doRefresh() {
    if (state.busy) return;
    beginBusy('正在读取桌面…');
    barFlash = '';
    syncStrip();
    paint();
    try {
      var data = await invoke('scan_desktop');
      setScan(data);
      state.applied = false;
      state.appliedSig = '';
      rebuildIcons();
      syncStrip();
      renderRules();
      paint();
      maybePinHint();
      announce('已重新扫描桌面，共 ' + ITEMS.length + ' 个图标。');
    } catch (err) {
      endBusy();
      barFlash = '扫描失败：' + errText(err);
      syncStrip();
      paint();
      announce(barFlash);
    }
  }

  async function doApply() {
    if (state.busy || applying || !scan || !ITEMS.length) return;
    applying = true;
    try {
      await doApplyInner();
    } finally {
      applying = false;
    }
  }

  async function doApplyInner() {
    // 桌面网格可能刚变化（缩放 / 分辨率 / 图标大小）：先用最新网格核对一遍，避免拿旧网格把图标摆出屏幕
    try {
      var m = await invoke('desk_metrics');
      if (metricSig(m) !== scanSig(scan)) {
        await autoRescan('桌面网格刚发生变化，已按新的网格刷新预览，请确认后再点整理。');
        return;
      }
    } catch (err) { /* 取不到指标时继续用已有扫描；后端仍会逐项校验是否越界 */ }

    var L = computeLayout();
    lastLayout = L;
    if (L.overflow) {
      barFlash = '当前网格放不下全部图标，请把桌面图标调小一些，或减少桌面上的图标。';
      paint();
      announce(barFlash);
      return;
    }
    var grid = scan.grid, work = scan.work;
    var moves = [];
    var outOfBounds = 0;
    activeOrder().forEach(function (rid) {
      (L.groups[rid] || []).forEach(function (it) {
        var p = L.pos.get(it.id);
        if (!p) return;
        var x = Math.round(p.x), y = Math.round(p.y);
        if (x < 0 || y < 0 || x + grid.cw > work.w || y + grid.ch > work.h) { outOfBounds++; return; }
        moves.push({ index: it.index, name: it.name, x: x, y: y });
      });
    });
    if (!moves.length) return;
    if (outOfBounds > 0) {
      barFlash = '有 ' + outOfBounds + ' 个图标的目标位置会超出屏幕，已取消整理，请重新扫描后再试。';
      paint();
      announce(barFlash);
      return;
    }

    beginBusy('正在按规则落位…', true);
    barFlash = '';
    paint();
    try {
      var res = await invoke('apply_layout', { moves: moves });
      // 重新扫描：拿到网格吸附后的真实坐标与可能变化过的网格原点
      var data = await invoke('scan_desktop');
      setScan(data, res.snapshot);
      state.applied = true;
      state.appliedSig = stateSig();
      state.view = 'after';
      var d = new Date();
      var p2 = function (n) { return String(n).length < 2 ? '0' + n : String(n); };
      stampTime.textContent = (d.getMonth() + 1) + '.' + d.getDate() + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
      // P2-1 · 小钤本体只留「已整理」，时间在悬停 title 呈现
      var stampEl = document.getElementById('stamp');
      if (stampEl) stampEl.title = '已整理 · ' + stampTime.textContent;
      barFlash = '';
      if (res.mismatched > 0) barFlash = '有 ' + res.mismatched + ' 个图标没能摆到预期位置，桌面可能刚发生变化，可以重新扫描后再试。';
      if (res.warning) barFlash = (barFlash ? barFlash + ' ' : '') + res.warning;
      rebuildIcons();
      syncStrip();
      renderRules();
      dismissOnboard();
      paint();
      await loadHistory();
      var msg = '已整理 ' + ITEMS.length + ' 个图标，桌面按新顺序排好了。可以随时撤销。';
      if (res.autoArrangeCleared) msg += ' 已关闭桌面的自动排列图标。';
      announce(msg + (barFlash ? ' ' + barFlash : ''));
    } catch (err) {
      endBusy();
      barFlash = '整理失败：' + errText(err);
      syncStrip();
      paint();
      announce(barFlash);
    }
  }

  async function doUndo() {
    if (state.busy) return;
    beginBusy('正在还原桌面…');
    barFlash = '';
    paint();
    try {
      await invoke('undo_layout');
      await loadHistory();
      var data = await invoke('scan_desktop');
      setScan(data);
      state.applied = false;
      state.appliedSig = '';
      state.view = 'before';
      barFlash = '已还原到整理前的样子。';
      rebuildIcons();
      syncStrip();
      renderRules();
      paint();
      announce('已还原到整理前的样子。');
    } catch (err) {
      endBusy();
      barFlash = '撤销失败：' + errText(err);
      syncStrip();
      paint();
      announce(barFlash);
    }
  }

  // ── 静态交互绑定 ────────────────────────────────────────────────
  function closestIcon(t) {
    return t && t.closest ? t.closest('.icon') : null;
  }
  canvas.addEventListener('mouseover', function (e) {
    var el = closestIcon(e.target);
    if (el && canvas.contains(el)) showIconTip(el);
  });
  canvas.addEventListener('mouseout', function (e) {
    var el = closestIcon(e.target);
    if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) hideIconTip();
  });
  canvas.addEventListener('focusin', function (e) {
    var el = closestIcon(e.target);
    if (el) showIconTip(el);
  });
  canvas.addEventListener('focusout', function (e) {
    var el = closestIcon(e.target);
    if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) hideIconTip();
  });
  if (surfaceView) surfaceView.addEventListener('scroll', hideIconTip, { passive: true });
  // P1-5 · 左栏滚动迹象：还能往下滚时底部渐隐，滚到底自动让位给内容
  function syncRulesFade() {
    if (!rulesPanel) return;
    var can = rulesPanel.scrollHeight > rulesPanel.clientHeight + 1;
    rulesPanel.classList.toggle('is-scrollable', can);
    rulesPanel.classList.toggle('is-at-end', can && rulesPanel.scrollTop + rulesPanel.clientHeight >= rulesPanel.scrollHeight - 2);
  }
  if (rulesPanel) {
    rulesPanel.addEventListener('scroll', syncRulesFade, { passive: true });
    window.addEventListener('resize', syncRulesFade);
    if (window.ResizeObserver) {
      var fadeRO = new ResizeObserver(syncRulesFade);
      fadeRO.observe(rulesPanel);
      fadeRO.observe(ruleList);
      fadeRO.observe(historyBox);
    }
  }
  addBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    if (state.popOpen) { closePop(false); return; }
    if (state.aboutOpen) { state.aboutOpen = false; syncAbout(); }
    if (window.__desksortTheme && window.__desksortTheme.closeMenu) window.__desksortTheme.closeMenu();
    popReturn = addBtn;
    state.editingRule = null;
    state.popOpen = true;
    syncPop();
  });
  document.addEventListener('click', function (e) {
    if (state.popOpen && !(e.target instanceof Element ? e.target.closest('.add-wrap') : null)) {
      closePop(false);
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (confirmPending) { clearConfirm(); return; }
      if (state.aboutOpen) { state.aboutOpen = false; syncAbout(); return; }
      if (state.popOpen) { closePop(true); return; }
      clearFocus();
      return;
    }
    // Ctrl/⌘+Z：撤销整理（与左下角「撤销整理」按钮等价）。
    // 若焦点在输入控件里则不拦截，交给控件自己处理。
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
      var t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (state.aboutOpen) return;
      if (!undoBtn.disabled) { e.preventDefault(); doUndo(); }
    }
    // 关于弹层是模态：Tab 在卡片内循环，不让焦点跑到被遮住的界面上
    if (state.aboutOpen && e.key === 'Tab' && aboutCard) {
      var f = aboutCard.querySelectorAll('button, summary, [href], [tabindex]:not([tabindex="-1"])');
      var list = Array.prototype.slice.call(f).filter(function (el) { return !el.disabled && el.offsetParent !== null; });
      if (!list.length) return;
      var first = list[0], last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  document.querySelectorAll('.scene').forEach(function (b) {
    b.addEventListener('click', function () {
      var sc = b.dataset.scene;
      if (state.scene === sc) return;
      state.scene = sc;
      state.expanded = null;
      state.popOpen = false;
      barFlash = '';
      syncScenes();
      renderRules();
      paint();
      saveConfig();
      announce('已切到「' + SCENE_NAME[sc] + '」场景。');
    });
  });
  tglBefore.addEventListener('click', function () {
    if (state.view === 'before') return;
    state.view = 'before';
    barFlash = '';
    syncToggle();
    paint();
  });
  tglAfter.addEventListener('click', function () {
    if (state.view === 'after') return;
    state.view = 'after';
    barFlash = '';
    syncToggle();
    paint();
    maybePinHint();
  });
  zoneSwitch.addEventListener('click', function () {
    state.showZones = !state.showZones;
    syncStrip();
    saveConfig();
  });
  document.querySelectorAll('.spacing button').forEach(function (b) {
    b.addEventListener('click', function () {
      if (b.dataset.gap) {
        if (state.gap === b.dataset.gap) return;
        state.gap = b.dataset.gap;
      } else if (b.dataset.fit) {
        if (state.fit === b.dataset.fit) return;
        state.fit = b.dataset.fit;
      } else if (b.dataset.dir) {
        if (state.direction === b.dataset.dir) return;
        state.direction = b.dataset.dir;
      } else if (b.dataset.pos) {
        if (state.position === b.dataset.pos) return;
        state.position = b.dataset.pos;
      }
      barFlash = '';
      syncStrip();
      paint();
      saveConfig();
    });
  });
  ctaBtn.addEventListener('click', function () { if (!ctaBtn.disabled) doApply(); });
  undoBtn.addEventListener('click', function () { if (!undoBtn.disabled) doUndo(); });

  // ── 关于 ────────────────────────────────────────────────────────
  var aboutBtn = document.getElementById('aboutBtn');
  var aboutMask = document.getElementById('aboutMask');
  var aboutClose = document.getElementById('aboutClose');
  var aboutCard = document.getElementById('aboutCard');
  var aboutReturnFocus = null;

  function syncAbout() {
    var open = !!state.aboutOpen;
    aboutMask.hidden = !open;
    // 关于弹层是模态：遮住并冻结底层界面，Tab 不会跑回规则/预览/主题入口
    if (app) app.inert = open;
    aboutBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      aboutReturnFocus = document.activeElement;
      aboutCard.scrollTop = 0;
      var body = aboutCard.querySelector('.about-body');
      if (body) body.scrollTop = 0;
      aboutClose.focus();
    } else if (aboutReturnFocus && aboutReturnFocus.focus) {
      try { aboutReturnFocus.focus(); } catch (err) { /* 忽略 */ }
      aboutReturnFocus = null;
    }
  }

  // 供主题菜单调用：收起其它弹层，保证「主题菜单 / 自建规则 / 关于」三者互斥
  window.__desksortUI = {
    closeOverlays: function (except) {
      if (except !== 'pop' && state.popOpen) closePop(false);
      if (except !== 'about' && state.aboutOpen) {
        state.aboutOpen = false;
        syncAbout();
      }
    }
  };

  if (onboardClose) onboardClose.addEventListener('click', function () { dismissOnboard(); });

  aboutBtn.addEventListener('click', function () {
    if (state.popOpen) closePop(false);
    if (window.__desksortTheme && window.__desksortTheme.closeMenu) window.__desksortTheme.closeMenu();
    state.aboutOpen = true;
    syncAbout();
    announce('已打开关于页。');
  });
  aboutClose.addEventListener('click', function () {
    state.aboutOpen = false;
    syncAbout();
  });
  aboutMask.addEventListener('mousedown', function (e) {
    if (e.target === aboutMask) { state.aboutOpen = false; syncAbout(); }
  });
  var aboutReonboard = document.getElementById('aboutReonboard');
  if (aboutReonboard) aboutReonboard.addEventListener('click', function () {
    // P1-3 · 先收起关于（否则 inert 的主界面把上手条挡在遮罩后面，看起来像没反应），
    // 再叫回上手条、滚到可见处，并把焦点交给它的关闭按钮。
    state.aboutOpen = false;
    syncAbout();
    if (window.__desksortOnboard) window.__desksortOnboard.reset();
    if (onboard && !onboard.hidden) {
      try { onboard.scrollIntoView({ block: 'nearest' }); } catch (err) { /* 忽略 */ }
      if (onboardClose) onboardClose.focus();
    }
    announce('已重新显示三步上手提示。');
  });

  // 关于页版本号以安装包为准（Tauri 运行时读取）；浏览器预览沿用 HTML 里的静态回退
  if (TAURI && TAURI.app && TAURI.app.getVersion) {
    TAURI.app.getVersion().then(function (v) {
      var el = document.getElementById('appVersion');
      if (el && v) el.textContent = 'v' + v;
    }).catch(function () { /* 忽略 */ });
  }

  // 窗口控制（Tauri 内才生效）
  if (TAURI && TAURI.window && TAURI.window.getCurrentWindow) {
    try {
      var win = TAURI.window.getCurrentWindow();
      var minBtn = document.getElementById('minBtn');
      var maxBtn = document.getElementById('maxBtn');
      var closeBtn = document.getElementById('closeBtn');
      if (minBtn) minBtn.addEventListener('click', function () { win.minimize(); });
      if (maxBtn) maxBtn.addEventListener('click', function () { win.toggleMaximize(); });
      if (closeBtn) closeBtn.addEventListener('click', function () { win.close(); });
    } catch (err) { /* 浏览器预览时忽略 */ }
  }

  // ── 启动 ────────────────────────────────────────────────────────
  initStage();
  syncToggle();
  syncScenes();
  renderRules();
  syncStrip();

  (async function boot() {
    // 先恢复上次保存的偏好，再画第一帧，避免闪一下默认设置
    try {
      applyConfig(await invoke('load_config'));
    } catch (err) { /* 首次启动或后端暂不可用时沿用默认值 */ }
    syncToggle();
    syncScenes();
    syncOnboard();
    renderRules();
    syncStrip();
    try {
      var data = await invoke('scan_desktop');
      setScan(data);
    } catch (err) {
      endBusy();
      barFlash = '读取桌面失败：' + errText(err);
    }
    rebuildIcons();
    syncStrip();
    renderRules();
    paint();
    syncRulesFade();
    maybePinHint();
    await loadHistory();
    startWatch();
    // R4 · 预览尺度同时取决于可视区宽和高（全览/放大都在框内封顶），两者任一变化都重算
    var viewSize = function () {
      return surfaceView ? [surfaceView.clientWidth, surfaceView.clientHeight] : [canvas.clientWidth, 0];
    };
    var sz0 = viewSize();
    lastW = sz0[0]; lastH = sz0[1];
    var onViewResize = function () {
      var s = viewSize();
      if (!scan) return;
      if (Math.abs(s[0] - lastW) > 0.5 || Math.abs(s[1] - lastH) > 0.5) {
        lastW = s[0]; lastH = s[1];
        paint();
      }
    };
    if (window.ResizeObserver) {
      new ResizeObserver(onViewResize).observe(surfaceView || canvas);
    } else {
      window.addEventListener('resize', onViewResize);
    }
  })();
})();
