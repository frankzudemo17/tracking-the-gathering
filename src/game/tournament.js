// Turnier-Engine (Spec T1, Welle ttg-turnier): Turniermodus 1 gegen 1 für Draft-Abende.
// Rein (Lint L3): kein DOM, keine Uhr, Zufall nur injiziert über ./rng.js.
//
// Formen (Engine-Form, camelCase — der Datenzugriff src/lib/tournament-store.js übersetzt die
// DB-Zeilen in genau diese Form):
//   Config  { mode, groups, advance, cut, swissRounds, boPrelim, boKo, thirdPlace }
//   Spieler { member, lot, group }            group 'A' | 'B' | null
//   Match   { slot, stage, round, group, a, b, srcA, srcB, bestOf, status, winsA, winsB, winner }
//   `t` (koSeeds, placements, champion) ist eine Config (darf weitere Felder tragen).
//
// Wertung (Entscheid 8): Punkte (Sieg 3) → direkter Vergleich (nur genau zwei Punktgleiche mit
// entschiedenem gemeinsamem Match) → GWP → OMW (Gegner-Quote unten 1/3, MTR Appendix C) → Los.
// Freilos (Entscheid 12): zählt als gewonnenes Match mit (Siege, 0) Partien, geht aber weder in
// GWP noch in OMW ein — weder beim Freilos-Spieler noch in der Match-Quote, mit der er als Gegner
// in die OMW anderer eingeht.
import { randInt } from './rng.js';

export const T_MIN = 3;
export const T_MAX = 8;
export const BEST_OF = [1, 3, 5, 7];
export const FORMATS = ['draft', 'sealed', 'standard', 'anderes'];
export const MODES = ['gko', 'rr', 'swiss', 'ko'];
export const WIN_POINTS = 3;
export const MIN_PER_GAME = 20;
export const AVG_GAMES = { 1: 1, 3: 2.5, 5: 4, 7: 5.5 };

const EPS = 1e-9;
const OMW_FLOOR = 1 / 3;
const PRELIM = new Set(['group', 'swiss']);
const FINISHED = new Set(['done', 'bye']);

/** Benötigte Siege bei Best of `bo`. */
export const winsNeeded = (bo) => (bo + 1) / 2;

/** Empfohlene Config je Spielerzahl (Konzept-Planer `recommend`). */
export function recommend(n) {
  const base = { groups: 1, advance: 0, swissRounds: null, boPrelim: 3, boKo: 3, thirdPlace: false };
  if (n <= 4) return { mode: 'rr', ...base, cut: 2 };
  if (n === 5) return { mode: 'swiss', ...base, cut: 2, swissRounds: 3 };
  return { mode: 'gko', ...base, groups: 2, advance: 2, cut: 4, thirdPlace: true };
}

/**
 * Höchstzahl Schweizer Runden: ceil(log2 n) (n = 4 ⇒ 2, n = 5..8 ⇒ 3). Mit mehr Runden kann eine
 * Runde ohne Wiederholungspaar unmöglich werden (n = 6 nach drei Runden: zwei Dreiecke bleiben).
 * Dieselbe Grenze prüft der Server (_tournament_config_ok).
 */
export function swissMaxRounds(n) {
  let r = 0;
  while (2 ** r < n) r++;
  return r;
}

/** Entsteht ein Halbfinale mit zwei echten Matches? (Voraussetzung für das Spiel um Platz 3) */
function realSemis(n, cfg) {
  if (cfg.cut === 8) return true;
  if (cfg.cut !== 4) return false;
  return cfg.mode !== 'ko' || n === 4;
}

/**
 * Fehlercodes einer Config für n Teilnehmer (leer = gültig). Codes: players, mode, groups, advance,
 * cut, swiss_rounds, bo_prelim, bo_ko, third_place. Fehlende Felder gelten als DB-Vorgabe
 * (groups 1, advance 0, cut 0, sonst null/false). Außerhalb von gko gilt groups 1 / advance 0,
 * außerhalb von swiss swissRounds null.
 */
