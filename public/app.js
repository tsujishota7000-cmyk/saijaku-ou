import { h, render } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);

// ---------------- connection & store ----------------
const LS = 'saijaku:session';
const loadSess = () => { try { return JSON.parse(localStorage.getItem(LS)); } catch { return null; } };
const saveSess = (s) => (s ? localStorage.setItem(LS, JSON.stringify(s)) : localStorage.removeItem(LS));
const snapKey = (c) => `saijaku:snap:${c}`;

const store = { S: null, conn: false, toast: null, listeners: new Set(), offset: 0, joinedAt: 0 };
const emitChange = () => store.listeners.forEach((f) => f());
const socket = window.io({ transports: ['websocket', 'polling'], reconnectionDelayMax: 3000 });

let toastTimer;
function toast(msg, info) { store.toast = { msg, info }; emitChange(); clearTimeout(toastTimer); toastTimer = setTimeout(() => { store.toast = null; emitChange(); }, 3500); }
const call = (ev, a) => new Promise((res) => { const t = setTimeout(() => res({ error: '通信がタイムアウトしました' }), 8000); socket.emit(ev, a, (r) => { clearTimeout(t); res(r || {}); }); });

async function hello() {
  const s = loadSess();
  if (!s) { store.S = null; emitChange(); return; }
  let r = await call('hello', s);
  if (r.noRoom) {
    const snap = JSON.parse(localStorage.getItem(snapKey(s.code)) || 'null');
    if (snap) { const rr = await call('restore', { code: s.code, snap: snap.snap }); if (rr.ok) r = await call('hello', s); }
  }
  if (r.error) {
    if (r.noRoom || r.badToken) { saveSess(null); store.S = null; toast(r.error); }
    emitChange();
  }
}
socket.on('connect', () => { store.conn = true; emitChange(); hello(); });
socket.on('disconnect', () => { store.conn = false; emitChange(); });
socket.on('connect_error', (e) => console.warn('connect_error', e && e.message));
socket.io.on('reconnect_attempt', (n) => console.warn('reconnect_attempt', n));
socket.on('state', (v) => { store.S = v; store.offset = v.serverNow - Date.now(); emitChange(); });
socket.on('snap', (m) => { try { localStorage.setItem(snapKey(m.code), JSON.stringify({ v: m.v, snap: m.snap })); } catch {} });

let busy = false;
async function act(a, okMsg) {
  if (busy) return { error: 'busy' };
  busy = true; emitChange();
  const reqId = Math.random().toString(36).slice(2) + Date.now();
  let r = await call('act', { ...a, reqId });
  if (r.error && /タイムアウト/.test(r.error)) r = await call('act', { ...a, reqId }); // safe retry (server dedups by reqId)
  busy = false;
  if (r.error) toast(r.error); else if (okMsg) toast(okMsg, true);
  emitChange();
  return r;
}
const now = () => Date.now() + store.offset;

function useStore() { const [, set] = useState(0); useEffect(() => { const f = () => set((x) => x + 1); store.listeners.add(f); f(); /* catch events fired before subscribing */ return () => store.listeners.delete(f); }, []); return store; }
// reset a piece of local state when the round changes (synchronously, so a first render never wipes typed input)
function useRoundState(round, init) {
  const [v, setV] = useState(init);
  const r = useRef(round);
  if (r.current !== round) { r.current = round; if (v !== init) setV(init); return [init, setV]; }
  return [v, setV];
}
function useTick(ms = 1000) { const [, set] = useState(0); useEffect(() => { const t = setInterval(() => set((x) => x + 1), ms); return () => clearInterval(t); }, [ms]); }

