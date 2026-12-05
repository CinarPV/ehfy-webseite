// Einnahmen & Ausgaben: grobe Übersicht je Kurstag, AED, Ausgaben und Fahrtenbuch.
// Nichts läuft automatisch: Kurstage und Fahrten werden per Klick übernommen und beim erneuten Klick überschrieben.
// Die Daten liegen in den privaten Einstellungen und werden mit „Synchronisieren“ übertragen.
(function () {
  const db = window.EHFY_DB, cfg = window.EHFY_CONFIG;
  const root = document.getElementById("finance-view");
  if (!root) return;
  const esc = s => window.EHFY.esc(s);
  const CATEGORIES = ["Internet", "Fahrtkosten", "Bankgebühren", "Handy", "Abschreibungen", "Sonstiges"];
  const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
  const pad = n => String(n).padStart(2, "0");
  const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => dayKey(new Date());
  const shiftDay = (key, days) => { const d = new Date(key + "T12:00"); d.setDate(d.getDate() + days); return dayKey(d); };
  const dateText = key => new Date(key + "T12:00").toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
  const eur = n => (Number(n) || 0).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
  const num = v => { const n = parseFloat(String(v ?? "").replace(/\s|€/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
  const round2 = n => Math.round(n * 100) / 100;
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random()}`);

  let settings = {}, fin = null, courses = [], regs = [];
  // Schüler mit offener Rechnung (Geld noch nicht da) oder „verzichtet“: zählen nicht als Einnahme
  let unpaidRegs = new Set();
  // Freie Rechnungen/Quittungen ohne Schüler (z. B. AED-Einweisung, Gruppe, Ersatzbescheinigung): zählen automatisch, sobald bezahlt
  let freeIncomes = [];
  const otherAll = () => [...fin.other, ...freeIncomes];
  let year = new Date().getFullYear();
  const picked = new Set();
  const pickedTrips = new Set();

  const blank = () => ({ rate: 0.3, home: "", km: {}, incomes: {}, aed: [], firm: [], fees: [], other: [], expenses: [], trips: [], routes: [], tripsDone: {} });
  // Neuanfang: Kurstage vor dem 14.11.2026 zählen nicht und werden nicht angezeigt
  const START = "2026-11-14";
  const HOME_KM = 6.5; // einfache Strecke von zu Hause zum Kursort
  const inYear = key => String(key || "").slice(0, 4) === String(year);
  const sum = (list, f) => round2(list.reduce((s, x) => s + num(f(x)), 0));

  async function save() {
    settings = { ...(await db.getSettings()), finance: fin };
    await db.saveSettings(settings);
    if (window.EHFYAdmin) window.EHFYAdmin.settingsChanged();
    draw();
  }

  // Einnahmen eines Kurses = wer „Auf Teilnehmerliste“ angekreuzt ist (genau wie auf der ausgedruckten Liste).
  // Betrag: alter Preis aus der Notiz, sonst das gebuchte Paket, minus Gutschein.
  function attendance(course) {
    const here = regs.filter(r => r.course_id === course.id && r.on_list && r.status !== "storniert" && r.payment_method !== "paypal_privat" && !unpaidRegs.has(r.id));
    // Preis genau wie auf der Teilnehmerliste fürs Finanzamt: mit Sehtest (gebucht oder gemacht) oder ohne, minus Gutschein
    const price = r => {
      const st = r.package === "komplett" || (r.sehtest_passed != null && !r.sehtest_void_at);
      const p = cfg.packages.find(x => x.key === (st ? "komplett" : "kurs")) || cfg.packages[0];
      return p ? num(p.price) : 0;
    };
    const off = r => Math.min(num(r.discount), price(r));
    // Bezahlte Ausfallgebühren dieses Kurses (Betrag aus der Notiz, sonst die übliche Gebühr)
    const feeOf = r => { const m = /Ausfallgebühr:\s*([\d.,]+)\s*€/.exec(r.message || ""); return m ? num(m[1]) : num(cfg.documents.noShowFee); };
    const paidFees = regs.filter(r => r.course_id === course.id && r.fee_state === "bezahlt");
    // Tagessumme laut Papierliste (wenn Namen fehlen) geht vor
    const fixed = /Summe laut Papierliste:\s*([\d.,]+)\s*€/.exec(course.note || "");
    const computed = round2(here.reduce((s, r) => s + price(r) - off(r), 0));
    return { count: here.length, discount: round2(here.reduce((s, r) => s + Math.max(0, off(r)), 0)), amount: fixed ? num(fixed[1]) : computed,
      fees: round2(paidFees.reduce((s, r) => s + feeOf(r), 0)), feeCount: paidFees.length };
  }
  // Alle vergangenen Kurse des Jahres mit Teilnehmern auf der Teilnehmerliste – auch ältere (z. B. aus den Papierlisten,
  // auch wenn der Kurs schon aus der alten App da war). Ohne Häkchen „Auf Teilnehmerliste“ erscheint ein Kurs nicht.
  const coursesOfYear = () => courses
    .filter(c => { const k = dayKey(new Date(c.starts_at)); return inYear(k) && k <= today() && c.status !== "abgesagt" && (attendance(c).count > 0 || fin.incomes[c.id]); })
    .sort((a, b) => b.starts_at.localeCompare(a.starts_at));

  function locationNames() {
    const names = new Set((Array.isArray(settings.locations) ? settings.locations : cfg.locations).map(l => l.name));
    coursesOfYear().forEach(c => names.add(c.location));
    return [...names];
  }

  // Prüfwerte, Stand 2025. Für § 19 UStG zählt der Umsatz, nicht der Gewinn.
  const LIMIT_REVENUE = 25000;
  function incomeOfYear(y) {
    const of = list => list.filter(x => String(x.date).slice(0, 4) === String(y));
    return sum(Object.values(fin.incomes).filter(x => String(x.date).slice(0, 4) === String(y)), x => x.amount)
      + sum(Object.values(fin.incomes).filter(x => String(x.date).slice(0, 4) === String(y)), x => x.fees || 0)
      + sum(of(fin.aed), x => x.amount) + sum(of(fin.firm), x => x.amount) + sum(of(fin.fees), x => x.amount) + sum(of(otherAll()), x => x.amount);
  }
  function limitCard(totalIncome, totalOut) {
    const profit = round2(totalIncome - totalOut);
    const share = Math.min(100, Math.round(totalIncome / LIMIT_REVENUE * 100));
    const warn = totalIncome > LIMIT_REVENUE ? "over" : share >= 80 ? "near" : "";
    return `<div class="card fin-card">
      <h3>Gewinn ${year}</h3>
      <div class="fin-sumline"><span>Einnahmen gesamt</span><b>${eur(totalIncome)}</b></div>
      <div class="fin-sumline"><span>Ausgaben gesamt</span><b>− ${eur(totalOut)}</b></div>
      <div class="fin-sumline fin-profit"><span>Gewinn</span><b>${eur(profit)}</b></div>
      <h4 style="margin:18px 0 6px">Kleinunternehmer-Grenze</h4>
      <p class="small" style="margin:0 0 8px">Hier zählt der <strong>Umsatz</strong>, nicht der Gewinn: ${eur(totalIncome)} von ${eur(LIMIT_REVENUE)} (${share} %).</p>
      <div class="fin-bar ${warn}"><i style="width:${share}%"></i></div>
      ${warn === "over" ? '<p class="notice notice-danger small" style="margin-top:10px">Die Grenze ist überschritten. Sprich bitte mit deinem Steuerberater, denn ab dem Folgejahr kann die Regelung entfallen.</p>'
        : warn === "near" ? '<p class="notice notice-warn small" style="margin-top:10px">Du näherst dich der Grenze. Sprich am besten rechtzeitig mit deinem Steuerberater.</p>' : ""}
      <p class="small muted" style="margin:10px 0 0">Nur eine Orientierung nach deinen Einträgen, nach Stand 2025: Der Umsatz des Vorjahres darf höchstens 25.000 € betragen, der des laufenden Jahres höchstens 100.000 €. Überschreitest du 100.000 € im laufenden Jahr, entfällt die Regelung sofort.</p>
    </div>`;
  }

  // ---------- Darstellung ----------
  function monthGroups(rows, cell, cols) {
    const months = new Map();
    for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
      const m = r.date.slice(5, 7);
      if (!months.has(m)) months.set(m, []);
      months.get(m).push(r);
    }
    return [...months].map(([m, list]) => `
      <tr class="fin-month"><td colspan="${cols}">${MONTHS[Number(m) - 1]}</td></tr>
      ${list.map(cell).join("")}
      <tr class="fin-sub"><td colspan="${cols - 2}">Zwischensumme ${MONTHS[Number(m) - 1]}</td><td class="fin-num">${eur(sum(list, x => x.amount))}</td><td></td></tr>`).join("");
  }
  const table = (head, body) => `<div class="table-wrap"><table class="fin-table"><thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>`;
  const removeBtn = (kind, id) => `<button class="btn btn-sm btn-outline" type="button" data-fin-del="${kind}" data-id="${esc(id)}" title="Aus der Übersicht entfernen">✕</button>`;

  function draw() {
    const incomes = Object.entries(fin.incomes).map(([id, x]) => ({ id, ...x })).filter(x => inYear(x.date));
    const aed = fin.aed.filter(x => inYear(x.date));
    const firm = fin.firm.filter(x => inYear(x.date));
    const fees = fin.fees.filter(x => inYear(x.date));
    const other = otherAll().filter(x => inYear(x.date));
    const expenses = fin.expenses.filter(x => inYear(x.date));
    const trips = fin.trips.filter(x => inYear(x.date)).sort((a, b) => a.date.localeCompare(b.date));
    const list = coursesOfYear();
    const totalIn = sum(incomes, x => x.amount), totalAed = sum(aed, x => x.amount), totalFirm = sum(firm, x => x.amount), totalFees = sum(fees, x => x.amount), totalOther = sum(other, x => x.amount), totalOut = sum(expenses, x => x.amount);
    const kmTotal = round2(trips.reduce((s, t) => s + num(t.km), 0));

    const years = [...new Set([new Date().getFullYear(), year, ...courses.map(c => new Date(c.starts_at).getFullYear())])].sort((a, b) => b - a);
    root.innerHTML = `
      <div class="admin-bar" style="margin-bottom:14px">
        <h2 style="margin:0;font-size:1.4rem">Einnahmen &amp; Ausgaben</h2>
        <select id="fin-year" class="chip-btn" aria-label="Jahr">${years.map(y => `<option value="${y}" ${y === year ? "selected" : ""}>${y}</option>`).join("")}</select>
      </div>
      <p class="form-error" id="fin-error" role="alert"></p>
      ${notice ? `<p class="notice notice-ok" role="status" style="margin-bottom:12px">${notice}</p>` : ""}

      ${pendingNotice(list)}
      <div class="card fin-card">
        <h3>Ergebnis ${year}</h3>
        ${resultTable(incomes, aed, firm, fees, other, expenses)}
        <div class="btn-row" style="margin-top:12px">
          <button class="btn" type="button" id="fin-print">Drucken</button>
          <button class="btn btn-ghost" type="button" id="fin-download">Als PDF herunterladen</button>
        </div>
      </div>

      <div class="card fin-card">
        <h3>Kurstage übernehmen</h3>
        <p class="small muted">Alle vergangenen Kurstage des Jahres mit Teilnehmern auf der Teilnehmerliste. Tage anhaken und übernehmen: Gezählt werden die Teilnehmer auf der Teilnehmerliste (PayPal privat nicht). Beim Übernehmen kommen Vortag, Kurstag und Folgetag (je ${HOME_KM.toLocaleString("de-DE")} km hin und zurück) automatisch ins Fahrtenbuch. Erneutes Übernehmen überschreibt den Tag.</p>
        <div class="btn-row" style="margin-bottom:10px">
          <button class="btn btn-sm btn-ghost" type="button" id="fin-pick-all">Alle auswählen</button>
          <button class="btn btn-sm btn-ghost" type="button" id="fin-pick-none">Auswahl leeren</button>
          <button class="btn btn-sm" type="button" id="fin-take">In die Rechnung übernehmen (${[...picked].filter(id => list.some(c => c.id === id)).length})</button>
          <button class="btn btn-sm btn-ghost" type="button" id="fin-trips">Fahrten ins Fahrtenbuch (${[...picked].filter(id => list.some(c => c.id === id)).length})</button>
        </div>
        ${list.length ? `<div class="fin-scroll">${table(["", "Kurstag", "Ort", "Schüler", "Betrag", "Ausfall", "Stand", ""], list.map(c => {
          const key = dayKey(new Date(c.starts_at)), a = attendance(c), done = fin.incomes[c.id];
          return `<tr><td><input type="checkbox" data-pick="${c.id}" aria-label="${dateText(key)} auswählen" ${picked.has(c.id) ? "checked" : ""}></td>
            <td>${dateText(key)}</td><td>${esc(c.location)}</td><td class="fin-num">${a.count}</td><td class="fin-num">${eur(a.amount)}</td><td class="fin-num">${a.fees ? `${eur(a.fees)} <span class="small muted">(${a.feeCount})</span>` : "–"}</td>
            <td class="small">${done ? (num(done.amount) !== a.amount || num(done.count) !== a.count || num(done.fees) !== a.fees ? "weicht ab, neu übernehmen?" : "✓ übernommen") : "–"}${fin.trips.some(t => t.courseId === c.id) ? " · Fahrten ✓" : ""}</td>
            <td><button class="btn btn-sm ${done ? "btn-ghost" : ""}" type="button" data-take-one="${c.id}">${done ? "Neu übernehmen" : "Übernehmen"}</button></td></tr>`;
        }).join(""))}</div>` : '<p class="muted small">In diesem Jahr gibt es noch keine vergangenen Kurstage.</p>'}
        ${hiddenCourses(list)}
      </div>

      <div class="card fin-card">
        <h3>Einnahmen aus Kursen: ${eur(totalIn)}</h3>
        ${incomes.length ? table(["Tag", "Ort", "Gutscheine", "Ausfallgebühr", "Personen", "Betrag", ""], monthGroups(incomes, x => `<tr>
            <td>${dateText(x.date)}</td><td>${esc(x.location)}</td><td class="fin-num">${x.discount ? "− " + eur(x.discount) : "–"}</td><td class="fin-num">${num(x.fees) ? `${eur(x.fees)} (${x.feeCount || 1})` : "–"}</td>
            <td><input class="fin-input-sm" inputmode="numeric" data-income="${x.id}" data-field="count" value="${x.count}" aria-label="Schüler"></td>
            <td><input class="fin-input" inputmode="decimal" data-income="${x.id}" data-field="amount" value="${String(x.amount).replace(".", ",")}" aria-label="Betrag"></td>
            <td>${removeBtn("income", x.id)}</td></tr>`, 7) + `<tr class="fin-total"><td colspan="3">Gesamt</td><td class="fin-num">${eur(sum(incomes, x => x.fees || 0))}</td><td></td><td class="fin-num">${eur(totalIn)}</td><td></td></tr>`)
          : '<p class="muted small">Noch keine Kurstage übernommen.</p>'}
      </div>

      ${entryCard("firm", "Firmenkurse (Erste Hilfe bei Firmen)", totalFirm, firm, { hint: "Firma, Rechnungs-Nr., Teilnehmer – z. B. Care57 GmbH, Rechnung 24-9, 18 TN", sub: "Datum = Tag, an dem das Geld eingegangen ist." })}
      ${entryCard("aed", "AED-Einweisung und Inbetriebnahme", totalAed, aed, { hint: "z. B. Einweisung bei Firma Muster" })}
      ${entryCard("fees", "Ausfallgebühren", totalFees, fees, { text: "Ausfallgebühr wegen Erste-Hilfe-Kurs", amount: "50,00" })}
      ${entryCard("other", "Sonstige Einnahmen", totalOther, other, { choices: ["Passbilder", "Ersatzbescheinigung", "Sonstiges"], hint: "Ergänzung, optional" })}

      <div class="card fin-card">
        <h3>Ausgaben: ${eur(totalOut)}</h3>
        <form class="fin-form" id="fin-expense-form">
          <label>Datum<input type="date" name="date" value="${today()}" required></label>
          <label>Art<select name="category">${CATEGORIES.map(c => `<option>${c}</option>`).join("")}</select></label>
          <label class="grow">Bezeichnung<input name="text" maxlength="120" placeholder="optional"></label>
          <label>Betrag<input name="amount" inputmode="decimal" required placeholder="0,00"></label>
          <button class="btn btn-sm" type="submit">Hinzufügen</button>
        </form>
        ${expenses.length ? table(["Tag", "Art", "Bezeichnung", "Betrag", ""], monthGroups(expenses, x => `<tr><td>${dateText(x.date)}</td><td>${esc(x.category)}</td><td>${esc(x.text || "")}</td><td class="fin-num">${eur(x.amount)}</td><td>${x.source === "trips" ? '<span class="small muted">aus Fahrtenbuch</span>' : removeBtn("expense", x.id)}</td></tr>`, 5)) : ""}
      </div>

      <div class="card fin-card">
        <h3>Fahrtenbuch: ${kmTotal.toLocaleString("de-DE")} km</h3>
        <p class="small muted">Sobald bei einem Kurs jemand mit ✓ Da eingetragen ist, werden automatisch drei Hin- und Rückfahrten angelegt und als Fahrtkosten übernommen: Vorbereitung am Vortag, Kurstag und Abbau am Folgetag. Trag dafür hier einmal die einfache Entfernung je Ort ein.</p>
        ${missingKm.length ? `<p class="form-error">Entfernung fehlt für: ${missingKm.map(esc).join(", ")}. Danach werden diese Fahrten übernommen.</p>` : ""}
        <form class="fin-form" id="fin-trip-settings">
          <label class="grow">Startadresse<input name="home" value="${esc(fin.home)}" placeholder="deine Adresse" maxlength="160"></label>
          <label>Euro pro km<input name="rate" inputmode="decimal" value="${String(fin.rate).replace(".", ",")}"></label>
          ${locationNames().map(n => `<label>${esc(n)} (einfach, km)<input data-km="${esc(n)}" inputmode="decimal" value="${fin.km[n] ?? ""}" placeholder="km"></label>`).join("")}
          <button class="btn btn-sm btn-ghost" type="submit">Speichern</button>
        </form>
        <div class="btn-row" style="margin:12px 0">
          <button class="btn btn-sm" type="button" id="fin-trips-transfer">Fahrtkosten in die Rechnung übernehmen</button>
        </div>
        <h4 style="margin:14px 0 8px">Einzelne Fahrt eintragen (z. B. Einkauf Kaufland, Gespräch bei einer Fahrschule)</h4>
        ${fin.routes.length ? `<div class="fin-routes" role="group" aria-label="Gespeicherte Strecken">${fin.routes.map(r => `<span class="fin-route"><button class="chip-btn" type="button" data-route="${r.id}">${esc(r.from)} → ${esc(r.to)} · ${String(r.km).replace(".", ",")} km</button><button class="fin-route-del" type="button" data-route-del="${r.id}" aria-label="Strecke ${esc(r.from)} nach ${esc(r.to)} löschen">✕</button></span>`).join("")}</div>` : ""}
        <form class="fin-form" id="fin-trip-form">
          <label>Datum<input type="date" name="date" value="${today()}" required></label>
          <label class="grow">Von<input name="from" required maxlength="160" placeholder="z. B. Siegen" value="${esc(fin.home)}"></label>
          <label class="grow">Nach<input name="to" required maxlength="160" placeholder="z. B. Burbach"></label>
          <label>Zweck<input name="purpose" maxlength="80" placeholder="z. B. Einkauf Kursmaterial" list="fin-purposes"></label>
          <datalist id="fin-purposes"><option value="Einkauf Kursmaterial (Kaufland)"><option value="Gespräch Fahrschule"><option value="Kursvorbereitung"><option value="Bank / Post"></datalist>
          <label>Kilometer<input name="km" inputmode="decimal" required placeholder="0"></label>
          <label class="check" style="flex-direction:row;align-items:center"><input type="checkbox" name="remember" checked><span>Strecke speichern</span></label>
          <button class="btn btn-sm" type="submit">Fahrt eintragen</button>
        </form>
        ${trips.length ? `<div class="fin-scroll">${table(["Tag", "Von", "Nach", "Zweck", "km", ""], trips.map(t => `<tr>
            <td>${dateText(t.date)}</td><td>${esc(t.from || "")}</td><td>${esc(t.to)}</td><td>${esc(t.purpose || "")}</td>
            <td><input class="fin-input-sm" inputmode="decimal" data-trip="${t.id}" value="${String(t.km).replace(".", ",")}" aria-label="Kilometer"></td>
            <td>${removeBtn("trip", t.id)}</td></tr>`).join(""))}</div>` : ""}
      </div>
      ${limitCard(incomeOfYear(year), totalOut)}`;
  }

  // Kurstage, die noch nicht (oder mit altem Stand) in der Rechnung sind
  const pendingOf = list => list.filter(c => { const d = fin.incomes[c.id], a = attendance(c); return !d || num(d.amount) !== a.amount || num(d.count) !== a.count || num(d.fees) !== a.fees; });
  function pendingNotice(list) {
    const open = pendingOf(list);
    if (!open.length) return "";
    const total = round2(open.reduce((s, c) => s + attendance(c).amount + attendance(c).fees, 0));
    const days = open.slice().sort((a, b) => a.starts_at.localeCompare(b.starts_at)).map(c => dateText(dayKey(new Date(c.starts_at))).replace(/^\w+\.,\s*/, "").slice(0, 6)).join(", ");
    return `<div class="notice notice-warn" style="margin-bottom:12px"><strong>${open.length} ${open.length === 1 ? "Kurstag ist" : "Kurstage sind"} noch nicht (oder nicht aktuell) in der Rechnung</strong> – zusammen ${eur(total)}.<br><span class="small">${days}</span>
      <div class="btn-row" style="margin-top:8px"><button class="btn btn-sm" type="button" id="fin-take-pending">Jetzt alle ${open.length} übernehmen</button></div></div>`;
  }
  // Prüfliste: vergangene Kurse des Jahres, die oben fehlen – mit Grund
  function hiddenCourses(shown) {
    const ids = new Set(shown.map(c => c.id));
    const rows = courses.filter(c => { const k = dayKey(new Date(c.starts_at)); return inYear(k) && k <= today() && !ids.has(c.id); })
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at)).map(c => {
        const all = regs.filter(r => r.course_id === c.id), listed = all.filter(r => r.on_list && r.status !== "storniert" && r.payment_method !== "paypal_privat");
        const why = c.status === "abgesagt" ? "Kurs ist als abgesagt markiert"
          : !all.length ? "keine Teilnehmer eingetragen"
          : !listed.length ? "niemand mit Häkchen „Auf Teilnehmerliste“" : "–";
        return `<tr><td>${dateText(dayKey(new Date(c.starts_at)))}</td><td>${esc(c.location || "")}</td><td class="fin-num">${all.length}</td><td class="fin-num">${listed.length}</td><td class="small">${why}</td></tr>`;
      });
    if (!rows.length) return "";
    return `<details style="margin-top:12px"><summary class="small"><strong>Prüfliste: ${rows.length} vergangene Kurse ${year} erscheinen hier nicht</strong> – warum?</summary>
      <p class="small muted">Gezählt werden nur Teilnehmer mit Häkchen „Auf Teilnehmerliste“. Abgesagte Kurse und Kurse ohne Häkchen erscheinen oben nicht.</p>
      ${table(["Kurstag", "Ort", "Teilnehmer", "auf Liste", "Grund"], rows.join(""))}</details>`;
  }

  function entryCard(kind, title, total, rows, { hint = "", text = "", amount = "", choices = null, sub = "" }) {
    return `<div class="card fin-card">
        <h3>${title}: ${eur(total)}</h3>${sub ? `<p class="small muted" style="margin:-4px 0 8px">${sub}</p>` : ""}
        <form class="fin-form" data-entry-form="${kind}">
          <label>Datum<input type="date" name="date" value="${today()}" required></label>
          ${choices ? `<label>Art<select name="choice" data-choice>${choices.map(c => `<option>${c}</option>`).join("")}</select></label>` : ""}
          <label class="grow">Bezeichnung<input name="text" ${choices ? "" : "required"} maxlength="120" placeholder="${hint}" value="${esc(text)}"></label>
          <label>Betrag<input name="amount" inputmode="decimal" required placeholder="0,00" value="${amount}"></label>
          <button class="btn btn-sm" type="submit">Hinzufügen</button>
        </form>
        ${rows.length ? table(["Tag", "Bezeichnung", "Betrag", ""], monthGroups(rows, x => `<tr><td>${dateText(x.date)}</td><td>${esc(x.text)}</td><td class="fin-num">${eur(x.amount)}</td><td>${x.auto ? '<span class="small muted">automatisch</span>' : removeBtn(kind, x.id)}</td></tr>`, 4)) : ""}
      </div>`;
  }

  function monthlyResult(incomes, aed, firm, fees, other, expenses) {
    const rows = MONTHS.map((name, i) => {
      const m = pad(i + 1), of = list => sum(list.filter(x => x.date.slice(5, 7) === m), x => x.amount);
      const a = of(incomes), k = of(firm), b = of(aed), o = of(other), c = of(expenses);
      const f = round2(of(fees) + sum(incomes.filter(x => x.date.slice(5, 7) === m), x => x.fees || 0));
      return { name, a, k, b, f, o, c, r: round2(a + k + b + f + o - c) };
    }).filter(x => x.a || x.k || x.b || x.f || x.o || x.c);
    const add = key => round2(rows.reduce((s, x) => s + x[key], 0));
    return { rows, total: { a: add("a"), k: add("k"), b: add("b"), f: add("f"), o: add("o"), c: add("c"), r: add("r") } };
  }
  function resultTable(incomes, aed, firm, fees, other, expenses) {
    const { rows, total } = monthlyResult(incomes, aed, firm, fees, other, expenses);
    if (!rows.length) return '<p class="muted small">Noch keine Einträge in diesem Jahr.</p>';
    return table(["Monat", "Kurse", "Firmen", "AED", "Ausfall", "Sonstige", "Ausgaben", "Überschuss"], rows.map(x =>
      `<tr><td>${x.name}</td>${[x.a, x.k, x.b, x.f, x.o, x.c, x.r].map(v => `<td class="fin-num">${eur(v)}</td>`).join("")}</tr>`).join("") +
      `<tr class="fin-total"><td>Gesamt</td>${[total.a, total.k, total.b, total.f, total.o, total.c, total.r].map(v => `<td class="fin-num">${eur(v)}</td>`).join("")}</tr>`);
  }

  // ---------- Übernehmen ----------
  const selected = () => coursesOfYear().filter(c => picked.has(c.id));
  function fail(msg) { const e = document.getElementById("fin-error"); if (e) e.textContent = msg; }

  let notice = "";
  async function takeIncomes(only) {
    const list = only ? coursesOfYear().filter(c => c.id === only) : selected();
    if (!list.length) return fail("Bitte zuerst Kurstage anhaken.");
    for (const c of list) {
      const a = attendance(c);
      fin.incomes[c.id] = { date: dayKey(new Date(c.starts_at)), location: c.location, count: a.count, discount: a.discount, amount: a.amount, fees: a.fees, feeCount: a.feeCount };
      // Kurstag übernommen → Vortag, Kurstag und Folgetag (je hin und zurück) ins Fahrtenbuch
      if (!num(fin.km[c.location])) fin.km[c.location] = HOME_KM;
      if (!fin.trips.some(t => t.courseId === c.id)) courseTrips(c);
    }
    [...new Set(list.map(c => dayKey(new Date(c.starts_at)).slice(0, 4)))].forEach(recalcTrips);
    notice = `✓ ${list.length === 1 ? "Kurstag" : list.length + " Kurstage"} übernommen – steht jetzt oben im Ergebnis und bei „Einnahmen aus Kursen“, Fahrten sind im Fahrtenbuch.`;
    picked.clear();
    await save();
  }
  async function takeTrips() {
    const list = selected();
    if (!list.length) return fail("Bitte zuerst Kurstage anhaken.");
    const missing = [...new Set(list.map(c => c.location))].filter(n => !num(fin.km[n]));
    if (missing.length) return fail(`Bitte zuerst die Entfernung eintragen für: ${missing.join(", ")}.`);
    list.forEach(courseTrips);
    [...new Set(list.map(c => dayKey(new Date(c.starts_at)).slice(0, 4)))].forEach(recalcTrips);
    await save();
  }
  const courseTrips = c => {
    const key = dayKey(new Date(c.starts_at)), km = round2(num(fin.km[c.location]) * 2);
    fin.trips = fin.trips.filter(t => t.courseId !== c.id);
    [[-1, "Vorbereitung"], [0, "Kurstag"], [1, "Abbau"]].forEach(([shift, purpose]) => fin.trips.push({
      id: newId(), courseId: c.id, date: shiftDay(key, shift), from: fin.home, to: `${c.location} und zurück`, purpose: `Erste-Hilfe-Kurs: ${purpose}`, km
    }));
    fin.tripsDone[c.id] = true;
  };
  // Fahrten je Monat als Ausgabe: ersetzt die Fahrtkosten des Jahres
  async function transferTrips() { recalcTrips(year); await save(); }
  function recalcTrips(y) {
    const rate = num(fin.rate);
    const ofYear = key => String(key).slice(0, 4) === String(y);
    fin.expenses = fin.expenses.filter(x => !(x.source === "trips" && ofYear(x.date)));
    const months = new Map();
    for (const t of fin.trips.filter(x => ofYear(x.date))) {
      const m = t.date.slice(0, 7);
      months.set(m, (months.get(m) || 0) + num(t.km));
    }
    for (const [m, km] of months) {
      const last = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
      fin.expenses.push({ id: newId(), source: "trips", date: `${m}-${pad(last)}`, category: "Fahrtkosten", text: `${round2(km).toLocaleString("de-DE")} km × ${rate.toLocaleString("de-DE")} €`, amount: round2(km * rate) });
    }
  }
  // Stattgefundene Kurse: mindestens ein ✓ Da und nicht abgesagt. Jeder Kurs wird nur einmal automatisch angelegt,
  // damit von dir gelöschte oder geänderte Fahrten nicht wiederkommen. Alte Kurse aus der Mac-App bleiben außen vor.
  let missingKm = [];
  function applyAutoTrips() {
    missingKm = [];
    const years = new Set();
    // Auf einem anderen Gerät gelöschte Kurse: ihre Daten ebenfalls entfernen
    const known = new Set(courses.map(c => c.id));
    if (courses.length) {
      for (const id of Object.keys(fin.incomes)) if (!known.has(id)) { delete fin.incomes[id]; years.add(String(new Date().getFullYear())); }
      for (const id of Object.keys(fin.tripsDone)) if (!known.has(id)) delete fin.tripsDone[id];
      for (const t of fin.trips.filter(x => x.courseId && !known.has(x.courseId))) years.add(t.date.slice(0, 4));
      fin.trips = fin.trips.filter(x => !x.courseId || known.has(x.courseId));
    }
    for (const c of courses) {
      const key = dayKey(new Date(c.starts_at));
      if (c.status === "abgesagt" || key < START || key > today() || fin.tripsDone[c.id] || c.note === "Aus der alten App übernommen" || !attendance(c).count) continue; // nur Kurse mit Teilnehmern auf der Teilnehmerliste
      if (!num(fin.km[c.location])) { if (!missingKm.includes(c.location)) missingKm.push(c.location); continue; }
      courseTrips(c);
      years.add(key.slice(0, 4));
    }
    years.forEach(recalcTrips);
    return years.size > 0;
  }
  async function load() {
    // Erst den neuesten Stand holen: Sonst könnte ein Gerät mit altem Stand übernommene Kurstage überschreiben
    if (db.isOnline && db.isOnline() && db.pull) await db.pull().catch(() => {});
    settings = await db.getSettings().catch(() => ({}));
    fin = { ...blank(), ...(settings.finance || {}) };
    [courses, regs] = await Promise.all([db.listCourses(), db.listAllRegistrations()]);
    try {
      const invs = [...await db.listInvoices(year), ...await db.listInvoices(year - 1).catch(() => [])];
      freeIncomes = invs.filter(i => !i.registration_id && i.status === "bezahlt").map(i => ({
        id: "inv-" + i.id, auto: true, date: String(i.paid_on || i.issued_on).slice(0, 10), amount: num(i.total),
        text: `${i.type === "quittung" ? "Quittung" : "Rechnung"} ${i.number} – ${(i.recipient && ((i.recipient.company && i.recipient.company.name) || i.recipient.name)) || ""} (aus Rechnungen)` }));
      unpaidRegs = new Set(invs.filter(i => i.type === "rechnung" && (i.status === "offen" || i.status === "verzichtet") && i.registration_id
        && !String((i.items && i.items[0] && i.items[0].text) || "").startsWith("Ausfallgebühr")).map(i => i.registration_id));
    } catch (e) { unpaidRegs = new Set(); }
    if (fin.since !== START) {
      const startKey = shiftDay(START, -1); // Vorbereitung am Vortag des ersten Kurses gehört dazu
      for (const [id, x] of Object.entries(fin.incomes)) if (String(x.date) < START) delete fin.incomes[id];
      const years = new Set(fin.trips.filter(t => t.courseId && t.date < startKey).map(t => t.date.slice(0, 4)));
      fin.trips = fin.trips.filter(t => !(t.courseId && t.date < startKey));
      years.forEach(recalcTrips);
      fin.since = START;
      settings = { ...(await db.getSettings().catch(() => ({}))), finance: fin };
      await db.saveSettings(settings).catch(() => {});
    }
    for (const c of courses) if (dayKey(new Date(c.starts_at)) >= START && !num(fin.km[c.location])) fin.km[c.location] = HOME_KM;
    // Kurse ohne einen einzigen Haken „Auf Teilnehmerliste“ zählen nicht: Einnahmen und Fahrten davon entfernen.
    // Wird später jemand angekreuzt, kann der Kurs wieder übernommen werden.
    const uncounted = courses.filter(c => dayKey(new Date(c.starts_at)) >= START && !attendance(c).count && !fin.incomes[c.id]);
    let changed = false;
    const years = new Set();
    for (const c of uncounted) {
      const had = fin.trips.filter(t => t.courseId === c.id);
      if (had.length) { fin.trips = fin.trips.filter(t => t.courseId !== c.id); had.forEach(t => years.add(t.date.slice(0, 4))); changed = true; }
      if (fin.tripsDone[c.id]) { delete fin.tripsDone[c.id]; changed = true; }
    }
    if (changed) {
      years.forEach(recalcTrips);
      settings = { ...(await db.getSettings().catch(() => ({}))), finance: fin };
      await db.saveSettings(settings).catch(() => {});
    }
  }

  // ---------- PDF ----------
  async function resultPdf() {
    const A = window.EHFYAdmin;
    await A.ensurePdf();
    const { PDFDocument, rgb } = window.PDFLib;
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(window.fontkit);
    const [regular, bold] = await Promise.all(["400", "700"].map(async w => pdf.embedFont(await A.loadFont(w), { subset: true })));
    const ink = rgb(0.06, 0.12, 0.17), M = 50, W = 595.28, H = 841.89;
    let page = pdf.addPage([W, H]), y = H - 56;
    const room = need => { if (y - need < 60) { page = pdf.addPage([W, H]); y = H - 56; } };
    const text = (s, x, f = regular, size = 10) => page.drawText(String(s), { x, y, size, font: f, color: ink });
    const right = (s, x, f = regular, size = 10) => text(s, x - f.widthOfTextAtSize(String(s), size), f, size);
    const line = () => { page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.5, color: rgb(0.8, 0.84, 0.87) }); };
    const heading = s => { room(50); y -= 14; text(s, M, bold, 12); y -= 18; };

    text("Einnahmen und Ausgaben " + year, M, bold, 18); y -= 18;
    text(`${cfg.issuer.name} · ${cfg.issuer.owner} · Übersicht, keine amtliche Einnahmenüberschussrechnung`, M, regular, 9); y -= 18;

    const incomes = Object.values(fin.incomes).filter(x => inYear(x.date));
    const aed = fin.aed.filter(x => inYear(x.date));
    const firm = fin.firm.filter(x => inYear(x.date));
    const fees = fin.fees.filter(x => inYear(x.date));
    const other = otherAll().filter(x => inYear(x.date));
    const expenses = fin.expenses.filter(x => inYear(x.date));
    const { rows, total } = monthlyResult(incomes, aed, firm, fees, other, expenses);
    heading("Ergebnis");
    const res = (cells, f = regular) => { room(18); text(cells[0], M, f, 9); [175, 232, 284, 336, 390, 444, W - M].forEach((x, i) => right(cells[i + 1], x, f, 9)); y -= 16; };
    res(["Monat", "Kurse", "Firmen", "AED", "Ausfall", "Sonstige", "Ausgaben", "Überschuss"], bold); line(); y -= 4;
    rows.forEach(x => res([x.name, eur(x.a), eur(x.k), eur(x.b), eur(x.f), eur(x.o), eur(x.c), eur(x.r)]));
    line(); y -= 4; res(["Gesamt", eur(total.a), eur(total.k), eur(total.b), eur(total.f), eur(total.o), eur(total.c), eur(total.r)], bold);

    const block = (title, list, label) => {
      if (!list.length) return;
      heading(title);
      const months = new Map();
      [...list].sort((a, b) => a.date.localeCompare(b.date)).forEach(x => { const m = x.date.slice(5, 7); months.set(m, [...(months.get(m) || []), x]); });
      for (const [m, group] of months) {
        room(36); text(MONTHS[Number(m) - 1], M, bold); y -= 15;
        group.forEach(x => { room(16); text(dateText(x.date), M); text(label(x), 150); right(eur(x.amount), W - M); y -= 14; });
        room(18); line(); y -= 3; text("Zwischensumme", M, bold, 9.5); right(eur(sum(group, x => x.amount)), W - M, bold, 9.5); y -= 18;
      }
      room(18); text("Gesamt", M, bold); right(eur(sum(list, x => x.amount)), W - M, bold); y -= 18;
    };
    // Kurstage: Tag, Ort, Personen, Gutscheine, Betrag
    heading("Einnahmen aus Kursen");
    if (!incomes.length) { text("Noch keine Kurstage übernommen.", M, regular, 9.5); y -= 16; }
    else {
      const row = (a, b, c, d, e, f = regular) => { room(16); text(a, M, f, 9); text(b, 150, f, 9); right(c, 330, f, 9); right(d, 420, f, 9); right(e, W - M, f, 9); y -= 14; };
      row("Tag", "Ort", "Personen", "Gutscheine", "Betrag", bold); line(); y -= 3;
      const months = new Map();
      [...incomes].sort((a, b) => a.date.localeCompare(b.date)).forEach(x => { const m = x.date.slice(5, 7); months.set(m, [...(months.get(m) || []), x]); });
      for (const [m, group] of months) {
        room(32); text(MONTHS[Number(m) - 1], M, bold, 10); y -= 14;
        group.forEach(x => row(dateText(x.date), `${x.location}${num(x.fees) ? ` · Ausfallgebühr ${eur(x.fees)}` : ""}`, String(x.count), x.discount ? "− " + eur(x.discount) : "–", eur(x.amount)));
        line(); y -= 3;
        row("Zwischensumme", "", String(group.reduce((s, x) => s + num(x.count), 0)), "", eur(sum(group, x => x.amount)), bold); y -= 3;
      }
      row("Gesamt", "", String(incomes.reduce((s, x) => s + num(x.count), 0)), "", eur(sum(incomes, x => x.amount)), bold); y -= 4;
    }
    block("Firmenkurse (Erste Hilfe bei Firmen)", firm, x => x.text);
    block("AED-Einweisung und Inbetriebnahme", aed, x => x.text);
    block("Ausfallgebühren", fees, x => x.text);
    block("Sonstige Einnahmen", other, x => x.text);
    block("Ausgaben", expenses, x => [x.category, x.text].filter(Boolean).join(" · "));

    const trips = fin.trips.filter(x => inYear(x.date)).sort((a, b) => a.date.localeCompare(b.date));
    if (trips.length) {
      heading("Fahrtenbuch");
      trips.forEach(t => { room(16); text(dateText(t.date), M, regular, 9); text(`${t.from ? t.from + " → " : ""}${t.to}${t.purpose ? " · " + t.purpose : ""}`, 150, regular, 9); right(`${num(t.km).toLocaleString("de-DE")} km`, W - M, regular, 9); y -= 13; });
      room(18); y -= 3; line(); y -= 3; text("Gesamt", M, bold); right(`${round2(trips.reduce((s, t) => s + num(t.km), 0)).toLocaleString("de-DE")} km`, W - M, bold); y -= 16;
    }
    const allIncome = incomeOfYear(year), allOut = sum(expenses, x => x.amount);
    heading("Gewinn");
    [["Einnahmen gesamt", eur(allIncome)], ["Ausgaben gesamt", "− " + eur(allOut)], ["Gewinn", eur(round2(allIncome - allOut))]].forEach(([a, b], i) => {
      room(18); const f = i === 2 ? bold : regular; text(a, M, f); right(b, W - M, f); y -= 16;
    });
    return pdf.save();
  }

  // ---------- Bedienung ----------
  root.addEventListener("change", async ev => {
    const t = ev.target;
    // Ersatzbescheinigung kostet 20 €: Betrag vorschlagen
    if (t.dataset.choice !== undefined) {
      const amount = t.form.elements.amount;
      if (t.value === "Ersatzbescheinigung") amount.value = "20,00";
      else if (amount.value === "20,00") amount.value = "";
      return;
    }
    if (t.id === "fin-year") { year = Number(t.value); picked.clear(); draw(); return; }
    if (t.dataset.pick) { t.checked ? picked.add(t.dataset.pick) : picked.delete(t.dataset.pick); draw(); return; }
    if (t.dataset.income) {
      const row = fin.incomes[t.dataset.income];
      row[t.dataset.field] = t.dataset.field === "count" ? Math.max(0, Math.round(num(t.value))) : round2(num(t.value));
      await save();
      return;
    }
    if (t.dataset.trip) {
      const row = fin.trips.find(x => x.id === t.dataset.trip);
      if (row) { row.km = round2(num(t.value)); await save(); }
    }
  });
  root.addEventListener("click", async ev => {
    const t = ev.target;
    const del = t.closest("[data-fin-del]");
    try {
      if (del) {
        const id = del.dataset.id, kind = del.dataset.finDel;
        if (kind === "income") delete fin.incomes[id];
        if (["aed", "firm", "fees", "other"].includes(kind)) fin[kind] = fin[kind].filter(x => x.id !== id);
        if (kind === "expense") fin.expenses = fin.expenses.filter(x => x.id !== id);
        if (kind === "trip") fin.trips = fin.trips.filter(x => x.id !== id);
        await save();
        return;
      }
      const route = t.closest("[data-route]");
      if (route) {
        const r = fin.routes.find(x => x.id === route.dataset.route);
        const f = document.getElementById("fin-trip-form").elements;
        f.from.value = r.from; f.to.value = r.to; f.km.value = String(r.km).replace(".", ",");
        f.purpose.focus();
        return;
      }
      if (t.closest("[data-route-del]")) {
        fin.routes = fin.routes.filter(x => x.id !== t.closest("[data-route-del]").dataset.routeDel);
        await save();
        return;
      }
      if (t.id === "fin-pick-all") { coursesOfYear().forEach(c => picked.add(c.id)); draw(); }
      if (t.id === "fin-pick-none") { picked.clear(); draw(); }
      const one = t.closest("[data-take-one]");
      if (one) await takeIncomes(one.dataset.takeOne);
      if (t.id === "fin-take") await takeIncomes();
      if (t.id === "fin-take-pending") { picked.clear(); pendingOf(coursesOfYear()).forEach(c => picked.add(c.id)); await takeIncomes(); }
      if (t.id === "fin-trips") await takeTrips();
      if (t.id === "fin-trips-transfer") await transferTrips();
      if (t.id === "fin-print") {
        const win = window.EHFYAdmin.openTab();
        try { window.EHFYAdmin.showPdf(await resultPdf(), `Einnahmen_Ausgaben_${year}.pdf`, win); }
        catch (e) { if (win) win.close(); throw e; }
      }
      if (t.id === "fin-download") window.EHFYAdmin.saveFile(await resultPdf(), `Einnahmen_Ausgaben_${year}.pdf`);
    } catch (e) { fail(e.message); }
  });
  root.addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target.elements;
    const kind = ev.target.dataset.entryForm;
    if (kind) {
      const note = f.text.value.trim();
      const label = f.choice ? (f.choice.value === "Sonstiges" && note ? note : [f.choice.value, note].filter(Boolean).join(" · ")) : note;
      fin[kind].push({ id: newId(), date: f.date.value, text: label, amount: round2(num(f.amount.value)) });
    } else if (ev.target.id === "fin-expense-form") {
      fin.expenses.push({ id: newId(), date: f.date.value, category: f.category.value, text: f.text.value.trim(), amount: round2(num(f.amount.value)) });
    } else if (ev.target.id === "fin-trip-form") {
      const from = f.from.value.trim(), to = f.to.value.trim(), km = round2(num(f.km.value));
      fin.trips.push({ id: newId(), date: f.date.value, from, to, purpose: f.purpose.value.trim(), km });
      // Strecke merken; ist sie schon gespeichert, werden die Kilometer aktualisiert
      if (f.remember.checked) {
        const known = fin.routes.find(r => r.from.toLowerCase() === from.toLowerCase() && r.to.toLowerCase() === to.toLowerCase());
        if (known) known.km = km; else fin.routes.push({ id: newId(), from, to, km });
      }
    } else if (ev.target.id === "fin-trip-settings") {
      fin.home = f.home.value.trim();
      fin.rate = num(f.rate.value);
      ev.target.querySelectorAll("[data-km]").forEach(i => { fin.km[i.dataset.km] = i.value.trim() ? num(i.value) : ""; });
      applyAutoTrips();
    } else return;
    await save();
  });

  window.EHFYFinance = {
    async render() {
      notice = "";
      await load();
      if (applyAutoTrips()) await save(); else draw();
    },
    // Nach ✓ Da: Fahrten eines stattgefundenen Kurses übernehmen
    async autoTrips() {
      await load();
      if (applyAutoTrips()) {
        settings = { ...(await db.getSettings()), finance: fin };
        await db.saveSettings(settings);
        if (window.EHFYAdmin) window.EHFYAdmin.settingsChanged();
      }
    },
    // Abgesagter oder gelöschter Kurs: seine Einnahme und Fahrten aus der Rechnung nehmen
    async courseCancelled(id) {
      await load();
      const affected = new Set(fin.trips.filter(t => t.courseId === id).map(t => t.date.slice(0, 4)));
      if (!affected.size && !fin.incomes[id] && !fin.tripsDone[id]) return;
      fin.trips = fin.trips.filter(t => t.courseId !== id);
      delete fin.incomes[id];
      delete fin.tripsDone[id];
      affected.forEach(recalcTrips);
      settings = { ...(await db.getSettings()), finance: fin };
      await db.saveSettings(settings);
      if (window.EHFYAdmin) window.EHFYAdmin.settingsChanged();
    }
  };
})();
