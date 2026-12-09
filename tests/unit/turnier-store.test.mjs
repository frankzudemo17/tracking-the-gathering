// Spec T1 Kriterium 13: Datenzugriff src/lib/tournament-store.js mit Fake-sb.
// Jeder Fall lädt das Modul selbst per import() — die Datei bleibt ohne den Store ladbar und
// jeder Fall schlägt einzeln fehl (Gegenprobe).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../../src/game/tournament.js';

const load = () => import('../../src/lib/tournament-store.js');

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

/**
 * Fake-Supabase: from(table) mit select/eq/in/order/limit (thenable), rpc(name, params) zeichnet
 * auf und antwortet aus `rpc[name]` (Funktion oder Wert; { error } ⇒ Fehlerantwort),
 * channel/removeChannel für subscribe.
 */
function fakeSb(db = {}, { rpc = {} } = {}) {
  const tables = { tournaments: [], tournament_players: [], tournament_matches: [], ...db };
  const calls = [];
  const channels = [];
  const removed = [];
  function from(table) {
    const filters = [];
    let order = null;
    let limit = null;
    const q = {
      select() { return q; },
      eq(col, v) { filters.push((r) => r[col] === v); return q; },
      in(col, vs) { filters.push((r) => vs.includes(r[col])); return q; },
      order(col, { ascending = true } = {}) { order = { col, ascending }; return q; },
      limit(k) { limit = k; return q; },
      then(res, rej) {
        calls.push({ from: table });
        let rows = (tables[table] || []).filter((r) => filters.every((f) => f(r)));
        if (order) {
          rows = [...rows].sort((x, y) => (x[order.col] < y[order.col] ? -1 : x[order.col] > y[order.col] ? 1 : 0) * (order.ascending ? 1 : -1));
        }
        if (limit != null) rows = rows.slice(0, limit);
        return Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null }).then(res, rej);
      },
    };
    return q;
  }
  return {
    tables, calls, channels, removed,
    from,
    rpcs: (name) => calls.filter((c) => c.rpc === name),
    async rpc(name, params) {
      calls.push({ rpc: name, params });
      const r = typeof rpc[name] === 'function' ? rpc[name](params) : rpc[name];
      if (r && r.error) return { data: null, error: r.error };
      return { data: r ?? null, error: null };
    },
    channel(name) {
      const ch = { name, ons: [], subscribed: false };
      ch.on = (type, filter, cb) => { ch.ons.push({ type, filter, cb }); return ch; };
      ch.subscribe = () => { ch.subscribed = true; return ch; };
      channels.push(ch);
      return ch;
    },
    removeChannel(ch) { removed.push(ch); return Promise.resolve('ok'); },
  };
}

const G = 'grp-1';
const M = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'];

/** DB-Zeilen eines Turniers aus einem Engine-Plan (wie der Server sie speichert). */
function rowsFor(id, cfg, plan, { status = 'running', winner = null, finishedAt = null, group = G } = {}) {
  const t = {
    id, playgroup_id: group, lead_member: M[0], created_by: 'u1', format: 'draft', mode: cfg.mode, groups: cfg.groups,
    advance: cfg.advance, cut: cfg.cut, swiss_rounds: cfg.swissRounds, bo_prelim: cfg.boPrelim, bo_ko: cfg.boKo,
    third_place: cfg.thirdPlace, status, winner_member: winner, created_at: '2026-12-09T18:00:00Z', finished_at: finishedAt,
  };
  const players = plan.players.map((p) => ({ tournament_id: id, member_id: p.member, lot: p.lot, group_label: p.group }));
  const matches = plan.matches.map((m, i) => ({
    id: `${id}-m${i}`, tournament_id: id, slot: m.slot, stage: m.stage, round: m.round, group_label: m.group,
    player_a: m.a, player_b: m.b, src_a: m.srcA, src_b: m.srcB, best_of: m.bestOf, wins_a: m.winsA, wins_b: m.winsB,
    status: m.status, winner: m.winner, started_at: null, finished_at: null, updated_at: '2026-12-09T18:00:00Z',
  }));
  return { t, players, matches };
}

