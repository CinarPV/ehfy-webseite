-- Rechnung nicht bezahlt und du verzichtest darauf: Status „verzichtet“ (Forderung ausgebucht).
-- Die Rechnung bleibt mit ihrer Nummer erhalten (lückenlos), zählt aber nicht als Einnahme.
-- Einmal im Supabase SQL Editor ausführen (auch erneut möglich). Löscht nichts.
alter table public.invoices drop constraint if exists invoices_status_check;
alter table public.invoices add constraint invoices_status_check check (status in ('offen', 'bezahlt', 'storniert', 'verzichtet'));

-- Grund für den Verzicht (z. B. Zahlungsfrist überschritten, Kulanz, Gutschein) – wird beim Verzichten gespeichert
alter table public.invoices add column if not exists waive_note text;
create or replace function public.waive_invoice(p_id uuid, p_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Keine Berechtigung.'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'Bitte einen Grund angeben.'; end if;
  update public.invoices set status = 'verzichtet', paid_on = null, waive_note = left(trim(p_note), 300)
   where id = p_id and type = 'rechnung' and status = 'offen';
  if not found then raise exception 'Nur offene Rechnungen können auf „verzichtet“ gesetzt werden.'; end if;
end $$;
revoke execute on function public.waive_invoice(uuid, text) from public, anon;
grant execute on function public.waive_invoice(uuid, text) to authenticated;
