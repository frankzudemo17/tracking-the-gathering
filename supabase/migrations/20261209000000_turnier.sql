-- ============================================================================
-- Tracking the Gathering · Turniermodus (Spec T1, Welle ttg-turnier, Franco 09.12.2026)
-- Stand: 09.12.2026
--
-- Zweck: Draft-/Sealed-Abende 1 gegen 1 mit 3 bis 8 Mitgliedern einer Playgroup. Eigene Tabellen,
-- zählt nirgends in Commander-Zahlen (games, game_players, game_events, Ratings bleiben unberührt).
--
-- Aufteilung: Der Client (src/game/tournament.js) baut beim Anlegen den vollständigen Plan
-- (Gruppen, alle Matches, K.O.-Gerüst mit Quellen, Freilose aufgelöst) und rechnet Tabellen,
-- Setzliste und Schweizer Paarungen. Der Server prüft Struktur und Rechte, speichert atomar und
-- macht alles, wobei zwei Handys gegeneinander rechnen könnten: Partien zählen (p_expected),
-- Sieger/Verlierer im K.O. weitergeben (win:/lose:), Turnierende.
--
-- Rechte: Tabellen nur lesbar (RLS select für Mitglieder der Gruppe), geschrieben wird nur über
-- die RPCs unten. Leitung = lead_member (wer angelegt hat), ersatzweise jeder Gruppen-Admin.
-- Jedes angemeldete Mitglied (nicht anonym) darf Matches starten und Partien eintragen.
--
-- Nebenläufigkeit: Jede schreibende RPC sperrt ZUERST die Turnierzeile (for update), danach die
-- Matchzeile. Damit laufen alle Schreibvorgänge eines Turniers nacheinander; zwei gleichzeitig
-- endende Matches (Finale und Spiel um Platz 3) sehen einander und setzen das Turnierende genau
-- einmal.
--
-- Fremdschlüssel auf members OHNE Aktion (wie game_players): ein Mitglied mit Turnierhistorie
-- wird beim Entfernen nur markiert bzw. gelöst (_member_deletable erkennt den Verweis), nie samt
-- Historie gelöscht. purge_playgroup löscht deshalb die Turniere der Gruppe zuerst.
-- claim_member hängt beim Zusammenführen (Konto schon Mitglied der Gruppe) auch die
-- Turnierverweise des Platzhalters auf die Kontozeile um (Spec T1 Nachtrag 2, Befund B1).
--
-- Fehler: Maschinenkürzel (die App übersetzt): not_lead, tournament_running_exists,
-- tournament_done, bad_players, bad_config, bad_plan, already_played, match_not_ready,
-- match_done, conflict, prelim_open, bad_seeds, bad_round, bad_pairs, has_ko, not_finished,
-- bad_result, dependent_started, claim_tournament_conflict (claim_member: Platzhalter und
-- Konto spielten im selben Turnier). Dazu wie überall 'Nicht angemeldet' und
-- 'Kein Mitglied dieser Gruppe' (auch für eine unbekannte ID).
--
-- Übergang: keine Bestandszeile ändert sich; ersetzt werden nur purge_playgroup und
-- claim_member (beide nur um Turnierzeilen erweitert). Ohne App-Oberfläche (Paket T2)
-- unsichtbar. Rückwärts: Block am Dateiende.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tabellen
-- ---------------------------------------------------------------------------
create table public.tournaments (
  id            uuid primary key default gen_random_uuid(),
  playgroup_id  uuid not null references public.playgroups (id) on delete cascade,
  lead_member   uuid not null references public.members (id),            -- ohne Aktion
  created_by    uuid not null default auth.uid(),
  format        text not null check (format in ('draft', 'sealed', 'standard', 'anderes')),
  mode          text not null check (mode in ('gko', 'rr', 'swiss', 'ko')),
  groups        smallint not null default 1 check (groups in (1, 2)),
  advance       smallint not null default 0 check (advance in (0, 1, 2, 4)),   -- gko: je Gruppe weiter
  cut           smallint not null default 0 check (cut in (0, 2, 4, 8)),       -- Größe des K.O.-Felds
  swiss_rounds  smallint check (swiss_rounds between 2 and 7),
  bo_prelim     smallint check (bo_prelim in (1, 3, 5, 7)),                    -- null bei mode = 'ko'
  bo_ko         smallint check (bo_ko in (1, 3, 5, 7)),                        -- null ohne K.O.
  third_place   boolean not null default false,
  status        text not null default 'running' check (status in ('running', 'done')),
  winner_member uuid references public.members (id),                         -- ohne Aktion
  created_at    timestamptz not null default now(),
  finished_at   timestamptz
);
-- Ein laufendes Turnier je Playgroup (Franco 09.12.)
create unique index tournaments_one_running on public.tournaments (playgroup_id) where status = 'running';

create table public.tournament_players (
  tournament_id uuid references public.tournaments (id) on delete cascade,
  member_id     uuid not null references public.members (id),            -- ohne Aktion
  lot           smallint not null check (lot between 1 and 8),
  group_label   text check (group_label in ('A', 'B')),
  primary key (tournament_id, member_id),
  unique (tournament_id, lot)
);

create table public.tournament_matches (
  id            uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments (id) on delete cascade,
  slot          text not null,                -- A-01, R-01, S<r>-<i>, VF1..VF4, HF1, HF2, F, P3
  stage         text not null check (stage in ('group', 'swiss', 'ko')),
  round         smallint not null check (round >= 1),
  group_label   text check (group_label in ('A', 'B')),
  player_a      uuid references public.members (id),                     -- ohne Aktion, null = noch offen
  player_b      uuid references public.members (id),                     -- ohne Aktion, null = noch offen
  src_a         text,                         -- Quelle für K.O.-Plätze (rank:/win:/lose:), sonst null
  src_b         text,
  best_of       smallint not null check (best_of in (1, 3, 5, 7)),
  wins_a        smallint not null default 0,
  wins_b        smallint not null default 0,
  status        text not null default 'open' check (status in ('open', 'running', 'done', 'bye')),
  winner        uuid references public.members (id),                     -- ohne Aktion
  started_at    timestamptz,
  finished_at   timestamptz,
  updated_at    timestamptz not null default now(),
  unique (tournament_id, slot),
  check (player_a is null or player_b is null or player_a <> player_b),
  check (wins_a >= 0 and wins_b >= 0 and wins_a <= (best_of + 1) / 2 and wins_b <= (best_of + 1) / 2),
  check (winner is null or winner = player_a or winner = player_b)
);

