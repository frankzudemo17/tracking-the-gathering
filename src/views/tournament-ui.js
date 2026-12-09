// Turniermodus (T2, Welle ttg-turnier): reine Anzeige-Helfer. Keine Netz-Importe (kein src/supabase.js) ⇒ in
// Node testbar (tests/unit/turnier-ui.test.mjs). Rechnen tut die Engine (src/game/tournament.js), hier nur Texte,
// Gruppierung, Auswahlregeln für das Anlegen und der Schalter „Commander | Turnier“.
import { html } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { t, getLang } from '../i18n/index.js';
import {
  recommend, validateConfig, splitGroups, swissMaxRounds, winsNeeded, standings, placements, BEST_OF,
} from '../game/tournament.js';

export const START_LIFE = 20;
export const MAX_NEXT = 3;

const FIN = new Set(['done', 'bye']);
const fin = (/** @type {any} */ m) => FIN.has(m.status);
const real = (/** @type {any} */ m) => m.status !== 'bye';
const byPlay = (/** @type {any} */ x, /** @type {any} */ y) => (x.stage === 'ko') - (y.stage === 'ko') || x.round - y.round || (x.slot < y.slot ? -1 : x.slot > y.slot ? 1 : 0);

/** Text mit Singular/Plural: Schlüssel `<key>.one` bzw. `<key>.many`, Variable `n` (und weitere). */
export const plural = (/** @type {string} */ key, /** @type {number} */ n, vars = {}) => t(`${key}.${n === 1 ? 'one' : 'many'}`, { n, ...vars });

// ---------------------------------------------------------------- Schalter „Commander | Turnier“

/**
 * Segment unter dem Seitenkopf von „Spielen“ (where = 'play') und der Historie (where = 'history').
 * Zwei Links mit aria-pressed: der gewählte Teil zeigt die aktuelle Seite, der andere führt hinüber.
 * @param {'play'|'history'} where @param {'commander'|'tournament'} active
 */
export function modeSwitch(where, active) {
  const href = where === 'history'
    ? { commander: '#/historie', tournament: '#/historie/turniere' }
    : { commander: '#/spielen', tournament: '#/turnier' };
  const lab = where === 'history' ? t('tournament.tournaments') : t('tournament.tournament');
  return html`<div class="tn-switch" role="group" aria-label="${t('tournament.switchLabel')}">
    <a role="button" href="${href.commander}" data-tswitch="commander" aria-pressed="${String(active === 'commander')}">${t('tournament.commander')}</a>
    <a role="button" href="${href.tournament}" data-tswitch="tournament" aria-pressed="${String(active === 'tournament')}">${icon('crown', 16)}<span>${lab}</span></a>
  </div>`;
}

// ---------------------------------------------------------------- Anlegen: Config, Auswahl, Schätzung

