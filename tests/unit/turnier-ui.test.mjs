// Spec T2 (Welle ttg-turnier): reine Anzeige-Helfer des Turniermodus (src/views/tournament-ui.js) — Empfehlung und
// Schätzung beim Anlegen, Phase-Text, „Danach offen“-Kürzung, Podest bei geteilten Plätzen, Profilzeile, Leben je Match.
// Jeder Fall lädt das Modul selbst per import() ⇒ ohne die Datei rot (Gegenprobe am Start-main).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ui = () => import('../../src/views/tournament-ui.js');
const eng = () => import('../../src/game/tournament.js');
const names = /** @type {Record<string, string>} */ ({ a: 'Alex', b: 'Bea', c: 'Chris', d: 'Dana', e: 'Emil', f: 'Finn', g: 'Gina', h: 'Hugo' });
const nameOf = (/** @type {string} */ id) => names[id] || id;

/** Plan in Store-Form (mit id) für n Spieler a, b, c … in Losreihenfolge. */
async function plan(n, cfg) {
  const { buildPlan } = await eng();
  const ids = Object.keys(names).slice(0, n);
  const p = buildPlan(ids.map((member, i) => ({ member, lot: i + 1 })), cfg);
  return { players: p.players, matches: p.matches.map((m, i) => ({ ...m, id: `m${i + 1}` })) };
}
const play = (/** @type {any} */ m, /** @type {'a'|'b'} */ w, need = 1) => Object.assign(m, {
  status: 'done', winsA: w === 'a' ? need : 0, winsB: w === 'b' ? need : 0, winner: m[w],
});

test('Anlegen n=6: Empfehlung gko 2×3, Top 2 je Gruppe, Halbfinale + Spiel um Platz 3, Bo3', async () => {
  const { initialConfig } = await ui();
  const c = initialConfig(6);
  assert.deepEqual(
    { mode: c.mode, groups: c.groups, advance: c.advance, cut: c.cut, thirdPlace: c.thirdPlace, boPrelim: c.boPrelim, boKo: c.boKo, swissRounds: c.swissRounds },
    { mode: 'gko', groups: 2, advance: 2, cut: 4, thirdPlace: true, boPrelim: 3, boKo: 3, swissRounds: null },
  );
});

test('Anlegen n=6: Schätzungstext „10 Matches · ca. 4 h 10 min · höchstens 2 Handys gleichzeitig“', async () => {
  const { initialConfig, estimateText } = await ui();
  const { estimate } = await eng();
  assert.equal(estimateText(estimate(6, initialConfig(6))), '10 Matches · ca. 4 h 10 min · höchstens 2 Handys gleichzeitig');
});

test('Anlegen n=3: Empfehlung rr mit Finale Top 2; Stufen „Jeder gegen jeden“ und „Finale“', async () => {
  const { initialConfig, stageList } = await ui();
  const c = initialConfig(3);
  assert.equal(c.mode, 'rr');
  assert.equal(c.cut, 2);
  assert.deepEqual(stageList(3, c).map((s) => s.title), ['Jeder gegen jeden', 'Finale']);
});

test('Stufenliste n=6 gko wie Konzept Bild 3', async () => {
  const { initialConfig, stageList } = await ui();
  assert.deepEqual(stageList(6, initialConfig(6)).map((s) => `${s.title}: ${s.sub}`), [
    'Gruppenphase: 2 Gruppen à 3 · die besten 2 je Gruppe weiter',
    'Halbfinale: 1. A gegen 2. B, 1. B gegen 2. A',
    'Finale: und Spiel um Platz 3',
  ]);
});

test('Dauer: Stunden + auf 5 Minuten gerundet', async () => {
  const { fmtDuration } = await ui();
  assert.equal(fmtDuration(250), '4 h 10 min');
  assert.equal(fmtDuration(45), '45 min');
  assert.equal(fmtDuration(120), '2 h');
  assert.equal(fmtDuration(118), '2 h');
});

test('Auswahl: jede wählbare Kombination ist gültig (normalizeConfig/optionOk gegen validateConfig, n = 3..8)', async () => {
  const { initialConfig, withMode, modeOk, optionOk, normalizeConfig } = await ui();
  const { validateConfig, MODES, BEST_OF } = await eng();
  for (let n = 3; n <= 8; n++) {
    assert.deepEqual(validateConfig(n, initialConfig(n)), [], `Empfehlung n=${n}`);
    for (const mode of MODES) {
      if (!modeOk(n, initialConfig(n), mode)) { assert.ok(mode === 'swiss' && n < 4, `Modus ${mode} n=${n} gesperrt`); continue; }
      const c = withMode(n, initialConfig(n), mode);
      assert.deepEqual(validateConfig(n, c), [], `${mode} n=${n}`);
      const opts = { groups: [1, 2], advance: [1, 2, 4], cut: [0, 2, 4], swissRounds: [2, 3], boPrelim: BEST_OF, boKo: BEST_OF };
      for (const [k, vs] of Object.entries(opts)) {
        for (const v of vs) {
          if (!optionOk(n, c, { [k]: v })) continue;
          const d = normalizeConfig(n, { ...c, [k]: v });
          assert.equal(d[k], v, `${mode} n=${n} ${k}=${v} bleibt`);
          assert.deepEqual(validateConfig(n, d), [], `${mode} n=${n} ${k}=${v}`);
        }
      }
    }
  }
});