-- ---------------------------------------------------------------------------
-- 2. RLS: nur lesen (Mitglieder der Turniergruppe); geschrieben wird nur über die RPCs
-- ---------------------------------------------------------------------------
alter table public.tournaments enable row level security;
alter table public.tournament_players enable row level security;
alter table public.tournament_matches enable row level security;

create policy tournaments_select on public.tournaments for select using (public.is_group_member(playgroup_id));
create policy tournament_players_select on public.tournament_players for select using (
  exists (select 1 from public.tournaments t where t.id = tournament_id and public.is_group_member(t.playgroup_id)));
create policy tournament_matches_select on public.tournament_matches for select using (
  exists (select 1 from public.tournaments t where t.id = tournament_id and public.is_group_member(t.playgroup_id)));

-- Keine Schreibrechte für Client-Rollen (auch kein truncate, das RLS umginge)
revoke all on public.tournaments, public.tournament_players, public.tournament_matches from anon, authenticated;
grant select on public.tournaments, public.tournament_players, public.tournament_matches to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Realtime (Turnierseite läuft live mit)
-- ---------------------------------------------------------------------------
alter publication supabase_realtime add table public.tournaments, public.tournament_matches;

-- ---------------------------------------------------------------------------
-- 4. Hilfen
-- ---------------------------------------------------------------------------
-- Leitung: wer angelegt hat, ersatzweise jeder Gruppen-Admin
create or replace function public.is_tournament_lead(p_t uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from tournaments t where t.id = p_t
                 and (public.my_member_id(t.playgroup_id) = t.lead_member or public.is_group_admin(t.playgroup_id)));
$$;

-- Anmeldung, Turnierzeile sperren (for update), Mitgliedschaft, ggf. Leitung. Intern.
create or replace function public._tournament_lock(p_t uuid, p_lead boolean)
returns public.tournaments language plpgsql security definer set search_path = public as $$
declare t tournaments;
begin
  if auth.uid() is null or public.is_anon_user() then raise exception 'Nicht angemeldet'; end if;
  select * into t from tournaments where id = p_t for update;
  if t.id is null or not public.is_group_member(t.playgroup_id) then raise exception 'Kein Mitglied dieser Gruppe'; end if;
  if p_lead and not public.is_tournament_lead(t.id) then raise exception 'not_lead'; end if;
  return t;
end $$;

-- Kombinationsregeln wie validateConfig (src/game/tournament.js). Intern.
create or replace function public._tournament_config_ok(
  n int, p_mode text, p_groups int, p_adv int, p_cut int, p_sr int, p_bop int, p_bok int, p_tp boolean)
returns boolean language plpgsql immutable set search_path = public as $$
begin
  if n is null or n not between 3 and 8 then return false; end if;
  if p_mode is null or p_mode not in ('gko', 'rr', 'swiss', 'ko') then return false; end if;
  if p_groups is null or p_adv is null or p_cut is null or p_tp is null then return false; end if;
  if p_mode = 'gko' then
    if p_groups not in (1, 2) or (p_groups = 2 and n < 6) then return false; end if;
    if p_groups = 2 and p_adv not in (1, 2) then return false; end if;
    if p_groups = 1 and (p_adv not in (2, 4) or (p_adv = 4 and n < 5)) then return false; end if;
    if p_cut <> p_groups * p_adv then return false; end if;
  elsif p_groups <> 1 or p_adv <> 0 then return false;
  end if;
  if p_mode in ('rr', 'swiss') and (p_cut not in (0, 2, 4) or (p_cut = 4 and n < 5)) then return false; end if;
  if p_mode = 'swiss' then
    -- Höchstzahl Runden = ceil(log2 n): n = 4 ⇒ 2, n = 5..8 ⇒ 3 (wie swissMaxRounds der Engine).
    -- Mit mehr Runden kann eine Runde ohne Wiederholungspaar unmöglich werden.
    if n < 4 or p_sr is null or p_sr < 2 or p_sr > (case when n <= 4 then 2 else 3 end) then return false; end if;
  elsif p_sr is not null then return false;
  end if;
  if p_mode = 'ko' then
    if p_cut <> (case when n <= 4 then 4 else 8 end) or p_bop is not null then return false; end if;
  elsif p_bop is null or p_bop not in (1, 3, 5, 7) then return false;
  end if;
  if p_cut = 0 then
    if p_bok is not null then return false; end if;
  elsif p_bok is null or p_bok not in (1, 3, 5, 7) then return false;
  end if;
  -- Spiel um Platz 3 nur mit einem Halbfinale aus zwei echten Matches
  if p_tp and not (p_cut = 8 or (p_cut = 4 and (p_mode <> 'ko' or n = 4))) then return false; end if;
  return true;
end $$;

-- Mitglied mit Los l in Turnier p_t (null, wenn es das Los nicht gibt). Intern.
create or replace function public._tournament_lot(p_t uuid, l int)
returns uuid language sql stable security definer set search_path = public as $$
  select member_id from tournament_players where tournament_id = p_t and lot = l;
$$;

-- Erwartetes K.O.-Gerüst eines frisch angelegten Turniers (Vorlagen der Engine buildPlan):
-- Slot, Quellen, eingesetzte Spieler, Status. Intern.
create or replace function public._tournament_ko_template(p_t uuid, p_mode text, p_groups int, p_cut int, p_tp boolean, n int)
returns table (slot text, src_a text, src_b text, player_a uuid, player_b uuid, status text)
language plpgsql stable security definer set search_path = public as $$
declare
  two constant boolean := p_mode = 'gko' and p_groups = 2;
