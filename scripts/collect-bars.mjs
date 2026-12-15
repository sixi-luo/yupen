#!/usr/bin/env node
/**
 * 采集日线数据（腾讯源，支持跨域且对 IP 限制较少），输出分片文件 data/bars-part-N.json
 * 用法：node scripts/collect-bars.mjs [--shard=0 --shards=4]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_FILE = path.join(ROOT, 'assets/config.js');
const LMT = 150; // 约 7 个月，足够 MA40 / 偏离率 / 近一月走势
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const INDEX_MAP = { '100.NDX': 'usIXIC', '100.NDX100': 'usNDX', '100.SPX': 'usINX' };

/** 当前北京时间（不受运行机器时区影响） */
function bjClock() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours() + d.getUTCMinutes() / 60 };
}

function loadSymbols() {
  const code = fs.readFileSync(CONFIG_FILE, 'utf8');
  const win = {};
  new Function('window', code)(win);
  return win.YP_CONFIG.symbols.filter(s => s.secid);
}

function toCode(secid) {
  const p = String(secid).split('.');
  if (p[0] === '1') return 'sh' + p[1];
  if (p[0] === '0') return 'sz' + p[1];
  return INDEX_MAP[secid] || null;
}

async function getJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/', Accept: '*/*' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally { clearTimeout(timer); }
}

async function fetchBars(code) {
  // 美股指数必须走 usfqkline，用 fqkline 只会返回当日一根
  const api = code.startsWith('us') ? 'usfqkline' : 'fqkline';
  const url = `https://web.ifzq.gtimg.cn/appstock/app/${api}/get?param=${code},day,,,${LMT},qfq`;
  const j = await getJson(url);
  const d = j && j.data && j.data[code];
  const arr = d && (d.qfqday || d.day);
  if (!arr || !arr.length) return null;
  const clock = bjClock();
  // 北京时间 15:00 前，当日 K 线尚未收盘，剔除之，避免把盘中价当作当日收盘写入快照
  return arr.map(a => [a[0], +a[1], +a[2], +a[3], +a[4], +a[5] || 0])
    .filter(b => b[2] > 0 && !(clock.hour < 15 && b[0] === clock.date));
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
  let symbols = loadSymbols().map(s => ({ ...s, code: toCode(s.secid) })).filter(s => s.code);
  if (shards > 1) symbols = symbols.filter((_, i) => i % shards === shard);
  console.log(`日线分片 ${shard + 1}/${shards}：${symbols.length} 只`);

  const out = {};
  const queue = symbols.slice();
  const workers = Array.from({ length: 2 }, async () => {
    while (queue.length) {
      const sym = queue.shift();
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const bars = await fetchBars(sym.code);
          if (bars && bars.length) { out[sym.secid] = { n: sym.name, b: bars }; break; }
        } catch (e) { /* 重试 */ }
        await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
      }
      await new Promise(r => setTimeout(r, 200));
    }
  });
  await Promise.all(workers);

  const file = path.join(ROOT, 'data', `bars-part-${shard}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ symbols: out }) + '\n', 'utf8');
  console.log(`日线分片完成：${Object.keys(out).length} / ${symbols.length}，已写入 ${file}`);
}

main().catch(e => { console.error(e); process.exit(1); });
