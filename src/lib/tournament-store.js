// Turnier-Datenzugriff (Spec T1, Welle ttg-turnier). Ohne Supabase-Import: der Client kommt
// über createTournamentStore(sb) herein (testbar mit Fake-sb).
//
// Rückgaben in Engine-Form (src/game/tournament.js), ergänzt um Felder der DB:
//   Turnier { id, groupId, leadMember, createdBy, format, status, winner, createdAt, finishedAt,
//             mode, groups, advance, cut, swissRounds, boPrelim, boKo, thirdPlace }  — zugleich Config
//   Spieler { member, lot, group }
//   Match   { id, slot, stage, round, group, a, b, srcA, srcB, bestOf, status, winsA, winsB, winner,
//             startedAt, finishedAt, updatedAt }
// Fehler der RPCs: Error mit `code` = Maschinenkürzel (z. B. 'conflict', 'not_lead'); bei Texten
// wie 'Nicht angemeldet' bleibt `code` der Postgres-Code und `message` der Text.
import {
  validateConfig, drawLots, buildPlan, koSeeds, swissPairings, champion, placements,
} from '../game/tournament.js';

const MACHINE = /^[a-z][a-z_]*$/;

function toError(err, what) {
  const msg = err?.message || `${what} fehlgeschlagen`;
  const e = new Error(msg);
  e.code = MACHINE.test(msg) ? msg : err?.code;
  if (err?.code) e.pgCode = err.code;
  return e;
}

function fail(code, details) {
  const e = new Error(code);
  e.code = code;
  if (details) e.details = details;
  return e;
}

const one = (data) => (Array.isArray(data) ? data[0] ?? null : data ?? null);

export function toTournament(r) {
  if (!r) return null;
  return {
    id: r.id, groupId: r.playgroup_id, leadMember: r.lead_member, createdBy: r.created_by, format: r.format,
    mode: r.mode, groups: r.groups, advance: r.advance, cut: r.cut, swissRounds: r.swiss_rounds ?? null,
    boPrelim: r.bo_prelim ?? null, boKo: r.bo_ko ?? null, thirdPlace: !!r.third_place,
    status: r.status, winner: r.winner_member ?? null, createdAt: r.created_at, finishedAt: r.finished_at ?? null,
  };
}

export function toPlayer(r) {
  return { member: r.member_id, lot: r.lot, group: r.group_label ?? null };
}

export function toMatch(r) {
  if (!r) return null;
  return {
    id: r.id, slot: r.slot, stage: r.stage, round: r.round, group: r.group_label ?? null,
    a: r.player_a ?? null, b: r.player_b ?? null, srcA: r.src_a ?? null, srcB: r.src_b ?? null,
    bestOf: r.best_of, status: r.status, winsA: r.wins_a, winsB: r.wins_b, winner: r.winner ?? null,
    startedAt: r.started_at ?? null, finishedAt: r.finished_at ?? null, updatedAt: r.updated_at ?? null,
  };
}

const STAGE = { group: 0, swiss: 0, ko: 1 };
const byPlay = (x, y) => STAGE[x.stage] - STAGE[y.stage] || x.round - y.round || (x.slot < y.slot ? -1 : x.slot > y.slot ? 1 : 0);

