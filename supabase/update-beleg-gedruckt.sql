-- Rechnungen/Quittungen: Vermerk „gedruckt“. Eine Nummer gibt es nur beim Drucken oder beim E-Mail-Versand;
-- in der Verwaltung stehen unter „Rechnungen“ alle gedruckten und gesendeten Belege.
-- Ältere Belege werden NICHT automatisch als gedruckt markiert: In der Liste stehen nur per E-Mail gesendete
-- und ab jetzt gedruckte Belege. Alles andere steht eingeklappt darunter. Einmal ausführen (auch erneut möglich). Löscht nichts.
alter table public.invoices add column if not exists printed_at timestamptz;

create or replace function public.mark_invoices_printed(p_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Keine Berechtigung.'; end if;
  update public.invoices set printed_at = now() where id = any(p_ids) and printed_at is null;
end $$;
revoke execute on function public.mark_invoices_printed(uuid[]) from public, anon;
grant execute on function public.mark_invoices_printed(uuid[]) to authenticated;
