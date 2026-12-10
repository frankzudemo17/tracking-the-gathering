// Lifecounter (Spec P8, HANDOFF 5.4, Mockup P2 Bildschirme 3–5): Felder je Sitz (Layout + Drehung
// aus layouts.js), Tippen links −1 / rechts +1, Mitte halten = Zug beenden (kurz tippen = Spielmenü) (Zug · Werkzeuge · Verlauf),
// Zähler-Sheet, Randomizer, einfacher Ausscheide-Ablauf (ko.js), Spiel beenden (E4).
// Alle Regeln kommen aus der Engine (P3), alle Schreibvorgänge über den Store (P5):
// Aktion ⇒ act() ⇒ recorder.push(events) + store.publish(state) ⇒ Felder neu zeichnen.
// Render-Strategie: das Brett wird nur bei Layout-/Farbwechsel neu aufgebaut; jede Aktion
// aktualisiert gezielt die Teile der Felder (Zahl, Abzeichen, Knöpfe), die Tippzonen bleiben stehen.
import { sb, must, appUrl, avatarUrls, avatarUrlsNow } from '../supabase.js';
import { state as app } from '../state.js';
import { html, mount, on, $, $$, busy } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { empty, memberName, memberAvatarPath } from '../lib/parts.js';
import { errText, sheet, toast, copyText } from '../lib/ui.js';
import { sharedStore, takeFreshStart } from '../lib/game-store.js';
import { appRand } from '../lib/rand.js';
import { modeColors, fieldStyle, styleText, effectiveMode, fieldImages } from '../lib/field-color.js';
import { act, isLethal, newlyLethal, canUndo, history, killerCandidates, results, starFoes, WINCONS, COUNTER_MAX, POISON_MAX } from '../game/engine.js';
import { LAYOUTS, layoutFor } from '../game/layouts.js';
import { roll } from '../game/rng.js';
import { koPick } from '../game/ko.js';
import { t } from '../i18n/index.js';
import { go } from '../router.js';
import { MEMBER_SELECT } from './groups.js';
import { openFieldColor } from './setup.js';
import { showKo } from './ko.js';
import { attachAttack } from './attack.js';
import { buzz, getPrefs } from '../lib/prefs.js';
import { showIntro } from './intro.js';
import { introDue, introOrder } from './intro-ui.js';
import {
  mmss, signed, counterRows, togglePin, DEFAULT_PINS, rollText, logText, lowLife, cmdLine, shortCmd, byPlace, flickerValue, secondsSince, hitStep, hitDiff,
} from './life-ui.js';

// Ein Store für alle Besuche: die Schreib-Warteschlange je Spiel (Timer, online-Ereignis) lebt
// über Seitenwechsel weiter und wird nicht doppelt angelegt. P9: dieselbe Instanz wie die Spielvorbereitung.
const commanderStore = sharedStore(sb);
// Turniermodus (T3, opts.tour): dieselbe Ansicht gegen eine lokale Quelle (lib/tournament-game.js), ohne
// Commander-Schaden, Steuer, Deck/Commander-Bild, Feldfarbe, Pins, Intro, Live-Block und Commander-Wertung.
const TOUR_PINS = ['poison'];
const TOUR_OMIT = ['tax', 'tax2'];

const DELTA_MS = 1800; // Sammelfenster: Änderungen innerhalb dieser Zeit zählen zur selben Plakette / zum selben Treffer
const DELTA_SHOW_MS = 2800; // so lange bleibt die Plakette nach der letzten Änderung stehen
const FLICKER_MS = 500;
const HOLD_MS = 550; // Mitte so lange halten ⇒ Zug beenden (Ring in life.css läuft gleich lang)
const HOLD_MOVE = 14; // px: weiter verrutscht ⇒ kein Halten mehr
const HOLD_TIP_KEY = 'ttg.hint.hold'; // Zahl der gezeigten Hinweise bzw. 'done' nach dem ersten gehaltenen Zug
const HOLD_TIP_MS = 6000;
const TAP_HOLD_MS = 500; // + oder − so lange halten ⇒ ±TAP_STEP (Franco 12.11.)
const TAP_REPEAT_MS = 400; // weiter halten ⇒ alle 400 ms noch einmal ±TAP_STEP
const TAP_STEP = 5;
const TAP_MOVE_FIRED = 40; // px: nach dem ersten Schritt darf der Daumen etwas wandern
const TAP_MOVE = 8; // px: vor dem ersten Schritt weiter verrutscht ⇒ kein Halten, bleibt ein Tippen (Ziehen beginnt erst ab 14 px, attack-ui DRAG_PX)
const HIT_CLS = ['hit-dmg', 'hit-gain', 'hit-big'];
const HIT_MS = { dmg: 700, gain: 700, big: 1150 }; // Klasse weg nach dem Effekt (650/1100 ms in life.css)
const ROLL_KINDS = ['w6', 'w6x2', 'w20', 'coin', 'player'];
const CTR_ICON = { poison: 'drop', tax: 'coins', tax2: 'coins', energy: 'lightning', exp: 'star', rad: 'radioactive', speed: 'gauge', ring: 'eye', dungeon: 'castleTurret' };
const FLAGS = [['monarch', 'crown'], ['init', 'shieldStar'], ['city', 'buildings']];
const MAX = { poison: POISON_MAX, ...COUNTER_MAX };

const cssUrl = (u) => `url('${String(u).replace(/'/g, '%27')}')`;
const layoutKey = (id) => `ttg.layout.${id}`;
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* Privatmodus */ } };
const reducedMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

/** Drehung ±90° per Container-Einheiten, 180° per transform (Mockup innerStyle). */
const innerStyle = (rot) => (rot === 90 || rot === -90
  ? `position:absolute;top:50%;left:50%;width:100cqh;height:100cqw;transform:translate(-50%,-50%) rotate(${rot}deg)`
  : `position:absolute;inset:0;${rot === 180 ? 'transform:rotate(180deg)' : ''}`);

/** Ruft fn auf, sobald das Sheet (gleich wie: Knopf, Hintergrund, Escape, Seitenwechsel) weg ist. */
function watchClose(sh, fn) {
  const wrap = sh.closest('.sheet-wrap');
  const mo = new MutationObserver(() => { if (!wrap.isConnected) { mo.disconnect(); fn(); } });
  mo.observe(document.body, { childList: true });
}

/** Ungesendete Warteschlangen anderer Spiele (Etappe 3: ein Gerät je Spiel). */
function otherQueues(id) {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('ttg.queue.') && k !== `ttg.queue.${id}`) out.push(k.slice('ttg.queue.'.length));
    }
  } catch { /* gesperrt */ }
  return out;
}

/**
 * @param {HTMLElement} el
 * @param {{ params: { id: string }, isStale: () => boolean }} ctx
 * @param {{ tour?: any }} [opts] Turniermodus: { store, hash, names, need, wins, meta, score, report, newGame, toTournament, done }
 */
