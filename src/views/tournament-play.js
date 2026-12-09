// Turniermodus (T2): 1-gegen-1-Zähler #/turnier/spiel/<matchId> (Konzept Bild 5). Eigene View, kein Umbau des
// Commander-Lifecounters: zwei Hälften gegenüber (obere gedreht), 20 Leben, Tippen ±1, Halten ±5 (wiederholend),
// gewonnene Partien als Punkte, Mitte = Menü „Bo3 · Partie 2 · 1–0“. Leben je Match in sessionStorage.
// Nichts zoomt, nichts scrollt (tournament.css .tn-lc, wie life.css .lc-screen).
import { sb, must } from '../supabase.js';
import { html, mount, $ } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { loading, empty } from '../lib/parts.js';
import { sheet, toast } from '../lib/ui.js';
import { buzz } from '../lib/prefs.js';
import { t } from '../i18n/index.js';
import { go } from '../router.js';
import { winsNeeded } from '../game/tournament.js';
import { readLives, writeLives, clearLives, slotLabel } from './tournament-ui.js';
import { tstore, loadMembers, people, myMember, tErr, state } from './tournament-data.js';

// Wie im Commander-Zähler (life.js), hier nachgebaut statt importiert (Scope-Sperre life*.js)
const TAP_HOLD_MS = 500;
const TAP_REPEAT_MS = 400;
const TAP_STEP = 5;
const TAP_MOVE = 8;
const TAP_MOVE_FIRED = 40;
const LOW = 5;

const session = () => { try { return globalThis.sessionStorage; } catch { return null; } };

