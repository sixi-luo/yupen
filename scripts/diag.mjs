const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const url = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.510300&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57&klt=101&fqt=1&lmt=5';
const variants = [
  ['no-origin', {}],
  ['github-pages', { Origin: 'https://sixi-luo.github.io', Referer: 'https://sixi-luo.github.io/yupen/' }],
  ['localhost', { Origin: 'http://localhost:8099', Referer: 'http://localhost:8099/' }]
];
for (const [name, extra] of variants) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*', ...extra } });
    const t = await r.text();
    console.log('###', name, '| status', r.status, '| len', t.length, '|', t.slice(0, 150).replace(/\s+/g, ' '));
  } catch (e) { console.log('###', name, '| ERR', e.message); }
}
