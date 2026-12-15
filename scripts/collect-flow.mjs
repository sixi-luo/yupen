#!/usr/bin/env node
/**
 * 采集 ETF 近一月主力资金净流入（东财 fflow/daykline），输出分片 data/flow-part-N.json
 * 用法：node scripts/collect-flow.mjs [--shard=0 --shards=4]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_FILE = path.join(ROOT, 'assets/config.js');
const LMT = 30;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

/** 当前北京时间（不受运行机器时区影响） */
function bjClock() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours() + d.getUTCMinutes() / 60 };
}

function loadSymbols() {
  const code = fs.readFileSync(CONFIG_FILE, 'utf8');
  const win = {};
  new Function('window', code)(win);
  return win.YP_CONFIG.symbols.filter(s => s.secid && !s.secid.startsWith('100.'));
}

async function getJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': UA, Referer: 'https://data.eastmoney.com/', Accept: '*/*' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally { clearTimeout(timer); }
}

async function fetchFlow(secid) {
  const url = `https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?secid=${secid}`
    + '&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65'
    + `&klt=101&lmt=${LMT}`;
  const j = await getJson(url);
  const k = j && j.data && j.data.klines;
  if (!k || !k.length) return null;
  const clock = bjClock();
  const out = k.map(s => {
    const a = s.split(',');
    return [a[0], +a[1]];
  }).filter(x => x[0] && isFinite(x[1])
    // 北京时间 15:00 前当日资金流尚未定稿，剔除当日盘中值
    && !(clock.hour < 15 && x[0] === clock.date));
  return out.length ? out : null;
}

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
  console.log(`资金分片 ${shard + 1}/${shards}：${symbols.length} 只`);

  const out = {};
  const queue = symbols.slice();
  const workers = Array.from({ length: 2 }, async () => {
    while (queue.length) {
      const sym = queue.shift();
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const flow = await fetchFlow(sym.secid);
          if (flow) { out[sym.secid] = flow; break; }
        } catch (e) { /* 重试 */ }
        await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
      }
      await new Promise(r => setTimeout(r, 200));
    }
  });
  await Promise.all(workers);

  const file = path.join(ROOT, 'data', `flow-part-${shard}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ symbols: out }) + '\n', 'utf8');
  console.log(`资金分片完成：${Object.keys(out).length} / ${symbols.length}`);
}

main().catch(e => { console.error(e); process.exit(1); });
