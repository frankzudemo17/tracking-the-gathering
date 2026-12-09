// Spec T1 (Welle ttg-turnier): Turnier-Engine src/game/tournament.js — Spec-Tests T1–T15 plus
// Selbstprüfungen. Jeder Fall lädt das Modul selbst per import() (Gegenprobe: ohne die Datei ist
// jeder Fall einzeln rot).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = () => import('../../src/game/tournament.js');

/** Fester Zufall für Tests (mulberry32). */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fertiges Match (Engine-Form). */
function done(slot, stage, group, a, b, winsA, winsB, { round = 1, bestOf = 3 } = {}) {
  return { slot, stage, round, group, a, b, srcA: null, srcB: null, bestOf, status: 'done', winsA, winsB, winner: winsA > winsB ? a : b };
}
const open = (slot, stage, group, a, b, { round = 1, bestOf = 3 } = {}) =>
  ({ slot, stage, round, group, a, b, srcA: null, srcB: null, bestOf, status: 'open', winsA: 0, winsB: 0, winner: null });
const bye = (slot, a, { round = 1, bestOf = 3, stage = 'swiss' } = {}) =>
  ({ slot, stage, round, group: null, a, b: null, srcA: null, srcB: null, bestOf, status: 'bye', winsA: (bestOf + 1) / 2, winsB: 0, winner: a });
const lots = (...ids) => ids.map((member, i) => ({ member, lot: i + 1 }));
const bySlot = (plan) => Object.fromEntries(plan.matches.map((m) => [m.slot, m]));
const order = (rows) => rows.map((r) => r.member);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

// ---------------------------------------------------------------- Spec-Tests

test('T1 Franco-Beispiel: recommend(6) und estimate', async () => {
  const T = await load();
  const cfg = T.recommend(6);
  assert.equal(cfg.mode, 'gko');
  assert.equal(cfg.groups, 2);
  assert.equal(cfg.advance, 2);
  assert.equal(cfg.cut, 4);
  assert.equal(cfg.thirdPlace, true);
  assert.equal(cfg.boPrelim, 3);
  assert.equal(cfg.boKo, 3);
  assert.deepEqual(T.splitGroups(6, cfg.groups), [3, 3]);
  assert.deepEqual(T.estimate(6, cfg), { matches: 10, slots: 5, minutes: 250, parallel: 2 });
});

test('T2 Gruppen: splitGroups(7,2) = [4,3], splitGroups(6,2) = [3,3]', async () => {
  const T = await load();
  assert.deepEqual(T.splitGroups(7, 2), [4, 3]);
  assert.deepEqual(T.splitGroups(6, 2), [3, 3]);
});

test('T3 Ringschluss: A–B 2:0, B–C 2:1, C–A 2:1 ⇒ A (3/5), C (3/6), B (2/5), alle 3 Punkte', async () => {
  const T = await load();
  const players = [{ member: 'A', lot: 1, group: 'A' }, { member: 'B', lot: 2, group: 'A' }, { member: 'C', lot: 3, group: 'A' }];
  const matches = [done('A-01', 'group', 'A', 'A', 'B', 2, 0), done('A-02', 'group', 'A', 'B', 'C', 2, 1), done('A-03', 'group', 'A', 'C', 'A', 2, 1)];
  const rows = T.standings('A', players, matches);
  assert.deepEqual(order(rows), ['A', 'C', 'B']);
  assert.deepEqual(rows.map((r) => r.points), [3, 3, 3]);
  near(rows[0].gwp, 3 / 5); near(rows[1].gwp, 3 / 6); near(rows[2].gwp, 2 / 5);
  assert.deepEqual(rows.map((r) => r.rank), [1, 2, 3]);
});

test('T4 Direkter Vergleich: X schlug Y 2:1, Y hat bessere GWP ⇒ X vor Y', async () => {
  const T = await load();
  const players = lots('X', 'Y', 'Z', 'W').map((p) => ({ ...p, group: null }));
  const matches = [
    done('R-01', 'group', null, 'X', 'Y', 2, 1), done('R-02', 'group', null, 'X', 'Z', 2, 1), done('R-03', 'group', null, 'W', 'X', 2, 1),
    done('R-04', 'group', null, 'Y', 'Z', 2, 0), done('R-05', 'group', null, 'Y', 'W', 2, 0), done('R-06', 'group', null, 'Z', 'W', 2, 0),
  ];
  const rows = T.standings('*', players, matches);
  const x = rows.find((r) => r.member === 'X'); const y = rows.find((r) => r.member === 'Y');
  assert.equal(x.points, 6); assert.equal(y.points, 6);
  assert.ok(y.gwp > x.gwp, 'Y hat die bessere Partienquote');
  assert.deepEqual(order(rows), ['X', 'Y', 'Z', 'W']);
});