/** Dauer wie im Konzept-Planer: Stunden + auf 5 Minuten gerundete Minuten (250 ⇒ „4 h 10 min“). */
export function fmtDuration(/** @type {number} */ min) {
  let h = Math.floor(min / 60);
  let m = Math.round((min % 60) / 5) * 5;
  if (m === 60) { h++; m = 0; }
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** „10 Matches · ca. 4 h 10 min · höchstens 2 Handys gleichzeitig“ aus estimate(n, cfg). */
export function estimateText(/** @type {{ matches: number, minutes: number, parallel: number }} */ e) {
  return t('tournament.create.estimate', {
    matches: plural('tournament.create.matches', e.matches),
    time: fmtDuration(e.minutes),
    phones: plural('tournament.create.phones', e.parallel),
  });
}

/** Entsteht ein Halbfinale mit zwei echten Matches (dann ist „Spiel um Platz 3“ wirksam)? */
export function thirdPlaceEffective(/** @type {number} */ n, /** @type {any} */ cfg) {
  return !validateConfig(n, { ...cfg, thirdPlace: true }).includes('third_place');
}

/**
 * Config in einen gültigen Stand bringen (nach einem Tipp auf Modus, Gruppen, Weiterkommen …): Felder, die für den
 * Modus nicht gelten, auf die DB-Vorgabe; unzulässige Werte auf den nächsten zulässigen. Gewählte Werte bleiben,
 * solange sie gelten (Bo, Platz 3).
 * @param {number} n @param {any} cfg
 */
export function normalizeConfig(n, cfg) {
  const c = { ...cfg };
  const bo = (/** @type {any} */ v) => (BEST_OF.includes(v) ? v : 3);
  if (c.mode === 'gko') {
    if (c.groups !== 1 && c.groups !== 2) c.groups = n >= 6 ? 2 : 1;
    if (c.groups === 2 && n < 6) c.groups = 1;
    if (c.groups === 2 && c.advance !== 1 && c.advance !== 2) c.advance = 2;
    if (c.groups === 1 && (c.advance !== 2 && c.advance !== 4)) c.advance = 2;
    if (c.groups === 1 && c.advance === 4 && n < 5) c.advance = 2;
    c.cut = c.groups * c.advance;
  } else {
    c.groups = 1; c.advance = 0;
  }
  if (c.mode === 'rr' || c.mode === 'swiss') {
    if (![0, 2, 4].includes(c.cut)) c.cut = n >= 5 ? 4 : 2;
    if (c.cut === 4 && n < 5) c.cut = 2;
  }
  if (c.mode === 'swiss') {
    const max = swissMaxRounds(n);
    if (!Number.isInteger(c.swissRounds)) c.swissRounds = Math.min(3, max);
    c.swissRounds = Math.max(2, Math.min(max, c.swissRounds));
  } else c.swissRounds = null;
  if (c.mode === 'ko') { c.cut = n <= 4 ? 4 : 8; c.boPrelim = null; } else c.boPrelim = bo(c.boPrelim);
  c.boKo = c.cut === 0 ? null : bo(c.boKo);
  c.thirdPlace = !!c.thirdPlace && thirdPlaceEffective(n, c);
  return c;
}

/**
 * Moduswechsel wie im Konzept-Planer: gko ⇒ 2 Gruppen ab 6 Spielern, Top 2; rr/swiss ⇒ Halbfinale ab 6, sonst
 * Finale; übrige Werte bleiben, soweit sie gelten.
 * @param {number} n @param {any} cfg @param {string} mode
 */
export function withMode(n, cfg, mode) {
  const patch = mode === 'gko' ? { groups: n >= 6 ? 2 : 1, advance: 2 }
    : mode === 'rr' || mode === 'swiss' ? { cut: n >= 6 ? 4 : 2 } : {};
  return normalizeConfig(n, { ...cfg, ...patch, mode });
}

/** Ist ein Modus bei n Spielern wählbar (swiss erst ab 4)? */
export const modeOk = (/** @type {number} */ n, /** @type {any} */ cfg, /** @type {string} */ mode) => validateConfig(n, withMode(n, cfg, mode)).length === 0;

/** Vorbelegung beim Anlegen: Empfehlung der Engine (n=3 ⇒ rr, n=6 ⇒ gko 2×3 Top 2 + Platz 3). */
export const initialConfig = (/** @type {number} */ n) => normalizeConfig(n, recommend(n));

const CFG_KEYS = ['mode', 'groups', 'advance', 'cut', 'swissRounds', 'boPrelim', 'boKo', 'thirdPlace'];
/** Gleiche Config (für den Hinweis „Empfehlung“)? */
export const sameConfig = (/** @type {any} */ a, /** @type {any} */ b) => CFG_KEYS.every((k) => (a?.[k] ?? null) === (b?.[k] ?? null));

/**
 * Ist eine Auswahl wählbar? Der Tipp ergibt nach normalizeConfig eine gültige Config, die den gewählten Wert behält
 * (sonst deaktiviert — ungültige Kombinationen sind nicht wählbar).
 * @param {number} n @param {any} cfg @param {Record<string, any>} patch
 */
export function optionOk(n, cfg, patch) {
  const c = normalizeConfig(n, { ...cfg, ...patch });
  return Object.entries(patch).every(([k, v]) => c[k] === v) && validateConfig(n, c).length === 0;
}

/** Sind Dreiergruppen dabei und die Vorrunde Bo1? (Hinweis aus dem Konzept-Planer) */
export function threeGroupBo1(/** @type {number} */ n, /** @type {any} */ cfg) {
  if (cfg.boPrelim !== 1) return false;
  if (cfg.mode === 'gko') return splitGroups(n, cfg.groups).includes(3);
  return cfg.mode === 'rr' && n === 3;
}

/**
 * Stufenliste wie Konzept Bild 3: [{ title, sub }].
 * @param {number} n @param {any} cfg
 */
export function stageList(n, cfg) {
  const out = [];
  const rrRounds = (/** @type {number} */ k) => (k % 2 ? k : k - 1);
  if (cfg.mode === 'gko' && cfg.groups === 2) {
    const [a, b] = splitGroups(n, 2);
    out.push({
      title: t('tournament.stage.groupPhase'),
      sub: `${a === b ? t('tournament.stage.groupsTwo', { a: 2, k: a }) : t('tournament.stage.groupsSplit', { a, b })} · ${cfg.advance === 1 ? t('tournament.stage.adv1') : t('tournament.stage.adv2')}`,
    });
  } else if (cfg.mode === 'gko' || cfg.mode === 'rr') {
    out.push({
      title: cfg.mode === 'gko' ? t('tournament.stage.groupPhase') : t('tournament.stage.rr'),
      sub: `${t('tournament.stage.rrAll', { r: rrRounds(n) })} · ${cfg.cut ? t('tournament.stage.cutN', { n: cfg.cut }) : t('tournament.stage.cut0')}`,
    });
  } else if (cfg.mode === 'swiss') {
    out.push({
      title: t('tournament.stage.swiss'),
      sub: `${t('tournament.stage.swissRounds', { r: cfg.swissRounds })} · ${cfg.cut ? t('tournament.stage.cutN', { n: cfg.cut }) : t('tournament.stage.cut0')}`,
    });
  }
  const two = cfg.mode === 'gko' && cfg.groups === 2;
  if (cfg.cut === 8) {
    const byes = 8 - n;
    out.push({ title: t('tournament.stage.vf'), sub: byes ? t('tournament.stage.vfByes', { n: byes }) : t('tournament.stage.vfLots') });
    out.push({ title: t('tournament.stage.hf'), sub: t('tournament.stage.hfWinners') });
  } else if (cfg.cut === 4) {
    let sub = two ? t('tournament.stage.hfCross') : t('tournament.stage.hfTable');
    if (cfg.mode === 'ko') sub = n < 4 ? t('tournament.stage.hfLotsBye') : t('tournament.stage.hfLots');
    out.push({ title: t('tournament.stage.hf'), sub });
  }
  if (cfg.cut >= 4) {
    out.push({ title: t('tournament.stage.f'), sub: cfg.thirdPlace ? t('tournament.stage.fThird') : t('tournament.stage.fWinners'), third: true });
  } else if (cfg.cut === 2) {
    out.push({ title: t('tournament.stage.f'), sub: two ? t('tournament.stage.fTwo') : t('tournament.stage.fTable') });
  }
  return out;
}

// ---------------------------------------------------------------- Laufendes Turnier: Phase, Fortschritt, Leitung

const maxSwissRound = (/** @type {any[]} */ ms) => Math.max(0, ...ms.filter((m) => m.stage === 'swiss').map((m) => m.round));
const koOf = (/** @type {any[]} */ ms) => ms.filter((m) => m.stage === 'ko');
const prelimOf = (/** @type {any[]} */ ms) => ms.filter((m) => m.stage !== 'ko');
/** Hängt noch ein K.O.-Platz an einer Tabellen-Quelle (K.O.-Phase noch nicht gesetzt)? */
export const koUnseeded = (/** @type {any[]} */ ms) => koOf(ms).some((m) => (String(m.srcA || '').startsWith('rank:') && !m.a) || (String(m.srcB || '').startsWith('rank:') && !m.b));

/** Ist die Vorrunde komplett (alle Spiele fertig, beim Schweizer alle Runden angelegt)? */
export function prelimDone(/** @type {any} */ tr, /** @type {any[]} */ ms) {
  if (tr.mode === 'ko') return true;
  if (tr.mode === 'swiss' && maxSwissRound(ms) < tr.swissRounds) return false;
  return prelimOf(ms).every(fin);
}

/**
 * Phase und Fortschritt: { key, label, done, total, text } — key ∈ prelim, swiss, ko, koWait, allDone, done.
 * @param {any} tr Turnier (Config + status) @param {any[]} ms Matches
 */
export function phaseInfo(tr, ms) {
  const mk = (/** @type {string} */ key, /** @type {string} */ label, /** @type {number|null} */ done = null, /** @type {number|null} */ total = null) => ({
    key, label, done, total, text: done == null ? label : t('tournament.phase.progress', { phase: label, done, total }),
  });
  if (tr.status === 'done') return mk('done', t('tournament.phase.done'));
  if (tr.mode === 'swiss') {
    const r = maxSwissRound(ms);
    const round = ms.filter((m) => m.stage === 'swiss' && m.round === r && real(m));
    if (r < tr.swissRounds || !round.every(fin)) {
      return mk('swiss', t('tournament.phase.swiss', { r, n: tr.swissRounds }), round.filter(fin).length, round.length);
    }
  } else if (tr.mode !== 'ko') {
    const pre = prelimOf(ms).filter(real);
    if (!pre.every(fin)) return mk('prelim', tr.mode === 'rr' ? t('tournament.phase.rr') : t('tournament.phase.group'), pre.filter(fin).length, pre.length);
  }
  const ko = koOf(ms).filter(real);
  if (!ko.length) return mk('allDone', t('tournament.phase.allDone'));
  if (koUnseeded(ms)) return mk('koWait', t('tournament.phase.koWait'));
  const next = ko.filter((m) => m.status !== 'done').sort(byPlay)[0];
  if (!next) return mk('allDone', t('tournament.phase.allDone'));
  const key = /^VF/.test(next.slot) ? 'vf' : /^HF/.test(next.slot) ? 'hf' : 'f';
  return mk('ko', t(`tournament.phase.${key}`), ko.filter(fin).length, ko.length);
}

/**
 * Leitungs-Knopf unten: { kind: 'seed'|'swiss'|'finish', enabled, left, round? } oder null.
 * seed: Modus mit K.O. nach einer Vorrunde, solange nicht gesetzt; swiss: nächste Runde auslosen;
 * finish: Modus ohne K.O. abschließen. `left` = noch offene (nicht fertige) Vorrundenspiele.
 * @param {any} tr @param {any[]} ms
 */
export function leadAction(tr, ms) {
  if (tr.status !== 'running') return null;
  const left = prelimOf(ms).filter((m) => !fin(m)).length;
  if (tr.mode === 'swiss') {
    const r = maxSwissRound(ms);
    if (r < tr.swissRounds) return { kind: 'swiss', round: r + 1, enabled: left === 0, left };
  }
  if (koOf(ms).length) {
    if (tr.mode !== 'ko' && koUnseeded(ms)) return { kind: 'seed', enabled: left === 0, left };
    return null;
  }
  return { kind: 'finish', enabled: left === 0, left };
}

/** Tauschen nur vor der ersten Partie: kein Match läuft oder ist fertig (Freilose zählen nicht). */
export const canSwap = (/** @type {any} */ tr, /** @type {any[]} */ ms) => tr.status === 'running'
  && ms.every((m) => m.status === 'bye' || (m.status === 'open' && !m.winsA && !m.winsB));

/**
 * Offene Paarungen (beide Spieler gesetzt) in Spielreihenfolge ohne die ausgenommenen Match-Ids:
 * { list: höchstens `max`, more: Rest }.
 * @param {any[]} ms @param {string[]} [skip] @param {number} [max]
 */
export function upcoming(ms, skip = [], max = MAX_NEXT) {
  const all = ms.filter((m) => m.status === 'open' && m.a && m.b && !skip.includes(m.id)).sort(byPlay);
  return { list: all.slice(0, max), more: Math.max(0, all.length - max) };
}

/** „Danach offen: Bea – Chris, Emil – Finn +2“ (null, wenn nichts offen ist). */
export function nextOpenText(/** @type {{ list: any[], more: number }} */ up, /** @type {(id: string) => string} */ nameOf) {
  if (!up.list.length) return null;
  const pairs = up.list.map((m) => t('tournament.vs', { a: nameOf(m.a), b: nameOf(m.b) })).join(', ');
  return t('tournament.card.next', { list: up.more ? `${pairs} ${t('tournament.card.more', { n: up.more })}` : pairs });
}

/** Spielstand-Zeile eines laufenden Matches: „Partie 2 läuft“. */
export const gameRunningText = (/** @type {any} */ m) => t('tournament.gameRunning', { n: (m.winsA || 0) + (m.winsB || 0) + 1 });

// ---------------------------------------------------------------- Beschriftungen

/** Kurzes Datum wie im Konzept: „Mi., 9.12.“ (EN „Wed 9 Dec“). */
export function dayText(/** @type {string|number|Date} */ d, lang = getLang()) {
  return new Date(d).toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE', { weekday: 'short', day: 'numeric', month: lang === 'en' ? 'short' : 'numeric' });
}

/** Kopfzeile eines Turniers: „Mi., 9.12. · 6 Spieler · Bo3“. */
export const metaText = (/** @type {any} */ tr, /** @type {number} */ n) => [dayText(tr.createdAt), t('tournament.players', { n }), boText(tr)].join(' · ');

/** Format-Turnier als Titel („Draft-Turnier“). */
export const formatTitle = (/** @type {string} */ f) => t(`tournament.formatTitle.${f}`);
export const formatLabel = (/** @type {string} */ f) => t(`tournament.formats.${f}`);

/** „Bo3“ bzw. „Bo1 · K.O. Bo3“, wenn Vorrunde und K.O. verschieden sind. */
export function boText(/** @type {any} */ tr) {
  const p = tr.boPrelim; const k = tr.boKo;
  if (p && k && p !== k) return t('tournament.boSplit', { p, k });
  return t('tournament.bo', { n: p || k });
}

/** Beschriftung eines Slots: „Gruppe A“, „Vorrunde“, „Runde 2“, „Halbfinale 1“, „Finale“, „Spiel um Platz 3“. */
export function slotLabel(/** @type {any} */ m) {
  if (m.stage === 'group') return m.group ? t('tournament.slot.group', { g: m.group }) : t('tournament.slot.prelim');
  if (m.stage === 'swiss') return t('tournament.slot.swiss', { r: m.round });
  if (m.slot === 'F') return t('tournament.slot.f');
  if (m.slot === 'P3') return t('tournament.slot.p3');
  const v = /^VF(\d)$/.exec(m.slot); if (v) return t('tournament.slot.vf', { n: v[1] });
  const h = /^HF(\d)$/.exec(m.slot); if (h) return t('tournament.slot.hf', { n: h[1] });
  return m.slot;
}

/** Platzhalter für einen noch offenen K.O.-Platz: „1. Gruppe A“, „2. der Tabelle“, „Sieger HF 1“. */
export function srcLabel(/** @type {string|null} */ src) {
  if (!src) return t('tournament.tbd');
  const r = /^rank:([AB*]):(\d)$/.exec(src);
  if (r) return r[1] === '*' ? t('tournament.src.rankAll', { p: r[2] }) : t('tournament.src.rankGroup', { p: r[2], g: r[1] });
  const w = /^(win|lose):(\w+)$/.exec(src);
  if (w) return t(`tournament.src.${w[1]}`, { s: t(`tournament.src.short.${w[2]}`) });
  return src;
}

/** Name eines Match-Platzes: Spieler oder Platzhalter aus der Quelle. */
export const sideName = (/** @type {any} */ m, /** @type {'a'|'b'} */ side, /** @type {(id: string) => string} */ nameOf) => {
  const id = m[side];
  return id ? nameOf(id) : srcLabel(side === 'a' ? m.srcA : m.srcB);
};

/** Abschnitte der Spiele-Liste in Spielreihenfolge: [{ key, title, matches }]. */
export function matchSections(/** @type {any[]} */ ms) {
  /** @type {Map<string, { key: string, title: string, matches: any[] }>} */
  const out = new Map();
  for (const m of [...ms].sort(byPlay)) {
    let key; let title;
    if (m.stage === 'group') { key = `g:${m.group || '*'}`; title = m.group ? t('tournament.slot.group', { g: m.group }) : t('tournament.slot.prelim'); }
    else if (m.stage === 'swiss') { key = `s:${m.round}`; title = t('tournament.slot.swiss', { r: m.round }); }
    else {
      const k = /^VF/.test(m.slot) ? 'vf' : /^HF/.test(m.slot) ? 'hf' : 'f';
      key = `k:${k}`; title = t(`tournament.stage.${k}`);
    }
    if (!out.has(key)) out.set(key, { key, title, matches: [] });
    /** @type {any} */ (out.get(key)).matches.push(m);
  }
  return [...out.values()];
}

/** K.O.-Spalten des Baums: [{ round, title, matches }] (Platz 3 in der Finalspalte). */
export function koColumns(/** @type {any[]} */ ms) {
  /** @type {Map<number, any[]>} */
  const byRound = new Map();
  for (const m of koOf(ms).sort(byPlay)) { if (!byRound.has(m.round)) byRound.set(m.round, []); /** @type {any[]} */ (byRound.get(m.round)).push(m); }
  return [...byRound.entries()].sort((a, b) => a[0] - b[0]).map(([round, list]) => {
    const k = /^VF/.test(list[0].slot) ? 'vf' : /^HF/.test(list[0].slot) ? 'hf' : 'f';
    return { round, title: t(`tournament.stage.${k}`), matches: list.sort((x, y) => (x.slot === 'P3') - (y.slot === 'P3') || (x.slot < y.slot ? -1 : 1)) };
  });
}

/**
 * Tabellen der Vorrunde: [{ scope, title, rows, adv }] — `adv` = wie viele oben „kommt weiter“ sind; 0, solange die
 * Vorrunde nicht fertig ist (vorher neutral) oder es kein K.O. gibt.
 * @param {any} tr @param {any[]} players @param {any[]} ms
 */
export function tables(tr, players, ms) {
  if (tr.mode === 'ko') return [];
  const two = tr.mode === 'gko' && tr.groups === 2;
  const scopes = two ? ['A', 'B'] : ['*'];
  const per = tr.mode === 'gko' ? tr.advance : tr.cut;
  const adv = prelimDone(tr, ms) && tr.cut > 0 ? per : 0;
  return scopes.map((s) => ({
    scope: s,
    title: s === 'A' ? t('tournament.page.groupA') : s === 'B' ? t('tournament.page.groupB') : t('tournament.page.overall'),
    rows: standings(s, players, ms),
    adv,
  }));
}

/** Endstände zum Korrigieren bei Best of `bo`: A gewinnt (need:0 … need:need−1), dann B gewinnt. */
export function correctOptions(/** @type {number} */ bo) {
  const need = winsNeeded(bo);
  const out = [];
  for (let l = 0; l < need; l++) out.push([need, l]);
  for (let l = need - 1; l >= 0; l--) out.push([l, need]);
  return out;
}

// ---------------------------------------------------------------- Ende: Podest, Bilanz, Historie, Profil

/**
 * Podest 1–3 aus placements(): [{ place, members }] — geteilte Plätze (z. B. zweimal 3 ohne Spiel um Platz 3)
 * stehen gemeinsam auf einem Block.
 * @param {Array<{ member: string, place: number }>} places
 */
export function podium(places) {
  /** @type {Map<number, string[]>} */
  const by = new Map();
  for (const p of places) if (p.place <= 3) { if (!by.has(p.place)) by.set(p.place, []); /** @type {string[]} */ (by.get(p.place)).push(p.member); }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([place, members]) => ({ place, members }));
}

