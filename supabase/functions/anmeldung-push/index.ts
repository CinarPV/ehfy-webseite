// Supabase Edge Function "anmeldung-push"
// Schickt bei jeder neuen Online-Anmeldung und jeder Online-Abmeldung eine Push-Mitteilung auf deine Geräte.
// Wird von Database Webhooks aufgerufen:
//   Tabelle "registrations",   Ereignis INSERT → „Neue Anmeldung“
//   Tabelle "cancel_notices",  Ereignis INSERT → „Abmeldung“ (Stornierung mit dem Abmelde-Code)
//
// Benötigte Secrets (Supabase → Edge Functions → Secrets):
//   VAPID_PUBLIC_KEY   – derselbe Wert wie vapidPublicKey in assets/config.js
//   VAPID_PRIVATE_KEY  – der geheime Gegenschlüssel (nur hier eintragen, nie in die Webseite)
//   VAPID_SUBJECT      – mailto:ehfy@web.de

import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

Deno.serve(async req => {
  const payload = await req.json().catch(() => null);
  if (!payload?.record || payload.type !== "INSERT") return new Response("ignoriert");

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const isCancel = payload.table === "cancel_notices";
  let reg = payload.record;
  if (isCancel) {
    const { data } = await db.from("registrations").select("first_name, last_name, course_id").eq("id", payload.record.registration_id).maybeSingle();
    if (!data) return new Response("Anmeldung nicht gefunden");
    reg = data;
  } else if (reg.message === "manuell eingetragen") {
    // Selbst eingetragene Teilnehmer lösen keine Mitteilung aus
    return new Response("übersprungen");
  }
  const { data: course } = await db.from("courses").select("starts_at, location").eq("id", reg.course_id).maybeSingle();
  const { data: subs } = await db.from("push_subscriptions").select("endpoint, subscription");
  if (!subs?.length) return new Response("keine Geräte");

  webpush.setVapidDetails(
    Deno.env.get("VAPID_SUBJECT") ?? "mailto:ehfy@web.de",
    Deno.env.get("VAPID_PUBLIC_KEY")!,
    Deno.env.get("VAPID_PRIVATE_KEY")!
  );
  // Sachlich, als ganzer Satz: „Max Mustermann hat sich vom Erste-Hilfe-Kurs am So., 20.12. in Siegen abgemeldet.“
  const day = course ? new Date(course.starts_at).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" }) : "";
  const kurs = course ? `Erste-Hilfe-Kurs am ${day} in ${course.location}` : "Erste-Hilfe-Kurs";
  const name = `${reg.first_name} ${reg.last_name}`;
  const late = isCancel && payload.record.late;
  const message = JSON.stringify({
    title: isCancel ? (late ? "Kurzfristige Abmeldung (unter 48 Std.)" : "Abmeldung vom Erste-Hilfe-Kurs") : "Neue Anmeldung",
    body: isCancel
      ? `${name} hat sich vom ${kurs} abgemeldet.${late ? " Es fällt eine Ausfallgebühr an." : ""}`
      : `${name} hat sich für den ${kurs} angemeldet.`,
    courseId: reg.course_id
  });

  const results = await Promise.allSettled(subs.map(s => webpush.sendNotification(s.subscription, message)));
  // Abgemeldete Geräte aufräumen
  await Promise.all(results.map((r, i) => {
    const code = r.status === "rejected" ? (r.reason as { statusCode?: number }).statusCode : 0;
    // 404/410: Gerät abgemeldet. 400/403 mit falschem Schlüssel (nach Schlüsselwechsel): alte Anmeldung entfernen,
    // die App meldet das Gerät beim nächsten Öffnen mit dem neuen Schlüssel wieder an.
    const body = r.status === "rejected" ? String((r.reason as { body?: string }).body ?? "") : "";
    if (code === 404 || code === 410 || ((code === 400 || code === 403) && /VapidPkHashMismatch|BadJwtToken|mismatch/i.test(body)))
      return db.from("push_subscriptions").delete().eq("endpoint", subs[i].endpoint);
    if (r.status === "rejected") console.error("Push fehlgeschlagen:", r.reason);
    return null;
  }));
  return new Response("ok");
});