test('T5 OMW mit Untergrenze: Gegner mit 0 Siegen aus 2 Matches zählt als 1/3', async () => {
  const T = await load();
  const players = lots('P', 'O', 'Q').map((p) => ({ ...p, group: null }));
  const matches = [done('R-01', 'group', null, 'P', 'O', 2, 0), done('R-02', 'group', null, 'Q', 'O', 2, 0), open('R-03', 'group', null, 'P', 'Q')];
  const rows = T.standings('*', players, matches);
  const p = rows.find((r) => r.member === 'P'); const o = rows.find((r) => r.member === 'O');
  assert.equal(o.won, 0); assert.equal(o.played, 2);
  near(p.omw, 1 / 3);
  near(o.omw, 1);
});

test('T6 Los: alles gleich, Lose 4 und 2 ⇒ Los 2 vorn', async () => {
  const T = await load();
  const players = lots('L1', 'L2', 'L3', 'L4').map((p) => ({ ...p, group: null }));
  const matches = [done('R-01', 'group', null, 'L4', 'L1', 2, 0), done('R-02', 'group', null, 'L2', 'L3', 2, 0)];
  const rows = T.standings('*', players, matches);
  const top = rows.slice(0, 2);
  assert.deepEqual(top.map((r) => [r.points, r.gwp, r.omw]), [[3, 1, 1 / 3], [3, 1, 1 / 3]].map(([a, b, c]) => [a, b, c]));
  assert.deepEqual(order(top), ['L2', 'L4']);
});

test('T7 Freilos: Schweizer n=5, Runde 1 ⇒ Los 5 Freilos, 3 Punkte, (2,0) Partien bei Bo3, nicht in GWP/OMW', async () => {
  const T = await load();
  const cfg = { mode: 'swiss', groups: 1, advance: 0, cut: 2, swissRounds: 3, boPrelim: 3, boKo: 3, thirdPlace: false };
  const plan = T.buildPlan(lots('a', 'b', 'c', 'd', 'e'), cfg);
  const r1 = plan.matches.filter((m) => m.stage === 'swiss');
  const free = r1.filter((m) => m.status === 'bye');
  assert.equal(free.length, 1);
  assert.equal(free[0].a, 'e');
  assert.equal(free[0].b, null);
  assert.equal(free[0].winner, 'e');
  assert.deepEqual([free[0].winsA, free[0].winsB], [2, 0]);
  assert.deepEqual(r1.filter((m) => m.status === 'open').map((m) => [m.slot, m.a, m.b]), [['S1-1', 'a', 'b'], ['S1-2', 'c', 'd']]);
  assert.equal(free[0].slot, 'S1-3');
  // Runde 1 gespielt: Freilos-Spieler e
  const ms = [done('S1-1', 'swiss', null, 'a', 'b', 2, 0), done('S1-2', 'swiss', null, 'c', 'd', 2, 1), free[0]];
  const e = T.standings('*', plan.players, ms).find((r) => r.member === 'e');
  assert.equal(e.points, 3); assert.equal(e.won, 1); assert.equal(e.played, 1);
  assert.deepEqual([e.gamesWon, e.gamesLost], [2, 0]);
  assert.equal(e.gwp, 0, 'Freilos-Partien zählen nicht in GWP');
  assert.equal(e.omw, 0, 'Freilos ist kein Gegner');
  // Runde 2: a schlägt e. In a's OMW zählt e mit 0 Siegen aus 1 echten Match (Untergrenze 1/3), nicht 1/2.
  const ms2 = [...ms, done('S2-1', 'swiss', null, 'a', 'e', 2, 0, { round: 2 })];
  const a = T.standings('*', plan.players, ms2).find((r) => r.member === 'a');
  near(a.omw, (1 / 3 + 1 / 3) / 2);
});

