#!/usr/bin/env node
/** 合并资金分片，输出 data/fund-flow.json */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
const OUT_FILE = path.join(DATA_DIR, 'fund-flow.json');

const files = fs.existsSync(DATA_DIR)
  ? fs.readdirSync(DATA_DIR).filter(f => /^flow-part-\d+\.json$/.test(f)).sort()
  : [];
if (!files.length) throw new Error('未找到资金分片文件');

/** 读取上一次的合并结果作为基底，分片缺失时保留旧数据 */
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
  keys.forEach(k => {
    const arr = part.symbols[k];
    if (!arr || !arr.length) return;
    symbols[k] = arr.map(x => ({ d: x[0], v: x[1] }));
    refreshed++;
  });
}

if (prevCount && refreshed < prevCount * 0.35) {
  throw new Error(`本次仅刷新 ${refreshed}/${prevCount} 只，疑似分片缺失，终止本次合并`);
}

let latest = null;
Object.keys(symbols).forEach(k => {
  const arr = symbols[k];
  if (arr && arr.length) {
    const d = arr[arr.length - 1].d;
    if (!latest || d > latest) latest = d;
  }
});

fs.writeFileSync(OUT_FILE, JSON.stringify({ updated: latest, symbols }) + '\n', 'utf8');
console.log(`资金合并完成：${Object.keys(symbols).length} 只，最新交易日 ${latest}`);
files.forEach(f => fs.unlinkSync(path.join(DATA_DIR, f)));
