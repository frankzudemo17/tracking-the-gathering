// Turniermodus (T2): Teile auf fremden Seiten — Karte „Aktuelles Turnier“ auf der Startseite (Konzept Bild 4) und
// Abschnitt „Turniere“ im Profil. Beide laden parallel zur Seite und entfallen still bei Fehlern.
import { html, on } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { memberName } from '../lib/parts.js';
import { t } from '../i18n/index.js';
import { go } from '../router.js';
import { openFor } from '../game/tournament.js';
import { phaseInfo, upcoming, nextOpenText, gameRunningText, slotLabel, profileLine } from './tournament-ui.js';
import { tstore } from './tournament-data.js';

// Letzter Stand je Gruppe: die Karte steht beim nächsten Besuch sofort da (kein Springen), Auffrischen läuft trotzdem
/** @type {Map<string, any>} */
const last = new Map();

/** Laufendes Turnier der Gruppe für die Startseite; Fehler ⇒ null (Karte entfällt still). */
export function loadTournamentCard(/** @type {string} */ gid) {
  return tstore().running(gid).then((v) => { last.set(gid, v); return v; }, (e) => { console.warn('Turnier laden', e); return null; });
}
/** Zuletzt geladener Stand oder null. */
export const peekTournamentCard = (/** @type {string} */ gid) => last.get(gid) || null;

/**
 * Karte „Aktuelles Turnier“: laufende Matches, eigenes nächstes Match (umrandet, „Match starten“), „Danach offen“,
 * „Turnier ansehen“. `members` = Mitglieder-Zeilen der Gruppe (Namen), `me` = eigene Mitglieds-Id.
 * @param {{ t: any, players: any[], matches: any[] }} run @param {any[]} members @param {string|null} me
 */
export function tournamentCard(run, members, me) {
  const byId = new Map(members.map((m) => [m.id, m]));
  const nameOf = (/** @type {string} */ id) => memberName(byId.get(id) || {}) || '?';
  const ph = phaseInfo(run.t, run.matches);
  const running = run.matches.filter((m) => m.status === 'running');
  const own = me ? openFor(run.matches, me)[0] || null : null;
  const up = upcoming(run.matches, own ? [own.id] : []);
  const next = nextOpenText(up, nameOf);
  const row = (/** @type {any} */ m, /** @type {'run'|'mine'} */ kind) => {
    const mine = !!me && (m.a === me || m.b === me);
    const wa = m.winner === m.a; const wb = m.winner === m.b;
    return html`<div class="tn-mrow ${mine ? 'mine' : ''}" data-testid="tn-card-${kind}">
      <span class="a ${wa ? 'w' : ''}">${nameOf(m.a)}</span><span class="sc num">${m.status === 'running' ? `${m.winsA}–${m.winsB}` : '–'}</span><span class="b ${wb ? 'w' : ''}">${nameOf(m.b)}</span>
      <span class="st"><span class="tn-ellip">${slotLabel(m)}${mine ? ` · ${t('tournament.card.mine')}` : ''}</span>
        ${kind === 'mine' ? html`<a class="btn small" href="#/turnier/spiel/${m.id}" data-testid="tn-card-start">${t('tournament.card.start')}</a>`
        : mine ? html`<a class="btn small" href="#/turnier/spiel/${m.id}">${t('tournament.card.counter')}</a>`
          : html`<span class="tn-tag running">${gameRunningText(m)}</span>`}</span>
    </div>`;
  };
  return html`<div class="tn-card" data-act="tn-card" data-href="#/turnier/${run.t.id}" role="link" tabindex="0" aria-label="${t('tournament.card.open')}" data-testid="tn-card">
    <div class="hd"><span class="lc-livedot" aria-hidden="true"></span><b>${t('tournament.card.title')}</b><small>${t(`tournament.formats.${run.t.format}`)} · ${ph.text}</small></div>
    ${own ? row(own, 'mine') : ''}
    ${running.map((m) => row(m, 'run'))}
    ${next ? html`<div class="tn-next">${next}</div>` : ''}
    <a class="btn outline block" href="#/turnier/${run.t.id}" data-testid="tn-card-view">${t('tournament.card.view')}</a>
  </div>`;
}

/** Karte antippbar (außer auf Knöpfen/Links), auch per Enter. Einmal je Seiten-Element binden. */
export function bindTournamentCard(/** @type {HTMLElement} */ el) {
  const open = (/** @type {Event} */ e, /** @type {HTMLElement} */ card) => {
    if (/** @type {HTMLElement} */ (e.target).closest('a, button') !== null) return;
    go(/** @type {string} */ (card.dataset.href));
  };
  on(el, 'click', '[data-act="tn-card"]', open);
  on(el, 'keydown', '[data-act="tn-card"]', (/** @type {KeyboardEvent} */ e, /** @type {HTMLElement} */ card) => { if (e.key === 'Enter' && e.target === card) open(e, card); });
}

/** Turnier-Bilanz eines Mitglieds fürs Profil; Fehler ⇒ null (Abschnitt entfällt). */
export function loadProfileTournaments(/** @type {string|null} */ gid, /** @type {string|null} */ memberId) {
  if (!gid || !memberId) return Promise.resolve(null);
  return tstore().profileStats(gid, memberId).catch((e) => { console.warn('Turniere im Profil', e); return null; });
}

/** Abschnitt „Turniere“ unter der Commander-Statistik — nur mit mindestens einem beendeten Turnier. */
export function profileSection(/** @type {{ played: number, won: number } | null} */ s) {
  const line = profileLine(s);
  if (!line) return '';
  return html`<div class="section" data-testid="tn-profile">
    <div class="section-head"><h3 class="section-title">${t('tournament.profile.title')}</h3><a href="#/historie/turniere">${t('home.all')}</a></div>
    <div class="tn-prof"><span class="ic">${icon('crown', 20)}</span><b data-testid="tn-profile-line">${line}</b></div>
  </div>`;
}
