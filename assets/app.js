/* ============================================================
 * 鱼盆趋势策略台 · 主逻辑
 * 纯前端实现：东方财富公开接口取日线 -> 计算 MA/偏离率/量比/信号 -> 看板 + 图表
 * ============================================================ */
(function () {
  'use strict';

  const CFG = window.YP_CONFIG;
  const $ = (s) => document.querySelector(s);

  /* ---------------- 状态 ---------------- */
  const S = {
    params: {
      ma: CFG.maPeriod,
      ma2: CFG.ma2Period,
      vrHigh: CFG.vrHigh,
      vrLow: CFG.vrLow,
      useVr: true
    },
    rows: [],        // 每个标的的计算结果
    group: '全部',
    search: '',
    selected: null,
    view: 'kline',
    boardSort: { key: 'dev', dir: -1 },
    dateDevIndex: null
  };

  /* ---------------- 工具 ---------------- */
  const nf = (n, d) => (n === null || n === undefined || Number.isNaN(n)) ? '—'
    : n.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
  const pf = (n, d = 2) => (n === null || n === undefined || Number.isNaN(n)) ? '—'
    : (n > 0 ? '+' : '') + (n * 100).toFixed(d) + '%';
  const cls = (n) => n > 0 ? 'up' : n < 0 ? 'down' : 'muted';
  const dshort = (ds) => ds ? ds.slice(5) : '';  // 2026-10-16 -> 10-16

  /* ---------------- 指标计算 ---------------- */
  function sma(v, p) {
    const r = new Array(v.length).fill(null);
    let sum = 0;
    for (let i = 0; i < v.length; i++) {
      sum += v[i];
      if (i >= p) sum -= v[i - p];
      if (i >= p - 1) r[i] = sum / p;
    }
    return r;
  }

  function computeIndicators(bars, p) {
    const closes = bars.map(b => b.c);
    const ma = sma(closes, p.ma);
    const ma2 = sma(closes, p.ma2);
    const dev = closes.map((c, i) => (ma[i] ? (c / ma[i] - 1) * 100 : null));

    // 量比：当日成交量 ÷ 前 5 日均量
    const vr = bars.map((b, i) => {
      if (i < 5) return null;
      let s = 0;
      for (let k = i - 5; k < i; k++) s += bars[k].v;
      const avg = s / 5;
      return avg > 0 ? b.v / avg : null;
    });

    // 均线方向：1 上 / -1 下 / 0 平
    const dir = ma.map((v, i) => (v != null && ma[i - 1] != null)
      ? (v > ma[i - 1] ? 1 : v < ma[i - 1] ? -1 : 0) : null);

    // 鱼盆状态机：站上均线且均线向上 -> YES；跌破均线且均线向下 -> NO
    const state = new Array(bars.length).fill(null);
    const events = {};
    let st = null;
    for (let i = 0; i < bars.length; i++) {
      if (ma[i] == null || ma[i - 1] == null) { state[i] = st; continue; }
      const rising = ma[i] > ma[i - 1];
      const falling = ma[i] < ma[i - 1];
      const above = closes[i] > ma[i];
      const below = closes[i] < ma[i];
      if (rising && above) {
        if (st !== 'YES') {
          events[i] = {
            type: 'gold',
            vr: vr[i],
            // 无量比数据（如海外指数无成交量）时自动放行，否则按量比阈值过滤
            valid: vr[i] == null || vr[i] >= p.vrHigh
          };
        }
        st = 'YES';
      } else if (falling && below) {
        if (st !== 'NO') {
          events[i] = {
            type: 'dead',
            vr: vr[i],
            // 无量比数据时自动放行，否则按量比阈值过滤
            valid: vr[i] == null || vr[i] <= p.vrLow
          };
        }
        st = 'NO';
      }
      state[i] = st;
    }
    return { closes, ma, ma2, dev, vr, dir, state, events };
  }

  /* ---------------- 数据层 ---------------- */
  const CACHE_KEY = 'yp_cache_v5'; // v5: 远程快照优先于本地缓存，修复旧缓存覆盖最新交易日的问题
  const FUND_KEY = 'yp_fund_v1';   // 资金 / 份额快照缓存
  const SHARE_HIST_KEY = 'yp_share_hist_v1'; // 份额历史（跨天累计，用于计算每日变动）
  const FLOW_KEY = 'yp_flow_v1';   // 主力资金流日线历史（按需拉取，仅当前选中标的）
  const TREND_DAYS = 22;           // 近一月走势窗口（交易日）

  function loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const o = JSON.parse(raw);
      if (!o || !o.t || Date.now() - o.t > CFG.cacheTTL) return null;
      return o.d;
    } catch (e) { return null; }
  }
  function saveCache(d) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), d }));
    } catch (e) { /* 容量超限则忽略，不影响功能 */ }
  }

  function jsonp(url, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const cb = '__yp_cb_' + Math.random().toString(36).slice(2);
      const sc = document.createElement('script');
      const timer = setTimeout(() => { cleanup(); reject(new Error('jsonp 超时')); }, timeoutMs);
      function cleanup() { clearTimeout(timer); delete window[cb]; sc.remove(); }
      window[cb] = (data) => { cleanup(); resolve(data); };
      sc.onerror = () => { cleanup(); reject(new Error('jsonp 失败')); };
      sc.src = url + '&cb=' + cb;
      document.head.appendChild(sc);
    });
  }

  function buildUrl(secid, lmt) {
    return `${CFG.api}?secid=${secid}&fields1=${CFG.fields1}&fields2=${CFG.fields2}`
      + `&klt=${CFG.klt}&fqt=${CFG.fqt}&end=20500101&lmt=${lmt}`;
  }

  /** 带超时的 fetch，abort 后返回 null 让上层走 jsonp 兜底 */
  async function fetchBarsOnly(sym, lmt, timeoutMs = 12000) {
    const url = buildUrl(sym.secid, lmt) + '&_=' + Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const k = data && data.data && data.data.klines;
      if (!k || !k.length) throw new Error((data && data.data === null) ? '接口无数据' : '数据为空');
      return { bars: k.map(s => {
        const a = s.split(',');
        return { d: a[0], o: +a[1], c: +a[2], h: +a[3], l: +a[4], v: +a[5] || 0, amt: +a[6] || 0 };
      }).filter(b => b.c > 0), name: (data.data && data.data.name) || sym.name };
    } finally { clearTimeout(timer); }
  }

  /** 只走 jsonp（用于 fetch 失败后的第二阶段） */
  async function jsonpBarsOnly(sym, lmt) {
    const url = buildUrl(sym.secid, lmt);
    const data = await jsonp(url);
    const k = data && data.data && data.data.klines;
    if (!k || !k.length) throw new Error((data && data.data === null) ? '接口无数据' : '数据为空');
    return { bars: k.map(s => {
      const a = s.split(',');
      return { d: a[0], o: +a[1], c: +a[2], h: +a[3], l: +a[4], v: +a[5] || 0 };
    }).filter(b => b.c > 0), name: (data.data && data.data.name) || sym.name };
  }

  /* ---------- 腾讯日线源（默认）：跨域稳定，东财不可达时也能出数 ---------- */
  const TENCENT_INDEX_MAP = {
    '100.NDX': 'usIXIC',    // 纳斯达克综合
    '100.NDX100': 'usNDX',  // 纳斯达克100
    '100.SPX': 'usINX'      // 标普500
  };

  function toTencentCode(secid) {
    const p = String(secid).split('.');
    if (p[0] === '1') return 'sh' + p[1];
    if (p[0] === '0') return 'sz' + p[1];
    return TENCENT_INDEX_MAP[secid] || null; // 日经/韩国等暂不支持，回退东财
  }

  async function fetchTencentBars(sym, lmt, timeoutMs = 10000) {
    const code = toTencentCode(sym.secid);
    if (!code) throw new Error('腾讯源不支持该标的');
    // 美股指数必须走 usfqkline，否则只返回当日一根
    const api = code.startsWith('us') ? CFG.tencentApi.replace('/fqkline/', '/usfqkline/') : CFG.tencentApi;
    const url = `${api}?param=${code},day,,,${lmt},qfq&_=${Date.now()}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      const d = j && j.data && j.data[code];
      const arr = d && (d.qfqday || d.day);
      if (!arr || !arr.length) throw new Error('腾讯源无数据');
      const bars = arr.map(a => ({
        d: a[0], o: +a[1], c: +a[2], h: +a[3], l: +a[4],
        v: +a[5] || 0, amt: 0 // 腾讯不返回成交额，后续按 v*100*c 估算
      })).filter(b => b.c > 0);
      if (!bars.length) throw new Error('腾讯源数据为空');
      return { bars, name: sym.name };
    } finally { clearTimeout(timer); }
  }

  /** 统一入口：腾讯源优先（跨域稳定），东财 fetch/jsonp 兜底，自带指数退避重试 */
  async function fetchBars(sym, lmt) {
    let lastErr = null;
    try { return await fetchTencentBars(sym, lmt); }
    catch (e) { lastErr = e; }
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await fetchBarsOnly(sym, lmt); }
      catch (e) { lastErr = e; }
      try { return await jsonpBarsOnly(sym, lmt); }
      catch (e) { lastErr = e; }
      // 指数退避 + 抖动：150~300ms, 600~1200ms
      const backoff = Math.min(400, 100 * Math.pow(2, attempt)) + Math.random() * 150;
      await new Promise(r => setTimeout(r, backoff));
    }
    throw lastErr || new Error('fetch 与 jsonp 均失败');
  }

  /* ---------- 资金 / 份额批量快照 ---------- */
  const numOrNull = (v) => (typeof v === 'number' && isFinite(v)) ? v : null;

  /** 解析 ulist.np 批量结果：{ '1.510300': { mainNet, mainPct } }
   *  注意：ulist 的 f84 并非份额（实测与 stock/get 相差数千倍甚至为负），
   *  份额一律取自 share-history.json / 本地历史 */
  function parseFundBatch(data) {
    const d = data && data.data;
    if (!d || !d.diff) return {};
    let list = d.diff;
    if (!Array.isArray(list)) list = Object.keys(list).map(k => list[k]);
    const map = {};
    list.forEach(it => {
      if (!it) return;
      const mk = it.f13, code = it.f12;
      if (mk == null || code == null) return;
      const mainNet = numOrNull(it.f62);
      const mainPct = numOrNull(it.f184);
      if (mainNet == null) return;
      map[`${mk}.${code}`] = {
        mainNet,
        mainPct: mainPct != null ? mainPct : null
      };
    });
    return map;
  }

  /** 批量拉取一批标的的资金 / 份额（fetch 优先，jsonp 兜底） */
  async function fetchFundBatch(syms, timeoutMs = 12000) {
    if (!syms.length) return {};
    const url = `${CFG.fundApi}?fltt=2&invt=2&secids=${syms.map(s => s.secid).join(',')}`
      + `&fields=${CFG.fundFields}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url + '&_=' + Date.now(), { cache: 'no-store', signal: ctrl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return parseFundBatch(await res.json());
    } catch (e) {
      try { return parseFundBatch(await jsonp(url, timeoutMs)); } catch (e2) { return {}; }
    } finally { clearTimeout(timer); }
  }

  function loadFundCache() {
    try {
      const raw = localStorage.getItem(FUND_KEY);
      if (!raw) return null;
      const o = JSON.parse(raw);
      if (!o || !o.t || Date.now() - o.t > CFG.cacheTTL) return null;
      return o.d;
    } catch (e) { return null; }
  }
  function saveFundCache(d) {
    try { localStorage.setItem(FUND_KEY, JSON.stringify({ t: Date.now(), d })); } catch (e) {}
  }

  function loadShareHist() {
    try { return JSON.parse(localStorage.getItem(SHARE_HIST_KEY)) || {}; } catch (e) { return {}; }
  }
  function saveShareHist(h) {
    S._shareHist = h; // 缓存，避免逐行绘制时重复解析 localStorage
    try { localStorage.setItem(SHARE_HIST_KEY, JSON.stringify(h)); } catch (e) {}
  }

  /** 读取仓库内由 GitHub Actions 每日采集的份额历史（不存在或离线时返回 null） */
  async function loadRemoteShareHistory() {
    try {
      const res = await fetch('data/share-history.json?_=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return null;
      const j = await res.json();
      return (j && j.symbols && typeof j.symbols === 'object') ? j.symbols : null;
    } catch (e) { return null; }
  }

  /** 读取仓库内预置的日线数据（Actions 每日采集），与页面同源，作为行情接口的兜底 */
  async function loadRemoteBars() {
    try {
      const res = await fetch('data/bars.json?_=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return null;
      const j = await res.json();
      if (!j || !j.symbols) return null;
      const out = {};
      Object.keys(j.symbols).forEach(k => {
        const v = j.symbols[k];
        if (!v || !v.b) return;
        out[k] = {
          name: v.n,
          bars: v.b.map(a => ({ d: a[0], o: +a[1], c: +a[2], h: +a[3], l: +a[4], v: +a[5] || 0, amt: 0 }))
        };
      });
      return out;
    } catch (e) { return null; }
  }

  /** 读取仓库内预置的主力资金历史（Actions 每日采集），同源加载 */
  async function loadRemoteFlow() {
    try {
      const res = await fetch('data/fund-flow.json?_=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return null;
      const j = await res.json();
      return (j && j.symbols && typeof j.symbols === 'object') ? j.symbols : null;
    } catch (e) { return null; }
  }

  /** 远端数据优先（同一天以远端为准），本地独有日期保留 */
  function mergeShareHistory(local, remote) {
    Object.keys(remote).forEach(k => {
      const map = {};
      (local[k] || []).forEach(x => { if (x && x.d) map[x.d] = x; });
      (remote[k] || []).forEach(x => { if (x && x.d && x.s) map[x.d] = x; });
      local[k] = Object.keys(map).sort().map(d => map[d]).slice(-160);
    });
  }

  /**
   * 从份额历史中取份额与「上一交易日」的变动。
   * 份额为每日快照，缺口无法回补，因此严格按日线交易日对齐：
   * 只有「数据截止日」和「前一交易日」都有记录时才计算日变动，否则显示 "-"。
   */
  function applyShareChange(secid, hist, bars) {
    const arr = hist[secid] || [];
    if (!arr.length || !bars || !bars.length) return { share: null, chg: null, shareDate: null, prevDate: null };
    const map = {};
    arr.forEach(x => { if (x && x.d) map[x.d] = x.s; });
    const lastDate = bars[bars.length - 1].d;
    const prevDate = bars.length > 1 ? bars[bars.length - 2].d : null;
    // 最新份额：优先取数据截止日，缺失时回退到截止日之前最近的一条（仅展示，不参与日变动）
    let share = map[lastDate] != null ? map[lastDate] : null;
    let shareDate = share != null ? lastDate : null;
    if (share == null) {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i].d <= lastDate) { share = arr[i].s; shareDate = arr[i].d; break; }
      }
    }
    const chg = (shareDate === lastDate && prevDate && map[prevDate] != null)
      ? share - map[prevDate]
      : null;
    return { share, chg, shareDate, prevDate };
  }

  /* ---------- 主力资金流历史（仅当前选中标的按需拉取） ---------- */
  function loadFlowCache() {
    try {
      const raw = localStorage.getItem(FLOW_KEY);
      if (!raw) return {};
      const o = JSON.parse(raw);
      if (!o || !o.t || Date.now() - o.t > CFG.cacheTTL) return {};
      return o.d || {};
    } catch (e) { return {}; }
  }
  function saveFlowCache(d) {
    try { localStorage.setItem(FLOW_KEY, JSON.stringify({ t: Date.now(), d })); } catch (e) {}
  }

  function flowUrl(secid, lmt) {
    return 'https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get'
      + `?secid=${secid}&fields1=f1,f2,f3,f7`
      + '&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65'
      + `&klt=101&lmt=${lmt}`;
  }

  function parseFlow(data) {
    const k = data && data.data && data.data.klines;
    if (!k || !k.length) return null;
    return k.map(s => {
      const a = s.split(',');
      return { d: a[0], v: +a[1] };
    }).filter(x => x.d && isFinite(x.v));
  }

  async function fetchFlow(sym, lmt) {
    const url = flowUrl(sym.secid, lmt);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(url + '&_=' + Date.now(), { cache: 'no-store', signal: ctrl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return parseFlow(await res.json());
    } catch (e) {
      try { return parseFlow(await jsonp(url, 12000)); } catch (e2) { return null; }
    } finally { clearTimeout(timer); }
  }

  /** 按日期构建全站偏离率索引，用于回算历史每日排名 */
  function buildDateDevIndex(rows) {
    const map = {};
    rows.forEach(r => {
      r.bars.forEach((b, i) => {
        const v = r.ind.dev[i];
        if (v == null) return;
        (map[b.d] || (map[b.d] = [])).push({ key: r.key, dev: v });
      });
    });
    return map;
  }

  /* ---------------- 计算汇总行 ---------------- */
  function buildRow(sym, bars, apiName, fund) {
    const ind = computeIndicators(bars, S.params);
    const n = bars.length, L = n - 1;
    const close = bars[L].c;
    const chg = n > 1 ? bars[L].c / bars[L - 1].c - 1 : 0;
    const maV = ind.ma[L], ma2V = ind.ma2[L], dev = ind.dev[L], vr = ind.vr[L];
    const devPrev = L > 0 ? ind.dev[L - 1] : null; // 上一交易日偏离率，用于排名变化对比
    const dir = ind.dir[L], state = ind.state[L];
    let evIdx = -1;
    for (let i = L; i >= 0; i--) if (ind.events[i]) { evIdx = i; break; }
    const ev = evIdx >= 0 ? Object.assign({ i: evIdx, date: bars[evIdx].d }, ind.events[evIdx]) : null;
    const f = fund || {};
    return {
      key: sym.secid, name: sym.name, apiName, group: sym.group, secid: sym.secid,
      bars, ind,
      close, chg, ma: maV, ma2: ma2V, dev, devPrev, vr, dir, state, event: ev,
      belowMa2: ma2V != null && close < ma2V,
      lastDate: bars[L].d,
      // 资金 / 份额：无数据时为 null，页面统一显示 "-"
      share: f.share != null ? f.share : null,
      shareChg: f.shareChg != null ? f.shareChg : null,
      shareDate: f.shareDate != null ? f.shareDate : null,
      sharePrevDate: f.sharePrevDate != null ? f.sharePrevDate : null,
      mainNet: f.mainNet != null ? f.mainNet : null,
      mainPct: f.mainPct != null ? f.mainPct : null,
      mainNetDate: null
    };
  }

  /**
   * 按偏离率计算全站排名（降序：偏离率越高，名次越前），并对比上一交易日排名。
   * 排名范围固定为全部标的，切换分组或排序不影响名次本身。
   * rankChg = 上一交易日名次 − 当前名次，正数表示排名上升。
   */
  function assignDevRanks(rows) {
    function rankBy(field) {
      const map = {};
      const list = rows.filter(r => r[field] != null).sort((a, b) => b[field] - a[field]);
      let lastVal = null, lastRank = 0;
      list.forEach((r, i) => {
        // 偏离率相同则并列同一名次
        if (lastVal != null && Math.abs(r[field] - lastVal) < 1e-9) map[r.key] = lastRank;
        else { map[r.key] = i + 1; lastRank = i + 1; lastVal = r[field]; }
      });
      return map;
    }
    const nowMap = rankBy('dev');
    const prevMap = rankBy('devPrev');
    rows.forEach(r => {
      r.devRank = nowMap[r.key] ?? null;
      r.devRankPrev = prevMap[r.key] ?? null;
      r.rankChg = (r.devRank != null && r.devRankPrev != null) ? r.devRankPrev - r.devRank : null;
    });
    return rows;
  }

  /* ---------------- 加载 ---------------- */
  async function loadAll(force) {
    const bar = $('#statusBadge'), txt = $('#statusText');
    bar.className = 'badge'; bar.textContent = '加载中…';
    $('#refreshBtn').disabled = true; $('#applyBtn').disabled = true;

    const cache = force ? null : loadCache();
    if (cache) {
      txt.textContent = '使用本地缓存，正在计算…';
    } else {
      txt.textContent = `正在从东方财富获取 ${CFG.symbols.length} 个标的的日线与资金数据…`;
    }

    const failed = [];
    const results = [];

    async function runPool(list, workerCount, taskFn) {
      const queue = list.slice();
      const workers = Array.from({ length: workerCount }, async () => {
        while (queue.length) {
          const item = queue.shift();
          await taskFn(item);
        }
      });
      await Promise.all(workers);
    }

    // 第一阶段：日线。数据优先级：远程最新快照 > 本地缓存 > 实时接口
    const barsMap = {};
    const missList = [];
    // 静态日线兜底：仓库内由 Actions 每日采集，与页面同源，不受行情接口跨域/IP 限制
    const remoteBars = await loadRemoteBars();
    const fillRemote = (sym) => {
      const r = remoteBars && remoteBars[sym.secid];
      if (r && r.bars && r.bars.length) {
        barsMap[sym.secid] = { bars: r.bars, name: r.name || sym.name };
        return true;
      }
      return false;
    };
    const fillCache = (sym) => {
      if (cache && cache[sym.secid] && cache[sym.secid].length) {
        barsMap[sym.secid] = {
          bars: cache[sym.secid],
          name: (cache.__names && cache.__names[sym.secid]) || sym.name
        };
        return true;
      }
      return false;
    };

    // 数据优先级：远程最新快照 > 本地缓存 > 实时接口
    // 关键修复：远程数据必须覆盖本地缓存，否则 6 小时内的旧缓存会让页面一直停留在旧交易日
    CFG.symbols.forEach(sym => {
      if (!force && fillRemote(sym)) return; // 非强制刷新：远程最新快照优先
      if (fillCache(sym)) return;            // 远程缺失时用本地缓存兜底
      missList.push(sym);
    });

    if (missList.length) {
      // 并发 6 个，降低触发行情接口限流的概率；失败的标的回退到预置日线/缓存
      await runPool(missList, 6, async (sym) => {
        try {
          const { bars, name } = await fetchBars(sym, CFG.bars);
          barsMap[sym.secid] = { bars, name };
        } catch (e) {
          if (!fillRemote(sym) && !fillCache(sym)) {
            failed.push(sym.name);
            console.warn('[鱼盆] 抓取失败', sym.name, e.message);
          }
        }
      });
    }

    // 第二阶段：资金 / 份额（批量接口，每批 50 个；取不到即降级为 "-"，不影响主流程）
    const fundCache = force ? null : loadFundCache();
    const fundMap = Object.assign({}, fundCache || {});
    const fundMiss = CFG.symbols.filter(sym =>
      barsMap[sym.secid] && !fundMap[sym.secid] && !sym.secid.startsWith('100.'));
    if (fundMiss.length) {
      const size = CFG.fundBatchSize || 50;
      for (let i = 0; i < fundMiss.length; i += size) {
        const m = await fetchFundBatch(fundMiss.slice(i, i + size));
        Object.assign(fundMap, m);
      }
      saveFundCache(fundMap);
    }

    // 份额与份额变动均取自份额历史（Actions 每日采集 + 本地记录），不使用行情接口的实时份额
    const shareHist = loadShareHist();
    const remoteHist = await loadRemoteShareHistory();
    if (remoteHist) mergeShareHistory(shareHist, remoteHist);
    CFG.symbols.forEach(sym => {
      const bm = barsMap[sym.secid];
      if (!bm) return;
      const f = fundMap[sym.secid] || {};
      const r = applyShareChange(sym.secid, shareHist, bm.bars);
      f.share = r.share;
      f.shareChg = r.chg;
      f.shareDate = r.shareDate;
      f.sharePrevDate = r.prevDate;
      fundMap[sym.secid] = f;
    });
    saveShareHist(shareHist);

    CFG.symbols.forEach(sym => {
      const bm = barsMap[sym.secid];
      if (bm) results.push(buildRow(sym, bm.bars, bm.name, fundMap[sym.secid]));
    });

    // 保持配置顺序
    const order = {};
    CFG.symbols.forEach((s, i) => order[s.secid] = i);
    results.sort((a, b) => order[a.secid] - order[b.secid]);

    // 主力资金历史：优先使用仓库内 Actions 预取的数据，供行缩略图与详情共用
    // 表格「主力净流入」也改用与数据截止日同一天的历史值，实时快照仅作无历史时的兜底，
    // 避免出现“日涨跌是 12-11、主力净流入却是今天盘中值”的日期错配。
    const remoteFlow = await loadRemoteFlow();
    if (remoteFlow) {
      results.forEach(r => {
        const f = remoteFlow[r.secid];
        if (!f || !f.length) return;
        r.flow = f;
        const hit = r.lastDate ? f.find(x => x.d === r.lastDate) : null;
        if (hit) {
          r.mainNet = hit.v;
          r.mainPct = null;
          r.mainNetDate = hit.d;
        } else {
          r.mainNet = null;
          r.mainPct = null;
          r.mainNetDate = null;
        }
      });
    }

    S.rows = assignDevRanks(results);
    S.dateDevIndex = buildDateDevIndex(results);

    // 缓存原始日线 + 接口真实名称
    if (!cache && results.length) {
      const d = {};
      const names = {};
      results.forEach(r => { d[r.secid] = r.bars; names[r.secid] = r.apiName; });
      d.__names = names;
      saveCache(d);
    }

    $('#refreshBtn').disabled = false; $('#applyBtn').disabled = false;

    // 真实样本区间
    let minD = '', maxD = '';
    results.forEach(r => {
      if (!r.bars.length) return;
      const f = r.bars[0].d, l = r.bars[r.bars.length - 1].d;
      if (!minD || f < minD) minD = f;
      if (!maxD || l > maxD) maxD = l;
    });
    // 数据截止日取“多数标的的最后一个交易日”，而不是简单取最大值：
    // 日经/韩国KOSPI、美股等交易时区不同，个别标的可能已含“今天”的行情，
    // 直接取最大值会让看板显示成本机当前日期，与主体标的的真实日涨跌日期不一致。
    const dateVotes = {};
    results.forEach(r => {
      if (r.lastDate) dateVotes[r.lastDate] = (dateVotes[r.lastDate] || 0) + 1;
    });
    let dataDate = '', bestVote = 0;
    Object.keys(dateVotes).forEach(d => {
      if (dateVotes[d] > bestVote || (dateVotes[d] === bestVote && d > dataDate)) {
        bestVote = dateVotes[d]; dataDate = d;
      }
    });
    // 北京时间（与浏览器所在时区无关），用于判断当日行情是否已收盘
    const bjNow = new Date(Date.now() + 8 * 3600 * 1000);
    const todayStr = bjNow.toISOString().slice(0, 10);
    const bjMinutes = bjNow.getUTCHours() * 60 + bjNow.getUTCMinutes();
    const intraday = dataDate === todayStr && bjMinutes < 15 * 60 + 5;

    if (!results.length) {
      bar.className = 'badge err';
      bar.textContent = '加载失败';
      txt.textContent = '未能获取任何数据，请检查网络或稍后重试（部分网络环境可能无法直连行情接口）。';
    } else if (failed.length) {
      bar.className = 'badge warn';
      bar.textContent = `部分成功`;
      txt.textContent = `${results.length} 个成功，${failed.length} 个失败：${failed.join('、')}`
        + (dataDate ? ` · 数据截至 ${dataDate}` : '');
    } else {
      bar.className = 'badge';
      bar.textContent = '数据就绪';
      txt.textContent = `共 ${results.length} 个标的 · 数据截至 ${dataDate || maxD}`
        + (intraday ? ' · 含当日未收盘数据（量比/偏离率为盘中暂算值）' : '');
    }

    $('#footNote').textContent = dataDate
      ? `样本区间：${minD} ~ ${dataDate}（日线，前复权，来源：东方财富公开行情接口）`
      : '';

    renderGroupbar();
    renderBoard();
    if (S.selected && S.rows.some(r => r.key === S.selected)) renderDetail();
    else { S.selected = null; $('#detailPanel').hidden = true; $('#trendPanel').hidden = true; }
  }

  /* ---------------- 分组标签 ---------------- */
  function renderGroupbar() {
    const gb = $('#groupbar');
    const list = ['全部'].concat(CFG.groups);
    gb.innerHTML = list.map(g => `<button data-g="${g}" class="${S.group === g ? 'active' : ''}">${g}</button>`).join('');
  }

  /* ---------------- 看板表 ---------------- */
  const BOARD_COLS = [
    { key: 'name', label: '名称', txt: true },
    { key: 'close', label: '收盘' },
    { key: 'chg', label: '日涨跌' },
    { key: 'ma', label: `MA${''}` },   // 标签在渲染时补周期数字
    { key: 'ma2', label: 'MA2' },
    { key: 'dev', label: '偏离率' },
    { key: 'devRank', label: '排名' },
    { key: 'rankChg', label: '排名变化' },
    { key: 'vr', label: '量比' },
    { key: 'shareChg', label: '份额变动(亿份)' },
    { key: 'mainNet', label: '主力净流入(亿)' },
    { key: 'dir', label: '均线方向', txt: true },
    { key: 'state', label: '信号', txt: true },
    { key: 'event', label: '最近信号', txt: true },
    { key: 'belowMa2', label: '防线' },
    { key: 'spark', label: '近一月', txt: true }
  ];

  function renderBoard() {
    const head = $('#boardHead'), body = $('#boardBody');
    const cols = BOARD_COLS.map(c => {
      if (c.key === 'ma') return { ...c, label: `MA${S.params.ma}` };
      if (c.key === 'ma2') return { ...c, label: `MA${S.params.ma2}` };
      return c;
    });
    head.innerHTML = '<tr>' + cols.map(c => {
      if (c.key === 'spark') return '<th class="txt spark-th">近一月</th>';
      const on = S.boardSort.key === c.key;
      const arrow = on ? (S.boardSort.dir === -1 ? ' ▼' : ' ▲') : '';
      const cl = c.txt ? 'txt' : '';
      return `<th class="${cl}" data-k="${c.key}">${c.label}<span class="arrow">${arrow}</span></th>`;
    }).join('') + '</tr>';

    let rows = S.rows.filter(r => (S.group === '全部' || r.group === S.group));
    if (S.search) {
      const q = S.search.toLowerCase();
      rows = rows.filter(r => r.name.toLowerCase().includes(q) || (r.apiName || '').toLowerCase().includes(q));
    }

    const k = S.boardSort.key, dir = S.boardSort.dir;
    rows = rows.slice().sort((a, b) => {
      let va, vb;
      if (k === 'event') { va = a.event ? a.event.date : ''; vb = b.event ? b.event.date : ''; return va < vb ? -dir : va > vb ? dir : 0; }
      if (k === 'name' || k === 'state' || k === 'dir') {
        va = String(a[k] ?? ''); vb = String(b[k] ?? '');
        return va < vb ? -dir : va > vb ? dir : 0;
      }
      va = a[k] ?? -1e9; vb = b[k] ?? -1e9;
      if (k === 'belowMa2') { va = a.belowMa2 ? 1 : 0; vb = b.belowMa2 ? 1 : 0; }
      // 排名类字段：无值排末尾（排名越小越好）
      if (k === 'devRank' || k === 'rankChg') {
        va = a[k] == null ? 1e9 : a[k];
        vb = b[k] == null ? 1e9 : b[k];
      }
      // 资金 / 份额：无数据一律排末尾
      if (k === 'shareChg' || k === 'mainNet') {
        va = a[k] == null ? 1e9 : a[k];
        vb = b[k] == null ? 1e9 : b[k];
      }
      return (va - vb) * dir;
    });

    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="15" class="txt muted" style="padding:22px 14px">暂无数据</td></tr>';
      return;
    }

    body.innerHTML = rows.map(r => {
      const dirTxt = r.dir === 1 ? '<span class="up">↑ 向上</span>' : r.dir === -1 ? '<span class="down">↓ 向下</span>' : '<span class="muted">→ 走平</span>';
      const stTag = r.state === 'YES'
        ? '<span class="tag yes">YES 多</span>'
        : r.state === 'NO' ? '<span class="tag no">NO 空</span>' : '<span class="tag gray">—</span>';
      let evHtml = '<span class="muted">—</span>';
      if (r.event) {
        const t = r.event.type === 'gold' ? '<span class="tag gold">金叉</span>' : '<span class="tag dead">死叉</span>';
        const v = r.event.valid ? '<span class="tag valid">有效</span>' : '<span class="tag gray">未确认</span>';
        evHtml = `${t}<span class="muted" style="margin-left:6px">${dshort(r.event.date)}</span> ${v}`;
      }
      const devBar = r.dev == null ? '' : (() => {
        const w = Math.min(Math.abs(r.dev) / 25, 1) * 50;
        const side = r.dev >= 0 ? `left:50%;width:${w}%` : `right:50%;width:${w}%`;
        const c = r.dev >= 0 ? 'pos' : 'neg';
        return `<span class="devbar"><span class="bar"><i class="${c}" style="${side}"></i></span>`;
      })();
      const devCell = `${devBar}${nf(r.dev, 2)}%${r.dev == null ? '' : '</span>'}`;
      const rankCell = r.devRank == null ? '<span class="muted">—</span>' : `${r.devRank}`;
      let chgCell = '<span class="muted">—</span>';
      if (r.rankChg != null) {
        if (r.rankChg > 0) chgCell = `<span class="up">↑ ${r.rankChg}</span>`;
        else if (r.rankChg < 0) chgCell = `<span class="down">↓ ${-r.rankChg}</span>`;
        else chgCell = '<span class="muted">持平</span>';
      }
      const rankTitle = r.devRank == null ? ''
        : ` title="当前第 ${r.devRank} 名 · 上一交易日第 ${r.devRankPrev ?? '—'} 名"`;
      // 份额变动：无数据或首日无历史均显示 "-"
      const shareChgCell = r.shareChg == null
        ? '<span class="muted">-</span>'
        : `<span class="${cls(r.shareChg)}">${nf(r.shareChg / 1e8, 2)}</span>`;
      const shareChgTitle = r.shareChg == null
        ? (r.share == null
          ? ' title="暂无份额数据"'
          : ` title="最新份额 ${nf(r.share / 1e8, 2)} 亿份（${r.shareDate || '—'}）· 缺少 ${r.sharePrevDate || '上一交易日'} 的记录，暂不计算日变动"`)
        : ` title="最新份额 ${nf(r.share / 1e8, 2)} 亿份（${r.shareDate}）· 较上一交易日 ${nf(r.shareChg / 1e8, 2)} 亿份"`;
      // 主力净流入：无数据（如境外指数）显示 "-"
      const mainCell = r.mainNet == null
        ? '<span class="muted">-</span>'
        : `<span class="${cls(r.mainNet)}">${nf(r.mainNet / 1e8, 2)}</span>`;
      const mainTitle = r.mainNet == null
        ? ' title="该标的暂无主力资金数据"'
        : (r.mainNetDate
          ? ` title="主力净流入 ${nf(r.mainNet / 1e8, 2)} 亿元（${r.mainNetDate}，与日线截止日一致）"`
          : ` title="主力净流入 ${nf(r.mainNet / 1e8, 2)} 亿元（实时快照，非收盘值）${r.mainPct == null ? '' : ' · 净占比 ' + nf(r.mainPct, 2) + '%'}"`);
      return `<tr data-k="${r.key}" class="${S.selected === r.key ? 'selected' : ''}">
        <td class="txt"><b>${r.name}</b></td>
        <td class="num">${nf(r.close, r.close < 20 ? 3 : 2)}</td>
        <td class="num ${cls(r.chg)}">${pf(r.chg)}</td>
        <td class="num">${nf(r.ma, 2)}</td>
        <td class="num">${nf(r.ma2, 2)}</td>
        <td class="num ${cls(r.dev)}">${devCell}</td>
        <td class="num">${rankCell}</td>
        <td class="num"${rankTitle}>${chgCell}</td>
        <td class="num">${nf(r.vr, 2)}</td>
        <td class="num"${shareChgTitle}>${shareChgCell}</td>
        <td class="num"${mainTitle}>${mainCell}</td>
        <td class="txt">${dirTxt}</td>
        <td class="txt">${stTag}</td>
        <td class="txt">${evHtml}</td>
        <td>${r.ma2 == null ? '<span class="tag gray">—</span>' : r.belowMa2 ? '<span class="tag warn">跌破</span>' : '<span class="tag gray">守住</span>'}</td>
        <td class="spark-cell"><canvas class="row-spark" data-key="${r.key}"></canvas></td>
      </tr>`;
    }).join('');

    requestAnimationFrame(paintRowSparks);
  }

  /* ---------------- 行内近一月缩略图 ---------------- */
  const ROW_SPARK_DAYS = 22;

  /** 组装单行 4 个指标近一月序列：收盘、量比、份额、主力净流入 */
  function rowSparkItems(r) {
    const n = r.bars.length;
    const from = Math.max(0, n - ROW_SPARK_DAYS);
    const idxs = [];
    for (let i = from; i < n; i++) idxs.push(i);
    const dates = idxs.map(i => r.bars[i].d);
    const flowVals = flowSeries(r, dates) || dates.map(() => null);
    const shareVals = shareSeries(r.secid, dates);
    return [
      { k: '收盘', v: idxs.map(i => r.bars[i].c), c: BRAND },
      { k: '量比', v: idxs.map(i => r.ind.vr[i]), c: BRAND },
      { k: '份额', v: shareVals.map(x => (x == null ? null : x / 1e8)), c: BRAND },
      { k: '主力净流入', v: flowVals.map(x => (x == null ? null : x / 1e8)), c: BRAND, zero: true }
    ];
  }

  /** 在一张 canvas 上横向平铺 9 个迷你折线图 */
  function drawRowSpark(cv, r) {
    const rect = cv.getBoundingClientRect();
    const W = Math.max(200, Math.round(rect.width || 480));
    const H = Math.max(10, Math.round(rect.height || 23));
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const items = rowSparkItems(r);
    const gap = 16;
    const cellW = (W - gap * (items.length - 1)) / items.length;
    const labelH = 11;
    const plotH = H - labelH - 2;
    const family = getComputedStyle(document.body).fontFamily;

    items.forEach((it, k) => {
      const x0 = k * (cellW + gap);
      ctx.fillStyle = TXT3;
      ctx.font = '9px ' + family;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(it.k, x0 + 1, 0);

      const pts = [];
      it.v.forEach((v, i) => { if (v != null && isFinite(v)) pts.push({ i, v }); });
      if (pts.length < 2) return;

      let lo = Math.min.apply(null, pts.map(p => p.v));
      let hi = Math.max.apply(null, pts.map(p => p.v));
      if (lo === hi) { lo -= 1; hi += 1; }
      const pad = (hi - lo) * 0.12;
      lo -= pad; hi += pad;
      const X = i => x0 + 1 + (it.v.length > 1 ? i / (it.v.length - 1) : 0) * (cellW - 2);
      const Y = v => it.invert
        ? labelH + 1 + (v - lo) / (hi - lo) * plotH
        : labelH + 1 + plotH - (v - lo) / (hi - lo) * plotH;

      if (it.zero && lo < 0 && hi > 0) {
        const y0 = Y(0);
        ctx.strokeStyle = LINE; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x0, y0 + .5); ctx.lineTo(x0 + cellW, y0 + .5); ctx.stroke();
      }

      const lastVal = pts[pts.length - 1].v;
      ctx.strokeStyle = it.track ? (lastVal >= 0 ? UP : DOWN) : (it.c || BRAND);
      ctx.lineWidth = 1;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let started = false;
      it.v.forEach((v, i) => {
        if (v == null || !isFinite(v)) { started = false; return; }
        const x = X(i), y = Y(v);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      });
      ctx.stroke();
    });
  }

  /** 批量绘制当前可见行的缩略图 */
  function paintRowSparks() {
    const body = $('#boardBody');
    if (!body) return;
    body.querySelectorAll('canvas.row-spark').forEach(cv => {
      const r = S.rows.find(x => x.key === cv.dataset.key);
      if (!r) return;
      try { drawRowSpark(cv, r); } catch (e) { /* 单行失败不影响其他行 */ }
    });
  }

  /* ---------------- 图表 ---------------- */
  let chartModel = null;
  let hoverIdx = null;

  function fit(cv) {
    const dpr = window.devicePixelRatio || 1;
    const r = cv.getBoundingClientRect();
    cv.width = Math.max(1, Math.round(r.width * dpr));
    cv.height = Math.max(1, Math.round(r.height * dpr));
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    return { ctx, w: r.width, h: r.height };
  }

  const CARD = '#FFFFFF', LINE = '#E4E6EB', TXT3 = '#8A90A0', TXT2 = '#5A6070';
  const UP = '#E0322B', DOWN = '#12A150', BRAND = '#2E6BE6', WARN = '#E58B0A';

  function drawGrid(ctx, x0, y0, x1, y1, rows) {
    ctx.strokeStyle = LINE; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= rows; i++) {
      const y = y0 + (y1 - y0) * i / rows;
      ctx.moveTo(x0, y + .5); ctx.lineTo(x1, y + .5);
    }
    ctx.stroke();
  }

  function renderChart() {
    const cv = $('#detailChart');
    if (!chartModel) return;
    if (chartModel.kind === 'kline') drawKline(cv, chartModel, hoverIdx);
    else drawDev(cv, chartModel, hoverIdx);
    updateReadout();
  }

  function windowRange(n, count) {
    count = Math.min(count || n, n);
    return { s: n - count, e: n, cnt: count };
  }

  function drawKline(cv, m, hover) {
    const { ctx, w, h } = fit(cv);
    const bars = m.bars, ma = m.ind.ma, ma2 = m.ind.ma2;
    const { s, e, cnt } = windowRange(bars.length, m.count);
    const padL = 6, padR = 58, padT = 22, padB = 24;
    const plotW = w - padL - padR, plotH = h - padT - padB;

    let lo = Infinity, hi = -Infinity;
    for (let i = s; i < e; i++) {
      if (bars[i].l < lo) lo = bars[i].l;
      if (bars[i].h > hi) hi = bars[i].h;
      [ma, ma2].forEach(arr => { const v = arr[i]; if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; } });
    }
    const padv = (hi - lo) * 0.06 || 1;
    lo -= padv; hi += padv;

    const bw = plotW / cnt;
    const X = i => padL + (i - s + 0.5) * bw;
    const Y = p => padT + (hi - p) / (hi - lo) * plotH;

    drawGrid(ctx, padL, padT, padL + plotW, padT + plotH, 4);
    ctx.font = '11px ' + getComputedStyle(document.body).fontFamily;
    ctx.fillStyle = TXT3; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const y = padT + plotH * i / 4;
      const p = hi - (hi - lo) * i / 4;
      ctx.fillText(p >= 1000 ? p.toFixed(0) : p.toFixed(2), padL + plotW + 6, y);
    }

    // 蜡烛
    const bodyW = Math.max(1, bw * 0.62);
    for (let i = s; i < e; i++) {
      const b = bars[i], x = X(i);
      const up = b.c >= b.o;
      ctx.strokeStyle = up ? UP : DOWN;
      ctx.fillStyle = up ? CARD : DOWN;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, Y(b.h)); ctx.lineTo(x, Y(b.l));
      ctx.stroke();
      const y1 = Y(Math.max(b.o, b.c)), y2 = Y(Math.min(b.o, b.c));
      const bh = Math.max(1, y2 - y1);
      ctx.fillRect(x - bodyW / 2, y1, bodyW, bh);
      ctx.strokeRect(x - bodyW / 2 + .5, y1 + .5, Math.max(1, bodyW - 1), Math.max(1, bh - 1));
    }

    // 均线
    [[ma, BRAND], [ma2, WARN]].forEach(([arr, color]) => {
      ctx.strokeStyle = color; ctx.lineWidth = 1.4; ctx.beginPath();
      let started = false;
      for (let i = s; i < e; i++) {
        if (arr[i] == null) { started = false; continue; }
        const x = X(i), y = Y(arr[i]);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
    });

    // 信号标记（有效信号）
    for (let i = s; i < e; i++) {
      const ev = m.ind.events[i];
      if (!ev || !ev.valid) continue;
      const x = X(i), b = bars[i];
      const buy = ev.type === 'gold';
      const y = buy ? Y(b.l) + 12 : Y(b.h) - 12;
      ctx.fillStyle = buy ? UP : DOWN;
      ctx.beginPath();
      if (buy) { ctx.moveTo(x, y - 6); ctx.lineTo(x - 5, y + 4); ctx.lineTo(x + 5, y + 4); }
      else { ctx.moveTo(x, y + 6); ctx.lineTo(x - 5, y - 4); ctx.lineTo(x + 5, y - 4); }
      ctx.closePath(); ctx.fill();
    }

    // 图例
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillStyle = BRAND; ctx.fillText(`MA${S.params.ma}`, padL + 4, 4);
    ctx.fillStyle = WARN; ctx.fillText(`MA${S.params.ma2}`, padL + 58, 4);

    // x 轴日期
    ctx.fillStyle = TXT3; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    const ticks = 5;
    for (let t = 0; t < ticks; t++) {
      const i = Math.round(s + (cnt - 1) * t / (ticks - 1));
      ctx.fillText(dshort(bars[i].d), X(i), h - 6);
    }

    // 悬停
    if (hover != null && hover >= s && hover < e) {
      const x = X(hover);
      ctx.strokeStyle = 'rgba(46,107,230,.45)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH); ctx.stroke();
    }
  }

  function drawDev(cv, m, hover) {
    const { ctx, w, h } = fit(cv);
    const bars = m.bars, dev = m.ind.dev;
    const { s, e, cnt } = windowRange(bars.length, m.count);
    const padL = 6, padR = 46, padT = 16, padB = 24;
    const plotW = w - padL - padR, plotH = h - padT - padB;

    let lo = 0, hi = 0;
    for (let i = s; i < e; i++) { const v = dev[i]; if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    const m0 = Math.max(6, Math.ceil(Math.max(Math.abs(lo), Math.abs(hi)) / 5) * 5);
    lo = -m0; hi = m0;

    const X = i => padL + (i - s + 0.5) * plotW / cnt;
    const Y = v => padT + (hi - v) / (hi - lo) * plotH;

    // 过热 / 超跌 区
    const bands = [[10, 20], [-20, -10]];
    ctx.fillStyle = 'rgba(224,50,43,.06)';
    ctx.fillRect(padL, Y(m0), plotW, Y(10) - Y(m0));
    ctx.fillStyle = 'rgba(18,161,80,.06)';
    ctx.fillRect(padL, Y(-10), plotW, Y(-m0) - Y(-10));

    drawGrid(ctx, padL, padT, padL + plotW, padT + plotH, 4);
    // 0 线
    ctx.strokeStyle = '#C9CDD6'; ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(padL, Y(0)); ctx.lineTo(padL + plotW, Y(0)); ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = '11px ' + getComputedStyle(document.body).fontFamily;
    ctx.fillStyle = TXT3; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const v = hi - (hi - lo) * i / 4;
      ctx.fillText(v.toFixed(0) + '%', padL + plotW + 6, padT + plotH * i / 4);
    }
    ctx.fillStyle = 'rgba(224,50,43,.55)'; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
    ctx.fillText('过热', padL + plotW - 4, Y(20) - 14);
    ctx.fillStyle = 'rgba(18,161,80,.55)'; ctx.textBaseline = 'bottom';
    ctx.fillText('超跌', padL + plotW - 4, Y(-20) + 14);

    // 偏离率曲线
    ctx.strokeStyle = BRAND; ctx.lineWidth = 1.6; ctx.beginPath();
    let started = false;
    for (let i = s; i < e; i++) {
      if (dev[i] == null) { started = false; continue; }
      const x = X(i), y = Y(dev[i]);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = TXT3; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    for (let t = 0; t < 5; t++) {
      const i = Math.round(s + (cnt - 1) * t / 4);
      ctx.fillText(dshort(bars[i].d), X(i), h - 6);
    }
    if (hover != null && hover >= s && hover < e) {
      const x = X(hover);
      ctx.strokeStyle = 'rgba(46,107,230,.45)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH); ctx.stroke();
      if (dev[hover] != null) { ctx.fillStyle = BRAND; ctx.beginPath(); ctx.arc(x, Y(dev[hover]), 3, 0, 7); ctx.fill(); }
    }
  }

  function updateReadout() {
    const ro = $('#chartReadout');
    if (!chartModel) { ro.innerHTML = ''; return; }
    const { s, e, cnt } = windowRange(chartModel.bars.length, chartModel.count);
    const i = (hoverIdx != null && hoverIdx >= s && hoverIdx < e) ? hoverIdx : e - 1;
    const b = chartModel.bars[i], ind = chartModel.ind;
    const parts = [
      `<span>日期 <b>${b.d}</b></span>`,
      `<span>开 <b>${nf(b.o, b.o < 20 ? 3 : 2)}</b></span>`,
      `<span>高 <b>${nf(b.h, b.h < 20 ? 3 : 2)}</b></span>`,
      `<span>低 <b>${nf(b.l, b.l < 20 ? 3 : 2)}</b></span>`,
      `<span>收 <b>${nf(b.c, b.c < 20 ? 3 : 2)}</b></span>`,
      `<span>MA${S.params.ma} <b>${nf(ind.ma[i], 2)}</b></span>`,
      `<span>MA${S.params.ma2} <b>${nf(ind.ma2[i], 2)}</b></span>`,
      `<span>偏离率 <b>${nf(ind.dev[i], 2)}%</b></span>`,
      `<span>量比 <b>${nf(ind.vr[i], 2)}</b></span>`,
      `<span>状态 <b>${ind.state[i] || '—'}</b></span>`
    ];
    ro.innerHTML = parts.join('');
  }

  /* ---------------- 详情面板 ---------------- */
  function renderDetail() {
    const r = S.rows.find(x => x.key === S.selected);
    if (!r) { $('#detailPanel').hidden = true; $('#trendPanel').hidden = true; return; }
    $('#detailPanel').hidden = false;
    $('#detailTitle').textContent = `${r.name} · 数据截至 ${r.lastDate}`;

    const count = 120;
    chartModel = { kind: S.view === 'dev' ? 'dev' : 'kline', bars: r.bars, ind: r.ind, count };
    hoverIdx = null;
    renderChart();
    renderStats(r);
    renderSparks(r);
    ensureFlowHistory(r);
  }

  function renderStats(r) {
    const el = $('#detailStats');
    const card = (k, v, c) => `<div class="stat"><div class="k">${k}</div><div class="v ${c || ''}">${v}</div></div>`;
    el.innerHTML = [
      card('最新收盘', nf(r.close, r.close < 20 ? 3 : 2), cls(r.chg)),
      card('日涨跌', pf(r.chg), cls(r.chg)),
      card('偏离率(MA' + S.params.ma + ')', nf(r.dev, 2) + '%', cls(r.dev)),
      card('量比', nf(r.vr, 2)),
      card('信号', r.state === 'YES' ? 'YES 多' : r.state === 'NO' ? 'NO 空' : '—', r.state === 'YES' ? 'up' : r.state === 'NO' ? 'down' : ''),
      card('最近信号', r.event ? (r.event.type === 'gold' ? '金叉' : '死叉') + ' ' + dshort(r.event.date) : '—')
    ].join('');
  }

  /* ---------------- 近一月走势小图 ---------------- */
  /** 历史份额绝对值（来自本地按日快照累计，非每日计算出的变动） */
  function shareSeries(secid, dates) {
    const all = S._shareHist || loadShareHist();
    const hist = all[secid] || [];
    const m = {};
    hist.forEach(x => { m[x.d] = x.s; });
    return dates.map(d => (m[d] != null ? m[d] : null));
  }

  function rankSeries(row, dates) {
    const idx = S.dateDevIndex || {};
    return dates.map(d => {
      const list = idx[d];
      if (!list || !list.length) return null;
      const bi = row.bars.findIndex(b => b.d === d);
      const v = bi >= 0 ? row.ind.dev[bi] : null;
      if (v == null) return null;
      let rank = 1;
      for (let i = 0; i < list.length; i++) {
        if (list[i].key !== row.key && list[i].dev > v + 1e-9) rank++;
      }
      return rank;
    });
  }

  function flowSeries(row, dates) {
    const list = row.flow || loadFlowCache()[row.secid];
    if (!list) return null;
    const m = {};
    list.forEach(x => { m[x.d] = x.v; });
    return dates.map(d => (m[d] != null ? m[d] : null));
  }

  function drawSpark(cv, vals, opt) {
    const { ctx, w, h } = fit(cv);
    const pts = [];
    vals.forEach((v, i) => { if (v != null && isFinite(v)) pts.push({ i, v }); });
    if (pts.length < 2) {
      ctx.fillStyle = TXT3;
      ctx.font = '11px ' + getComputedStyle(document.body).fontFamily;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(pts.length === 1 ? '仅 1 个数据点' : '暂无历史数据', w / 2, h / 2);
      return;
    }
    let lo = Math.min.apply(null, pts.map(p => p.v));
    let hi = Math.max.apply(null, pts.map(p => p.v));
    if (lo === hi) { lo -= 1; hi += 1; }
    const padV = (hi - lo) * 0.15; lo -= padV; hi += padV;
    const X = i => 2 + (vals.length > 1 ? i / (vals.length - 1) : 0) * (w - 4);
    const Y = v => opt.invert
      ? 2 + (v - lo) / (hi - lo) * (h - 4)
      : h - 2 - (v - lo) / (hi - lo) * (h - 4);

    // 零轴（正负类指标）
    if (opt.zero && lo < 0 && hi > 0) {
      const y0 = Y(0);
      ctx.strokeStyle = LINE; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, y0 + .5); ctx.lineTo(w, y0 + .5); ctx.stroke();
    }

    ctx.strokeStyle = opt.color || BRAND;
    ctx.lineWidth = 1.4; ctx.lineJoin = 'round';
    ctx.beginPath();
    let started = false;
    vals.forEach((v, i) => {
      if (v == null || !isFinite(v)) { started = false; return; }
      const x = X(i), y = Y(v);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // 最新点
    const last = pts[pts.length - 1];
    ctx.fillStyle = opt.color || BRAND;
    ctx.beginPath(); ctx.arc(X(last.i), Y(last.v), 2.2, 0, 7); ctx.fill();
  }

  function renderSparks(r) {
    const panel = $('#trendPanel'), grid = $('#sparkGrid');
    if (!r) { panel.hidden = true; return; }
    panel.hidden = false;

    const n = r.bars.length;
    const from = Math.max(0, n - TREND_DAYS);
    const idxs = [];
    for (let i = from; i < n; i++) idxs.push(i);
    const dates = idxs.map(i => r.bars[i].d);
    const maN = S.params.ma, ma2N = S.params.ma2;

    const shareVals = shareSeries(r.secid, dates);
    const flowVals = flowSeries(r, dates);
    const hasFlow = !!(flowVals && flowVals.some(v => v != null));
    // 主力资金历史拿不到时，用成交额作为资金活跃度替代
    const amtVals = idxs.map(i => {
      const b = r.bars[i];
      return b.amt > 0 ? b.amt : b.v * 100 * b.c;
    });
    const lastAmt = amtVals[amtVals.length - 1];

    const items = [
      { label: '收盘', vals: idxs.map(i => r.bars[i].c), text: nf(r.close, r.close < 20 ? 3 : 2), color: BRAND },
      { label: '日涨跌', vals: idxs.map(i => i > 0 ? r.bars[i].c / r.bars[i - 1].c - 1 : 0), text: pf(r.chg), color: cls(r.chg) === 'up' ? UP : DOWN, zero: true },
      { label: 'MA' + maN, vals: idxs.map(i => r.ind.ma[i]), text: nf(r.ma, 2), color: BRAND },
      { label: 'MA' + ma2N, vals: idxs.map(i => r.ind.ma2[i]), text: nf(r.ma2, 2), color: WARN },
      { label: '偏离率', vals: idxs.map(i => r.ind.dev[i]), text: nf(r.dev, 2) + '%', color: BRAND, zero: true },
      { label: '排名', vals: rankSeries(r, dates), text: r.devRank == null ? '—' : String(r.devRank), color: BRAND, invert: true },
      { label: '量比', vals: idxs.map(i => r.ind.vr[i]), text: nf(r.vr, 2), color: BRAND },
      {
        label: '份额(亿份)',
        vals: shareVals.map(v => v == null ? null : v / 1e8),
        text: r.share == null ? '-' : nf(r.share / 1e8, 2),
        color: BRAND
      },
      hasFlow ? {
        label: '主力净流入(亿)',
        vals: flowVals.map(v => v == null ? null : v / 1e8),
        text: r.mainNet == null ? '-' : nf(r.mainNet / 1e8, 2),
        color: (r.mainNet || 0) >= 0 ? UP : DOWN, zero: true
      } : {
        label: '成交额(亿)',
        vals: amtVals.map(v => v / 1e8),
        text: nf(lastAmt / 1e8, 2),
        color: BRAND
      }
    ];

    grid.innerHTML = items.map((it, i) =>
      `<div class="spark"><div class="spark-h"><span>${it.label}</span><b>${it.text}</b></div>`
      + `<canvas data-i="${i}"></canvas></div>`
    ).join('');

    [...grid.querySelectorAll('canvas')].forEach(cv => {
      const it = items[+cv.dataset.i];
      drawSpark(cv, it.vals, it);
    });
  }

  /** 主力净流入历史：有缓存直接用，否则按需拉取后重绘 */
  function ensureFlowHistory(r) {
    if (!r || r.secid.startsWith('100.')) return;
    const cache = loadFlowCache();
    if (cache[r.secid]) { r.flow = cache[r.secid]; return; }
    if (r._flowLoading) return;
    r._flowLoading = true;
    fetchFlow(r, TREND_DAYS + 8).then(list => {
      r._flowLoading = false;
      if (!list || !list.length) return;
      r.flow = list;
      const c = loadFlowCache();
      c[r.secid] = list;
      saveFlowCache(c);
      if (S.selected === r.key) renderSparks(r);
    }).catch(() => { r._flowLoading = false; });
  }

  /* ---------------- 事件绑定 ---------------- */
  function bind() {
    $('#groupbar').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-g]');
      if (!btn) return;
      S.group = btn.dataset.g;
      renderGroupbar(); renderBoard();
    });

    $('#boardHead').addEventListener('click', (ev) => {
      const th = ev.target.closest('th[data-k]');
      if (!th) return;
      const k = th.dataset.k;
      if (S.boardSort.key === k) S.boardSort.dir *= -1;
      else { S.boardSort.key = k; S.boardSort.dir = (k === 'name' || k === 'state' || k === 'dir' || k === 'event' || k === 'devRank') ? 1 : -1; }
      renderBoard();
    });

    $('#boardBody').addEventListener('click', (ev) => {
      const tr = ev.target.closest('tr[data-k]');
      if (!tr) return;
      S.selected = tr.dataset.k;
      renderBoard(); renderDetail();
      $('#detailPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    $('#subtabs').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-view]');
      if (!btn) return;
      S.view = btn.dataset.view;
      [...$('#subtabs').children].forEach(b => b.classList.toggle('active', b === btn));
      renderDetail();
    });

    $('#search').addEventListener('input', (ev) => { S.search = ev.target.value.trim(); renderBoard(); });

    $('#detailChart').addEventListener('mousemove', (ev) => {
      if (!chartModel) return;
      const cv = ev.currentTarget, r = cv.getBoundingClientRect();
      const m = chartModel;
      const { s, cnt } = windowRange(m.bars.length, m.count);
      const padL = 6, padR = (m.kind === 'kline' ? 58 : m.kind === 'dev' ? 46 : 52);
      const plotW = r.width - padL - padR;
      const rel = (ev.clientX - r.left - padL) / plotW;
      if (rel < 0 || rel > 1) { hoverIdx = null; renderChart(); return; }
      const idx = Math.round(s + rel * (cnt - 1));
      hoverIdx = Math.max(s, Math.min(s + cnt - 1, idx));
      renderChart();
    });
    $('#detailChart').addEventListener('mouseleave', () => { hoverIdx = null; renderChart(); });

    $('#applyBtn').addEventListener('click', () => {
      const g = (id, def, min, max) => {
        const v = parseFloat($(id).value);
        return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
      };
      S.params.ma = Math.round(g('#maPeriod', 20, 5, 120));
      S.params.ma2 = Math.round(g('#ma2Period', 40, 20, 250));
      S.params.vrHigh = g('#vrHigh', 1.2, .5, 3);
      S.params.vrLow = g('#vrLow', .85, .3, 1.5);
      S.params.useVr = $('#useVrFilter').checked;
      $('#maPeriod').value = S.params.ma; $('#ma2Period').value = S.params.ma2;
      $('#vrHigh').value = S.params.vrHigh; $('#vrLow').value = S.params.vrLow;
      // 用内存中的 bars 重算，不重新请求（r 本身携带资金/份额字段）
      S.rows = assignDevRanks(S.rows.map(r => buildRow(
        { name: r.name, secid: r.secid, group: r.group }, r.bars, r.apiName, r
      )));
      renderBoard();
      if (S.selected) renderDetail();
    });

    $('#refreshBtn').addEventListener('click', () => {
      try { localStorage.removeItem(CACHE_KEY); localStorage.removeItem(FUND_KEY); } catch (e) {}
      loadAll(true);
    });

    let rt;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        renderChart();
        const sel = S.rows.find(x => x.key === S.selected);
        if (sel) renderSparks(sel);
      }, 120);
    });
  }

  /* ---------------- 启动 ---------------- */
  bind();
  loadAll(false);
})();