export function validateConfig(n, cfg) {
  const e = [];
  const add = (c) => { if (!e.includes(c)) e.push(c); };
  if (!Number.isInteger(n) || n < T_MIN || n > T_MAX) add('players');
  const c = cfg || {};
  if (!MODES.includes(c.mode)) { add('mode'); return e; }
  const groups = c.groups ?? 1;
  const advance = c.advance ?? 0;
  const cut = c.cut ?? 0;
  const sr = c.swissRounds ?? null;
  const boPrelim = c.boPrelim ?? null;
  const boKo = c.boKo ?? null;
  const third = c.thirdPlace ?? false;

  if (c.mode === 'gko') {
    if (groups !== 1 && groups !== 2) add('groups');
    else if (groups === 2 && n < 6) add('groups');
    if (groups === 2 && advance !== 1 && advance !== 2) add('advance');
    if (groups === 1 && advance !== 2 && advance !== 4) add('advance');
    if (groups === 1 && advance === 4 && n < 5) add('advance');
    if (cut !== groups * advance) add('cut');
  } else {
    if (groups !== 1) add('groups');
    if (advance !== 0) add('advance');
  }
  if (c.mode === 'rr' || c.mode === 'swiss') {
    if (cut !== 0 && cut !== 2 && cut !== 4) add('cut');
    else if (cut === 4 && n < 5) add('cut');
  }
  if (c.mode === 'swiss') {
    if (n < 4) add('mode');
    if (!Number.isInteger(sr) || sr < 2 || sr > swissMaxRounds(n)) add('swiss_rounds');
  } else if (sr !== null) add('swiss_rounds');
  if (c.mode === 'ko') {
    if (cut !== (n <= 4 ? 4 : 8)) add('cut');
    if (boPrelim !== null) add('bo_prelim');
  } else if (!BEST_OF.includes(boPrelim)) add('bo_prelim');
  if (cut === 0) { if (boKo !== null) add('bo_ko'); } else if (!BEST_OF.includes(boKo)) add('bo_ko');
  if (typeof third !== 'boolean') add('third_place');
  else if (third && !realSemis(n, { mode: c.mode, cut })) add('third_place');
  return e;
}

/** Gruppengrößen, größte zuerst (7/2 ⇒ [4,3]). */
export function splitGroups(n, g) {
  const out = [];
  let rest = n;
  for (let i = 0; i < g; i++) { const sz = Math.ceil(rest / (g - i)); out.push(sz); rest -= sz; }
  return out;
}

/** Losreihenfolge per Fisher-Yates: [{ member, lot }] mit lot 1..n. */
export function drawLots(memberIds, rand) {
  const arr = [...memberIds];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(i + 1, rand);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.map((member, i) => ({ member, lot: i + 1 }));
}

/** Kreismethode: [{ round, a, b }] für Spieler in Losreihenfolge. */
function circle(members) {
  const arr = members.length % 2 ? [...members, null] : [...members];
  const m = arr.length;
  const out = [];
  let cur = arr;
  for (let r = 1; r < m; r++) {
    for (let i = 0; i < m / 2; i++) {
      const a = cur[i]; const b = cur[m - 1 - i];
      if (a !== null && b !== null) out.push({ round: r, a, b });
    }
    cur = [cur[0], cur[m - 1], ...cur.slice(1, m - 1)];
  }
  return out;
}

const pad2 = (i) => String(i).padStart(2, '0');

function mkMatch(slot, stage, round, group, a, b, bestOf, { srcA = null, srcB = null } = {}) {
  return { slot, stage, round, group, a, b, srcA, srcB, bestOf, status: 'open', winsA: 0, winsB: 0, winner: null };
}
function mkBye(slot, stage, round, a, bestOf) {
  return { slot, stage, round, group: null, a, b: null, srcA: null, srcB: null, bestOf, status: 'bye', winsA: winsNeeded(bestOf), winsB: 0, winner: a };
}

