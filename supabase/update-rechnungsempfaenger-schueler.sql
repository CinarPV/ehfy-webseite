-- Je Schüler: abweichender Rechnungsempfänger (Firma, Schule …), der für den Kurs bezahlt.
-- Neue Rechnungen dieses Schülers gehen dann automatisch an diesen Empfänger („für Teilnehmer/in …“).
-- Einmal im Supabase SQL Editor ausführen (auch erneut möglich). Löscht nichts.
alter table public.registrations add column if not exists bill_company jsonb;
