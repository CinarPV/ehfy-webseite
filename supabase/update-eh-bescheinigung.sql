-- Erste-Hilfe-Bescheinigung geschrieben? Haken je Schüler (wie bei der Sehtest-Bescheinigung).
-- Alle früheren Kurse (vor heute) gelten als erledigt, damit nicht alte Schüler nachgefragt werden.
-- Einmal im Supabase SQL Editor ausführen (auch erneut möglich). Löscht nichts.
alter table public.registrations add column if not exists eh_cert_at timestamptz;

update public.registrations r set eh_cert_at = c.starts_at
  from public.courses c
 where r.course_id = c.id and r.status = 'teilgenommen' and r.eh_cert_at is null
   and (c.starts_at at time zone 'Europe/Berlin')::date < (now() at time zone 'Europe/Berlin')::date;
