-- NUR ANZEIGEN (ändert nichts): Welche Belege 2026 sind wirklich ausgegeben, welche nicht – und welche Nummer hätten sie bei lückenloser Zählung?
-- „behalten“ = per E-Mail verschickt oder als gedruckt vermerkt; bei Kursgebühr zusätzlich: Schüler steht auf der Teilnehmerliste.
-- Ausfallgebühren und Belege ohne Schüler zählen immer, wenn sie verschickt/gedruckt sind.
with b as (
  select i.*, r.on_list,
         (i.sent_at is not null or i.printed_at is not null) as ausgegeben,
         coalesce(i.items->0->>'text', '') like 'Ausfallgebühr%' as gebuehr
    from public.invoices i left join public.registrations r on r.id = i.registration_id
   where i.year = 2026
), k as (
  select b.*, (ausgegeben and status <> 'storniert' and (gebuehr or registration_id is null or coalesce(on_list, false))) as behalten from b
), n as (
  select k.*, case when behalten then '26-' || lpad((3 + row_number() over (partition by behalten order by seq))::text, 2, '0') end as neue_nr from k
)
select number as "Nr. jetzt", neue_nr as "Nr. neu",
       case when behalten then 'behalten' else 'weg (nie ausgegeben / nicht auf Liste)' end as "Vorschlag",
       case type when 'rechnung' then 'Rechnung' else 'Quittung' end as "Art",
       coalesce(recipient->'company'->>'name', recipient->>'name') as "Empfänger",
       to_char(issued_on, 'DD.MM.') as "Datum", total as "Betrag", status as "Status",
       case when sent_at is not null then 'gesendet ' || to_char(sent_at at time zone 'Europe/Berlin', 'DD.MM.') else '' end as "E-Mail",
       case when printed_at is not null then 'gedruckt' else '' end as "Druck",
       case when on_list then 'ja' when on_list is false then 'nein' else '–' end as "Teilnehmerliste",
       case when sent_at is not null and behalten and neue_nr <> number then '⚠ Kunde hat schon die alte Nr.' else '' end as "Achtung"
  from n
 order by seq;
