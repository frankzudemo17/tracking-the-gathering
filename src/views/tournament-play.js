// Turniermodus: Route #/turnier/spiel/<matchId>. Seit T3 kein eigener Zähler mehr: die Partie läuft im
// Commander-Lifecounter (life.js mit opts.tour) gegen eine lokale Quelle (lib/tournament-game.js), ohne
// Commander-Schaden, Steuer, Deck/Commander-Bild, Intro und Commander-Wertung. Diese Datei lädt das Match,
// startet es, verbindet Eintragen/Konflikt mit dem Turnier-Store und zeigt nach Match-Ende das Ergebnis.
import { sb, must } from '../supabase.js';
import { html, mount } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { loading, empty, memberAvatarPath } from '../lib/parts.js';
import { toast } from '../lib/ui.js';
import { t } from '../i18n/index.js';
import { go } from '../router.js';
import { winsNeeded } from '../game/tournament.js';
import { createTourGame, clearTour, sweepTour } from '../lib/tournament-game.js';
import { slotLabel } from './tournament-ui.js';
import { tstore, loadMembers, people, myMember, tErr, state } from './tournament-data.js';
import life from './life.js';

const local = () => { try { return globalThis.localStorage; } catch { return null; } };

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
  const storage = local();
  // Lokale Partien fertiger Matches dieses Turniers und alles Liegengebliebene wegräumen
  const done = new Set(data.matches.filter((/** @type {any} */ x) => x.status === 'done').map((/** @type {any} */ x) => x.id));
  sweepTour(storage, { now: Date.now(), isDone: (id) => done.has(id) });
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

  const need = winsNeeded(m.bestOf);
  const me = myMember();
  const bottom = /** @type {'a'|'b'} */ (me && m.b === me ? 'b' : 'a');
  const top = /** @type {'a'|'b'} */ (bottom === 'a' ? 'b' : 'a');
  const played = () => (m.winsA || 0) + (m.winsB || 0);
  const wins = (/** @type {'a'|'b'} */ side) => (side === 'a' ? m.winsA : m.winsB) || 0;
  const name = (/** @type {'a'|'b'} */ side) => ppl.nameOf(m[side]);
  const other = (/** @type {'a'|'b'} */ side) => (side === 'a' ? 'b' : 'a');

  function result() {
    el.classList.remove('lc-screen');
    el.classList.add('tn-lc-screen');
    const w = /** @type {'a'|'b'} */ (m.winner === m.a ? 'a' : 'b');
    mount(el, html`<div class="tn-result" data-testid="tn-result">
      <span class="ic">${icon('trophy', 36)}</span>
      <h2>${t('tournament.counter.wins2', { name: name(w), a: wins(w), b: wins(other(w)) })}</h2>
      <p>${t('tournament.counter.resultSub', { format: t(`tournament.formats.${data.t.format}`), slot: slotLabel(m) })}</p>
      <a class="btn block" href="#/turnier/${tourId}" data-testid="tn-to-tournament">${t('tournament.counter.toTournament')}</a>
    </div>`);
  }
  if (m.status === 'done') { clearTour(storage, matchId); result(); return; }

  const game = createTourGame({
    storage, matchId, groupId: gid, a: m.a, b: m.b, me,
    names: { [m.a]: name('a'), [m.b]: name('b') }, played: played(), now: Date.now(),
  });

  /** Partie eintragen ⇒ 'next' (neue Partie, auch wenn ein anderes Handy schon eingetragen hat) · 'done' (Match fertig) · 'retry' (Netz/unklar, Sheet bleibt). */
  async function report(/** @type {string} */ winnerId) {
    try {
      m = await tstore().reportGame(matchId, winnerId, played());
      toast(t('tournament.counter.entered', { name: ppl.nameOf(winnerId) }));
      return { kind: m.status === 'done' ? 'done' : 'next' };
    } catch (e) {
      const code = /** @type {any} */ (e)?.code;
      if (code === 'conflict' || code === 'match_done') {
        // Ein anderes Handy hat inzwischen eingetragen. Diese Partie gilt als eingetragen ⇒ neue Partie
        // (nie dieselbe Partie ein zweites Mal werten; falsches Ergebnis korrigiert die Leitung).
        const fresh = await tstore().get(tourId).catch(() => null);
        const fm = fresh?.matches.find((/** @type {any} */ x) => x.id === matchId);
        if (!fm) { toast(t('tournament.counter.conflict')); return { kind: 'retry', msg: t('tournament.counter.conflict') }; }
        m = fm;
        toast(t('tournament.counter.enteredElsewhere'));
        return { kind: m.status === 'done' ? 'done' : 'next' };
      }
      toast(tErr(e));
      return { kind: 'retry', msg: tErr(e) }; // offline o. Ä.: Spielstand bleibt, erneut eintragen möglich
    }
  }

  await life(el, { params: { id: game.id }, isStale }, {
    tour: {
      id: game.id,
      store: game.store,
      hash: `#/turnier/spiel/${matchId}`,
      names: new Map([[m.a, name('a')], [m.b, name('b')]]),
      avatarPaths: new Map([m.a, m.b].map((mid) => [mid, memberAvatarPath(ppl.byId.get(mid) || {})])), // Profilbild als Feldhintergrund, wenn vorhanden
      need,
      wins: (/** @type {string} */ mid) => (mid === m.a ? wins('a') : mid === m.b ? wins('b') : 0),
      meta: () => t('tournament.counter.meta', { bo: m.bestOf, n: played() + 1 }),
      score: () => t('tournament.counter.score', { a: name(bottom), b: name(top), wa: wins(bottom), wb: wins(top) }),
      report,
      newGame: (/** @type {number} */ first) => game.newGame({ played: played(), first, now: Date.now() }),
      toTournament: () => go(`/turnier/${tourId}`),
      done: () => { game.clear(); result(); },
    },
  });
}