begin
  if p_mode = 'ko' then
    -- erste Runde direkt nach Los; Los > n ⇒ Freilos, dessen Sieger (kleineres Los) schon eingesetzt ist
    return query
      select v.s, null::text, null::text, public._tournament_lot(p_t, v.la), public._tournament_lot(p_t, v.lb),
             case when v.lb > n then 'bye' else 'open' end
      from (values ('VF1', 1, 8), ('VF2', 4, 5), ('VF3', 2, 7), ('VF4', 3, 6)) v(s, la, lb) where p_cut = 8
      union all
      select v.s, null::text, null::text, public._tournament_lot(p_t, v.la), public._tournament_lot(p_t, v.lb),
             case when v.lb > n then 'bye' else 'open' end
      from (values ('HF1', 1, 4), ('HF2', 2, 3)) v(s, la, lb) where p_cut = 4;
    if p_cut = 8 then
      return query values
        ('HF1', 'win:VF1', 'win:VF2', case when n < 8 then public._tournament_lot(p_t, 1) end, null::uuid, 'open'),
        ('HF2', 'win:VF3', 'win:VF4', case when n < 7 then public._tournament_lot(p_t, 2) end,
                                      case when n < 6 then public._tournament_lot(p_t, 3) end, 'open');
    end if;
    return query values ('F', 'win:HF1', 'win:HF2', case when p_cut = 4 and n < 4 then public._tournament_lot(p_t, 1) end, null::uuid, 'open');
  elsif p_cut = 2 then
    return query values ('F', case when two then 'rank:A:1' else 'rank:*:1' end, case when two then 'rank:B:1' else 'rank:*:2' end,
                         null::uuid, null::uuid, 'open');
  elsif p_cut = 4 then
    return query values
      ('HF1', case when two then 'rank:A:1' else 'rank:*:1' end, case when two then 'rank:B:2' else 'rank:*:4' end, null::uuid, null::uuid, 'open'),
      ('HF2', case when two then 'rank:B:1' else 'rank:*:2' end, case when two then 'rank:A:2' else 'rank:*:3' end, null::uuid, null::uuid, 'open'),
      ('F', 'win:HF1', 'win:HF2', null::uuid, null::uuid, 'open');
  end if;
  if p_tp then
    return query values ('P3', 'lose:HF1', 'lose:HF2', null::uuid, null::uuid, 'open');
  end if;
end $$;

-- Nach einem fertigen Match: Sieger/Verlierer an win:/lose:-Plätze weitergeben (nur in diesem
-- Turnier), danach Turnierende prüfen (Modi mit K.O.: alles fertig ⇒ done, Sieger von F). Intern.
create or replace function public._tournament_advance(m public.tournament_matches)
returns void language plpgsql security definer set search_path = public as $$
declare loser uuid := case when m.winner = m.player_a then m.player_b else m.player_a end;
begin
  update tournament_matches set player_a = m.winner, updated_at = now()
  where tournament_id = m.tournament_id and src_a = 'win:' || m.slot;
  update tournament_matches set player_b = m.winner, updated_at = now()
  where tournament_id = m.tournament_id and src_b = 'win:' || m.slot;
  update tournament_matches set player_a = loser, updated_at = now()
  where tournament_id = m.tournament_id and src_a = 'lose:' || m.slot;
  update tournament_matches set player_b = loser, updated_at = now()
  where tournament_id = m.tournament_id and src_b = 'lose:' || m.slot;
  if exists (select 1 from tournament_matches where tournament_id = m.tournament_id and stage = 'ko')
     and not exists (select 1 from tournament_matches where tournament_id = m.tournament_id and status not in ('done', 'bye')) then
    update tournaments set status = 'done', finished_at = now(),
      winner_member = (select x.winner from tournament_matches x where x.tournament_id = m.tournament_id and x.slot = 'F')
    where id = m.tournament_id and status = 'running';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 5. RPCs
-- ---------------------------------------------------------------------------
-- 5.1 Turnier anlegen (Plan aus buildPlan, alles in einer Transaktion)
-- p_config  { mode, groups, advance, cut, swissRounds, boPrelim, boKo, thirdPlace }
-- p_players [{ member, lot, group }]
-- p_matches [{ slot, stage, round, group, a, b, srcA, srcB, bestOf, status, winsA, winsB, winner }]
create or replace function public.create_tournament(p_group uuid, p_format text, p_config jsonb, p_players jsonb, p_matches jsonb)
returns public.tournaments language plpgsql security definer set search_path = public as $$
declare
  t tournaments;
  me uuid;
  n int;
  c_mode text; c_groups int; c_adv int; c_cut int; c_sr int; c_bop int; c_bok int; c_tp boolean;
  two boolean;
  bad boolean;
