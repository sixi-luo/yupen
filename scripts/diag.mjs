const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const q = 'secid=1.510300&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57&klt=101&fqt=1&lmt=5';
const urls = [
  ['push2-kline', `https://push2.eastmoney.com/api/qt/stock/kline/get?${q}`],
  ['push2his-kline', `https://push2his.eastmoney.com/api/qt/stock/kline/get?${q}`],
  ['push2-snapshot', 'https://push2.eastmoney.com/api/qt/stock/get?secid=1.510300&fields=f43,f84'],
  ['push2delay-kline', `https://push2delay.eastmoney.com/api/qt/stock/kline/get?${q}`]
];
for (const [name, url] of urls) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*', Referer: 'https://quote.eastmoney.com/' } });
    const t = await r.text();
    console.log('###', name, '| status', r.status, '| len', t.length, '|', t.slice(0, 200).replace(/\s+/g, ' '));
  } catch (e) { console.log('###', name, '| ERR', e.message); }
}