export function createTournamentStore(sb, { realtime = sb } = {}) {
  async function rpc(name, params) {
    const res = await sb.rpc(name, params);
    if (res.error) throw toError(res.error, name);
    return res.data;
  }

  async function rows(query, what) {
    const res = await query;
    if (res.error) throw toError(res.error, what);
    return res.data || [];
  }

  /** Teilnehmer und Matches zu Turnierzeilen laden ⇒ Map id → { players, matches }. */
  async function details(ids) {
    const out = new Map(ids.map((id) => [id, { players: [], matches: [] }]));
    if (!ids.length) return out;
    const [ps, ms] = await Promise.all([
      rows(sb.from('tournament_players').select('*').in('tournament_id', ids), 'Teilnehmer laden'),
      rows(sb.from('tournament_matches').select('*').in('tournament_id', ids), 'Matches laden'),
    ]);
    for (const p of ps) out.get(p.tournament_id)?.players.push(toPlayer(p));
    for (const m of ms) out.get(m.tournament_id)?.matches.push(toMatch(m));
    for (const d of out.values()) {
      d.players.sort((x, y) => x.lot - y.lot);
      d.matches.sort(byPlay);
    }
    return out;
  }

  async function load(tRow) {
    if (!tRow) return null;
    const d = (await details([tRow.id])).get(tRow.id);
    return { t: toTournament(tRow), players: d.players, matches: d.matches };
  }

  async function get(id) {
    const [r] = await rows(sb.from('tournaments').select('*').eq('id', id), 'Turnier laden');
    return load(r);
  }

  async function mustGet(id) {
    const s = await get(id);
    if (!s) throw fail('not_found');
    return s;
  }

  return {
    /** Laufendes Turnier der Gruppe oder null. */
    async running(groupId) {
      const [r] = await rows(sb.from('tournaments').select('*').eq('playgroup_id', groupId).eq('status', 'running'), 'Turnier laden');
      return load(r);
    },

    get,

    /** Beendete Turniere, neueste zuerst: [{ t, playerCount, podium: [{ member, place }] (Plätze 1–3) }]. */
    async listDone(groupId) {
      const ts = await rows(sb.from('tournaments').select('*').eq('playgroup_id', groupId).eq('status', 'done')
        .order('finished_at', { ascending: false }), 'Turniere laden');
      const d = await details(ts.map((r) => r.id));
      return ts.map((r) => {
        const t = toTournament(r);
        const { players, matches } = d.get(r.id);
        return { t, playerCount: players.length, podium: placements(t, players, matches).filter((p) => p.place <= 3) };
      });
    },

    /** Lose ziehen (rand injiziert), Config prüfen, Plan bauen, anlegen. Liefert das Turnier. */
    async create(groupId, format, cfg, memberIds, rand) {
      const errs = validateConfig(memberIds.length, cfg);
      if (errs.length) throw fail('bad_config', errs);
      const plan = buildPlan(drawLots(memberIds, rand), cfg);
      const data = await rpc('create_tournament', {
        p_group: groupId, p_format: format, p_config: cfg, p_players: plan.players, p_matches: plan.matches,
      });
      return toTournament(one(data));
    },

    async swap(id, a, b) {
      await rpc('swap_tournament_players', { p_t: id, p_a: a, p_b: b });
    },

    async startMatch(matchId) {
      return toMatch(one(await rpc('start_match', { p_match: matchId })));
    },

    async reportGame(matchId, winner, expected) {
      return toMatch(one(await rpc('report_game', { p_match: matchId, p_winner: winner, p_expected: expected })));
    },

    async correct(matchId, winsA, winsB) {
      return toMatch(one(await rpc('correct_match', { p_match: matchId, p_wins_a: winsA, p_wins_b: winsB })));
    },

    /** K.O.-Phase setzen: Setzliste aus der Engine-Tabelle. */
    async seedKo(id) {
      const { t, players, matches } = await mustGet(id);
      await rpc('seed_ko', { p_t: id, p_seeds: koSeeds(t, players, matches) });
    },

    /** Nächste Schweizer Runde auslosen; ohne Paarung ohne Wiederholung ⇒ Fehler bad_pairs, kein RPC. */
    async nextSwissRound(id) {
      const { players, matches } = await mustGet(id);
      const round = 1 + Math.max(0, ...matches.filter((m) => m.stage === 'swiss').map((m) => m.round));
      const pairs = swissPairings(players, matches, round);
      if (!pairs) throw fail('bad_pairs');
      await rpc('add_swiss_round', { p_t: id, p_round: round, p_pairs: pairs });
      return round;
    },

    /** Turnier ohne K.O. abschließen: Sieger aus der Engine; noch nicht fertig ⇒ not_finished, kein RPC. */
    async finish(id) {
      const { t, players, matches } = await mustGet(id);
      const winner = champion(t, players, matches);
      if (!winner) throw fail('not_finished');
      return toTournament(one(await rpc('finish_tournament', { p_t: id, p_winner: winner })));
    },

    async remove(id) {
      await rpc('delete_tournament', { p_t: id });
    },

    /** Live-Änderungen an Turnier und Matches. Liefert die Abmelde-Funktion. */
    subscribe(id, onChange) {
      const ch = realtime.channel(`tournament:${id}`);
      ch.on('postgres_changes', { event: '*', schema: 'public', table: 'tournaments', filter: `id=eq.${id}` }, (p) => onChange(p));
      ch.on('postgres_changes', { event: '*', schema: 'public', table: 'tournament_matches', filter: `tournament_id=eq.${id}` }, (p) => onChange(p));
      ch.subscribe();
      return () => { realtime.removeChannel(ch); };
    },

    /** Turniere im Profil: { played, won } aus beendeten Turnieren der Gruppe. */
    async profileStats(groupId, memberId) {
      const [ts, ps] = await Promise.all([
        rows(sb.from('tournaments').select('id, winner_member').eq('playgroup_id', groupId).eq('status', 'done'), 'Turniere laden'),
        rows(sb.from('tournament_players').select('tournament_id').eq('member_id', memberId), 'Teilnahmen laden'),
      ]);
      const mine = new Set(ps.map((p) => p.tournament_id));
      const played = ts.filter((t) => mine.has(t.id));
      return { played: played.length, won: played.filter((t) => t.winner_member === memberId).length };
    },
  };
}