/** K.O.-Gerüst. byLot: Los ⇒ Mitglied (nur bei mode 'ko'). */
function koMatches(n, cfg, byLot) {
  const bo = cfg.boKo;
  const out = [];
  const third = (round) => {
    out.push(mkMatch('F', 'ko', round, null, null, null, bo, { srcA: 'win:HF1', srcB: 'win:HF2' }));
    if (cfg.thirdPlace) out.push(mkMatch('P3', 'ko', round, null, null, null, bo, { srcA: 'lose:HF1', srcB: 'lose:HF2' }));
  };
  if (cfg.mode === 'ko') {
    const size = cfg.cut;
    const first = size === 8 ? [['VF1', 1, 8], ['VF2', 4, 5], ['VF3', 2, 7], ['VF4', 3, 6]] : [['HF1', 1, 4], ['HF2', 2, 3]];
    for (const [slot, la, lb] of first) {
      if (lb > n) out.push(mkBye(slot, 'ko', 1, byLot.get(la), bo));
      else out.push(mkMatch(slot, 'ko', 1, null, byLot.get(la), byLot.get(lb), bo));
    }
    if (size === 8) {
      out.push(mkMatch('HF1', 'ko', 2, null, null, null, bo, { srcA: 'win:VF1', srcB: 'win:VF2' }));
      out.push(mkMatch('HF2', 'ko', 2, null, null, null, bo, { srcA: 'win:VF3', srcB: 'win:VF4' }));
      third(3);
    } else third(2);
    // Freilos-Sieger im Plan in das abhängige Match einsetzen
    for (const m of out) {
      if (m.status !== 'bye') continue;
      for (const d of out) {
        if (d.srcA === `win:${m.slot}`) d.a = m.winner;
        if (d.srcB === `win:${m.slot}`) d.b = m.winner;
      }
    }
    return out;
  }
  const two = cfg.mode === 'gko' && cfg.groups === 2;
  if (cfg.cut === 2) {
    out.push(mkMatch('F', 'ko', 1, null, null, null, bo, two ? { srcA: 'rank:A:1', srcB: 'rank:B:1' } : { srcA: 'rank:*:1', srcB: 'rank:*:2' }));
  } else if (cfg.cut === 4) {
    out.push(mkMatch('HF1', 'ko', 1, null, null, null, bo, two ? { srcA: 'rank:A:1', srcB: 'rank:B:2' } : { srcA: 'rank:*:1', srcB: 'rank:*:4' }));
    out.push(mkMatch('HF2', 'ko', 1, null, null, null, bo, two ? { srcA: 'rank:B:1', srcB: 'rank:A:2' } : { srcA: 'rank:*:2', srcB: 'rank:*:3' }));
    third(2);
  }
  return out;
}

/**
 * Vollständiger Plan beim Anlegen: { players: [{ member, lot, group }], matches } (Form p_matches).
 * players = [{ member, lot }], Lose 1..n.
 */
export function buildPlan(players, cfg) {
  const sorted = [...players].sort((x, y) => x.lot - y.lot);
  const n = sorted.length;
  const two = cfg.mode === 'gko' && cfg.groups === 2;
  const sizes = two ? splitGroups(n, 2) : [n];
  const outPlayers = sorted.map((p) => ({ member: p.member, lot: p.lot, group: two ? (p.lot <= sizes[0] ? 'A' : 'B') : null }));
  const byLot = new Map(sorted.map((p) => [p.lot, p.member]));
  const matches = [];
  if (cfg.mode === 'gko' || cfg.mode === 'rr') {
    const labels = two ? ['A', 'B'] : [null];
    for (const g of labels) {
      const ms = outPlayers.filter((p) => p.group === g).map((p) => p.member);
      circle(ms).forEach((x, i) => matches.push(mkMatch(`${g ?? 'R'}-${pad2(i + 1)}`, 'group', x.round, g, x.a, x.b, cfg.boPrelim)));
    }
  } else if (cfg.mode === 'swiss') {
    let i = 0;
    for (let l = 1; l + 1 <= n; l += 2) matches.push(mkMatch(`S1-${++i}`, 'swiss', 1, null, byLot.get(l), byLot.get(l + 1), cfg.boPrelim));
    if (n % 2) matches.push(mkBye(`S1-${++i}`, 'swiss', 1, byLot.get(n), cfg.boPrelim));
  }
  matches.push(...koMatches(n, cfg, byLot));
  return { players: outPlayers, matches };
}