// ---------------- helpers ----------------
const nm = (S, id) => (S.players.find((p) => p.id === id) || {}).name || '?';
const fmtTime = (ms) => { if (ms <= 0) return '0:00'; const s = Math.ceil(ms / 1000); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const ss = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`; };
const clock = (t) => new Date(t).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
const sign = (v) => (v > 0 ? `+${v}` : `${v}`);
const B = ({ cls = '', onClick, dis, children, confirmMsg }) => html`<button class=${cls} disabled=${dis || busy} onClick=${async (e) => { if (confirmMsg && !confirm(confirmMsg)) return; onClick && onClick(e); }}>${children}</button>`;

// ---------------- entry ----------------
function Entry() {
  const urlCode = (location.pathname.match(/^\/r\/([A-Z0-9]+)/i) || [])[1] || '';
  const [name, setName] = useState(localStorage.getItem('saijaku:name') || '');
  const [code, setCode] = useState(urlCode.toUpperCase());
  const [pin, setPin] = useState('');
  const [needPin, setNeedPin] = useState(false);
  const go = async (ev) => {
    if (!name.trim()) return toast('ニックネームを入力してください');
    localStorage.setItem('saijaku:name', name.trim());
    const r = await call(ev, ev === 'create' ? { name } : { code, name, pin });
    if (r.error) { if (r.needPin) setNeedPin(true); return toast(r.error); }
    saveSess({ code: r.code, token: r.token });
    history.replaceState(null, '', `/r/${r.code}`);
  };
  return html`<div class="wrap">
    <div class="center" style="margin:30px 0 10px"><div class="mut">4人対戦 心理戦・駆け引き・運勝負</div><h1 style="font-size:30px">最弱王決定戦</h1></div>
    <div class="card"><label class="f">ニックネーム</label><input value=${name} maxlength="12" onInput=${(e) => setName(e.target.value)} placeholder="例：たろう" /></div>
    <div class="card stack"><h3>ルームに参加</h3>
      <input value=${code} onInput=${(e) => setCode(e.target.value.toUpperCase())} placeholder="ルームコード（5文字）" maxlength="5" style="text-transform:uppercase;letter-spacing:4px;font-size:22px;text-align:center" />
      ${needPin ? html`<input value=${pin} onInput=${(e) => setPin(e.target.value)} inputmode="numeric" placeholder="再入室PIN（4桁）" />` : html`<div class="mut">別の端末から戻る場合は同じ名前＋再入室PINで復帰できます</div>`}
      <button class="pri full" onClick=${() => go('join')}>参加する</button>
      ${!needPin && html`<button class="ghost sm" onClick=${() => setNeedPin(true)}>再入室PINを入力する</button>`}
    </div>
    <div class="card stack"><h3>ルームを作成（代表者）</h3><div class="mut">作成した人が代表者になり、大会設定や得点修正を行います。</div><button class="full" onClick=${() => go('create')}>新しいルームを作る</button></div>
  </div>`;
}

// ---------------- shell ----------------
const TABS = [['home', '🏠', 'ホーム'], ['short', '🎲', 'ミニゲーム'], ['long', '⏳', '長時間'], ['phys', '🎯', '物理'], ['rank', '🏆', '順位'], ['rescue', '🃏', '救済']];

function App() {
  const st = useStore();
  const [tab, setTab] = useState('home');
  const S = st.S;
  if (!loadSess() || !S) return html`${loadSess() ? html`<div class="boot">${st.conn ? 'ルームに接続中…' : 'サーバーに接続中…'}</div>` : html`<${Entry} />`}<${Toast} />`;
  const isHost = S.me.isHost;
  const pendingVotes = S.longs.reduce((n, l) => n + l.reports.filter((r) => r.status === 'pending' && r.voters.includes(S.me.id) && r.myVote === null).length, 0);
  let body;
  if (S.room.phase === 'finished') body = html`<${Final} S=${S} />`;
  else if (S.room.phase === 'finale' && tab !== 'rank') body = html`<${Finale} S=${S} setTab=${setTab} />`;
  else body = { home: html`<${Home} S=${S} setTab=${setTab} />`, short: html`<${Short} S=${S} />`, long: html`<${Long} S=${S} />`, phys: html`<${Phys} S=${S} />`, rank: html`<${Rank} S=${S} />`, rescue: html`<${Rescue} S=${S} setTab=${setTab} />`, settings: html`<${Settings} S=${S} />` }[tab];
  const g = S.short;
  return html`
    <div class="hdr"><span class=${'dot' + (st.conn ? ' on' : '')}></span>
      <div class="t"><b>${S.room.settings.name}</b><small>ルーム ${S.room.code} ・ ${S.me.name}${isHost ? '（代表者）' : ''}</small></div>
      <button class="sm" onClick=${() => setTab('settings')}>⚙</button></div>
    ${!st.conn && html`<div class="banner" style="background:var(--red);color:#fff">通信が切れています。自動で再接続中…</div>`}
    ${g && tab !== 'short' && S.room.phase !== 'finished' && html`<button class="banner" onClick=${() => setTab('short')}>🎲 ${g.name}${g.purpose !== 'normal' ? '（対決）' : ''} ${g.phase === 'rules' ? '準備中' : g.phase === 'result' ? '結果' : '進行中'} → 参加</button>`}
    <div class="wrap">${body}</div>
    <div class="nav">${TABS.map(([k, ic, lb]) => html`<button class=${tab === k ? 'on' : ''} onClick=${() => { setTab(k); scrollTo(0, 0); }}><b>${ic}</b>${lb}${k === 'long' && pendingVotes ? html`<span class="badge">${pendingVotes}</span>` : ''}</button>`)}</div>
    <${Toast} />`;
}
function Toast() { const st = useStore(); return st.toast ? html`<div class=${'toast' + (st.toast.info ? ' info' : '')} onClick=${() => { st.toast = null; emitChange(); }}>${st.toast.msg}</div>` : null; }

// ---------------- home ----------------
function Home({ S, setTab }) {
  useTick();
  const set = S.room.settings;
  const meRow = S.standings.find((r) => r.id === S.me.id);
  const minTotal = Math.min(...S.standings.map((r) => r.total));
  const lasts = S.standings.filter((r) => r.total === minTotal);
  const link = `${location.origin}/r/${S.room.code}`;
  const openLongs = S.longs.filter((l) => l.status === 'running' || l.status === 'judging');
  return html`
    <div class="card center"><div class="mut">${set.date} 開催</div><h2>${set.name}</h2><div class="acc-t">${set.subtitle}</div><div class="mut small" style="margin-top:6px">罰ゲーム：${set.penalty}</div></div>
    ${S.room.phase === 'lobby' && html`<${Lobby} S=${S} link=${link} setTab=${setTab} />`}
    ${S.room.phase !== 'lobby' && html`
      <div class="card"><div class="row"><div><div class="mut">あなたの順位</div><div class="big">${meRow.rank}<span class="small">位</span></div></div><div class="right"><div class="mut">総合得点</div><div class="big">${meRow.total}<span class="small">pt</span></div></div></div>
        ${S.events.length > 0 && html`<div class="mut">暫定最下位：<b class="red-t">${lasts.map((r) => r.name).join('・')}</b>（${minTotal}pt）</div>`}</div>
      <div class="grid2">
        <button class="pri" onClick=${() => setTab('short')}>🎲 ミニゲーム</button>
        <button onClick=${() => setTab('long')}>⏳ 長時間ゲーム</button>
        <button onClick=${() => setTab('phys')}>🎯 物理ゲーム登録</button>
        <button onClick=${() => setTab('rank')}>🏆 総合ランキング</button>
      </div>
      <div class="card"><h3>進行中の長時間ゲーム（${openLongs.length}/${set.maxLong}）</h3>
        ${openLongs.length ? openLongs.map((l) => html`<div class="row" style="margin:6px 0" onClick=${() => setTab('long')}><div><b>${l.name}</b> ${l.status === 'judging' ? html`<span class="tag acc">判定中</span>` : ''}</div><div class="right">${l.endsAt ? (l.status === 'running' ? fmtTime(l.endsAt - now()) : '終了') : '無制限'}</div></div>`) : html`<div class="mut">なし</div>`}
      </div>
      ${S.me.isHost && S.room.phase === 'running' && html`<${FinishBtn} S=${S} />`}
    `}
    <div class="card"><div class="mut">再入室PIN（別の端末から戻るとき用・他人に見せない）</div><b style="font-size:22px;letter-spacing:4px">${S.me.pin}</b></div>
    <div class="card"><h3>ログ</h3>${S.log.slice(0, 8).map((l) => html`<div class="small"><span class="mut">${clock(l.at)}</span> ${l.text}</div>`)}</div>`;
}

function Lobby({ S, link, setTab }) {
  const n = S.room.settings.playerCount;
  const copy = () => { navigator.clipboard && navigator.clipboard.writeText(link).then(() => toast('URLをコピーしました', true)); };
  return html`<div class="card acc stack"><h3>参加者募集中（${S.players.length}/${n}）</h3>
    <div class="huge">${S.room.code}</div>
    <div class="row"><input readonly value=${link} /><button class="sm nf" style="flex:none" onClick=${copy}>コピー</button></div>
    ${S.players.map((p) => html`<div class="row"><div><span class=${'dot' + (p.online ? ' on' : '')}></span> ${p.name}${p.id === S.room.hostId ? html` <span class="tag acc">代表者</span>` : ''}</div>${S.me.isHost && p.id !== S.me.id ? html`<button class="sm ghost nf" style="flex:none" onClick=${() => act({ type: 'kick', pid: p.id })}>退出</button>` : ''}</div>`)}
    ${S.me.isHost ? html`<button class="ghost full" onClick=${() => setTab('settings')}>⚙ 大会設定を確認・変更</button>
      <${B} cls="pri full" dis=${S.players.length !== n} confirmMsg="大会を開始します。開始後は大会設定を変更できません。よろしいですか？" onClick=${() => act({ type: 'startTournament' })}>大会開始（設定を確定）</${B}>` : html`<div class="mut">代表者が大会を開始するまでお待ちください</div>`}
  </div>`;
}

function FinishBtn({ S }) {
  const running = (S.short ? 1 : 0) + S.longs.filter((l) => l.status === 'running' || l.status === 'judging').length;
  const go = (mode) => act({ type: 'finish', mode });
  return html`<div class="card red stack"><h3>大会終了</h3>
    ${running ? html`<div class="small">進行中のゲームが${running}件あります。<br/>長時間ゲームは「集計して終了」で現時点の結果を確定、「中止」で得点なしにします。進行中の短時間ゲームは中止されます。</div>
      <div class="grid2"><${B} cls="red" confirmMsg="進行中の長時間ゲームを集計して大会を終了しますか？" onClick=${() => go('finalize')}>集計して終了</${B}><${B} confirmMsg="進行中のゲームを全て中止して大会を終了しますか？" onClick=${() => go('cancel')}>中止して終了</${B}></div>`
      : html`<${B} cls="red full" confirmMsg="大会を終了して最終順位の確定に進みますか？" onClick=${() => go(null)}>大会終了 → 最終順位へ</${B}>`}
  </div>`;
}

// ---------------- short games ----------------
function Short({ S }) {
  const [rounds, setRounds] = useState({});
  if (S.short) return html`<${ShortGame} S=${S} g=${S.short} />`;
  if (S.room.phase !== 'running') return html`<div class="card">大会開始後にプレイできます</div>`;
  const n = S.players.length;
  return html`<div class="card"><button class="pri full" onClick=${() => act({ type: 'shortRandom' })}>🎰 ランダムでゲームを選ぶ</button></div>
    ${S.catalog.short.map((g) => {
      const ok = g.minP <= n && g.maxP >= n;
      return html`<div class="card"><div class="row"><div><b>${g.name}</b></div><button class="sm nf" style="flex:none" disabled=${!ok} onClick=${() => act({ type: 'shortOpen', game: g.id, rounds: rounds[g.id] })}>選ぶ</button></div>
        <div class="mut small" style="white-space:pre-wrap;margin-top:4px">${g.rules}</div>${!ok ? html`<div class="red-t small">${g.minP}〜${g.maxP}人用</div>` : ''}</div>`;
    })}`;
}

const purposeName = { normal: '', gekokujo: '下剋上', revival: '敗者復活戦', tiebreak: '最下位決定戦' };

function ShortGame({ S, g }) {
  const me = S.me.id;
  const playing = g.participants.includes(me);
  const canCtl = playing || S.me.isHost;
  const head = html`<div class="card acc"><div class="row"><h2 style="margin:0">${g.name}</h2>${g.mult !== 1 ? html`<span class="tag red nf" style="flex:none">${g.mult}倍</span>` : ''}</div>
    ${g.purpose !== 'normal' && html`<div class="acc-t"><b>${purposeName[g.purpose]}</b>：${g.participants.map((p) => nm(S, p)).join(' vs ')}</div>`}
    ${g.doubles.length ? html`<div class="small">倍プッシュ：${g.doubles.map((p) => html`<span class="tag red">${nm(S, p)}</span>`)}</div>` : ''}
    ${!playing && html`<div class="mut">あなたはこのゲームの参加者ではありません（観戦中）</div>`}</div>`;
  if (g.phase === 'rules') {
    const declared = g.doubles.includes(me);
    return html`${head}<div class="card"><h3>ルール</h3><div style="white-space:pre-wrap">${g.rules}</div>
      ${g.roundsCfg && html`<label class="f">ラウンド数</label><select value=${g.rounds} disabled=${!canCtl} onChange=${(e) => act({ type: 'shortRounds', rounds: Number(e.target.value) })}>${Array.from({ length: g.roundsCfg.max - g.roundsCfg.min + 1 }, (_, i) => g.roundsCfg.min + i).map((r) => html`<option value=${r}>${r}ラウンド</option>`)}</select>`}
      <div class="mut small" style="margin-top:6px">参加者：${g.participants.map((p) => nm(S, p)).join('、')}</div></div>
      ${g.purpose === 'normal' && playing && S.room.settings.rescue.double.on && html`<div class="card">${declared ? html`<div class="row"><b class="red-t">倍プッシュ宣言済み（獲得pt×2）</b><button class="sm nf" style="flex:none" onClick=${() => act({ type: 'cancelDouble', target: { kind: 'short', id: g.id } })}>取消</button></div>`
        : html`<${B} cls="full" dis=${S.rescue.doubleLeft <= 0 || g.mult !== 1} confirmMsg="このゲームで倍プッシュを使いますか？（大会中${S.room.settings.rescue.double.count}回のみ）" onClick=${() => act({ type: 'declareDouble', target: { kind: 'short', id: g.id } })}>🔥 倍プッシュ宣言（残り${S.rescue.doubleLeft}回）</${B}>`}</div>`}
      ${g.purpose === 'normal' && S.me.isHost && S.rescue.chanceLeft > 0 && g.mult === 1 && html`<div class="card"><${B} cls="full" confirmMsg=${`このゲームを逆転チャンス（${S.room.settings.rescue.chance.mult}倍）にしますか？全員に公開されます。倍プッシュ宣言は返却されます。`} onClick=${() => act({ type: 'activateChance', target: { kind: 'short', id: g.id } })}>⚡ 逆転チャンス発動（${S.room.settings.rescue.chance.mult}倍）</${B}></div>`}
      <div class="grid2"><${B} cls="pri" dis=${!canCtl} onClick=${() => act({ type: 'shortStart' })}>スタート</${B}><${B} dis=${!(S.me.isHost || g.openedBy === me)} onClick=${() => act({ type: 'shortAbort' })}>やめる</${B}></div>`;
  }
  if (g.phase === 'result') return html`${head}<${ShortResult} S=${S} g=${g} canCtl=${canCtl} />`;
  const C = GAMEUI[g.type] || SimulUI;
  return html`${head}<${C} S=${S} g=${g} st=${g.state} playing=${playing} />
    <div style="margin-top:20px"><${B} cls="ghost full sm" dis=${!(S.me.isHost || g.openedBy === me)} confirmMsg="このゲームを途中で中止しますか？得点は反映されません。" onClick=${() => act({ type: 'shortAbort' })}>途中中止</${B}></div>`;
}

function ShortResult({ S, g, canCtl }) {
  const R = g.ranking;
  const rp = S.room.settings.rankPoints;
  const rows = g.participants.slice().sort((a, b) => R.ranks[a] - R.ranks[b]);
  const ranksArr = rows.map((p) => R.ranks[p]);
  const tie = new Set(ranksArr).size !== ranksArr.length;
  return html`<div class="card"><h3>結果</h3>${g.type === 'roulette' && html`<div class="mut pulse">運命の結果…</div>`}<table><tr><th>順位</th><th>名前</th><th>ゲーム内</th>${g.purpose === 'normal' && html`<th class="right">獲得</th>`}</tr>
    ${rows.map((p, i) => { const base = rp[R.ranks[p] - 1] || 0; const pts = base * g.mult * (g.doubles.includes(p) ? 2 : 1); return html`<tr class="final-row" style=${`animation-delay:${i * 0.25}s`}><td><b>${R.ranks[p]}位</b></td><td>${nm(S, p)}${g.doubles.includes(p) ? ' 🔥' : ''}</td><td>${R.display ? R.display[p] : R.scores[p]}</td>${g.purpose === 'normal' && html`<td class="n">+${pts}</td>`}</tr>`; })}</table>
    ${tie && html`<div class="acc-t small" style="margin-top:8px">同点があります。「同順位で確定」か「再戦」を選べます。</div>`}</div>
    <div class="grid2"><${B} cls="pri" dis=${!canCtl} onClick=${() => act({ type: 'shortConfirm' })}>${tie ? '同順位で確定' : '結果を確定'}</${B}><${B} dis=${!canCtl} onClick=${() => act({ type: 'shortRematch' })}>再戦</${B}></div>
    <div style="margin-top:8px"><${B} cls="ghost full sm" dis=${!(S.me.isHost || g.openedBy === S.me.id)} confirmMsg="結果を破棄して中止しますか？" onClick=${() => act({ type: 'shortAbort' })}>結果を破棄して中止</${B}></div>`;
}

const Totals = ({ S, g, st, label = '合計' }) => html`<div class="card"><h3>${label}</h3>${g.participants.map((p) => html`<div class="row"><div>${nm(S, p)}</div><div class="right"><b>${st.totals[p]}</b></div></div>`)}</div>`;
const NextBtn = ({ g, st, playing }) => html`<${B} cls="pri full" dis=${!playing && !store.S.me.isHost} onClick=${() => act({ type: 'shortAct', op: 'next', round: st.round })}>${st.round >= g.rounds ? '結果を見る' : '次のラウンドへ'}</${B}>`;
const RoundHdr = ({ g, st }) => html`<div class="mut">ラウンド ${st.round} / ${g.rounds}</div>`;

function SimulUI({ S, g, st, playing }) {
  const [val, setVal] = useRoundState(st.round, '');
  const inp = st.input;
  const submit = (v) => act({ type: 'shortAct', op: 'submit', round: st.round, value: v });
  const last = st.history[st.history.length - 1];
  const fmtSub = (v) => (v === undefined ? '-' : String(v));
  return html`<div class="card"><${RoundHdr} g=${g} st=${st} />
      ${st.info && st.info.topic && html`<h2 class="center">${st.info.topic[0]} or ${st.info.topic[1]}</h2>`}
      ${st.info && st.info.prompt && html`<h2 class="center">${st.info.prompt}</h2>`}
      ${st.extra && st.extra.myMoney !== undefined && html`<div class="acc-t">あなたの残り：${st.extra.myMoney}pt</div>`}
      ${st.phase === 'input' && playing && (st.mySub !== null ? html`<div class="secret center">送信済み：<b>${fmtSub(st.mySub)}</b><div class="mut">全員の回答を待っています</div></div>` : html`
        ${inp.kind === 'number' && html`<div class="row"><input type="number" inputmode="numeric" min=${inp.min} max=${inp.max} value=${val} onInput=${(e) => setVal(e.target.value)} placeholder=${`${inp.min}〜${inp.max}`} style="font-size:26px;text-align:center" /><${B} cls="pri" onClick=${() => submit(Number(val))}>決定</${B}></div>`}
        ${inp.kind === 'choice' && html`<div class="grid2">${inp.options.map((o) => html`<${B} cls="choice" onClick=${() => submit(o)}>${o}</${B}>`)}</div>`}
        ${inp.kind === 'card' && html`<div class="cards">${inp.options.map((c) => html`<button class="c" disabled=${busy} onClick=${() => submit(c)}>${c}</button>`)}</div>`}
        ${inp.kind === 'text' && html`<div class="row"><input value=${val} maxlength="30" onInput=${(e) => setVal(e.target.value)} placeholder="回答" /><${B} cls="pri" onClick=${() => submit(val)}>決定</${B}></div>`}`)}
      ${st.phase === 'input' && html`<div style="margin-top:8px">${g.participants.map((p) => html`<span class=${'tag' + (st.submitted.includes(p) ? ' grn' : '')}>${nm(S, p)} ${st.submitted.includes(p) ? '✓' : '…'}</span>`)}</div>`}
      ${st.phase === 'reveal' && last && html`<h3 style="margin-top:8px">一斉公開！</h3><table>${g.participants.map((p) => html`<tr><td>${nm(S, p)}</td><td><b>${fmtSub(last.subs[p])}</b></td><td class="n">${last.points[p] ? sign(last.points[p]) : ''}</td></tr>`)}</table>
        <div class="acc-t" style="margin:8px 0">${last.summary.winner ? `勝者：${nm(S, last.summary.winner)}` : last.summary.text}</div><${NextBtn} g=${g} st=${st} playing=${playing} />`}
    </div><${Totals} S=${S} g=${g} st=${st} />`;
}

function DiceUI({ S, g, st, playing }) {
  const me = st.cur[S.me.id];
  return html`<div class="card"><${RoundHdr} g=${g} st=${st} />
    ${playing && me && html`<div class="center"><div class="mut">このラウンドの得点</div><div class="huge">${me.pot}</div><div>${me.rolls.map((d) => html`<span class=${'tag' + (d === 1 ? ' red' : '')}>🎲${d}</span>`)}</div>
      ${me.bust && html`<div class="red-t"><b>1が出た！このラウンドは0点</b></div>`}
      ${!me.done ? html`<div class="grid2" style="margin-top:10px"><${B} cls="pri choice" onClick=${() => act({ type: 'shortAct', op: 'roll' })}>振る</${B}><${B} cls="choice" dis=${!me.rolls.length} onClick=${() => act({ type: 'shortAct', op: 'stop' })}>確定</${B}></div>` : !me.bust && html`<div class="grn-t">+${me.pot} 確定</div>`}</div>`}
    <div class="hr"></div>${g.participants.map((p) => { const c = st.cur[p]; return html`<div class="row small"><div>${nm(S, p)}</div><div>${c.rolls.length}回 ${c.done ? (c.bust ? '💥' : `✓ +${c.pot}`) : '振り中…'}</div></div>`; })}
    ${st.phase === 'reveal' && html`<div style="margin-top:10px"><${NextBtn} g=${g} st=${st} playing=${playing} /></div>`}</div><${Totals} S=${S} g=${g} st=${st} />`;
}

function RussianUI({ S, g, st, playing }) {
  const turnP = st.order[st.turn];
  const myTurn = st.phase === 'play' && turnP === S.me.id;
  const last = st.history[st.history.length - 1];
  return html`<div class="card"><${RoundHdr} g=${g} st=${st} /><div class="mut">ハズレは1枚。誰も自分のカードは見えません。</div>
    <div style="margin:8px 0">${st.order.map((p, i) => html`<span class=${'tag' + (i === st.turn && st.phase === 'play' ? ' acc' : '')}>${i + 1}. ${nm(S, p)}</span>`)}</div>
    ${st.actions.map((a) => html`<div class="small">${nm(S, a.p)}：${a.swap ? `${nm(S, a.swap)}と交換` : 'そのまま'}</div>`)}
    ${myTurn && html`<div class="secret stack" style="margin-top:8px"><b>あなたの番！</b><${B} cls="full" onClick=${() => act({ type: 'shortAct', op: 'keep' })}>そのまま</${B}>
      <div class="mut">誰かと交換：</div><div class="grid2">${g.participants.filter((p) => p !== S.me.id).map((p) => html`<${B} onClick=${() => act({ type: 'shortAct', op: 'swap', target: p })}>${nm(S, p)}</${B}>`)}</div></div>`}
    ${st.phase === 'play' && !myTurn && html`<div class="mut" style="margin-top:8px">${nm(S, turnP)}の番です…</div>`}
    ${st.phase === 'reveal' && last && html`<h2 class="center red-t" style="margin-top:10px">💀 ハズレ：${nm(S, last.loser)}</h2><${NextBtn} g=${g} st=${st} playing=${playing} />`}
  </div><${Totals} S=${S} g=${g} st=${st} />`;
}

function ChickenUI({ S, g, st, playing }) {
  const m = st.mine;
  const sum = m ? m.cards.reduce((a, b) => a + b, 0) : 0;
  const last = st.history[st.history.length - 1];
  return html`<div class="card"><${RoundHdr} g=${g} st=${st} />
    ${playing && m && st.phase === 'play' && html`<div class="center"><div class="cards" style="justify-content:center">${m.cards.map((c) => html`<div class="c">${c}</div>`)}</div><div class="huge">${sum}</div>
      ${m.bust ? html`<div class="red-t"><b>バースト！0点</b></div>` : m.done ? html`<div class="grn-t">${sum}で止めた</div>` : html`<div class="grid2"><${B} cls="pri choice" onClick=${() => act({ type: 'shortAct', op: 'draw' })}>引く</${B}><${B} cls="choice" onClick=${() => act({ type: 'shortAct', op: 'stop' })}>止める</${B}></div>`}</div>`}
    ${st.phase === 'play' && html`<div class="hr"></div>${g.participants.map((p) => html`<div class="row small"><div>${nm(S, p)}</div><div>${st.others[p].count}枚 ${st.others[p].done ? '✓' : '考え中…'}</div></div>`)}`}
    ${st.phase === 'reveal' && last && html`<h3>一斉公開！</h3><table>${g.participants.map((p) => { const r = last.res[p]; return html`<tr><td>${nm(S, p)}</td><td>${r.cards.join(' ')}</td><td class="n">${r.bust ? html`<span class="red-t">💥${r.sum}</span>` : r.sum}</td></tr>`; })}</table><div style="margin-top:8px"><${NextBtn} g=${g} st=${st} playing=${playing} /></div>`}
  </div><${Totals} S=${S} g=${g} st=${st} />`;
}

function ClockUI({ S, g, st, playing }) {
  const [t0, setT0] = useRoundState(st.round, null);
  const last = st.history[st.history.length - 1];
  return html`<div class="card"><${RoundHdr} g=${g} st=${st} /><div class="center"><div class="mut">目標</div><div class="huge">${st.target}秒</div></div>
    ${st.phase === 'play' && playing && (st.mine !== null ? html`<div class="secret center">送信済み。全員を待っています</div>` : t0 === null
      ? html`<button class="pri reactbtn" onClick=${() => setT0(performance.now())}>スタート</button>`
      : html`<button class="red reactbtn" onClick=${() => { const ms = performance.now() - t0; act({ type: 'shortAct', op: 'submit', round: st.round, ms }); }}>ストップ</button><div class="mut center">計測中…（経過時間は非表示）</div>`)}
    ${st.phase === 'play' && html`<div>${g.participants.map((p) => html`<span class=${'tag' + (st.submitted.includes(p) ? ' grn' : '')}>${nm(S, p)} ${st.submitted.includes(p) ? '✓' : '…'}</span>`)}</div>`}
    ${st.phase === 'reveal' && last && html`<table>${g.participants.map((p) => html`<tr><td>${nm(S, p)}</td><td>${last.res[p].sec}秒</td><td class="n">ズレ ${last.res[p].diff}</td></tr>`)}</table><div style="margin-top:8px"><${NextBtn} g=${g} st=${st} playing=${playing} /></div>`}
  </div><${Totals} S=${S} g=${g} st=${st} label="ズレ合計（秒・小さいほど上位）" />`;
}

function MemoryUI({ S, g, st, playing }) {
  useTick(200);
  const [val, setVal] = useRoundState(st.round, '');
  const last = st.history[st.history.length - 1];
  return html`<div class="card"><${RoundHdr} g=${g} st=${st} />
    ${st.phase === 'show' && html`<div class="center"><div class="mut">覚えろ！（${st.len}桁）</div><div class="huge" style="letter-spacing:6px">${st.digits}</div><div class="mut">あと ${Math.max(0, Math.ceil((st.showUntil - now()) / 1000))}秒</div></div>`}
    ${st.phase === 'input' && playing && (st.mine !== null ? html`<div class="secret center">送信済み</div>` : html`<div class="mut">${st.len}桁の数字を入力</div><div class="row"><input inputmode="numeric" value=${val} onInput=${(e) => setVal(e.target.value)} style="font-size:26px;text-align:center;letter-spacing:4px" /><${B} cls="pri" onClick=${() => act({ type: 'shortAct', op: 'submit', round: st.round, value: val })}>決定</${B}></div>`)}
    ${st.phase === 'input' && html`<div style="margin-top:6px">${g.participants.map((p) => html`<span class=${'tag' + (st.submitted.includes(p) ? ' grn' : '')}>${nm(S, p)} ${st.submitted.includes(p) ? '✓' : '…'}</span>`)}</div>`}
    ${st.phase === 'reveal' && last && html`<div class="center">正解：<b style="font-size:24px;letter-spacing:4px">${last.digits}</b></div><table>${g.participants.map((p) => html`<tr><td>${nm(S, p)}</td><td>${last.res[p].ans || '-'}</td><td>${last.res[p].ok ? '⭕' : '❌'}</td></tr>`)}</table><div style="margin-top:8px"><${NextBtn} g=${g} st=${st} playing=${playing} /></div>`}
  </div><${Totals} S=${S} g=${g} st=${st} label="正解数" />`;
}

function ReactionUI({ S, g, st, playing }) {
  const recv = useRef(null);
  const [, force] = useState(0);
  useEffect(() => { if (st.phase === 'go') { recv.current = performance.now(); force((x) => x + 1); } }, [st.phase, st.round]);
  const last = st.history[st.history.length - 1];
  const press = () => {
    if (st.mine) return;
    const ms = st.phase === 'go' && recv.current ? performance.now() - recv.current : undefined;
    act({ type: 'shortAct', op: 'press', round: st.round, ms });
  };
  const show = st.phase === 'wait' || st.phase === 'go';
  return html`<div class="card"><${RoundHdr} g=${g} st=${st} />
    ${show && playing && (st.mine ? html`<div class="secret center">${st.mine.foul ? html`<b class="red-t">フライング！失格</b>` : `${st.mine.ms}ms`}</div>`
      : html`<button class=${'reactbtn ' + (st.phase === 'go' ? 'go' : 'wait')} onPointerDown=${press}>${st.phase === 'go' ? '押せ！' : '待て…'}</button>`)}
    ${show && html`<div style="margin-top:6px">${g.participants.map((p) => html`<span class=${'tag' + (st.pressed.includes(p) ? ' grn' : '')}>${nm(S, p)} ${st.pressed.includes(p) ? '✓' : ''}</span>`)}</div>`}
    ${st.phase === 'reveal' && last && html`<table>${g.participants.map((p) => { const r = last.res[p]; return html`<tr><td>${nm(S, p)}</td><td>${r.foul ? html`<span class="red-t">フライング</span>` : r.timeout ? '時間切れ' : `${r.ms}ms`}</td><td>${last.winner === p ? '👑' : ''}</td></tr>`; })}</table><div style="margin-top:8px"><${NextBtn} g=${g} st=${st} playing=${playing} /></div>`}
  </div><${Totals} S=${S} g=${g} st=${st} label="勝利数" />`;
}
const GAMEUI = { dice: DiceUI, russian: RussianUI, chicken: ChickenUI, clock: ClockUI, memory: MemoryUI, reaction: ReactionUI };

// ---------------- long games ----------------
const statusLabel = { running: '進行中', judging: '判定中（お題公開）', final: '集計確定', cancelled: '中止' };
const kindName = { violation: '違反', achieve: '達成', expose: '見破り' };

function Long({ S }) {
  useTick();
  const open = S.longs.filter((l) => l.status === 'running' || l.status === 'judging');
  const done = S.longs.filter((l) => !(l.status === 'running' || l.status === 'judging'));
  const [showDone, setShowDone] = useState(false);
  return html`${S.room.phase !== 'running' && html`<div class="card">大会開始後に使用できます</div>`}
    ${open.map((l) => html`<${LongCard} S=${S} l=${l} />`)}
    ${!open.length && html`<div class="card mut">進行中の長時間ゲームはありません</div>`}
    ${S.me.isHost && S.room.phase === 'running' && open.length < S.room.settings.maxLong && html`<${LongStart} S=${S} open=${open} />`}
    ${!S.me.isHost && html`<div class="mut small">長時間ゲームの開始・終了は代表者が行います</div>`}
    ${done.length > 0 && html`<button class="ghost full" style="margin-top:10px" onClick=${() => setShowDone(!showDone)}>終了したゲーム（${done.length}）${showDone ? '▲' : '▼'}</button>${showDone && done.slice().reverse().map((l) => html`<${LongCard} S=${S} l=${l} />`)}`}`;
}

function LongStart({ S, open }) {
  const [types, setTypes] = useState([]);
  const [min, setMin] = useState('30');
  const [custom, setCustom] = useState('');
  const [scoring, setScoring] = useState('rank');
  const [diff, setDiff] = useState('all');
  const [cfg, setCfg] = useState({});
  const [pool, setPool] = useState({});
  const left = S.room.settings.maxLong - open.length;
  const toggle = (id) => setTypes(types.includes(id) ? types.filter((t) => t !== id) : types.length < left ? [...types, id] : types);
  const start = async () => {
    const minutes = min === 'none' ? null : min === 'custom' ? Number(custom) : Number(min);
    const customPools = {};
    for (const t of types) if (pool[t] && pool[t].trim()) customPools[t] = pool[t].split(/\n|、|,/).map((x) => x.trim()).filter(Boolean);
    const r = await act({ type: 'longStart', types, minutes, scoring, difficulty: diff, custom: customPools, cfg });
    if (r.ok) { setTypes([]); setPool({}); }
  };
  const setC = (t, k, v) => setCfg({ ...cfg, [t]: { ...(cfg[t] || {}), [k]: v } });
  return html`<div class="card acc"><h3>長時間ゲームを開始（あと${left}種類）</h3>
    ${S.catalog.long.map((c) => { const busyT = open.some((o) => o.type === c.id); return html`<div style="margin:8px 0"><button class=${'full ' + (types.includes(c.id) ? 'sel pri' : '')} disabled=${busyT} onClick=${() => toggle(c.id)} style="text-align:left">${types.includes(c.id) ? '☑' : '☐'} ${c.name}${busyT ? '（進行中）' : ''}</button>
      ${types.includes(c.id) && html`<div class="small mut" style="margin:6px 2px">${c.rules}</div>
        <div class="grid2">${Object.keys(c.cfg).map((k) => html`<div><label class="f">${{ penalty: '違反の点', success: '成功の点', exposeBonus: '見破った人', exposed: '見破られた人', per: '配布数' }[k]}</label><input type="number" value=${(cfg[c.id] || {})[k] ?? c.cfg[k]} onInput=${(e) => setC(c.id, k, e.target.value)} /></div>`)}</div>
        ${c.id !== 'prophecy' && html`<label class="f">お題の手動設定（任意・改行区切り。入力するとこの中からランダム配布）</label><textarea value=${pool[c.id] || ''} onInput=${(e) => setPool({ ...pool, [c.id]: e.target.value })}></textarea>`}`}</div>`; })}
    <label class="f">制限時間</label><select value=${min} onChange=${(e) => setMin(e.target.value)}><option value="15">15分</option><option value="30">30分</option><option value="60">60分</option><option value="none">無制限</option><option value="custom">自由設定</option></select>
    ${min === 'custom' && html`<input type="number" placeholder="分" value=${custom} onInput=${(e) => setCustom(e.target.value)} style="margin-top:6px" />`}
    <label class="f">得点方式</label><select value=${scoring} onChange=${(e) => setScoring(e.target.value)}><option value="rank">順位方式（終了時のゲーム内得点で順位→順位ポイント）</option><option value="direct">直接方式（承認ごとに総合得点へ直接加点・減点）</option></select>
    <label class="f">お題の難易度</label><select value=${diff} onChange=${(e) => setDiff(e.target.value)}><option value="all">すべて</option><option value="1">かんたん</option><option value="2">ふつう</option><option value="3">むずかしい</option></select>
    <div style="margin-top:12px"><${B} cls="pri full" dis=${!types.length} onClick=${start}>開始（${types.length}種類）</${B}></div></div>`;
}

function LongCard({ S, l }) {
  const me = S.me.id;
  const others = S.players.filter((p) => p.id !== me);
  const [guess, setGuess] = useState({});
  const [preds, setPreds] = useState([{ about: '', text: '' }, { about: '', text: '' }]);
  const running = l.status === 'running';
  const judging = l.status === 'judging';
  const open = running || judging;
  const mine = l.assign[me];
  const report = (a) => act({ type: 'longAct', lgId: l.id, op: 'report', ...a }, '申告しました。他の人の承認待ちです');
  const achieved = (i) => l.reports.some((r) => r.kind === 'achieve' && r.subject === me && r.detail.index === i && (r.status === 'pending' || r.status === 'approved'));
  const T = l.type;
  // my secret / what I can see
  let secret = null;
  if (T === 'ngword' || T === 'ngaction') secret = html`<div class="secret"><div class="mut">あなたの${T === 'ngword' ? 'NGワード' : 'NGアクション'}</div><b>${mine === 'hidden' ? '？？？（あなたには見えません）' : mine.word}</b></div>`;
  else if (T === 'forbidden') secret = html`<div class="secret"><div class="mut">あなたの禁止回答（全員に公開）</div><b style="font-size:22px">「${mine.word}」</b></div>`;
  else if (T === 'mission' && mine && mine !== 'hidden') secret = html`<div class="secret stack"><div class="mut">あなたの秘密ミッション（自分だけ）</div>${mine.items.map((m, i) => html`<div class="row"><div>${i + 1}. ${m}</div>${open && html`<${B} cls="sm nf" dis=${achieved(i)} onClick=${() => report({ kind: 'achieve', index: i })}>${achieved(i) ? '申告済' : '達成'}</${B}>`}</div>`)}</div>`;
  else if (T === 'target' && mine && mine !== 'hidden') secret = html`<div class="secret"><div class="mut">あなたのターゲット（自分だけ）</div><b>${nm(S, mine.target)}</b> に「<b class="acc-t">${mine.word}</b>」と言わせろ！${open && html`<div style="margin-top:8px"><${B} cls="pri full" dis=${achieved(0)} onClick=${() => report({ kind: 'achieve' })}>${achieved(0) ? '申告済み' : '言わせた！（達成申告）'}</${B}></div>`}</div>`;
  else if ((T === 'hidden' || T === 'lie') && mine && mine !== 'hidden') secret = html`<div class="secret"><div class="mut">${T === 'hidden' ? 'あなたの潜伏ワード（会話に混ぜる）' : 'あなたの嘘エピソード（本当の話として信じ込ませる）'}</div><b class="acc-t">${mine.word}</b>
    ${l.exposed[me] && html`<div class="red-t">見破られました…</div>`}
    ${judging && !l.exposed[me] && html`<div style="margin-top:8px"><${B} cls="pri full" dis=${achieved(0)} onClick=${() => report({ kind: 'achieve' })}>${achieved(0) ? '申告済み' : T === 'hidden' ? '使えた！（成功申告）' : '信じ込ませた！（成功申告）'}</${B}></div>`}
    ${running && html`<div class="mut small" style="margin-top:6px">${T === 'hidden' ? '終了後の判定フェーズで成功申告できます' : '終了後に内容が公開され、成功申告→他の人が判定します'}</div>`}</div>`;
  else if (T === 'prophecy') {
    const P = l.predictions[me];
    secret = html`<div class="secret stack"><div class="mut">あなたの予言（確定後は変更不可・終了まで非公開）</div>
      ${P && P.locked ? P.items.map((it, i) => html`<div class="row"><div><b>${nm(S, it.about)}</b>が「${it.text}」</div>${judging && html`<${B} cls="sm nf" dis=${achieved(i)} onClick=${() => report({ kind: 'achieve', index: i })}>${achieved(i) ? '申告済' : '的中'}</${B}>`}</div>`)
      : running ? html`${preds.slice(0, l.cfg.per || 2).map((p, i) => html`<div class="row"><select value=${p.about} style="flex:0 0 38%" onChange=${(e) => { const n = preds.slice(); n[i] = { ...p, about: e.target.value }; setPreds(n); }}><option value="">誰が</option>${S.players.map((x) => html`<option value=${x.id}>${x.name}</option>`)}</select><input value=${p.text} placeholder="どんな発言/行動" onInput=${(e) => { const n = preds.slice(); n[i] = { ...p, text: e.target.value }; setPreds(n); }} /></div>`)}
        <${B} cls="pri full" confirmMsg="予言を確定します。確定後は変更できません。" onClick=${() => act({ type: 'longAct', lgId: l.id, op: 'setPredictions', items: preds })}>予言を確定</${B}>` : html`<div class="mut">予言なし</div>`}</div>`;
  }
  const showTable = T !== 'prophecy';
  return html`<div class=${'card' + (open ? ' acc' : '')}>
    <div class="row"><h3 style="margin:0">${l.name}</h3><div class="right nf" style="flex:none">${running ? (l.endsAt ? html`<b style="font-size:20px">${fmtTime(l.endsAt - now())}</b>` : html`<span class="tag">無制限</span>`) : html`<span class="tag acc">${statusLabel[l.status]}</span>`}</div></div>
    <div class="mut small">${clock(l.startedAt)}開始 ・ ${l.scoring === 'rank' ? '順位方式' : '直接方式'}${l.endsAt ? ` ・ ${clock(l.endsAt)}終了予定` : ''}</div>
    <details style="margin:6px 0"><summary class="mut small">ルール</summary><div class="small">${l.rules}</div></details>
    ${secret}
    ${showTable && html`<table style="margin-top:8px">${S.players.map((p) => { const a = l.assign[p.id]; let txt = a === 'hidden' ? (p.id === me ? '？？？' : '🔒 秘密') : !a ? '' : a.items ? a.items.join(' / ') : a.target ? `${nm(S, a.target)}に「${a.word}」` : a.word;
      return html`<tr><td style="width:30%">${p.name}${l.exposed[p.id] ? ' 🔍' : ''}</td><td class="small">${txt}</td><td class="n">${l.scores[p.id]}</td>
        <td style="width:1%">${running && (T === 'ngword' || T === 'ngaction' || T === 'forbidden') && p.id !== me && html`<${B} cls="sm red" confirmMsg=${`${p.name}の違反を申告しますか？`} onClick=${() => report({ kind: 'violation', subject: p.id })}>違反</${B}>`}</td></tr>`; })}</table>`}
    ${T === 'prophecy' && html`<table style="margin-top:8px">${S.players.map((p) => { const P = l.predictions[p.id]; return html`<tr><td>${p.name}</td><td class="small">${P ? (P.hidden ? (P.locked ? `🔒 ${P.count}件 確定済` : '未確定') : P.items.map((it) => `${nm(S, it.about)}「${it.text}」`).join(' / ') || '未確定') : ''}</td><td class="n">${l.scores[p.id]}</td></tr>`; })}</table>`}
    ${T === 'hidden' && running && html`<div class="stack" style="margin-top:8px"><div class="mut small">怪しい人の潜伏ワードを見破る（本人が正誤判定）</div>${others.filter((p) => !l.exposed[p.id]).map((p) => html`<div class="row"><input placeholder=${`${p.name}の言葉は？`} value=${guess[p.id] || ''} onInput=${(e) => setGuess({ ...guess, [p.id]: e.target.value })} /><${B} cls="sm nf" onClick=${() => report({ kind: 'expose', subject: p.id, guess: guess[p.id] })}>見破り</${B}></div>`)}</div>`}
    <${Reports} S=${S} l=${l} />
    ${S.me.isHost && open && html`<div class="grid3" style="margin-top:10px">
      ${running ? html`<${B} cls="sm" confirmMsg="終了して判定フェーズ（お題公開）に進みますか？" onClick=${() => act({ type: 'longEnd', lgId: l.id })}>終了</${B}>` : html`<${B} cls="sm pri" confirmMsg="集計を確定しますか？判定待ちの申告は否認扱いになります。" onClick=${() => act({ type: 'longFinalize', lgId: l.id })}>集計確定</${B}>`}
      ${running && html`<${B} cls="sm" confirmMsg="今すぐ集計確定しますか？" onClick=${() => act({ type: 'longFinalize', lgId: l.id })}>即集計</${B}>`}
      <${B} cls="sm ghost" confirmMsg="このゲームを中止しますか？得点は反映されません。" onClick=${() => act({ type: 'longCancel', lgId: l.id })}>中止</${B}></div>`}
  </div>`;
}

function Reports({ S, l }) {
  const me = S.me.id;
  const [all, setAll] = useState(false);
  const list = l.reports.slice().reverse();
  const shown = all ? list : list.filter((r) => r.status === 'pending' || (r.status === 'approved' && r.subject === me && !r.carded && r.kind !== 'achieve')).concat(list.filter((r) => r.status !== 'pending').slice(0, 3));
  const uniq = [...new Map(shown.map((r) => [r.id, r])).values()];
  if (!list.length) return null;
  const desc = (r) => r.kind === 'violation' ? `${nm(S, r.subject)}の違反（申告：${nm(S, r.reporter)}）` : r.kind === 'expose' ? `${nm(S, r.reporter)}が${nm(S, r.subject)}を見破り「${r.detail.guess}」` : `${nm(S, r.subject)}の達成：${r.detail.about ? nm(S, r.detail.about) + '「' + r.detail.text + '」' : r.detail.text}`;
  const stl = { pending: html`<span class="tag acc">判定待ち</span>`, approved: html`<span class="tag grn">承認</span>`, rejected: html`<span class="tag">否認</span>`, revoked: html`<span class="tag">取消</span>` };
  return html`<div style="margin-top:10px"><div class="mut small">申告</div>${uniq.map((r) => html`<div class="card" style="margin:6px 0;padding:10px">
    <div class="small">${desc(r)} ${stl[r.status]} ${r.carded ? html`<span class="tag red">救済カード</span>` : ''} ${r.byHost ? html`<span class="tag">代表者確定</span>` : ''}</div>
    ${r.status === 'pending' && html`<div class="mut small">承認${r.yes} / 否認${r.no}（${r.voters.length}人中過半数で決定）${r.split ? ' ・ 割れたため代表者が確定してください' : ''}</div>
      ${r.voters.includes(me) && html`<div class="grid2" style="margin-top:6px"><${B} cls=${'sm ' + (r.myVote === true ? 'grn' : '')} onClick=${() => act({ type: 'longAct', lgId: l.id, op: 'vote', reportId: r.id, yes: true })}>${r.kind === 'expose' ? '正解（見破られた）' : '承認'}</${B}><${B} cls=${'sm ' + (r.myVote === false ? 'red' : '')} onClick=${() => act({ type: 'longAct', lgId: l.id, op: 'vote', reportId: r.id, yes: false })}>${r.kind === 'expose' ? 'ハズレ' : '否認'}</${B}></div>`}
      ${r.reporter === me && html`<${B} cls="sm ghost full" onClick=${() => act({ type: 'longAct', lgId: l.id, op: 'cancelReport', reportId: r.id })}>申告を取り消す</${B}>`}
      ${S.me.isHost && html`<div class="grid2" style="margin-top:6px"><${B} cls="sm" onClick=${() => act({ type: 'longAct', lgId: l.id, op: 'decide', reportId: r.id, yes: true })}>代表者：承認で確定</${B}><${B} cls="sm" onClick=${() => act({ type: 'longAct', lgId: l.id, op: 'decide', reportId: r.id, yes: false })}>代表者：否認で確定</${B}></div>`}`}
    ${r.status === 'approved' && r.subject === me && !r.carded && (r.kind === 'violation' || r.kind === 'expose') && S.rescue.cardLeft > 0 && html`<${B} cls="sm full" confirmMsg="救済カードを使ってこの減点を無効化しますか？（1回のみ）" onClick=${() => act({ type: 'useCard', lgId: l.id, reportId: r.id })}>🃏 救済カードで無効化</${B}>`}
    ${r.status === 'approved' && S.me.isHost && l.status !== 'cancelled' && html`<${B} cls="sm ghost" confirmMsg="この申告を取り消しますか（誤申告）？" onClick=${() => act({ type: 'longAct', lgId: l.id, op: 'cancelReport', reportId: r.id })}>誤申告として取消</${B}>`}
  </div>`)}<button class="ghost sm" onClick=${() => setAll(!all)}>${all ? '一部だけ表示' : `すべての申告（${list.length}）`}</button></div>`;
}

// ---------------- physical ----------------
const PRESETS = ['500円お土産対決', 'コンビニ1,000円対決', '会計金額予想', 'ダーツ', 'ビリヤード', 'ボウリング', 'トランプ', 'サイコロ'];
function Phys({ S }) {
  const physEvents = S.events.filter((e) => e.kind === 'physical');
  const [edit, setEdit] = useState(null);
  return html`${S.me.isHost && S.room.phase === 'running' ? html`<${PhysForm} S=${S} key=${edit ? edit.id : 'new'} edit=${edit} done=${() => setEdit(null)} />` : html`<div class="card mut">${S.room.phase === 'running' ? '物理ゲームの結果登録は代表者が行います。結果は全端末に即時反映されます。' : '大会開始後に登録できます'}</div>`}
    ${S.entriesOpen.length > 0 && html`<div class="card"><h3>宣言受付中の物理ゲーム</h3>${S.entriesOpen.map((e) => html`<div class="card" style="margin:6px 0"><div class="row"><b>${e.title}</b>${e.mult !== 1 ? html`<span class="tag red nf" style="flex:none">${e.mult}倍</span>` : ''}</div>
      <div class="small">倍プッシュ：${e.doubles.length ? e.doubles.map((p) => nm(S, p)).join('、') : 'なし'}</div>
      ${S.room.settings.rescue.double.on && html`${e.doubles.includes(S.me.id) ? html`<${B} cls="sm full" onClick=${() => act({ type: 'cancelDouble', target: { kind: 'physical', id: e.id } })}>倍プッシュ取消</${B}>` : html`<${B} cls="sm full" dis=${S.rescue.doubleLeft <= 0 || e.mult !== 1} confirmMsg="この競技で倍プッシュを使いますか？" onClick=${() => act({ type: 'declareDouble', target: { kind: 'physical', id: e.id } })}>🔥 倍プッシュ宣言（残り${S.rescue.doubleLeft}）</${B}>`}`}
      ${S.me.isHost && html`<div class="grid2" style="margin-top:6px"><button class="sm pri" onClick=${() => { setEdit({ id: e.id, title: e.title, open: true, mult: e.mult }); scrollTo(0, 0); }}>結果を登録</button>${S.rescue.chanceLeft > 0 && e.mult === 1 ? html`<${B} cls="sm" confirmMsg="この競技を逆転チャンスにしますか？" onClick=${() => act({ type: 'activateChance', target: { kind: 'physical', id: e.id } })}>⚡逆転チャンス</${B}>` : html`<${B} cls="sm ghost" confirmMsg="この受付を削除しますか？" onClick=${() => act({ type: 'entryDelete', id: e.id })}>削除</${B}>`}</div>`}</div>`)}</div>`}
    <div class="card"><h3>物理ゲーム履歴</h3>${physEvents.length ? physEvents.map((e) => html`<div style="margin:8px 0"><div class="row"><b>${e.title}</b><span class="mut small right">${clock(e.at)} ${e.mult !== 1 ? `×${e.mult}` : ''}</span></div>
      <div class="small">${S.players.map((p) => html`<span class="tag">${p.name} ${e.mode === 'rank' ? `${e.ranks[p.id]}位 ` : ''}${sign(e.points[p.id] || 0)}${e.doubles.includes(p.id) ? '🔥' : ''}</span>`)}</div>${e.note && html`<div class="mut small">${e.note}</div>`}
      ${S.me.isHost && S.room.phase === 'running' && html`<div class="row nf" style="margin-top:4px"><button class="sm" onClick=${() => { setEdit({ id: e.id, title: e.title, mode: e.mode, ranks: e.ranks, raw: e.raw, mult: e.mult, note: e.note }); scrollTo(0, 0); }}>修正</button><${B} cls="sm ghost" confirmMsg=${`「${e.title}」を削除しますか？総合得点が再計算されます。`} onClick=${() => act({ type: 'entryDelete', id: e.id })}>削除</${B}></div>`}</div>`) : html`<div class="mut">まだありません</div>`}</div>`;
}

function PhysForm({ S, edit, done }) {
  const P = S.players;
  const [title, setTitle] = useState(edit ? edit.title : '');
  const [mode, setMode] = useState(edit && edit.mode ? edit.mode : 'rank');
  const [ranks, setRanks] = useState(edit && edit.ranks ? { ...edit.ranks } : {});
  const [raw, setRaw] = useState(edit && edit.raw ? { ...edit.raw } : {});
  const [mult, setMult] = useState(String(edit && edit.mult ? edit.mult : 1));
  const [custom, setCustom] = useState('');
  const [note, setNote] = useState(edit && edit.note ? edit.note : '');
  const multV = mult === 'custom' ? Number(custom) : Number(mult);
  const rp = S.room.settings.rankPoints;
  const submit = async () => {
    const r = await act({ type: 'physRecord', id: edit ? edit.id : undefined, title, mode, ranks, raw, mult: multV, note }, edit && !edit.open ? '修正しました' : '登録しました');
    if (r.ok) { done(); setRanks({}); setRaw({}); setNote(''); setTitle(''); }
  };
  return html`<div class="card acc"><h3>${edit ? (edit.open ? `「${edit.title}」の結果登録` : `「${edit.title}」を修正`) : '物理ゲームの結果登録'}</h3>
    <label class="f">競技名</label><input value=${title} onInput=${(e) => setTitle(e.target.value)} placeholder="競技名（下から選択または自由入力）" />
    <div style="margin-top:6px">${PRESETS.map((t) => html`<button class="sm" style="margin:2px" onClick=${() => setTitle(t)}>${t}</button>`)}</div>
    <label class="f">登録方式</label><div class="grid2"><button class=${mode === 'rank' ? 'sel pri' : ''} onClick=${() => setMode('rank')}>順位入力</button><button class=${mode === 'direct' ? 'sel pri' : ''} onClick=${() => setMode('direct')}>得点を直接入力</button></div>
    ${mode === 'rank' ? P.map((p) => html`<div class="row" style="margin-top:6px"><div style="flex:0 0 26%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${p.name}</div><div style="display:flex;gap:4px;flex:1">${P.map((_, i) => html`<button class=${'sm ' + (ranks[p.id] === i + 1 ? 'pri' : '')} style="flex:1;padding:8px 0" onClick=${() => setRanks({ ...ranks, [p.id]: i + 1 })}>${i + 1}位</button>`)}</div></div>`)
      : P.map((p) => html`<div class="row" style="margin-top:6px"><div>${p.name}</div><input type="number" inputmode="numeric" value=${raw[p.id] ?? ''} placeholder="例: 3 / -2" onInput=${(e) => setRaw({ ...raw, [p.id]: e.target.value })} /></div>`)}
    ${mode === 'rank' && html`<div class="mut small" style="margin-top:4px">順位ポイント：${rp.map((v, i) => `${i + 1}位${v}pt`).join(' / ')}（同順位OK）</div>`}
    <label class="f">ポイント倍率</label><select value=${mult} disabled=${edit && edit.open && edit.mult !== 1} onChange=${(e) => setMult(e.target.value)}><option value="1">通常</option><option value="2">2倍</option><option value="3">3倍</option><option value="custom">自由設定</option>${!['1', '2', '3', 'custom'].includes(mult) && html`<option value=${mult}>${mult}倍</option>`}</select>
    ${mult === 'custom' && html`<input type="number" step="0.5" placeholder="倍率" value=${custom} onInput=${(e) => setCustom(e.target.value)} style="margin-top:6px" />`}
    <label class="f">備考（任意）</label><input value=${note} onInput=${(e) => setNote(e.target.value)} />
    <div class="grid2" style="margin-top:12px"><${B} cls="pri" onClick=${submit}>${edit && !edit.open ? '修正を保存' : '登録'}</${B}>${edit ? html`<button onClick=${done}>キャンセル</button>` : html`<${B} onClick=${() => title.trim() ? act({ type: 'physOpen', title }, '宣言受付を開始しました').then((r) => r.ok && setTitle('')) : toast('競技名を入力してください')}>競技前：宣言受付</${B}>`}</div>
    ${!edit && html`<div class="mut small" style="margin-top:6px">倍プッシュ・逆転チャンスを使う競技は、競技前に「宣言受付」を押してから、終了後に結果を登録してください。</div>`}</div>`;
}

// ---------------- ranking ----------------
function Rank({ S }) {
  const min = Math.min(...S.standings.map((r) => r.total));
  const openLongs = S.longs.filter((l) => l.status === 'running' || l.status === 'judging');
  return html`<div class="card"><h3>総合ランキング</h3><table><tr><th>順位</th><th>名前</th><th class="right">総合</th><th class="right">競技数</th></tr>
    ${S.standings.map((r) => html`<tr class=${r.total === min && S.events.length ? 'loser' : ''}><td><b>${r.rank}位</b></td><td>${r.name}${r.total === min && S.events.length ? html` <span class="tag red">暫定最下位</span>` : ''}</td><td class="n" style="font-size:20px">${r.total}</td><td class="n">${r.count}</td></tr>`)}</table></div>
    ${openLongs.length > 0 && html`<div class="card"><h3>進行中の長時間ゲーム</h3>${openLongs.map((l) => html`<div class="small">${l.name}（${statusLabel[l.status]}・${l.scoring === 'rank' ? '順位方式：終了時に反映' : '直接方式：承認ごとに反映済み'}）</div>`)}</div>`}
    <div class="card"><h3>競技別成績</h3>${S.events.length ? html`<div style="overflow-x:auto"><table><tr><th>競技</th>${S.players.map((p) => html`<th class="right">${p.name}</th>`)}</tr>
      ${S.events.map((e) => html`<tr><td class="small">${e.title}${e.mult !== 1 ? html` <span class="tag red">×${e.mult}</span>` : ''}${e.kind === 'duel' && e.winner ? html`<div class="mut">勝者 ${nm(S, e.winner)}</div>` : ''}</td>${S.players.map((p) => html`<td class="n small">${e.kind === 'duel' ? (e.ranks ? `${e.ranks[p.id] || '-'}位` : '') : e.points[p.id] !== undefined ? `${sign(e.points[p.id])}${e.doubles && e.doubles.includes(p.id) ? '🔥' : ''}` : ''}</td>`)}</tr>`)}</table></div>` : html`<div class="mut">まだ競技がありません</div>`}</div>
    <div class="card"><h3>ログ</h3>${S.log.map((l) => html`<div class="small"><span class="mut">${clock(l.at)}</span> ${l.text}</div>`)}</div>`;
}

// ---------------- rescue ----------------
function Rescue({ S, setTab }) {
  const R = S.room.settings.rescue;
  const sorted = S.standings.slice().sort((a, b) => b.total - a.total);
  const p3 = sorted[sorted.length - 2], p4 = sorted[sorted.length - 1];
  const [game, setGame] = useState('giri');
  const [manual, setManual] = useState(false);
  const [mtitle, setMtitle] = useState('');
  const canG = S.room.phase === 'running' && S.rescue.gekokujoLeft > 0 && p4 && (S.me.id === p4.id || S.me.isHost) && p3.total !== p4.total && !S.short;
  const duelGames = S.catalog.short.filter((g) => g.minP <= 2);
  return html`<div class="card"><h3>あなたの救済アイテム</h3>
      <div class="row"><div>🔥 倍プッシュ</div><div class="right"><b>${R.double.on ? `残り${S.rescue.doubleLeft}回` : 'OFF'}</b></div></div>
      <div class="row"><div>🃏 救済カード</div><div class="right"><b>${R.card.on ? `残り${S.rescue.cardLeft}枚` : 'OFF'}</b></div></div>
      <div class="mut small" style="margin-top:6px">倍プッシュ：ミニゲームの開始前画面、または物理ゲームの「宣言受付」で宣言（獲得pt×2、結果判明後は不可）。<br/>救済カード：長時間ゲームで承認された自分への減点に表示されるボタンで使用（譲渡不可）。</div></div>
    <div class="card"><h3>⚔ 下剋上 ${R.gekokujo.on ? `（残り${S.rescue.gekokujoLeft}回）` : '（OFF）'}</h3>
      <div class="small">暫定4位が3位に一騎打ちを挑む。4位が勝てば総合得点を交換、負ければそのまま。</div>
      ${p4 && html`<div style="margin:6px 0">挑戦者：<b>${p4.name}</b>（${p4.total}pt） vs <b>${p3.name}</b>（${p3.total}pt）</div>`}
      ${canG && html`<div class="stack"><div class="grid2"><button class=${!manual ? 'sel pri' : ''} onClick=${() => setManual(false)}>ミニゲームで対決</button><button class=${manual ? 'sel pri' : ''} onClick=${() => setManual(true)}>アプリ外で対決</button></div>
        ${!manual ? html`<select value=${game} onChange=${(e) => setGame(e.target.value)}>${duelGames.map((g) => html`<option value=${g.id}>${g.name}</option>`)}</select><${B} cls="pri full" confirmMsg="下剋上を開始しますか？（大会中の回数を消費）" onClick=${() => act({ type: 'gekokujo', game }).then((r) => r.ok && setTab('short'))}>下剋上を挑む</${B}>`
        : html`<input placeholder="対決内容（例：じゃんけん）" value=${mtitle} onInput=${(e) => setMtitle(e.target.value)} /><div class="grid2">${[p4, p3].map((p) => html`<${B} confirmMsg=${`${p.name}の勝利で確定しますか？`} onClick=${() => act({ type: 'gekokujo', manualWinner: p.id, title: mtitle })}>${p.name}の勝ち</${B}>`)}</div>`}</div>`}
      ${!canG && S.room.phase === 'running' && S.rescue.gekokujoLeft > 0 && html`<div class="mut small">${p3 && p4 && p3.total === p4.total ? '3位と4位が同点のため実施できません' : S.short ? 'ミニゲーム終了後に実施できます' : '暫定4位の人か代表者が開始できます'}</div>`}</div>
    <div class="card"><h3>⚡ 逆転チャンス ${R.chance.on ? `（残り${S.rescue.chanceLeft}回・${R.chance.mult}倍）` : '（OFF）'}</h3><div class="small">代表者が大会終盤に、開始前のミニゲーム or 宣言受付中の物理ゲームで発動。対象競技のポイントが${R.chance.mult}倍、全員参加。倍プッシュとは重複しません。</div></div>
    <div class="card"><h3>🔁 敗者復活戦 ${R.revival.on ? '' : '（OFF）'}</h3><div class="small">全競技終了後、3位と4位の差が${R.revival.threshold}pt以内なら一騎打ち。勝者は罰ゲーム回避、敗者は最弱王。差が${R.revival.threshold}ptを超えたら4位が最弱王。</div></div>
    <div class="card"><h3>救済措置の使用履歴</h3>${S.rescue.history.length ? S.rescue.history.map((h) => html`<div class="small"><span class="mut">${clock(h.at)}</span> ${h.text}</div>`) : html`<div class="mut">まだありません</div>`}</div>`;
}

// ---------------- settings ----------------
function Settings({ S }) {
  const s = S.room.settings;
  const edit = S.me.isHost && S.room.phase === 'lobby';
  const [f, setF] = useState(JSON.parse(JSON.stringify(s)));
  const upd = (k, v) => setF({ ...f, [k]: v });
  const updR = (k, kk, v) => setF({ ...f, rescue: { ...f.rescue, [k]: { ...f.rescue[k], [kk]: v } } });
  const hostP = S.players.find((p) => p.id === S.room.hostId);
  const [to, setTo] = useState('');
  const num = (v) => (v === '' ? '' : Number(v));
  const R = (k, label, fields) => html`<div class="card" style="margin:6px 0;padding:10px"><label class="row"><b>${label}</b><input type="checkbox" style="width:auto;flex:none" checked=${f.rescue[k].on} disabled=${!edit} onChange=${(e) => updR(k, 'on', e.target.checked)} /></label>
    <div class="grid2">${fields.map(([kk, lb]) => html`<div><label class="f">${lb}</label><input type="number" disabled=${!edit} value=${f.rescue[k][kk]} onInput=${(e) => updR(k, kk, num(e.target.value))} /></div>`)}</div></div>`;
  return html`<div class="card"><h3>大会設定 ${!edit ? html`<span class="tag">${S.room.phase === 'lobby' ? '代表者のみ変更可' : '大会中は変更不可（確定済み）'}</span>` : ''}</h3>
    ${[['name', '大会名'], ['subtitle', 'サブタイトル'], ['date', '開催日'], ['penalty', '罰ゲーム']].map(([k, lb]) => html`<label class="f">${lb}</label><input disabled=${!edit} value=${f[k]} onInput=${(e) => upd(k, e.target.value)} />`)}
    <label class="f">参加人数</label><input type="number" disabled=${!edit} value=${f.playerCount} onInput=${(e) => { const n = Math.max(2, Math.min(8, Number(e.target.value) || 4)); upd('playerCount', n); setF((x) => ({ ...x, playerCount: n, rankPoints: Array.from({ length: n }, (_, i) => x.rankPoints[i] ?? Math.max(0, n - i)) })); }} />
    <label class="f">順位ポイント（1位〜）</label><div class="row">${f.rankPoints.slice(0, f.playerCount).map((v, i) => html`<input type="number" disabled=${!edit} value=${v} onInput=${(e) => { const rp = f.rankPoints.slice(); rp[i] = num(e.target.value); upd('rankPoints', rp); }} />`)}</div>
    <label class="f">長時間ゲーム同時進行数（最大3）</label><input type="number" disabled=${!edit} value=${f.maxLong} onInput=${(e) => upd('maxLong', num(e.target.value))} />
    <h3 style="margin-top:14px">救済措置</h3>
    ${R('double', '① 倍プッシュ', [['count', '1人あたり回数']])}
    ${R('gekokujo', '② 下剋上', [['count', '大会中の回数']])}
    ${R('chance', '③ 逆転チャンス', [['count', '大会中の回数'], ['mult', '倍率'], ['minEvents', '発動可能になる競技数']])}
    ${R('card', '④ 救済カード', [['count', '1人あたり枚数']])}
    ${R('revival', '⑤ 敗者復活戦', [['threshold', '開催条件（差pt以内）']])}
    ${edit && html`<${B} cls="pri full" onClick=${() => act({ type: 'updateSettings', settings: f }, '設定を保存しました')}>設定を保存</${B}>`}</div>
    <div class="card stack"><h3>代表者</h3><div>現在：<b>${hostP ? hostP.name : '-'}</b></div>
      ${S.me.isHost ? html`<div class="row"><select value=${to} onChange=${(e) => setTo(e.target.value)}><option value="">変更先を選択</option>${S.players.filter((p) => p.id !== S.me.id).map((p) => html`<option value=${p.id}>${p.name}</option>`)}</select><${B} cls="nf" dis=${!to} onClick=${() => act({ type: 'transferHost', to })}>変更</${B}></div>`
      : html`<${B} cls="sm" dis=${hostP && S.players.find((p) => p.id === hostP.id).online} onClick=${() => act({ type: 'claimHost' })}>代表者が切断中なら引き継ぐ</${B}>`}</div>
    ${S.me.isHost && S.room.phase !== 'lobby' && html`<div class="card red"><h3>新しい大会</h3><div class="mut small">参加者はそのままで得点・ゲームを全てリセットし、設定画面に戻ります。</div><${B} cls="red full" confirmMsg="本当に全ての得点・履歴をリセットして新しい大会を始めますか？" onClick=${() => act({ type: 'resetTournament' })}>得点をリセットして新しい大会へ</${B}></div>`}
    <div class="card"><${B} cls="ghost full" confirmMsg="この端末をルームから退出しますか？（名前と再入室PINで戻れます）" onClick=${() => { socket.emit('leave'); saveSess(null); store.S = null; history.replaceState(null, '', '/'); emitChange(); }}>この端末をルームから退出</${B}><div class="mut small center" style="margin-top:6px">再入室PIN：${S.me.pin}</div></div>`;
}

// ---------------- finale ----------------
function Finale({ S, setTab }) {
  const F = S.finale;
  const [game, setGame] = useState('giri');
  const [mt, setMt] = useState('');
  const duelGames = S.catalog.short.filter((g) => g.minP <= (F && F.participants.length ? F.participants.length : 2) && g.maxP >= (F ? F.participants.length : 2));
  if (S.short) return html`<${ShortGame} S=${S} g=${S.short} />`;
  return html`<div class="card acc center"><h2>大会終了</h2><div>${F.reason}</div></div>
    <${Rank} S=${S} />
    ${F.stage !== 'done' ? html`<div class="card red stack"><h3>${F.stage === 'revival' ? '🔁 敗者復活戦' : '💀 最下位決定戦'}：${F.participants.map((p) => nm(S, p)).join(' vs ')}</h3>
        ${S.me.isHost ? html`<select value=${game} onChange=${(e) => setGame(e.target.value)}>${duelGames.map((g) => html`<option value=${g.id}>${g.name}</option>`)}</select>
          <${B} cls="pri full" onClick=${() => act({ type: 'finaleDuel', game })}>ミニゲームで対決</${B}>
          <div class="mut small">アプリ外で対決した場合は負けた人を選択：</div><input placeholder="対決内容（任意）" value=${mt} onInput=${(e) => setMt(e.target.value)} />
          <div class="grid2">${F.participants.map((p) => html`<${B} confirmMsg=${`${nm(S, p)}が最弱王で確定しますか？`} onClick=${() => act({ type: 'finaleManual', loser: p, title: mt })}>${nm(S, p)}の負け</${B}>`)}</div>` : html`<div class="mut">代表者が対決を開始します</div>`}</div>`
      : html`<div class="card red center"><h3>最弱王が決定しました</h3>${S.me.isHost ? html`<${B} cls="red full" onClick=${() => act({ type: 'announce' })}>🎉 最終結果発表！</${B}>` : html`<div class="mut">代表者の発表を待っています…</div>`}</div>`}
    ${S.me.isHost && html`<${B} cls="ghost full sm" confirmMsg="終了処理を取り消して大会に戻りますか？" onClick=${() => act({ type: 'backToRunning' })}>大会に戻る（終了の取り消し）</${B}>`}`;
}

function Final({ S }) {
  const F = S.final;
  const rows = F.rows.slice().reverse(); // reveal from the top... loser last
  const n = F.rows.length;
  return html`<div class="card center"><div class="mut">${S.room.settings.name}</div><h2>最終結果発表</h2><div class="acc-t">${S.room.settings.subtitle}</div></div>
    ${F.rows.slice(0, n - 1).slice().reverse().map((r, i) => html`<div class="card final-row" style=${`animation-delay:${i * 1.2}s`}><div class="row"><div class="big">${n - 1 - i}<span class="small">位</span></div><div><b style="font-size:22px">${r.name}</b></div><div class="right"><b style="font-size:22px">${r.total}pt</b></div></div></div>`)}
    ${(() => { const L = F.rows[n - 1]; return html`<div class="card loser final-row center" style=${`animation-delay:${(n - 1) * 1.2 + 1}s;padding:24px`}><div class="mut">👑 最弱王 👑</div><div class="huge red-t">${L.name}</div><div>${L.total}pt</div><div style="margin-top:10px"><b>罰ゲーム：${S.room.settings.penalty}</b></div><div class="mut small">${F.reason}</div></div>`; })()}
    <${Rank} S=${S} />
    ${S.me.isHost && html`<${B} cls="full" confirmMsg="得点をリセットして新しい大会を始めますか？（参加者はそのまま）" onClick=${() => act({ type: 'resetTournament' })}>新しい大会を始める</${B}>`}`;
}

render(html`<${App} />`, document.getElementById('app'));