test('T8 Kreuzweise: n=6 gko, HF1 = rank:A:1/rank:B:2, HF2 = rank:B:1/rank:A:2', async () => {
  const T = await load();
  const plan = T.buildPlan(lots('p1', 'p2', 'p3', 'p4', 'p5', 'p6'), T.recommend(6));
  const s = bySlot(plan);
  assert.deepEqual([s.HF1.srcA, s.HF1.srcB], ['rank:A:1', 'rank:B:2']);
  assert.deepEqual([s.HF2.srcA, s.HF2.srcB], ['rank:B:1', 'rank:A:2']);
  assert.deepEqual([s.F.srcA, s.F.srcB], ['win:HF1', 'win:HF2']);
  assert.deepEqual([s.P3.srcA, s.P3.srcB], ['lose:HF1', 'lose:HF2']);
  assert.equal(s.F.round, s.P3.round);
  assert.equal(s.HF1.round, 1); assert.equal(s.F.round, 2);
  assert.deepEqual(plan.players.map((p) => p.group), ['A', 'A', 'A', 'B', 'B', 'B']);
  const groupSlots = plan.matches.filter((m) => m.stage === 'group').map((m) => m.slot);
  assert.deepEqual(groupSlots, ['A-01', 'A-02', 'A-03', 'B-01', 'B-02', 'B-03']);
});

test('T9 Nur K.O. n=5: VF2 echt (4–5), VF1/VF3/VF4 Freilose; HF1.a = Los 1, HF2 = Los 2 gegen Los 3', async () => {
  const T = await load();
  const cfg = { mode: 'ko', groups: 1, advance: 0, cut: 8, swissRounds: null, boPrelim: null, boKo: 3, thirdPlace: true };
  assert.deepEqual(T.validateConfig(5, cfg), []);
  const plan = T.buildPlan(lots('l1', 'l2', 'l3', 'l4', 'l5'), cfg);
  const s = bySlot(plan);
  assert.deepEqual([s.VF2.status, s.VF2.a, s.VF2.b], ['open', 'l4', 'l5']);
  for (const [slot, w] of [['VF1', 'l1'], ['VF3', 'l2'], ['VF4', 'l3']]) {
    assert.deepEqual([s[slot].status, s[slot].a, s[slot].b, s[slot].winner, s[slot].winsA], ['bye', w, null, w, 2], slot);
  }
  assert.deepEqual([s.HF1.a, s.HF1.b, s.HF1.srcA, s.HF1.srcB], ['l1', null, 'win:VF1', 'win:VF2']);
  assert.deepEqual([s.HF2.a, s.HF2.b], ['l2', 'l3']);
  assert.deepEqual([s.F.a, s.F.b, s.P3.a, s.P3.b], [null, null, null, null]);
  assert.deepEqual([s.VF1.round, s.HF1.round, s.F.round, s.P3.round], [1, 2, 3, 3]);
  assert.equal(T.estimate(5, cfg).matches, plan.matches.filter((m) => m.status !== 'bye').length);
});

test('T10 Nur K.O. n=3: HF1 Freilos (Los 1), HF2 = 2–3, F.a = Los 1, kein P3', async () => {
  const T = await load();
  const cfg = { mode: 'ko', groups: 1, advance: 0, cut: 4, swissRounds: null, boPrelim: null, boKo: 3, thirdPlace: false };
  assert.deepEqual(T.validateConfig(3, cfg), []);
  assert.ok(T.validateConfig(3, { ...cfg, thirdPlace: true }).includes('third_place'));
  const plan = T.buildPlan(lots('l1', 'l2', 'l3'), cfg);
  const s = bySlot(plan);
  assert.deepEqual([s.HF1.status, s.HF1.a, s.HF1.winner], ['bye', 'l1', 'l1']);
  assert.deepEqual([s.HF2.status, s.HF2.a, s.HF2.b], ['open', 'l2', 'l3']);
  assert.deepEqual([s.F.a, s.F.b, s.F.srcA, s.F.srcB], ['l1', null, 'win:HF1', 'win:HF2']);
  assert.equal(s.P3, undefined);
  assert.deepEqual(Object.keys(s).sort(), ['F', 'HF1', 'HF2']);
});

test('T11 Schweizer ohne Wiederholung: n=4, A–B 2:0, C–D 2:0 ⇒ Runde 2 [[A, C], [B, D]]', async () => {
  const T = await load();
  const players = lots('A', 'B', 'C', 'D').map((p) => ({ ...p, group: null }));
  const r1 = [done('S1-1', 'swiss', null, 'A', 'B', 2, 0), done('S1-2', 'swiss', null, 'C', 'D', 2, 0)];
  assert.deepEqual(T.swissPairings(players, r1, 2), [['A', 'C'], ['B', 'D']]);
});

