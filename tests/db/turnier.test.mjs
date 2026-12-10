// Spec T1 (Welle ttg-turnier, Migration 20261209000000_turnier.sql): Turniermodus auf PGlite.
// Kriterien 1, 2, 4–11. Haupt-Szenario auf EINER Datenbank (Fälle laufen in Reihenfolge), dazu
// eigene Datenbanken für die Gegenprobe (Stand vor der Migration) und den Rückwärts-Block.
// Ablauf-Fälle fahren die echte Engine (buildPlan, standings, koSeeds, swissPairings) gegen die RPCs.
//
// Gegenprobe: GEGENPROBE=1 ⇒ Haupt-Datenbank mit allen Migrationen VOR dieser ⇒ jeder Fall außer
// „K1 Gegenprobe“ wird rot.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { freshDb, tools, U, MIGRATIONS } from './harness.mjs';
import * as T from '../../src/game/tournament.js';

const FILE = '20261209000000_turnier.sql';
const GEGEN = process.env.GEGENPROBE === '1';
const EXPECTED = 23;
let ran = 0;
const check = (name, fn) => test(name, async () => { ran++; await fn(); });
const ok = (cond, info = '') => assert.ok(cond, info === '' ? undefined : String(info));
const eq = (a, b, info) => assert.deepEqual(a, b, info);
const J = (x) => JSON.stringify(x);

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

const RPCS = {
  create_tournament: 'select * from create_tournament($1, $2, $3::jsonb, $4::jsonb, $5::jsonb)',
  swap_tournament_players: 'select swap_tournament_players($1, $2, $3)',
  start_match: 'select * from start_match($1)',
  report_game: 'select * from report_game($1, $2, $3)',
  correct_match: 'select * from correct_match($1, $2, $3)',
  seed_ko: 'select seed_ko($1, $2::jsonb)',
  add_swiss_round: 'select add_swiss_round($1, $2, $3::jsonb)',
  finish_tournament: 'select * from finish_tournament($1, $2)',
  delete_tournament: 'select delete_tournament($1)',
};
const SIGS = [
  'public.create_tournament(uuid, text, jsonb, jsonb, jsonb)', 'public.swap_tournament_players(uuid, uuid, uuid)',
  'public.start_match(uuid)', 'public.report_game(uuid, uuid, int)', 'public.correct_match(uuid, int, int)',
  'public.seed_ko(uuid, jsonb)', 'public.add_swiss_round(uuid, int, jsonb)', 'public.finish_tournament(uuid, uuid)',
  'public.delete_tournament(uuid)', 'public.is_tournament_lead(uuid)',
];
const HELPERS = [
  'public._tournament_lock(uuid, boolean)', 'public._tournament_config_ok(int, text, int, int, int, int, int, int, boolean)',
  'public._tournament_lot(uuid, int)', 'public._tournament_ko_template(uuid, text, int, int, boolean, int)',
  'public._tournament_advance(public.tournament_matches)', 'public.purge_playgroup(uuid)',
];

let db; let h; let X; let Y;
const mem = {};

before(async () => {
  db = GEGEN ? await freshDb({ until: FILE }) : await freshDb();
  h = tools(db);
  for (const [id, email] of [[U.A, 'a@x.de'], [U.B, 'b@x.de'], [U.C, 'c@x.de'], [U.D, 'd@x.de']]) await h.seedUser(id, { email });
  X = await h.mkGroup(U.A, 'X');
  Y = await h.mkGroup(U.C, 'Y');
  await h.as(U.B); [{ id: mem.B }] = await h.q('select * from join_playgroup($1)', [X.invite_code]);
  await h.as(U.D); [{ id: mem.D }] = await h.q('select * from join_playgroup($1)', [X.invite_code]);
  await h.as(U.A);
  mem.A = (await h.q('select my_member_id($1) id', [X.id]))[0].id;
  for (const k of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) [{ id: mem[k] }] = await h.q('select * from create_placeholder($1, $2)', [X.id, k]);
  await h.as(U.C);
  mem.C = (await h.q('select my_member_id($1) id', [Y.id]))[0].id;
});

after(async () => {
  await db?.close();
  assert.equal(ran, EXPECTED, `erwartet ${EXPECTED} Prüfungen, gelaufen ${ran}`);
});

const roster = (n) => [mem.A, mem.B, mem.D, mem.p1, mem.p2, mem.p3, mem.p4, mem.p5].slice(0, n);
const CFG = {
  gko6: () => T.recommend(6),
  rr3: { mode: 'rr', groups: 1, advance: 0, cut: 0, swissRounds: null, boPrelim: 1, boKo: null, thirdPlace: false },
  ko: (n, thirdPlace = false) => ({ mode: 'ko', groups: 1, advance: 0, cut: n <= 4 ? 4 : 8, swissRounds: null, boPrelim: null, boKo: 3, thirdPlace }),
  swiss5: { mode: 'swiss', groups: 1, advance: 0, cut: 2, swissRounds: 3, boPrelim: 3, boKo: 3, thirdPlace: false },
};

/** Plan mit der Engine bauen und anlegen. Liefert { t, plan } oder wirft. */
async function create(group, cfg, members, { seed = 1, who = U.A, format = 'draft', tamper } = {}) {
  const plan = T.buildPlan(T.drawLots(members, prng(seed)), cfg);
  if (tamper) tamper(plan);
  await h.as(who);
  const [t] = await h.q(RPCS.create_tournament, [group, format, J(cfg), J(plan.players), J(plan.matches)]);
  return { t, plan };
}
async function createErr(group, cfg, members, opts = {}) {
  try { await create(group, cfg, members, opts); return null; } catch (e) { return e.message; }
}

/** Zustand eines Turniers (als Superuser) in Engine-Form. */
async function state(tid) {
  await h.su();
  const [t] = await h.q('select * from tournaments where id = $1', [tid]);
  const players = await h.q(`select member_id member, lot, group_label "group" from tournament_players where tournament_id = $1 order by lot`, [tid]);
  const matches = await h.q(`select id, slot, stage, round, group_label "group", player_a a, player_b b, src_a "srcA", src_b "srcB",
    best_of "bestOf", status, wins_a "winsA", wins_b "winsB", winner from tournament_matches where tournament_id = $1
    order by stage, round, slot`, [tid]);
  const cfg = t && { mode: t.mode, groups: t.groups, advance: t.advance, cut: t.cut, swissRounds: t.swiss_rounds, boPrelim: t.bo_prelim, boKo: t.bo_ko, thirdPlace: t.third_place };
  return { t, cfg, players, matches, by: Object.fromEntries(matches.map((m) => [m.slot, m])), lot: Object.fromEntries(players.map((p) => [p.lot, p.member])) };
}

/** Match bis zum Ende eintragen: zuerst loserWins Partien für den Verlierer, dann die Siege des Siegers. */
async function play(m, winner, loserWins = 0, who = U.B) {
  const need = (m.bestOf + 1) / 2;
  const loser = winner === m.a ? m.b : m.a;
  await h.as(who);
  let k = m.winsA + m.winsB;
  let row;
  for (let i = 0; i < loserWins; i++) [row] = await h.q(RPCS.report_game, [m.id, loser, k++]);
  for (let i = winner === m.a ? m.winsA : m.winsB; i < need; i++) [row] = await h.q(RPCS.report_game, [m.id, winner, k++]);
  return row;
}
const call = async (who, rpc, args, opts) => { await h.as(who, opts); return h.err(RPCS[rpc], args); };
/** Alle offenen Vorrundenspiele: kleineres Los gewinnt (2:0 bzw. 1:0). */
async function playPrelim(tid, { stage = 'group', round, who = U.B } = {}) {
  const s = await state(tid);
  const lotOf = Object.fromEntries(s.players.map((p) => [p.member, p.lot]));
  for (const m of s.matches.filter((x) => x.stage === stage && x.status === 'open' && (round == null || x.round === round))) {
    await play(m, lotOf[m.a] < lotOf[m.b] ? m.a : m.b, 0, who);
  }
}

