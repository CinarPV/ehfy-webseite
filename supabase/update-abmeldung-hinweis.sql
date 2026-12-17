-- Hinweis bei Online-Abmeldung (Stornierung mit dem Abmelde-Code)
-- Jede Abmeldung über absage.html legt einen Hinweis an.
-- Die Verwaltung zeigt offene Hinweise als Pop-up, bis du „Verstanden“ tippst.
-- Zusätzlich kann der Hinweis eine Push-Mitteilung auslösen (siehe ANLEITUNG.md).
-- Einmal im Supabase SQL Editor ausführen (einfügen → Run).

begin;

create table if not exists public.cancel_notices (
  id bigint generated always as identity primary key,
  registration_id uuid not null references public.registrations(id) on delete cascade,
  late boolean not null default false,          -- weniger als 48 Stunden vor Kursbeginn
  created_at timestamptz not null default now(),
  seen_at timestamptz                           -- gesetzt, sobald du „Verstanden“ tippst
);
create index if not exists cancel_notices_open on public.cancel_notices (created_at) where seen_at is null;

alter table public.cancel_notices enable row level security;
drop policy if exists "admin_cancel_notices" on public.cancel_notices;
create policy "admin_cancel_notices" on public.cancel_notices
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Selbst abmelden: wie bisher, legt jetzt zusätzlich den Hinweis an
create or replace function public.cancel_registration(p_token uuid)
returns json language plpgsql security definer set search_path = public as $$
declare r public.registrations; c public.courses; v_late boolean;
begin
  select * into r from public.registrations where cancel_token = p_token for update;
  if not found then raise exception 'Anmeldung nicht gefunden. Bitte prüfe deinen Link.'; end if;
  if r.status <> 'angemeldet' then raise exception 'Diese Anmeldung wurde bereits storniert.'; end if;
  select * into c from public.courses where id = r.course_id;
  if c.starts_at <= now() then raise exception 'Der Kurs hat bereits begonnen. Bitte melde dich telefonisch.'; end if;
  v_late := c.starts_at - now() < interval '48 hours';
  update public.registrations set status = 'storniert', cancelled_at = now() where id = r.id;
  insert into public.cancel_notices (registration_id, late) values (r.id, v_late);
  return json_build_object('late', v_late, 'starts_at', c.starts_at);
end $$;

grant execute on function public.cancel_registration(uuid) to anon, authenticated;

commit;

-- Kontrolle: sollte eine Zeile „cancel_notices | true“ zeigen
select c.relname as tabelle, c.relrowsecurity as schutz_an
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'cancel_notices';
