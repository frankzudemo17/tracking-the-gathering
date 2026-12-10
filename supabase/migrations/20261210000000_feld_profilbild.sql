-- Feldhintergrund „Profilbild“ (Franco 10.12.2026): decks.field_mode bekommt den Wert 'avatar'.
-- Bedeutung: Im Lifecounter zeigt das Feld das Profilbild des Spielers, der das Deck gerade spielt
-- (nicht des Besitzers); ohne Profilbild fällt die App auf das Commander-Bild zurück. Gilt pro Deck,
-- wie die übrigen Modi. Rein additiv: keine Bestandszeile ändert sich.

alter table public.decks drop constraint decks_field_mode_check;
alter table public.decks add constraint decks_field_mode_check check (field_mode in ('art', 'color', 'commander', 'avatar'));

-- set_deck_field_color (20261111000000_spielen.sql:230-243) unverändert bis auf den erlaubten Modus 'avatar'
create or replace function public.set_deck_field_color(p_deck uuid, p_mode text, p_color text default null)
returns public.decks language plpgsql security definer set search_path = public as $$
declare d decks;
begin
  if auth.uid() is null or public.is_anon_user() then raise exception 'Nicht angemeldet'; end if;
  select * into d from decks where id = p_deck;
  -- „is not true“: bei Platzhalter-Decks (owner_profile_id NULL) liefern beide Hilfen NULL statt false
  if d.id is null or (public.can_edit_deck(d) or public.can_see_deck(d)) is not true then raise exception 'Deck nicht gefunden'; end if;
  if p_mode is null or p_mode not in ('art', 'color', 'commander', 'avatar') then raise exception 'Ungültiger Modus'; end if;
  if p_color is not null and p_color !~ '^#[0-9A-Fa-f]{6}$' then raise exception 'Ungültige Farbe'; end if;
  if p_mode = 'color' and p_color is null then raise exception 'Ungültige Farbe'; end if;
  update decks set field_mode = p_mode, field_color = p_color where id = p_deck returning * into d;
  return d;
end $$;

-- Rückwärts (zum Zurücknehmen; Zeilen ohne „-- “ ausführen). Decks mit 'avatar' fallen auf 'art' zurück,
-- set_deck_field_color kehrt zur Fassung aus 20261111000000_spielen.sql:230-243 zurück.
-- RÜCKWÄRTS-BEGINN
-- update public.decks set field_mode = 'art' where field_mode = 'avatar';
-- alter table public.decks drop constraint decks_field_mode_check;
-- alter table public.decks add constraint decks_field_mode_check check (field_mode in ('art', 'color', 'commander'));
-- create or replace function public.set_deck_field_color(p_deck uuid, p_mode text, p_color text default null)
-- returns public.decks language plpgsql security definer set search_path = public as $$
-- declare d decks;
-- begin
--   if auth.uid() is null or public.is_anon_user() then raise exception 'Nicht angemeldet'; end if;
--   select * into d from decks where id = p_deck;
--   -- „is not true“: bei Platzhalter-Decks (owner_profile_id NULL) liefern beide Hilfen NULL statt false
--   if d.id is null or (public.can_edit_deck(d) or public.can_see_deck(d)) is not true then raise exception 'Deck nicht gefunden'; end if;
--   if p_mode is null or p_mode not in ('art', 'color', 'commander') then raise exception 'Ungültiger Modus'; end if;
--   if p_color is not null and p_color !~ '^#[0-9A-Fa-f]{6}$' then raise exception 'Ungültige Farbe'; end if;
--   if p_mode = 'color' and p_color is null then raise exception 'Ungültige Farbe'; end if;
--   update decks set field_mode = p_mode, field_color = p_color where id = p_deck returning * into d;
--   return d;
-- end $$;
-- RÜCKWÄRTS-ENDE