test('T12 Platzierung: 6er-Turnier fertig mit P3 ⇒ 1–4 aus K.O., 5–6 die Gruppendritten nach Tabelle', async () => {
  const T = await load();
  const cfg = T.recommend(6);
  const plan = T.buildPlan(lots('a1', 'a2', 'a3', 'b1', 'b2', 'b3'), cfg);
  // Gruppe A: a1 > a2 > a3 (a3 holt eine Partie); Gruppe B: b1 > b2 > b3 (b3 ohne Partie)
  const res = { 'a1|a2': [2, 0], 'a1|a3': [2, 1], 'a2|a3': [2, 1], 'b1|b2': [2, 0], 'b1|b3': [2, 0], 'b2|b3': [2, 0] };
  const ms = plan.matches.filter((m) => m.stage === 'group').map((m) => {
    const k = [m.a, m.b].sort().join('|'); const [w, l] = res[k];
    const aFirst = [m.a, m.b].sort()[0] === m.a;
    return { ...m, status: 'done', winsA: aFirst ? w : l, winsB: aFirst ? l : w, winner: aFirst ? m.a : m.b };
  });
  const seeds = T.koSeeds(cfg, plan.players, [...ms, ...plan.matches.filter((m) => m.stage === 'ko')]);
  assert.deepEqual(seeds, { 'rank:A:1': 'a1', 'rank:B:2': 'b2', 'rank:B:1': 'b1', 'rank:A:2': 'a2' });
  // HF1 a1–b2: b2 gewinnt; HF2 b1–a2: b1 gewinnt; F b2–b1: b1; P3 a1–a2: a2
  const ko = [
    { ...done('HF1', 'ko', null, 'a1', 'b2', 1, 2), srcA: 'rank:A:1', srcB: 'rank:B:2' },
    { ...done('HF2', 'ko', null, 'b1', 'a2', 2, 0), srcA: 'rank:B:1', srcB: 'rank:A:2' },
    { ...done('F', 'ko', null, 'b2', 'b1', 0, 2, { round: 2 }), srcA: 'win:HF1', srcB: 'win:HF2' },
    { ...done('P3', 'ko', null, 'a1', 'a2', 1, 2, { round: 2 }), srcA: 'lose:HF1', srcB: 'lose:HF2' },
  ];
  const all = [...ms, ...ko];
  const pl = T.placements(cfg, plan.players, all);
  assert.deepEqual(pl, [
    { member: 'b1', place: 1 }, { member: 'b2', place: 2 }, { member: 'a2', place: 3 }, { member: 'a1', place: 4 },
    { member: 'a3', place: 5 }, { member: 'b3', place: 6 },
  ]);
  assert.equal(T.champion(cfg, plan.players, all), 'b1');
  assert.equal(T.champion(cfg, plan.players, all.map((m) => (m.slot === 'F' ? { ...m, status: 'running', winner: null } : m))), null);
});

test('T13 validateConfig: gko groups 2 bei n=5; rr cut 4 bei n=4; swiss bei n=3 ⇒ je ein Fehlercode', async () => {
  const T = await load();
  assert.deepEqual(T.validateConfig(5, { mode: 'gko', groups: 2, advance: 2, cut: 4, swissRounds: null, boPrelim: 3, boKo: 3, thirdPlace: false }), ['groups']);
  assert.deepEqual(T.validateConfig(4, { mode: 'rr', groups: 1, advance: 0, cut: 4, swissRounds: null, boPrelim: 3, boKo: 3, thirdPlace: false }), ['cut']);
  assert.deepEqual(T.validateConfig(3, { mode: 'swiss', groups: 1, advance: 0, cut: 2, swissRounds: 2, boPrelim: 3, boKo: 3, thirdPlace: false }), ['mode']);
});

test('T14 Bo: winsNeeded(1/3/5/7) = 1/2/3/4', async () => {
  const T = await load();
  assert.deepEqual([1, 3, 5, 7].map(T.winsNeeded), [1, 2, 3, 4]);
});

