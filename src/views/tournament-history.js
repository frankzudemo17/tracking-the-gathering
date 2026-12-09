// Turniermodus (T2): Reiter „Turniere“ in der Historie (#/historie/turniere, Konzept Bild 8). Beendete Turniere,
// neueste zuerst; je Karte Format, Datum, Teilnehmer, Bo, Sieger mit Avatar, Plätze 2–3. Tippen ⇒ Turnierseite.
import { html, mount } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { empty, skel } from '../lib/parts.js';
import { t } from '../i18n/index.js';
import { modeSwitch, metaText, formatLabel, podiumRest } from './tournament-ui.js';
import { tstore, loadMembers, people, tErr, state } from './tournament-data.js';

/** @param {HTMLElement} el @param {{ isStale: () => boolean }} ctx */
export default async function tournamentHistory(el, { isStale }) {
  const gid = /** @type {string} */ (state.groupId);
  const head = html`<h2 class="title-xl">${t('history.title')}</h2>${modeSwitch('history', 'tournament')}`;
  mount(el, html`<div class="tn">${head}${skel.rows(3)}</div>`);
  /** @type {any[]} */ let list; /** @type {any[]} */ let members;
  try {
    [list, members] = await Promise.all([tstore().listDone(gid), loadMembers(gid)]);
  } catch (e) {
    if (!isStale()) mount(el, html`<div class="tn">${head}<div class="card">${empty('warn', tErr(e), '')}</div></div>`);
    return;
  }
  if (isStale()) return;
  const ppl = people(members);

  const draw = () => {
    if (!list.length) {
      mount(el, html`<div class="tn">${head}
        <div class="card" data-testid="tn-hist-empty">${empty('crown', t('tournament.history.empty'), t('tournament.history.emptySub'))}</div>
        <a class="btn soft block" href="#/turnier/neu">${t('tournament.history.create')}</a>
        <p class="tn-foot">${t('tournament.history.foot')}</p>
      </div>`);
      return;
    }
    mount(el, html`<div class="tn">${head}
      <div class="tn-hist">${list.map(({ t: tr, playerCount, podium }) => {
        const win = tr.winner || podium.find((/** @type {any} */ p) => p.place === 1)?.member || null;
        const rest = podiumRest(podium, ppl.nameOf);
        return html`<a class="tn-hcard" href="#/turnier/${tr.id}" data-testid="tn-hist-card" aria-label="${t('tournament.history.open', { format: formatLabel(tr.format), date: metaText(tr, playerCount), name: win ? ppl.nameOf(win) : '' })}">
          <div class="hd"><b>${formatLabel(tr.format)}</b><small>${metaText(tr, playerCount)}</small></div>
          <div class="row2">${win ? ppl.avatarOf(win, 40) : ''}
            <span class="grow"><b>${win ? t('tournament.history.wins', { name: ppl.nameOf(win) }) : ''}</b>${rest ? html`<small>${rest}</small>` : ''}</span>
            <span class="chev">${icon('chevRight', 18)}</span></div>
        </a>`;
      })}</div>
      <p class="tn-foot">${t('tournament.history.foot')}</p>
    </div>`);
  };
  draw();
  ppl.signed().then((fresh) => { if (fresh && !isStale()) draw(); });
}
