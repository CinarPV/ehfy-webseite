-- Rechnung nicht bezahlt und du verzichtest darauf: Status „verzichtet“ (Forderung ausgebucht).
-- Die Rechnung bleibt mit ihrer Nummer erhalten (lückenlos), zählt aber nicht als Einnahme.
-- Einmal im Supabase SQL Editor ausführen (auch erneut möglich). Löscht nichts.
alter table public.invoices drop constraint if exists invoices_status_check;
alter table public.invoices add constraint invoices_status_check check (status in ('offen', 'bezahlt', 'storniert', 'verzichtet'));