// ---------------------------------------------------------------------------- Tabelle

const cmpQuote = (x, y) => (Math.abs(x - y) < EPS ? 0 : y - x);

/**
 * Tabelle eines Bereichs: 'A' / 'B' (nur diese Gruppe) oder '*' (alle Vorrunden-Matches).
 * Nur done/bye zählen. Zeilen { member, played, won, lost, points, gamesWon, gamesLost, gwp, omw, lot, rank }.
 */
export function standings(scope, players, matches) {
  const ps = scope === '*' ? players : players.filter((p) => p.group === scope);
  const ms = (matches || []).filter((m) => PRELIM.has(m.stage) && FINISHED.has(m.status) && (scope === '*' || m.group === scope));
  const rec = new Map(ps.map((p) => [p.member, {
    member: p.member, lot: p.lot, played: 0, won: 0, lost: 0, points: 0, gamesWon: 0, gamesLost: 0,
    realPlayed: 0, realWon: 0, realGW: 0, realGL: 0, opps: [],
  }]));
  for (const m of ms) {
    const ra = rec.get(m.a);
    if (m.status === 'bye') {
      if (!ra) continue;
      ra.played++; ra.won++; ra.points += WIN_POINTS; ra.gamesWon += m.winsA; ra.gamesLost += m.winsB;
      continue;
    }
    const rb = rec.get(m.b);
    for (const [r, own, other, opp] of [[ra, m.winsA, m.winsB, m.b], [rb, m.winsB, m.winsA, m.a]]) {
      if (!r) continue;
      const win = m.winner === r.member;
      r.played++; r.realPlayed++;
      if (win) { r.won++; r.realWon++; r.points += WIN_POINTS; } else r.lost++;
      r.gamesWon += own; r.gamesLost += other; r.realGW += own; r.realGL += other;
      r.opps.push(opp);
    }
  }
  const mwp = (r) => (r.realPlayed ? Math.max(OMW_FLOOR, r.realWon / r.realPlayed) : OMW_FLOOR);
  const rows = [...rec.values()].map((r) => {
    const g = r.realGW + r.realGL;
    const opps = r.opps.map((o) => rec.get(o)).filter(Boolean);
    return {
      member: r.member, played: r.played, won: r.won, lost: r.lost, points: r.points, gamesWon: r.gamesWon, gamesLost: r.gamesLost,
      gwp: g ? r.realGW / g : 0, omw: opps.length ? opps.reduce((s, o) => s + mwp(o), 0) / opps.length : 0, lot: r.lot, rank: 0,
    };
  });
  const tail = (x, y) => cmpQuote(x.gwp, y.gwp) || cmpQuote(x.omw, y.omw) || x.lot - y.lot;
  rows.sort((x, y) => y.points - x.points || x.lot - y.lot);
  const out = [];
  for (let i = 0; i < rows.length;) {
    let j = i;
    while (j < rows.length && rows[j].points === rows[i].points) j++;
    const bucket = rows.slice(i, j);
    if (bucket.length === 2) {
      const [x, y] = bucket;
      const h2h = ms.find((m) => m.status === 'done' && ((m.a === x.member && m.b === y.member) || (m.a === y.member && m.b === x.member)));
      if (h2h && h2h.winner != null) out.push(...(h2h.winner === x.member ? [x, y] : [y, x]));
      else out.push(...bucket.sort(tail));
    } else out.push(...bucket.sort(tail));
    i = j;
  }
  out.forEach((r, i) => { r.rank = i + 1; });
  return out;
}

