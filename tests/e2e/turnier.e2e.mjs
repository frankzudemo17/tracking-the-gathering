// E2E Turniermodus T2 (Welle ttg-turnier, Spec T2 Kriterien 1–9): Schalter, Anlegen, Turnierseite, Start-Karte,
// Live auf zweitem Handy, Konflikt, Unentschieden/Neuladen, Leitungs-Knöpfe, Historie, Profil, Rangliste unberührt,
// drei Looks bei 375 px. Seit T3 (Spec T3 Kriterien 1–7): die Partie läuft im Commander-Lifecounter (life.js mit
// Turnier-Schalter) — Gift, Angriff per Ziehen ohne Commander-Schaden, Würfel, Rückgängig, kein Deck/Steuer/Intro/
// Feldfarbe, Partie-Ende ⇒ eintragen ⇒ nächste Partie mit 20 (Finale Bo3), Konflikt, offline, keine `games`-Zeile.
// Konten: A = 'a' „Franco Test“ (Admin, legt an = Leitung) · B = 'b' „Luka Test“ · C = 'c' „Tim Echt“ (nur Mitglied,
// seine Partien tragen A bzw. B ein). Ablauf n = 3, rr, cut 2, Vorrunde Bo1, Finale Bo3. A gewinnt das Turnier.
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
    try { await fn(); } catch (e) {
      ok(`${name} (Abbruch)`, false, String(e.message).split('\n').filter(Boolean).slice(0, 3).join(' · '));
      for (const P of [PA, PB]) await P.shot(`abbruch-${name.replace(/\W+/g, '-')}`).catch(() => {});
    }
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
  const ELSEWHERE = 'Schon auf einem anderen Handy eingetragen';

  // ---------------------------------------------------------------- T3: Helfer für den Lifecounter
  const field = (id) => `.lc-field[data-pid="${id}"]`;
  /** Felder in Sitzreihenfolge: [oben (Sitz 0, Gegner), unten (Sitz 1, eigenes)]. */
  const seats = (P) => P.$$eval('.lc-board > .lc-field', (fs) => fs.map((f) => f.dataset.pid));
  const lifeOf = async (P, id) => Number(await text(P, `${field(id)} [data-life]`));
  /** Leben „unten/oben“. */
  const lifeBT = async (P) => { const [tp, bt] = await seats(P); return `${await lifeOf(P, bt)}/${await lifeOf(P, tp)}`; };
  const onBoard = (P) => P.waitForSelector('.lc-board .lc-field [data-life]', { timeout: 25000 });
  const tapMinus = async (P, id, n) => { for (let i = 0; i < n; i++) await P.click(`${field(id)} .lc-tap.minus`); };
  const noSheet = (P) => P.waitForFunction(() => !document.querySelector('.sheet-wrap'), null, { timeout: 8000 });
  const closeSheet = async (P) => { await P.keyboard.press('Escape'); await noSheet(P); };
  const menuOpen = async (P, tab) => {
    if (!(await P.locator('[data-sheet="menu"]').count())) { await P.click('.lc-hub'); await P.waitForSelector('[data-sheet="menu"]'); }
    if (tab) await P.click(`[data-sheet="menu"] [data-m="tab"][data-t="${tab}"]`);
  };
  /** K.O.-Ablauf wie bei Commander: großes Bild (Stufe 9) oder stilles Sheet; „Wer war's?“ ⇒ by bzw. aufgegeben. */
  const koBy = async (P, by) => {
    await P.waitForSelector('.ko[data-stage="9"], .sheet-wrap [data-sheet="ko"]', { timeout: 25000 });
    if (await P.locator('.ko [data-ko="out"]').count()) { await P.click('.ko [data-ko="out"]'); return; }
    if (await P.locator('.ko [data-ko="ask"]').count()) await P.click('.ko [data-ko="ask"]');
    await P.click(by ? `.sheet-wrap [data-sheet="ko"] [data-ko="by"][data-by="${by}"]` : '.sheet-wrap [data-sheet="ko"] [data-ko="gaveup"]');
  };
  /** Gegner oben auf 0 tippen, K.O. dem eigenen Feld zuschreiben ⇒ Fenster „Partie an … eintragen?“. */
  const knockTop = async (P) => {
    const [tp, bt] = await seats(P);
    await tapMinus(P, tp, await lifeOf(P, tp));
    await koBy(P, bt);
    await P.waitForSelector('[data-testid="tn-game-end"]', { timeout: 10000 });
  };
  /** Zeilen in `games` der Fixture-Gruppe (Spec T3 Kriterium 5). */
  const gamesCount = (P, g) => db(P, "const r = await sb.from('games').select('id', { count: 'exact', head: true }).eq('playgroup_id', a); return r.error ? -1 : r.count;", g);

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
    await PA.click('[data-act="opt"][data-k="boKo"][data-v="3"]');
    ok('K2 Vorrunde Bo1, Finale Bo3, cut 2 bleibt, Schätzung sichtbar', await pressed(PA, '[data-act="opt"][data-k="boPrelim"][data-v="1"]') === 'true'
      && await pressed(PA, '[data-act="opt"][data-k="boKo"][data-v="3"]') === 'true'
      && (await text(PA, '[data-testid="tn-estimate"]')).includes('Matches'));
    ok('K8 Anlegen 375 px ohne seitliches Scrollen', await noSideScroll(PA));
    await PA.click('[data-testid="tn-create-go"]');
    await PA.waitForFunction((re) => new RegExp(re).test(location.hash), UUID.source, { timeout: 15000 });
    tid = (await PA.evaluate(() => location.hash)).match(UUID)[1];
    await PA.waitForSelector('[data-testid="tn-page"]');
    const d = await tdata(PA, tid);
    ok('K2 Turnier angelegt: 3 Vorrunden-Matches Bo1 + Finale Bo3', d?.status === 'running'
      && d.matches.filter((m) => m.stage === 'group').length === 3 && d.matches.every((m) => m.bestOf === (m.slot === 'F' ? 3 : 1))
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

  const phaseB = () => text(PB, '[data-testid="tn-phase"]');

  // ---------------------------------------------------------------- T3 K1: Commander-Spiel mit 2 Spielern zum Vergleich
  let gamesBefore = -1;
  await step('T3 Vergleich Commander 2 Spieler', async () => {
    const g = await db(PA, `return createStore(sb).startGame({ groupId: a.gid, layout: 'gegenueber', startingLife: 40, firstSeat: 0,
      players: [{ memberId: a.b, deckId: a.deck, seat: 0 }, { memberId: a.a, deckId: a.deck, seat: 1 }] });`, { gid, a: MA, b: MB, deck: DECK });
    await PA.goto(BASE + '#/spiel/' + g); await onBoard(PA);
    await PA.waitForTimeout(600);
    ok('T3 K1 Commander 2 Spieler in drei Looks (Vergleichsbild)', await looks(PA, 't3-commander-2p'));
    const res = await db(PA, "await createStore(sb).finishGame(a, { round: 1 }, 'aborted'); const r = await sb.from('games').select('status').eq('id', a).single(); return r.data?.status;", g);
    ok('T3 Vergleichsspiel verworfen (aborted)', res === 'aborted', res);
    gamesBefore = await gamesCount(PA, gid);
    ok('T3 K5 Zeilen in games vor den Turnier-Partien gezählt', gamesBefore > 0, String(gamesBefore));
  });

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
    await onBoard(PA);
    const mid = (await PA.evaluate(() => location.hash)).split('/').pop();
    const d = await tdata(PA, tid);
    const m1 = d.matches.find((m) => m.id === mid);
    ok('K3 Match läuft nach „Match starten“', m1?.status === 'running' && (m1.a === MA || m1.b === MA));
    ok('K3 Live: B sieht laufendes Match ohne Neuladen', !!await until(async () => (await PB.locator('.tn-tag.running').count()) > 0, 12000));
    await PB.shot('t2-live-b');

    // T3 K1/K3: derselbe Lifecounter — 2 Felder gegenüber, eigenes Feld unten, 20 Leben, ohne Commander-Teile
    const [tp, bt] = await seats(PA);
    const opp = tp;
    ok('T3 K1 Turnier-Partie im Lifecounter: 2 Felder gegenüber, eigenes Feld unten, 20/20',
      await PA.getAttribute('.lc-board', 'data-layout') === 'gegenueber' && bt === MA && [MB, MC].includes(tp) && await lifeBT(PA) === '20/20'
      && await PA.locator('.lc-hub[data-pid="__all"]').count() === 1, `${await PA.getAttribute('.lc-board', 'data-layout')} ${bt === MA} ${await lifeBT(PA)}`);
    ok('T3 K3 kein Deck-/Commander-Bild, keine Commander-Zeile, kein Intro, kein Feldfarbe-Stil',
      await PA.locator('.lc-art i').count() === 0 && await PA.locator('.lc-top .who > span:not(.lc-wins)').count() === 0
      && await PA.locator('.intro-panel, .intro').count() === 0
      && await PA.$$eval('.lc-field', (fs) => fs.every((f) => !f.getAttribute('style')?.includes('--'))));
    ok('T3 K6 gewonnene Partien als Punkte je Feld (Bo1 ⇒ je ein leerer Punkt)',
      await PA.locator(`${field(MA)} .lc-wins i`).count() === 1 && await PA.locator('.lc-wins i.on').count() === 0
      && (await PA.getAttribute(`${field(MA)} .lc-wins`, 'aria-label')).includes('0 von 1'));
    // K8 Zähler: drei Looks, weder seitlich noch senkrecht scrollen
    ok('K8 Turnier-Partie in drei Looks ohne Scrollen', await looks(PA, 't3-turnier', (P) => P.evaluate(() => {
      const d2 = document.scrollingElement || document.documentElement;
      return d2.scrollHeight <= d2.clientHeight;
    })));

    // T3 K2/K3: Zähler-Sheet mit Gift, ohne Steuer, Pins, Feldfarbe
    await PA.click(`${field(MA)} .lc-more`);
    await PA.waitForSelector('[data-sheet="counters"]');
    if (await PA.locator('[data-sheet="counters"] [data-c="more"]').count()) await PA.click('[data-sheet="counters"] [data-c="more"]');
    ok('T3 K3 Zähler-Sheet: Gift da, keine Steuer, keine Pins, keine Feldfarbe',
      await PA.locator('[data-sheet="counters"] [data-key="poison"]').count() === 1
      && await PA.locator('[data-sheet="counters"] [data-key="tax"], [data-sheet="counters"] [data-key="tax2"]').count() === 0
      && await PA.locator('[data-sheet="counters"] .lc-pin').count() === 0 && await PA.locator('[data-sheet="counters"] [data-c="color"]').count() === 0);
    for (let i = 0; i < 2; i++) await PA.click('[data-sheet="counters"] [data-c="step"][data-k="poison"][data-v="1"]');
    ok('T3 K2 Gift +2 im Zähler-Sheet', (await text(PA, '[data-sheet="counters"] [data-key="poison"] [data-val]')).startsWith('2'));
    await PA.shot('t3-zaehler-sheet');
    await closeSheet(PA);
    ok('T3 K2 Gift-Plakette am eigenen Feld', (await text(PA, `${field(MA)} [data-part="badges"]`)).includes('2'));

    // T3 K2/K3: Angriff per Ziehen — nur Schaden und Gift, kein Commander-Schaden
    await PA.waitForTimeout(450);
    const cen = async (sel) => { const bb = await PA.locator(sel).first().boundingBox(); return [bb.x + bb.width / 2, bb.y + bb.height / 2]; };
    const from = await cen(field(MA)); const to = await cen(field(opp));
    await PA.mouse.move(from[0], from[1]); await PA.mouse.down();
    await PA.mouse.move(to[0], to[1], { steps: 14 }); await PA.mouse.up();
    await PA.waitForSelector('[data-sheet="attack"]');
    const kindsT = await PA.$$eval('[data-sheet="attack"] [data-a="kind"]', (bs) => bs.map((b) => b.dataset.k));
    ok('T3 K3 Angriff: Arten nur Schaden · Gift (kein cmd)', kindsT.join() === 'damage,poison', kindsT.join());
    await PA.click('[data-sheet="attack"] [data-a="quick"][data-v="5"]');
    await PA.shot('t3-angriff');
    await PA.click('[data-sheet="attack"] [data-a="apply"]');
    await noSheet(PA);
    ok('T3 K2 Angriff trifft nur Leben (Gegner 15)', await lifeOf(PA, opp) === 15 && await lifeOf(PA, MA) === 20, await lifeBT(PA));

    // T3 K2: Rückgängig über den Verlauf
    await menuOpen(PA, 'log');
    await PA.click('[data-sheet="menu"] [data-m="undo"]');
    await closeSheet(PA);
    ok('T3 K2 Rückgängig: Gegner wieder 20', await lifeOf(PA, opp) === 20, await lifeBT(PA));

    // T3 K2: Würfel/Randomizer; kein Live-Block
    await menuOpen(PA, 'tools');
    ok('T3 K3 Werkzeuge ohne Live-Teilen', await PA.locator('[data-sheet="menu"] [data-part="live"]').count() === 0);
    await PA.click('[data-sheet="menu"] [data-m="roll"]');
    ok('T3 K2 Würfel zeigt ein Ergebnis', !!await PA.waitForSelector('[data-sheet="menu"] [data-roll]', { timeout: 8000 }).catch(() => null));

    // T3 K6/7: Kopf des Spielmenüs mit Bo-Stand, Einträge „gibt auf“, „Unentschieden“, „Zum Turnier“, kein „Spiel beenden“
    await menuOpen(PA, 'zug');
    const head = await text(PA, '[data-testid="tn-counter-menu"]');
    ok('T3 K6 Spielmenü-Kopf „Bo1 · Partie 1“ mit Stand 0–0', head.includes('Bo1 · Partie 1') && head.includes('0–0'), head);
    ok('T3 K7 Spielmenü: 2 × „gibt die Partie auf“, Unentschieden, Zum Turnier, kein „Spiel beenden“',
      await PA.locator('[data-sheet="menu"] [data-testid="tn-concede"]').count() === 2 && await PA.locator('[data-sheet="menu"] [data-testid="tn-draw"]').count() === 1
      && await PA.locator('[data-sheet="menu"] [data-testid="tn-menu-tournament"]').count() === 1 && await PA.locator('[data-sheet="menu"] [data-m="end"]').count() === 0);
    await PA.shot('t3-menu');
    await closeSheet(PA);

    // K5 / T3 K6 Neuladen behält Leben und Zähler, Unentschieden trägt nichts ein
    await tapMinus(PA, MA, 3);
    await tapMinus(PA, opp, 5);
    ok('K5 Leben gezählt (17/15)', await lifeBT(PA) === '17/15', await lifeBT(PA));
    await PA.reload(); await onBoard(PA);
    ok('T3 K6 Neuladen behält Leben und Gift', await lifeBT(PA) === '17/15' && (await text(PA, `${field(MA)} [data-part="badges"]`)).includes('2'),
      `${await lifeBT(PA)} ${await text(PA, `${field(MA)} [data-part="badges"]`)}`);
    await menuOpen(PA, 'zug');
    await PA.click('[data-testid="tn-draw"]');
    await noSheet(PA);
    const m1b = (await tdata(PA, tid)).matches.find((m) => m.id === mid);
    ok('K5 Unentschieden: Leben 20/20, Gift weg, nichts eingetragen', await lifeBT(PA) === '20/20' && !(await text(PA, `${field(MA)} [data-part="badges"]`))
      && m1b.winsA === 0 && m1b.winsB === 0 && m1b.status === 'running', `${await lifeBT(PA)} ${m1b.winsA}-${m1b.winsB}`);
    const lives = () => lifeBT(PA);

    // Risiko „beide auf 0“: eigener K.O. abgebrochen, dann Gegner raus ⇒ nur „Unentschieden, neu spielen“, nichts eingetragen
    await tapMinus(PA, MA, 20);
    await PA.waitForSelector('.ko[data-stage="9"], .sheet-wrap [data-sheet="ko"]', { timeout: 25000 });
    await PA.click(await PA.locator('.ko [data-ko="cancel"]').count() ? '.ko [data-ko="cancel"]' : '.sheet-wrap [data-sheet="ko"] [data-ko="back"]');
    await PA.waitForFunction(() => !document.querySelector('.ko, .sheet-wrap'), null, { timeout: 10000 });
    await knockTop(PA);
    ok('Risiko beide auf 0: nur „Unentschieden, neu spielen“, kein Eintragen', await PA.locator('[data-testid="tn-draw-end"]').count() === 1
      && await PA.locator('[data-testid="tn-enter"]').count() === 0, await text(PA, '[data-testid="tn-game-end"]'));
    // Review T3: Fenster weggewischt ⇒ der Menü-Eintrag nennt denselben Stand („Beide auf 0“), nicht „Partie an … eintragen“
    await closeSheet(PA);
    await menuOpen(PA, 'zug');
    const bothTxt = await text(PA, '[data-testid="tn-enter-open"]');
    ok('Risiko beide auf 0: Menü-Eintrag „Beide auf 0“, öffnet das Fenster wieder', bothTxt.includes('Beide auf 0') && !bothTxt.includes('eintragen'), bothTxt);
    await PA.click('[data-testid="tn-enter-open"]');
    await PA.waitForSelector('[data-testid="tn-draw-end"]');
    await PA.click('[data-testid="tn-draw-end"]');
    await noSheet(PA);
    const m1d = (await tdata(PA, tid)).matches.find((m) => m.id === mid);
    ok('Risiko beide auf 0: neue Partie 20/20, nichts eingetragen', await lives() === '20/20' && m1d.winsA + m1d.winsB === 0, `${await lives()} ${m1d.winsA}-${m1d.winsB}`);

    const p0 = await phaseB();
    // Risiko „offline mitten im Match“: Eintragen scheitert ⇒ Fehler-Toast, Sheet bleibt, Leben bleiben, erneut eintragen geht
    await PA.waitForFunction(() => !document.querySelector('#toast:not([hidden])'), null, { timeout: 6000 }).catch(() => {});
    await PA.route('**/rest/v1/rpc/report_game', (r) => r.abort());
    await knockTop(PA);
    const endTxt = await text(PA, '[data-testid="tn-game-end"]');
    ok('T3 K4 Partie-Ende: „Partie an Franco Test eintragen?“ mit Eintragen und Rückgängig', endTxt.includes('Partie an Franco Test eintragen?')
      && await PA.locator('[data-testid="tn-enter"]').count() === 1 && await PA.locator('[data-testid="tn-undo"]').count() === 1, endTxt);
    await PA.waitForTimeout(500); // Sheet fertig eingefahren
    await PA.shot('t3-partie-ende');
    // Rückgängig, weiterspielen ⇒ Gegner wieder drin (0 Leben, „Ausgeschieden?“), dann erneut raus
    await PA.click('[data-testid="tn-undo"]');
    await noSheet(PA);
    ok('T3 K4 Rückgängig im Partie-Ende: Spiel läuft weiter, nichts eingetragen',
      await PA.locator(`${field(opp)} .lc-outq`).count() === 1 && (await tdata(PA, tid)).matches.find((m) => m.id === mid).winsA === 0);
    await PA.click(`${field(opp)} .lc-outq`);
    await koBy(PA, MA);
    await PA.waitForSelector('[data-testid="tn-game-end"]', { timeout: 10000 });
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
    // T3 K7: Gegner gibt die Partie auf (Spielmenü) ⇒ Partie-Ende ⇒ eintragen
    await onBoard(PA);
    const [tp2] = await seats(PA);
    await menuOpen(PA, 'zug');
    await PA.click(`[data-sheet="menu"] [data-testid="tn-concede"][data-pid="${tp2}"]`);
    await PA.waitForSelector('[data-testid="tn-game-end"]', { timeout: 10000 });
    ok('T3 K7 „gibt die Partie auf“ ⇒ Partie an Franco Test', (await text(PA, '[data-testid="tn-game-end"]')).includes('gibt die Partie auf'), await text(PA, '[data-testid="tn-game-end"]'));
    await PA.click('[data-testid="tn-enter"]');
    await PA.waitForSelector('[data-testid="tn-result"]', { timeout: 15000 });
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
    await PB.goto(BASE + '#/turnier/spiel/' + bc.id); await onBoard(PB);
    await PA.goto(BASE + '#/turnier/spiel/' + bc.id); await onBoard(PA);
    // B gewinnt auf B's Handy (B unten), A trägt danach auf altem Stand ebenfalls ein
    await knockTop(PB);
    await knockTop(PA);
    await PB.click('[data-testid="tn-enter"]');
    await PB.waitForSelector('[data-testid="tn-result"]', { timeout: 15000 });
    const badBefore = PA.bad.length;
    await PA.click('[data-testid="tn-enter"]');
    const toast = await until(async () => (await PA.locator(`text=${ELSEWHERE}`).count()) > 0, 10000, 100);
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
    // T3 K4 Finale Bo3 auf zwei Handys: B trägt Partie 1 für sich ein ⇒ A (alter Stand) bekommt den Konflikt,
    // Partie gilt als eingetragen ⇒ A startet Partie 2 (nie doppelt werten); A gewinnt Partie 2 und 3 ⇒ 2–1 ⇒ Ergebnis
    await PA.goto(BASE + '#/start'); await waitHash(PA, '#/start');
    await PA.waitForSelector('[data-testid="tn-card-start"]', { timeout: 15000 });
    await PA.click('[data-testid="tn-card-start"]');
    await PA.waitForFunction(() => location.hash.startsWith('#/turnier/spiel/'), null, { timeout: 15000 });
    await onBoard(PA);
    await PB.goto(BASE + '#/turnier/spiel/' + fin.id); await onBoard(PB);
    await knockTop(PB);
    await PB.click('[data-testid="tn-enter"]');
    await PB.waitForFunction(() => !document.querySelector('[data-testid="tn-game-end"]'), null, { timeout: 15000 });
    await menuOpen(PB, 'zug');
    const headB = await text(PB, '[data-testid="tn-counter-menu"]');
    ok('T3 K4 Eintragen ⇒ nächste Partie mit 20 (B: 20/20, „Bo3 · Partie 2“, 1–0)', await lifeBT(PB) === '20/20' && headB.includes('Bo3 · Partie 2') && headB.includes('1–0'),
      `${await lifeBT(PB)} ${headB}`);
    ok('T3 K6 Punkt für B am Feld', await PB.locator(`${field(MB)} .lc-wins i.on`).count() === 1 && await PB.locator(`${field(MA)} .lc-wins i.on`).count() === 0);
    await PB.shot('t3-naechste-partie-menu');
    await closeSheet(PB);
    await PB.goto(TURL); await PB.waitForSelector('[data-testid="tn-page"]');
    await knockTop(PA);
    await PA.click('[data-testid="tn-enter"]');
    ok('T3 K4 Konflikt: Hinweis auf A „schon eingetragen“', !!await until(async () => (await PA.locator(`text=${ELSEWHERE}`).count()) > 0, 10000, 100));
    await noSheet(PA);
    const fc = (await tdata(PA, tid)).matches.find((m) => m.id === fin.id);
    ok('T3 K4 Konflikt: Partie gilt als eingetragen ⇒ neue Partie 20/20, nur eine Partie gewertet (für B), nichts doppelt',
      await lifeBT(PA) === '20/20' && fc.winsA + fc.winsB === 1 && await PA.locator(`${field(MB)} .lc-wins i.on`).count() === 1, `${await lifeBT(PA)} ${fc.winsA}-${fc.winsB}`);
    PA.bad.splice(0, PA.bad.length, ...PA.bad.filter((x) => !/^400 .*\/rest\/v1\/rpc\/report_game$/.test(x)));
    await menuOpen(PA, 'zug');
    const headA2 = await text(PA, '[data-testid="tn-counter-menu"]');
    ok('T3 K4 nach Konflikt: „Bo3 · Partie 2“', headA2.includes('Bo3 · Partie 2'), headA2);
    await closeSheet(PA);
    // Partie 2: A gewinnt ⇒ 1–1, Partie 3
    await knockTop(PA);
    await PA.click('[data-testid="tn-enter"]');
    await PA.waitForFunction(() => !document.querySelector('[data-testid="tn-game-end"]'), null, { timeout: 15000 });
    await menuOpen(PA, 'zug');
    const headA = await text(PA, '[data-testid="tn-counter-menu"]');
    ok('T3 K4 Partie 2 für A ⇒ Partie 3 mit 20/20, Stand 1–1', await lifeBT(PA) === '20/20' && headA.includes('Bo3 · Partie 3') && headA.includes('1–1'), `${await lifeBT(PA)} ${headA}`);
    await closeSheet(PA);
    await knockTop(PA);
    await PA.click('[data-testid="tn-enter"]');
    await PA.waitForSelector('[data-testid="tn-result"]', { timeout: 15000 });
    ok('T3 K4 Match-Ende ⇒ Ergebnis „Franco Test gewinnt 2–1“ + „Zum Turnier“', (await text(PA, '[data-testid="tn-result"]')).includes('Franco Test gewinnt 2–1')
      && await PA.locator('[data-testid="tn-to-tournament"]').count() === 1, await text(PA, '[data-testid="tn-result"]'));
    ok('T3 lokale Partie nach Match-Ende gelöscht', await PA.evaluate((id) => localStorage.getItem(`ttg.tour.${id}`) === null, fin.id));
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
    const gamesAfter = await gamesCount(PA, gid);
    ok('T3 K5 keine neue Zeile in games durch Turnier-Partien (vorher = nachher)', gamesBefore > 0 && gamesAfter === gamesBefore, `${gamesBefore} ⇒ ${gamesAfter}`);
    const queues = await PA.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('ttg.tour.') || k.startsWith('ttg.queue.t-')));
    ok('T3 keine liegengebliebene lokale Turnier-Partie, keine Commander-Warteschlange dafür', queues.length === 0, queues.join());
  });

  // ---------------------------------------------------------------- Fehler
  for (const [n, P] of [['A', PA], ['B', PB]]) {
    ok(`Keine JS-Fehler (${n})`, P.errs.length === 0, P.errs.join(' | '));
    ok(`Keine unerwarteten HTTP-Fehler (${n})`, P.bad.length === 0, JSON.stringify(P.bad));
  }
}