// ================================================================ Krit. 1: Migration
check('K1 Migration auf leerer DB: Tabellen, Partial-Index, RLS, Realtime-Publication, Funktionen', async () => {
  await h.su();
  for (const tb of ['tournaments', 'tournament_players', 'tournament_matches']) {
    ok((await h.q(`select to_regclass($1) is not null x`, [`public.${tb}`]))[0].x, tb);
    ok((await h.q(`select relrowsecurity x from pg_class where oid = $1::regclass`, [`public.${tb}`]))[0].x, `RLS ${tb}`);
  }
  eq((await h.q(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' and tablename like 'tournament%' order by 1`)).map((r) => r.tablename),
    ['tournament_matches', 'tournaments']);
  const [ix] = await h.q(`select indexdef from pg_indexes where indexname = 'tournaments_one_running'`);
  ok(/UNIQUE INDEX/.test(ix.indexdef) && /WHERE \(status = 'running'::text\)/.test(ix.indexdef), ix.indexdef);
  eq((await h.q(`select cmd from pg_policies where tablename like 'tournament%' order by tablename`)).map((r) => r.cmd), ['SELECT', 'SELECT', 'SELECT']);
  for (const fn of [...SIGS, ...HELPERS]) ok((await h.q('select to_regprocedure($1) is not null x', [fn]))[0].x, fn);
});

check('K1 Gegenprobe: Stand vor der Migration kennt weder Tabellen noch RPCs; purge_playgroup in alter Fassung', async () => {
  const d = await freshDb({ until: FILE });
  try {
    for (const tb of ['tournaments', 'tournament_players', 'tournament_matches']) {
      ok(!(await d.query(`select to_regclass($1) is not null x`, [`public.${tb}`])).rows[0].x, tb);
    }
    for (const fn of SIGS.slice(0, 9)) ok(!(await d.query('select to_regprocedure($1) is not null x', [fn])).rows[0].x, fn);
    ok(!/tournaments/.test((await d.query(`select prosrc from pg_proc where proname = 'purge_playgroup'`)).rows[0].prosrc));
  } finally { await d.close(); }
});

check('K1 purge_playgroup = Körper aus konto.sql:79-86 plus eine vorangestellte Zeile; Rechte unverändert', async () => {
  const konto = fs.readFileSync(path.join(MIGRATIONS, '20261112000000_konto.sql'), 'utf8').replace(/\r\n/g, '\n');
  const m = konto.match(/create or replace function public\.purge_playgroup\(p_group uuid\)\nreturns void language plpgsql security definer set search_path = public as \$\$([\s\S]*?)\$\$;/);
  ok(m, 'Fassung in konto.sql gefunden');
  const want = m[1].replace('begin\n', 'begin\n  delete from tournaments where playgroup_id = p_group;\n');
  await h.su();
  const [{ prosrc }] = await h.q(`select prosrc from pg_proc where proname = 'purge_playgroup'`);
  eq(prosrc.replace(/\r\n/g, '\n'), want);
  for (const role of ['anon', 'authenticated']) ok(!(await h.q(`select has_function_privilege($1, 'public.purge_playgroup(uuid)', 'execute') x`, [role]))[0].x, role);
});

check('K1 Rückwärts-Block: entfernt Tabellen, Funktionen und Publication-Einträge, purge_playgroup wieder wie konto.sql', async () => {
  const d = GEGEN ? await freshDb({ until: FILE }) : await freshDb();
  try {
    ok((await d.query(`select to_regclass('public.tournament_matches') is not null x`)).rows[0].x, 'vorher da');
    const src = fs.readFileSync(path.join(MIGRATIONS, FILE), 'utf8').replace(/\r\n/g, '\n');
    const m = src.match(/-- RÜCKWÄRTS-BEGINN\n([\s\S]*?)-- RÜCKWÄRTS-ENDE/);
    ok(m, 'Rückwärts-Block gefunden');
    // spätere Migrationen zuerst zurücknehmen (neueste zuerst), dann diese — wie spielen.test X2
    const later = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f > FILE).sort().reverse();
    for (const f of later) {
      const lm = fs.readFileSync(path.join(MIGRATIONS, f), 'utf8').replace(/\r\n/g, '\n').match(/-- RÜCKWÄRTS-BEGINN\n([\s\S]*?)-- RÜCKWÄRTS-ENDE/);
      ok(lm, `Rückwärts-Block in ${f} gefunden`);
      await d.exec(lm[1].split('\n').map((l) => l.replace(/^-- /, '')).join('\n'));
    }
    await d.exec(m[1].split('\n').map((l) => l.replace(/^-- /, '')).join('\n'));
    const old = await freshDb({ until: FILE });
    const fns = async (x) => (await x.query(`select p.oid::regprocedure::text f, md5(prosrc) s from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' order by 1`)).rows;
    const tabs = async (x) => (await x.query(`select table_name from information_schema.tables where table_schema = 'public' order by 1`)).rows;
    const pub = async (x) => (await x.query(`select tablename from pg_publication_tables order by 1`)).rows;
    eq(await fns(d), await fns(old));
    eq(await tabs(d), await tabs(old));
    eq(await pub(d), await pub(old));
    await old.close();
  } finally { await d.close(); }
});

// ================================================================ Krit. 2: jede gültige Config
/** Alle gültigen Configs für n (Bo fest 3). */
function allConfigs(n) {
  const out = [];
  for (const groups of [1, 2]) for (const advance of [1, 2, 4]) for (const thirdPlace of [false, true]) {
    out.push({ mode: 'gko', groups, advance, cut: groups * advance, swissRounds: null, boPrelim: 3, boKo: 3, thirdPlace });
  }
  for (const cut of [0, 2, 4]) for (const thirdPlace of [false, true]) out.push({ mode: 'rr', groups: 1, advance: 0, cut, swissRounds: null, boPrelim: 3, boKo: cut ? 3 : null, thirdPlace });
  for (const r of [2, 3, 4, 5]) for (const cut of [0, 2, 4]) for (const thirdPlace of [false, true]) {
    out.push({ mode: 'swiss', groups: 1, advance: 0, cut, swissRounds: r, boPrelim: 3, boKo: cut ? 3 : null, thirdPlace });
  }
  for (const thirdPlace of [false, true]) out.push(CFG.ko(n, thirdPlace));
  return out.filter((c) => T.validateConfig(n, c).length === 0);
}

check('K2 jede gültige Config n = 3..8 wird angenommen; Matchzahl = estimate (Schweizer: Runde 1 + K.O., estimate über alle Runden)', async () => {
  let count = 0;
  for (let n = 3; n <= 8; n++) {
    for (const cfg of allConfigs(n)) {
      count++;
      const { t } = await create(X.id, cfg, roster(n), { seed: count });
      eq([t.mode, t.groups, t.advance, t.cut, t.swiss_rounds, t.bo_prelim, t.bo_ko, t.third_place, t.status, t.lead_member],
        [cfg.mode, cfg.groups, cfg.advance, cfg.cut, cfg.swissRounds, cfg.boPrelim, cfg.boKo, cfg.thirdPlace, 'running', mem.A], J(cfg));
      const s = await state(t.id);
      const real = s.matches.filter((m) => m.status !== 'bye');
      const est = T.estimate(n, cfg);
      const ko = real.filter((m) => m.stage === 'ko').length;
      if (cfg.mode === 'swiss') {
        eq(real.length, Math.floor(n / 2) + ko, `${n} ${J(cfg)}`);
        eq(est.matches, cfg.swissRounds * Math.floor(n / 2) + ko, `${n} ${J(cfg)}`);
      } else eq(real.length, est.matches, `${n} ${J(cfg)}`);
      eq(s.players.length, n);
      await h.as(U.A);
      eq(await h.err(RPCS.delete_tournament, [t.id]), null);
    }
  }
  // von Hand gezählt: gko 23 + rr 20 + swiss 34 + ko 11 (Schweizer Runden 2..ceil(log2 n), Spec Nachtrag 1)
  eq(count, 88);
});

check('K2 Server-Configprüfung = validateConfig über den ganzen Raum (auch Schweizer Höchstrunden, Nachtrag 1)', async () => {
  const combos = [];
  for (let n = 2; n <= 9; n++) for (const mode of ['gko', 'rr', 'swiss', 'ko']) for (const groups of [1, 2, 3]) for (const advance of [0, 1, 2, 4]) {
    for (const cut of [0, 2, 4, 8]) for (const sr of [null, 1, 2, 3, 4, 5]) for (const bop of [null, 3, 2]) for (const bok of [null, 3, 2]) for (const tp of [false, true]) {
      combos.push({ n, mode, groups, advance, cut, sr, bop, bok, tp });
    }
  }
  await h.su();
  const rows = await h.q(`select public._tournament_config_ok((x ->> 'n')::int, x ->> 'mode', (x ->> 'groups')::int, (x ->> 'advance')::int,
      (x ->> 'cut')::int, (x ->> 'sr')::int, (x ->> 'bop')::int, (x ->> 'bok')::int, (x ->> 'tp')::boolean) v
    from jsonb_array_elements($1::jsonb) with ordinality e(x, o) order by o`, [J(combos)]);
  eq(rows.length, combos.length);
  const diff = [];
  let valid = 0;
  combos.forEach((c, i) => {
    const js = T.validateConfig(c.n, { mode: c.mode, groups: c.groups, advance: c.advance, cut: c.cut, swissRounds: c.sr, boPrelim: c.bop, boKo: c.bok, thirdPlace: c.tp }).length === 0;
    if (js) valid++;
    if (js !== rows[i].v) diff.push(J(c));
  });
  eq(diff, [], 'Server und Engine urteilen gleich');
  eq(valid, 88, 'dieselben 88 gültigen Configs wie oben (Bo 3)');
  // Schweizer Höchstrunden von Hand: n = 4 ⇒ 2, n = 5..8 ⇒ 3
  const sr = (n, r) => rows[combos.findIndex((c) => c.n === n && c.mode === 'swiss' && c.groups === 1 && c.advance === 0 && c.cut === 0 && c.sr === r && c.bop === 3 && c.bok === null && !c.tp)].v;
  eq([sr(4, 2), sr(4, 3), sr(5, 3), sr(5, 4), sr(6, 3), sr(6, 4), sr(8, 3), sr(8, 4)], [true, false, true, false, true, false, true, false]);
});

check('K2 ungültige Eingaben: bad_config, bad_players, bad_plan; nichts gespeichert', async () => {
  const six = roster(6);
  const base = CFG.gko6();
  eq(await createErr(X.id, { ...base, groups: 2 }, roster(5)), 'bad_config', 'gko groups 2 bei n = 5');
  eq(await createErr(X.id, base, six, { format: 'modern' }), 'bad_config');
  eq(await createErr(X.id, { ...base, boKo: 2 }, six), 'bad_config');
  eq(await createErr(X.id, { ...base, cut: 'vier' }, six), 'bad_config');
  eq(await createErr(X.id, { mode: 'swiss', groups: 1, advance: 0, cut: 0, swissRounds: 4, boPrelim: 3, boKo: null, thirdPlace: false }, six), 'bad_config', 'Schweizer: 4 Runden bei n = 6 (Nachtrag 1)');
  eq(await createErr(X.id, CFG.rr3, roster(2)), 'bad_players', '2 Spieler');
  eq(await createErr(X.id, CFG.rr3, [mem.A, mem.B, mem.C]), 'bad_players', 'Mitglied einer fremden Gruppe');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.players[0].lot = 7; } }), 'bad_players', 'Lose nicht 1..n');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.players[0].group = 'B'; } }), 'bad_players', 'Gruppengrößen');
  eq(await createErr(X.id, CFG.rr3, roster(3), { tamper: (p) => { p.players[0].group = 'A'; } }), 'bad_players', 'Gruppe ohne zwei Gruppen');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches.splice(0, 1); } }), 'bad_plan', 'Gruppenspiel fehlt');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches[1].b = p.matches[0].b; p.matches[1].a = p.matches[0].a; } }), 'bad_plan', 'Paar doppelt');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches.find((m) => m.slot === 'HF1').srcB = 'rank:A:2'; } }), 'bad_plan', 'Quelle');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches.find((m) => m.slot === 'F').srcA = 'win:HF9'; } }), 'bad_plan', 'win: ohne Slot');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches = p.matches.filter((m) => m.slot !== 'P3'); } }), 'bad_plan', 'P3 fehlt');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches[0].status = 'done'; } }), 'bad_plan', 'Status done');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches[0].winsA = 1; } }), 'bad_plan', 'Siege in offenem Match');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches[0].bestOf = 5; } }), 'bad_plan', 'Best of');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches[0].a = mem.p6; } }), 'bad_plan', 'Nicht-Teilnehmer');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches[0].slot = 'A-1'; } }), 'bad_plan', 'Slot-Grammatik');
  eq(await createErr(X.id, CFG.ko(5), roster(5), { tamper: (p) => { p.matches.find((m) => m.slot === 'HF1').a = null; } }), 'bad_plan', 'Freilos-Sieger fehlt im Plan');
  eq(await createErr(X.id, CFG.ko(5), roster(5), { tamper: (p) => { const m = p.matches.find((x) => x.slot === 'VF1'); m.winsA = 1; } }), 'bad_plan', 'Freilos-Siege');
  eq(await createErr(X.id, CFG.swiss5, roster(5), { tamper: (p) => { const m = p.matches.find((x) => x.slot === 'S1-3'); m.status = 'open'; m.winner = null; m.winsA = 0; } }), 'bad_plan', 'offenes Match ohne Gegner');
  eq(await createErr(X.id, CFG.swiss5, roster(5), { tamper: (p) => { p.matches.find((x) => x.slot === 'S1-2').a = p.matches[0].a; } }), 'bad_plan', 'Spieler zweimal in Runde 1');
  eq(await createErr(X.id, base, six, { tamper: (p) => { p.matches.push({ ...p.matches[0], slot: 'S2-1', stage: 'swiss' }); } }), 'bad_plan', 'Schweizer Match in gko');
  await h.su();
  eq((await h.q('select count(*)::int n from tournaments'))[0].n, 0, 'nichts gespeichert');
  eq((await h.q('select count(*)::int n from tournament_matches'))[0].n, 0);
});

