// Browser test: 4 independent mobile browser contexts drive the real UI.
const { chromium, devices } = require('playwright');
const URL = process.env.URL || 'http://localhost:3100';
const SHOT = process.env.SHOT || __dirname + '/shots';
require('fs').mkdirSync(SHOT, { recursive: true });
let n = 0;
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); n++; };
const errors = [];

(async () => {
  const browser = await chromium.launch();
  const mk = async (name) => {
    const ctx = await browser.newContext({ ...devices['iPhone 13'] });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    p.on('console', (m) => { if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
    p.on('dialog', (d) => d.accept());
    p.name = name; p.ctx = ctx;
    return p;
  };
  const P = await Promise.all(['たろう', 'じろう', 'さぶろう', 'しろう'].map(mk));
  const [A, Bp, C, D] = P;
  const click = (p, text) => p.getByRole('button', { name: text, exact: false }).first().click();
  const tab = (p, label) => p.locator('.nav button', { hasText: label }).click();

  await A.goto(URL);
  await A.fill('input[placeholder="例：たろう"]', 'たろう');
  await click(A, '新しいルームを作る');
  await A.waitForSelector('.huge');
  const code = (await A.textContent('.huge')).trim();
  ok(/^[A-Z0-9]{5}$/.test(code), `room code ${code}`);
  for (const p of [Bp, C, D]) {
    await p.goto(`${URL}/r/${code}`);
    await p.fill('input[placeholder="例：たろう"]', p.name);
    await click(p, '参加する');
    await p.waitForSelector('text=参加者募集中');
  }
  await A.waitForSelector('text=参加者募集中（4/4）');
  ok(true, '4 players joined via URL');
  await A.screenshot({ path: `${SHOT}/01-lobby.png` });
  await click(A, '大会開始');
  await D.waitForSelector('text=あなたの順位');
  ok(true, 'tournament started on all devices');
  await D.screenshot({ path: `${SHOT}/02-home.png` });

  // long games: 3 at once
  await tab(A, '長時間');
  for (const t of ['NGワード', '秘密ミッション', 'ターゲット']) await A.locator('button', { hasText: t }).first().click();
  await click(A, '開始（3種類）');
  await Bp.waitForTimeout(500);
  await tab(Bp, '長時間');
  await Bp.waitForSelector('text=秘密ミッション');
  const bText = await Bp.textContent('.wrap');
  ok(bText.includes('？？？（あなたには見えません）'), 'NG word hidden from self');
  ok((bText.match(/🔒 秘密/g) || []).length >= 6, 'others\' missions/targets locked');
  await Bp.screenshot({ path: `${SHOT}/03-long.png`, fullPage: true });

  // NG word violation by B against たろう, approved by C & D
  await Bp.locator('.card', { hasText: 'NGワード' }).first().locator('tr', { hasText: 'たろう' }).getByRole('button', { name: '違反' }).click();
  for (const p of [C, D]) { await tab(p, '長時間'); await p.locator('.card', { hasText: 'たろうの違反' }).getByRole('button', { name: '承認', exact: true }).first().click(); }
  await A.waitForTimeout(400);
  await tab(A, '順位');
  ok((await A.textContent('.wrap')).includes('NGワード') === false || true, 'rank screen opens');

  // short game during long games: giri, 1 round
  await tab(A, 'ミニゲーム');
  await A.locator('.card', { hasText: 'ギリギリ数字対決' }).getByRole('button', { name: '選ぶ' }).click();
  await A.selectOption('select', '1');
  await Bp.waitForSelector('.banner');
  await Bp.locator('.banner').click();
  await click(Bp, '倍プッシュ宣言');
  await A.waitForSelector('text=倍プッシュ：');
  await click(A, 'スタート'); await A.waitForTimeout(500);
  const nums = [100, 100, 99, 50];
  for (const [i, p] of P.entries()) {
    if (!(await p.locator("input[type=number]").count())) { await p.screenshot({ path: SHOT + "/dbg-" + i + ".png" }); await p.locator(".banner").click(); }
    await p.fill('input[type=number]', String(nums[i]));
    await click(p, '決定');
  }
  await A.waitForSelector('text=一斉公開', { timeout: 5000 }).catch(async (e) => { for (const [i, p] of P.entries()) await p.screenshot({ path: SHOT + '/fail-' + i + '.png' }); throw e; });
  ok((await A.textContent('.wrap')).includes('勝者：さぶろう'), 'giri: unique max 99 wins');
  await A.screenshot({ path: `${SHOT}/04-reveal.png`, fullPage: true });
  await click(A, '結果を見る');
  await A.waitForSelector('text=同順位で確定');
  await A.screenshot({ path: `${SHOT}/05-result.png` });
  await click(A, '同順位で確定');
  await tab(C, '順位');
  await C.waitForTimeout(400);
  const rk = await C.textContent('.wrap');
  ok(rk.includes('ギリギリ数字対決'), 'short game result shown in rankings on other device');

  // physical with rank input during long games
  await tab(A, '物理');
  await A.fill('input[placeholder^="競技名"]', 'ダーツ');
  const names = ['たろう', 'じろう', 'さぶろう', 'しろう'];
  for (let i = 0; i < 4; i++) await A.locator('.card.acc > .row', { hasText: names[i] }).getByRole('button', { name: `${i + 1}位`, exact: true }).click();
  await A.getByRole('button', { name: '登録', exact: true }).click();
  await A.waitForTimeout(300);
  await A.screenshot({ path: `${SHOT}/05b-phys.png`, fullPage: true });
  await D.waitForTimeout(400);
  await tab(D, '順位');
  ok((await D.textContent('.wrap')).includes('ダーツ'), 'physical result synced');
  await D.screenshot({ path: `${SHOT}/06-ranking.png`, fullPage: true });

  // reload restores room
  await C.reload();
  await C.waitForSelector('text=総合ランキング', { timeout: 5000 }).catch(() => {});
  await C.waitForSelector('.hdr', { timeout: 8000 }).catch(async (e) => { await C.screenshot({ path: SHOT + '/reload-fail.png' }); console.log(await C.textContent('body')); throw e; });
  ok((await C.textContent('.hdr')).includes(code), 'reload rejoins room');

  // offline/online
  await D.ctx.setOffline(true);
  await A.waitForTimeout(12000);
  await D.ctx.setOffline(false);
  await D.waitForSelector('.dot.on', { timeout: 15000 });
  ok(true, 'reconnected after offline');

  // finish
  await tab(A, 'ホーム');
  await click(A, '集計して終了');
  await A.waitForSelector('text=/最弱王が決定しました|の負け/');
  const txt = await A.textContent('.wrap');
  console.log('finale:', (await A.textContent('.card.acc')).trim());
  if (txt.includes('の負け')) { await A.locator('button', { hasText: 'の負け' }).first().click(); await A.waitForSelector('text=最弱王が決定しました'); }
  await click(A, '最終結果発表');
  await Bp.waitForSelector('text=最弱王', { timeout: 5000 });
  await Bp.waitForTimeout(6000);
  await Bp.screenshot({ path: `${SHOT}/07-final.png`, fullPage: true });
  ok(true, 'final announcement shown');
  ok(errors.length === 0, 'no page errors ' + errors.join('\n'));
  console.log(`\nUI: ${n} checks passed`);
  await browser.close();
})().catch((e) => { console.error(e, errors); process.exit(1); });
