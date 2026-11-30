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

const symbols = {};
let latest = null;
for (const f of files) {
  const part = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
  const keys = Object.keys(part.symbols || {});
  console.log(`${f}：${keys.length} 只`);
  keys.forEach(k => {
    symbols[k] = part.symbols[k];
    const b = part.symbols[k].b;
    if (b && b.length && (!latest || b[b.length - 1][0] > latest)) latest = b[b.length - 1][0];
  });
}

fs.writeFileSync(OUT_FILE, JSON.stringify({ updated: latest, symbols }) + '\n', 'utf8');
console.log(`日线合并完成：${Object.keys(symbols).length} 只，最新交易日 ${latest}`);
files.forEach(f => fs.unlinkSync(path.join(DATA_DIR, f)));