// ================================================================ Krit. 4: Zugriff
check('K4 Zugriff: Nicht-Mitglied, anonym, ohne Login, direkte Schreibversuche, Ausführungsrechte', async () => {
  const { t } = await create(X.id, CFG.gko6(), roster(6));
  const s = await state(t.id);
  const mid = s.by['A-01'].id;
  const argsFor = {
    create_tournament: [X.id, 'draft', J(CFG.rr3), '[]', '[]'], swap_tournament_players: [t.id, mem.A, mem.B], start_match: [mid],
    report_game: [mid, s.by['A-01'].a, 0], correct_match: [mid, 2, 0], seed_ko: [t.id, '{}'], add_swiss_round: [t.id, 2, '[]'],
    finish_tournament: [t.id, mem.A], delete_tournament: [t.id],
  };
  for (const [rpc, args] of Object.entries(argsFor)) {
    eq(await call(U.C, rpc, args), 'Kein Mitglied dieser Gruppe', `${rpc} als Nicht-Mitglied`);
    eq(await call(U.G, rpc, args, { anonymous: true }), 'Nicht angemeldet', `${rpc} anonym`);
    ok(/permission denied/.test(await call(null, rpc, args)), `${rpc} ohne Login`);
  }
  eq(await call(U.C, 'start_match', ['00000000-0000-4000-8000-000000000999']), 'Kein Mitglied dieser Gruppe', 'unbekannte ID wie fremd');
  // Lesen: C sieht nichts, A sieht alles
  for (const [who, nT, nP, nM] of [[U.C, 0, 0, 0], [U.A, 1, 6, 10]]) {
    await h.as(who);
    eq([(await h.q('select count(*)::int n from tournaments'))[0].n, (await h.q('select count(*)::int n from tournament_players'))[0].n,
      (await h.q('select count(*)::int n from tournament_matches'))[0].n], [nT, nP, nM], who);
  }
  // Direkt schreiben scheitert für authenticated (auch Leitung/Admin)
  await h.as(U.A);
  for (const sql of [
    [`insert into tournaments (playgroup_id, lead_member, format, mode) values ($1, $2, 'draft', 'rr')`, [X.id, mem.A]],
    [`insert into tournament_players (tournament_id, member_id, lot) values ($1, $2, 8)`, [t.id, mem.p6]],
    [`insert into tournament_matches (tournament_id, slot, stage, round, best_of) values ($1, 'X', 'group', 1, 1)`, [t.id]],
    [`update tournaments set status = 'done' where id = $1`, [t.id]],
    [`update tournament_matches set wins_a = 1 where tournament_id = $1`, [t.id]],
    [`update tournament_players set lot = lot where tournament_id = $1`, [t.id]],
    [`delete from tournament_matches where tournament_id = $1`, [t.id]],
    [`delete from tournament_players where tournament_id = $1`, [t.id]],
    [`delete from tournaments where id = $1`, [t.id]],
    ['truncate tournament_matches', []],
  ]) ok(/permission denied/.test(await h.err(...sql)), sql[0]);
  const after = await state(t.id);
  eq(after.matches, s.matches, 'Matches unverändert');
  eq([after.t.status, after.players.length], ['running', 6]);
  // Katalog
  for (const fn of SIGS) {
    ok((await h.q(`select has_function_privilege('authenticated', $1, 'execute') x`, [fn]))[0].x, fn);
    ok(!(await h.q(`select has_function_privilege('anon', $1, 'execute') x`, [fn]))[0].x, fn);
  }
  for (const fn of HELPERS) ok(!(await h.q(`select has_function_privilege('authenticated', $1, 'execute') x`, [fn]))[0].x, fn);
  await h.as(U.A);
  eq(await h.err(RPCS.delete_tournament, [t.id]), null);
});

