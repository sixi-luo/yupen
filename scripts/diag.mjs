const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const secids = ['1.510300', '0.159915', '1.512400', '1.513120'];
for (const s of secids) {
  const url = `https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?secid=${s}&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65&klt=101&lmt=5`;
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://data.eastmoney.com/', Accept: '*/*' } });
    const t = await r.text();
    console.log('###', s, '| status', r.status, '| len', t.length, '|', t.slice(0, 220).replace(/\s+/g, ' '));
  } catch (e) { console.log('###', s, '| ERR', e.message); }
}