begin
  if auth.uid() is null or public.is_anon_user() then raise exception 'Nicht angemeldet'; end if;
  if p_group is null or not public.is_group_member(p_group) then raise exception 'Kein Mitglied dieser Gruppe'; end if;
  me := public.my_member_id(p_group);
  if exists (select 1 from tournaments where playgroup_id = p_group and status = 'running') then
    raise exception 'tournament_running_exists';
  end if;

  -- Config
  if p_format is null or p_format not in ('draft', 'sealed', 'standard', 'anderes')
     or p_config is null or jsonb_typeof(p_config) <> 'object' then
    raise exception 'bad_config';
  end if;
  begin
    c_mode := p_config ->> 'mode';
    c_groups := coalesce((p_config ->> 'groups')::int, 1);
    c_adv := coalesce((p_config ->> 'advance')::int, 0);
    c_cut := coalesce((p_config ->> 'cut')::int, 0);
    c_sr := (p_config ->> 'swissRounds')::int;
    c_bop := (p_config ->> 'boPrelim')::int;
    c_bok := (p_config ->> 'boKo')::int;
    c_tp := coalesce((p_config ->> 'thirdPlace')::boolean, false);
  exception when others then
    raise exception 'bad_config';
  end;
  if p_players is null or jsonb_typeof(p_players) <> 'array' then raise exception 'bad_players'; end if;
  n := jsonb_array_length(p_players);
  if n not between 3 and 8 then raise exception 'bad_players'; end if;
  if not public._tournament_config_ok(n, c_mode, c_groups, c_adv, c_cut, c_sr, c_bop, c_bok, c_tp) then
    raise exception 'bad_config';
  end if;
  two := c_mode = 'gko' and c_groups = 2;

  -- Turnier
  begin
    insert into tournaments (playgroup_id, lead_member, format, mode, groups, advance, cut, swiss_rounds,
                             bo_prelim, bo_ko, third_place)
    values (p_group, me, p_format, c_mode, c_groups, c_adv, c_cut, c_sr, c_bop, c_bok, c_tp)
    returning * into t;
  exception when unique_violation then
    raise exception 'tournament_running_exists';  -- gleichzeitiges zweites Anlegen
  end;

  -- Teilnehmer: 3..8 verschiedene aktive Mitglieder der Gruppe, Lose genau 1..n,
  -- Gruppe nur bei gko mit zwei Gruppen (Größen = splitGroups(n, 2))
  begin
    insert into tournament_players (tournament_id, member_id, lot, group_label)
    select t.id, (x ->> 'member')::uuid, (x ->> 'lot')::int, x ->> 'group'
    from jsonb_array_elements(p_players) x;
  exception when others then
    raise exception 'bad_players';
  end;
  select count(*) <> n
         or count(*) filter (where m.id is null or m.removed_at is not null or m.playgroup_id <> p_group) > 0
         or min(p.lot) <> 1 or max(p.lot) <> n
         or (two and (count(*) filter (where p.group_label = 'A') <> (n + 1) / 2
                      or count(*) filter (where p.group_label = 'B') <> n / 2))
         or (not two and count(p.group_label) > 0)
    into bad
  from tournament_players p left join members m on m.id = p.member_id
  where p.tournament_id = t.id;
  if bad then raise exception 'bad_players'; end if;

  -- Matches speichern, dann Struktur prüfen (ein Fehler rollt alles zurück)
  if p_matches is null or jsonb_typeof(p_matches) <> 'array' then raise exception 'bad_plan'; end if;
  begin
    insert into tournament_matches (tournament_id, slot, stage, round, group_label, player_a, player_b, src_a, src_b,
                                    best_of, status, wins_a, wins_b, winner)
    select t.id, x ->> 'slot', x ->> 'stage', (x ->> 'round')::int, x ->> 'group', (x ->> 'a')::uuid, (x ->> 'b')::uuid,
           x ->> 'srcA', x ->> 'srcB', (x ->> 'bestOf')::int, x ->> 'status',
           coalesce((x ->> 'winsA')::int, 0), coalesce((x ->> 'winsB')::int, 0), (x ->> 'winner')::uuid
    from jsonb_array_elements(p_matches) x;
  exception when others then
    raise exception 'bad_plan';
  end;

  -- je Zeile: Status open/bye, Siege, Spieler sind Teilnehmer, Best of je Phase, Phase passt zum Modus
  if exists (
    select 1 from tournament_matches m
    where m.tournament_id = t.id and not (
      m.status in ('open', 'bye')
      and (m.status <> 'bye' or (m.player_a is not null and m.player_b is null and m.src_a is null and m.src_b is null
                                 and m.winner = m.player_a and m.wins_a = (m.best_of + 1) / 2 and m.wins_b = 0
                                 and m.stage in ('swiss', 'ko')))
      and (m.status <> 'open' or (m.wins_a = 0 and m.wins_b = 0 and m.winner is null
                                  and (m.src_a is not null or m.player_a is not null)
                                  and (m.src_b is not null or m.player_b is not null)))
      and (m.player_a is null or exists (select 1 from tournament_players p where p.tournament_id = t.id and p.member_id = m.player_a))
      and (m.player_b is null or exists (select 1 from tournament_players p where p.tournament_id = t.id and p.member_id = m.player_b))
      and m.best_of is not distinct from case when m.stage = 'ko' then c_bok else c_bop end
      and case m.stage
        when 'group' then c_mode in ('gko', 'rr') and m.src_a is null and m.src_b is null
          and m.player_a is not null and m.player_b is not null
          and m.group_label is not distinct from case when two then substr(m.slot, 1, 1) end
          and m.slot ~ ('^' || coalesce(m.group_label, 'R') || '-[0-9]{2}$')
          and exists (select 1 from tournament_players p where p.tournament_id = t.id and p.member_id = m.player_a
                      and p.group_label is not distinct from m.group_label)
          and exists (select 1 from tournament_players p where p.tournament_id = t.id and p.member_id = m.player_b
                      and p.group_label is not distinct from m.group_label)
        when 'swiss' then c_mode = 'swiss' and m.round = 1 and m.group_label is null and m.src_a is null and m.src_b is null
          and m.slot ~ '^S1-[1-9][0-9]*$'
        when 'ko' then m.group_label is null
        else false end)
  ) then
    raise exception 'bad_plan';
  end if;

  -- Gruppen: jedes Paar einer Gruppe genau einmal
  if c_mode in ('gko', 'rr') and exists (
    select 1 from (select distinct group_label g from tournament_players where tournament_id = t.id) gs
    where (select count(*) from tournament_players p where p.tournament_id = t.id and p.group_label is not distinct from gs.g)
            * ((select count(*) from tournament_players p where p.tournament_id = t.id and p.group_label is not distinct from gs.g) - 1) / 2
          is distinct from
          (select count(distinct least(m.player_a, m.player_b)::text || '|' || greatest(m.player_a, m.player_b)::text)
           from tournament_matches m where m.tournament_id = t.id and m.stage = 'group' and m.group_label is not distinct from gs.g)
       or (select count(*) from tournament_matches m where m.tournament_id = t.id and m.stage = 'group'
           and m.group_label is not distinct from gs.g)
          <> (select count(*) from tournament_players p where p.tournament_id = t.id and p.group_label is not distinct from gs.g)
             * ((select count(*) from tournament_players p where p.tournament_id = t.id and p.group_label is not distinct from gs.g) - 1) / 2
  ) then
    raise exception 'bad_plan';
  end if;

  -- Schweizer Runde 1: jeder Teilnehmer genau einmal, Slots S1-1..S1-k lückenlos, Freilos nur bei ungeradem n
  if c_mode = 'swiss' then
    select (select count(*) from tournament_matches m where m.tournament_id = t.id and m.stage = 'swiss') <> (n + 1) / 2
        or (select count(*) from tournament_matches m where m.tournament_id = t.id and m.stage = 'swiss' and m.status = 'bye') <> n % 2
        or (select count(distinct x) from (
              select m.player_a x from tournament_matches m where m.tournament_id = t.id and m.stage = 'swiss'
              union all select m.player_b from tournament_matches m where m.tournament_id = t.id and m.stage = 'swiss' and m.player_b is not null) u) <> n
        or (select count(*) from (
              select m.player_a x from tournament_matches m where m.tournament_id = t.id and m.stage = 'swiss'
              union all select m.player_b from tournament_matches m where m.tournament_id = t.id and m.stage = 'swiss' and m.player_b is not null) u) <> n
        or exists (select 1 from tournament_matches m where m.tournament_id = t.id and m.stage = 'swiss'
                   and substr(m.slot, 4)::int not between 1 and (n + 1) / 2)
      into bad;
    if bad then raise exception 'bad_plan'; end if;
  end if;

  -- K.O.: genau das Gerüst der Vorlage (Slots, Quellen, eingesetzte Spieler, Freilose)
  if exists (
    (select m.slot, m.src_a, m.src_b, m.player_a, m.player_b, m.status
     from tournament_matches m where m.tournament_id = t.id and m.stage = 'ko'
     except
     select * from public._tournament_ko_template(t.id, c_mode, c_groups, c_cut, c_tp, n))
    union all
    (select * from public._tournament_ko_template(t.id, c_mode, c_groups, c_cut, c_tp, n)
     except
     select m.slot, m.src_a, m.src_b, m.player_a, m.player_b, m.status
     from tournament_matches m where m.tournament_id = t.id and m.stage = 'ko')
  ) then
    raise exception 'bad_plan';
  end if;

  return t;
