-- Nur anzeigen (ändert nichts): alle Rechnungen und Quittungen seit 1.11.2026 – wer, wann, gesendet oder gedruckt?
select number as "Nr.", case type when 'rechnung' then 'Rechnung' else 'Quittung' end as "Art",
       coalesce(recipient->'company'->>'name', recipient->>'name') as "Empfänger",
       to_char(issued_on, 'DD.MM.YYYY') as "Datum", total as "Betrag", status as "Status",
       case when sent_at is not null then 'gesendet ' || to_char(sent_at at time zone 'Europe/Berlin', 'DD.MM.') else '' end as "E-Mail",
       case when printed_at is not null then 'gedruckt' else '' end as "Druck"
  from public.invoices
 where issued_on >= date '2026-11-01'
 order by seq;