check('K4 Fremde Gruppe: RLS liefert 0 Zeilen auch für Matches eines Turniers der anderen Gruppe', async () => {
  await h.as(U.C);
  const ys = [mem.C];
  for (const k of ['y1', 'y2']) ys.push((await h.q('select * from create_placeholder($1, $2)', [Y.id, k]))[0].id);
  const { t } = await create(Y.id, CFG.rr3, ys, { who: U.C });
  await h.as(U.A);
  eq((await h.q('select count(*)::int n from tournament_matches where tournament_id = $1', [t.id]))[0].n, 0);
  eq((await h.q('select count(*)::int n from tournament_players where tournament_id = $1', [t.id]))[0].n, 0);
  await h.as(U.C);
  eq((await h.q('select count(*)::int n from tournament_matches where tournament_id = $1', [t.id]))[0].n, 3);
  mem.y = ys;
});

check('K4 Leitung: Nicht-Leitung ⇒ not_lead bei 2, 5, 6, 7, 8, 9; Gruppen-Admin als Ersatz-Leitung; Mitglieder starten und tragen ein', async () => {
  const { t } = await create(X.id, CFG.gko6(), roster(6));
  const s = await state(t.id);
  const m = s.by['A-01'];
  for (const [rpc, args] of [
    ['swap_tournament_players', [t.id, s.lot[1], s.lot[4]]], ['correct_match', [m.id, 2, 0]], ['seed_ko', [t.id, '{}']],
    ['add_swiss_round', [t.id, 2, '[]']], ['finish_tournament', [t.id, mem.A]], ['delete_tournament', [t.id]],
  ]) eq(await call(U.B, rpc, args), 'not_lead', rpc);
  await h.as(U.B);
  ok(!(await h.q('select is_tournament_lead($1) x', [t.id]))[0].x);
  // Mitglied ohne Leitung: Match starten und Partie eintragen geht
  eq((await h.q(RPCS.start_match, [m.id]))[0].status, 'running');
  eq((await h.q(RPCS.start_match, [m.id]))[0].status, 'running', 'running bleibt');
  eq((await h.q(RPCS.report_game, [m.id, m.a, 0]))[0].wins_a, 1);
  await h.as(U.A);
  eq(await h.err(RPCS.delete_tournament, [t.id]), null);
  // Turnier von B angelegt: A (Admin, nicht Leitung) darf als Ersatz
  const { t: tb } = await create(X.id, CFG.gko6(), roster(6), { who: U.B });
  eq(tb.lead_member, mem.B);
  const sb = await state(tb.id);
  await h.as(U.B);
  ok((await h.q('select is_tournament_lead($1) x', [tb.id]))[0].x, 'Leitung');
  await h.as(U.A);
  ok((await h.q('select is_tournament_lead($1) x', [tb.id]))[0].x, 'Admin');
  eq(await h.err(RPCS.swap_tournament_players, [tb.id, sb.lot[1], sb.lot[2]]), null);
  eq(await h.err(RPCS.correct_match, [sb.by['B-01'].id, 2, 1]), null);
  eq(await call(U.D, 'delete_tournament', [tb.id]), 'not_lead', 'D ist weder Leitung noch Admin');
  eq(await call(U.A, 'delete_tournament', [tb.id]), null);
});

// ================================================================ Krit. 5, 6
check('K5 Ein laufendes Turnier je Gruppe; nach Ende geht ein neues; ohne K.O. schließt die Leitung ab', async () => {
  const { t } = await create(X.id, CFG.rr3, roster(3));
  eq(await createErr(X.id, CFG.gko6(), roster(6)), 'tournament_running_exists');
  eq(await createErr(X.id, CFG.rr3, roster(3), { who: U.B }), 'tournament_running_exists');
  eq(await call(U.A, 'finish_tournament', [t.id, mem.A]), 'not_finished');
  eq(await call(U.A, 'seed_ko', [t.id, '{}']), 'bad_config', 'kein K.O.');
  await playPrelim(t.id);
  const s = await state(t.id);
  const champ = T.champion(s.cfg, s.players, s.matches);
  ok(champ, 'Engine kennt den Sieger');
  eq(await call(U.A, 'finish_tournament', [t.id, mem.p6]), 'bad_result', 'Nicht-Teilnehmer');
  await h.as(U.A);
  const [done] = await h.q(RPCS.finish_tournament, [t.id, champ]);
  eq([done.status, done.winner_member], ['done', champ]);
  ok(done.finished_at);
  eq(await call(U.A, 'finish_tournament', [t.id, champ]), 'tournament_done');
  eq(await call(U.A, 'correct_match', [s.by['R-01'].id, 0, 1]), 'tournament_done', 'ohne K.O. nach Abschluss keine Korrektur');
  eq(await call(U.B, 'start_match', [s.by['R-01'].id]), 'tournament_done');
  const { t: t2 } = await create(X.id, CFG.rr3, roster(3), { who: U.B });
  eq(t2.status, 'running');
  eq(await call(U.B, 'delete_tournament', [t2.id]), null);
});

check('K6 Konfliktschutz: zweimal report_game mit demselben p_expected ⇒ zweiter Aufruf conflict, genau eine Partie mehr', async () => {
  const { t } = await create(X.id, CFG.gko6(), roster(6));
  const m = (await state(t.id)).by['A-02'];
  await h.as(U.B);
  eq((await h.q(RPCS.report_game, [m.id, m.b, 0]))[0].wins_b, 1);
  await h.as(U.D);
  eq(await h.err(RPCS.report_game, [m.id, m.b, 0]), 'conflict');
  eq(await h.err(RPCS.report_game, [m.id, m.a, 0]), 'conflict');
  const m2 = (await state(t.id)).by['A-02'];
  eq([m2.winsA, m2.winsB, m2.status], [0, 1, 'running']);
  eq(await call(U.D, 'report_game', [m.id, mem.p6, 1]), 'bad_result', 'Sieger kein Spieler des Matches');
  eq(await call(U.D, 'report_game', [m.id, m.b, null]), 'conflict');
  await h.as(U.D);
  const [fin] = await h.q(RPCS.report_game, [m.id, m.b, 1]);
  eq([fin.status, fin.winner, fin.wins_b], ['done', m.b, 2]);
  ok(fin.finished_at && fin.started_at);
  eq(await call(U.D, 'report_game', [m.id, m.b, 2]), 'match_done');
  eq(await call(U.D, 'start_match', [m.id]), 'match_done');
  eq(await call(U.A, 'delete_tournament', [t.id]), null);
});

