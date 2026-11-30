const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const base = 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=';
const codes = ['sh510300', 'usIXIC', 'usINX', 'usNDX', 'jpN225', 'krKS11', 'hkHSI'];
for (const c of codes) {
  try {
    const r = await fetch(base + c + ',day,,,3,qfq', { headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' } });
    const t = await r.text();
    const acao = r.headers.get('access-control-allow-origin');
    console.log('###', c, '| status', r.status, '| ACAO=', acao, '| len', t.length, '|', t.slice(0, 130).replace(/\s+/g, ' '));
  } catch (e) { console.log('###', c, '| ERR', e.message); }
}
