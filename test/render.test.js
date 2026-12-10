// Opens every short game in a real browser (1 browser player + 3 socket players) and checks each play screen renders without errors.
const { chromium, devices } = require('playwright');
const { io: rawIo } = require('socket.io-client');
// route through HTTPS_PROXY when one is set (e.g. sandboxed CI)
const proxyOpts = process.env.HTTPS_PROXY && /^https:/.test(process.env.URL || '') ? { agent: new (require('https-proxy-agent').HttpsProxyAgent)(process.env.HTTPS_PROXY) } : {};
const io = (u, o) => rawIo(u, { ...o, ...proxyOpts });
const URL = process.env.URL || 'http://localhost:3100';
const SHOT = process.env.SHOT || __dirname + '/shots';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ ...devices['Pixel 7'] })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('dialog', (d) => d.accept());
  await p.goto(URL); await p.fill('input[placeholder="例：たろう"]', 'host');
  await p.getByRole('button', { name: '新しいルームを作る' }).click(); await p.waitForSelector('.huge');
  const code = (await p.textContent('.huge')).trim();
  const bots = [];
  for (let i = 0; i < 3; i++) { const s = io(URL, { transports: ['websocket'], forceNew: true }); await new Promise((r) => s.emit('join', { code, name: 'bot' + i }, r)); bots.push(s); }
  await sleep(300);
  await p.getByRole('button', { name: '大会開始' }).click(); await sleep(300);
  await p.locator('.nav button', { hasText: 'ミニゲーム' }).click();
  const games = ['giri', 'betrayal', 'dice', 'auction', 'lastcard', 'russian', 'chicken', 'minority', 'synchro', 'clock', 'memory', 'roulette', 'reaction'];
  for (const g of games) {
    const names = await p.locator('.card b').allTextContents();
    await p.locator('.card', { has: p.locator('b', { hasText: new RegExp('^' + { giri: 'ギリギリ', betrayal: '裏切り', dice: '限界突破', auction: '数字オークション', lastcard: '最後の1枚', russian: 'ロシアン', chicken: 'チキン', minority: '少数派', synchro: 'シンクロ', clock: '体内時計', memory: '記憶力', roulette: '運命', reaction: '反射' }[g]) }) }).getByRole('button', { name: '選ぶ' }).click();
    await sleep(200);
    await p.getByRole('button', { name: 'スタート', exact: true }).click();
    await sleep(g === 'reaction' ? 7000 : 600);
    await p.screenshot({ path: `${SHOT}/game-${g}.png` });
    const t = await p.textContent('.wrap');
    console.log(g.padEnd(9), t.includes(g === 'roulette' ? '結果' : 'ラウンド') ? 'ok' : 'MISSING', errs.length ? errs : '');
    const btn = p.getByRole('button', { name: g === 'roulette' ? '結果を破棄して中止' : '途中中止' });
    await btn.click(); await sleep(300);
  }
  console.log(errs.length ? 'ERRORS' : 'no page errors');
  await b.close(); process.exit(0);
})();
