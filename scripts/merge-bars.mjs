#!/usr/bin/env node
/** 合并日线分片，输出 data/bars.json */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
const OUT_FILE = path.join(DATA_DIR, 'bars.json');

const files = fs.existsSync(DATA_DIR)
  ? fs.readdirSync(DATA_DIR).filter(f => /^bars-part-\d+\.json$/.test(f)).sort()
  : [];
if (!files.length) throw new Error('未找到日线分片文件');

/** 读取上一次的合并结果，作为基底：某个分片缺失时保留旧数据，避免标的被静默丢弃 */
function readPrev() {
  try {
    const j = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
    if (j && j.symbols && typeof j.symbols === 'object') return j;
  } catch (e) { /* 首次运行 */ }
  return { updated: null, symbols: {} };
}

const prev = readPrev();
const prevCount = Object.keys(prev.symbols).length;
const symbols = Object.assign({}, prev.symbols);
let refreshed = 0;

for (const f of files) {
  const part = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
  const keys = Object.keys(part.symbols || {});
  console.log(`${f}：${keys.length} 只`);
  keys.forEach(k => { symbols[k] = part.symbols[k]; refreshed++; });
}

// 本次刷新的标的数异常偏低，说明半数以上分片缺失；此时终止，等下次调度补齐
if (prevCount && refreshed < prevCount * 0.35) {
  throw new Error(`本次仅刷新 ${refreshed}/${prevCount} 只，疑似分片缺失，终止本次合并`);
}

let latest = null;
Object.keys(symbols).forEach(k => {
  const b = symbols[k].b;
  if (b && b.length) {
    const d = b[b.length - 1][0];
    if (!latest || d > latest) latest = d;
  }
});

fs.writeFileSync(OUT_FILE, JSON.stringify({ updated: latest, symbols }) + '\n', 'utf8');
console.log(`日线合并完成：${Object.keys(symbols).length} 只，最新交易日 ${latest}`);
files.forEach(f => fs.unlinkSync(path.join(DATA_DIR, f)));