/** Vorrunde fertig spielen: kleineres Los gewinnt 2:0 (Bo3). */
function finishPrelim(rows) {
  const lot = Object.fromEntries(rows.players.map((p) => [p.member_id, p.lot]));
  for (const m of rows.matches) {
    if (m.stage === 'ko' || m.status !== 'open') continue;
    const aWins = lot[m.player_a] < lot[m.player_b];
    Object.assign(m, { status: 'done', wins_a: aWins ? 2 : 0, wins_b: aWins ? 0 : 2, winner: aWins ? m.player_a : m.player_b });
  }
}

function db(...sets) {
  return {
    tournaments: sets.map((s) => s.t),
    tournament_players: sets.flatMap((s) => s.players),
    tournament_matches: sets.flatMap((s) => s.matches),
  };
}

test('K13 create: Lose aus injiziertem rand, validateConfig, Plan aus buildPlan an create_tournament', async () => {
  const { createTournamentStore } = await load();
  const cfg = T.recommend(6);
  const row = { id: 't1', playgroup_id: G, mode: 'gko', groups: 2, advance: 2, cut: 4, swiss_rounds: null, bo_prelim: 3, bo_ko: 3, third_place: true, status: 'running' };
  const sb = fakeSb({}, { rpc: { create_tournament: [row] } });
  const store = createTournamentStore(sb);
  const t = await store.create(G, 'draft', cfg, M, prng(42));
  const [c] = sb.rpcs('create_tournament');
  const plan = T.buildPlan(T.drawLots(M, prng(42)), cfg);
  assert.deepEqual(c.params, { p_group: G, p_format: 'draft', p_config: cfg, p_players: plan.players, p_matches: plan.matches });
  assert.equal(t.id, 't1');
  assert.equal(t.thirdPlace, true);
  assert.equal(t.groupId, G);
  // anderer Zufall ⇒ andere Lose
  const sb2 = fakeSb({}, { rpc: { create_tournament: row } });
  await createTournamentStore(sb2).create(G, 'draft', cfg, M, prng(7));
  assert.notDeepEqual(sb2.rpcs('create_tournament')[0].params.p_players, c.params.p_players);
});

test('K13 create: ungültige Config ⇒ Fehler bad_config ohne RPC', async () => {
  const { createTournamentStore } = await load();
  const sb = fakeSb();
  const store = createTournamentStore(sb);
  await assert.rejects(store.create(G, 'draft', { ...T.recommend(5), mode: 'gko', groups: 2, advance: 2, cut: 4 }, M.slice(0, 5), prng(1)),
    (e) => e.code === 'bad_config' && Array.isArray(e.details) && e.details.includes('groups'));
  assert.equal(sb.rpcs('create_tournament').length, 0);
});

test('K13 reportGame reicht p_expected durch und liefert das Match in Engine-Form', async () => {
  const { createTournamentStore } = await load();
  const sb = fakeSb({}, {
    rpc: { report_game: { id: 'x', slot: 'A-01', stage: 'group', round: 1, group_label: 'A', player_a: 'm1', player_b: 'm2', src_a: null, src_b: null, best_of: 3, wins_a: 1, wins_b: 1, status: 'running', winner: null } },
  });
  const m = await createTournamentStore(sb).reportGame('x', 'm2', 1);
  assert.deepEqual(sb.rpcs('report_game')[0].params, { p_match: 'x', p_winner: 'm2', p_expected: 1 });
  assert.deepEqual([m.a, m.b, m.winsA, m.winsB, m.bestOf, m.group, m.status], ['m1', 'm2', 1, 1, 3, 'A', 'running']);
});

test('K13 Fehler der RPCs kommen als Error mit code an (Maschinenkürzel)', async () => {
  const { createTournamentStore } = await load();
  const sb = fakeSb({}, {
    rpc: {
      report_game: { error: { message: 'conflict', code: 'P0001' } },
      start_match: { error: { message: 'Kein Mitglied dieser Gruppe', code: 'P0001' } },
      delete_tournament: { error: { message: 'not_lead', code: 'P0001' } },
    },
  });
  const store = createTournamentStore(sb);
  await assert.rejects(store.reportGame('x', 'm1', 0), (e) => e instanceof Error && e.code === 'conflict');
  await assert.rejects(store.remove('t'), (e) => e.code === 'not_lead');
  await assert.rejects(store.startMatch('x'), (e) => e.message === 'Kein Mitglied dieser Gruppe' && e.code === 'P0001');
});

