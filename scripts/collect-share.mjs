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

/** 当前北京时间（不受运行机器时区影响） */
function bjClock() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours() + d.getUTCMinutes() / 60 };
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

/** 逐只拉取份额快照（ulist 批量接口的 f84 并非份额，必须用 stock/get），返回 { shares, date } */
async function getShares(symbols) {
  const shares = {};
  const votes = {};
  const queue = symbols.slice();
  const workers = Array.from({ length: 2 }, async () => {
    while (queue.length) {
      const sym = queue.shift();
      let j = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const url = `https://push2.eastmoney.com/api/qt/stock/get?fltt=2&invt=2&secid=${sym.secid}&fields=f84,f85,f86`;
          j = await getJson(url);
          break;
        } catch (e) {
          await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
        }
      }
      const d = (j && j.data) || {};
      const v = Number(d.f84) || Number(d.f85);
      if (isFinite(v) && v > 0) shares[sym.secid] = v;
      // f86 为行情时间（秒），+8 小时得到北京时间日期
      if (d.f86) {
        const day = new Date((Number(d.f86) + 8 * 3600) * 1000).toISOString().slice(0, 10);
        votes[day] = (votes[day] || 0) + 1;
      }
      await new Promise(r => setTimeout(r, 300));
    }
  });
  await Promise.all(workers);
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

/** 单只补取（已废弃：ulist 的 f84 非份额，改为 getShares 内统一用 stock/get） */

function parseShard() {
  const args = process.argv.slice(2);
  const num = (k, d) => {
    const eq = args.find(a => a.startsWith(k + '='));
    if (eq) return Number(eq.split('=')[1]);
    const i = args.indexOf(k);
    return i >= 0 ? Number(args[i + 1]) : d;
  };
  return { shard: num('--shard', 0), shards: num('--shards', 1) };
}

async function main() {
  const { shard, shards } = parseShard();
  let symbols = loadSymbols();
  if (shards > 1) symbols = symbols.filter((_, i) => i % shards === shard);
  console.log(`标的数：${symbols.length}（分片 ${shard + 1}/${shards}）`);

  // 份额与交易日均来自 stock/get 快照
  const { shares, date: dateFromQuote } = await getShares(symbols);
  const keys = Object.keys(shares);
  console.log(`获取份额：${keys.length} / ${symbols.length}`);
  if (!keys.length) throw new Error('未获取到任何份额数据，放弃写入');

  let date = dateFromQuote;
  if (!date) {
    try { date = await getTradeDate(); } catch (e) { console.error('[warn] ' + e.message); }
  }
  if (!date) throw new Error('无法确定最新交易日');
  // 份额是收盘后披露的日频快照：北京时间 21:30 前，当天的份额通常还没更新。
  // 此时若把快照记到“今天”，会把昨天的份额当成今天的值，产生假的“零变动”。
  const bj = bjClock();
  if (date === bj.date && bj.hour < 21.5) {
    console.log(`当前北京时间 ${bj.date} ${bj.hour.toFixed(2)} 时，当日份额尚未披露，跳过本次采集`);
    return;
  }
  console.log(`最新交易日：${date}`);

  const hist = readHistory();
  // 分片模式下不跳过：各分片独立产出文件，同日重复采集会覆盖旧值
  const allDone = shards === 1 && symbols.every(s => {
    const arr = hist.symbols[s.secid];
    return arr && arr.length && arr[arr.length - 1].d === date;
  });
  if (allDone) {
    console.log('该交易日份额已采集，跳过（节假日或已运行过）');
    return;
  }

  if (shards > 1) {
    const part = path.join(ROOT, 'data', `share-part-${shard}.json`);
    fs.mkdirSync(path.dirname(part), { recursive: true });
    fs.writeFileSync(part, JSON.stringify({ date, shares }) + '\n', 'utf8');
    console.log(`已写入分片 ${part}（${keys.length} 只）`);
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