test('T15 Schweizer Höchstrunden ceil(log2 n): swissPairings liefert nie null; swissRounds 4 bei n = 6 ist ungültig', async () => {
  const T = await load();
  const sw = (r) => ({ mode: 'swiss', groups: 1, advance: 0, cut: 0, swissRounds: r, boPrelim: 3, boKo: null, thirdPlace: false });
  const MAX = { 4: 2, 5: 3, 6: 3, 7: 3, 8: 3 }; // ceil(log2 n), von Hand (Spec Nachtrag 1)
  assert.deepEqual(T.validateConfig(6, sw(4)), ['swiss_rounds']);
  const rand = prng(20261209);
  for (let n = 4; n <= 8; n++) {
    assert.equal(T.swissMaxRounds(n), MAX[n], `n=${n}`);
    assert.deepEqual(T.validateConfig(n, sw(MAX[n])), [], `n=${n} Höchstzahl gültig`);
    assert.deepEqual(T.validateConfig(n, sw(MAX[n] + 1)), ['swiss_rounds'], `n=${n} eine Runde mehr ungültig`);
    const ids = Array.from({ length: n }, (_, i) => `m${i + 1}`);
    for (let rounds = 2; rounds <= MAX[n]; rounds++) {
      for (let run = 0; run < 300; run++) {
        const plan = T.buildPlan(T.drawLots(ids, rand), sw(rounds));
        const ms = plan.matches.map((m) => ({ ...m }));
        // zufällige, aber feste Ergebnisse (Bo3: 2:0 oder 2:1, Sieger zufällig)
        const play = () => {
          for (const m of ms) {
            if (m.status !== 'open') continue;
            const aWins = rand() < 0.5; const other = rand() < 0.5 ? 1 : 0;
            Object.assign(m, { status: 'done', winsA: aWins ? 2 : other, winsB: aWins ? other : 2, winner: aWins ? m.a : m.b });
          }
        };
        play();
        for (let r = 2; r <= rounds; r++) {
          const pairs = T.swissPairings(plan.players, ms, r);
          assert.ok(pairs, `n=${n} Runden=${rounds} Lauf=${run} Runde=${r}: keine Paarung`);
          assert.deepEqual(pairs.flat().filter((x) => x != null).sort(), [...ids].sort(), 'jeder genau einmal');
          const seen = new Set(ms.filter((m) => m.b != null).map((m) => [m.a, m.b].sort().join('|')));
          const hadBye = new Set(ms.filter((m) => m.status === 'bye').map((m) => m.a));
          assert.equal(pairs.filter(([, y]) => y == null).length, n % 2, 'Freilos nur bei ungeradem n');
          pairs.forEach(([x, y], i) => {
            if (y == null) {
              assert.ok(!hadBye.has(x), 'Freilos nie doppelt');
              ms.push({ slot: `S${r}-${i + 1}`, stage: 'swiss', round: r, group: null, a: x, b: null, srcA: null, srcB: null, bestOf: 3, status: 'bye', winsA: 2, winsB: 0, winner: x });
            } else {
              assert.ok(!seen.has([x, y].sort().join('|')), 'kein Paar zweimal');
              ms.push({ slot: `S${r}-${i + 1}`, stage: 'swiss', round: r, group: null, a: x, b: y, srcA: null, srcB: null, bestOf: 3, status: 'open', winsA: 0, winsB: 0, winner: null });
            }
          });
          play();
        }
      }
    }
  }
});

// ---------------------------------------------------------------- Selbstprüfungen

test('Konstanten des Vertrags', async () => {
  const T = await load();
  assert.equal(T.T_MIN, 3); assert.equal(T.T_MAX, 8);
  assert.deepEqual(T.BEST_OF, [1, 3, 5, 7]);
  assert.deepEqual(T.FORMATS, ['draft', 'sealed', 'standard', 'anderes']);
  assert.deepEqual(T.MODES, ['gko', 'rr', 'swiss', 'ko']);
  assert.equal(T.WIN_POINTS, 3); assert.equal(T.MIN_PER_GAME, 20);
  assert.deepEqual(T.AVG_GAMES, { 1: 1, 3: 2.5, 5: 4, 7: 5.5 });
});

test('recommend(n) ist für n = 3..8 gültig (thirdPlace nur mit echtem Halbfinale)', async () => {
  const T = await load();
  for (let n = 3; n <= 8; n++) assert.deepEqual(T.validateConfig(n, T.recommend(n)), [], `n=${n}`);
  assert.deepEqual(T.recommend(4), { mode: 'rr', groups: 1, advance: 0, cut: 2, swissRounds: null, boPrelim: 3, boKo: 3, thirdPlace: false });
  assert.deepEqual(T.recommend(5), { mode: 'swiss', groups: 1, advance: 0, cut: 2, swissRounds: 3, boPrelim: 3, boKo: 3, thirdPlace: false });
});

