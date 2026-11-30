#!/usr/bin/env node
/**
 * 采集 A 股 ETF 每日份额快照，写入 data/share-history.json
 *
 * 由 GitHub Actions 每个交易日收盘后自动运行，也可以本地手动执行：
 *   node scripts/collect-share.mjs
 *
 * 数据来源：东方财富公开行情接口的 ulist.np 批量快照（字段 f84 = 总份额）。
 * 说明：东财没有公开的“历史份额”接口，只能每天抓一次当前份额并累积。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_FILE = path.join(ROOT, 'assets/config.js');
const OUT_FILE = path.join(ROOT, 'data/share-history.json');

const FUND_API = 'https://push2.eastmoney.com/api/qt/ulist.np/get';
const KLINE_API = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
const BATCH = 50;        // 每批查询的标的数
const MAX_POINTS = 90;   // 每个标的保留的最大天数（约 4 个月）

/** 从 config.js 读取标的池（跳过无份额数据的境外指数 100.xxx） */
function loadSymbols() {
  const code = fs.readFileSync(CONFIG_FILE, 'utf8');
  const win = {};
  new Function('window', code)(win);
  const cfg = win.YP_CONFIG;
  if (!cfg || !Array.isArray(cfg.symbols)) throw new Error('无法解析 assets/config.js');
  return cfg.symbols.filter(s => s.secid && !s.secid.startsWith('100.'));
}

async function getJson(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
          + '(KHTML, like Gecko) Chrome/122.0 Safari/537.36',
        'Referer': 'https://quote.eastmoney.com/',
        'Accept': '*/*'
      }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 以上证指数最后一根日线作为统一交易日，避免节假日写入错误日期 */
async function getTradeDate() {
  const url = `${KLINE_API}?secid=1.000001&fields1=f1,f2,f3,f4,f5,f6`
    + '&fields2=f51,f52,f53,f54,f55,f56,f57&klt=101&fqt=1&lmt=3';
  const j = await getJson(url);
  const k = j && j.data && j.data.klines;
  if (!k || !k.length) {
    throw new Error('无法获取最新交易日，接口返回：' + JSON.stringify(j).slice(0, 300));
  }
  return k[k.length - 1].split(',')[0];
}

/** 分批拉取份额快照，返回 { shares: { '1.510300': 份额 }, date: 最新交易日 } */
async function getShares(symbols) {
  const shares = {};
  const votes = {};
  for (let i = 0; i < symbols.length; i += BATCH) {
    const secids = symbols.slice(i, i + BATCH).map(s => s.secid).join(',');
    const url = `${FUND_API}?fltt=2&invt=2&secids=${secids}&fields=f12,f13,f84,f124`;
    let j;
    try {
      j = await getJson(url);
    } catch (e) {
      console.error(`[warn] 第 ${i / BATCH + 1} 批失败：${e.message}`);
      continue;
    }
    let diff = j && j.data && j.data.diff;
    if (!diff) {
      console.error(`[warn] 第 ${i / BATCH + 1} 批无数据：` + JSON.stringify(j).slice(0, 200));
      continue;
    }
    if (!Array.isArray(diff)) diff = Object.keys(diff).map(k => diff[k]);
    diff.forEach(it => {
      if (!it) return;
      const mk = it.f13, code = it.f12, share = Number(it.f84);
      if (mk != null && code != null && isFinite(share) && share > 0) {
        shares[`${mk}.${code}`] = share;
      }
      // f124 为行情更新时间（秒），用于投票确定最新交易日
      if (it.f124) {
        const d = new Date((Number(it.f124) + 8 * 3600) * 1000).toISOString().slice(0, 10);
        votes[d] = (votes[d] || 0) + 1;
      }
    });
    await new Promise(r => setTimeout(r, 300)); // 轻微节流
  }
  let date = null, best = 0;
  Object.keys(votes).forEach(d => { if (votes[d] > best) { best = votes[d]; date = d; } });
  return { shares, date };
}

function readHistory() {
  try {
    const j = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
    if (j && typeof j === 'object' && j.symbols && typeof j.symbols === 'object') return j;
  } catch (e) { /* 首次运行没有文件 */ }
  return { updated: null, symbols: {} };
}

function upsert(hist, secid, date, share) {
  const arr = hist.symbols[secid] || [];
  const idx = arr.findIndex(x => x.d === date);
  if (idx >= 0) arr[idx].s = share;
  else arr.push({ d: date, s: share });
  arr.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  hist.symbols[secid] = arr.slice(-MAX_POINTS);
}

/** 单只补取（部分标的在批量接口里 f84 返回 "-"） */
async function getShareOne(secid) {
  const url = `https://push2.eastmoney.com/api/qt/stock/get?fltt=2&invt=2&secid=${secid}&fields=f84,f85`;
  try {
    const j = await getJson(url);
    const d = (j && j.data) || {};
    const v = Number(d.f84) || Number(d.f85);
    return (isFinite(v) && v > 0) ? v : null;
  } catch (e) { return null; }
}

async function main() {
  const symbols = loadSymbols();
  console.log(`标的数：${symbols.length}`);

  // 份额与交易日尽量由同一批接口得出，降低对 K 线接口（海外 IP 可能 102）的依赖
  const { shares, date: dateFromQuote } = await getShares(symbols);
  console.log(`批量接口获取份额：${Object.keys(shares).length} / ${symbols.length}`);

  // 对未返回份额的标的逐个补取
  const missing = symbols.filter(s => !shares[s.secid]);
  if (missing.length) {
    console.log(`补取 ${missing.length} 个标的…`);
    for (const s of missing) {
      const v = await getShareOne(s.secid);
      if (v) shares[s.secid] = v;
      await new Promise(r => setTimeout(r, 120));
    }
  }
  const keys = Object.keys(shares);
  console.log(`最终获取份额：${keys.length} / ${symbols.length}`);
  if (!keys.length) throw new Error('未获取到任何份额数据，放弃写入');

  let date = dateFromQuote;
  if (!date) {
    try { date = await getTradeDate(); } catch (e) { console.error('[warn] ' + e.message); }
  }
  if (!date) throw new Error('无法确定最新交易日');
  console.log(`最新交易日：${date}`);

  const hist = readHistory();
  const allDone = symbols.every(s => {
    const arr = hist.symbols[s.secid];
    return arr && arr.length && arr[arr.length - 1].d === date;
  });
  if (allDone) {
    console.log('该交易日份额已采集，跳过（节假日或已运行过）');
    return;
  }

  keys.forEach(k => upsert(hist, k, date, shares[k]));
  hist.updated = date;

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(hist) + '\n', 'utf8');
  console.log(`已写入 ${OUT_FILE}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
