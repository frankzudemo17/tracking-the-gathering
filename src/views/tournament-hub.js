// Turniermodus (T2): Reiter „Turnier“ auf Spielen (#/turnier, Konzept Bild 1). Läuft ein Turnier der Gruppe ⇒ Karte
// „Weiter zum Turnier“; sonst Hero „Neues Turnier“ und „So läuft’s“.
import { html, mount } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { loading } from '../lib/parts.js';
import { t } from '../i18n/index.js';
import { modeSwitch, phaseInfo, formatTitle } from './tournament-ui.js';
import { tstore, state } from './tournament-data.js';

/** @param {HTMLElement} el @param {{ isStale: () => boolean }} ctx */
export default async function tournamentHub(el, { isStale }) {
  const gid = /** @type {string} */ (state.groupId);
  const head = html`<div class="head"><a class="icon-btn" href="#/start" aria-label="${t('common.back')}">${icon('back', 20)}</a><h2>${t('nav.play')}</h2></div>
    ${modeSwitch('play', 'tournament')}`;
  mount(el, html`<div class="tn">${head}${loading()}</div>`);
  /** @type {any} */ let run = null; let failed = false;
  try { run = await tstore().running(gid); } catch { failed = true; }
  if (isStale()) return;

  const steps = /** @type {Array<{ t: string, s: string }>} */ (/** @type {unknown} */ (t('tournament.hub.steps')));
  const how = html`<div class="tn-sec">
    <span class="tn-eyebrow">${t('tournament.hub.howTitle')}</span>
    <div class="tn-steps">${steps.map((s, i) => html`<div class="tn-step"><span class="no">${i + 1}</span><div><b>${s.t}</b><small>${s.s}</small></div></div>`)}</div>
  </div>`;

  if (run) {
    const ph = phaseInfo(run.t, run.matches);
    mount(el, html`<div class="tn">${head}
      <a class="tn-go" href="#/turnier/${run.t.id}" data-testid="tn-continue">
        <span class="ic">${icon('crown', 24)}</span>
        <span class="grow"><span class="tn-eyebrow">${t('tournament.hub.continue')}</span><b>${formatTitle(run.t.format)}</b><small>${ph.text}</small></span>
        ${icon('chevRight', 20)}
      </a>
      ${how}
    </div>`);
    return;
  }
  mount(el, html`<div class="tn">${head}
    ${failed ? html`<p class="tn-note">${icon('warn', 16)}<span>${t('tournament.hub.loadError')}</span></p>` : ''}
    <div class="tn-hero">
      <span class="k">${t('tournament.hub.kicker')}</span>
      <h3>${t('tournament.hub.newTitle')}</h3>
      <p>${t('tournament.hub.newSub')}</p>
      <a class="btn block" href="#/turnier/neu" data-testid="tn-create">${t('tournament.hub.create')}</a>
    </div>
    ${how}
  </div>`);
}