/** Plätze 1–3 eines beendeten Turniers (Engine). */
export const podiumOf = (/** @type {any} */ tr, /** @type {any[]} */ players, /** @type {any[]} */ ms) => podium(placements(tr, players, ms));

/** Bilanz eines Spielers über alle echten Matches (ohne Freilose): { matches, wins, gw, gl }. */
export function recordOf(/** @type {string} */ member, /** @type {any[]} */ ms) {
  let matches = 0; let wins = 0; let gw = 0; let gl = 0;
  for (const m of ms) {
    if (m.status !== 'done' || (m.a !== member && m.b !== member)) continue;
    matches++;
    if (m.winner === member) wins++;
    const mine = m.a === member;
    gw += mine ? m.winsA : m.winsB;
    gl += mine ? m.winsB : m.winsA;
  }
  return { matches, wins, gw, gl };
}

/** „4 Matches · 4 Siege · 8–2 Partien“ */
export function recordText(/** @type {{ matches: number, wins: number, gw: number, gl: number }} */ r) {
  return t('tournament.page.record', {
    m: plural('tournament.page.recordMatches', r.matches), w: plural('tournament.page.recordWins', r.wins), g: `${r.gw}–${r.gl}`,
  });
}

/** Historie-Zeile unter dem Sieger: „2. Finn · 3. Chris“ (geteilte Plätze nacheinander). */
export function podiumRest(/** @type {Array<{ member: string, place: number }>} */ places, /** @type {(id: string) => string} */ nameOf) {
  return places.filter((p) => p.place > 1 && p.place <= 3)
    .map((p) => t('tournament.history.podium', { n: p.place, name: nameOf(p.member) })).join(' · ');
}

