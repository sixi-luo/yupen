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

const symbols = {};
let latest = null;
for (const f of files) {
  const part = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
  const keys = Object.keys(part.symbols || {});
  console.log(`${f}：${keys.length} 只`);
  keys.forEach(k => {
    const arr = part.symbols[k];
    if (!arr || !arr.length) return;
    symbols[k] = arr.map(x => ({ d: x[0], v: x[1] }));
    const d = arr[arr.length - 1][0];
    if (!latest || d > latest) latest = d;
  });
}

fs.writeFileSync(OUT_FILE, JSON.stringify({ updated: latest, symbols }) + '\n', 'utf8');
console.log(`资金合并完成：${Object.keys(symbols).length} 只，最新交易日 ${latest}`);
files.forEach(f => fs.unlinkSync(path.join(DATA_DIR, f)));
