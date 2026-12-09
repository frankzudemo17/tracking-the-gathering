// Turniermodus (T2): Turnier anlegen (#/turnier/neu, Konzept Bild 2/3) in zwei Schritten auf einer Route:
// (1) Format und Teilnehmer, (2) Modus, Einstellungen, Best of, Platz 3, Stufen, Schätzung ⇒ store.create.
import { html, mount, on, busy } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { loading, memberName } from '../lib/parts.js';
import { toast } from '../lib/ui.js';
import { appRand } from '../lib/rand.js';
import { t } from '../i18n/index.js';
import { go } from '../router.js';
import { FORMATS, MODES, BEST_OF, T_MIN, T_MAX, estimate, swissMaxRounds, validateConfig } from '../game/tournament.js';
import {
  initialConfig, normalizeConfig, withMode, modeOk, optionOk, sameConfig, stageList, estimateText,
  thirdPlaceEffective, threeGroupBo1,
} from './tournament-ui.js';
import { tstore, loadMembers, people, myMember, tErr, state } from './tournament-data.js';

/** @param {HTMLElement} el @param {{ isStale: () => boolean }} ctx */
export default async function tournamentNew(el, { isStale }) {
  const gid = /** @type {string} */ (state.groupId);
  mount(el, html`<div class="tn">${loading()}</div>`);
  const all = await loadMembers(gid);
  if (isStale()) return;
  const members = all.filter((m) => !m.removed_at);
  const ppl = people(members);
  const me = myMember();

  const s = {
    step: 1,
    format: 'draft',
    /** @type {string[]} */ sel: me && members.some((m) => m.id === me) ? [me] : [],
    /** @type {any} */ cfg: null,
    cfgN: 0,
    /** @type {null | { running: string | null }} */ clash: null,
  };
  const n = () => s.sel.length;

  // ---------- Schritt 1: Format und Teilnehmer
  function step1() {
    const full = n() >= T_MAX;
    return html`<div class="tn">
      <div class="head"><a class="icon-btn" href="#/turnier" aria-label="${t('common.back')}">${icon('back', 20)}</a><h2>${t('tournament.create.title')}</h2></div>
      <div class="tn-sec">
        <span class="tn-eyebrow">${t('tournament.create.format')}</span>
        <div class="tn-chips">${FORMATS.map((f) => html`<button type="button" class="tn-pill" data-act="format" data-v="${f}" aria-pressed="${String(s.format === f)}">${t(`tournament.formats.${f}`)}</button>`)}</div>
      </div>
      <div class="tn-sec">
        <div class="tn-sec-head"><span class="tn-eyebrow">${t('tournament.create.who')}</span><span class="tn-mu" data-testid="tn-count">${t('tournament.create.count', { n: n() })}</span></div>
        <div class="tn-people" role="group" aria-label="${t('tournament.create.who')}">${members.map((m) => {
          const onSel = s.sel.includes(m.id);
          return html`<button type="button" class="tn-person" role="checkbox" data-act="member" data-id="${m.id}" aria-checked="${String(onSel)}" ${!onSel && full ? 'disabled' : ''}>
            <span class="tn-cbx">${icon('check', 16)}</span>${ppl.avatarOf(m.id, 36)}
            <span class="grow"><b>${memberName(m)}</b>${m.profile_id ? '' : html`<small>${t('tournament.create.guest')}</small>`}</span>
          </button>`;
        })}</div>
        ${full ? html`<p class="tn-mu">${t('tournament.create.max')}</p>` : ''}
      </div>
      <div class="tn-go-row">
        ${n() < T_MIN ? html`<p class="tn-mu" style="text-align:center">${t('tournament.create.min')}</p>` : ''}
        <button type="button" class="btn block" data-act="next" ${n() < T_MIN ? 'disabled' : ''}>${t('tournament.create.next')}</button>
      </div>
    </div>`;
  }

  // ---------- Schritt 2: Modus und Einstellungen
  const seg = (/** @type {string} */ label, /** @type {string} */ key, /** @type {Array<[any, string]>} */ opts) => html`<div class="tn-sec">
    <span class="tn-eyebrow">${label}</span>
    <div class="tn-seg" role="group" aria-label="${label}">${opts.map(([v, text]) => html`<button type="button" data-act="opt" data-k="${key}" data-v="${JSON.stringify(v)}"
      aria-pressed="${String(s.cfg[key] === v)}" ${optionOk(n(), s.cfg, { [key]: v }) ? '' : 'disabled'}>${text}</button>`)}</div>
  </div>`;
  const boOpts = /** @type {Array<[any, string]>} */ (BEST_OF.map((b) => [b, String(b)]));

  function settings() {
    const c = s.cfg; const out = [];
    if (c.mode === 'gko') {
      out.push(seg(t('tournament.create.groups'), 'groups', [[1, t('tournament.create.groupsOne')], [2, t('tournament.create.groupsTwo')]]));
      out.push(c.groups === 2
        ? seg(t('tournament.create.advanceEach'), 'advance', [[1, t('tournament.create.adv1')], [2, t('tournament.create.adv2Two')]])
        : seg(t('tournament.create.advance'), 'advance', [[2, t('tournament.create.adv2One')], [4, t('tournament.create.adv4')]]));
    } else if (c.mode === 'rr' || c.mode === 'swiss') {
      if (c.mode === 'swiss') {
        const rs = []; for (let r = 2; r <= swissMaxRounds(n()); r++) rs.push(/** @type {[any, string]} */ ([r, String(r)]));
        out.push(seg(t('tournament.create.rounds'), 'swissRounds', rs));
      }
      out.push(seg(t('tournament.create.after'), 'cut', [[0, t('tournament.create.cut0')], [2, t('tournament.create.cut2')], [4, t('tournament.create.cut4')]]));
    }
    if (c.mode !== 'ko') {
      const lab = c.mode === 'gko' ? 'boGroups' : c.mode === 'swiss' ? 'boSwiss' : 'boPrelim';
      out.push(seg(t(`tournament.create.${lab}`), 'boPrelim', boOpts));
    }
    if (c.cut > 0) out.push(seg(t(c.mode === 'ko' ? 'tournament.create.boAll' : 'tournament.create.boKo'), 'boKo', boOpts));
    return out;
  }

  function step2() {
    const c = s.cfg; const rec = sameConfig(c, initialConfig(n()));
    const stages = stageList(n(), c);
    const third = thirdPlaceEffective(n(), c);
    const ok = validateConfig(n(), c).length === 0;
    const go1 = c.mode === 'gko' ? 'drawGroups' : c.mode === 'ko' ? 'drawSeeds' : 'start';
    return html`<div class="tn">
      <div class="head"><button type="button" class="icon-btn" data-act="back" aria-label="${t('common.back')}">${icon('back', 20)}</button><h2>${t('tournament.create.modeTitle')}</h2></div>
      <div class="tn-sec">
        <div class="tn-sec-head"><span class="tn-eyebrow">${t('tournament.create.modeTitle')}</span>${rec ? html`<span class="tn-rec">${t('tournament.create.recommended')}</span>` : ''}</div>
        <div class="tn-chips">${MODES.map((m) => html`<button type="button" class="tn-pill" data-act="mode" data-v="${m}" aria-pressed="${String(c.mode === m)}" ${modeOk(n(), c, m) ? '' : 'disabled'}>${t(`tournament.modes.${m}`)}</button>`)}</div>
        ${rec ? '' : html`<button type="button" class="tn-reclink" data-act="rec">${t('tournament.create.useRecommended', { n: n() })}</button>`}
      </div>
      ${settings()}
      <div class="tn-sec">
        <span class="tn-eyebrow">${t('tournament.create.stages')}</span>
        <div class="tn-stages" data-testid="tn-stages">${stages.map((st, i) => html`<div class="tn-stage"><span class="no">${i + 1}</span>
          <span class="grow"><b>${st.title}</b><small>${st.sub}</small></span>
          ${st.third && third ? html`<button type="button" class="tn-toggle" role="switch" data-act="third" aria-checked="${String(!!c.thirdPlace)}" aria-label="${t('tournament.create.third')}"><i></i></button>` : ''}
        </div>`)}</div>
      </div>
      ${threeGroupBo1(n(), c) ? html`<p class="tn-note">${icon('warn', 16)}<span>${t('tournament.create.hintThree')}</span></p>` : ''}
      ${ok ? html`<p class="tn-sum" data-testid="tn-estimate"><b>${estimateText(estimate(n(), c))}</b></p>` : ''}
      ${s.clash ? html`<div class="tn-err" role="alert"><span>${t('tournament.create.runningExists')}</span>${s.clash.running ? html`<a href="#/turnier/${s.clash.running}">${t('tournament.create.toRunning')}</a>` : ''}</div>` : ''}
      <button type="button" class="btn block" data-act="create" data-testid="tn-create-go" ${ok ? '' : 'disabled'}>${t(`tournament.create.${go1}`)}</button>
    </div>`;
  }

  const draw = () => { mount(el, s.step === 1 ? step1() : step2()); };
  draw();

  on(el, 'click', '[data-act]', async (/** @type {Event} */ e, /** @type {HTMLElement} */ b) => {
    const act = b.dataset.act;
    if (act === 'format') { s.format = /** @type {string} */ (b.dataset.v); draw(); return; }
    if (act === 'member') {
      const id = /** @type {string} */ (b.dataset.id);
      if (s.sel.includes(id)) s.sel = s.sel.filter((x) => x !== id);
      else if (s.sel.length < T_MAX) s.sel.push(id);
      draw(); return;
    }
    if (act === 'next') {
      if (n() < T_MIN) return;
      if (!s.cfg || s.cfgN !== n()) { s.cfg = initialConfig(n()); s.cfgN = n(); }
      s.step = 2; s.clash = null; draw(); window.scrollTo(0, 0); return;
    }
    if (act === 'back') { s.step = 1; s.clash = null; draw(); return; }
    if (act === 'mode') { s.cfg = withMode(n(), s.cfg, /** @type {string} */ (b.dataset.v)); draw(); return; }
    if (act === 'rec') { s.cfg = initialConfig(n()); draw(); return; }
    if (act === 'opt') {
      const k = /** @type {string} */ (b.dataset.k);
      s.cfg = normalizeConfig(n(), { ...s.cfg, [k]: JSON.parse(/** @type {string} */ (b.dataset.v)) });
      draw(); return;
    }
    if (act === 'third') { s.cfg = normalizeConfig(n(), { ...s.cfg, thirdPlace: !s.cfg.thirdPlace }); draw(); return; }
    if (act === 'create') {
      await busy(/** @type {HTMLButtonElement} */ (b), async () => {
        try {
          const tr = await tstore().create(gid, s.format, s.cfg, s.sel, appRand);
          if (isStale()) return;
          go(`#/turnier/${tr.id}`, { replace: true });
        } catch (err) {
          if (isStale()) return;
          if (/** @type {any} */ (err)?.code === 'tournament_running_exists') {
            const run = await tstore().running(gid).catch(() => null);
            if (isStale()) return;
            s.clash = { running: run?.t.id || null }; draw();
          } else toast(tErr(err));
        }
      });
    }
  });
}
