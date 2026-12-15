#!/usr/bin/env node
/**
 * 合并各分片采集到的份额快照，写入 data/share-history.json
 * 用法：node scripts/merge-share.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
const OUT_FILE = path.join(DATA_DIR, 'share-history.json');
const MAX_POINTS = 90;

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

const files = fs.existsSync(DATA_DIR)
  ? fs.readdirSync(DATA_DIR).filter(f => /^share-part-\d+\.json$/.test(f)).sort()
  : [];
if (!files.length) {
  // 该时点可能因“份额尚未披露”而整体跳过采集，保持现有历史不变
  console.log('无份额分片文件，保持现有份额历史不变');
  process.exit(0);
}

const hist = readHistory();
const votes = {};
let total = 0;

for (const f of files) {
  const part = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
  const shares = part.shares || {};
  const keys = Object.keys(shares);
  console.log(`${f}：${keys.length} 只，交易日 ${part.date}`);
  if (part.date) votes[part.date] = (votes[part.date] || 0) + keys.length;
  for (const k of keys) {
    if (part.date && isFinite(shares[k]) && shares[k] > 0) {
      upsert(hist, k, part.date, shares[k]);
      total++;
    }
  }
}

let date = hist.updated, best = 0;
Object.keys(votes).forEach(d => { if (votes[d] > best) { best = votes[d]; date = d; } });
hist.updated = date;

fs.writeFileSync(OUT_FILE, JSON.stringify(hist) + '\n', 'utf8');
console.log(`合并完成：本次写入 ${total} 条，累计 ${Object.keys(hist.symbols).length} 只，交易日 ${date}`);

// 清理分片文件，避免误提交
files.forEach(f => fs.unlinkSync(path.join(DATA_DIR, f)));