/** { "<rank-Quelle>": member } für seed_ko: genau die rank:-Quellen der K.O.-Matches. */
export function koSeeds(t, players, matches) {
  const tables = {};
  const table = (scope) => (tables[scope] ??= standings(scope, players, matches));
  const out = {};
  for (const m of matches) {
    if (m.stage !== 'ko') continue;
    for (const src of [m.srcA, m.srcB]) {
      if (!src || !src.startsWith('rank:')) continue;
      const [, scope, k] = src.split(':');
      const row = table(scope)[Number(k) - 1];
      if (row) out[src] = row.member;
    }
  }
  return out;
}

/** Alle Paare, die schon gegeneinander gespielt haben (echte Matches). */
const pairKey = (x, y) => (x < y ? `${x}|${y}` : `${y}|${x}`);

/**
 * Paarungen der Schweizer Runde `round`: [[a, b], …, [c, null]] oder null, wenn keine Paarung
 * ohne Wiederholung existiert. Freilos an den am tiefsten platzierten Spieler ohne bisheriges
 * Freilos (Rücksetzen auf den nächsthöheren, falls der Rest sonst nicht aufgeht); Rest von oben
 * nach unten mit dem höchstplatzierten freien Gegner ohne bisheriges Match, mit Rücksetzen.
 */
export function swissPairings(players, matches, round) {
  const ms = (matches || []).filter((m) => m.stage === 'swiss' && (round == null || m.round < round));
  const table = standings('*', players, ms).map((r) => r.member);
  const played = new Set(ms.filter((m) => m.b != null).map((m) => pairKey(m.a, m.b)));
  const hadBye = new Set(ms.filter((m) => m.status === 'bye').map((m) => m.a));

  function pairRest(list) {
    if (!list.length) return [];
    const [x, ...rest] = list;
    for (let i = 0; i < rest.length; i++) {
      const y = rest[i];
      if (played.has(pairKey(x, y))) continue;
      const sub = pairRest(rest.filter((_, k) => k !== i));
      if (sub) return [[x, y], ...sub];
    }
    return null;
  }

  if (table.length % 2 === 0) return pairRest(table);
  for (let i = table.length - 1; i >= 0; i--) {
    const c = table[i];
    if (hadBye.has(c)) continue;
    const sub = pairRest(table.filter((_, k) => k !== i));
    if (sub) return [...sub, [c, null]];
  }
  return null;
}

// ---------------------------------------------------------------------------- Ergebnis

const hasKo = (matches) => matches.some((m) => m.stage === 'ko');
const loserOf = (m) => (m.winner === m.a ? m.b : m.a);

/**
 * Plätze [{ member, place }] aufsteigend. K.O.: Finale 1/2, mit P3 Sieger 3 / Verlierer 4, ohne P3
 * beide HF-Verlierer 3; VF-Verlierer teilen den nächsten Platz; danach die übrigen nach
 * standings('*') der Vorrunde (bei 'ko' nach Los). Ohne K.O.: Tabellenreihenfolge.
 * Geteilte Plätze nach Los; der nächste Platz zählt die Geteilten mit (1, 2, 3, 3, 5).
 */
export function placements(t, players, matches) {
  const ms = matches || [];
  const lotOf = new Map(players.map((p) => [p.member, p.lot]));
  const byLot = (x, y) => lotOf.get(x) - lotOf.get(y);
  const out = [];
  const placed = new Set();
  const put = (members) => {
    const ms2 = members.filter((x) => x != null && !placed.has(x)).sort(byLot);
    const place = out.length + 1;
    for (const x of ms2) { out.push({ member: x, place }); placed.add(x); }
  };
  if (hasKo(ms)) {
    const s = Object.fromEntries(ms.filter((m) => m.stage === 'ko').map((m) => [m.slot, m]));
    const fin = (slot) => s[slot] && s[slot].status === 'done';
    if (fin('F')) { put([s.F.winner]); put([loserOf(s.F)]); }
    if (s.P3) {
      if (fin('P3')) { put([s.P3.winner]); put([loserOf(s.P3)]); }
    } else put(['HF1', 'HF2'].filter(fin).map((k) => loserOf(s[k])));
    put(['VF1', 'VF2', 'VF3', 'VF4'].filter(fin).map((k) => loserOf(s[k])));
  }
  const rest = t && t.mode === 'ko'
    ? [...players].sort((x, y) => x.lot - y.lot).map((p) => p.member)
    : standings('*', players, ms).map((r) => r.member);
  for (const x of rest) if (!placed.has(x)) { out.push({ member: x, place: out.length + 1 }); placed.add(x); }
  return out;
}

