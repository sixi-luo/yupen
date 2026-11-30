const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const urls = [
  ['SSE commonQuery NEW 11-28', 'https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGG_L_NEW&STAT_DATE=2026-11-28', 'https://www.sse.com.cn/'],
  ['SSE commonSoa ETFGM 11-28', 'https://query.sse.com.cn/commonSoaQuery.do?sqlId=COMMON_SSE_SJ_GPSJ_ETFZL_ETFGM_L&STAT_DATE=2026-11-28', 'https://www.sse.com.cn/'],
  ['SSE commonQuery NEW 1130', 'https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGG_L_NEW&STAT_DATE=2026-11-30', 'https://www.sse.com.cn/'],
  ['SZSE 1945_LOF 11-28', 'https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1945_LOF&LOADTYPE=0&TABKEY=tab1&txtQueryDate=2026-11-28', 'https://www.szse.cn/'],
  ['SZSE 1945_ETF 11-28', 'https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1945_ETF&LOADTYPE=0&TABKEY=tab1&txtQueryDate=2026-11-28', 'https://www.szse.cn/']
];
for (const [name, url, ref] of urls) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: ref, Accept: 'application/json,*/*' } });
    const t = await r.text();
    console.log('###', name, '| status', r.status, '| len', t.length);
    console.log(t.slice(0, 500).replace(/\s+/g, ' '));
  } catch (e) { console.log('###', name, '| ERR', e.message); }
}
