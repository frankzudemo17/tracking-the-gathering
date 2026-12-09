// Turniermodus (T2): Turnierseite #/turnier/<id> (Konzept Bild 6/7). Kopf, bei `done` Siegerehrung, Reiter
// Tabelle · Baum · Spiele, Leitungs-Knöpfe unten (nur Leitung), Live über store.subscribe solange die Seite offen ist.
import { sb } from '../supabase.js';
import { html, mount, on, busy } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { loading, empty } from '../lib/parts.js';
import { sheet, toast } from '../lib/ui.js';
import { t } from '../i18n/index.js';
import { go, backTarget } from '../router.js';
import {
  formatTitle, metaText, phaseInfo, tables, koColumns, matchSections, slotLabel, sideName, srcLabel, gameRunningText,
  leadAction, canSwap, correctOptions, podiumOf, recordOf, recordText, plural,
} from './tournament-ui.js';
import { tstore, loadMembers, people, myMember, isLead, tErr, state } from './tournament-data.js';

const TABS = ['table', 'tree', 'games'];

/** Aufräumen der zuletzt gezeichneten Turnierseite. Zeichnet main.js die Route ohne Seitenwechsel neu (render() nach dem
 *  Vorstart, kein hashchange), meldet die neue Instanz die alte ab — sonst hielte die alte den Kanal, und das Abo der neuen
 *  scheiterte (Realtime gibt je Thema denselben Kanal zurück und nimmt nach subscribe() keine Hörer mehr an).
 *  @type {null | (() => void)} */
let stopShown = null;