// ================================================================ Krit. 7: K.O.-Weitergabe und Ende
check('K7 6 Spieler gko (Franco): seed_ko kreuzweise, HF ⇒ F und P3, beide fertig ⇒ done mit winner_member', async () => {
  const { t } = await create(X.id, CFG.gko6(), roster(6), { seed: 66 });
  let s = await state(t.id);
  eq(s.players.map((p) => p.group), ['A', 'A', 'A', 'B', 'B', 'B']);
  eq(await call(U.B, 'report_game', [s.by.HF1.id, mem.A, 0]), 'match_not_ready');
  eq(await call(U.B, 'start_match', [s.by.F.id]), 'match_not_ready');
  await play(s.by['A-01'], s.by['A-01'].a);
  eq(await call(U.A, 'seed_ko', [t.id, J(T.koSeeds(s.cfg, s.players, s.matches))]), 'prelim_open');
  await playPrelim(t.id);
  s = await state(t.id);
  const seeds = T.koSeeds(s.cfg, s.players, s.matches);
  eq(seeds, { 'rank:A:1': s.lot[1], 'rank:B:2': s.lot[5], 'rank:B:1': s.lot[4], 'rank:A:2': s.lot[2] });
  eq(await call(U.A, 'seed_ko', [t.id, J({ ...seeds, 'rank:A:2': s.lot[3] })]), null, 'strukturell gültig, Tabelle prüft der Server nicht');
  s = await state(t.id);
  eq([s.by.HF1.a, s.by.HF1.b, s.by.HF2.a, s.by.HF2.b], [s.lot[1], s.lot[5], s.lot[4], s.lot[3]], 'Server prüft Struktur, nicht die Tabelle');
  eq(await call(U.A, 'seed_ko', [t.id, J(seeds)]), 'bad_seeds', 'schon gesetzt');
  eq(await call(U.A, 'delete_tournament', [t.id]), null);
  // sauberer Durchlauf mit den Seeds der Engine
  const { t: t1 } = await create(X.id, CFG.gko6(), roster(6), { seed: 66 });
  await playPrelim(t1.id);
  s = await state(t1.id);
  const sd = T.koSeeds(s.cfg, s.players, s.matches);
  for (const bad of [{}, { ...sd, 'rank:A:3': s.lot[3] }, { ...sd, 'rank:A:2': s.lot[1] }, { ...sd, 'rank:A:2': s.lot[5] },
    { ...sd, 'rank:A:2': 'kein-uuid' }, { ...sd, 'rank:A:2': mem.p6 }, { ...sd, 'rank:A:2': 3 }]) {
    eq(await call(U.A, 'seed_ko', [t1.id, J(bad)]), 'bad_seeds', J(bad));
  }
  eq(await call(U.A, 'seed_ko', [t1.id, J(sd)]), null);
  s = await state(t1.id);
  eq([s.by.HF1.a, s.by.HF1.b, s.by.HF2.a, s.by.HF2.b], [s.lot[1], s.lot[5], s.lot[4], s.lot[2]], 'kreuzweise 1A–2B, 1B–2A');
  eq(await call(U.A, 'finish_tournament', [t1.id, s.lot[1]]), 'has_ko');
  await play(s.by.HF1, s.lot[5], 1);
  s = await state(t1.id);
  eq([s.by.F.a, s.by.F.b, s.by.P3.a, s.by.P3.b], [s.lot[5], null, s.lot[1], null]);
  await play(s.by.HF2, s.lot[4]);
  s = await state(t1.id);
  eq([s.by.F.a, s.by.F.b, s.by.P3.a, s.by.P3.b], [s.lot[5], s.lot[4], s.lot[1], s.lot[2]]);
  await play(s.by.F, s.lot[4]);
  eq((await state(t1.id)).t.status, 'running', 'P3 läuft noch');
  await play(s.by.P3, s.lot[2]);
  s = await state(t1.id);
  eq([s.t.status, s.t.winner_member], ['done', s.lot[4]]);
  ok(s.t.finished_at);
  eq(T.champion(s.cfg, s.players, s.matches), s.lot[4]);
  eq(T.placements(s.cfg, s.players, s.matches).slice(0, 4).map((p) => p.member), [s.lot[4], s.lot[5], s.lot[2], s.lot[1]]);
  mem.done6 = t1.id;
});

check('K7 Nur K.O. n = 5 (drei Freilose) und n = 3 bis done', async () => {
  const { t } = await create(X.id, CFG.ko(5, true), roster(5), { seed: 5 });
  let s = await state(t.id);
  eq(['VF1', 'VF2', 'VF3', 'VF4'].map((k) => s.by[k].status), ['bye', 'open', 'bye', 'bye']);
  eq([s.by.HF1.a, s.by.HF1.b, s.by.HF2.a, s.by.HF2.b], [s.lot[1], null, s.lot[2], s.lot[3]]);
  eq(await call(U.B, 'start_match', [s.by.VF1.id]), 'match_done', 'Freilos');
  eq(await call(U.A, 'correct_match', [s.by.VF1.id, 0, 2]), 'bad_result', 'Freilos nicht korrigierbar');
  await play(s.by.VF2, s.lot[5], 1);
  s = await state(t.id);
  eq(s.by.HF1.b, s.lot[5]);
  await play(s.by.HF2, s.lot[3]);
  await play(s.by.HF1, s.lot[1]);
  s = await state(t.id);
  eq([s.by.F.a, s.by.F.b, s.by.P3.a, s.by.P3.b], [s.lot[1], s.lot[3], s.lot[5], s.lot[2]]);
  await play(s.by.P3, s.lot[2]);
  await play(s.by.F, s.lot[3]);
  s = await state(t.id);
  eq([s.t.status, s.t.winner_member], ['done', s.lot[3]]);
  eq(T.placements(s.cfg, s.players, s.matches).map((p) => [p.member, p.place]),
    [[s.lot[3], 1], [s.lot[1], 2], [s.lot[2], 3], [s.lot[5], 4], [s.lot[4], 5]]);
  // n = 3: HF1 Freilos (Los 1), HF2 = 2–3, F ohne P3
  const { t: t3 } = await create(X.id, CFG.ko(3), roster(3), { seed: 3 });
  s = await state(t3.id);
  eq([s.by.HF1.status, s.by.F.a, s.by.F.b, s.by.P3], ['bye', s.lot[1], null, undefined]);
  await play(s.by.HF2, s.lot[2]);
  s = await state(t3.id);
  eq([s.by.F.a, s.by.F.b], [s.lot[1], s.lot[2]]);
  await play(s.by.F, s.lot[2]);
  s = await state(t3.id);
  eq([s.t.status, s.t.winner_member], ['done', s.lot[2]]);
});