test('validateConfig: Grenzen (swissRounds bis ceil(log2 n), advance 4 bei n = 5, ko n = 8 ohne Freilos, boKo null ⇔ cut 0)', async () => {
  const T = await load();
  const sw = (n, r, cut = 0) => ({ mode: 'swiss', groups: 1, advance: 0, cut, swissRounds: r, boPrelim: 3, boKo: cut ? 3 : null, thirdPlace: false });
  assert.deepEqual(T.validateConfig(4, sw(4, 2)), []);
  assert.deepEqual(T.validateConfig(4, sw(4, 3)), ['swiss_rounds']);
  assert.deepEqual(T.validateConfig(8, sw(8, 3)), []);
  assert.deepEqual(T.validateConfig(8, sw(8, 4)), ['swiss_rounds']);
  assert.deepEqual(T.validateConfig(5, sw(5, 1)), ['swiss_rounds']);
  const g1 = (n, adv) => ({ mode: 'gko', groups: 1, advance: adv, cut: adv, swissRounds: null, boPrelim: 3, boKo: 3, thirdPlace: false });
  assert.deepEqual(T.validateConfig(5, g1(5, 4)), []);
  assert.deepEqual(T.validateConfig(4, g1(4, 4)), ['advance']);
  assert.deepEqual(T.validateConfig(6, { ...g1(6, 2), cut: 4 }), ['cut']);
  const ko8 = { mode: 'ko', groups: 1, advance: 0, cut: 8, swissRounds: null, boPrelim: null, boKo: 3, thirdPlace: true };
  assert.deepEqual(T.validateConfig(8, ko8), []);
  assert.ok(T.buildPlan(lots(1, 2, 3, 4, 5, 6, 7, 8), ko8).matches.every((m) => m.status === 'open'));
  assert.deepEqual(T.validateConfig(4, ko8), ['cut']);
  assert.deepEqual(T.validateConfig(8, { ...ko8, boPrelim: 3 }), ['bo_prelim']);
  assert.deepEqual(T.validateConfig(6, { mode: 'rr', groups: 1, advance: 0, cut: 0, swissRounds: null, boPrelim: 3, boKo: 3, thirdPlace: false }), ['bo_ko']);
  assert.deepEqual(T.validateConfig(6, { mode: 'rr', groups: 1, advance: 0, cut: 2, swissRounds: null, boPrelim: 3, boKo: null, thirdPlace: false }), ['bo_ko']);
  assert.deepEqual(T.validateConfig(6, { mode: 'rr', groups: 1, advance: 0, cut: 2, swissRounds: null, boPrelim: 3, boKo: 3, thirdPlace: true }), ['third_place']);
  assert.deepEqual(T.validateConfig(9, T.recommend(8)), ['players']);
});

/** Alle gültigen Configs für n (Bo fest 3) — dieselbe Liste nutzt der DB-Test (Krit. 2). */
async function allConfigs(T, n) {
  const out = [];
  const tp = [false, true];
  for (const groups of [1, 2]) for (const advance of [1, 2, 4]) for (const thirdPlace of tp) {
    out.push({ mode: 'gko', groups, advance, cut: groups * advance, swissRounds: null, boPrelim: 3, boKo: 3, thirdPlace });
  }
  for (const cut of [0, 2, 4]) for (const thirdPlace of tp) out.push({ mode: 'rr', groups: 1, advance: 0, cut, swissRounds: null, boPrelim: 3, boKo: cut ? 3 : null, thirdPlace });
  for (const r of [2, 3, 4, 5]) for (const cut of [0, 2, 4]) for (const thirdPlace of tp) {
    out.push({ mode: 'swiss', groups: 1, advance: 0, cut, swissRounds: r, boPrelim: 3, boKo: cut ? 3 : null, thirdPlace });
  }
  for (const thirdPlace of tp) out.push({ mode: 'ko', groups: 1, advance: 0, cut: n <= 4 ? 4 : 8, swissRounds: null, boPrelim: null, boKo: 3, thirdPlace });
  return out.filter((c) => T.validateConfig(n, c).length === 0);
}

