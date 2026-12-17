// Datenzugriff: Supabase (live) oder Demo-Modus (nur im eigenen Browser).
(function () {
  const cfg = window.EHFY_CONFIG;
  const live = Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase);

  if (!live) {
    const banner = document.createElement("div");
    banner.className = "demo-banner";
    banner.textContent = "Demo-Modus: Termine und Anmeldungen werden nur in diesem Browser gespeichert. (Admin-Passwort: demo)";
    document.body.prepend(banner);
  }

  // Fehlermeldungen verständlich auf Deutsch (nur für die Anzeige; die eigentliche Meldung bleibt für die Technik unverändert)
  window.EHFYErrText = function (raw) {
    const m = String(raw == null ? "" : raw).trim();
    if (!m) return "";
    const rules = [
      [/could not find the '([^']+)' column of '([^']+)'|column "?([\w.]+)"? (?:of relation "?\w+"? )?does not exist/i, x => `Die Datenbank ist noch nicht auf dem neuesten Stand: Das Feld „${x[1] || x[3]}“ fehlt. Bitte das zuletzt bereitgelegte SQL-Update in Supabase ausführen (SQL Editor → einfügen → Run). Danach klappt es.`],
      [/could not find the function|function [\w.]+\(.*\) does not exist/i, () => "Die Datenbank ist noch nicht auf dem neuesten Stand: Eine Funktion fehlt. Bitte das zuletzt bereitgelegte SQL-Update in Supabase ausführen."],
      [/could not find the table|relation "?[\w.]+"? does not exist/i, () => "Die Datenbank ist noch nicht auf dem neuesten Stand: Eine Tabelle fehlt. Bitte das zuletzt bereitgelegte SQL-Update in Supabase ausführen."],
      [/failed to fetch|networkerror|load failed|network request failed|internet connection appears to be offline/i, () => "Keine Verbindung zum Internet oder zum Server. Bitte die Internetverbindung prüfen und es noch einmal versuchen."],
      [/jwt expired|invalid jwt|auth session missing|not authenticated|refresh token/i, () => "Deine Anmeldung ist abgelaufen. Bitte abmelden und neu anmelden."],
      [/invalid login credentials/i, () => "E-Mail oder Passwort stimmt nicht."],
      [/row-level security|permission denied|not allowed/i, () => "Keine Berechtigung für diese Aktion. Bitte prüfen, ob du mit dem Verwaltungs-Konto angemeldet bist."],
      [/duplicate key|unique constraint|already exists/i, () => "Diesen Eintrag gibt es schon. Ein doppelter Eintrag ist nicht möglich."],
      [/violates check constraint "?([\w]+)"?/i, x => `Ein Wert ist hier nicht erlaubt (Prüfregel ${x[1]}). Bitte die Auswahl prüfen.`],
      [/violates foreign key/i, () => "Der Eintrag gehört zu einem anderen Eintrag, der fehlt oder gelöscht wurde (z. B. ein gelöschter Termin)."],
      [/value too long/i, () => "Eine Eingabe ist zu lang. Bitte kürzen."],
      [/invalid input syntax for type (\w+)/i, x => `Eine Eingabe hat das falsche Format (${({ date: "Datum", uuid: "Kennung", integer: "Zahl", numeric: "Zahl", timestamp: "Datum/Uhrzeit" })[x[1].toLowerCase()] || x[1]}). Bitte prüfen.`],
      [/timeout|timed out/i, () => "Der Server antwortet gerade nicht. Bitte gleich noch einmal versuchen."],
      [/failed to parse pdf|no pdf header|invalid pdf|encrypted/i, () => "Die PDF-Datei lässt sich nicht lesen (beschädigt, verschlüsselt oder keine echte PDF). Bitte die Vorlage neu als PDF speichern und hochladen."],
      [/bucket not found|object not found|not_found/i, () => "Die Datei wurde nicht gefunden (Vorlage oder Protokoll fehlt). Bitte unter Einstellungen hochladen."],
      [/non-2xx|edge function|functionshttperror|functionsfetcherror/i, () => "Der Mail-Dienst hat einen Fehler gemeldet. Bitte später noch einmal versuchen."],
      [/quota|storage.*full|exceeded/i, () => "Der Speicher ist voll. Bitte alte Daten löschen oder Claude fragen."],
      [/notallowederror|permission.*camera|share/i, () => "Das Gerät hat die Aktion nicht erlaubt (z. B. Teilen oder Kamera). Bitte noch einmal tippen."],
      [/cannot read propert|is not a function|is not defined|undefined|null|typeerror|referenceerror/i, () => `Interner Fehler in der App. Bitte die Seite neu laden und es noch einmal versuchen. Wenn es bleibt, ein Foto dieser Meldung an Claude schicken. (${m})`]
    ];
    for (const [re, fn] of rules) { const x = m.match(re); if (x) return fn(x); }
    // Schon deutsch? Dann so lassen. Sonst als technischen Fehler kennzeichnen.
    if (/[äöüß]|\b(bitte|nicht|der|die|das|und|ist|kein|keine|wurde)\b/i.test(m)) return m;
    return `Technischer Fehler: ${m}. Bitte noch einmal versuchen. Wenn es bleibt, ein Foto dieser Meldung an Claude schicken.`;
  };

  const countBooked = regs => regs.filter(r => r.status !== "storniert").length;
  const hoursUntil = iso => (new Date(iso) - Date.now()) / 36e5;

  // ---------- Live (Supabase) ----------
  function liveApi() {
    const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
    const check = ({ data, error }) => {
      if (error) throw new Error(error.message || "Unbekannter Fehler");
      return data;
    };
    // Die Datenbank liefert höchstens 1000 Zeilen je Abruf, darum seitenweise holen
    const fetchAll = async build => {
      const out = [];
      for (let from = 0; ; from += 1000) {
        const page = check(await build().range(from, from + 999));
        out.push(...page);
        if (page.length < 1000) return out;
      }
    };
    return {
      live: true,
      async getOpenCourses() {
        return check(await sb.rpc("get_open_courses"));
      },
      async register(d) {
        return check(await sb.rpc("register_for_course", {
          p_course_id: d.course_id, p_first_name: d.first_name, p_last_name: d.last_name,
          p_birth_date: d.birth_date || null, p_email: d.email, p_phone: d.phone,
          p_street: d.street ?? null, p_zip: d.zip ?? null, p_city: d.city ?? null,
          p_package: d.package, p_message: d.message
        }));
      },
      async getRegistration(token) {
        return check(await sb.rpc("get_registration", { p_token: token }));
      },
      async cancelRegistration(token) {
        return check(await sb.rpc("cancel_registration", { p_token: token }));
      },
      // Admin
      async signIn(email, password) {
        check(await sb.auth.signInWithPassword({ email, password }));
        const isAdmin = check(await sb.rpc("is_admin"));
        if (!isAdmin) { await sb.auth.signOut(); throw new Error("Dieses Konto hat keine Verwaltungsrechte."); }
      },
      async signOut() { await sb.auth.signOut(); },
      async hasSession() {
        const { data } = await sb.auth.getSession();
        if (!data.session) return false;
        return Boolean(check(await sb.rpc("is_admin")));
      },
      async listCourses() {
        const rows = check(await sb.from("courses").select("*, registrations(status)").order("starts_at", { ascending: true }));
        return rows.map(c => ({ ...c, booked: countBooked(c.registrations || []), registrations: undefined }));
      },
      async saveCourse(c) {
        const row = { ...c };
        delete row.booked;
        if (row.id) return check(await sb.from("courses").update(row).eq("id", row.id).select().single());
        delete row.id;
        return check(await sb.from("courses").insert(row).select().single());
      },
      async deleteCourse(id) { check(await sb.from("courses").delete().eq("id", id)); },
      async listRegistrations(courseId) {
        return check(await sb.from("registrations").select("*").eq("course_id", courseId).order("created_at"));
      },
      async addRegistration(r) {
        check(await sb.from("registrations").insert(r));
      },
      // Geräte für Push-Mitteilungen
      async savePushSubscription(subscription, device) {
        check(await sb.from("push_subscriptions").upsert({ endpoint: subscription.endpoint, subscription, device }));
      },
      async removePushSubscription(endpoint) {
        check(await sb.from("push_subscriptions").delete().eq("endpoint", endpoint));
      },
      // Online-Abmeldungen, die du noch nicht bestätigt hast (Pop-up in der Verwaltung)
      async listCancelNotices() {
        const rows = check(await sb.from("cancel_notices")
          .select("id, late, created_at, registrations(first_name, last_name, course_id, courses(starts_at, location))")
          .is("seen_at", null).order("created_at"));
        return (rows || []).map(n => ({
          id: n.id, late: n.late, created_at: n.created_at,
          first_name: n.registrations?.first_name || "", last_name: n.registrations?.last_name || "",
          course_id: n.registrations?.course_id || null,
          starts_at: n.registrations?.courses?.starts_at || null, location: n.registrations?.courses?.location || ""
        }));
      },
      async ackCancelNotices(ids) {
        if (ids.length) check(await sb.from("cancel_notices").update({ seen_at: new Date().toISOString() }).in("id", ids));
      },
      // Für den Abgleich der Verwaltung (assets/sync.js)
      // Den QR-Schlüssel nie mit einem alten Stand überschreiben: er wird nur über checkin_token gesetzt
      async putCourse({ checkin_token, ...row }) { check(await sb.from("courses").upsert(row)); },
      // Live: Bei jeder Änderung in der Datenbank (neue Anmeldung, QR-Eintragung, anderes Gerät) Bescheid geben
      subscribe(cb) {
        try {
          const ch = sb.channel("verwaltung-live");
          ["registrations", "courses"].forEach(t => ch.on("postgres_changes", { event: "*", schema: "public", table: t }, () => cb()));
          ch.subscribe();
        } catch (e) { /* dann greift das regelmäßige Nachsehen */ }
      },
      async putRegistration(row) { check(await sb.from("registrations").upsert(row)); },
      async listAllRegistrations() { return fetchAll(() => sb.from("registrations").select("*").order("created_at").order("id")); },
      async listAllInvoices() { return fetchAll(() => sb.from("invoices").select("*").order("seq", { ascending: false }).order("id")); },
      // Alte Teilnehmer: vorhandene Einträge bleiben unverändert
      async importLegacy(courses, regs, progress) {
        for (let i = 0; i < courses.length; i += 200) check(await sb.from("courses").upsert(courses.slice(i, i + 200), { ignoreDuplicates: true }));
        for (let i = 0; i < regs.length; i += 200) {
          check(await sb.from("registrations").upsert(regs.slice(i, i + 200), { ignoreDuplicates: true }));
          if (progress) progress(Math.min(i + 200, regs.length));
        }
      },
      async updateRegistration(id, patch) {
        // Gibt die gespeicherte Zeile zurück (z. B. mit der von der Datenbank vergebenen Sehtest-Nummer)
        return check(await sb.from("registrations").update(patch).eq("id", id).select("id, sehtest_nr, sehtest_nr_at").maybeSingle());
      },
      async deleteRegistration(id) { check(await sb.from("registrations").delete().eq("id", id)); },
      // Nächste Sehtest-Protokoll-Nummer (frei wählbare Startnummer)
      async getNextSehtestNr() { return check(await sb.rpc("get_next_sehtest_nr")); },
      async setNextSehtestNr(nr) { return check(await sb.rpc("set_next_sehtest_nr", { p_next: nr })); },
      async renumberSehtest(id, nr) { return check(await sb.rpc("renumber_sehtest", { p_id: id, p_new: nr })) || []; },
      async setSehtestNr(id, nr, voidOther) { return check(await sb.rpc("set_sehtest_nr", { p_id: id, p_new: nr, p_void_other: Boolean(voidOther) })); },
      async voidSehtest(id, reason) { return check(await sb.rpc("void_sehtest", { p_id: id, p_reason: reason || null })); },
      // Selbsteintragung vor Ort per QR-Code
      async checkinToken(courseId, renew) { return check(await sb.rpc("checkin_token", { p_course: courseId, p_new: Boolean(renew) })); },
      async checkinCourse(token) { return check(await sb.rpc("checkin_course", { p_token: token })); },
      async checkinGeneralToken(renew) { return check(await sb.rpc("checkin_general_token", { p_new: Boolean(renew) })); },
      async checkinCourses(token) { return check(await sb.rpc("checkin_courses", { p_token: token })); },
      async checkinRegister(d) {
        if (d.day) return check(await sb.rpc("checkin_register_day", {
          p_token: d.token, p_day: d.day, p_first_name: d.first_name, p_last_name: d.last_name, p_birth_date: d.birth_date,
          p_street: d.street, p_zip: d.zip, p_city: d.city, p_phone: d.phone, p_email: d.email, p_package: d.package, p_signature: d.signature
        }));
        if (d.course) return check(await sb.rpc("checkin_register_general", {
          p_token: d.token, p_course: d.course, p_first_name: d.first_name, p_last_name: d.last_name, p_birth_date: d.birth_date,
          p_street: d.street, p_zip: d.zip, p_city: d.city, p_phone: d.phone, p_email: d.email, p_package: d.package, p_signature: d.signature
        }));
        return check(await sb.rpc("checkin_register", {
          p_token: d.token, p_first_name: d.first_name, p_last_name: d.last_name, p_birth_date: d.birth_date,
          p_street: d.street, p_zip: d.zip, p_city: d.city, p_phone: d.phone, p_email: d.email, p_package: d.package, p_signature: d.signature
        }));
      },
      // Sehtest-Antwort nach dem Datenblatt
      async checkinSetPackage(d) {
        return check(await sb.rpc("checkin_set_package", { p_token: d.token, p_first_name: d.first_name, p_last_name: d.last_name, p_birth_date: d.birth_date, p_package: d.package }));
      },
      // Bankverbindung und Steuernummer (nur für das Verwaltungs-Konto lesbar)
      async getSettings() {
        const row = check(await sb.from("app_settings").select("value").eq("key", "issuer").maybeSingle());
        return (row && row.value) || {};
      },
      async saveSettings(value) {
        check(await sb.from("app_settings").upsert({ key: "issuer", value }));
      },
      // Vorlagen (privater Speicher)
      async getTemplate(key) {
        const { data, error } = await sb.storage.from("vorlagen").download(key + ".pdf");
        if (error) return null;
        return new Uint8Array(await data.arrayBuffer());
      },
      async saveTemplate(key, file) {
        check(await sb.storage.from("vorlagen").upload(key + ".pdf", file, { upsert: true, contentType: "application/pdf" }));
      },
      async removeTemplate(key) {
        check(await sb.storage.from("vorlagen").remove([key + ".pdf"]));
      },
      // Rechnungen und Quittungen
      async listInvoices(year) {
        return check(await sb.from("invoices").select("*").eq("year", year).order("seq", { ascending: false }));
      },
      async invoicesForRegistrations(ids) {
        if (!ids.length) return [];
        return check(await sb.from("invoices").select("*").in("registration_id", ids).neq("status", "storniert"));
      },
      async createInvoice(d) {
        return check(await sb.rpc("create_invoice", {
          p_type: d.type, p_registration_id: d.registration_id || null, p_recipient: d.recipient, p_items: d.items,
          p_issued_on: d.issued_on, p_service_date: d.service_date || null, p_payment: d.payment, p_status: d.status
        }));
      },
      async setInvoiceStatus(id, status) {
        check(await sb.from("invoices").update({ status, paid_on: status === "bezahlt" ? new Date().toISOString().slice(0, 10) : null }).eq("id", id));
      },
      // Beleg nachträglich einem Schüler zuordnen
      async waiveInvoice(id, note) {
        check(await sb.rpc("waive_invoice", { p_id: id, p_note: note }));
      },
      async correctInvoiceRecipient(id, changes) {
        return check(await sb.rpc("correct_invoice_recipient", { p_id: id, p_changes: changes }));
      },
      async markInvoicesPrinted(ids) {
        if (ids.length) check(await sb.rpc("mark_invoices_printed", { p_ids: ids }));
      },
      async setInvoiceRecipient(id, company, billTo) {
        return check(await sb.rpc("set_invoice_recipient", { p_id: id, p_company: company || null, p_bill_to: billTo }));
      },
      async linkInvoice(id, registrationId) {
        check(await sb.rpc("link_invoice", { p_id: id, p_registration: registrationId }));
      },
      // Beleg direkt über dein Postfach info@ehfy.de senden (Funktion "beleg-mail")
      // Gesendete Schreiben festhalten (Tabelle mail_log)
      async logMail(e) { check(await sb.from("mail_log").insert(e)); },
      async listMailLog(registrationId) {
        let q = sb.from("mail_log").select("*").order("created_at", { ascending: false }).limit(300);
        if (registrationId) q = q.eq("registration_id", registrationId);
        return check(await q);
      },
      async sendInvoiceMail(m) {
        const { data, error } = await sb.functions.invoke("beleg-mail", { body: m });
        if (error) {
          let msg = error.message;
          try { msg = (await error.context.json()).error || msg; } catch (e) { /* Standardtext */ }
          throw new Error(msg);
        }
        return data;
      }
    };
  }

  // Nummer weiterzählen: Ziffern am Ende hochzählen, Vorsatz und führende Nullen bleiben (S26-009 → S26-010)
  const nrPlus = nr => nr.replace(/(\d+)$/, d => String(Number(d) + 1).padStart(d.length, "0"));

  // Demo: nächste Nummer wie in der Datenbank (eingestellte Startnummer, sonst S26-…)
  function demoCheckin(db, token) {
    const day = iso => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
    const shift = n => new Date(Date.now() + n * 864e5).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
    return db.courses.find(c => token && c.checkin_token === token && c.status !== "abgesagt" && day(c.starts_at) >= shift(-2) && day(c.starts_at) <= shift(14)) || null;
  }
  function demoNextNr(db) {
    let next = null;
    try { next = localStorage.getItem("ehfy-demo-sehtest-next"); } catch (e) { /* egal */ }
    if (!next) return `S${String(new Date().getFullYear()).slice(2)}-${String(db.regs.filter(x => x.sehtest_nr).length + 1).padStart(3, "0")}`;
    while (db.regs.some(x => x.sehtest_nr === next)) next = nrPlus(next);
    try { localStorage.setItem("ehfy-demo-sehtest-next", nrPlus(next)); } catch (e) { /* egal */ }
    return next;
  }

  // ---------- Demo (localStorage) ----------
  function demoApi() {
    const KEY = "ehfy-demo-v5";
    let memory = null;
    const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());

    const seed = () => ({ courses: [], regs: [] });
    function load() {
      // Immer frisch lesen: Eine Anmeldung aus einem anderen Tab soll beim Aktualisieren erscheinen
      try { memory = JSON.parse(localStorage.getItem(KEY)) || memory; } catch (e) { /* bleibt im Speicher */ }
      if (!memory) { memory = seed(); save(); }
      return memory;
    }
    function save() { try { localStorage.setItem(KEY, JSON.stringify(memory)); } catch (e) { /* nur im Speicher */ } }
    const withBooked = (db, c) => ({ ...c, booked: countBooked(db.regs.filter(r => r.course_id === c.id)) });
    const byDate = (a, b) => new Date(a.starts_at) - new Date(b.starts_at);
    const authKey = "ehfy-demo-admin";

    return {
      live: false,
      async getOpenCourses() {
        const db = load();
        return db.courses.filter(c => c.status === "offen" && !c.intern && new Date(c.starts_at) > new Date())
          .sort(byDate).map(c => { const { address, ...rest } = withBooked(db, c); return rest; });
      },
      async register(d) {
        const db = load();
        const c = db.courses.find(x => x.id === d.course_id);
        if (!c || c.status !== "offen" || new Date(c.starts_at) <= new Date()) throw new Error("Dieser Termin ist nicht mehr buchbar.");
        if (!c.online_booking) throw new Error("Für diesen Termin ist nur eine telefonische Anmeldung möglich.");
        if (withBooked(db, c).booked >= c.capacity) throw new Error("Dieser Termin ist leider ausgebucht.");
        const r = { id: uid(), ...d, status: "angemeldet", cancel_token: uid(), created_at: new Date().toISOString(), cancelled_at: null };
        db.regs.push(r); save();
        return { cancel_token: r.cancel_token, starts_at: c.starts_at, ends_at: c.ends_at, location: c.location, address: c.address };
      },
      async getRegistration(token) {
        const db = load();
        const r = db.regs.find(x => x.cancel_token === token);
        if (!r) throw new Error("Anmeldung nicht gefunden. Bitte prüfe deinen Link.");
        const c = db.courses.find(x => x.id === r.course_id);
        return { first_name: r.first_name, last_name: r.last_name, status: r.status, package: r.package, starts_at: c.starts_at, ends_at: c.ends_at, location: c.location, course_status: c.status };
      },
      async cancelRegistration(token) {
        const db = load();
        const r = db.regs.find(x => x.cancel_token === token);
        if (!r) throw new Error("Anmeldung nicht gefunden. Bitte prüfe deinen Link.");
        if (r.status !== "angemeldet") throw new Error("Diese Anmeldung wurde bereits storniert.");
        const c = db.courses.find(x => x.id === r.course_id);
        if (new Date(c.starts_at) <= new Date()) throw new Error("Der Kurs hat bereits begonnen. Bitte melde dich telefonisch.");
        r.status = "storniert"; r.cancelled_at = new Date().toISOString(); save();
        return { late: hoursUntil(c.starts_at) < cfg.cancelHours, starts_at: c.starts_at };
      },
      async signIn(email, password) {
        if (password !== "demo") throw new Error("Falsches Passwort. (Demo-Passwort: demo)");
        try { sessionStorage.setItem(authKey, "1"); } catch (e) { /* egal */ }
        this._authed = true;
      },
      async signOut() { try { sessionStorage.removeItem(authKey); } catch (e) { /* egal */ } this._authed = false; },
      async hasSession() {
        try { return this._authed || sessionStorage.getItem(authKey) === "1"; } catch (e) { return Boolean(this._authed); }
      },
      async listCourses() { const db = load(); return db.courses.slice().sort(byDate).map(c => withBooked(db, c)); },
      async saveCourse(c) {
        const db = load();
        const row = { ...c }; delete row.booked;
        if (row.id) { const i = db.courses.findIndex(x => x.id === row.id); db.courses[i] = { ...db.courses[i], ...row }; }
        else { row.id = uid(); db.courses.push(row); }
        save(); return row;
      },
      async deleteCourse(id) { const db = load(); db.courses = db.courses.filter(c => c.id !== id); db.regs = db.regs.filter(r => r.course_id !== id); save(); },
      async listRegistrations(courseId) { return load().regs.filter(r => r.course_id === courseId); },
      async savePushSubscription() { /* im Demo-Modus nur Test-Mitteilung */ },
      async removePushSubscription() { },
      async listCancelNotices() { return []; },
      async ackCancelNotices() { },
      // Demo: Änderungen aus einem anderen Fenster (z. B. QR-Seite) bemerken
      subscribe(cb) { window.addEventListener("storage", () => cb()); },
      async putCourse(row) {
        const db = load(), i = db.courses.findIndex(c => c.id === row.id);
        if (i >= 0) db.courses[i] = { ...db.courses[i], ...row }; else db.courses.push(row);
        save();
      },
      async putRegistration(row) {
        const db = load(), i = db.regs.findIndex(r => r.id === row.id);
        const full = { status: "angemeldet", cancel_token: uid(), created_at: new Date().toISOString(), cancelled_at: null, ...row };
        if (i >= 0) db.regs[i] = { ...db.regs[i], ...row }; else db.regs.push(full);
        // Wie in der Datenbank: Sehtest-Nummer beim ersten Ergebnis
        const r = db.regs.find(x => x.id === row.id);
        if (r.sehtest_passed != null && !r.sehtest_nr) r.sehtest_nr = demoNextNr(db);
        save();
      },
      async listAllRegistrations() { return load().regs.map(r => ({ ...r })); },
      async importLegacy(courses, regs, progress) {
        const db = load();
        for (const c of courses) if (!db.courses.some(x => x.id === c.id)) db.courses.push(c);
        for (const r of regs) if (!db.regs.some(x => x.id === r.id)) db.regs.push({ cancel_token: uid(), cancelled_at: null, ...r });
        save();
        if (progress) progress(regs.length);
      },
      async listAllInvoices() { return (load().invoices || []).map(i => ({ ...i })); },
      async addRegistration(r) {
        const db = load();
        db.regs.push({ id: uid(), status: "angemeldet", cancel_token: uid(), created_at: new Date().toISOString(), cancelled_at: null, ...r });
        save();
      },
      async updateRegistration(id, patch) {
        const db = load(), r = db.regs.find(x => x.id === id);
        const first = r.sehtest_passed == null;
        Object.assign(r, patch);
        // Wie in der Datenbank: Nummer erst beim ersten Ergebnis
        if (r.sehtest_passed != null && !r.sehtest_nr && !r.sehtest_void_at && first) r.sehtest_nr = demoNextNr(db);
        save();
        return { id, sehtest_nr: r.sehtest_nr || null };
      },
      async deleteRegistration(id) {
        const db = load(), gone = db.regs.find(r => r.id === id);
        db.regs = db.regs.filter(r => r.id !== id);
        // Wie in der Datenbank: war es die letzte vergebene Nummer, zählt der Zähler zurück
        let next = null;
        try { next = localStorage.getItem("ehfy-demo-sehtest-next"); } catch (e) { /* egal */ }
        if (gone && gone.sehtest_nr && next) {
          const pre = x => x.replace(/\d+$/, ""), num = x => Number((x.match(/(\d+)$/) || [])[1]);
          const same = db.regs.filter(r => /\d$/.test(r.sehtest_nr || "") && pre(r.sehtest_nr) === pre(next)).sort((a, b) => num(b.sehtest_nr) - num(a.sehtest_nr));
          const cand = same[0] ? nrPlus(same[0].sehtest_nr) : gone.sehtest_nr;
          if (pre(cand) === pre(next) && num(cand) < num(next)) try { localStorage.setItem("ehfy-demo-sehtest-next", cand); } catch (e) { /* egal */ }
        }
        save();
      },
      async getSettings() {
        try { return JSON.parse(localStorage.getItem("ehfy-demo-settings")) || {}; } catch (e) { return {}; }
      },
      async getNextSehtestNr() {
        let next = null;
        try { next = localStorage.getItem("ehfy-demo-sehtest-next"); } catch (e) { /* egal */ }
        if (!next) return null;
        const db = load();
        while (db.regs.some(x => x.sehtest_nr === next)) next = nrPlus(next);
        return next;
      },
      // Wie renumber_sehtest in der Datenbank: spätere Nummern rücken nach, ausgestellte werden markiert
      async renumberSehtest(id, nr) {
        nr = String(nr || "").trim();
        if (!/\d$/.test(nr)) throw new Error("Die Nummer muss mit einer Zahl enden, z. B. 3868.");
        const db = load(), r = db.regs.find(x => x.id === id);
        if (!r || !r.sehtest_nr) throw new Error("Dieser Sehtest hat noch keine Nummer.");
        if (r.sehtest_nr === nr) return [];
        const pre = x => x.replace(/\d+$/, ""), num = x => Number((x.match(/(\d+)$/) || [])[1]);
        const after = db.regs.filter(x => x.id !== id && /\d$/.test(x.sehtest_nr || "") && pre(x.sehtest_nr) === pre(r.sehtest_nr) && num(x.sehtest_nr) > num(r.sehtest_nr))
          .sort((a, b) => num(a.sehtest_nr) - num(b.sehtest_nr));
        const plus = k => nr.replace(/(\d+)$/, d => String(Number(d) + k).padStart(d.length, "0"));
        const wanted = [nr, ...after.map((_, i) => plus(i + 1))], moved = new Set([id, ...after.map(x => x.id)]);
        const clash = db.regs.find(x => !moved.has(x.id) && wanted.includes(x.sehtest_nr));
        if (clash) throw new Error(`Die Nummer ${clash.sehtest_nr} ist schon vergeben.`);
        [r, ...after].forEach((x, i) => { if (x.sehtest_issued_at && x.sehtest_nr !== wanted[i]) x.sehtest_reissue = true; x.sehtest_nr = wanted[i]; });
        try { localStorage.setItem("ehfy-demo-sehtest-next", plus(after.length + 1)); } catch (e) { /* egal */ }
        save();
        return [r, ...after].filter(x => x.sehtest_issued_at && x.sehtest_reissue).map(x => ({ name: `${x.first_name} ${x.last_name}`, nr: x.sehtest_nr }));
      },
      // Nummer setzen / Ausschuss (Demo, wie in der Datenbank)
      async voidSehtest(id, reason) {
        const db = load(), r = db.regs.find(x => x.id === id);
        const nr = r.sehtest_nr || null;
        Object.assign(r, { sehtest_void_at: new Date().toISOString(), sehtest_void_nr: nr || r.sehtest_void_nr || null, sehtest_void_reason: reason || null, sehtest_nr: null, sehtest_issued_at: null, sehtest_reissue: false });
        save();
        return nr;
      },
      async setSehtestNr(id, nr, voidOther) {
        nr = String(nr || "").trim();
        if (!/\d$/.test(nr)) throw new Error("Die Nummer muss mit einer Zahl enden, z. B. 3869.");
        let db = load();
        const o = db.regs.find(x => x.sehtest_nr === nr && x.id !== id);
        if (o && !voidOther) throw new Error(`BELEGT|${o.first_name} ${o.last_name}|${o.sehtest_issued_at ? "ja" : "nein"}`);
        if (o) { await this.voidSehtest(o.id, "Nummer an anderen Sehtest vergeben"); db = load(); }
        const r = db.regs.find(x => x.id === id);
        r.sehtest_nr = nr; r.sehtest_void_at = null;
        let next = null;
        try { next = localStorage.getItem("ehfy-demo-sehtest-next"); } catch (e) { /* egal */ }
        const num = x => Number((x.match(/(\d+)$/) || [])[1]);
        if (next && nr.replace(/\d+$/, "") === next.replace(/\d+$/, "") && num(nr) >= num(next)) {
          try { localStorage.setItem("ehfy-demo-sehtest-next", nrPlus(nr)); } catch (e) { /* egal */ }
        }
        save();
        return nr;
      },
      // Selbsteintragung vor Ort (Demo, wie in der Datenbank)
      async checkinToken(courseId, renew) {
        const db = load(), c = db.courses.find(x => x.id === courseId);
        if (!c) throw new Error("Termin nicht gefunden.");
        if (!c.checkin_token || renew) { c.checkin_token = uid(); save(); }
        return c.checkin_token;
      },
      async checkinCourse(token) {
        const c = demoCheckin(load(), token);
        return c ? { starts_at: c.starts_at, ends_at: c.ends_at } : null;
      },
      async checkinGeneralToken(renew) {
        let t = null;
        try { t = localStorage.getItem("ehfy-demo-checkin"); if (!t || renew) { t = uid(); localStorage.setItem("ehfy-demo-checkin", t); } } catch (e) { /* egal */ }
        return t;
      },
      async checkinCourses(token) {
        let t = null;
        try { t = localStorage.getItem("ehfy-demo-checkin"); } catch (e) { /* egal */ }
        if (!token || token !== t) return null;
        const day = iso => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
        const shift = n => new Date(Date.now() + n * 864e5).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
        return load().courses.filter(c => c.status !== "abgesagt" && day(c.starts_at) >= shift(-7) && day(c.starts_at) <= shift(30))
          .sort((a, b) => a.starts_at.localeCompare(b.starts_at)).map(c => ({ id: c.id, starts_at: c.starts_at, ends_at: c.ends_at }));
      },
      async checkinRegister(d) {
        // Erst die Kursliste prüfen, danach laden (sonst speichert save() einen anderen Stand)
        const list = d.course || d.day ? await this.checkinCourses(d.token) : null;
        const db = load();
        let c = d.course ? (list && list.some(x => x.id === d.course) ? db.courses.find(x => x.id === d.course) : null) : d.day ? null : demoCheckin(db, d.token);
        if (d.day && list) {
          // Tag gewählt: Kurs an diesem Tag nehmen oder einen internen anlegen (wie in Supabase)
          const now = d.day;
          c = db.courses.find(x => x.status !== "abgesagt" && new Date(x.starts_at).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" }) === now);
          if (!c) {
            c = { id: uid(), starts_at: new Date(`${now}T10:00`).toISOString(), ends_at: new Date(`${now}T17:30`).toISOString(),
              location: "Siegen", address: "Selims Fahrschule, Hagener Straße 20, 57072 Siegen", capacity: 30, online_booking: false,
              status: "offen", intern: true, note: "Intern – automatisch über das Teilnehmerdatenblatt angelegt. Ort und Uhrzeit bitte prüfen.",
              created_at: new Date().toISOString() };
            db.courses.push(c);
          }
        }
        if (!c) throw new Error("Dieser QR-Code ist nicht mehr gültig. Bitte wende dich an deinen Kursleiter.");
        if (!d.signature || !d.signature.startsWith("data:image/png;base64,")) throw new Error("Bitte unterschreiben.");
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(d.email || "").trim())) throw new Error("Bitte deine E-Mail-Adresse eintragen (für Quittung oder Rechnung).");
        // Wie in Supabase: Steht der Schüler schon im Kurs, werden seine Daten durch das Datenblatt ersetzt (kein zweiter Eintrag)
        const key = t => String(t || "").toLowerCase().replace(/ß/g, "ss").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
          .replace(/ı/g, "i").replace(/ł/g, "l").replace(/ø/g, "o").replace(/[^a-z]/g, "").replace(/ae/g, "a").replace(/oe/g, "o").replace(/ue/g, "u");
        const fits = (a, b) => { a = key(a); b = key(b); return !!a && !!b && (a === b || (a.length >= 3 && b.includes(a)) || (b.length >= 3 && a.includes(b))); };
        const hit = db.regs.filter(x => x.course_id === c.id && x.status !== "storniert" && (
            (key(x.last_name) === key(d.last_name) && fits(x.first_name, d.first_name))
            || (key(x.last_name) === key(d.first_name) && key(x.first_name) === key(d.last_name))
            || (key(x.last_name) === key(d.last_name) && x.birth_date === d.birth_date)))
          .sort((x, y) => (y.birth_date === d.birth_date) - (x.birth_date === d.birth_date) || (!y.checkin_at) - (!x.checkin_at) || String(x.created_at).localeCompare(String(y.created_at)))[0];
        const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
        if (hit) {
          Object.assign(hit, { first_name: d.first_name.trim(), last_name: d.last_name.trim(), birth_date: d.birth_date,
            street: d.street, zip: d.zip, city: d.city, phone: d.phone || hit.phone || null, email: d.email || hit.email || null,
            signature_png: d.signature, checkin_at: new Date().toISOString() });
          if (new Date(c.starts_at).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" }) <= today && ["angemeldet", "nicht_erschienen"].includes(hit.status)) hit.status = "teilgenommen";
          save();
          return d.first_name.trim();
        }
        db.regs.push({ id: uid(), course_id: c.id, first_name: d.first_name.trim(), last_name: d.last_name.trim(), birth_date: d.birth_date,
          street: d.street, zip: d.zip, city: d.city, phone: d.phone || null, email: d.email || null, package: d.package === "komplett" ? "komplett" : "kurs",
          status: new Date(c.starts_at).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" }) <= today ? "teilgenommen" : "angemeldet",
          message: "manuell eingetragen", signature_png: d.signature, checkin_at: new Date().toISOString(), created_at: new Date().toISOString(), cancel_token: uid() });
        save();
        return d.first_name.trim();
      },
      async checkinSetPackage(d) {
        const db = load(), k = t => String(t || "").trim().toLowerCase();
        const r = db.regs.filter(x => x.checkin_at && Date.now() - new Date(x.checkin_at) < 30 * 60e3 && x.birth_date === d.birth_date
          && k(x.first_name) === k(d.first_name) && k(x.last_name) === k(d.last_name)).sort((x, y) => String(y.checkin_at).localeCompare(String(x.checkin_at)))[0];
        if (!r) return false;
        r.package = d.package === "komplett" ? "komplett" : "kurs";
        save();
        return true;
      },
      async setNextSehtestNr(nr) {
        nr = String(nr || "").trim();
        if (!/\d$/.test(nr)) throw new Error("Die Nummer muss mit einer Zahl enden, z. B. 1250 oder S26-045.");
        if (load().regs.some(x => x.sehtest_nr === nr)) throw new Error(`Die Nummer ${nr} ist schon vergeben.`);
        try { localStorage.setItem("ehfy-demo-sehtest-next", nr); } catch (e) { /* egal */ }
        return nr;
      },
      async saveSettings(value) {
        try { localStorage.setItem("ehfy-demo-settings", JSON.stringify(value)); } catch (e) { /* nur für diese Sitzung */ }
      },
      // Vorlagen nur in diesem Browser
      async getTemplate(key) {
        try {
          const b64 = localStorage.getItem("ehfy-demo-tpl-" + key);
          if (!b64) return null;
          const bin = atob(b64), out = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
          return out;
        } catch (e) { return null; }
      },
      async saveTemplate(key, file) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        try { localStorage.setItem("ehfy-demo-tpl-" + key, btoa(bin)); }
        catch (e) { throw new Error("Die Vorlage ist zu groß für den Demo-Speicher dieses Browsers."); }
      },
      async removeTemplate(key) { try { localStorage.removeItem("ehfy-demo-tpl-" + key); } catch (e) { /* egal */ } },
      async listInvoices(year) {
        return (load().invoices || []).filter(i => i.year === year).sort((a, b) => b.seq - a.seq);
      },
      async invoicesForRegistrations(ids) {
        return (load().invoices || []).filter(i => ids.includes(i.registration_id) && i.status !== "storniert");
      },
      async createInvoice(d) {
        const db = load();
        db.invoices = db.invoices || []; db.counters = db.counters || {};
        if (!d.items || !d.items.length) throw new Error("Die Rechnung braucht mindestens eine Position.");
        const issued = d.issued_on || new Date().toISOString().slice(0, 10);
        const year = Number(issued.slice(0, 4));
        const seq = (db.counters[year] || (cfg.documents.lastNumberBefore || {})[year] || 0) + 1;
        db.counters[year] = seq;
        const inv = {
          id: uid(), number: `${String(year).slice(2)}-${String(seq).padStart(2, "0")}`, year, seq, type: d.type,
          registration_id: d.registration_id || null, recipient: d.recipient, items: d.items,
          total: Math.round(d.items.reduce((s, i) => s + i.qty * i.price, 0) * 100) / 100,
          issued_on: issued, service_date: d.service_date || null, payment: d.payment || "bar",
          status: d.status || "offen", paid_on: d.status === "bezahlt" ? issued : null, created_at: new Date().toISOString()
        };
        db.invoices.push(inv); save();
        return inv;
      },
      async setInvoiceStatus(id, status) {
        const inv = (load().invoices || []).find(i => i.id === id);
        inv.status = status; inv.paid_on = status === "bezahlt" ? new Date().toISOString().slice(0, 10) : null; save();
      },
      async waiveInvoice(id, note) {
        const inv = (load().invoices || []).find(i => i.id === id);
        inv.status = "verzichtet"; inv.paid_on = null; inv.waive_note = note; save();
      },
      async correctInvoiceRecipient(id, changes) {
        const inv = (load().invoices || []).find(i => i.id === id);
        const { history = [], ...old } = inv.recipient || {};
        inv.recipient = { ...inv.recipient, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v != null)), corrected_at: new Date().toISOString(),
          history: [...history, { ...old, replaced_at: new Date().toISOString() }] };
        save(); return inv.recipient;
      },
      async markInvoicesPrinted(ids) {
        const d = load(); (d.invoices || []).forEach(i => { if (ids.includes(i.id) && !i.printed_at) i.printed_at = new Date().toISOString(); }); save();
      },
      async setInvoiceRecipient(id, company, billTo) {
        const inv = (load().invoices || []).find(i => i.id === id);
        inv.recipient = { ...inv.recipient, bill_to: billTo, ...(company ? { company } : {}) }; save();
        return inv.recipient;
      },
      async linkInvoice(id, registrationId) {
        const inv = (load().invoices || []).find(i => i.id === id);
        inv.registration_id = registrationId; save();
      },
      async logMail(e) { const d = load(); d.mailLog = [{ id: uid(), created_at: new Date().toISOString(), ...e }, ...(d.mailLog || [])]; save(); },
      async listMailLog(registrationId) { return (load().mailLog || []).filter(x => !registrationId || x.registration_id === registrationId); },
      async sendInvoiceMail(m) {
        // Im Demo-Modus wird nichts verschickt – nur vermerkt
        await new Promise(r => setTimeout(r, 600));
        const inv = (load().invoices || []).find(i => i.id === m.invoice_id);
        if (inv) { inv.sent_at = new Date().toISOString(); inv.sent_to = m.to; save(); }
        return { ok: true, demo: true };
      }
    };
  }

  window.EHFY_DB = live ? liveApi() : demoApi();
})();