// ================================================================ Krit. 8: Tausch
check('K8 Tausch vor der ersten Partie: Gruppe, Los und alle Match-Vorkommen; danach already_played', async () => {
  const { t } = await create(X.id, CFG.gko6(), roster(6), { seed: 8 });
  const s0 = await state(t.id);
  const [p, q] = [s0.lot[1], s0.lot[4]];
  const sw = (x) => (x === p ? q : x === q ? p : x);
  eq(await call(U.A, 'swap_tournament_players', [t.id, p, p]), 'bad_players');
  eq(await call(U.A, 'swap_tournament_players', [t.id, p, mem.p6]), 'bad_players');
  eq(await call(U.A, 'swap_tournament_players', [t.id, p, q]), null);
  const s1 = await state(t.id);
  eq(s1.players.find((x) => x.member === p), { member: p, lot: 4, group: 'B' });
  eq(s1.players.find((x) => x.member === q), { member: q, lot: 1, group: 'A' });
  eq(s1.matches.map((m) => [m.slot, m.a, m.b, m.winner]), s0.matches.map((m) => [m.slot, sw(m.a), sw(m.b), sw(m.winner)]));
  await h.as(U.B);
  await h.q(RPCS.report_game, [s1.by['B-02'].id, s1.by['B-02'].a, 0]);
  eq(await call(U.A, 'swap_tournament_players', [t.id, p, q]), 'already_played');
  eq(await call(U.A, 'delete_tournament', [t.id]), null);
  // Nur K.O. n = 5: Freilos-Sieger und im Plan eingesetzte Plätze ziehen mit
  const { t: k } = await create(X.id, CFG.ko(5), roster(5), { seed: 9 });
  const k0 = await state(k.id);
  const [l1, l5] = [k0.lot[1], k0.lot[5]];
  await h.as(U.B);
  await h.q(RPCS.start_match, [k0.by.VF2.id]);
  eq(await call(U.A, 'swap_tournament_players', [k.id, l1, l5]), 'already_played', 'laufendes Match sperrt');
  eq(await call(U.A, 'delete_tournament', [k.id]), null);
  const { t: k2 } = await create(X.id, CFG.ko(5), roster(5), { seed: 9 });
  eq(await call(U.A, 'swap_tournament_players', [k2.id, l1, l5]), null);
  const k1 = await state(k2.id);
  eq([k1.by.VF1.a, k1.by.VF1.winner, k1.by.HF1.a, k1.by.VF2.b], [l5, l5, l5, l1]);
  eq([k1.lot[1], k1.lot[5]], [l5, l1]);
  eq(await call(U.A, 'delete_tournament', [k2.id]), null);
});

// ================================================================ Krit. 9: Korrektur
check('K9 Korrektur: erlaubte und gesperrte Fälle', async () => {
  const { t } = await create(X.id, CFG.gko6(), roster(6), { seed: 99 });
  let s = await state(t.id);
  const g1 = s.by['A-01'];
  await play(g1, g1.a);
  // (a) fertiges Vorrundenmatch drehen
  await h.as(U.A);
  let [row] = await h.q(RPCS.correct_match, [g1.id, 1, 2]);
  eq([row.status, row.wins_a, row.wins_b, row.winner], ['done', 1, 2, g1.b]);
  // (b) offenes Match direkt als Endstand
  [row] = await h.q(RPCS.correct_match, [s.by['A-02'].id, 2, 1]);
  eq([row.status, row.winner], ['done', s.by['A-02'].a]);
  ok(row.started_at && row.finished_at);
  // (c) keine Endstände
  for (const [a, b] of [[1, 1], [2, 2], [3, 0], [-1, 2], [0, 0], [null, 2]]) eq(await call(U.A, 'correct_match', [g1.id, a, b]), 'bad_result', `${a}:${b}`);
  eq(await call(U.B, 'correct_match', [g1.id, 2, 0]), 'not_lead');
  eq(await call(U.A, 'correct_match', [s.by.HF1.id, 2, 0]), 'match_not_ready');
  await playPrelim(t.id);
  s = await state(t.id);
  await h.as(U.A);
  await h.q(RPCS.seed_ko, [t.id, J(T.koSeeds(s.cfg, s.players, s.matches))]);
  // (d) Vorrunde nach gesetzter K.O.-Phase
  eq(await call(U.A, 'correct_match', [g1.id, 2, 0]), 'dependent_started');
  s = await state(t.id);
  const hf1 = s.by.HF1;
  await play(hf1, hf1.a);
  // (e) K.O.-Match, abhängige offen ohne Partie ⇒ erlaubt, Plätze umgesetzt
  await h.as(U.A);
  [row] = await h.q(RPCS.correct_match, [hf1.id, 0, 2]);
  eq(row.winner, hf1.b);
  s = await state(t.id);
  eq([s.by.F.a, s.by.P3.a], [hf1.b, hf1.a]);
  // (f) abhängiges Match hat eine Partie ⇒ gesperrt
  await play(s.by.HF2, s.by.HF2.a);
  s = await state(t.id);
  await h.as(U.B);
  await h.q(RPCS.report_game, [s.by.F.id, s.by.F.a, 0]);
  eq(await call(U.A, 'correct_match', [hf1.id, 2, 0]), 'dependent_started');
  eq(await call(U.A, 'correct_match', [s.by.HF2.id, 0, 2]), 'dependent_started', 'P3 bzw. F schon begonnen');
  // (g) offenes P3 per Korrektur beenden, F zu Ende ⇒ Turnier done; danach F korrigieren ⇒ winner_member nachgezogen
  await h.as(U.A);
  await h.q(RPCS.correct_match, [s.by.P3.id, 2, 0]);
  s = await state(t.id);
  eq(s.t.status, 'running');
  await play(s.by.F, s.by.F.a);
  s = await state(t.id);
  eq([s.t.status, s.t.winner_member], ['done', s.by.F.a]);
  await h.as(U.A);
  [row] = await h.q(RPCS.correct_match, [s.by.F.id, 1, 2]);
  s = await state(t.id);
  eq([s.t.status, s.t.winner_member, row.winner], ['done', s.by.F.b, s.by.F.b]);
  eq(await call(U.A, 'correct_match', [s.by.HF2.id, 0, 2]), 'dependent_started');
  eq(await call(U.B, 'report_game', [s.by.F.id, s.by.F.a, 3]), 'tournament_done');
});

// ================================================================ Krit. 10: Schweizer Ablauf
check('K10 Schweizer n = 5, 3 Runden, cut 2: Runden per swissPairings ohne Wiederholung, Freilos nie doppelt, Finale bis done', async () => {
  const { t } = await create(X.id, CFG.swiss5, roster(5), { seed: 10 });
  let s = await state(t.id);
  eq(s.matches.filter((m) => m.stage === 'swiss').map((m) => [m.slot, m.status]), [['S1-1', 'open'], ['S1-2', 'open'], ['S1-3', 'bye']]);
  eq(s.by['S1-3'].a, s.lot[5]);
  eq(await call(U.A, 'add_swiss_round', [t.id, 2, J([[s.lot[1], s.lot[3]], [s.lot[2], s.lot[5]], [s.lot[4], null]])]), 'bad_round', 'Runde 1 offen');
  await playPrelim(t.id, { stage: 'swiss' });
  s = await state(t.id);
  eq(await call(U.A, 'add_swiss_round', [t.id, 3, J([])]), 'bad_round', 'Runde übersprungen');
  eq(await call(U.A, 'seed_ko', [t.id, J({ 'rank:*:1': s.lot[1], 'rank:*:2': s.lot[2] })]), 'prelim_open', 'Runden fehlen');
  eq(await call(U.A, 'add_swiss_round', [t.id, 2, J([[s.lot[1], s.lot[2]], [s.lot[3], s.lot[5]], [s.lot[4], null]])]), 'bad_pairs', 'Wiederholungspaar');
  eq(await call(U.A, 'add_swiss_round', [t.id, 2, J([[s.lot[1], s.lot[3]], [s.lot[2], s.lot[4]], [s.lot[5], null]])]), 'bad_pairs', 'zweites Freilos');
  eq(await call(U.A, 'add_swiss_round', [t.id, 2, J([[s.lot[1], s.lot[3]], [s.lot[2], s.lot[5]]])]), 'bad_pairs', 'Spieler fehlt');
  eq(await call(U.A, 'add_swiss_round', [t.id, 2, J([[s.lot[1], s.lot[3]], [s.lot[2], s.lot[5]], [s.lot[4], s.lot[4]]])]), 'bad_pairs');
  eq(await call(U.A, 'add_swiss_round', [t.id, 2, J([[s.lot[1], 'x'], [s.lot[2], s.lot[5]], [s.lot[4], null]])]), 'bad_pairs');
  for (const r of [2, 3]) {
    s = await state(t.id);
    const pairs = T.swissPairings(s.players, s.matches, r);
    ok(pairs, `Runde ${r} paarbar`);
    await h.as(U.A);
    await h.q(RPCS.add_swiss_round, [t.id, r, J(pairs)]);
    s = await state(t.id);
    eq(s.matches.filter((m) => m.round === r && m.stage === 'swiss').map((m) => m.slot), pairs.map((_, i) => `S${r}-${i + 1}`));
    if (r === 2) eq(await call(U.A, 'correct_match', [s.by['S1-1'].id, 0, 2]), 'dependent_started', 'spätere Runde existiert');
    await playPrelim(t.id, { stage: 'swiss', round: r });
  }
  s = await state(t.id);
  const sw = s.matches.filter((m) => m.stage === 'swiss');
  const pairs = sw.filter((m) => m.b).map((m) => [m.a, m.b].sort().join('|'));
  eq(new Set(pairs).size, pairs.length, 'kein Paar doppelt');
  const byes = sw.filter((m) => m.status === 'bye').map((m) => m.a);
  eq(new Set(byes).size, 3, 'drei verschiedene Freilose');
  eq(await call(U.A, 'add_swiss_round', [t.id, 4, J([])]), 'bad_round', 'mehr als swiss_rounds');
  const seeds = T.koSeeds(s.cfg, s.players, s.matches);
  eq(Object.keys(seeds).sort(), ['rank:*:1', 'rank:*:2']);
  eq(await call(U.A, 'seed_ko', [t.id, J(seeds)]), null);
  s = await state(t.id);
  eq([s.by.F.a, s.by.F.b], [seeds['rank:*:1'], seeds['rank:*:2']]);
  await play(s.by.F, s.by.F.b, 1);
  s = await state(t.id);
  eq([s.t.status, s.t.winner_member], ['done', seeds['rank:*:2']]);
});