/** Turniersieger oder null, solange nicht alles fertig ist. */
export function champion(t, players, matches) {
  const ms = matches || [];
  if (hasKo(ms)) {
    const f = ms.find((m) => m.slot === 'F');
    return f && f.status === 'done' ? f.winner : null;
  }
  if (!ms.length || !ms.every((m) => FINISHED.has(m.status))) return null;
  if (t && t.mode === 'swiss') {
    const maxRound = Math.max(0, ...ms.filter((m) => m.stage === 'swiss').map((m) => m.round));
    if (maxRound < t.swissRounds) return null;
  }
  return standings('*', players, ms)[0]?.member ?? null;
}

const STAGE_ORDER = { group: 0, swiss: 0, ko: 1 };

/** Offene, startbare Matches dieses Mitglieds in Spielreihenfolge; ohne solche mit laufendem Beteiligten. */
export function openFor(matches, member) {
  const ms = matches || [];
  const busy = new Set(ms.filter((m) => m.status === 'running').flatMap((m) => [m.a, m.b]));
  return ms
    .filter((m) => m.status === 'open' && m.a != null && m.b != null && (m.a === member || m.b === member) && !busy.has(m.a) && !busy.has(m.b))
    .sort((x, y) => STAGE_ORDER[x.stage] - STAGE_ORDER[y.stage] || x.round - y.round || (x.slot < y.slot ? -1 : x.slot > y.slot ? 1 : 0));
}

const matchMin = (bo) => Math.round(AVG_GAMES[bo] * MIN_PER_GAME);

/**
 * Planer-Schätzung (Konzept): { matches, slots, minutes, parallel }. Freilose zählen nicht.
 * slots = Vorrunden-Runden (Kreismethode bzw. swissRounds) + K.O.-Stufen.
 */
export function estimate(n, cfg) {
  const ids = Array.from({ length: n }, (_, i) => `#${i + 1}`);
  const plan = buildPlan(ids.map((member, i) => ({ member, lot: i + 1 })), cfg);
  const real = plan.matches.filter((m) => m.status !== 'bye');
  const perRound = (stage) => {
    const c = new Map();
    for (const m of real) if (m.stage === stage) c.set(m.round, (c.get(m.round) || 0) + 1);
    return c;
  };
  const koRounds = new Set(plan.matches.filter((m) => m.stage === 'ko').map((m) => m.round)).size;
  const ko = perRound('ko');
  let prelimRounds = 0; let prelimMatches = 0; let prelimParallel = 0;
  if (cfg.mode === 'swiss') {
    prelimRounds = cfg.swissRounds;
    prelimParallel = Math.floor(n / 2);
    prelimMatches = prelimRounds * prelimParallel;
  } else if (cfg.mode !== 'ko') {
    const g = perRound('group');
    prelimRounds = g.size;
    prelimMatches = [...g.values()].reduce((s, x) => s + x, 0);
    prelimParallel = Math.max(0, ...g.values());
  }
  const koMatches = [...ko.values()].reduce((s, x) => s + x, 0);
  return {
    matches: prelimMatches + koMatches,
    slots: prelimRounds + koRounds,
    minutes: (prelimRounds ? prelimRounds * matchMin(cfg.boPrelim) : 0) + (koRounds ? koRounds * matchMin(cfg.boKo) : 0),
    parallel: Math.max(prelimParallel, 0, ...ko.values()),
  };
}