/** @param {HTMLElement} el @param {{ params: { matchId: string }, isStale: () => boolean }} ctx */
export default async function tournamentPlay(el, { params, isStale }) {
  const matchId = params.matchId;
  const gid = /** @type {string} */ (state.groupId);
  mount(el, loading());

  const message = (/** @type {string} */ text, /** @type {string|null} */ tid) => mount(el, html`<div class="tn">
    ${empty('crown', text, '')}<a class="btn soft block" href="${tid ? `#/turnier/${tid}` : '#/turnier'}">${t('tournament.counter.toTournament')}</a></div>`);

  /** @type {string|null} */ let tid = null; /** @type {any} */ let data; /** @type {any[]} */ let members;
  try {
    const rows = /** @type {any[]} */ (await sb.from('tournament_matches').select('tournament_id').eq('id', matchId).then(must));
    tid = rows[0]?.tournament_id || null;
    if (!tid) { if (!isStale()) message(t('tournament.counter.gone'), null); return; }
    [data, members] = await Promise.all([tstore().get(tid), loadMembers(gid)]);
  } catch (e) {
    if (!isStale()) message(tErr(e), tid);
    return;
  }
  if (isStale()) return;
  if (!data || data.t.groupId !== gid) { message(t('tournament.counter.gone'), null); return; }
  const tourId = /** @type {string} */ (tid);
  const ppl = people(members);
  /** @type {any} */ let m = data.matches.find((/** @type {any} */ x) => x.id === matchId);
  if (!m) { message(t('tournament.counter.gone'), tourId); return; }
  if (m.status === 'open') {
    if (!m.a || !m.b) { message(t('tournament.counter.notReady'), tourId); return; }
    try { m = await tstore().startMatch(matchId); } catch (e) {
      if (isStale()) return;
      const fresh = await tstore().get(tourId).catch(() => null);
      const fm = fresh?.matches.find((/** @type {any} */ x) => x.id === matchId);
      if (!fm || fm.status === 'open') { message(tErr(e), tourId); return; }
      m = fm;
    }
    if (isStale()) return;
  }

  // ---------- Zustand
  const store = session();
  const need = winsNeeded(m.bestOf);
  const me = myMember();
  const bottom = /** @type {'a'|'b'} */ (me && m.b === me ? 'b' : 'a');
  const top = /** @type {'a'|'b'} */ (bottom === 'a' ? 'b' : 'a');
  const played = () => (m.winsA || 0) + (m.winsB || 0);
  let lives = readLives(store, matchId, played());
  let stopped = false;
  let sending = false;
  /** @type {Set<any>} */ const timers = new Set();
  const wins = (/** @type {'a'|'b'} */ side) => (side === 'a' ? m.winsA : m.winsB) || 0;
  const name = (/** @type {'a'|'b'} */ side) => ppl.nameOf(m[side]);
  const other = (/** @type {'a'|'b'} */ side) => (side === 'a' ? 'b' : 'a');
  const sheetOpen = () => !!document.querySelector('.sheet-wrap');
  const save = () => writeLives(store, matchId, played(), lives);

  // ---------- Ansicht
  function half(/** @type {'a'|'b'} */ side, /** @type {boolean} */ isTop) {
    return html`<section class="tn-half ${isTop ? 'top' : ''}" data-side="${side}" data-testid="tn-half-${isTop ? 'top' : 'bottom'}">
      <span class="nm">${name(side)}</span>
      <span class="wins" role="img" aria-label="${t('tournament.counter.wins', { name: name(side), w: wins(side), need })}">${Array.from({ length: need }, (_, i) => html`<i class="${i < wins(side) ? 'on' : ''}"></i>`)}</span>
      <span class="life" data-life="${side}" aria-live="polite">${lives[side]}</span>
      <button type="button" class="tn-tap minus" data-side="${side}" data-v="-1" aria-label="${t('tournament.counter.less', { name: name(side) })}">${icon('minus', 28)}</button>
      <button type="button" class="tn-tap plus" data-side="${side}" data-v="1" aria-label="${t('tournament.counter.more', { name: name(side) })}">${icon('plus', 28)}</button>
    </section>`;
  }
  function render() {
    if (stopped) return;
    if (m.status === 'done') { result(); return; }
    el.classList.add('tn-lc-screen');
    mount(el, html`<div class="tn-lc" data-testid="tn-counter" data-match="${matchId}">
      ${half(top, true)}${half(bottom, false)}
      <button type="button" class="tn-mid" data-act="menu" data-testid="tn-mid" aria-label="${t('tournament.counter.menu')}">
        <span class="t">${t('tournament.counter.meta', { bo: m.bestOf, n: played() + 1 })}</span><span class="s">${wins(bottom)}–${wins(top)}</span>
      </button>
    </div>`);
  }
  function paintLives() {
    for (const side of /** @type {Array<'a'|'b'>} */ (['a', 'b'])) {
      const n = /** @type {HTMLElement|null} */ ($(`[data-life="${side}"]`, el));
      if (n) { n.textContent = String(lives[side]); n.classList.toggle('low', lives[side] <= LOW); }
    }
  }
  function result() {
    el.classList.add('tn-lc-screen');
    const w = /** @type {'a'|'b'} */ (m.winner === m.a ? 'a' : 'b');
    mount(el, html`<div class="tn-result" data-testid="tn-result">
      <span class="ic">${icon('trophy', 36)}</span>
      <h2>${t('tournament.counter.wins2', { name: name(w), a: wins(w), b: wins(other(w)) })}</h2>
      <p>${t('tournament.counter.resultSub', { format: t(`tournament.formats.${data.t.format}`), slot: slotLabel(m) })}</p>
      <a class="btn block" href="#/turnier/${tourId}" data-testid="tn-to-tournament">${t('tournament.counter.toTournament')}</a>
    </div>`);
  }

  // ---------- Leben
  function change(/** @type {'a'|'b'} */ side, /** @type {number} */ d) {
    if (stopped || sending || m.status !== 'running') return false;
    const before = lives[side];
    lives = { ...lives, [side]: Math.max(-99, Math.min(999, before + d)) };
    save(); paintLives();
    if (before > 0 && lives[side] <= 0) { holdEnd(); setTimeout(gameEnd, 0); return false; }
    return true;
  }

  // + / − halten = ±5, weiter halten wiederholt; kurz tippen = ±1 (Verhalten wie life.js)
  /** @type {null | { timer: any, btn: HTMLElement, pointer: number, x: number, y: number, fired: boolean }} */ let hold = null;
  let fired = false;
  function holdEnd() {
    if (!hold) return;
    clearTimeout(hold.timer); timers.delete(hold.timer);
    hold.btn.classList.remove('stepping');
    hold = null;
  }
  function holdStep() {
    if (!hold) return;
    const { btn } = hold;
    if (stopped || sheetOpen()) { holdEnd(); return; }
    fired = true; hold.fired = true;
    const side = /** @type {'a'|'b'} */ (btn.dataset.side);
    if (!change(side, Math.sign(Number(btn.dataset.v)) * TAP_STEP)) { holdEnd(); return; }
    buzz(12);
    btn.classList.add('stepping');
    const timer = setTimeout(() => { timers.delete(timer); if (hold && hold.timer === timer) holdStep(); }, TAP_REPEAT_MS);
    timers.add(timer); hold.timer = timer;
  }
  el.addEventListener('pointerdown', (e) => {
    const btn = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (e.target).closest?.('.tn-tap'));
    if (!btn || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    fired = false;
    holdEnd();
    if (stopped || sheetOpen()) return;
    const timer = setTimeout(() => { timers.delete(timer); if (hold && hold.timer === timer) holdStep(); }, TAP_HOLD_MS);
    timers.add(timer);
    hold = { timer, btn, pointer: e.pointerId, x: e.clientX, y: e.clientY, fired: false };
  });
  el.addEventListener('pointermove', (e) => {
    if (hold && e.pointerId === hold.pointer && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > (hold.fired ? TAP_MOVE_FIRED : TAP_MOVE)) holdEnd();
  });
  const release = (/** @type {PointerEvent} */ e) => { if (hold && e.pointerId === hold.pointer) holdEnd(); };
  el.addEventListener('click', (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const tap = /** @type {HTMLElement|null} */ (target.closest?.('.tn-tap'));
    if (tap) {
      if (fired) { fired = false; return; } // der click nach einem gehaltenen ±5 wird verschluckt
      if (change(/** @type {'a'|'b'} */ (tap.dataset.side), Number(tap.dataset.v))) buzz(8);
      return;
    }
    if (target.closest?.('[data-act="menu"]')) openMenu();
  });

  // ---------- Partie-Ende, Eintragen
  function gameEnd() {
    if (stopped || sheetOpen() || m.status !== 'running') return;
    const zero = /** @type {Array<'a'|'b'>} */ (['a', 'b']).filter((x) => lives[x] <= 0);
    if (zero.length === 2) {
      sheet(t('tournament.counter.bothZero'), html`<div class="su-sheet">
        <div class="su-sh-head"><div class="t"><h3>${t('tournament.counter.bothZero')}</h3><small>${t('tournament.counter.bothZeroSub')}</small></div></div>
        <button type="button" class="btn block" data-draw>${t('tournament.counter.draw')}</button>
        <button type="button" class="btn soft block" data-x>${t('tournament.counter.keepPlaying')}</button>
      </div>`, (sh, close) => {
        sh.querySelector('[data-x]')?.addEventListener('click', close);
        sh.querySelector('[data-draw]')?.addEventListener('click', () => { close(); replay(); });
      });
      return;
    }
    if (!zero.length) return;
    const loser = zero[0]; const winner = other(loser);
    sheet(t('tournament.counter.gameTo', { name: name(winner) }), html`<div class="su-sheet" data-testid="tn-game-end">
      <div class="su-sh-head"><div class="t"><h3>${t('tournament.counter.gameTo', { name: name(winner) })}</h3><small>${t('tournament.counter.gameToSub', { loser: name(loser), life: lives[loser] })}</small></div></div>
      <button type="button" class="btn block" data-go data-testid="tn-enter">${t('tournament.counter.enter')}</button>
      <button type="button" class="btn soft block" data-x>${t('tournament.counter.keepPlaying')}</button>
    </div>`, (sh, close) => {
      sh.querySelector('[data-x]')?.addEventListener('click', close);
      const b = /** @type {HTMLButtonElement} */ (sh.querySelector('[data-go]'));
      b.addEventListener('click', async () => { b.disabled = true; if (await report(winner)) close(); else b.disabled = false; });
    });
  }

  function replay() {
    lives = { a: 20, b: 20 }; save(); paintLives();
    toast(t('tournament.counter.drawDone'));
  }

  /** Partie eintragen. false ⇒ nicht angekommen (offline o. Ä.): das Sheet bleibt offen, erneut eintragen möglich. */
  async function report(/** @type {'a'|'b'} */ side) {
    if (sending || stopped) return true;
    sending = true;
    const winnerId = m[side];
    try {
      const next = await tstore().reportGame(matchId, winnerId, played());
      if (stopped) return true;
      m = next;
      lives = { a: 20, b: 20 };
      toast(t('tournament.counter.entered', { name: ppl.nameOf(winnerId) }));
      if (m.status === 'done') { clearLives(store, matchId); result(); return true; }
      save(); render();
      return true;
    } catch (e) {
      if (stopped) return true;
      if (/** @type {any} */ (e)?.code === 'conflict' || /** @type {any} */ (e)?.code === 'match_done') {
        const fresh = await tstore().get(tourId).catch(() => null);
        const fm = fresh?.matches.find((/** @type {any} */ x) => x.id === matchId);
        if (stopped) return true;
        toast(t('tournament.counter.conflict'));
        if (fm) { m = fm; if (m.status === 'done') { clearLives(store, matchId); result(); return true; } }
        save(); render(); // Leben bleiben, Stand neu
        return true;
      }
      toast(tErr(e)); // offline o. Ä.: Leben bleiben, erneut eintragen möglich
      return false;
    } finally { sending = false; }
  }

  function openMenu() {
    if (stopped || sheetOpen() || m.status !== 'running') return;
    sheet(t('tournament.counter.menu'), html`<div class="su-sheet" data-testid="tn-counter-menu">
      <div class="su-sh-head"><div class="t"><h3>${t('tournament.counter.meta', { bo: m.bestOf, n: played() + 1 })}</h3><small>${name(bottom)} ${wins(bottom)}–${wins(top)} ${name(top)}</small></div></div>
      <button type="button" class="sheet-opt" data-concede="${bottom}">${icon('flag', 20)}<span>${t('tournament.counter.concede', { name: name(bottom) })}</span></button>
      <button type="button" class="sheet-opt" data-concede="${top}">${icon('flag', 20)}<span>${t('tournament.counter.concede', { name: name(top) })}</span></button>
      <button type="button" class="sheet-opt" data-draw data-testid="tn-draw">${icon('arrowCounterClockwise', 20)}<span>${t('tournament.counter.draw')}</span></button>
      <button type="button" class="sheet-opt" data-back>${icon('crown', 20)}<span>${t('tournament.counter.toTournament')}</span></button>
    </div>`, (sh, close) => {
      for (const b of sh.querySelectorAll('[data-concede]')) {
        b.addEventListener('click', async () => {
          const loser = /** @type {'a'|'b'} */ (/** @type {HTMLElement} */ (b).dataset.concede);
          /** @type {HTMLButtonElement} */ (b).disabled = true;
          if (await report(other(loser))) close(); else /** @type {HTMLButtonElement} */ (b).disabled = false;
        });
      }
      sh.querySelector('[data-draw]')?.addEventListener('click', () => { close(); replay(); });
      sh.querySelector('[data-back]')?.addEventListener('click', () => { close(); go(`#/turnier/${tourId}`); });
    });
  }

  // ---------- Lebenszyklus
  function stop() {
    if (stopped) return;
    stopped = true;
    holdEnd();
    for (const x of timers) clearTimeout(x);
    timers.clear();
    window.removeEventListener('pointerup', release);
    window.removeEventListener('pointercancel', release);
    window.removeEventListener('hashchange', onHash);
  }
  const onHash = () => { if (location.hash !== `#/turnier/spiel/${matchId}` || isStale()) stop(); };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  window.addEventListener('hashchange', onHash);
  render();
  paintLives();
  // Nach Neuladen mitten im Spiel: steht schon jemand auf 0, gleich fragen
  if (m.status === 'running' && (lives.a <= 0 || lives.b <= 0)) gameEnd();
}