test('buildPlan für jede gültige Config n = 3..8: Struktur, Matchzahl = estimate (Schweizer: nur Runde 1 im Plan)', async () => {
  const T = await load();
  let count = 0;
  for (let n = 3; n <= 8; n++) {
    const ids = Array.from({ length: n }, (_, i) => `m${i + 1}`);
    for (const cfg of await allConfigs(T, n)) {
      count++;
      const plan = T.buildPlan(lots(...ids), cfg);
      const est = T.estimate(n, cfg);
      const real = plan.matches.filter((m) => m.status !== 'bye');
      const slots = plan.matches.map((m) => m.slot);
      assert.equal(new Set(slots).size, slots.length, 'Slots eindeutig');
      if (cfg.mode === 'swiss') {
        const ko = real.filter((m) => m.stage === 'ko').length;
        assert.equal(real.filter((m) => m.stage === 'swiss').length, Math.floor(n / 2));
        assert.equal(est.matches, cfg.swissRounds * Math.floor(n / 2) + ko, `${n} ${JSON.stringify(cfg)}`);
      } else {
        assert.equal(real.length, est.matches, `${n} ${JSON.stringify(cfg)}`);
      }
      // Gruppen: jedes Paar einer Gruppe genau einmal
      for (const g of cfg.mode === 'gko' || cfg.mode === 'rr' ? [...new Set(plan.players.map((p) => p.group))] : []) {
        const k = plan.players.filter((p) => p.group === g).length;
        const gm = plan.matches.filter((m) => m.stage === 'group' && m.group === g);
        assert.equal(gm.length, (k * (k - 1)) / 2);
        assert.equal(new Set(gm.map((m) => [m.a, m.b].sort().join('|'))).size, gm.length);
      }
      for (const m of plan.matches) {
        assert.equal(m.bestOf, m.stage === 'ko' ? cfg.boKo : cfg.boPrelim);
        if (m.status === 'bye') assert.deepEqual([m.b, m.winner, m.winsA, m.winsB], [null, m.a, T.winsNeeded(m.bestOf), 0]);
        else assert.deepEqual([m.status, m.winsA, m.winsB, m.winner], ['open', 0, 0, null]);
      }
      const hasP3 = plan.matches.some((m) => m.slot === 'P3');
      assert.equal(hasP3, cfg.thirdPlace);
    }
  }
  // von Hand gezählt: gko 23 + rr 20 + swiss 34 + ko 11 (Schweizer Runden 2..ceil(log2 n))
  assert.equal(count, 88);
});