// ================================================================ Krit. 11: Aufräumpfade
check('K11 remove_member: Platzhalter mit Turnierhistorie wird markiert statt gelöscht; ohne Historie gelöscht; danach nicht mehr wählbar', async () => {
  await h.su();
  ok((await h.q('select count(*)::int n from tournament_players where member_id = $1', [mem.p1]))[0].n > 0, 'p1 hat Turnierhistorie');
  eq((await h.q('select count(*)::int n from game_players where member_id = $1', [mem.p1]))[0].n, 0, 'p1 ohne Spielhistorie');
  await h.as(U.A);
  const [{ member_removal_check: c1 }] = await h.q('select member_removal_check($1)', [mem.p1]);
  eq(c1.mode, 'mark');
  const [{ member_removal_check: c6 }] = await h.q('select member_removal_check($1)', [mem.p6]);
  eq(c6.mode, 'delete', 'Kontrolle: ohne Historie löschbar');
  eq(await h.err(`select remove_member($1, 'delete')`, [mem.p1]), 'member_state_changed', 'Modus delete wird abgelehnt wie bei Spielhistorie');
  const before1 = await h.q('select * from tournament_players where member_id = $1 order by tournament_id', [mem.p1]);
  const [{ remove_member: r1 }] = await h.q(`select remove_member($1, 'mark')`, [mem.p1]);
  eq(r1.result, 'marked');
  eq(await h.q('select * from tournament_players where member_id = $1 order by tournament_id', [mem.p1]), before1, 'Turnierzeilen unverändert');
  eq(await createErr(X.id, CFG.rr3, [mem.A, mem.B, mem.p1]), 'bad_players', 'entferntes Mitglied nicht wählbar');
});

check('K11 delete_my_account eines Teilnehmers (Gruppe hat weitere Konten): gelingt, Turnierzeilen bleiben', async () => {
  await h.su();
  const tid = mem.done6;
  const before = await state(tid);
  ok(before.players.some((p) => p.member === mem.D), 'D spielte mit');
  await h.as(U.D);
  eq(await h.err('select delete_my_account()'), null);
  const after = await state(tid);
  eq(after.players, before.players);
  eq(after.matches, before.matches);
  eq(after.t, before.t);
  await h.su();
  const [m] = await h.q('select profile_id, display_name from members where id = $1', [mem.D]);
  eq([m.profile_id, m.display_name], [null, 'Ehemaliges Mitglied']);
});

check('K11 delete_playgroup (laufendes + beendetes Turnier) und delete_my_account als letztes Konto (purge) gelingen', async () => {
  // Gruppe Y: ein beendetes Turnier (rr3), dann ein laufendes
  const [tY] = (await h.su(), await h.q('select id from tournaments where playgroup_id = $1', [Y.id]));
  await playPrelim(tY.id, { who: U.C });
  let s = await state(tY.id);
  await h.as(U.C);
  await h.q(RPCS.finish_tournament, [tY.id, T.champion(s.cfg, s.players, s.matches)]);
  await create(Y.id, CFG.rr3, mem.y, { who: U.C, seed: 2 });
  await h.su();
  eq((await h.q('select status from tournaments where playgroup_id = $1 order by status', [Y.id])).map((r) => r.status), ['done', 'running']);
  await h.as(U.C);
  eq(await h.err('select delete_playgroup($1, $2)', [Y.id, 'Y']), null);
  await h.su();
  eq((await h.q('select count(*)::int n from tournaments where playgroup_id = $1', [Y.id]))[0].n, 0);
  eq((await h.q('select count(*)::int n from playgroups where id = $1', [Y.id]))[0].n, 0);
  // Gruppe Z: C einziges Konto ⇒ delete_my_account räumt sie über purge_playgroup ab
  const Z = await h.mkGroup(U.C, 'Z');
  await h.as(U.C);
  const zs = [(await h.q('select my_member_id($1) id', [Z.id]))[0].id];
  for (const k of ['z1', 'z2']) zs.push((await h.q('select * from create_placeholder($1, $2)', [Z.id, k]))[0].id);
  const { t: tz } = await create(Z.id, CFG.rr3, zs, { who: U.C });
  await playPrelim(tz.id, { who: U.C });
  await create(Z.id, CFG.rr3, zs, { who: U.C }).catch(() => null);
  await h.as(U.C);
  eq(await h.err('select delete_my_account()'), null);
  await h.su();
  eq((await h.q('select count(*)::int n from tournaments where playgroup_id = $1', [Z.id]))[0].n, 0);
  eq((await h.q('select count(*)::int n from playgroups where id = $1', [Z.id]))[0].n, 0);
  s = await state(mem.done6);
  eq(s.t.status, 'done', 'Turniere der Gruppe X unberührt');
});

check('K11 delete_tournament: Leitung löscht jederzeit, Kaskade auf Teilnehmer und Matches', async () => {
  const { t } = await create(X.id, CFG.rr3, roster(3), { who: U.B });
  await h.as(U.B);
  await h.q(RPCS.report_game, [(await state(t.id)).matches[0].id, (await state(t.id)).matches[0].a, 0]);
  eq(await call(U.B, 'delete_tournament', [t.id]), null);
  await h.su();
  for (const tb of ['tournaments', 'tournament_players', 'tournament_matches']) {
    eq((await h.q(`select count(*)::int n from ${tb} where ${tb === 'tournaments' ? 'id' : 'tournament_id'} = $1`, [t.id]))[0].n, 0, tb);
  }
});

