const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const urls = [
  ['tencent-sh510300', 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh510300,day,,,5,qfq'],
  ['tencent-sz159915', 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sz159915,day,,,5,qfq'],
  ['tencent-index-sh000300', 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000300,day,,,5,qfq'],
  ['sina-sh510300', 'https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_x=/CN_MarketDataService.getKLineData?symbol=sh510300&scale=240&ma=no&datalen=5']
];
for (const [name, url] of urls) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*', Referer: 'https://gu.qq.com/' } });
    const t = await r.text();
    console.log('###', name, '| status', r.status, '| len', t.length, '|', t.slice(0, 260).replace(/\s+/g, ' '));
  } catch (e) { console.log('###', name, '| ERR', e.message); }
}