test('K13 running/get laden Turnier, Teilnehmer und Matches in Engine-Form', async () => {
  const { createTournamentStore } = await load();
  const cfg = T.recommend(6);
  const run = rowsFor('t1', cfg, T.buildPlan(T.drawLots(M, prng(3)), cfg));
  const sb = fakeSb(db(run));
  const store = createTournamentStore(sb);
  const r = await store.running(G);
  assert.equal(r.t.id, 't1');
  assert.deepEqual(r.players, T.buildPlan(T.drawLots(M, prng(3)), cfg).players);
  assert.equal(r.matches.length, 10);
  assert.deepEqual(Object.keys(r.matches[0]).sort(), ['a', 'b', 'bestOf', 'finishedAt', 'group', 'id', 'round', 'slot', 'srcA', 'srcB', 'stage', 'startedAt', 'status', 'updatedAt', 'winner', 'winsA', 'winsB'].sort());
  assert.deepEqual(T.openFor(r.matches, r.players[0].member).length > 0, true);
  assert.equal(await store.running('andere'), null);
  assert.equal((await store.get('t1')).t.mode, 'gko');
  assert.equal(await store.get('fehlt'), null);
});

test('K13 seedKo rechnet koSeeds, nextSwissRound rechnet swissPairings, finish rechnet champion', async () => {
  const { createTournamentStore } = await load();
  const gko = T.recommend(6);
  const g = rowsFor('tg', gko, T.buildPlan(T.drawLots(M, prng(5)), gko));
  finishPrelim(g);
  const swiss = { mode: 'swiss', groups: 1, advance: 0, cut: 0, swissRounds: 3, boPrelim: 3, boKo: null, thirdPlace: false };
  const s = rowsFor('ts', swiss, T.buildPlan(T.drawLots(M.slice(0, 5), prng(6)), swiss), { group: 'g2' });
  finishPrelim(s);
  const sb = fakeSb(db(g, s), { rpc: { finish_tournament: { id: 'ts', status: 'done' } } });
  const store = createTournamentStore(sb);
  await store.seedKo('tg');
  const st = await store.get('tg');
  assert.deepEqual(sb.rpcs('seed_ko')[0].params, { p_t: 'tg', p_seeds: T.koSeeds(st.t, st.players, st.matches) });
  await store.nextSwissRound('ts');
  const ss = await store.get('ts');
  assert.deepEqual(sb.rpcs('add_swiss_round')[0].params, { p_t: 'ts', p_round: 2, p_pairs: T.swissPairings(ss.players, ss.matches, 2) });
  // finish ohne alle Runden ⇒ not_finished ohne RPC
  await assert.rejects(store.finish('ts'), (e) => e.code === 'not_finished');
  assert.equal(sb.rpcs('finish_tournament').length, 0);
});

test('K13 nextSwissRound: keine Paarung ohne Wiederholung ⇒ bad_pairs ohne RPC', async () => {
  const { createTournamentStore } = await load();
  // n = 4: nach drei Runden hat jeder jeden gespielt ⇒ swissPairings liefert für Runde 4 null
  const swiss = { mode: 'swiss', groups: 1, advance: 0, cut: 0, swissRounds: 3, boPrelim: 3, boKo: null, thirdPlace: false };
  const four = ['a', 'b', 'c', 'd'];
  const rows = rowsFor('t4', swiss, T.buildPlan(four.map((member, i) => ({ member, lot: i + 1 })), swiss));
  const add = (slot, round, a, b) => rows.matches.push({ id: slot, tournament_id: 't4', slot, stage: 'swiss', round, group_label: null, player_a: a, player_b: b, src_a: null, src_b: null, best_of: 3, wins_a: 2, wins_b: 0, status: 'done', winner: a });
  finishPrelim(rows);
  add('S2-1', 2, 'a', 'c'); add('S2-2', 2, 'b', 'd');
  add('S3-1', 3, 'a', 'd'); add('S3-2', 3, 'b', 'c');
  const sb = fakeSb(db(rows));
  await assert.rejects(createTournamentStore(sb).nextSwissRound('t4'), (e) => e.code === 'bad_pairs');
  assert.equal(sb.rpcs('add_swiss_round').length, 0);
});

