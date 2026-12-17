-- Push-Mitteilungen: Was ist in Supabase schon eingerichtet? Nur lesen, ändert nichts.
select 'Tabelle push_subscriptions (Geräte)' as punkt,
       case when to_regclass('public.push_subscriptions') is null then '✗ FEHLT – setup.sql (Abschnitt push_subscriptions) ausführen' else '✓ da' end as stand
union all
select 'Eingeschaltete Geräte',
       case when to_regclass('public.push_subscriptions') is null then '–'
            else (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.push_subscriptions', false, true, '')))[1]::text
                 || ' Gerät(e)' || case when (xpath('/row/n/text()', query_to_xml('select count(*) as n from public.push_subscriptions', false, true, '')))[1]::text = '0'
                 then ' – in der App: Einstellungen → Mitteilungen einschalten' else '' end end
union all
select 'Tabelle cancel_notices (Abmeldungen)',
       case when to_regclass('public.cancel_notices') is null then '✗ FEHLT – update-abmeldung-hinweis.sql ausführen' else '✓ da' end
union all
select 'Webhook Anmeldung (registrations → anmeldung-push)',
       case when exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                         where c.relname = 'registrations' and not t.tgisinternal
                           and pg_get_triggerdef(t.oid) ilike '%anmeldung-push%')
            then '✓ da' else '✗ FEHLT – Database → Webhooks: Tabelle registrations, Insert, Funktion anmeldung-push' end
union all
select 'Webhook Abmeldung (cancel_notices → anmeldung-push)',
       case when exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                         where c.relname = 'cancel_notices' and not t.tgisinternal
                           and pg_get_triggerdef(t.oid) ilike '%anmeldung-push%')
            then '✓ da' else '✗ FEHLT – Database → Webhooks: Tabelle cancel_notices, Insert, Funktion anmeldung-push' end;
