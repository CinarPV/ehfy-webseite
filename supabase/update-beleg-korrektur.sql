-- Rechnung/Quittung korrigieren (z. B. falscher Name oder falsche Adresse): gleiche Nummer, Betrag und Positionen bleiben.
-- Nachvollziehbar: Die alten Angaben werden im Beleg als Verlauf (history) mit Datum aufbewahrt, nichts wird spurlos überschrieben.
-- Betrag oder Leistung falsch? Dann Beleg stornieren und neu erstellen (neue Nummer) – nicht über diese Funktion.
-- Einmal im Supabase SQL Editor ausführen (auch erneut möglich). Löscht nichts.
create or replace function public.correct_invoice_recipient(p_id uuid, p_changes jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_old jsonb; v_new jsonb;
begin
  if not public.is_admin() then raise exception 'Keine Berechtigung.'; end if;
  select recipient into v_old from public.invoices where id = p_id and status <> 'storniert';
  if v_old is null then raise exception 'Beleg nicht gefunden oder storniert.'; end if;
  if coalesce(trim(p_changes->>'name'), trim(v_old->>'name'), '') = '' then raise exception 'Bitte einen Namen eintragen.'; end if;
  -- nur Name, Adresse, E-Mail dürfen sich ändern
  v_new := v_old || jsonb_strip_nulls(jsonb_build_object(
      'name', p_changes->>'name', 'street', p_changes->>'street', 'zip', p_changes->>'zip',
      'city', p_changes->>'city', 'email', p_changes->>'email'))
    || jsonb_build_object('corrected_at', now(),
      'history', coalesce(v_old->'history', '[]'::jsonb) || jsonb_build_array((v_old - 'history') || jsonb_build_object('replaced_at', now())));
  update public.invoices set recipient = v_new where id = p_id;
  return v_new;
end $$;
revoke execute on function public.correct_invoice_recipient(uuid, jsonb) from public, anon;
grant execute on function public.correct_invoice_recipient(uuid, jsonb) to authenticated;