/** Profilzeile „2 Siege aus 5“ (Singular „1 Sieg aus 1“) — null ohne beendetes Turnier (kein „0 aus 0“). */
export function profileLine(/** @type {{ played: number, won: number } | null | undefined} */ s) {
  if (!s || !s.played) return null;
  return t(`tournament.profile.line.${s.won === 1 ? 'one' : 'many'}`, { won: s.won, played: s.played });
}

// ---------------------------------------------------------------- Zähler: Leben je Match (sessionStorage)

export const livesKey = (/** @type {string} */ id) => `ttg.tn.lives.${id}`;

/**
 * Leben eines Matches aus dem Speicher — nur, wenn sie zur selben Partie gehören (`played` = bisher eingetragene
 * Partien); sonst Startleben.
 * @param {Storage|null} store @param {string} id @param {number} played
 */
export function readLives(store, id, played) {
  try {
    const o = JSON.parse(store?.getItem(livesKey(id)) || 'null');
    if (o && o.g === played && Number.isFinite(o.a) && Number.isFinite(o.b)) return { a: o.a, b: o.b };
  } catch { /* privat oder kaputt */ }
  return { a: START_LIFE, b: START_LIFE };
}
/** @param {Storage|null} store @param {string} id @param {number} played @param {{ a: number, b: number }} lives */
export function writeLives(store, id, played, lives) {
  try { store?.setItem(livesKey(id), JSON.stringify({ g: played, a: lives.a, b: lives.b })); } catch { /* privat */ }
}
/** @param {Storage|null} store @param {string} id */
export function clearLives(store, id) {
  try { store?.removeItem(livesKey(id)); } catch { /* privat */ }
}

/** Fehlertext eines Turnier-RPCs (Maschinenkürzel), sonst null (dann allgemeiner Fehlertext). */
export function tournamentError(/** @type {any} */ e) {
  const code = e?.code;
  if (typeof code !== 'string') return null;
  const s = t(`tournament.errors.${code}`);
  return s === `tournament.errors.${code}` ? null : s;
}