test('Auswahl: n=5 keine 2 Gruppen, Schweizer erst ab 4, Platz 3 nur mit echtem Halbfinale', async () => {
  const { initialConfig, withMode, modeOk, optionOk, thirdPlaceEffective } = await ui();
  const gko5 = withMode(5, initialConfig(5), 'gko');
  assert.equal(optionOk(5, gko5, { groups: 2 }), false);
  assert.equal(modeOk(3, initialConfig(3), 'swiss'), false);
  assert.equal(modeOk(4, initialConfig(4), 'swiss'), true);
  assert.equal(thirdPlaceEffective(3, withMode(3, initialConfig(3), 'ko')), false);
  assert.equal(thirdPlaceEffective(6, initialConfig(6)), true);
});

test('Hinweis Dreiergruppe + Bo1', async () => {
  const { initialConfig, threeGroupBo1 } = await ui();
  assert.equal(threeGroupBo1(6, { ...initialConfig(6), boPrelim: 1 }), true);
  assert.equal(threeGroupBo1(6, initialConfig(6)), false);
  assert.equal(threeGroupBo1(8, { ...initialConfig(8), boPrelim: 1 }), false);
});

test('Phase-Text: „Jeder gegen jeden, 1 von 3 fertig“ ⇒ „Vorrunde fertig“ ⇒ „Finale, 0 von 1 fertig“ ⇒ „Beendet“', async () => {
  const { phaseInfo, leadAction } = await ui();
  const tr = { mode: 'rr', cut: 2, groups: 1, advance: 0, swissRounds: null, status: 'running' };
  const { matches } = await plan(3, { ...tr, boPrelim: 1, boKo: 1, thirdPlace: false });
  const pre = matches.filter((m) => m.stage === 'group');
  play(pre[0], 'a');
  assert.equal(phaseInfo(tr, matches).text, 'Jeder gegen jeden, 1 von 3 fertig');
  assert.deepEqual(leadAction(tr, matches), { kind: 'seed', enabled: false, left: 2 });
  play(pre[1], 'a'); play(pre[2], 'b');
  assert.equal(phaseInfo(tr, matches).text, 'Vorrunde fertig');
  assert.deepEqual(leadAction(tr, matches), { kind: 'seed', enabled: true, left: 0 });
  const f = matches.find((m) => m.slot === 'F');
  Object.assign(f, { a: 'a', b: 'c' });
  assert.equal(phaseInfo(tr, matches).text, 'Finale, 0 von 1 fertig');
  assert.equal(leadAction(tr, matches), null);
  assert.equal(phaseInfo({ ...tr, status: 'done' }, matches).text, 'Beendet');
});

test('Phase gko 2 Gruppen: Fortschritt zählt alle Gruppenspiele, Freilose nicht', async () => {
  const { phaseInfo, initialConfig } = await ui();
  const cfg = initialConfig(6);
  const tr = { ...cfg, status: 'running' };
  const { matches } = await plan(6, cfg);
  play(matches[0], 'a', 2); play(matches[1], 'b', 2);
  assert.equal(phaseInfo(tr, matches).text, 'Gruppen, 2 von 6 fertig');
});

test('Leitung: Schweizer ⇒ „Runde 2 auslosen“ erst nach fertiger Runde 1; ohne K.O. ⇒ abschließen', async () => {
  const { leadAction, canSwap } = await ui();
  const cfg = { mode: 'swiss', groups: 1, advance: 0, cut: 0, swissRounds: 2, boPrelim: 1, boKo: null, thirdPlace: false };
  const tr = { ...cfg, status: 'running' };
  const { matches } = await plan(5, cfg);
  assert.equal(canSwap(tr, matches), true);
  assert.deepEqual(leadAction(tr, matches), { kind: 'swiss', round: 2, enabled: false, left: 2 });
  matches.filter((m) => m.status === 'open').forEach((m) => play(m, 'a'));
  assert.equal(canSwap(tr, matches), false);
  assert.deepEqual(leadAction(tr, matches), { kind: 'swiss', round: 2, enabled: true, left: 0 });
  matches.push({ id: 'x', slot: 'S2-1', stage: 'swiss', round: 2, group: null, a: 'a', b: 'c', status: 'done', winsA: 1, winsB: 0, winner: 'a' });
  assert.deepEqual(leadAction(tr, matches), { kind: 'finish', enabled: true, left: 0 });
});