/** @param {HTMLElement} el @param {{ params: { id: string }, isStale: () => boolean }} ctx */
export default async function tournamentPage(el, { params, isStale }) {
  stopShown?.();
  const id = params.id;
  const gid = /** @type {string} */ (state.groupId);
  const route = `#/turnier/${id}`;
  const back = backTarget('#/turnier', (h) => !h.startsWith('#/turnier/spiel/') && h !== '#/turnier/neu' && h !== route);
  mount(el, html`<div class="tn">${loading()}</div>`);
  /** @type {any} */ let data; /** @type {any[]} */ let members;
  try {
    [data, members] = await Promise.all([tstore().get(id), loadMembers(gid)]);
  } catch (e) {
    if (isStale()) return;
    mount(el, html`<div class="tn">${head(null)}${empty('warn', tErr(e), '')}</div>`);
    return;
  }
  if (isStale()) return;
  function head(/** @type {any} */ tr) {
    const lead = tr && isLead(tr);
    return html`<div class="head">
      <a class="icon-btn" href="${back}" aria-label="${t('common.back')}">${icon('back', 20)}</a>
      ${tr ? html`<div class="tn-headtxt"><h2 class="tn-ellip">${formatTitle(tr.format)}</h2><small>${metaText(tr, data.players.length)}</small></div>` : ''}
      ${lead ? html`<button type="button" class="icon-btn" data-act="menu" data-testid="tn-menu" aria-label="${t('tournament.page.menu')}">${icon('dotsThree', 22)}</button>` : ''}
    </div>`;
  }
  if (!data || data.t.groupId !== gid) {
    mount(el, html`<div class="tn">${head(null)}${empty('crown', t('tournament.page.notFound'), '')}<a class="btn soft block" href="#/turnier">${t('tournament.hub.title')}</a></div>`);
    return;
  }

  const ppl = people(members);
  const me = myMember();
  const s = {
    tab: data.t.mode === 'ko' ? 'tree' : 'table',
    /** @type {null | { first: string | null }} */ swap: null,
  };

  // ---------- Bausteine
  const score = (/** @type {any} */ m) => (m.status === 'done' || m.status === 'running' ? `${m.winsA}–${m.winsB}` : '–');
  const statusTag = (/** @type {any} */ m) => html`<span class="tn-tag ${m.status}">${m.status === 'running' ? gameRunningText(m) : t(`tournament.status.${m.status}`)}</span>`;
  const sideCls = (/** @type {any} */ m, /** @type {'a'|'b'} */ side) => (!m[side] ? 'ph' : m.winner && m.winner === m[side] ? 'w' : '');
  const tappable = (/** @type {any} */ m) => (m.status === 'open' && m.a && m.b && data.t.status === 'running')
    || m.status === 'running' || (m.status === 'done' && isLead(data.t) && data.t.status === 'running');

  function matchRow(/** @type {any} */ m, showSlot = false) {
    const mine = me && (m.a === me || m.b === me) && (m.status === 'open' || m.status === 'running');
    if (m.status === 'bye') {
      return html`<div class="tn-m"><span class="a">${ppl.nameOf(m.a)}</span><span class="sc"></span><span class="b"></span>
        <span class="meta"><span>${t('tournament.page.byeText', { name: ppl.nameOf(m.a) })}</span>${statusTag(m)}</span></div>`;
    }
    const inner = html`<span class="a ${sideCls(m, 'a')}">${sideName(m, 'a', ppl.nameOf)}</span><span class="sc">${score(m)}</span><span class="b ${sideCls(m, 'b')}">${sideName(m, 'b', ppl.nameOf)}</span>
      <span class="meta"><span>${showSlot ? slotLabel(m) : mine ? t('tournament.card.mine') : ''}</span>${statusTag(m)}</span>`;
    return tappable(m)
      ? html`<button type="button" class="tn-m ${mine ? 'mine' : ''}" data-act="match" data-id="${m.id}" data-testid="tn-match">${inner}</button>`
      : html`<div class="tn-m ${mine ? 'mine' : ''}" data-testid="tn-match">${inner}</div>`;
  }

  function tableView() {
    const tabs = tables(data.t, data.players, data.matches);
    const ko = data.matches.filter((/** @type {any} */ m) => m.stage === 'ko');
    return html`${tabs.map((tb) => html`<div class="tn-table" data-testid="tn-table">
      <div class="gh">${tb.title}<span>${t('tournament.page.tableHead')}</span></div>
      ${tb.rows.map((r, i) => html`<span class="rk num">${r.rank}</span><span class="nm ${i < tb.adv ? 'adv' : ''} ${r.member === me ? 'me' : ''}">${ppl.nameOf(r.member)}</span><b class="pt num">${r.points}</b><span class="gw num">${r.gamesWon}–${r.gamesLost}</span>`)}
    </div>`)}
    ${ko.length ? html`<div class="tn-sec"><span class="tn-eyebrow">${t('tournament.page.koTitle')}</span><div class="tn-mlist">${ko.map((/** @type {any} */ m) => matchRow(m, true))}</div></div>` : ''}`;
  }

  function treeBox(/** @type {any} */ m) {
    if (m.status === 'bye') {
      return html`<div class="tn-box bye"><span class="k">${slotLabel(m)}</span><span class="ln"><span>${ppl.nameOf(m.a)}</span></span><span class="ln"><span>${t('tournament.status.bye')}</span></span></div>`;
    }
    const line = (/** @type {'a'|'b'} */ side) => {
      const has = m.status === 'done' || m.status === 'running';
      return html`<span class="ln"><span class="${sideCls(m, side)}">${m[side] ? ppl.nameOf(m[side]) : srcLabel(side === 'a' ? m.srcA : m.srcB)}</span><span class="num">${has ? (side === 'a' ? m.winsA : m.winsB) : ''}</span></span>`;
    };
    return html`<div class="tn-box ${m.slot === 'F' ? 'fin' : ''} ${m.slot === 'P3' ? 'p3' : ''}"><span class="k">${slotLabel(m)}</span>${line('a')}${line('b')}</div>`;
  }

  function treeView() {
    const tabs = tables(data.t, data.players, data.matches);
    const cols = koColumns(data.matches);
    const pre = tabs.length ? html`<div class="tn-col"><span class="h">${data.t.mode === 'swiss' ? t('tournament.stage.swiss') : data.t.mode === 'rr' ? t('tournament.stage.rr') : t('tournament.stage.groupPhase')}</span>
      <div class="fill">${tabs.map((tb) => html`<div class="tn-box"><span class="k">${tb.title}</span>${tb.rows.map((r, i) => html`<span class="ln"><span class="${i < tb.adv ? 'adv' : ''}">${ppl.nameOf(r.member)}</span><span class="num">${r.points}</span></span>`)}</div>`)}</div></div>` : '';
    return html`<div class="tn-tree-wrap" data-testid="tn-tree"><div class="tn-tree">${pre}${cols.map((c) => html`<div class="tn-col"><span class="h">${c.title}</span><div class="fill">${c.matches.map(treeBox)}</div></div>`)}</div></div>`;
  }

  function gamesView() {
    const secs = matchSections(data.matches);
    if (!secs.length) return html`<p class="tn-mu">${t('tournament.page.noGames')}</p>`;
    return html`${secs.map((sec) => html`<div class="tn-sec"><span class="tn-eyebrow">${sec.title}</span><div class="tn-mlist">${sec.matches.map((m) => matchRow(m, sec.key.startsWith('k:')))}</div></div>`)}`;
  }

  function champion() {
    const tr = data.t;
    if (tr.status !== 'done' || !tr.winner) return '';
    const pod = podiumOf(tr, data.players, data.matches);
    const at = (/** @type {number} */ p) => pod.find((x) => x.place === p);
    const blk = (/** @type {number} */ p) => {
      const x = at(p);
      return html`<div class="p p${p}"><span class="nm">${x ? x.members.map(ppl.nameOf).join(' · ') : ''}</span><span class="blk">${x ? p : ''}</span></div>`;
    };
    return html`<div class="tn-champ" data-testid="tn-champion">
      <span class="k">${t('tournament.page.champion', { format: t(`tournament.formats.${tr.format}`) })}</span>
      ${ppl.avatarOf(tr.winner, 64)}
      <b>${ppl.nameOf(tr.winner)}</b>
      <span class="rec">${recordText(recordOf(tr.winner, data.matches))}</span>
    </div>
    <div class="tn-podium" aria-label="${t('tournament.page.podium')}">${blk(2)}${blk(1)}${blk(3)}</div>`;
  }

  function leadPanel() {
    const tr = data.t;
    if (!isLead(tr) || tr.status !== 'running') return '';
    const act = leadAction(tr, data.matches);
    let main = '';
    if (act) {
      const label = act.kind === 'seed' ? t('tournament.page.seedKo') : act.kind === 'swiss' ? t('tournament.page.nextRound', { r: act.round }) : t('tournament.page.finish');
      const left = act.enabled ? '' : act.kind === 'seed' ? plural('tournament.page.prelimLeft', act.left) : plural('tournament.page.gamesLeft', act.left);
      main = html`<button type="button" class="btn block ${act.enabled ? '' : 'outline'}" data-act="lead" data-kind="${act.kind}" data-testid="tn-lead-action" ${act.enabled ? '' : 'disabled'}>${label}${left ? html`<small>· ${left}</small>` : ''}</button>`;
    }
    let swap = '';
    if (s.swap) {
      const first = s.swap.first;
      const two = tr.mode === 'gko' && tr.groups === 2;
      swap = html`<div class="tn-sec" data-testid="tn-swap">
        <span class="tn-mu">${first ? t('tournament.page.swapPicked', { name: ppl.nameOf(first) }) : t('tournament.page.swapHint')}</span>
        <div class="tn-swap-grid">${data.players.map((/** @type {any} */ p) => html`<button type="button" class="tn-pill" data-act="swap-pick" data-id="${p.member}" aria-pressed="${String(first === p.member)}"><span class="tn-ellip">${ppl.nameOf(p.member)}</span>${two ? html`<small>${p.group}</small>` : ''}</button>`)}</div>
        <button type="button" class="btn soft block" data-act="swap-cancel">${t('common.cancel')}</button>
      </div>`;
    } else if (canSwap(tr, data.matches)) {
      swap = html`<button type="button" class="btn soft block" data-act="swap" data-testid="tn-swap-start">${icon('arrowsLeftRight', 18)} ${t('tournament.page.swap')}</button>`;
    }
    return html`<div class="tn-lead" data-testid="tn-lead"><span class="tn-eyebrow">${t('tournament.page.lead')}</span>${swap}${main}</div>`;
  }

  function draw() {
    if (stopped) return;
    const sl = /** @type {HTMLElement|null} */ (el.querySelector('.tn-tree-wrap'))?.scrollLeft || 0;
    const ph = phaseInfo(data.t, data.matches);
    const view = s.tab === 'tree' ? treeView() : s.tab === 'games' ? gamesView() : tableView();
    mount(el, html`<div class="tn" data-testid="tn-page" data-status="${data.t.status}">
      ${head(data.t)}
      ${champion()}
      ${data.t.status === 'running' ? html`<span class="tn-mu" data-testid="tn-phase">${ph.text}</span>` : ''}
      <div class="tn-tabs" role="tablist" aria-label="${t('tournament.page.tabsLabel')}">${TABS.map((k) => html`<button type="button" role="tab" data-act="tab" data-v="${k}" aria-selected="${String(s.tab === k)}">${t(`tournament.page.tabs.${k}`)}</button>`)}</div>
      <div class="tn-sec" role="tabpanel">${view}</div>
      ${leadPanel()}
    </div>`);
    const tw = /** @type {HTMLElement|null} */ (el.querySelector('.tn-tree-wrap'));
    if (tw && sl) tw.scrollLeft = sl;
  }

  // ---------- Laden und Live
  let stopped = false;
  /** @type {null | (() => void)} */ let unsub = null;
  /** @type {any} */ let timer = null;
  /** @type {any} */ let joinWatch = null;
  async function reload() {
    try {
      const fresh = await tstore().get(id);
      if (stopped) return;
      if (!fresh) { stop(); toast(t('tournament.page.notFound')); go('#/turnier', { replace: true }); return; }
      data = fresh; draw();
    } catch { /* offline: nächstes Ereignis oder Sichtbarkeit holt nach */ }
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(reload, 150); };
  const onHash = () => { if (location.hash !== route || isStale()) stop(); };
  const onVis = () => { if (document.visibilityState === 'visible' && !stopped) reload(); };
  function stop() {
    if (stopped) return;
    stopped = true;
    if (stopShown === stop) stopShown = null;
    clearTimeout(timer);
    clearInterval(joinWatch);
    window.removeEventListener('hashchange', onHash);
    document.removeEventListener('visibilitychange', onVis);
    try { unsub?.(); } catch { /* Kanal schon weg */ }
    unsub = null;
  }
  stopShown = stop;
  draw();
  ppl.signed().then((fresh) => { if (fresh && !stopped) draw(); });
  window.addEventListener('hashchange', onHash);
  document.addEventListener('visibilitychange', onVis);
  if (!isStale()) { try { unsub = tstore().subscribe(id, soon); } catch (ex) { console.warn('Turnier-Abo', ex); } }
  // Was zwischen Laden und Verbinden des Abos geschah, meldet der Kanal nicht: einmal nachladen, sobald er steht
  // (höchstens 20 s beobachtet; der Kanal gehört dem Store, hier nur gelesen)
  const joinedAt = Date.now();
  joinWatch = setInterval(() => {
    const ch = sb.getChannels().find((c) => String(c.topic).endsWith(`tournament:${id}`));
    if (stopped || Date.now() - joinedAt > 20000) { clearInterval(joinWatch); return; }
    if (ch?.state === 'joined') { clearInterval(joinWatch); reload(); }
  }, 300);

  // ---------- Sheets
  function openStart(/** @type {any} */ m) {
    sheet(t('tournament.page.startTitle'), html`<div class="su-sheet">
      <div class="su-sh-head"><div class="t"><h3>${t('tournament.page.startTitle')}</h3><small>${t('tournament.page.startSub', { a: ppl.nameOf(m.a), b: ppl.nameOf(m.b), bo: t('tournament.bo', { n: m.bestOf }) })}</small></div></div>
      <button type="button" class="btn block" data-go data-testid="tn-start-go">${t('tournament.page.start')}</button>
      <button type="button" class="btn soft block" data-x>${t('common.cancel')}</button>
    </div>`, (sh, close) => {
      sh.querySelector('[data-x]')?.addEventListener('click', close);
      const b = /** @type {HTMLButtonElement} */ (sh.querySelector('[data-go]'));
      b.addEventListener('click', () => busy(b, async () => {
        try { await tstore().startMatch(m.id); close(); go(`#/turnier/spiel/${m.id}`); } catch (e) { toast(tErr(e)); reload(); }
      }));
    });
  }

  function openCorrect(/** @type {any} */ m) {
    const opts = correctOptions(m.bestOf);
    sheet(t('tournament.page.correct'), html`<div class="su-sheet">
      <div class="su-sh-head"><div class="t"><h3>${t('tournament.page.correct')}</h3><small>${t('tournament.page.correctSub', { a: ppl.nameOf(m.a), b: ppl.nameOf(m.b) })}</small></div></div>
      ${opts.map(([wa, wb]) => html`<button type="button" class="sheet-opt" data-wa="${wa}" data-wb="${wb}" ${wa === m.winsA && wb === m.winsB ? 'aria-current="true"' : ''}>
        <span class="tn-ellip" style="flex:1">${ppl.nameOf(m.a)}</span><b class="num">${wa}–${wb}</b><span class="tn-ellip" style="flex:1;text-align:right">${ppl.nameOf(m.b)}</span></button>`)}
      <button type="button" class="btn soft block" data-x>${t('common.cancel')}</button>
    </div>`, (sh, close) => {
      sh.querySelector('[data-x]')?.addEventListener('click', close);
      on(sh, 'click', '[data-wa]', (/** @type {Event} */ _e, /** @type {HTMLButtonElement} */ b) => busy(b, async () => {
        const wa = Number(b.dataset.wa); const wb = Number(b.dataset.wb);
        if (wa === m.winsA && wb === m.winsB) { close(); return; }
        try { await tstore().correct(m.id, wa, wb); close(); toast(t('tournament.page.corrected')); reload(); } catch (e) { toast(tErr(e)); }
      }));
    });
  }

  function openMenu() {
    sheet(t('tournament.page.menu'), html`<div class="su-sheet">
      <div class="su-sh-head"><div class="t"><h3>${formatTitle(data.t.format)}</h3><small>${t('tournament.page.lead')}</small></div></div>
      <button type="button" class="sheet-opt danger" data-rm data-testid="tn-remove">${icon('trash', 20)}<span>${t('tournament.page.remove')}</span></button>
      <button type="button" class="btn soft block" data-x>${t('common.cancel')}</button>
    </div>`, (sh, close) => {
      sh.querySelector('[data-x]')?.addEventListener('click', close);
      sh.querySelector('[data-rm]')?.addEventListener('click', () => { close(); openRemove(); });
    });
  }

  function openRemove() {
    sheet(t('tournament.page.removeTitle'), html`<div class="su-sheet">
      <div class="su-sh-head"><div class="t"><h3>${t('tournament.page.removeTitle')}</h3></div></div>
      <p class="tn-mu" style="margin:0">${t('tournament.page.removeText')}</p>
      <button type="button" class="btn danger block" data-go data-testid="tn-remove-go">${t('tournament.page.remove')}</button>
      <button type="button" class="btn soft block" data-x>${t('common.cancel')}</button>
    </div>`, (sh, close) => {
      sh.querySelector('[data-x]')?.addEventListener('click', close);
      const b = /** @type {HTMLButtonElement} */ (sh.querySelector('[data-go]'));
      b.addEventListener('click', () => busy(b, async () => {
        try { await tstore().remove(id); stop(); close(); toast(t('tournament.page.removed')); go('#/turnier', { replace: true }); } catch (e) { toast(tErr(e)); }
      }));
    });
  }

  // ---------- Bedienung
  on(el, 'click', '[data-act]', async (/** @type {Event} */ _e, /** @type {HTMLElement} */ b) => {
    const act = b.dataset.act;
    if (act === 'tab') { s.tab = /** @type {string} */ (b.dataset.v); draw(); return; }
    if (act === 'menu') { openMenu(); return; }
    if (act === 'match') {
      const m = data.matches.find((/** @type {any} */ x) => x.id === b.dataset.id);
      if (!m) return;
      if (m.status === 'running') go(`#/turnier/spiel/${m.id}`);
      else if (m.status === 'open') openStart(m);
      else if (m.status === 'done' && isLead(data.t)) openCorrect(m);
      return;
    }
    if (act === 'swap') { s.swap = { first: null }; draw(); return; }
    if (act === 'swap-cancel') { s.swap = null; draw(); return; }
    if (act === 'swap-pick' && s.swap) {
      const pid = /** @type {string} */ (b.dataset.id);
      if (!s.swap.first || s.swap.first === pid) { s.swap.first = s.swap.first === pid ? null : pid; draw(); return; }
      const a = s.swap.first;
      await busy(/** @type {HTMLButtonElement} */ (b), async () => {
        try {
          await tstore().swap(id, a, pid);
          toast(t('tournament.page.swapped', { a: ppl.nameOf(a), b: ppl.nameOf(pid) }));
          s.swap = null; await reload();
        } catch (e) { toast(tErr(e)); s.swap = null; await reload(); }
      });
      return;
    }
    if (act === 'lead') {
      const kind = b.dataset.kind;
      await busy(/** @type {HTMLButtonElement} */ (b), async () => {
        try {
          if (kind === 'seed') await tstore().seedKo(id);
          else if (kind === 'swiss') await tstore().nextSwissRound(id);
          else if (kind === 'finish') await tstore().finish(id);
          await reload();
        } catch (e) { toast(tErr(e)); await reload(); }
      });
    }
  });
}