check('K11 claim_member (Nachtrag 2): Platzhalter mit beendetem + laufendem Turnier geht auf ein Konto über, das schon Mitglied ist; Konflikt im selben Turnier bricht ab', async () => {
  // Gruppe W: B legt an, A tritt bei (A ist damit schon Mitglied, wenn es Tims Code eingibt).
  const W = await h.mkGroup(U.B, 'W');
  await h.as(U.A);
  const [{ id: aW }] = await h.q('select * from join_playgroup($1)', [W.invite_code]);
  await h.as(U.B);
  const bW = (await h.q('select my_member_id($1) id', [W.id]))[0].id;
  const ph = {};
  for (const k of ['Tim', 'w1', 'w2', 'Kim']) [ph[k]] = await h.q('select * from create_placeholder($1, $2)', [W.id, k]);
  const tim = ph.Tim.id;
  const viaB = (lots, seed = 1) => create(W.id, CFG.rr3, lots, { who: U.B, seed });
  /** Alle offenen Vorrunden-Matches: Tim gewinnt, wo er spielt, sonst das kleinere Los. */
  const playTimWins = async (tid, only) => {
    const s = await state(tid);
    const lotOf = Object.fromEntries(s.players.map((p) => [p.member, p.lot]));
    for (const m of s.matches.filter((x) => x.status === 'open' && (!only || only(x)))) {
      await play(m, [m.a, m.b].includes(tim) ? tim : (lotOf[m.a] < lotOf[m.b] ? m.a : m.b));
    }
  };
  const finish = async (tid) => {
    const s = await state(tid);
    await h.as(U.B);
    await h.q(RPCS.finish_tournament, [tid, T.champion(s.cfg, s.players, s.matches)]);
  };
  // 1. Beendet: Tim, w1, w2 — Tim gewinnt alles und das Turnier
  const { t: tDone } = await viaB([tim, ph.w1.id, ph.w2.id]);
  await playTimWins(tDone.id);
  await finish(tDone.id);
  // Leitung: ein Platzhalter legt nie selbst an; die Zeile wird trotzdem umgehängt, deshalb hier direkt gesetzt
  await h.su();
  await h.q('update tournaments set lead_member = $2 where id = $1', [tDone.id, tim]);
  // 2. Beendet: A und Kim im selben Turnier (Konfliktfall)
  const { t: tConf } = await viaB([aW, ph.Kim.id, ph.w1.id]);
  await playTimWins(tConf.id);
  await finish(tConf.id);
  // 3. Laufend: Tim, B, w1 — Tims Match gegen B fertig (Tim Sieger, dort player_b; Los 2), Rest offen
  const { t: tRun } = await viaB([tim, bW, ph.w1.id], 2);
  await playTimWins(tRun.id, (m) => [m.a, m.b].includes(tim) && [m.a, m.b].includes(bW));
  await h.su();
  const refs = async (id) => (await h.q(`select
      (select count(*) from tournament_players where member_id = $1) + (select count(*) from tournament_matches where $1 in (player_a, player_b, winner))
    + (select count(*) from tournaments where $1 in (lead_member, winner_member)) n`, [id]))[0].n;
  const cols = async (id) => (await h.q(`select
      (select count(*) from tournament_players where member_id = $1)::int tp, (select count(*) from tournament_matches where player_a = $1)::int pa,
      (select count(*) from tournament_matches where player_b = $1)::int pb, (select count(*) from tournament_matches where winner = $1)::int w,
      (select count(*) from tournaments where lead_member = $1)::int lead, (select count(*) from tournaments where winner_member = $1)::int win`, [id]))[0];
  const c0 = await cols(tim);
  ok(Object.values(c0).every((n) => n > 0), `Tim steht in allen sechs Spalten: ${J(c0)}`);
  ok((await state(tRun.id)).matches.some((m) => m.status === 'open' && [m.a, m.b].includes(tim)), 'Tim hat noch ein offenes Match');

  // Konfliktfall: A gibt Kims Code ein ⇒ Abbruch, nichts ändert sich
  const memRows = async () => (await h.su(), await h.q('select * from members where id = any($1) order by id', [[aW, ph.Kim.id]]));
  const conf0 = [await memRows(), await state(tConf.id), await cols(ph.Kim.id), await cols(aW)];
  eq(conf0[0].length, 2);
  await h.as(U.A);
  eq(await h.err('select * from claim_member($1)', [ph.Kim.claim_code]), 'claim_tournament_conflict');
  eq([await memRows(), await state(tConf.id), await cols(ph.Kim.id), await cols(aW)], conf0, 'beide Zeilen und das Turnier unverändert');
  eq((await h.q('select claim_code from members where id = $1', [ph.Kim.id]))[0].claim_code, ph.Kim.claim_code, 'Kim behält den Code');

  // Übernahme: A gibt Tims Code ein
  const before = { done: await state(tDone.id), run: await state(tRun.id), conf: await state(tConf.id) };
  const swap = (x) => JSON.parse(J(x).replaceAll(tim, aW));
  await h.as(U.A);
  const [claimed] = await h.q('select * from claim_member($1)', [ph.Tim.claim_code]);
  eq(claimed.id, aW, 'Kontozeile zurück');
  await h.su();
  eq((await h.q('select count(*)::int n from members where id = $1', [tim]))[0].n, 0, 'Platzhalter gelöscht');
  eq(Number(await refs(tim)), 0, 'kein Turnierverweis mehr auf den Platzhalter');
  for (const k of ['done', 'run']) {
    const s = await state(before[k].t.id);
    eq(JSON.parse(J(s)), swap(before[k]), `${k}: alle Zeilen zeigen auf die Kontozeile, sonst unverändert`);
    const b = before[k];
    eq(T.standings('*', s.players, s.matches), swap(T.standings('*', b.players, b.matches)), `${k}: Tabelle unverändert`);
  }
  eq(await state(tConf.id), before.conf, 'Konfliktturnier unberührt');
  const sd = await state(tDone.id);
  eq([sd.t.winner_member, sd.t.lead_member, T.champion(sd.cfg, sd.players, sd.matches)], [aW, aW, aW], 'Sieger und Leitung');
  const c1 = await cols(aW);
  for (const k of Object.keys(c0)) eq(c1[k], c0[k] + conf0[3][k], `Spalte ${k}: Tims Verweise bei A`);
  // Das laufende Turnier geht weiter: offenes Match mit A eintragen
  const open = (await state(tRun.id)).matches.find((m) => m.status === 'open' && [m.a, m.b].includes(aW));
  ok(open, 'offenes Match jetzt mit A');
  eq((await play(open, aW, 0, U.A)).winner, aW);
  // Rechte unverändert (create or replace behält die Grants)
  for (const [role, want] of [['authenticated', true], ['anon', false]]) {
    eq((await h.q(`select has_function_privilege($1, 'public.claim_member(text)', 'execute') x`, [role]))[0].x, want, role);
  }
  ok(!(await h.q(`select has_function_privilege('public', 'public.claim_member(text)', 'execute') x`))[0].x, 'PUBLIC');
  // Körper = sicherheit.sql:158-188 plus der Turnierblock vor der Löschzeile
  const sich = fs.readFileSync(path.join(MIGRATIONS, '20261109000000_sicherheit.sql'), 'utf8').replace(/\r\n/g, '\n');
  const m = sich.match(/create or replace function public\.claim_member\(p_code text\)\nreturns public\.members language plpgsql security definer set search_path = public as \$\$([\s\S]*?)\$\$;/);
  ok(m, 'Fassung in sicherheit.sql gefunden');
  const [{ prosrc }] = await h.q(`select prosrc from pg_proc where proname = 'claim_member'`);
  const src = prosrc.replace(/\r\n/g, '\n');
  ok(/tournament_players/.test(src), 'Turnierblock vorhanden');
  eq(src.replace(/\n  -- Turnierhistorie[\s\S]*?(?=\n  delete from members where id = ph\.id;)/, ''), m[1]);
});

check('Nebenläufigkeit: Sperrreihenfolge Turnier vor Match in allen schreibenden RPCs (Quelltext)', async () => {
  // PGlite hat nur eine Verbindung; die Reihenfolge wird am Quelltext geprüft (Finale und P3 enden parallel).
  await h.su();
  for (const fn of ['swap_tournament_players', 'start_match', 'report_game', 'correct_match', 'seed_ko', 'add_swiss_round', 'finish_tournament', 'delete_tournament']) {
    const [{ prosrc }] = await h.q('select prosrc from pg_proc where proname = $1', [fn]);
    const lock = prosrc.indexOf('_tournament_lock(');
    ok(lock > 0, `${fn} sperrt das Turnier`);
    const upd = prosrc.search(/\b(update|insert|delete)\b/);
    ok(upd === -1 || lock < upd, `${fn}: Sperre vor dem ersten Schreiben`);
    const mlock = prosrc.indexOf('tournament_matches where id = p_match for update');
    ok(mlock === -1 || lock < mlock, `${fn}: Turnier vor Match`);
  }
  const [{ prosrc: l }] = await h.q(`select prosrc from pg_proc where proname = '_tournament_lock'`);
  ok(/from tournaments where id = p_t for update/.test(l));
});