test('„Danach offen“: höchstens 3 Paarungen, Rest „+N“; ohne offene ⇒ null', async () => {
  const { upcoming, nextOpenText } = await ui();
  const { matches } = await plan(6, { mode: 'rr', groups: 1, advance: 0, cut: 0, swissRounds: null, boPrelim: 1, boKo: null, thirdPlace: false });
  const up = upcoming(matches, ['m1']);
  assert.equal(up.list.length, 3);
  assert.equal(up.more, matches.length - 1 - 3);
  assert.match(/** @type {string} */ (nextOpenText(up, nameOf)), /^Danach offen: \S+ – \S+, \S+ – \S+, \S+ – \S+ \+11$/);
  assert.equal(nextOpenText(upcoming([], []), nameOf), null);
  assert.equal(nextOpenText(upcoming(matches.slice(0, 2), []), nameOf), `Danach offen: ${nameOf(matches[0].a)} – ${nameOf(matches[0].b)}, ${nameOf(matches[1].a)} – ${nameOf(matches[1].b)}`);
});

test('Podest: geteilter Platz 3 (ohne Spiel um Platz 3) steht auf einem Block', async () => {
  const { podium, podiumRest } = await ui();
  const places = [{ member: 'a', place: 1 }, { member: 'f', place: 2 }, { member: 'c', place: 3 }, { member: 'd', place: 3 }, { member: 'e', place: 5 }];
  assert.deepEqual(podium(places), [{ place: 1, members: ['a'] }, { place: 2, members: ['f'] }, { place: 3, members: ['c', 'd'] }]);
  assert.equal(podiumRest(places, nameOf), '2. Finn · 3. Chris · 3. Dana');
});

test('Podest aus der Engine: K.O. ohne Platz 3 ⇒ zwei Dritte', async () => {
  const { podiumOf, initialConfig } = await ui();
  const cfg = { ...initialConfig(6), thirdPlace: false };
  const { players, matches } = await plan(6, cfg);
  for (const m of matches.filter((x) => x.stage === 'group')) play(m, 'a', 2);
  const set = (slot, a, b, w) => play(Object.assign(matches.find((m) => m.slot === slot), { a, b }), w, 2);
  set('HF1', 'a', 'e', 'a'); set('HF2', 'd', 'b', 'a'); set('F', 'a', 'd', 'a'); // Sieger jeweils Seite a
  assert.deepEqual(podiumOf({ ...cfg, status: 'done' }, players, matches), [{ place: 1, members: ['a'] }, { place: 2, members: ['d'] }, { place: 3, members: ['b', 'e'] }]);
});

test('Bilanz des Siegers: „4 Matches · 4 Siege · 8–2 Partien“', async () => {
  const { recordOf, recordText } = await ui();
  const ms = [
    { a: 'a', b: 'b', status: 'done', winsA: 2, winsB: 0, winner: 'a' }, { a: 'c', b: 'a', status: 'done', winsA: 1, winsB: 2, winner: 'a' },
    { a: 'a', b: 'f', status: 'done', winsA: 2, winsB: 1, winner: 'a' }, { a: 'a', b: 'd', status: 'done', winsA: 2, winsB: 0, winner: 'a' },
    { a: 'a', b: null, status: 'bye', winsA: 2, winsB: 0, winner: 'a' }, { a: 'b', b: 'c', status: 'done', winsA: 2, winsB: 0, winner: 'b' },
  ];
  assert.equal(recordText(recordOf('a', ms)), '4 Matches · 4 Siege · 8–2 Partien');
  assert.equal(recordText(recordOf('c', ms)), '2 Matches · 0 Siege · 1–4 Partien');
});

test('Profilzeile: Singular/Plural, kein „0 aus 0“', async () => {
  const { profileLine } = await ui();
  assert.equal(profileLine({ played: 0, won: 0 }), null);
  assert.equal(profileLine(null), null);
  assert.equal(profileLine({ played: 1, won: 1 }), '1 Sieg aus 1');
  assert.equal(profileLine({ played: 5, won: 2 }), '2 Siege aus 5');
  assert.equal(profileLine({ played: 2, won: 0 }), '0 Siege aus 2');
});