export default async function life(el, { params, isStale }, { tour: T = null } = {}) {
  // P3: Merker „hier gestartet“ als erste Anweisung, vor dem ersten await (einmal verbraucht, Entscheid 1 c)
  const freshMark = T ? null : takeFreshStart(params.id);
  const id = params.id;
  const store = T ? T.store : commanderStore;
  const back = html`<div class="head"><a class="icon-btn" href="#/start" aria-label="${t('common.back')}">${icon('back', 20)}</a></div>`;
  let g;
  try { g = await store.loadGame(id); } catch (ex) {
    if (isStale()) return;
    // 0 Zeilen auf games (PGRST116): Spiel gibt es nicht oder RLS verbirgt es (fremde Gruppe) —
    // klarer Hinweis statt „Bitte versuch es nochmal“; andere Ladefehler (Netz) wie bisher.
    if (ex?.code === 'PGRST116') {
      mount(el, html`${back}${empty('warn', t('live.missing.title'), t('live.missing.text'))}<a class="btn block" href="#/start" data-live-missing>${t('live.missing.toStart')}</a>`);
    } else mount(el, html`${back}${empty('warn', t('common.error'), errText(ex))}`);
    return;
  }
  // Anzeigenamen wie überall in der App (Profilname bei Konten), nicht members.display_name
  let names = new Map();
  // Profilbild-Pfade je Spieler (Feld „Profilbild“, Franco 10.12.2026; im Turnier automatisch, wenn vorhanden)
  /** @type {Map<string, string|null>} */
  let avPaths = new Map();
  if (T) { names = T.names; avPaths = T.avatarPaths || new Map(); } // Turnier: Namen wie auf der Turnierseite, keine Abfrage
  else try {
    const ms = await sb.from('members').select(MEMBER_SELECT).in('id', g.players.map((p) => p.member_id)).then(must);
    names = new Map(ms.map((m) => [m.id, memberName(m)]));
    avPaths = new Map(ms.map((m) => [m.id, memberAvatarPath(m)]));
  } catch { /* Rückfall auf die Namen aus loadGame */ }
  const pathList = [...avPaths.values()].filter(Boolean);
  /** @type {Record<string, string|null>} */
  let avUrls = pathList.length ? avatarUrlsNow(pathList) : {};
  /** Profilbild-Adresse des Spielers, sonst null. */
  const avatarOf = (mid) => { const pth = avPaths.get(mid); return pth ? avUrls[pth] || null : null; };
  if (isStale()) return;

  if (g.game.status !== 'live') {
    mount(el, html`${back}${empty('flag', t('life.ended'), t('life.endedSub'))}<a class="btn block" href="#/start">${t('life.toStart')}</a>`);
    return;
  }

  // ---------- Grunddaten
  const rec = store.recorder(id);
  const actor = app.memberships.find((m) => m.playgroup_id === g.game.playgroup_id)?.id ?? null;
  let startedAt = Date.parse(g.game.started_at) || Date.now(); // Turnier: neu je Partie (restartTour)
  const look = document.documentElement.dataset.theme || 'nacht';
  const gp = new Map(g.players.map((p) => [p.member_id, p]));
  const nm = (mid) => names.get(mid) || gp.get(mid)?.name || '?';
  const deckOf = (mid) => g.decks[gp.get(mid)?.deck_id] || null;
  let s = g.state;
  const pl = (mid) => s.players.find((p) => p.id === mid);
  const bySeat = (seat) => s.players.find((p) => p.seat === seat);
  let layout = lsGet(layoutKey(id));
  if (!LAYOUTS.includes(layout)) layout = g.game.layout;

  const others = T ? [] : otherQueues(id); // Turnier: Warteschlangen der Commander-Spiele bleiben unberührt
  if (others.length) { for (const o of others) store.recorder(o); toast(t('life.otherQueue')); }
  store.publish(id, s); // Anzeigetafel hat sofort einen Stand

  // ---------- Laufzeit-Zustand der Ansicht
  const deltas = new Map(); // member_id ⇒ { v, timer }
  const koQueue = [];
  let koOpen = false;
  let endShown = s.finished;
  let menu = null; // offenes Spielmenü { repaint, live, close }
  let ctrSheet = null; // offenes Zähler-Sheet { repaint, close }
  let stopped = false;
  let closeIntro = null; // P3: Spielstart-Intro offen ⇒ Schließ-Funktion
  const timers = new Set();
  // Live (P6): Kanalstatus aus store.subscribe, Fremd-Zustand während einer Geste aufgeschoben
  let chan = null; // letzter Kanalstatus (SUBSCRIBED, CHANNEL_ERROR, TIMED_OUT, CLOSED)
  let unsubLive = () => {};
  let gesture = false; // Finger/Maus auf einem Feld (Tippen oder Ziehen, attack.js)
  let remotePending = null;
  let remoteWhy = null; // Grund des geparkten Fremd-Zustands (P13: nur 'remote' pulst)
  const hits = new Map(); // member_id ⇒ { acc, timer, f } Treffer-Puls je Feld (P13)
  let finishing = false; // dieses Handy beendet gerade selbst (kein Hinweis „beendet“)
  /** @type {{ sh: HTMLElement, close: () => void, keep: () => { pick: string|null, wc: string|null }, repaint: () => void }|null} */
  let endSheet = null; // offenes „Spiel beenden?“-Fenster (P17)
  let hiddenAt = 0;

  // ---------- Felder
  function fieldHtml(p, sl) {
    const d = deckOf(p.id);
    const av = avatarOf(p.id);
    // Turnier ohne Deck: Profilbild als Hintergrund, wenn vorhanden; Commander: Modus des Decks ('avatar' ⇒ Profilbild)
    const st = d ? styleText(fieldStyle(modeColors(d), look, effectiveMode(d, !!av))) : '';
    const arts = d ? fieldImages(d, av) : T && av ? [av] : [];
    return html`<div class="lc-field" data-pid="${p.id}" style="grid-column:${sl.c} / span ${sl.cs};grid-row:${sl.r} / span ${sl.rs};${st}">
      <div class="lc-inner" style="${innerStyle(sl.rot)}">
        <div class="lc-art">${arts.map((u) => html`<i style="--img:${cssUrl(u)}"></i>`)}</div><div class="lc-tint"></div><div class="lc-scrim"></div>
        <div class="lc-top"><span class="who"><b>${nm(p.id)}</b>${T ? winsHtml(p.id) : html`<span>${cmdLine(d)}</span>`}</span>
          <span class="lc-stat"><span class="lc-badges" data-part="badges"></span></span></div>
        <div class="lc-mid">
          <button type="button" class="lc-tap minus" data-act="tap" data-pid="${p.id}" data-v="-1" aria-label="${t('life.lifeLess', { name: nm(p.id) })}">${icon('minus', 26)}</button>
          <button type="button" class="lc-tap plus" data-act="tap" data-pid="${p.id}" data-v="1" aria-label="${t('life.lifeMore', { name: nm(p.id) })}">${icon('plus', 26)}</button>
          <div class="lc-num" data-part="num"></div>
        </div>
        <div class="lc-bot" data-part="bot"></div>
        <button type="button" class="lc-more" data-act="counters" data-pid="${p.id}" aria-label="${t('life.moreFor', { name: nm(p.id) })}">${icon('dotsThree', 26)}</button>
        <div class="lc-plaque" data-part="plaque"></div>
      </div></div>`;
  }

  /** Turnier: gewonnene Partien des Matches als Punkte unter dem Namen (statt der Commander-Zeile). */
  function winsHtml(mid) {
    const w = T.wins(mid);
    return html`<span class="lc-wins" data-wins="${w}" role="img" aria-label="${t('tournament.counter.wins', { name: nm(mid), w, need: T.need })}">${Array.from({ length: T.need }, (_, i) => html`<i class="${i < w ? 'on' : ''}"></i>`)}</span>`;
  }

  function paintField(p) {
    const f = $(`.lc-field[data-pid="${p.id}"]`, el);
    if (!f) return;
    const turn = !s.finished && !p.out && p.seat === s.turn;
    const lethal = isLethal(p);
    const winner = s.finished && !p.out && p.place === 1;
    const onTurn = s.star && !s.finished ? s.players.find((x) => x.seat === s.turn) : null;
    const foe = !!onTurn && !p.out && starFoes(s, onTurn.id).includes(p.id); // P16 Star
    f.classList.toggle('turn', turn);
    f.classList.toggle('foe', foe);
    f.classList.toggle('out', p.out);
    f.classList.toggle('lethal', lethal);
    const cmdMax = Object.values(p.cmd).reduce((m, v) => Math.max(m, v), 0);
    mount($('[data-part="badges"]', f), html`${foe ? html`<span class="lc-badge foe" data-foe title="${t('life.foe', { name: nm(onTurn.id) })}">${icon('crosshair', 15)}<span>${t('life.foeShort')}</span></span>` : ''}${p.poison > 0 ? html`<span class="lc-badge" title="${t('life.counters.labels.poison')}">${icon('drop', 14)}${p.poison}</span>` : ''}${cmdMax > 0 ? html`<span class="lc-badge">${icon('sword', 14)}${cmdMax}</span>` : ''}${FLAGS.filter(([k]) => p[k]).map(([k, ic]) => html`<span class="lc-badge ${k}" title="${t(`life.counters.flags.${k}`)}">${icon(ic, 15)}</span>`)}`);
    const dl = deltas.get(p.id);
    mount($('[data-part="num"]', f), html`${dl && dl.v ? html`<span class="lc-delta ${dl.v < 0 ? 'neg' : 'pos'}">${signed(dl.v)}</span>` : ''}
      <span class="lc-big ${lowLife(p) ? 'low' : ''}" data-life>${p.life}</span>
      ${turn && !lethal ? html`<span class="lc-turnchip"><i></i>${t('life.turn')} · <span data-clock="turn">${mmss(secondsSince(s.turnStartedAt, Date.now()))}</span></span>` : ''}`);
    mount($('[data-part="bot"]', f), lethal && !s.finished
      ? html`<button type="button" class="lc-outq" data-act="ko" data-pid="${p.id}">${icon('skull', 16)}${t('life.outQ')}</button>`
      : '');
    mount($('[data-part="plaque"]', f), p.out
      ? html`<div>${icon('skull', 22)}<b>${t('life.place', { n: p.place })}</b><span>${p.outBy ? t('life.outLine', { r: p.outRound, by: nm(p.outBy) }) : t('life.outLineGaveUp', { r: p.outRound })}</span></div>`
      : winner ? html`<div class="win">${icon('crown', 22)}<b>${t('life.place', { n: 1 })}</b><span>${t('life.winner')}</span></div>` : '');
  }

  function paint() {
    for (const p of s.players) paintField(p);
    const hub = $('.lc-hub', el);
    if (hub) { hub.setAttribute('aria-label', t('life.hub', { n: s.round })); $('[data-round]', hub).textContent = String(s.round); }
    aimHub();
  }

  /** Zeiger am Mittelknopf dreht sich zum Feld, das am Zug ist (Bildschirmkoordinaten, gilt für jede Drehung). */
  function aimHub() {
    const hub = $('.lc-hub', el); const ptr = hub && $('.lc-hub-ptr', hub);
    if (!ptr) return;
    const f = s.finished ? null : $('.lc-field.turn', el);
    ptr.hidden = !f;
    if (!f) return;
    const H = hub.getBoundingClientRect(); const F = f.getBoundingClientRect();
    const a = Math.atan2((F.top + F.height / 2) - (H.top + H.height / 2), (F.left + F.width / 2) - (H.left + H.width / 2));
    ptr.style.transform = `rotate(${(a * 180 / Math.PI + 90).toFixed(1)}deg)`;
  }

  function boardHtml() {
    const n = s.players.length;
    const L = layoutFor(n, layout);
    const hubTop = L.layout === 'rundum' && n >= 3 ? `${(100 / L.rows).toFixed(3)}%` : '50%';
    return html`<div class="lc-board" data-layout="${L.layout}" style="grid-template-columns:repeat(${L.cols},minmax(0,1fr));grid-template-rows:repeat(${L.rows},minmax(0,1fr))">
      ${s.players.map((p, i) => fieldHtml(p, L.slots[i]))}
      <button type="button" class="lc-hub" data-act="menu" data-pid="__all" style="top:${hubTop}" aria-label="${t('life.hub', { n: s.round })}"><svg class="lc-hub-ring" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="47" pathLength="100"/></svg><i class="lc-hub-ptr" aria-hidden="true" hidden></i><small>${t('life.round')}</small><b class="num" data-round>${s.round}</b>${holdTip ? html`<span class="lc-hub-tip" aria-hidden="true">${t('life.holdTip')}</span>` : ''}</button>
    </div>`;
  }

  /**
   * Namen und „⋯“ unter dem Mittelknopf rücken in Feldrichtung aus dem Kreis (Mockup clearHub, gilt für jede Drehung).
   * Jeder Schritt wird nachgemessen: reicht das Einrücken nicht, rückt die Zeile bzw. der Knopf nach unten.
   */
  function clearHub() {
    const hub = $('.lc-hub', el);
    if (!hub) return;
    const H = hub.getBoundingClientRect();
    const cx = H.left + H.width / 2; const cy = H.top + H.height / 2; const r = H.width / 2;
    /** @param {Element} n @param {number} pad */
    const boxHit = (n, pad) => { const w = n.getBoundingClientRect(); return w.width > 0 && w.left < H.right + pad && w.right > H.left - pad && w.top < H.bottom + pad && w.bottom > H.top - pad; };
    /** @param {Element} n @param {number} pad */
    const roundHit = (n, pad) => { const w = n.getBoundingClientRect(); return Math.hypot(Math.max(w.left, Math.min(cx, w.right)) - cx, Math.max(w.top, Math.min(cy, w.bottom)) - cy) < r + pad; };
    /** @param {Element} a @param {Element} b @param {number} pad */
    const overlap = (a, b, pad) => { const p = a.getBoundingClientRect(); const q = b.getBoundingClientRect(); return p.width > 0 && q.width > 0 && p.left < q.right + pad && p.right > q.left - pad && p.top < q.bottom + pad && p.bottom > q.top - pad; };
    /** Breiteste max-width (Halbierungssuche), bei der hit() nicht mehr trifft; Name/Commander kürzen dann mit „…“. @param {HTMLElement} n @param {() => boolean} hit */
    const fit = (n, hit) => {
      n.style.maxWidth = '';
      let lo = 0; let hi = n.offsetWidth;
      if (!hit()) return hi;
      while (hi - lo > 2) { const mid = (lo + hi) >> 1; n.style.maxWidth = `${mid}px`; if (hit()) hi = mid; else lo = mid; }
      n.style.maxWidth = `${lo}px`;
      return lo;
    };
    // „⋯“ (Spielermenü) unten in der Ecke aus Sicht des Spielers (Franco 12.11.): die Ecke, die weiter vom Mittelknopf weg ist.
    // Steht vor den Namen, weil der Name unten links (P15) dem Knopf ausweichen muss.
    const far = (/** @type {Element} */ n) => { const w = n.getBoundingClientRect(); return Math.hypot(w.left + w.width / 2 - cx, w.top + w.height / 2 - cy); };
    for (const f of $$('.lc-field', el)) {
      const more = $('.lc-more', f);
      if (!more) continue;
      f.classList.toggle('more-left', false);
      const right = far(more);
      f.classList.toggle('more-left', true);
      if (far(more) <= right) f.classList.toggle('more-left', false);
    }
    for (const top of $$('.lc-top', el)) {
      const who = /** @type {HTMLElement|null} */ ($('.who', top)); const stat = $('.lc-stat', top);
      top.style.paddingTop = ''; top.style.paddingLeft = ''; top.style.paddingRight = '';
      top.classList.remove('who-low');
      const lines = who ? /** @type {HTMLElement[]} */ ([...who.children]) : [];
      if (who) who.style.maxWidth = '';
      for (const c of lines) c.style.maxWidth = '';
      if (stat) stat.style.marginTop = '';
      const narrow = top.offsetWidth < 175;
      top.classList.toggle('narrow', narrow);
      if (who && boxHit(who, 8)) {
        if (narrow) top.style.paddingTop = '46px';
        else { top.style.paddingLeft = '68px'; if (boxHit(who, 2)) { top.style.paddingLeft = ''; top.style.paddingTop = '52px'; } }
        // P15: Nach unten gerückt kann die Zeile neben der großen Zahl landen (6er-Tisch, Feld mit dem Mittelknopf oben
        // in der Mitte) und lief dann über die Lebenspunkte. Drei Wege, jeweils mit „…“ gekürzt, bis nichts mehr trifft:
        // oben vor dem Knopf (jede Zeile einzeln am Kreis gemessen — darunter ist er schmaler), unten vor der Zahl,
        // oder unten links in der Feldecke. Oben bleibt, wenn dort nichts gekürzt werden muss; sonst der Weg mit dem meisten Platz.
        const field = top.parentElement;
        const big = field && $('.lc-big', field);
        const more = field && $('.lc-more', field);
        const num = field && /** @type {HTMLElement|null} */ ($('.lc-num', field));
        // Unten links muss der Name auch dem „Am Zug“-Chip unter der Zahl ausweichen. Gemessen wird immer mit Chip (unsichtbar
        // eingesetzt, falls das Feld gerade nicht am Zug ist), damit der Name beim Zugwechsel nicht zwischen oben und unten springt.
        const withChip = (/** @type {(c: Element) => number} */ run) => {
          const real = num && $('.lc-turnchip', num);
          if (real || !num) return run(real || who);
          const g = document.createElement('span'); g.className = 'lc-turnchip'; g.style.visibility = 'hidden';
          g.append(document.createElement('i'), `${t('life.turn')} · 00:00`); num.append(g);
          try { return run(g); } finally { g.remove(); }
        };
        const down = top.style.paddingTop;
        if (down && big && overlap(who, big, 6)) {
          const reset = () => { who.style.maxWidth = ''; for (const c of lines) c.style.maxWidth = ''; top.style.paddingTop = ''; top.classList.remove('who-low'); };
          /** @type {Record<string, () => number>} */
          const ways = {
            up: () => withChip(() => { const shown = lines.filter((c) => c.offsetWidth > 0); return shown.length ? Math.min(...shown.map((c) => fit(c, () => roundHit(c, 6) || overlap(c, big, 4)))) : 0; }),
            down: () => { top.style.paddingTop = down; return fit(who, () => overlap(who, big, 6)); },
            low: () => {
              top.classList.add('who-low');
              const hit = () => roundHit(who, 6) || overlap(who, big, 6) || (!!more && overlap(who, more, 6));
              // einmal mit Chip (Zahl rückt hoch), einmal ohne (Zahl mittig) — die engere Breite gilt
              const w1 = withChip((c) => fit(who, () => hit() || (c !== who && overlap(who, c, 0))));
              const w = Math.min(w1, fit(who, hit));
              who.style.maxWidth = `${w}px`;
              return w;
            },
          };
          reset();
          let pick = 'up'; let w = ways.up();
          if (lines.some((c) => c.style.maxWidth)) for (const k of ['down', 'low']) { reset(); const kw = ways[k](); if (kw > w + 12) { pick = k; w = kw; } }
          reset(); ways[pick]();
        }
      }
      // Abzeichen (Gift, Monarch …) bleiben frei: erst in der Zeile einrücken (breite Felder) bzw. nach unten (schmale), dann der andere Weg
      if (stat && stat.offsetWidth > 0 && roundHit(stat, 6)) {
        const undo = () => { top.style.paddingRight = ''; stat.style.marginTop = ''; };
        const ways = [() => { top.style.paddingRight = '52px'; }, () => { stat.style.marginTop = '44px'; }];
        if (top.offsetWidth < 260) ways.reverse();
        for (const way of ways) { undo(); way(); if (!roundHit(stat, 4)) break; }
      }
    }
    aimHub();
  }

  function renderBoard() {
    const box = $('.lc', el);
    if (!box) return;
    mount(box, boardHtml());
    paint();
    clearHub();
  }

  // ---------- Aktionen
  function bumpDelta(mid, d) {
    const cur = deltas.get(mid);
    if (cur) { clearTimeout(cur.timer); timers.delete(cur.timer); }
    const now = Date.now();
    const entry = { v: (cur && now - cur.at < DELTA_MS ? cur.v : 0) + d, at: now, timer: null };
    entry.timer = setTimeout(() => {
      timers.delete(entry.timer);
      if (deltas.get(mid) === entry) deltas.delete(mid);
      const p = pl(mid); if (p && !stopped) paintField(p);
    }, DELTA_SHOW_MS);
    timers.add(entry.timer);
    deltas.set(mid, entry);
  }

  /** Treffer-Puls (P13): genau eine hit-*-Klasse am Feld, Neustart bei jeder Änderung, weg per Zeitgeber. */
  function pulseField(mid, d) {
    const h = hits.get(mid) || { acc: null, timer: null, f: null };
    hits.set(mid, h);
    const r = hitStep(h.acc, d, Date.now(), DELTA_MS);
    h.acc = r.acc;
    if (!r.level) return;
    if (h.timer) { clearTimeout(h.timer); timers.delete(h.timer); h.timer = null; }
    h.f?.classList.remove(...HIT_CLS);
    const f = $(`.lc-field[data-pid="${mid}"]`, el);
    h.f = f;
    if (!f) return;
    void f.offsetWidth; // Stil ohne Klasse übernehmen ⇒ der Puls startet neu (beginnt voll, kein Einblenden)
    f.classList.add(`hit-${r.level}`);
    const timer = setTimeout(() => {
      timers.delete(timer);
      f.classList.remove(...HIT_CLS);
      if (h.timer === timer) h.timer = null;
    }, HIT_MS[r.level]);
    h.timer = timer;
    timers.add(timer);
  }

  /** Treffer eines Zustandswechsels zeigen; still (Entscheid 3) setzt die Schadenssummen aller Felder zurück. */
  function showHits(list, prev, next, reason) {
    const lifeMoved = next.players.some((p) => { const q = prev.players.find((x) => x.id === p.id); return q && q.life !== p.life; });
    const seen = new Set(prev.events.map((e) => e.seq));
    const undone = next.events.some((e) => e.type === 'undo' && !seen.has(e.seq)); // auch Rückgängig ohne Lebensänderung (Gift …)
    const quiet = document.visibilityState !== 'visible' || next.finished
      || (reason !== 'local' && reason !== 'remote') || undone || (!list.length && lifeMoved);
    if (quiet) { for (const h of hits.values()) h.acc = null; return; }
    for (const { id: mid, d } of list) pulseField(mid, d);
  }

  /** Quelle des tödlichen Ereignisses (Angriff), Tippen hat keine (HANDOFF 5.4). */
  const sourceOf = (events, mid) => events.find((e) => e.target === mid && e.source != null && e.source !== mid)?.source ?? null;

  function doAct(action) {
    if (stopped) return false;
    // Während der Geste geparkter Fremd-Zustand zuerst übernehmen (Befund B1): die eigene Aktion
    // rechnet auf dem aktuellen Stand, der Schnappschuss kann sie danach nicht mehr überschreiben.
    takePending();
    const prev = s;
    let r;
    try { r = act(s, action, { actor }); } catch (ex) { console.error(ex); toast(errText(ex)); return false; }
    if (!r.events.length) return false;
    s = r.state;
    if (T && !s.finished) endShown = false; // Turnier: nach Rückgängig öffnet das nächste Partie-Ende sein Fenster wieder
    rec.push(r.events);
    store.publish(id, s);
    // Jede Lebensänderung zeigt ihre Plakette – Tippen, Angriff (ein Ziel oder alle), Lifelink (wie von fern)
    if (action.type !== 'undo') for (const p of s.players) {
      const q = prev.players.find((x) => x.id === p.id);
      if (q && q.life !== p.life) bumpDelta(p.id, p.life - q.life);
    }
    if (action.type === 'undo') { for (const dl of deltas.values()) clearTimeout(dl.timer); deltas.clear(); }
    paint();
    showHits(hitDiff(prev, s, 'local'), prev, s, 'local');
    // Nach Rückgängig kein neuer K.O.-Ablauf: das Feld zeigt „Ausgeschieden?“, Antippen öffnet ihn
    if (action.type !== 'undo') for (const mid of newlyLethal(prev, s)) koQueue.push({ mid, by: sourceOf(r.events, mid), force: false });
    nextKo();
    return true;
  }

  function closeSheets() { menu?.close(); ctrSheet?.close(); }

  function nextKo() {
    if (koOpen || stopped) return;
    while (koQueue.length) {
      const { mid, by, force } = koQueue.shift();
      const p = pl(mid);
      if (!p || p.out || s.finished || (!force && !isLethal(p))) continue;
      closeSheets();
      koOpen = true;
      // Ausgeschiedene nicht anbieten (Main.dc.html:2455); Spitzenreiter erst danach markieren
      const candidates = killerCandidates(s, mid).filter((c) => !pl(c.id)?.out)
        .map((c, i) => ({ ...c, name: nm(c.id), top: i === 0 && (c.damage > 0 || c.poison > 0) }));
      showKo(el, {
        player: { id: mid, name: nm(mid) }, deck: deckOf(mid), by, pick: koPick(appRand), candidates,
        round: s.round, life: { victim: p.life, by: by != null ? (pl(by)?.life ?? null) : null, start: s.setup?.startingLife ?? null },
        onEliminate: (byId) => { koOpen = false; doAct({ type: 'eliminate', target: mid, by: byId ?? null, at: Date.now() }); },
        onCancel: () => { koOpen = false; nextKo(); },
      });
      return;
    }
    if (s.finished && !endShown) { endShown = true; closeSheets(); openEnd(); }
  }

  const sheetOpen = () => !!document.querySelector('.sheet-wrap');

  on(el, 'click', '[data-act]', (e, b) => {
    if (stopped || sheetOpen()) return; // Tippen bei offenem Sheet: wirkungslos
    takePending(); // Prüfungen unten (ausgeschieden, beendet) auf dem aktuellen Stand
    const a = b.dataset.act; const mid = b.dataset.pid;
    if (a === 'tap') {
      if (tapFired) { tapFired = false; return; } // Loslassen nach gehaltenem ±5 zählt nicht noch ±1
      const p = pl(mid);
      if (!p || p.out || s.finished) return;
      doAct({ type: 'life', target: mid, d: Number(b.dataset.v) });
    } else if (a === 'menu') { if (holdFired) { holdFired = false; return; } openMenu(); } // nach gehaltenem Zug öffnet das Loslassen kein Menü
    else if (a === 'counters') openCounters(mid);
    else if (a === 'ko') { koQueue.push({ mid, by: null, force: false }); nextKo(); }
  });

  // ---------- Mitte halten = Zug beenden (Variante E, Franco 11.11.): kurz tippen öffnet weiter das Menü
  let hold = null; // { timer, hub, pointer, x, y }
  let holdFired = false; // der click nach einem gehaltenen Zug wird verschluckt
  let holdTip = false; // Hinweis-Plakette am Mittelknopf (die ersten drei Spiele, bis einmal gehalten wurde)
  function dropTip() { holdTip = false; $('.lc-hub-tip', el)?.remove(); }
  function holdEnd() {
    if (!hold) return;
    clearTimeout(hold.timer); timers.delete(hold.timer);
    hold.hub.classList.remove('holding');
    hold = null;
  }
  el.addEventListener('pointerdown', (e) => {
    const hub = e.target.closest?.('.lc-hub');
    if (!hub || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    holdFired = false;
    holdEnd();
    if (stopped || s.finished || koOpen || sheetOpen()) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!hold || hold.timer !== timer) return;
      holdEnd();
      if (stopped || koOpen || sheetOpen()) return;
      takePending();
      if (s.finished) return;
      holdFired = true;
      if (!doAct({ type: 'endTurn', at: Date.now() })) return;
      buzz(18);
      lsSet(HOLD_TIP_KEY, 'done'); dropTip();
      const h = $('.lc-hub', el);
      if (h) { h.classList.remove('fired'); void h.offsetWidth; h.classList.add('fired'); }
    }, HOLD_MS);
    timers.add(timer);
    hold = { timer, hub, pointer: e.pointerId, x: e.clientX, y: e.clientY };
    hub.classList.add('holding');
  });
  el.addEventListener('pointermove', (e) => {
    if (hold && e.pointerId === hold.pointer && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > HOLD_MOVE) holdEnd();
  });
  el.addEventListener('contextmenu', (e) => { if (e.target.closest?.('.lc-hub, .lc-tap')) e.preventDefault(); });

  // ---------- + / − halten = ±5, weiter halten wiederholt (Franco 12.11.); kurz tippen bleibt ±1
  let tapHold = null; // { timer, btn, pointer, x, y, fired }
  let tapFired = false; // der click nach gehaltenem ±5 wird verschluckt
  function tapHoldEnd() {
    if (!tapHold) return;
    clearTimeout(tapHold.timer); timers.delete(tapHold.timer);
    tapHold.btn.classList.remove('stepping');
    tapHold = null;
  }
  function tapStep() {
    if (!tapHold) return;
    const { btn } = tapHold;
    if (stopped || koOpen || sheetOpen()) { tapHoldEnd(); return; }
    takePending();
    const p = pl(btn.dataset.pid);
    if (!p || p.out || s.finished) { tapHoldEnd(); return; }
    tapFired = true; tapHold.fired = true;
    if (!doAct({ type: 'life', target: p.id, d: Math.sign(Number(btn.dataset.v)) * TAP_STEP })) { tapHoldEnd(); return; }
    buzz(12);
    btn.classList.add('stepping');
    if (koOpen || pl(p.id)?.out || s.finished) { tapHoldEnd(); return; } // tödlich ⇒ K.O.-Bildschirm übernimmt
    const timer = setTimeout(() => { timers.delete(timer); if (tapHold && tapHold.timer === timer) tapStep(); }, TAP_REPEAT_MS);
    timers.add(timer); tapHold.timer = timer;
  }
  el.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest?.('.lc-tap');
    if (!btn || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    tapFired = false;
    tapHoldEnd();
    if (stopped || s.finished || koOpen || sheetOpen()) return;
    const timer = setTimeout(() => { timers.delete(timer); if (tapHold && tapHold.timer === timer) tapStep(); }, TAP_HOLD_MS);
    timers.add(timer);
    tapHold = { timer, btn, pointer: e.pointerId, x: e.clientX, y: e.clientY, fired: false };
  });
  el.addEventListener('pointermove', (e) => {
    if (tapHold && e.pointerId === tapHold.pointer
      && Math.hypot(e.clientX - tapHold.x, e.clientY - tapHold.y) > (tapHold.fired ? TAP_MOVE_FIRED : TAP_MOVE)) tapHoldEnd();
  });
  // Loslassen: release() unten (window pointerup/pointercancel, abgemeldet in stop())

  // ---------- Spielmenü
  let rollKind = 'w6';
  let rollRes = null;
  let rolling = null; // Flacker-Intervall

  function liveHtml() {
    const st = rec.status; const n = st.pending;
    const S = {
      saved: ['cloudCheck', t('life.live.saved'), t('life.live.savedSub')],
      saving: ['cloudArrowUp', t('life.live.saving', { n }), t('life.live.savingSub')],
      offline: ['cloudSlash', t('life.live.offline', { n }), t('life.live.offlineSub')],
      error: ['warn', t('life.live.error', { msg: st.error || '' }), t('life.live.errorSub')],
    }[st.state] || ['cloudCheck', t('life.live.saved'), t('life.live.savedSub')];
    return html`<button type="button" class="lc-live" data-m="retry" data-state="${st.state}">${icon(S[0], 22)}
      <span class="grow"><b data-live-text>${S[1]}</b><small>${S[2]}</small></span>${st.state === 'error' ? html`<span class="lc-retry">${t('life.live.retry')}</span>` : ''}</button>`;
  }

  /** Verbindung abgeleitet, nicht gemerkt: offline schlägt alles, sonst Kanalstatus. */
  function connState() {
    if (globalThis.navigator?.onLine === false) return 'offline';
    return chan === 'SUBSCRIBED' ? 'live' : 'connecting';
  }

  function connHtml() {
    const c = connState();
    return html`<div class="lv-conn" data-conn="${c}" role="status">${icon(c === 'offline' ? 'wifiSlash' : 'live', 22)}
      <span class="grow"><b data-conn-text>${t(`live.conn.${c}`)}</b><small>${t(`live.conn.${c}Sub`)}</small></span></div>`;
  }

  const liveBlock = () => html`${liveHtml()}${connHtml()}`;

  function joinHtml() {
    return html`<div class="lv-join"><span class="lv-join-ic">${icon('deviceMobile', 22)}</span>
      <span class="grow"><b>${t('live.join.title')}</b><small>${t('live.join.text')}</small></span>
      <button type="button" class="btn small soft" data-m="share">${icon('share', 18)}${t('live.join.share')}</button></div>`;
  }

  async function shareLink() {
    const url = appUrl(`#/spiel/${id}`);
    const text = t('live.join.shareText');
    if (navigator.share) { try { await navigator.share({ title: 'Tracking the Gathering', text, url }); return; } catch (e) { if (e?.name === 'AbortError') return; } }
    copyText(url);
  }

  function rollBoxHtml() {
    if (rollRes) {
      const L = t('life.rand');
      const tx = rollText(rollRes, L, (seat) => nm(bySeat(seat)?.id));
      return html`<span class="r" data-roll>${tx.big}</span><span class="s">${tx.sub}</span><span class="a">${L.again}</span>`;
    }
    return html`${icon('diceFive', 30)}<span class="r lbl">${t(`life.rand.act.${rollKind}`)}</span><span class="a">${t('life.rand.tap')}</span>`;
  }

  function zugHtml() {
    const cur = bySeat(s.turn);
    const nx = s.finished ? null : bySeat(act(s, { type: 'endTurn', at: Date.now() }).state.turn);
    const dn = s.daynight ?? 'off';
    return html`<div class="lc-stats3"><div><b class="num">${s.round}</b><small>${t('life.round')}</small></div>
        <div><b class="num" data-clock="turn">${mmss(secondsSince(s.turnStartedAt, Date.now()))}</b><small>${t('life.menu.turnOf', { name: cur ? nm(cur.id) : '' })}</small></div>
        <div><b class="num" data-clock="total">${mmss(secondsSince(startedAt, Date.now()))}</b><small>${t('life.menu.total')}</small></div></div>
      <button type="button" class="btn" data-m="endturn" ${s.finished ? 'disabled' : ''}>${t('life.menu.endTurnTo')}${icon('chevRight', 18)}<span class="lc-next">${nx ? nm(nx.id) : ''}</span></button>
      <div class="lc-mrow"><span class="grow"><b>${t('life.menu.daynight')}</b><small>${t('life.menu.daynightSub')}</small></span>
        <div class="seg lc-dn">${[['off', null, ''], ['tag', 'tag', 'sun'], ['nacht', 'nacht', 'moon']].map(([k, v, ic]) => html`<button type="button" data-m="dn" data-v="${v ?? ''}" aria-pressed="${String(dn === k)}">${ic ? icon(ic, 15) : ''}${t(`life.menu.dn.${k}`)}</button>`)}</div></div>
      <div class="lc-mrow"><span class="grow"><b>${t('life.menu.storm')}</b><small>${t('life.menu.stormSub')}</small></span>
        <div class="lc-stepper"><button type="button" data-m="storm" data-v="-1" aria-label="${t('life.menu.stormLess')}">${icon('minus', 18)}</button>
          <span class="lc-val num" data-storm>${s.storm}</span>
          <button type="button" data-m="storm" data-v="1" aria-label="${t('life.menu.stormMore')}">${icon('plus', 18)}</button></div></div>`;
  }

  function toolsHtml() {
    return html`<div class="seg lc-kinds">${ROLL_KINDS.map((k) => html`<button type="button" data-m="kind" data-k="${k}" aria-pressed="${String(rollKind === k)}">${t(`life.rand.kinds.${k}`)}</button>`)}</div>
      <button type="button" class="lc-rollbox" data-m="roll" aria-live="polite">${rollBoxHtml()}</button>
      <div class="lc-msec"><span class="su-eyebrow">${t('life.layout')}</span>
        <div class="lc-chips">${LAYOUTS.map((k) => html`<button type="button" class="lc-pill" data-m="layout" data-l="${k}" aria-pressed="${String(layout === k)}">${t(`setup.layouts.${k}`)}</button>`)}</div>
        <span class="lc-hint">${t('life.layoutHint')}</span></div>
      ${T ? '' : html`<div class="lc-msec"><span class="su-eyebrow">${t('life.live.title')}</span><div data-part="live" class="lv-block">${liveBlock()}</div>${joinHtml()}</div>`}`;
  }

  function logHtml() {
    const L = t('life.log');
    const name = (x, kind) => (kind === 'seat' ? nm(bySeat(x)?.id) : nm(x));
    const ctr = (k) => (k === 'tax2' ? t('life.counters.labels.tax2', { name: '2' }) : t(`life.counters.labels.${k}`));
    const list = history(s).slice().reverse();
    // Undo gilt für den ganzen Tisch (WELLE Dirigat): zeigen, welche Aktion es zurücknimmt
    const what = (() => {
      const u = act(s, { type: 'undo' }, { actor }).events;
      if (!u.length) return '';
      const seqs = new Set(u.map((e) => e.payload?.seq));
      const en = history({ events: s.events.filter((e) => seqs.has(e.seq)) })[0];
      return en ? logText(en, L, name, ctr) : '';
    })();
    return html`<button type="button" class="btn soft" data-m="undo" ${canUndo(s) ? '' : 'disabled'}>${icon('arrowCounterClockwise', 18)}${t('life.undo')}</button>
      ${what ? html`<small class="lv-undo" data-undo-what>${t('live.undoes', { what })}</small>` : ''}
      <div class="lc-log">${list.length
        ? list.map((en) => html`<div class="lc-logrow"><small>R${en.round}</small><span>${logText(en, L, name, ctr)}</span></div>`)
        : html`<span class="lc-hint">${t('life.logEmpty')}</span>`}</div>`;
  }

  /** Turnier: Kopf des Spielmenüs „Bo3 · Partie 2“ mit Match-Stand. */
  function tourHeadHtml() {
    return html`<div class="su-sh-head lc-tour-head" data-testid="tn-counter-menu"><span class="t"><h3 data-tour-meta>${T.meta()}</h3><small data-tour-score>${T.score()}</small></span></div>`;
  }

  /** Turnier: Partie aufgeben (je Spieler, eigenes Feld zuerst), neu spielen; nach Partie-Ende stattdessen „eintragen“. */
  function tourHtml() {
    // Sieger selbst tödlich ⇒ „Beide auf 0“ wie im Fenster (openTourEnd), nicht „Partie an … eintragen“
    const win = s.finished ? s.players.find((p) => !p.out && p.place === 1 && !isLethal(p)) : null;
    return html`<div class="lc-msec lc-tour"><span class="su-eyebrow">${t('tournament.counter.game')}</span>
      ${s.finished
    ? html`<button type="button" class="lc-optrow" data-m="tour-end" data-testid="tn-enter-open">${icon('trophy', 18)}<span class="grow">${win ? t('tournament.counter.enterOpen', { name: nm(win.id) }) : t('tournament.counter.bothZero')}</span>${icon('chevRight', 16)}</button>`
    : s.players.slice().reverse().map((p) => html`<button type="button" class="lc-optrow danger" data-m="concede" data-pid="${p.id}" data-testid="tn-concede">${icon('flag', 18)}<span class="grow">${t('tournament.counter.concede', { name: nm(p.id) })}</span></button>`)}
      <button type="button" class="lc-optrow" data-m="draw" data-testid="tn-draw">${icon('arrowCounterClockwise', 18)}<span class="grow">${t('tournament.counter.draw')}</span></button></div>`;
  }

  function openMenu(tab = 'zug') {
    if (sheetOpen()) return;
    let cur = tab;
    const body = () => html`${T ? tourHeadHtml() : ''}<div class="seg lc-tabs">${['zug', 'tools', 'log'].map((k) => html`<button type="button" data-m="tab" data-t="${k}" aria-pressed="${String(cur === k)}">${t(`life.menu.tabs.${k}`)}</button>`)}</div>
      <div class="lc-mbody" data-tab="${cur}">${cur === 'zug' ? zugHtml() : cur === 'tools' ? toolsHtml() : logHtml()}${T && cur === 'zug' ? tourHtml() : ''}</div>
      <div class="lc-foot"><button type="button" data-m="home">${icon('home', 16)}${t('life.menu.home')}</button>
        ${T ? html`<button type="button" data-m="tour" data-testid="tn-menu-tournament">${icon('crown', 16)}${t('tournament.counter.toTournament')}</button>` : html`<button type="button" class="danger" data-m="end">${icon('flag', 16)}${t('life.menu.end')}</button>`}</div>`;
    sheet(t('life.menu.title'), html`<div class="su-sheet lc-menu" data-sheet="menu">${body()}</div>`, (sh, close) => {
      const box = $('[data-sheet="menu"]', sh);
      const repaint = () => { if (box.isConnected) mount(box, body()); };
      menu = {
        close, repaint,
        live: () => { const lv = $('[data-part="live"]', box); if (lv) mount(lv, liveBlock()); },
      };
      watchClose(sh, () => {
        menu = null;
        if (rolling) { clearInterval(rolling.iv); clearTimeout(rolling.to); finishRoll(rolling.r); }
      });
      sh.addEventListener('click', (e) => {
        const b = e.target.closest('[data-m]');
        if (!b) return;
        const m = b.dataset.m;
        if (m === 'tab') { cur = b.dataset.t; repaint(); return; }
        if (m === 'home') { close(); go('/start'); return; }
        if (T && m === 'tour') { close(); T.toTournament(); return; }
        if (T && m === 'concede') { close(); doAct({ type: 'eliminate', target: b.dataset.pid, by: null, at: Date.now() }); return; }
        if (T && m === 'draw') { close(); restartTour(T.newGame(s.first)); toast(t('tournament.counter.drawDone')); return; }
        if (T && m === 'tour-end') { close(); openEnd(); return; }
        if (m === 'end') { close(); openEnd(); return; }
        if (m === 'endturn') { doAct({ type: 'endTurn', at: Date.now() }); repaint(); return; }
        if (m === 'dn') { doAct({ type: 'global', key: 'daynight', value: b.dataset.v || null }); repaint(); return; }
        if (m === 'storm') { doAct({ type: 'storm', d: Number(b.dataset.v) }); repaint(); return; }
        if (m === 'undo') { doAct({ type: 'undo' }); repaint(); return; }
        if (m === 'kind') { if (rolling) return; rollKind = b.dataset.k; rollRes = null; repaint(); return; }
        if (m === 'roll') { startRoll(b); return; }
        if (m === 'layout') { layout = b.dataset.l; lsSet(layoutKey(id), layout); renderBoard(); repaint(); return; }
        if (m === 'share') { shareLink(); return; }
        if (m === 'retry') { rec.flush().catch(() => {}); }
      });
    });
  }

  // Randomizer: Ergebnis steht vor dem Flackern fest (roll + appRand), Flackern ist nur Anzeige
  function finishRoll(r) {
    rolling = null;
    rollRes = r;
    doAct({ type: 'roll', kind: r.kind, values: r.values, winnerSeat: r.winnerSeat });
    menu?.repaint();
  }

  function startRoll(box) {
    if (rolling) return;
    let r;
    try { r = roll(rollKind, s.players, appRand); } catch (ex) { toast(errText(ex)); return; }
    if (reducedMotion()) { finishRoll(r); return; }
    const L = t('life.rand');
    const alive = s.players.filter((p) => !p.out);
    let i = 0;
    const show = () => {
      const v = flickerValue(rollKind, i++, alive.length);
      const big = rollKind === 'coin' ? (v === 0 ? L.heads : L.tails) : rollKind === 'player' ? nm(alive[v]?.id) : v;
      mount(box, html`<span class="r flicker" data-roll-flicker>${big}</span><span class="s"></span><span class="a">&nbsp;</span>`);
    };
    show();
    rolling = { r, iv: setInterval(show, 60), to: null };
    rolling.to = setTimeout(() => { clearInterval(rolling.iv); finishRoll(r); }, FLICKER_MS);
  }

  // ---------- Zähler-Sheet „⋯“
  function openCounters(mid) {
    if (sheetOpen()) return;
    const d = deckOf(mid);
    let more = false;
    const label = (k, p) => {
      if (k === 'tax' && p.partner && d) return t('life.counters.taxOf', { name: shortCmd(d.commander_name) });
      if (k === 'tax2') return t('life.counters.labels.tax2', { name: shortCmd(d?.partner_name) });
      return t(`life.counters.labels.${k}`);
    };
    const body = () => {
      const p = pl(mid);
      const pins = T ? TOUR_PINS : Array.isArray(d?.counter_pins) ? d.counter_pins : DEFAULT_PINS;
      const { top, rest } = counterRows(p, { partner: p.partner, pins, max: MAX, omit: T ? TOUR_OMIT : [] });
      const row = (r) => {
        const lb = label(r.key, p);
        const hint = r.key === 'tax' || r.key === 'tax2' ? (r.value ? t('life.counters.taxCost', { n: 2 * r.value }) : t('life.counters.taxHint')) : '';
        const lim = r.max != null && r.max < 999 ? r.max : null;
        return html`<div class="lc-ctr${T ? ' no-pin' : ''}" data-key="${r.key}">
          ${T ? '' : html`<button type="button" class="lc-pin" data-c="pin" data-k="${r.pin}" aria-pressed="${String(r.pinned)}" aria-label="${t(r.pinned ? 'life.counters.unpin' : 'life.counters.pin', { label: lb })}">${icon(r.pinned ? 'pushPinFill' : 'pushPin', 18)}</button>`}
          <span class="lab">${icon(CTR_ICON[r.key] || 'star', 18)}<span><b>${lb}</b>${hint ? html`<small>${hint}</small>` : ''}</span></span>
          <div class="lc-stepper"><button type="button" data-c="step" data-k="${r.key}" data-v="-1" aria-label="${t('life.counters.less', { label: lb })}">${icon('minus', 18)}</button>
            <span class="lc-val num ${lim != null && r.value >= lim ? 'dead' : r.value ? 'hot' : ''}" data-val>${r.value}${lim != null ? html`<small>/${lim}</small>` : ''}</span>
            <button type="button" data-c="step" data-k="${r.key}" data-v="1" aria-label="${t('life.counters.moreOf', { label: lb })}">${icon('plus', 18)}</button></div></div>`;
      };
      const av = avatarOf(mid);
      const mode = d ? effectiveMode(d, !!av) : 'art';
      const cols = d ? modeColors(d) : [];
      const sw = mode === 'avatar' ? `background:#000 ${cssUrl(av)} center 30% / cover`
        : mode === 'art' && d?.image_url ? `background:#000 ${cssUrl(d.image_url)} center 30% / cover` : `background:${cols[0] || 'var(--ln)'}`;
      return html`<div class="su-sh-head"><span class="t"><h3>${nm(mid)}</h3><small>${cmdLine(d)}</small></span>
          <button type="button" class="btn small" data-c="done">${t('life.counters.done')}</button></div>
        <div class="lc-ctrs">${top.map(row)}</div>
        ${rest.length ? html`<button type="button" class="lc-morebtn" data-c="more" aria-expanded="${String(more)}">${t('life.counters.more')}${icon('chevDown', 20)}</button>` : ''}
        ${more && rest.length ? html`<div class="lc-ctrs">${rest.map(row)}</div>` : ''}
        ${d ? html`<span class="lc-hint">${t('life.counters.pinHint', { deck: d.short_name || shortCmd(d.commander_name) })}</span>` : ''}
        <div class="lc-chips">${FLAGS.map(([k, ic]) => html`<button type="button" class="lc-pill" data-c="flag" data-k="${k}" aria-pressed="${String(!!p[k])}">${icon(ic, 16)}${t(`life.counters.flags.${k}`)}</button>`)}</div>
        ${d ? html`<button type="button" class="lc-optrow" data-c="color"><span class="lc-sw" style="${sw}"></span><span class="grow">${t('setup.field.title')}</span>
          <small>${t(mode === 'art' ? 'setup.field.art' : mode === 'avatar' ? 'setup.field.avatar' : mode === 'commander' ? 'setup.field.commander' : 'setup.field.own')}</small>${icon('chevRight', 16)}</button>` : ''}
        ${p.out || s.finished ? '' : html`<button type="button" class="lc-optrow danger" data-c="out">${icon('skull', 18)}${t('life.counters.out')}</button>`}`;
    };
    sheet(t('life.counters.title', { name: nm(mid) }), html`<div class="su-sheet lc-ctrsheet" data-sheet="counters">${body()}</div>`, (sh, close) => {
      const box = $('[data-sheet="counters"]', sh);
      const repaint = () => { if (box.isConnected) mount(box, body()); };
      ctrSheet = { close, repaint };
      watchClose(sh, () => { ctrSheet = null; });
      sh.addEventListener('click', (e) => {
        const b = e.target.closest('[data-c]');
        if (!b) return;
        const c = b.dataset.c; const k = b.dataset.k;
        if (c === 'done') { close(); return; }
        if (c === 'more') { more = !more; repaint(); return; }
        if (c === 'step') {
          const dd = Number(b.dataset.v);
          doAct(k === 'poison' ? { type: 'poison', target: mid, d: dd } : { type: 'counter', target: mid, key: k, d: dd });
          repaint(); return;
        }
        if (c === 'flag') { doAct({ type: 'flag', target: mid, key: k }); repaint(); return; }
        if (c === 'pin' && d) {
          const before = d.counter_pins;
          const next = togglePin(Array.isArray(before) ? before : DEFAULT_PINS, k);
          d.counter_pins = next; repaint();
          store.setCounterPins(d.id, next).catch((ex) => {
            d.counter_pins = before; repaint();
            toast(`${t('life.counters.pinsFailed')} ${errText(ex)}`);
          });
          return;
        }
        if (c === 'color' && d) {
          close();
          openFieldColor(d, () => { if (!stopped) renderBoard(); }, { name: nm(mid), life: pl(mid).life, store, avatar: avatarOf(mid) });
          return;
        }
        if (c === 'out') { close(); koQueue.push({ mid, by: null, force: true }); nextKo(); }
      });
    });
  }

  // ---------- Spiel beenden (E4: werten oder verwerfen)
  /** @param {{ pick?: string|null, wc?: string|null }} [keep] Wahl aus dem vorigen Fenster (Neuaufbau nach Fremdereignis) */
  function openEnd(keep = {}) {
    if (T) { openTourEnd(); return; } // Turnier: „Partie eintragen?“ statt Commander-Wertung
    if (sheetOpen() || stopped) return;
    const starWin = s.star && s.finished ? s.players.find((p) => !p.out && p.place === 1) : null; // P16
    // P17: Sieger wählbar, solange das Spiel nicht entschieden ist (Kombo, Alternativsieg, Aufgabe …)
    const alive = s.finished ? [] : s.players.filter((p) => !p.out && p.place == null).sort((a, b) => a.seat - b.seat);
    let pick = alive.length < 2 ? null
      : alive.some((p) => p.id === keep.pick) ? keep.pick ?? null : results(s).find((r) => r.place === 1)?.id ?? null;
    let wc = keep.wc ?? null;
    const rankHtml = () => byPlace(results(s, pick)).map((r) => html`<span><b>${r.place}.</b> ${nm(r.id)} <span class="num">${pl(r.id)?.out ? t('life.end.out') : r.finalLife}</span></span>`);
    const winnerHtml = alive.length > 1 ? html`<span class="lc-endq" id="lc-end-win">${t('life.end.winnerQ')}</span>
        <div class="rs-chips" role="group" aria-labelledby="lc-end-win">${alive.map((p) => html`<button type="button" class="rs-chip" data-w="${p.id}" aria-pressed="${String(p.id === pick)}">${p.id === pick ? icon('crown', 16) : ''}${nm(p.id)}</button>`)}</div>` : '';
    const winconHtml = html`<span class="lc-endq" id="lc-end-wc">${t('life.end.winconQ')}</span>
        <div class="rs-chips" role="group" aria-labelledby="lc-end-wc">${WINCONS.map((w) => html`<button type="button" class="rs-chip" data-wc="${w}" aria-pressed="${String(w === wc)}">${t(`result.wincons.${w}`)}</button>`)}</div>`;
    const body = html`<div class="su-sh-head"><span class="t"><h3>${s.finished ? t('life.end.decided') : t('life.end.title')}</h3>
        <small>${t('life.end.sub', { r: s.round, time: mmss(secondsSince(startedAt, Date.now())) })}</small></span></div>
      <div class="lc-endopt"><b>${t('life.end.rate')}</b><span>${starWin ? t('life.end.starSub', { name: nm(starWin.id) }) : t('life.end.rateSub')}</span>
        ${winnerHtml}
        <div class="lc-rank">${rankHtml()}</div>
        ${winconHtml}
        <button type="button" class="btn" data-e="finished">${icon('trophy', 18)}${t('life.end.rate')}</button></div>
      <div class="lc-endopt"><b>${t('life.end.discard')}</b><span>${t('life.end.discardSub')}</span>
        <button type="button" class="btn outline lc-danger" data-e="aborted">${icon('trash', 18)}${t('life.end.discard')}</button></div>
      <p class="error" role="alert" hidden></p>
      <button type="button" class="btn soft" data-e="keep">${t('life.end.keep')}</button>`;
    sheet(t('life.end.title'), html`<div class="su-sheet lc-end" data-sheet="end">${body}</div>`, (sh, close) => {
      const err = $('.error', sh);
      // Fremdereignis bei offenem Fenster (Review P17 B1): Leben ⇒ Liste neu; K.O. oder Spielende ⇒ Fenster neu, Wahl bleibt wenn gültig
      endSheet = { sh, close, keep: () => ({ pick, wc }), repaint: () => mount($('.lc-rank', sh), html`${rankHtml()}`) };
      sh.addEventListener('click', async (e) => {
        const w = e.target.closest('[data-w]');
        if (w) {
          pick = w.dataset.w;
          for (const c of $$('[data-w]', sh)) {
            const on = c.dataset.w === pick;
            c.setAttribute('aria-pressed', String(on));
            mount(c, html`${on ? icon('crown', 16) : ''}${nm(c.dataset.w)}`);
          }
          mount($('.lc-rank', sh), html`${rankHtml()}`);
          return;
        }
        const c = e.target.closest('[data-wc]');
        if (c) {
          wc = wc === c.dataset.wc ? null : c.dataset.wc;
          for (const x of $$('[data-wc]', sh)) x.setAttribute('aria-pressed', String(x.dataset.wc === wc));
          return;
        }
        const b = e.target.closest('[data-e]');
        if (!b) return;
        const how = b.dataset.e;
        if (how === 'keep') { close(); return; }
        await busy(b, async () => {
          finishing = true;
          try {
            await store.finishGame(id, s, how, { winner: pick, wincon: wc });
            stop();
            close();
            toast(t(how === 'finished' ? 'life.end.finished' : 'life.end.discarded'));
            go(how === 'finished' ? `/spiel/${encodeURIComponent(id)}/ende` : '/start', { replace: true });
          } catch (ex) { finishing = false; err.textContent = errText(ex); err.hidden = false; }
        });
      });
    });
  }

  // ---------- Turnier (T3): Partie-Ende, nächste Partie
  /** „Partie an <Name> eintragen?“ [Eintragen] [Rückgängig, weiterspielen]; beide raus ⇒ Unentschieden, neu spielen. */
  function openTourEnd() {
    if (sheetOpen() || stopped || !s.finished) return;
    const win = s.players.find((p) => !p.out && p.place === 1) || null;
    const lost = s.players.find((p) => p.out) || null;
    // Sieger selbst tödlich (sein K.O. wurde abgebrochen, dann fiel der andere): beide raus ⇒ zählt nicht
    const draw = !win || isLethal(win);
    const why = !lost ? ''
      : lost.life <= 0 ? t('tournament.counter.lostLife', { name: nm(lost.id), n: lost.life })
        : lost.poison >= POISON_MAX ? t('tournament.counter.lostPoison', { name: nm(lost.id), n: lost.poison })
          : t('tournament.counter.lostGaveUp', { name: nm(lost.id) });
    const title = draw ? t('tournament.counter.bothZero') : t('tournament.counter.enterQ', { name: nm(win.id) });
    const body = html`<div class="su-sh-head"><span class="t"><h3>${title}</h3><small>${draw ? t('tournament.counter.bothZeroSub') : why}</small></span></div>
      ${draw
    ? html`<button type="button" class="btn" data-e="draw" data-testid="tn-draw-end">${icon('arrowCounterClockwise', 18)}${t('tournament.counter.draw')}</button>`
    : html`<button type="button" class="btn" data-e="enter" data-testid="tn-enter">${icon('trophy', 18)}${t('tournament.counter.enter')}</button>`}
      <button type="button" class="btn soft" data-e="undo" data-testid="tn-undo">${icon('arrowCounterClockwise', 18)}${t('tournament.counter.undoKeep')}</button>`;
    sheet(title, html`<div class="su-sheet lc-end" data-sheet="end" data-testid="tn-game-end">${body}</div>`, (sh, close) => {
      sh.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-e]');
        if (!b || b.disabled) return;
        const how = b.dataset.e;
        if (how === 'undo') { close(); doAct({ type: 'undo' }); return; }
        if (how === 'draw') { close(); restartTour(T.newGame(s.first)); toast(t('tournament.counter.drawDone')); return; }
        if (!win) return;
        const loserSeat = lost ? lost.seat : s.first; // Verlierer beginnt die nächste Partie
        await busy(b, async () => {
          const r = await T.report(win.id);
          if (stopped) return;
          if (r.kind === 'retry') return; // Netz: Fenster bleibt, Spielstand bleibt, erneut eintragen geht
          close();
          if (r.kind === 'done') { stop(); for (const w of document.querySelectorAll('.sheet-wrap')) w.remove(); T.done(); return; }
          if (r.kind === 'next') { restartTour(T.newGame(loserSeat)); return; }
          renderBoard(); // Konflikt: Spielstand bleibt, Match-Stand (Punkte) neu
        });
      });
    });
  }

  /** Turnier: nächste Partie bzw. neu spielen im selben Brett (keine zweite Ansicht auf el). */
  function restartTour(next) {
    closeSheets();
    koQueue.length = 0;
    for (const dl of deltas.values()) { clearTimeout(dl.timer); timers.delete(dl.timer); }
    deltas.clear();
    for (const h of hits.values()) if (h.timer) { clearTimeout(h.timer); timers.delete(h.timer); }
    hits.clear();
    s = next;
    startedAt = s.setup?.startedAt || Date.now();
    endShown = s.finished;
    rollRes = null;
    renderBoard();
  }

  // ---------- Takt, Status, Aufräumen
  function stop() {
    if (stopped) return;
    stopped = true;
    closeIntro?.(); closeIntro = null;
    clearInterval(clock);
    for (const h of timers) clearTimeout(h);
    if (rolling) { clearInterval(rolling.iv); clearTimeout(rolling.to); rolling = null; }
    unsub();
    unsubLive();
    window.removeEventListener('resize', clearHub);
    window.removeEventListener('online', onNet);
    window.removeEventListener('offline', onNet);
    window.removeEventListener('hashchange', onHash);
    window.removeEventListener('pointerup', release);
    window.removeEventListener('pointercancel', release);
    document.removeEventListener('visibilitychange', onVis);
  }

  // ---------- Live (P6): Fremd-Zustand übernehmen, Spielende von außen
  /** Zustand aus store.subscribe: ersetzt s, Felder und offene Sheets zeigen ihn sofort. */
  function applyRemote(next, reason) {
    remotePending = null;
    remoteWhy = null;
    if (stopped || !next) return;
    const prev = s;
    s = next;
    for (const p of s.players) {
      const q = prev.players.find((x) => x.id === p.id);
      if (q && q.life !== p.life) bumpDelta(p.id, p.life - q.life);
    }
    // Entschieden auf einem anderen Handy: dort läuft der Abschluss, hier nur die Plaketten.
    // Tödlich von außen: kein K.O.-Fenster, das Feld zeigt „Ausgeschieden?“ (wie nach Rückgängig).
    if (s.finished) endShown = true;
    paint();
    showHits(hitDiff(prev, s, reason), prev, s, reason);
    if (!rolling) menu?.repaint();
    ctrSheet?.repaint();
    if (endSheet?.sh.isConnected && !finishing) {
      const key = (x) => `${x.finished}|${x.players.filter((p) => !p.out && p.place == null).map((p) => p.id).join()}`;
      if (key(prev) === key(s)) endSheet.repaint();
      else { const keep = endSheet.keep(); endSheet.close(); endSheet = null; openEnd(keep); }
    }
  }

  function endedRemote(status) {
    stop();
    rec.discard(); // Spiel ist zu: ungesendete Eingaben kann der Server nicht mehr annehmen
    for (const w of document.querySelectorAll('.sheet-wrap')) w.remove();
    el.classList.remove('lc-screen');
    mount(el, html`${back}${empty('flag', t('live.ended.title'), t(status === 'finished' ? 'live.ended.finished' : 'live.ended.aborted'))}
      <a class="btn block" href="#/start" data-live-ended>${t('live.ended.toStart')}</a>`);
  }

  function onRemote(next, info) {
    if (stopped) return;
    const st = info?.game?.status;
    if (st && st !== 'live') { if (!finishing) endedRemote(st); return; }
    if (gesture) { park(next, info?.reason ?? 'unknown'); return; } // laufende Geste nicht stören
    applyRemote(next, info?.reason ?? 'unknown');
  }

  /** Fremd-Zustand parken; mehrere zusammengelegt ⇒ still, sobald einer davon still wäre (P13 3d). */
  function park(next, why) {
    remoteWhy = remotePending && remoteWhy !== why ? 'mixed' : why;
    remotePending = next;
  }

  /** Geparkten Fremd-Zustand übernehmen (vor jeder eigenen Aktion; der Schnappschuss enthält die
   *  eigenen ungesendeten Zeilen bis dahin, aber nie eine danach eingetragene). */
  function takePending() { if (remotePending) applyRemote(remotePending, remoteWhy); }

  function release() {
    holdEnd(); // Finger weg vor Ablauf ⇒ bleibt ein Tippen (Menü)
    tapHoldEnd(); // + / − losgelassen ⇒ Wiederholen endet
    if (!gesture) return;
    gesture = false;
    // Geste ohne click (Ziehen, Wischen): nach dem click-Zeitpunkt nachziehen. Mit click hat doAct
    // den Stand schon übernommen (remotePending leer) — ein später Schnappschuss ohne den eigenen
    // Tipp kann s so nicht mehr überschreiben (Befund B1).
    if (remotePending) setTimeout(() => { if (!gesture) takePending(); }, 0);
  }
  const onNet = () => menu?.live();
  const onHash = () => { if (!location.hash.startsWith(T ? T.hash : `#/spiel/${id}`)) stop(); };
  /** Nach langem Sperrbildschirm: Stand frisch laden (Realtime holt selbst nach, sobald der Kanal wieder steht). */
  function onVis() {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    if (!hiddenAt || Date.now() - hiddenAt < 20000 || stopped) return;
    hiddenAt = 0;
    store.loadGame(id).then((fresh) => {
      if (stopped) return;
      if (fresh.game.status !== 'live') { if (!finishing) endedRemote(fresh.game.status); return; }
      if (gesture) park(fresh.state, 'reload'); else applyRemote(fresh.state, 'reload'); // Nachladen: still (P13 3c)
    }).catch(() => { /* offline: online-Ereignis holt nach */ });
  }
  const clock = setInterval(() => {
    if (isStale() || !el.isConnected) { stop(); return; }
    const now = Date.now();
    const turnTxt = mmss(secondsSince(s.turnStartedAt, now));
    const totalTxt = mmss(secondsSince(startedAt, now));
    for (const c of document.querySelectorAll('[data-clock="turn"]')) c.textContent = turnTxt;
    for (const c of document.querySelectorAll('[data-clock="total"]')) c.textContent = totalTxt;
  }, 1000);
  // Nach Offline/Fehler wieder „Gespeichert“: Anzeigetafel nachziehen (publish versucht es sonst
  // erst bei der nächsten Aktion erneut)
  let lastState = rec.status.state;
  const unsub = rec.onStatus((st) => {
    const cur = st?.state ?? rec.status.state;
    if (cur === 'saved' && lastState !== 'saved' && !stopped) store.publish(id, s);
    lastState = cur;
    menu?.live();
  });
  window.addEventListener('resize', clearHub);
  // P3 (Entscheid 1): Intro nur auf dem Gerät, das gerade gestartet hat, solange nichts außer dem Startwurf geschah
  const intro = T ? null : introDue({ enabled: getPrefs().startIntro, mark: freshMark, now: Date.now(), status: g.game.status, finished: s.finished, events: s.events });
  /** Haltetipp (die ersten drei Spiele); mit Intro erst nach dessen Ende (Entscheid 2). true ⇒ Tipp gesetzt. */
  function startHoldTip() {
    const seen = lsGet(HOLD_TIP_KEY);
    if (seen !== 'done' && Number(seen || 0) < 3 && !s.finished) {
      holdTip = true;
      lsSet(HOLD_TIP_KEY, String(Number(seen || 0) + 1));
      const h = setTimeout(() => { timers.delete(h); dropTip(); }, HOLD_TIP_MS);
      timers.add(h);
      return true;
    }
    return false;
  }
  if (!intro) startHoldTip();

  el.classList.add('lc-screen');
  mount(el, html`<div class="lc" data-game="${id}"></div>`);
  attachAttack(el, { getState: () => s, onApply: doAct, name: nm, deck: deckOf, busy: () => koOpen || stopped, noCmd: !!T });
  el.addEventListener('pointerdown', (e) => { if (e.target.closest?.('.lc-field')) gesture = true; });
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  window.addEventListener('online', onNet);
  window.addEventListener('offline', onNet);
  window.addEventListener('hashchange', onHash);
  document.addEventListener('visibilitychange', onVis);
  renderBoard();
  // Profilbild-Adressen frisch halten (signierte Adressen laufen nach 60 min ab; avatarUrls liefert lokale
  // Blob-Adressen oder neu signierte). Neu gezeichnet wird nur, wenn ein Feld wirklich ein Profilbild zeigt.
  const showsAvatar = () => !!T || s.players.some((p) => deckOf(p.id)?.field_mode === 'avatar');
  const AV_REFRESH_MS = 20 * 60 * 1000;
  const refreshAvatars = () => {
    if (stopped || !pathList.length) return;
    avatarUrls(pathList).then((u) => {
      const changed = Object.keys(u || {}).some((k) => (u[k] || null) !== (avUrls[k] || null));
      avUrls = { ...avUrls, ...(u || {}) };
      if (changed && showsAvatar() && !stopped && el.isConnected) renderBoard();
    }, () => {});
    const tm = setTimeout(() => { timers.delete(tm); refreshAvatars(); }, AV_REFRESH_MS);
    timers.add(tm);
  };
  refreshAvatars();
  try {
    unsubLive = store.subscribe(id, onRemote, {
      onStatus: (st) => { if (st !== 'CATCHUP_ERROR') chan = st; menu?.live(); },
    });
  } catch (ex) { console.warn('Live-Abo', ex); }
  // Spiel schon entschieden (z. B. nach Neuladen): Abschluss-Sheet anbieten
  if (s.finished) openEnd();
  if (intro && !stopped) {
    const order = introOrder(s.players, s.turn).map((p) => ({ id: p.id, seat: p.seat, name: nm(p.id), deck: deckOf(p.id) }));
    closeIntro = showIntro(el, {
      groupId: g.game.playgroup_id,
      players: order,
      onDone: () => { closeIntro = null; if (!stopped) doAct({ type: 'global', key: 'turnStartedAt', value: Date.now() }); if (!stopped && startHoldTip()) renderBoard(); },
    });
  }
}