end $$;

-- 5.2 Zwei Teilnehmer tauschen (Los, Gruppe, alle Vorkommen in Matches) — nur vor der ersten Partie
create or replace function public.swap_tournament_players(p_t uuid, p_a uuid, p_b uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  t tournaments;
  ra tournament_players;
  rb tournament_players;
begin
  t := public._tournament_lock(p_t, true);
  if t.status <> 'running' then raise exception 'tournament_done'; end if;
  select * into ra from tournament_players where tournament_id = p_t and member_id = p_a;
  select * into rb from tournament_players where tournament_id = p_t and member_id = p_b;
  if ra.member_id is null or rb.member_id is null or p_a = p_b then raise exception 'bad_players'; end if;
  if exists (select 1 from tournament_matches where tournament_id = p_t
             and (status in ('running', 'done') or (status = 'open' and wins_a + wins_b > 0))) then
    raise exception 'already_played';
  end if;
  -- Löschen und neu einfügen: ein Tausch per update stieße an unique (tournament_id, lot)
  delete from tournament_players where tournament_id = p_t and member_id in (p_a, p_b);
  insert into tournament_players (tournament_id, member_id, lot, group_label)
  values (p_t, p_a, rb.lot, rb.group_label), (p_t, p_b, ra.lot, ra.group_label);
  -- eine Anweisung, damit a und b nicht ineinanderlaufen
  update tournament_matches set
    player_a = case player_a when p_a then p_b when p_b then p_a else player_a end,
    player_b = case player_b when p_a then p_b when p_b then p_a else player_b end,
    winner   = case winner   when p_a then p_b when p_b then p_a else winner end,
    updated_at = now()
  where tournament_id = p_t and (player_a in (p_a, p_b) or player_b in (p_a, p_b) or winner in (p_a, p_b));
end $$;

-- 5.3 Match starten (open ⇒ running; running bleibt)
create or replace function public.start_match(p_match uuid)
returns public.tournament_matches language plpgsql security definer set search_path = public as $$
declare
  t tournaments;
  m tournament_matches;
begin
  t := public._tournament_lock((select x.tournament_id from tournament_matches x where x.id = p_match), false);
  select * into m from tournament_matches where id = p_match for update;
  if t.status <> 'running' then raise exception 'tournament_done'; end if;
  if m.status in ('done', 'bye') then raise exception 'match_done'; end if;
  if m.player_a is null or m.player_b is null then raise exception 'match_not_ready'; end if;
  if m.status = 'open' then
    update tournament_matches set status = 'running', started_at = now(), updated_at = now()
    where id = p_match returning * into m;
  end if;
  return m;
end $$;

-- 5.4 Eine gewonnene Partie eintragen. p_expected = Partien, die das Handy schon kennt
-- (wins_a + wins_b); weicht der Server ab ⇒ conflict (doppelter Tipp, zweites Handy).
create or replace function public.report_game(p_match uuid, p_winner uuid, p_expected int)
returns public.tournament_matches language plpgsql security definer set search_path = public as $$
declare
  t tournaments;
  m tournament_matches;
  need int;
begin
  t := public._tournament_lock((select x.tournament_id from tournament_matches x where x.id = p_match), false);
  select * into m from tournament_matches where id = p_match for update;
  if t.status <> 'running' then raise exception 'tournament_done'; end if;
  if m.status in ('done', 'bye') then raise exception 'match_done'; end if;
  if m.player_a is null or m.player_b is null then raise exception 'match_not_ready'; end if;
  if p_winner is null or p_winner not in (m.player_a, m.player_b) then raise exception 'bad_result'; end if;
  if p_expected is null or m.wins_a + m.wins_b <> p_expected then raise exception 'conflict'; end if;
  need := (m.best_of + 1) / 2;
  update tournament_matches set
    wins_a = wins_a + case when p_winner = player_a then 1 else 0 end,
    wins_b = wins_b + case when p_winner = player_b then 1 else 0 end,
    status = 'running', started_at = coalesce(started_at, now()), updated_at = now()
  where id = p_match returning * into m;
  if m.wins_a = need or m.wins_b = need then
    update tournament_matches set status = 'done', finished_at = now(),
      winner = case when m.wins_a = need then player_a else player_b end
    where id = p_match returning * into m;
    perform public._tournament_advance(m);
  end if;
  return m;
end $$;

-- 5.5 Ergebnis korrigieren (Leitung): nur ein fertiges Endergebnis; Vorrunde nur, solange die
-- K.O.-Phase nicht gesetzt ist bzw. (Schweizer) keine spätere Runde existiert; K.O. nur, solange
-- jedes abhängige Match noch offen ohne Partie ist (dann werden die Plätze umgesetzt).
create or replace function public.correct_match(p_match uuid, p_wins_a int, p_wins_b int)
returns public.tournament_matches language plpgsql security definer set search_path = public as $$
declare
  t tournaments;
  m tournament_matches;
  need int;
begin
  t := public._tournament_lock((select x.tournament_id from tournament_matches x where x.id = p_match), true);
  select * into m from tournament_matches where id = p_match for update;
  if m.status = 'bye' then raise exception 'bad_result'; end if;
  if m.player_a is null or m.player_b is null then raise exception 'match_not_ready'; end if;
  need := (m.best_of + 1) / 2;
  if p_wins_a is null or p_wins_b is null or p_wins_a < 0 or p_wins_b < 0
     or not ((p_wins_a = need and p_wins_b < need) or (p_wins_b = need and p_wins_a < need)) then
    raise exception 'bad_result';
  end if;
  -- Ohne K.O. bestimmt finish_tournament den Sieger aus der Tabelle: danach keine Korrektur mehr
  if t.status = 'done' and not exists (select 1 from tournament_matches where tournament_id = t.id and stage = 'ko') then
    raise exception 'tournament_done';
  end if;
  if m.stage in ('group', 'swiss') then
    if exists (select 1 from tournament_matches k where k.tournament_id = t.id and k.stage = 'ko'
               and ((k.src_a like 'rank:%' and k.player_a is not null) or (k.src_b like 'rank:%' and k.player_b is not null)))
       or (m.stage = 'swiss' and exists (select 1 from tournament_matches s where s.tournament_id = t.id
                                         and s.stage = 'swiss' and s.round > m.round)) then
      raise exception 'dependent_started';
    end if;
  elsif exists (select 1 from tournament_matches d where d.tournament_id = t.id
                and (d.src_a in ('win:' || m.slot, 'lose:' || m.slot) or d.src_b in ('win:' || m.slot, 'lose:' || m.slot))
                and not (d.status = 'open' and d.wins_a = 0 and d.wins_b = 0)) then
    raise exception 'dependent_started';
  end if;
  update tournament_matches set wins_a = p_wins_a, wins_b = p_wins_b, status = 'done',
    winner = case when p_wins_a = need then player_a else player_b end,
    started_at = coalesce(started_at, now()), finished_at = coalesce(finished_at, now()), updated_at = now()
  where id = p_match returning * into m;
  perform public._tournament_advance(m);
  if t.status = 'done' and m.slot = 'F' then
    update tournaments set winner_member = m.winner where id = t.id;
  end if;
  return m;
end $$;

-- 5.6 K.O.-Phase setzen (Leitung): p_seeds = { "<rank-Quelle>": member } aus koSeeds
create or replace function public.seed_ko(p_t uuid, p_seeds jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  t tournaments;
  bad boolean;
begin
  t := public._tournament_lock(p_t, true);
  if t.status <> 'running' then raise exception 'tournament_done'; end if;
  if t.mode not in ('gko', 'rr', 'swiss') or t.cut = 0 then raise exception 'bad_config'; end if;
  if exists (select 1 from tournament_matches where tournament_id = p_t and stage in ('group', 'swiss')
             and status not in ('done', 'bye'))
     or (t.mode = 'swiss' and coalesce((select max(round) from tournament_matches where tournament_id = p_t and stage = 'swiss'), 0)
                              < t.swiss_rounds) then
    raise exception 'prelim_open';
  end if;
  if p_seeds is null or jsonb_typeof(p_seeds) <> 'object' then raise exception 'bad_seeds'; end if;
  begin
    with src as (
      select src_a s from tournament_matches where tournament_id = p_t and stage = 'ko' and src_a like 'rank:%'
      union all
      select src_b from tournament_matches where tournament_id = p_t and stage = 'ko' and src_b like 'rank:%'
    ), seed as (
      select e.key k, (e.value #>> '{}')::uuid v, jsonb_typeof(e.value) typ from jsonb_each(p_seeds) e
    )
    select (select array_agg(s order by s) from src) is distinct from (select array_agg(k order by k) from seed)
        or exists (select 1 from seed where typ <> 'string')
        or (select count(distinct v) from seed) <> (select count(*) from seed)
        -- Teilnehmer; rank:A:/rank:B: nur aus der eigenen Gruppe
        or exists (select 1 from seed where not exists (
             select 1 from tournament_players p where p.tournament_id = p_t and p.member_id = seed.v
               and (split_part(seed.k, ':', 2) = '*' or p.group_label = split_part(seed.k, ':', 2))))
        -- noch nichts gesetzt
        or exists (select 1 from tournament_matches where tournament_id = p_t and stage = 'ko'
                   and ((src_a like 'rank:%' and player_a is not null) or (src_b like 'rank:%' and player_b is not null)))
      into bad;
  exception when invalid_text_representation then
    raise exception 'bad_seeds';
  end;
  if bad then raise exception 'bad_seeds'; end if;
  update tournament_matches set player_a = (p_seeds ->> src_a)::uuid, updated_at = now()
  where tournament_id = p_t and stage = 'ko' and src_a like 'rank:%';
  update tournament_matches set player_b = (p_seeds ->> src_b)::uuid, updated_at = now()
  where tournament_id = p_t and stage = 'ko' and src_b like 'rank:%';
end $$;

-- 5.7 Nächste Schweizer Runde anlegen (Leitung): p_pairs = [[a, b], …, [c, null]] aus swissPairings
create or replace function public.add_swiss_round(p_t uuid, p_round int, p_pairs jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  t tournaments;
  n int;
  bad boolean;
begin
  t := public._tournament_lock(p_t, true);
  if t.status <> 'running' then raise exception 'tournament_done'; end if;
  if t.mode <> 'swiss' or p_round is null
     or p_round <> coalesce((select max(round) from tournament_matches where tournament_id = p_t and stage = 'swiss'), 0) + 1
     or p_round > t.swiss_rounds
     or exists (select 1 from tournament_matches where tournament_id = p_t and stage = 'swiss' and status not in ('done', 'bye')) then
    raise exception 'bad_round';
  end if;
  select count(*) into n from tournament_players where tournament_id = p_t;
  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array' then raise exception 'bad_pairs'; end if;
  begin
    with pr as (
      select o i, e, jsonb_typeof(e) typ,
             case when jsonb_typeof(e) = 'array' then jsonb_array_length(e) end len,
             case when jsonb_typeof(e) = 'array' and jsonb_typeof(e -> 0) = 'string' then (e ->> 0)::uuid end a,
             case when jsonb_typeof(e) = 'array' and jsonb_typeof(e -> 1) = 'string' then (e ->> 1)::uuid end b,
             case when jsonb_typeof(e) = 'array' then jsonb_typeof(e -> 1) end btyp
      from jsonb_array_elements(p_pairs) with ordinality x(e, o)
    ), who as (
      select a x from pr union all select b from pr where b is not null
    )
    select exists (select 1 from pr where typ <> 'array' or len <> 2 or a is null or (b is null and btyp <> 'null') or a = b)
        or exists (select 1 from who where not exists (select 1 from tournament_players p where p.tournament_id = p_t and p.member_id = who.x))
        or (select count(*) from who) <> n or (select count(distinct x) from who) <> n
        or (select count(*) from pr where b is null) <> n % 2
        -- Freilos nie doppelt
        or exists (select 1 from pr where b is null and exists (
             select 1 from tournament_matches m where m.tournament_id = p_t and m.status = 'bye' and m.player_a = pr.a))
        -- kein Paar zweimal
        or exists (select 1 from pr where b is not null and exists (
             select 1 from tournament_matches m where m.tournament_id = p_t and m.stage = 'swiss' and m.player_b is not null
               and least(m.player_a, m.player_b) = least(pr.a, pr.b) and greatest(m.player_a, m.player_b) = greatest(pr.a, pr.b)))
      into bad;
  exception when invalid_text_representation then
    raise exception 'bad_pairs';
  end;
  if bad then raise exception 'bad_pairs'; end if;
  insert into tournament_matches (tournament_id, slot, stage, round, player_a, player_b, best_of, status, wins_a, wins_b, winner)
  select p_t, 'S' || p_round || '-' || x.o, 'swiss', p_round, (x.e ->> 0)::uuid, (x.e ->> 1)::uuid, t.bo_prelim,
         case when x.e ->> 1 is null then 'bye' else 'open' end,
         case when x.e ->> 1 is null then (t.bo_prelim + 1) / 2 else 0 end, 0,
         case when x.e ->> 1 is null then (x.e ->> 0)::uuid end
  from jsonb_array_elements(p_pairs) with ordinality x(e, o);
end $$;

-- 5.8 Turnier abschließen (Leitung, nur Modi ohne K.O.): Sieger = Tabellenerster (Engine champion)
create or replace function public.finish_tournament(p_t uuid, p_winner uuid)
returns public.tournaments language plpgsql security definer set search_path = public as $$
declare t tournaments;
begin
  t := public._tournament_lock(p_t, true);
  if t.status <> 'running' then raise exception 'tournament_done'; end if;
  if exists (select 1 from tournament_matches where tournament_id = p_t and stage = 'ko') then raise exception 'has_ko'; end if;
  if exists (select 1 from tournament_matches where tournament_id = p_t and status not in ('done', 'bye'))
     or (t.mode = 'swiss' and coalesce((select max(round) from tournament_matches where tournament_id = p_t and stage = 'swiss'), 0)
                              < t.swiss_rounds) then
    raise exception 'not_finished';
  end if;
  if p_winner is null or not exists (select 1 from tournament_players where tournament_id = p_t and member_id = p_winner) then
    raise exception 'bad_result';
  end if;
  update tournaments set status = 'done', winner_member = p_winner, finished_at = now() where id = p_t returning * into t;
  return t;
end $$;

-- 5.9 Turnier löschen (Leitung, jederzeit; Teilnehmer und Matches per Kaskade)
create or replace function public.delete_tournament(p_t uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._tournament_lock(p_t, true);
  delete from tournaments where id = p_t;
end $$;

-- ---------------------------------------------------------------------------
-- 6. purge_playgroup (20261112000000_konto.sql:79-86): Turniere der Gruppe zuerst löschen
-- (Fremdschlüssel auf members ohne Kaskade), sonst unverändert.
-- ---------------------------------------------------------------------------
create or replace function public.purge_playgroup(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from tournaments where playgroup_id = p_group;
  delete from games where playgroup_id = p_group;
  -- Versionsverweise auf Platzhalter-Decks dieser Gruppe lösen (Decks fallen per Kaskade)
  update decks set version_of = null
  where version_of in (select d.id from decks d join members x on x.id = d.owner_member_id where x.playgroup_id = p_group);
  delete from playgroups where id = p_group;
end $$;

-- ---------------------------------------------------------------------------
-- 7. claim_member (20261109000000_sicherheit.sql:158-188), Spec T1 Nachtrag 2 / Befund B1:
-- Im Zusammenführungs-Zweig (Konto schon Mitglied der Gruppe) vor dem Löschen des Platzhalters
-- auch die Turnierverweise umhängen (Fremdschlüssel ohne Aktion hielten die Zeile sonst fest).
-- Spielten Platzhalter und Konto im selben Turnier, bricht die Übernahme ab und ändert nichts
-- (doppelte Teilnehmerzeile, Match gegen sich selbst). Sonst unverändert; die Rechte bleiben
-- (create or replace behält sie).
-- ---------------------------------------------------------------------------
create or replace function public.claim_member(p_code text)
returns public.members language plpgsql security definer set search_path = public as $$
declare ph members; me members;
begin
  if auth.uid() is null or public.is_anon_user() then raise exception 'Nicht angemeldet'; end if;
  if not public.code_rate_ok() then raise exception 'Zu viele Versuche. Bitte in einer Stunde nochmal.'; end if;
  select * into ph from members where claim_code = upper(trim(p_code)) and profile_id is null;
  if ph.id is null then
    insert into code_attempts (user_id, kind) values (auth.uid(), 'claim');
    return null;
  end if;
  update decks set owner_profile_id = auth.uid(), owner_member_id = null where owner_member_id = ph.id;
  update profiles set avatar_path = coalesce(avatar_path, ph.avatar_path) where id = auth.uid();
  select * into me from members where playgroup_id = ph.playgroup_id and profile_id = auth.uid();
  if me.id is null then
    update members set profile_id = auth.uid(), claimed_at = now(), claim_code = null, role = 'member'
    where id = ph.id returning * into me;
    return me;
  end if;
  update game_players      set member_id     = me.id where member_id     = ph.id;
  update game_players      set eliminated_by = me.id where eliminated_by = ph.id;
  update game_events       set actor  = me.id where actor  = ph.id;
  update game_events       set source = me.id where source = ph.id;
  update game_events       set target = me.id where target = ph.id;
  update player_ratings    set member_id = me.id where member_id = ph.id;
  update deck_salt_ratings set rater_id  = me.id where rater_id  = ph.id;
  update potg_votes        set voter_id  = me.id where voter_id  = ph.id;
  update potg_votes        set voted_for = me.id where voted_for = ph.id;
  -- Turnierhistorie (Spec T1 Nachtrag 2): zuerst Konflikt prüfen (die Ausnahme rollt alles zurück)
  if exists (select 1 from tournament_players x join tournament_players y on y.tournament_id = x.tournament_id
             where x.member_id = ph.id and y.member_id = me.id) then
    raise exception 'claim_tournament_conflict';
  end if;
  update tournament_players set member_id = me.id where member_id = ph.id;
  -- Spieler und Sieger in EINER Anweisung (check: winner = player_a oder player_b)
  update tournament_matches set
    player_a = case when player_a = ph.id then me.id else player_a end,
    player_b = case when player_b = ph.id then me.id else player_b end,
    winner   = case when winner   = ph.id then me.id else winner   end
  where ph.id in (player_a, player_b, winner);
  update tournaments set lead_member   = me.id where lead_member   = ph.id;
  update tournaments set winner_member = me.id where winner_member = ph.id;
  delete from members where id = ph.id;
  return me;
end $$;

-- ---------------------------------------------------------------------------
-- 8. Ausführungsrechte
-- ---------------------------------------------------------------------------
revoke execute on function
  public.create_tournament(uuid, text, jsonb, jsonb, jsonb),
  public.swap_tournament_players(uuid, uuid, uuid),
  public.start_match(uuid),
  public.report_game(uuid, uuid, int),
  public.correct_match(uuid, int, int),
  public.seed_ko(uuid, jsonb),
  public.add_swiss_round(uuid, int, jsonb),
  public.finish_tournament(uuid, uuid),
  public.delete_tournament(uuid),
  public.is_tournament_lead(uuid)
from public, anon;

grant execute on function
  public.create_tournament(uuid, text, jsonb, jsonb, jsonb),
  public.swap_tournament_players(uuid, uuid, uuid),
  public.start_match(uuid),
  public.report_game(uuid, uuid, int),
  public.correct_match(uuid, int, int),
  public.seed_ko(uuid, jsonb),
  public.add_swiss_round(uuid, int, jsonb),
  public.finish_tournament(uuid, uuid),
  public.delete_tournament(uuid),
  public.is_tournament_lead(uuid)
to authenticated;

-- Hilfen ohne eigene Prüfung: für keine Client-Rolle
revoke execute on function
  public._tournament_lock(uuid, boolean),
  public._tournament_config_ok(int, text, int, int, int, int, int, int, boolean),
  public._tournament_lot(uuid, int),
  public._tournament_ko_template(uuid, text, int, int, boolean, int),
  public._tournament_advance(public.tournament_matches),
  public.purge_playgroup(uuid)
from public, anon, authenticated;

-- ============================================================================
-- Rückwärts (zum Zurücknehmen; Zeilen ohne „-- “ ausführen).
-- Preis: alle Turniere gehen verloren. purge_playgroup kehrt zur Fassung aus 20261112000000_konto.sql zurück,
-- claim_member zur Fassung aus 20261109000000_sicherheit.sql (Rechte bleiben).
-- RÜCKWÄRTS-BEGINN
-- create or replace function public.claim_member(p_code text)
-- returns public.members language plpgsql security definer set search_path = public as $$
-- declare ph members; me members;
-- begin
--   if auth.uid() is null or public.is_anon_user() then raise exception 'Nicht angemeldet'; end if;
--   if not public.code_rate_ok() then raise exception 'Zu viele Versuche. Bitte in einer Stunde nochmal.'; end if;
--   select * into ph from members where claim_code = upper(trim(p_code)) and profile_id is null;
--   if ph.id is null then
--     insert into code_attempts (user_id, kind) values (auth.uid(), 'claim');
--     return null;
--   end if;
--   update decks set owner_profile_id = auth.uid(), owner_member_id = null where owner_member_id = ph.id;
--   update profiles set avatar_path = coalesce(avatar_path, ph.avatar_path) where id = auth.uid();
--   select * into me from members where playgroup_id = ph.playgroup_id and profile_id = auth.uid();
--   if me.id is null then
--     update members set profile_id = auth.uid(), claimed_at = now(), claim_code = null, role = 'member'
--     where id = ph.id returning * into me;
--     return me;
--   end if;
--   update game_players      set member_id     = me.id where member_id     = ph.id;
--   update game_players      set eliminated_by = me.id where eliminated_by = ph.id;
--   update game_events       set actor  = me.id where actor  = ph.id;
--   update game_events       set source = me.id where source = ph.id;
--   update game_events       set target = me.id where target = ph.id;
--   update player_ratings    set member_id = me.id where member_id = ph.id;
--   update deck_salt_ratings set rater_id  = me.id where rater_id  = ph.id;
--   update potg_votes        set voter_id  = me.id where voter_id  = ph.id;
--   update potg_votes        set voted_for = me.id where voted_for = ph.id;
--   delete from members where id = ph.id;
--   return me;
-- end $$;
-- create or replace function public.purge_playgroup(p_group uuid)
-- returns void language plpgsql security definer set search_path = public as $$
-- begin
--   delete from games where playgroup_id = p_group;
--   -- Versionsverweise auf Platzhalter-Decks dieser Gruppe lösen (Decks fallen per Kaskade)
--   update decks set version_of = null
--   where version_of in (select d.id from decks d join members x on x.id = d.owner_member_id where x.playgroup_id = p_group);
--   delete from playgroups where id = p_group;
-- end $$;
-- drop function public.delete_tournament(uuid);
-- drop function public.finish_tournament(uuid, uuid);
-- drop function public.add_swiss_round(uuid, int, jsonb);
-- drop function public.seed_ko(uuid, jsonb);
-- drop function public.correct_match(uuid, int, int);
-- drop function public.report_game(uuid, uuid, int);
-- drop function public.start_match(uuid);
-- drop function public.swap_tournament_players(uuid, uuid, uuid);
-- drop function public.create_tournament(uuid, text, jsonb, jsonb, jsonb);
-- drop function public._tournament_advance(public.tournament_matches);
-- drop function public._tournament_ko_template(uuid, text, int, int, boolean, int);
-- drop function public._tournament_lot(uuid, int);
-- drop function public._tournament_config_ok(int, text, int, int, int, int, int, int, boolean);
-- drop function public._tournament_lock(uuid, boolean);
-- drop function public.is_tournament_lead(uuid);
-- alter publication supabase_realtime drop table public.tournaments, public.tournament_matches;
-- drop table public.tournament_matches;
-- drop table public.tournament_players;
-- drop table public.tournaments;
-- RÜCKWÄRTS-ENDE
-- ============================================================================