test('K13 RPC-Parameter von swap, startMatch, correct, remove', async () => {
  const { createTournamentStore } = await load();
  const sb = fakeSb({}, { rpc: { start_match: { id: 'x', status: 'running' }, correct_match: { id: 'x', status: 'done' } } });
  const store = createTournamentStore(sb);
  await store.swap('t', 'm1', 'm2');
  assert.equal((await store.startMatch('x')).status, 'running');
  assert.equal((await store.correct('x', 2, 1)).status, 'done');
  await store.remove('t');
  assert.deepEqual(sb.calls.filter((c) => c.rpc).map((c) => [c.rpc, c.params]), [
    ['swap_tournament_players', { p_t: 't', p_a: 'm1', p_b: 'm2' }],
    ['start_match', { p_match: 'x' }],
    ['correct_match', { p_match: 'x', p_wins_a: 2, p_wins_b: 1 }],
    ['delete_tournament', { p_t: 't' }],
  ]);
});

test('K13 profileStats zählt nur beendete Turniere der Gruppe; listDone neueste zuerst mit Platz 1–3', async () => {
  const { createTournamentStore } = await load();
  const rr = { mode: 'rr', groups: 1, advance: 0, cut: 0, swissRounds: null, boPrelim: 3, boKo: null, thirdPlace: false };
  const three = M.slice(0, 3);
  const plan = T.buildPlan(three.map((member, i) => ({ member, lot: i + 1 })), rr);
  const d1 = rowsFor('d1', rr, plan, { status: 'done', winner: 'm1', finishedAt: '2026-12-01T20:00:00Z' });
  const d2 = rowsFor('d2', rr, plan, { status: 'done', winner: 'm2', finishedAt: '2026-12-05T20:00:00Z' });
  const run = rowsFor('r1', rr, plan, { status: 'running' });
  const other = rowsFor('o1', rr, plan, { status: 'done', winner: 'm1', group: 'g9', finishedAt: '2026-12-06T20:00:00Z' });
  finishPrelim(d1); finishPrelim(d2);
  const store = createTournamentStore(fakeSb(db(d1, d2, run, other)));
  assert.deepEqual(await store.profileStats(G, 'm1'), { played: 2, won: 1 });
  assert.deepEqual(await store.profileStats(G, 'm2'), { played: 2, won: 1 });
  assert.deepEqual(await store.profileStats(G, 'm4'), { played: 0, won: 0 });
  const list = await store.listDone(G);
  assert.deepEqual(list.map((x) => x.t.id), ['d2', 'd1']);
  assert.equal(list[0].playerCount, 3);
  assert.deepEqual(list[0].podium, [{ member: 'm1', place: 1 }, { member: 'm2', place: 2 }, { member: 'm3', place: 3 }]);
});

test('K13 subscribe: Kanal tournament:<id>, postgres_changes auf beide Tabellen mit Filter, Abmelden entfernt den Kanal', async () => {
  const { createTournamentStore } = await load();
  const sb = fakeSb();
  const seen = [];
  const off = createTournamentStore(sb).subscribe('t7', (p) => seen.push(p));
  const [ch] = sb.channels;
  assert.equal(ch.name, 'tournament:t7');
  assert.ok(ch.subscribed);
  assert.deepEqual(ch.ons.map((o) => [o.type, o.filter.schema, o.filter.table, o.filter.filter, o.filter.event]), [
    ['postgres_changes', 'public', 'tournaments', 'id=eq.t7', '*'],
    ['postgres_changes', 'public', 'tournament_matches', 'tournament_id=eq.t7', '*'],
  ]);
  ch.ons[1].cb({ table: 'tournament_matches' });
  assert.equal(seen.length, 1);
  off();
  assert.deepEqual(sb.removed, [ch]);
});