test('drawLots: Lose 1..n, alle Mitglieder genau einmal, fest bei gleichem Zufall', async () => {
  const T = await load();
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const r1 = T.drawLots(ids, prng(7));
  assert.deepEqual(r1.map((x) => x.lot), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(r1.map((x) => x.member).sort(), ids);
  assert.deepEqual(T.drawLots(ids, prng(7)), r1);
  assert.notDeepEqual(T.drawLots(ids, prng(8)).map((x) => x.member), r1.map((x) => x.member));
});

test('Gruppenspiele n=7: Gruppe A = Lose 1–4, Kreismethode (3 Runden A, 3 Runden B)', async () => {
  const T = await load();
  const cfg = { mode: 'gko', groups: 2, advance: 2, cut: 4, swissRounds: null, boPrelim: 1, boKo: 3, thirdPlace: true };
  const plan = T.buildPlan(lots('p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'), cfg);
  assert.deepEqual(plan.players.map((p) => p.group), ['A', 'A', 'A', 'A', 'B', 'B', 'B']);
  const a = plan.matches.filter((m) => m.group === 'A');
  assert.deepEqual([...new Set(a.map((m) => m.round))], [1, 2, 3]);
  for (const r of [1, 2, 3]) assert.equal(new Set(a.filter((m) => m.round === r).flatMap((m) => [m.a, m.b])).size, 4, 'jeder spielt einmal je Runde');
  assert.deepEqual(T.estimate(7, cfg), { matches: 6 + 3 + 4, slots: 3 + 2, minutes: 3 * 20 + 2 * 50, parallel: 3 });
});

test('swissPairings: Freilos an den Tiefsten ohne Freilos; Sackgasse ⇒ null', async () => {
  const T = await load();
  const p5 = lots('a', 'b', 'c', 'd', 'e').map((p) => ({ ...p, group: null }));
  const r1 = [done('S1-1', 'swiss', null, 'a', 'b', 2, 0), done('S1-2', 'swiss', null, 'c', 'd', 2, 0), bye('S1-3', 'e')];
  const pr = T.swissPairings(p5, r1, 2);
  assert.equal(pr.length, 3);
  assert.deepEqual(pr[2][1], null);
  assert.notEqual(pr[2][0], 'e', 'e hatte schon ein Freilos');
  assert.equal(pr[2][0], 'd', 'Tiefster ohne Freilos');
  const seen = new Set(r1.filter((m) => m.b).map((m) => [m.a, m.b].sort().join('|')));
  for (const [x, y] of pr) if (y) assert.ok(!seen.has([x, y].sort().join('|')));
  // n=6, drei Runden über Kreuz zwischen {1,2,3} und {4,5,6} ⇒ Runde 4 ohne Wiederholung unmöglich
  const p6 = lots('1', '2', '3', '4', '5', '6').map((p) => ({ ...p, group: null }));
  const cross = [];
  const ys = ['4', '5', '6'];
  for (let r = 0; r < 3; r++) for (let i = 0; i < 3; i++) cross.push(done(`S${r + 1}-${i + 1}`, 'swiss', null, String(i + 1), ys[(i + r) % 3], 2, 0, { round: r + 1 }));
  assert.equal(T.swissPairings(p6, cross, 4), null);
});

test('standings: laufende/offene Matches zählen nicht; Gruppen-Scope nur eigene Spieler', async () => {
  const T = await load();
  const players = [{ member: 'a', lot: 1, group: 'A' }, { member: 'b', lot: 2, group: 'A' }, { member: 'c', lot: 3, group: 'B' }, { member: 'd', lot: 4, group: 'B' }];
  const ms = [done('A-01', 'group', 'A', 'a', 'b', 0, 2), { ...open('B-01', 'group', 'B', 'c', 'd'), status: 'running', winsA: 1 }];
  const ra = T.standings('A', players, ms);
  assert.deepEqual(order(ra), ['b', 'a']);
  const rb = T.standings('B', players, ms);
  assert.deepEqual(rb.map((r) => [r.member, r.played, r.gamesWon, r.gwp]), [['c', 0, 0, 0], ['d', 0, 0, 0]]);
});

test('openFor: offene Matches in Spielreihenfolge, ohne solche mit laufendem Beteiligten', async () => {
  const T = await load();
  const ms = [
    open('R-03', 'group', null, 'a', 'd', { round: 2 }), open('R-01', 'group', null, 'a', 'b'),
    { ...open('R-02', 'group', null, 'c', 'e'), status: 'running' }, open('R-04', 'group', null, 'a', 'c', { round: 3 }),
    done('R-05', 'group', null, 'a', 'e', 2, 0), { ...open('F', 'ko', null, 'a', null), srcB: 'win:HF2' },
  ];
  assert.deepEqual(T.openFor(ms, 'a').map((m) => m.slot), ['R-01', 'R-03']);
  assert.deepEqual(T.openFor(ms, 'c').map((m) => m.slot), []);
});

test('placements: ohne K.O. Tabellenreihenfolge; ohne P3 teilen sich die HF-Verlierer Platz 3; champion ohne K.O.', async () => {
  const T = await load();
  const rr = { mode: 'rr', groups: 1, advance: 0, cut: 0, swissRounds: null, boPrelim: 1, boKo: null, thirdPlace: false };
  const players = lots('a', 'b', 'c').map((p) => ({ ...p, group: null }));
  const ms = [done('R-01', 'group', null, 'a', 'b', 0, 1, { bestOf: 1 }), done('R-02', 'group', null, 'b', 'c', 1, 0, { bestOf: 1 }), done('R-03', 'group', null, 'c', 'a', 0, 1, { bestOf: 1 })];
  assert.deepEqual(T.placements(rr, players, ms), [{ member: 'b', place: 1 }, { member: 'a', place: 2 }, { member: 'c', place: 3 }]);
  assert.equal(T.champion(rr, players, ms), 'b');
  assert.equal(T.champion(rr, players, [...ms.slice(0, 2), open('R-03', 'group', null, 'c', 'a', { bestOf: 1 })]), null);
  const ko = { mode: 'ko', groups: 1, advance: 0, cut: 8, swissRounds: null, boPrelim: null, boKo: 1, thirdPlace: false };
  const p8 = lots('1', '2', '3', '4', '5', '6', '7', '8');
  const d = (slot, a, b, aWins, round) => done(slot, 'ko', null, a, b, aWins ? 1 : 0, aWins ? 0 : 1, { bestOf: 1, round });
  const all = [d('VF1', '1', '8', 1, 1), d('VF2', '4', '5', 1, 1), d('VF3', '2', '7', 1, 1), d('VF4', '3', '6', 1, 1),
    d('HF1', '1', '4', 1, 2), d('HF2', '2', '3', 0, 2), d('F', '1', '3', 0, 3)];
  assert.deepEqual(T.placements(ko, p8, all), [
    { member: '3', place: 1 }, { member: '1', place: 2 }, { member: '2', place: 3 }, { member: '4', place: 3 },
    { member: '5', place: 5 }, { member: '6', place: 5 }, { member: '7', place: 5 }, { member: '8', place: 5 },
  ]);
});
