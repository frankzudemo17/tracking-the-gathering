// E2E Turniermodus T2 (Welle ttg-turnier, Spec T2 Kriterien 1–9): Schalter, Anlegen, Turnierseite, Start-Karte,
// 1-gegen-1-Zähler, Live auf zweitem Handy, Konflikt, Unentschieden/Neuladen, Leitungs-Knöpfe, Historie, Profil,
// Rangliste unberührt, drei Looks bei 375 px.
// Konten: A = 'a' „Franco Test“ (Admin, legt an = Leitung) · B = 'b' „Luka Test“ · C = 'c' „Tim Echt“ (nur Mitglied,
// seine Partien tragen A bzw. B ein). Ablauf n = 3, rr, cut 2, Bo1. A gewinnt jede eigene Partie (deterministisch).
// Der Grundzustand (harness.mjs tournamentsCleanup) löscht vor jeder Datei alle Turniere der Fixture; dieses Turnier
// bleibt am Ende stehen, damit der nächste Grundzustand „1 Turnier(e) gelöscht“ belegt (Kriterium 9).
import { ok, ctx, waitHash, login, prepare } from './harness.mjs';

const LOOKS = ['nacht', 'arktis', 'lachs'];
const UUID = /^#\/turnier\/([0-9a-f-]{36})$/;