test('Beschriftungen: Platzhalter-Quellen, Slots, Bo-Text', async () => {
  const { srcLabel, slotLabel, boText } = await ui();
  assert.equal(srcLabel('rank:A:1'), '1. Gruppe A');
  assert.equal(srcLabel('rank:*:2'), '2. der Tabelle');
  assert.equal(srcLabel('win:HF1'), 'Sieger HF 1');
  assert.equal(srcLabel('lose:HF2'), 'Verlierer HF 2');
  assert.equal(slotLabel({ stage: 'ko', slot: 'HF2' }), 'Halbfinale 2');
  assert.equal(slotLabel({ stage: 'ko', slot: 'P3' }), 'Spiel um Platz 3');
  assert.equal(slotLabel({ stage: 'group', group: 'B' }), 'Gruppe B');
  assert.equal(slotLabel({ stage: 'swiss', round: 2 }), 'Runde 2');
  assert.equal(boText({ boPrelim: 3, boKo: 3 }), 'Bo3');
  assert.equal(boText({ boPrelim: 1, boKo: 3 }), 'Bo1 · K.O. Bo3');
  assert.equal(boText({ boPrelim: null, boKo: 5 }), 'Bo5');
});

test('Korrektur: gültige Endstände bei Bo3 und Bo1', async () => {
  const { correctOptions } = await ui();
  assert.deepEqual(correctOptions(3), [[2, 0], [2, 1], [1, 2], [0, 2]]);
  assert.deepEqual(correctOptions(1), [[1, 0], [0, 1]]);
});

test('Tabelle: „kommt weiter“ erst nach fertiger Vorrunde', async () => {
  const { tables } = await ui();
  const cfg = { mode: 'rr', groups: 1, advance: 0, cut: 2, swissRounds: null, boPrelim: 1, boKo: 1, thirdPlace: false };
  const { players, matches } = await plan(3, cfg);
  const pre = matches.filter((m) => m.stage === 'group');
  play(pre[0], 'a');
  assert.equal(tables(cfg, players, matches)[0].adv, 0);
  play(pre[1], 'a'); play(pre[2], 'a');
  const [tab] = tables(cfg, players, matches);
  assert.equal(tab.adv, 2);
  assert.equal(tab.rows.length, 3);
});

test('Leben je Match: übersteht Neuladen, gilt nur für dieselbe Partie', async () => {
  const { readLives, writeLives, clearLives, START_LIFE } = await ui();
  const mem = new Map();
  const store = /** @type {any} */ ({ getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) });
  assert.deepEqual(readLives(store, 'm1', 0), { a: START_LIFE, b: START_LIFE });
  writeLives(store, 'm1', 1, { a: 14, b: 9 });
  assert.deepEqual(readLives(store, 'm1', 1), { a: 14, b: 9 });
  assert.deepEqual(readLives(store, 'm1', 2), { a: 20, b: 20 });
  clearLives(store, 'm1');
  assert.deepEqual(readLives(store, 'm1', 1), { a: 20, b: 20 });
  assert.deepEqual(readLives(null, 'm1', 0), { a: 20, b: 20 });
});

test('Fehlercodes der RPCs sind übersetzt (DE und EN), Unbekanntes ⇒ null', async () => {
  const { tournamentError } = await ui();
  const codes = ['not_lead', 'tournament_running_exists', 'tournament_done', 'bad_players', 'bad_config', 'bad_plan', 'already_played',
    'match_not_ready', 'match_done', 'conflict', 'prelim_open', 'bad_seeds', 'bad_round', 'bad_pairs', 'has_ko', 'not_finished',
    'bad_result', 'dependent_started', 'not_found'];
  for (const code of codes) assert.ok(tournamentError({ code }), code);
  assert.equal(tournamentError({ code: '42501' }), null);
  assert.equal(tournamentError(new Error('x')), null);
  const en = (await import('../../src/i18n/en-tournament.js')).default;
  for (const code of codes) assert.ok(en.errors[code], `EN ${code}`);
});

test('Übernahme-Fehler claim_tournament_conflict (Spec Nachtrag 1): errText übersetzt DE und EN', async () => {
  if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
  if (!globalThis.document) Object.defineProperty(globalThis, 'document', { value: { documentElement: {} }, configurable: true });
  const { errText } = await import('../../src/lib/ui.js');
  const { setLang } = await import('../../src/i18n/index.js');
  const e = { message: 'claim_tournament_conflict' };
  assert.equal(errText(e), 'Du und dieser Platzhalter habt im selben Turnier gespielt. Die Übernahme geht deshalb nicht.');
  setLang('en');
  try { assert.equal(errText(e), 'You and this placeholder played in the same tournament, so the takeover is not possible.'); } finally { setLang('de'); }
});
