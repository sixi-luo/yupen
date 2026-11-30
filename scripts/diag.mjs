const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const secids = ['1.510300', '0.159915', '1.512400', '1.513120'];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

console.log('北京时间:', new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }));
for (const s of secids) {
  const url = `https://push2.eastmoney.com/api/qt/stock/get?fltt=2&invt=2&secid=${s}&fields=f84,f85,f86,f62,f184`;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/', Accept: 'application/json' } });
    const j = await r.json();
    const d = j.data || {};
    const t = d.f86 ? new Date(d.f86 * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '-';
    console.log(s, 'f84=', d.f84, 'f85=', d.f85, 'f62=', d.f62, 'quoteTime=', t);
  } catch (e) { console.log(s, 'ERR', e.message); }
  await sleep(300);
}