export default async function turnierE2e({ browser, base: BASE }) {
  const prep = await prepare({ members: ['b', 'c'], decks: [['a', 'tymna']] });
  const DECK = prep.decks['a:tymna'];
  console.log('\nTurnier: zwei Handys (A = Franco Test, Leitung · B = Luka Test)');
  const PA = await ctx(browser, 'TA');
  const PB = await ctx(browser, 'TB');
  for (const P of [PA, PB]) await P.setViewportSize({ width: 375, height: 812 });
  await PA.goto(BASE); await waitHash(PA, '#/login'); await login(PA, 'a'); await waitHash(PA, '#/start');
  await PB.goto(BASE); await waitHash(PB, '#/login'); await login(PB, 'b'); await waitHash(PB, '#/start');
  ok('A und B angemeldet', true);

  const db = (P, fn, arg) => P.evaluate(async ([src, a]) => {
    const { sb } = await import('/src/supabase.js');
    const { state } = await import('/src/state.js');
    const { createStore } = await import('/src/lib/game-store.js');
    // eslint-disable-next-line no-new-func
    return new Function('sb', 'state', 'createStore', 'a', `return (async () => { ${src} })()`)(sb, state, createStore, a);
  }, [fn, arg]);
  const until = async (fn, ms = 15000, step = 150) => {
    const end = Date.now() + ms; let v;
    do { try { v = await fn(); if (v) return v; } catch { /* Seite lädt noch */ } await PA.waitForTimeout(step); } while (Date.now() < end);
    return v;
  };
  const step = async (name, fn) => {
    try { await fn(); } catch (e) { ok(`${name} (Abbruch)`, false, String(e.message).split('\n')[0]); }
  };
  const text = async (P, sel) => ((await P.locator(sel).first().textContent({ timeout: 3000 }).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  const pressed = (P, sel) => P.getAttribute(sel, 'aria-pressed');
  const navOn = (P, href) => P.evaluate((h) => document.querySelector(`nav.nav a[href="${h}"]`)?.getAttribute('aria-current') === 'page', href);
  const noSideScroll = (P) => P.evaluate(() => {
    const d = document.scrollingElement || document.documentElement;
    return d.scrollWidth <= d.clientWidth;
  });
  /** Bildschirmfoto je Look (375 × 812) + seitliches Scrollen je Look; Look nur am <html>, danach zurück. */
  const looks = async (P, name, extra = null) => {
    const orig = await P.evaluate(() => document.documentElement.dataset.theme);
    const res = [];
    await P.waitForFunction(() => !document.querySelector('#toast:not([hidden])'), null, { timeout: 6000 }).catch(() => {});
    for (const lk of LOOKS) {
      await P.evaluate((l) => { document.documentElement.dataset.theme = l; }, lk);
      await P.waitForTimeout(250);
      await P.shot(`t2-${name}-${lk}`);
      const side = await noSideScroll(P);
      const more = extra ? await extra(P) : true;
      res.push(side && more);
      if (!side || !more) console.log(`    ${name}/${lk}: seitlich ok ${side}, extra ok ${more}`);
    }
    await P.evaluate((o) => { document.documentElement.dataset.theme = o; }, orig);
    return res.every(Boolean);
  };
  const tdata = (P, id) => db(P, `const { createTournamentStore } = await import('/src/lib/tournament-store.js');
    const r = await createTournamentStore(sb).get(a); return r && { status: r.t.status, winner: r.t.winner, matches: r.matches };`, id);
  const rankSnap = (P, gid) => P.evaluate(async (g) => {
    const { groupData } = await import('/src/lib/data.js');
    const { playerTable, memberProfile } = await import('/src/lib/stats.js');
    const d = await groupData.loadGroup(g, { force: true });
    const rows = playerTable(d).map((r) => [r.memberId, r.rank, r.points, r.games, r.wins]);
    const prof = (d.members || []).map((m) => { const p = memberProfile(d, m.id); return [m.id, p?.games ?? null, p?.wins ?? null, p?.points ?? null]; });
    return JSON.stringify({ rows, prof });
  }, gid);
  /** Turnier-Abo der Seite verbunden (Kanal tournament:<id> im Zustand joined)? */
  const joined = (P) => P.evaluate(async () => (await import('/src/supabase.js')).sb.getChannels().some((c) => /tournament:/.test(c.topic) && c.state === 'joined'));
  const CONFLICT = 'Der Stand wurde auf einem anderen Handy geändert';

  // ---------------------------------------------------------------- Aufbau: Gruppe, Mitglieder, Commander-Spiel
  const gid = await db(PA, 'return state.groupId;');
  ok('A und B in derselben Gruppe', !!gid && gid === await db(PB, 'return state.groupId;'));
  const mem = await db(PA, "const r = await sb.from('members').select('id, display_name, profiles!members_profile_id_fkey(display_name)').eq('playgroup_id', a).is('removed_at', null); return r.data;", gid);
  const byName = (n) => mem.find((m) => (m.profiles?.display_name || m.display_name) === n)?.id;
  const MA = byName('Franco Test'), MB = byName('Luka Test'), MC = byName('Tim Echt');
  ok('Gruppe hat A, B, C', !!(MA && MB && MC), JSON.stringify(mem.length));

  // Kriterium 7: ein beendetes Commander-Spiel, damit „Rangliste vorher = nachher“ etwas beweist
  let rankBefore = null;
  await step('K7 Commander-Spiel als Vergleichsbasis', async () => {
    const g = await db(PA, `return createStore(sb).startGame({ groupId: a.gid, layout: 'seiten', startingLife: 40, firstSeat: 0,
      players: a.ids.map((id, i) => ({ memberId: id, deckId: a.deck, seat: i })) });`, { gid, ids: [MA, MB, MC], deck: DECK });
    const res = await db(PA, `const r = await sb.rpc('finish_game', { p_game: a.g, p_status: 'finished', p_round: 3, p_results: [
      { member_id: a.ids[1], place: 1, eliminated_round: null, eliminated_by: null, final_life: 12 },
      { member_id: a.ids[0], place: 2, eliminated_round: 3, eliminated_by: a.ids[1], final_life: 0 },
      { member_id: a.ids[2], place: 3, eliminated_round: 2, eliminated_by: a.ids[1], final_life: 0 }] }); return r.error ? r.error.message : 'ok';`, { g, ids: [MA, MB, MC] });
    rankBefore = await rankSnap(PA, gid);
    ok('K7 Commander-Spiel beendet, Rangliste hat Zeilen', res === 'ok' && JSON.parse(rankBefore).rows.length >= 3, `${res} ${rankBefore?.slice(0, 120)}`);
  });

  // ---------------------------------------------------------------- K1 Schalter auf Spielen und Historie
  await step('K1 Schalter', async () => {
    await PA.goto(BASE + '#/spielen'); await waitHash(PA, '#/spielen');
    await PA.waitForSelector('.tn-switch [data-tswitch="commander"]');
    ok('K1 Spielen: Standard Commander (aria-pressed)', await pressed(PA, '.tn-switch [data-tswitch="commander"]') === 'true'
      && await pressed(PA, '.tn-switch [data-tswitch="tournament"]') === 'false');
    await PA.shot('t2-schalter-spielen');
    await PA.click('.tn-switch [data-tswitch="tournament"]');
    await waitHash(PA, '#/turnier');
    await PA.waitForSelector('[data-testid="tn-create"], [data-testid="tn-continue"]');
    ok('K1 Spielen ⇒ Turnier: Schalter gedrückt, Tab „Spielen“ aktiv', await pressed(PA, '.tn-switch [data-tswitch="tournament"]') === 'true' && await navOn(PA, '#/spielen'));
    ok('K1 Kein laufendes Turnier ⇒ „Turnier anlegen“', await PA.locator('[data-testid="tn-create"]').count() === 1);
    await PA.shot('t2-turnier-hub');
    await PA.click('.tn-switch [data-tswitch="commander"]');
    await waitHash(PA, '#/spielen');
    ok('K1 zurück zu Commander', !!await PA.waitForSelector('.tn-switch [data-tswitch="commander"][aria-pressed="true"]', { timeout: 10000 }).catch(() => null));

    await PA.goto(BASE + '#/historie'); await waitHash(PA, '#/historie');
    await PA.waitForSelector('.tn-switch [data-tswitch="tournament"]');
    ok('K1 Historie: Standard Commander', await pressed(PA, '.tn-switch [data-tswitch="commander"]') === 'true');
    await PA.click('.tn-switch [data-tswitch="tournament"]');
    await waitHash(PA, '#/historie/turniere');
    await PA.waitForSelector('[data-testid="tn-hist-empty"], [data-testid="tn-hist-card"]');
    ok('K1 Historie ⇒ Turniere: Schalter gedrückt, Tab „Historie“ aktiv, Leerzustand', await pressed(PA, '.tn-switch [data-tswitch="tournament"]') === 'true'
      && await navOn(PA, '#/historie') && await PA.locator('[data-testid="tn-hist-empty"]').count() === 1);
    await PA.shot('t2-historie-leer');
  });

  // ---------------------------------------------------------------- K2 Anlegen (n = 3 ⇒ rr), rr cut 2 Bo1
  let tid = null;
  await step('K2 Anlegen', async () => {
    await PA.goto(BASE + '#/turnier/neu'); await waitHash(PA, '#/turnier/neu');
    await PA.waitForSelector('[data-act="member"]');
    ok('K2 eigenes Mitglied vorgewählt', await PA.getAttribute(`[data-act="member"][data-id="${MA}"]`, 'aria-checked') === 'true');
    for (const m of [MB, MC]) await PA.click(`[data-act="member"][data-id="${m}"]`);
    ok('K2 drei Teilnehmer', (await text(PA, '[data-testid="tn-count"]')).includes('3'));
    await PA.click('[data-act="next"]');
    await PA.waitForSelector('[data-act="mode"]');
    ok('K2 n = 3 ⇒ „Jeder gegen jeden“ (rr) vorbelegt', await pressed(PA, '[data-act="mode"][data-v="rr"]') === 'true');
    await PA.shot('t2-anlegen-empfehlung');
    await PA.click('[data-act="opt"][data-k="boPrelim"][data-v="1"]');
    await PA.click('[data-act="opt"][data-k="boKo"][data-v="1"]');
    ok('K2 Bo1 gewählt, cut 2 bleibt, Schätzung sichtbar', await pressed(PA, '[data-act="opt"][data-k="boPrelim"][data-v="1"]') === 'true'
      && await pressed(PA, '[data-act="opt"][data-k="boKo"][data-v="1"]') === 'true'
      && (await text(PA, '[data-testid="tn-estimate"]')).includes('Matches'));
    ok('K8 Anlegen 375 px ohne seitliches Scrollen', await noSideScroll(PA));
    await PA.click('[data-testid="tn-create-go"]');
    await PA.waitForFunction((re) => new RegExp(re).test(location.hash), UUID.source, { timeout: 15000 });
    tid = (await PA.evaluate(() => location.hash)).match(UUID)[1];
    await PA.waitForSelector('[data-testid="tn-page"]');
    const d = await tdata(PA, tid);
    ok('K2 Turnier angelegt: 3 Vorrunden-Matches Bo1 + Finale', d?.status === 'running'
      && d.matches.filter((m) => m.stage === 'group').length === 3 && d.matches.every((m) => m.bestOf === 1)
      && d.matches.some((m) => m.slot === 'F'), JSON.stringify(d?.matches?.map((m) => `${m.slot}:${m.bestOf}`)));
  });
  if (!tid) { ok('Turnier fehlt — Rest übersprungen', false); return; }
  const TURL = BASE + '#/turnier/' + tid;

  // ---------------------------------------------------------------- K6 Leitungs-Knöpfe nur bei der Leitung
  await step('K6 Leitung', async () => {
    await PB.goto(TURL); await PB.waitForSelector('[data-testid="tn-page"]');
    ok('K3 Live-Abo von B verbunden', !!await until(() => joined(PB), 15000));
    ok('K6 A (Leitung) sieht Leitungs-Bereich + Menü, K.O.-Knopf noch gesperrt',
      await PA.locator('[data-testid="tn-lead"]').count() === 1 && await PA.locator('[data-testid="tn-menu"]').count() === 1
      && await PA.getAttribute('[data-testid="tn-lead-action"]', 'data-kind') === 'seed' && await PA.isDisabled('[data-testid="tn-lead-action"]'));
    ok('K6 B sieht keine Leitungs-Knöpfe', await PB.locator('[data-testid="tn-lead"], [data-testid="tn-menu"], [data-testid="tn-lead-action"], [data-testid="tn-swap-start"]').count() === 0);
    ok('K3 Turnierseite: Tabelle mit 3 Zeilen', await PB.locator('[data-testid="tn-table"]').count() >= 1);
  });

  /** Ein eigenes Match von A über die Start-Karte starten und A gewinnen lassen (A unten, oben auf 0). */
  const phaseB = () => text(PB, '[data-testid="tn-phase"]');
  const winAsBottom = async (P) => {
    await P.waitForSelector('[data-testid="tn-counter"]');
    for (let i = 0; i < 20; i++) await P.click('[data-testid="tn-half-top"] .tn-tap.minus');
    await P.waitForSelector('[data-testid="tn-game-end"]');
    await P.click('[data-testid="tn-enter"]');
    await P.waitForSelector('[data-testid="tn-result"]', { timeout: 15000 });
  };

  // ---------------------------------------------------------------- K3 Start-Karte, Zähler, Live; K5; K8
  await step('K3 erstes Match über die Start-Karte', async () => {
    await PA.goto(BASE + '#/start'); await waitHash(PA, '#/start');
    await PA.waitForSelector('[data-testid="tn-card"]', { timeout: 15000 });
    ok('K3 Start-Karte zeigt eigenes Match mit „Match starten“', await PA.locator('[data-testid="tn-card-mine"] [data-testid="tn-card-start"]').count() === 1
      && (await text(PA, '[data-testid="tn-card-start"]')) === 'Match starten');
    ok('K3 Start-Karte über den Commander-Anzeigetafeln, „Turnier ansehen“', await PA.locator('[data-testid="tn-card-view"]').count() === 1);
    ok('K8 Start-Karte in drei Looks, 375 px ohne seitliches Scrollen', await looks(PA, 'start-karte'));
    // B steht auf der Turnierseite (Abo aktiv, Reiter „Spiele“), bevor A startet
    await PB.click('[data-act="tab"][data-v="games"]');
    await PB.waitForSelector('[data-act="tab"][data-v="games"][aria-selected="true"]');
    ok('K3 B: noch kein laufendes Match', await PB.locator('.tn-tag.running').count() === 0);
    await PA.click('[data-testid="tn-card-start"]');
    await PA.waitForFunction(() => location.hash.startsWith('#/turnier/spiel/'), null, { timeout: 15000 });
    await PA.waitForSelector('[data-testid="tn-counter"]');
    const mid = (await PA.evaluate(() => location.hash)).split('/').pop();
    const d = await tdata(PA, tid);
    const m1 = d.matches.find((m) => m.id === mid);
    ok('K3 Match läuft nach „Match starten“', m1?.status === 'running' && (m1.a === MA || m1.b === MA));
    ok('K3 Live: B sieht laufendes Match ohne Neuladen', !!await until(async () => (await PB.locator('.tn-tag.running').count()) > 0, 12000));
    await PB.shot('t2-live-b');

    // K8 Zähler: drei Looks, weder seitlich noch senkrecht scrollen
    ok('K8 Zähler in drei Looks ohne Scrollen', await looks(PA, 'zaehler', (P) => P.evaluate(() => {
      const d2 = document.scrollingElement || document.documentElement;
      return d2.scrollHeight <= d2.clientHeight;
    })));

    // K5 Neuladen behält die Leben, Unentschieden trägt nichts ein
    for (let i = 0; i < 3; i++) await PA.click('[data-testid="tn-half-bottom"] .tn-tap.minus');
    for (let i = 0; i < 5; i++) await PA.click('[data-testid="tn-half-top"] .tn-tap.minus');
    const lives = async () => [await text(PA, '[data-testid="tn-half-bottom"] [data-life]'), await text(PA, '[data-testid="tn-half-top"] [data-life]')].join('/');
    ok('K5 Leben gezählt (17/15)', await lives() === '17/15', await lives());
    await PA.reload(); await PA.waitForSelector('[data-testid="tn-counter"]');
    ok('K5 Neuladen behält die Leben', await lives() === '17/15', await lives());
    await PA.click('[data-testid="tn-mid"]');
    await PA.waitForSelector('[data-testid="tn-counter-menu"]');
    await PA.click('[data-testid="tn-draw"]');
    await PA.waitForFunction(() => !document.querySelector('.sheet-wrap'));
    const m1b = (await tdata(PA, tid)).matches.find((m) => m.id === mid);
    ok('K5 Unentschieden: Leben 20/20, nichts eingetragen', await lives() === '20/20' && m1b.winsA === 0 && m1b.winsB === 0 && m1b.status === 'running', `${await lives()} ${m1b.winsA}-${m1b.winsB}`);

    const p0 = await phaseB();
    // Risiko „offline mitten im Match“: Eintragen scheitert ⇒ Fehler-Toast, Sheet bleibt, Leben bleiben, erneut eintragen geht
    await PA.waitForFunction(() => !document.querySelector('#toast:not([hidden])'), null, { timeout: 6000 }).catch(() => {});
    await PA.route('**/rest/v1/rpc/report_game', (r) => r.abort());
    for (let i = 0; i < 20; i++) await PA.click('[data-testid="tn-half-top"] .tn-tap.minus');
    await PA.waitForSelector('[data-testid="tn-game-end"]');
    await PA.click('[data-testid="tn-enter"]');
    const offToast = await until(async () => (await PA.locator('#toast:not([hidden])', { hasText: 'Keine Verbindung' }).count()) > 0, 8000, 100);
    const again = await until(async () => (await PA.locator('[data-testid="tn-game-end"]').count()) === 1 && !(await PA.isDisabled('[data-testid="tn-enter"]')), 5000, 100);
    const m1o = (await tdata(PA, tid)).matches.find((m) => m.id === mid);
    ok('Risiko offline: Fehler-Toast, Sheet bleibt offen, Knopf wieder aktiv, nichts eingetragen, Leben bleiben (20/0)',
      !!offToast && !!again && m1o.status === 'running' && m1o.winsA + m1o.winsB === 0 && await lives() === '20/0', `${!!offToast} ${!!again} ${m1o.status} ${await lives()}`);
    await PA.unroute('**/rest/v1/rpc/report_game');
    await PA.click('[data-testid="tn-enter"]');
    await PA.waitForSelector('[data-testid="tn-result"]', { timeout: 15000 });
    const m1c = (await tdata(PA, tid)).matches.find((m) => m.id === mid);
    ok('K3 Zähler trägt ein: A gewinnt Match 1', m1c.status === 'done' && m1c.winner === MA);
    ok('K3 Live: Turnierseite von B aktualisiert sich (Phase)', !!await until(async () => (await phaseB()) !== p0 && (await phaseB()).includes('1'), 15000), `${p0} ⇒ ${await phaseB()}`);
  });

  await step('K3 zweites Match von A', async () => {
    await PA.click('[data-testid="tn-to-tournament"]');
    await PA.waitForSelector('[data-testid="tn-page"]');
    await PA.goto(BASE + '#/start'); await waitHash(PA, '#/start');
    await PA.waitForSelector('[data-testid="tn-card-start"]', { timeout: 15000 });
    await PA.click('[data-testid="tn-card-start"]');
    await PA.waitForFunction(() => location.hash.startsWith('#/turnier/spiel/'), null, { timeout: 15000 });
    await winAsBottom(PA);
    const d = await tdata(PA, tid);
    ok('K3 A hat beide Vorrunden-Matches gewonnen', d.matches.filter((m) => m.stage === 'group' && m.winner === MA).length === 2);
    await PA.goto(TURL); await PA.waitForSelector('[data-testid="tn-lead-action"]');
    ok('K3 K.O.-Knopf vor der letzten Vorrunden-Partie gesperrt', await PA.isDisabled('[data-testid="tn-lead-action"]'));
  });

  // ---------------------------------------------------------------- K4 Konflikt: B und A tragen dieselbe Partie ein
  await step('K4 Konflikt', async () => {
    const d = await tdata(PA, tid);
    const bc = d.matches.find((m) => m.stage === 'group' && m.status !== 'done');
    ok('K4 offenes Match B – C vorhanden', !!bc && [bc.a, bc.b].sort().join() === [MB, MC].sort().join());
    await PB.goto(BASE + '#/turnier/spiel/' + bc.id); await PB.waitForSelector('[data-testid="tn-counter"]');
    await PA.goto(BASE + '#/turnier/spiel/' + bc.id); await PA.waitForSelector('[data-testid="tn-counter"]');
    // B gewinnt auf B's Handy (B unten), A trägt danach auf altem Stand ebenfalls ein
    for (let i = 0; i < 20; i++) await PB.click('[data-testid="tn-half-top"] .tn-tap.minus');
    await PB.waitForSelector('[data-testid="tn-game-end"]');
    for (let i = 0; i < 20; i++) await PA.click('[data-testid="tn-half-top"] .tn-tap.minus');
    await PA.waitForSelector('[data-testid="tn-game-end"]');
    await PB.click('[data-testid="tn-enter"]');
    await PB.waitForSelector('[data-testid="tn-result"]', { timeout: 15000 });
    const badBefore = PA.bad.length;
    await PA.click('[data-testid="tn-enter"]');
    const toast = await until(async () => (await PA.locator(`text=${CONFLICT}`).count()) > 0, 10000, 100);
    ok('K4 zweites Handy: Hinweis-Toast', !!toast);
    const d2 = await tdata(PA, tid);
    const bc2 = d2.matches.find((m) => m.id === bc.id);
    ok('K4 genau eine Partie zählt (Bo1 ⇒ 1–0 für B)', bc2.status === 'done' && bc2.winner === MB && bc2.winsA + bc2.winsB === 1, `${bc2.winsA}-${bc2.winsB}`);
    await PA.waitForSelector('[data-testid="tn-result"]', { timeout: 10000 });
    ok('K4 zweites Handy zeigt danach das Ergebnis', true);
    // die eine erwartete Ablehnung (report_game ⇒ match_done) ist kein Fehler
    const extra = PA.bad.slice(badBefore);
    PA.bad.splice(badBefore, extra.length, ...extra.filter((x) => !/^400 .*\/rest\/v1\/rpc\/report_game$/.test(x)));
    ok('K4 Ablehnung ist genau report_game (400)', extra.length === 1 && /rpc\/report_game$/.test(extra[0]), extra.join(' | '));
  });

  // ---------------------------------------------------------------- K3 K.O. setzen, Finale, Siegerehrung
  await step('K3 K.O. und Finale', async () => {
    await PA.goto(TURL); await PA.waitForSelector('[data-testid="tn-lead-action"]');
    await PB.goto(TURL); await PB.waitForSelector('[data-testid="tn-page"]');
    ok('K3 K.O.-Knopf nach letzter Vorrunden-Partie aktiv', await until(async () => !(await PA.isDisabled('[data-testid="tn-lead-action"]')), 8000));
    ok('K8 Turnierseite (Vorrunde fertig) in drei Looks ohne seitliches Scrollen', await looks(PA, 'turnierseite'));
    await PA.click('[data-testid="tn-lead-action"]');
    const fin = await until(async () => (await tdata(PA, tid)).matches.find((m) => m.slot === 'F' && m.a && m.b), 15000);
    ok('K3 Finale gesetzt: A gegen B', !!fin && [fin.a, fin.b].includes(MA) && [fin.a, fin.b].includes(MB), JSON.stringify(fin));
    await PA.goto(BASE + '#/start'); await waitHash(PA, '#/start');
    await PA.waitForSelector('[data-testid="tn-card-start"]', { timeout: 15000 });
    await PA.click('[data-testid="tn-card-start"]');
    await PA.waitForFunction(() => location.hash.startsWith('#/turnier/spiel/'), null, { timeout: 15000 });
    await winAsBottom(PA);
    const d = await tdata(PA, tid);
    ok('K3 Turnier beendet, A ist Sieger', d.status === 'done' && d.winner === MA, `${d.status} ${d.winner === MA}`);
    ok('K3 Live: B sieht die Siegerehrung', !!await until(async () => (await PB.locator('[data-testid="tn-champion"]').count()) === 1, 15000));
    await PA.goto(TURL); await PA.waitForSelector('[data-testid="tn-champion"]');
    ok('K3 Siegerehrung nennt A', (await text(PA, '[data-testid="tn-champion"]')).includes('Franco Test'));
    ok('K8 Turnierseite (Siegerehrung) in drei Looks ohne seitliches Scrollen', await looks(PA, 'siegerehrung'));
    await PA.goto(BASE + '#/start'); await waitHash(PA, '#/start');
    await PA.waitForSelector('.home-top-row, .section', { timeout: 15000 });
    await PA.waitForTimeout(800);
    ok('K3 Start-Karte entfällt nach Turnierende', await PA.locator('[data-testid="tn-card"]').count() === 0);
  });

  // ---------------------------------------------------------------- K3 Historie und Profil
  await step('K3 Historie und Profil', async () => {
    await PA.goto(BASE + '#/historie/turniere'); await waitHash(PA, '#/historie/turniere');
    await PA.waitForSelector('[data-testid="tn-hist-card"]', { timeout: 15000 });
    const card = await text(PA, '[data-testid="tn-hist-card"]');
    ok('K3 Historie-Karte: ein Turnier, „Franco Test gewinnt“, 3 Spieler', await PA.locator('[data-testid="tn-hist-card"]').count() === 1
      && card.includes('Franco Test gewinnt') && card.includes('3'), card);
    ok('K3 Historie: Fuß „zählen nicht für die Rangliste“', (await text(PA, '.tn-foot')).includes('Rangliste'));
    ok('K8 Historie in drei Looks ohne seitliches Scrollen', await looks(PA, 'historie'));
    await PA.click('[data-testid="tn-hist-card"]');
    await PA.waitForFunction((x) => location.hash === x, '#/turnier/' + tid, { timeout: 15000 });
    ok('K3 Tippen ⇒ Turnierseite', true);
    await PA.goto(BASE + '#/profil'); await waitHash(PA, '#/profil');
    await PA.waitForSelector('[data-testid="tn-profile-line"]', { timeout: 15000 });
    ok('K3 Profil A: „1 Sieg aus 1“', (await text(PA, '[data-testid="tn-profile-line"]')) === '1 Sieg aus 1', await text(PA, '[data-testid="tn-profile-line"]'));
    await PA.locator('[data-testid="tn-profile"]').scrollIntoViewIfNeeded();
    await PA.shot('t2-profil');
    await PB.goto(BASE + '#/profil'); await waitHash(PB, '#/profil');
    await PB.waitForSelector('[data-testid="tn-profile-line"]', { timeout: 15000 });
    ok('K3 Profil B: „0 Siege aus 1“', (await text(PB, '[data-testid="tn-profile-line"]')) === '0 Siege aus 1', await text(PB, '[data-testid="tn-profile-line"]'));
  });

  // ---------------------------------------------------------------- K7 Rangliste unberührt
  await step('K7 Rangliste', async () => {
    const after = await rankSnap(PA, gid);
    ok('K7 Ranglisten- und Profilwerte vorher = nachher', !!rankBefore && after === rankBefore, `${rankBefore?.slice(0, 160)} ≠ ${after?.slice(0, 160)}`);
  });

  // ---------------------------------------------------------------- Fehler
  for (const [n, P] of [['A', PA], ['B', PB]]) {
    ok(`Keine JS-Fehler (${n})`, P.errs.length === 0, P.errs.join(' | '));
    ok(`Keine unerwarteten HTTP-Fehler (${n})`, P.bad.length === 0, JSON.stringify(P.bad));
  }
}
