// Verwaltungsbereich: Termine anlegen/bearbeiten, Teilnehmer verwalten.
(async function () {
  const cfg = window.EHFY_CONFIG;
  // ---------- Fehlermeldungen: auf Deutsch übersetzen und groß oben anzeigen ----------
  let errToast = null, errTimer = null;
  function showError(msg) {
    msg = window.EHFYErrText ? window.EHFYErrText(msg) : msg;
    if (!msg) return;
    if (!errToast) {
      errToast = document.createElement("div");
      errToast.className = "err-toast"; errToast.setAttribute("role", "alert");
      errToast.innerHTML = '<span></span><button type="button" aria-label="Schließen">×</button>';
      errToast.querySelector("button").onclick = () => errToast.remove();
    }
    errToast.querySelector("span").textContent = "⚠️ " + msg;
    // Über offenen Fenstern (Dialogen) anzeigen
    const host = [...document.querySelectorAll("dialog[open]")].pop() || document.body;
    host.appendChild(errToast);
    clearTimeout(errTimer);
    errTimer = setTimeout(() => errToast && errToast.remove(), 20000);
  }
  // Jede Fehlerzeile der Verwaltung (rote Texte) wird übersetzt und zusätzlich oben angezeigt
  new MutationObserver(list => {
    for (const mu of list) {
      const el = (mu.target.nodeType === 3 ? mu.target.parentElement : mu.target);
      const box = el && el.closest && el.closest('[id$="-error"], [id^="tpl-err"], .form-error, [role=alert]:not(.err-toast)');
      if (!box || box.closest(".err-toast")) continue;
      const text = box.textContent.trim();
      if (!text) { delete box.dataset.shown; continue; }
      if (box.dataset.shown === text) continue;
      const de = window.EHFYErrText ? window.EHFYErrText(text) : text;
      box.dataset.shown = de;
      if (de !== text) box.textContent = de;
      showError(de);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
  window.addEventListener("unhandledrejection", ev => showError((ev.reason && ev.reason.message) || String(ev.reason || "")));
  const nativeAlert = window.alert.bind(window);
  window.alert = msg => nativeAlert(window.EHFYErrText ? window.EHFYErrText(msg) : msg);
  const db = window.EHFY_DB;
  const { esc, fmtShortDate, fmtDate, fmtRange, fmtTime } = window.EHFY;
  const $ = id => document.getElementById(id);

  let courses = [];
  let filter = "upcoming";
  let current = null; // Termin in der Teilnehmeransicht
  let regs = [];

  const STATUS = {
    angemeldet: "angemeldet",
    teilgenommen: "teilgenommen",
    nicht_erschienen: "nicht erschienen",
    storniert: "storniert"
  };
  const pkgLabel = p => (cfg.packages.find(x => x.key === p) || { label: p }).label;
  const pad = n => String(n).padStart(2, "0");
  const localDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const localTime = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const isPast = c => new Date(c.starts_at) < new Date(new Date().toDateString());

  // ---------- Login ----------
  async function init() {
    if (await db.hasSession()) showApp();
    else $("login-view").classList.remove("hidden");
  }

  $("login-form").addEventListener("submit", async ev => {
    ev.preventDefault();
    $("login-error").textContent = "";
    try {
      await db.signIn($("l-email").value.trim(), $("l-pass").value);
      $("login-view").classList.add("hidden");
      showApp();
    } catch (e) {
      $("login-error").textContent = e.message.includes("Invalid login") ? "E-Mail oder Passwort ist falsch." : e.message;
    }
  });

  $("logout").onclick = async () => { await db.signOut(); location.reload(); };

  async function showApp() {
    $("app-view").classList.remove("hidden");
    renderSync();
    await applyPrices().catch(() => {}); // eigene Preise aus den Einstellungen
    await loadCourses();
    db.startAuto(); // Änderungen gehen sofort raus, Neues kommt sofort rein
    setTimeout(() => checkCancelNotices(true), 400); // Online-Abmeldungen seit dem letzten Mal als Pop-up
    askToSync(); // Noch offene Änderungen vom letzten Mal
    setTimeout(() => askCertsOnce(), 800); // Bescheinigungen, die noch nicht geschrieben sind (nur einmal beim Öffnen)
  }

  // ---------- Pop-up: Online-Abmeldungen (Stornierung mit dem Abmelde-Code) ----------
  // Bleibt bei jedem Öffnen stehen, bis du „Verstanden“ tippst – auf allen Geräten.
  let cnBusy = false, cnLast = 0, cnTimer = null;
  async function checkCancelNotices(force) {
    if (cnBusy || $("app-view").classList.contains("hidden") || !db.listCancelNotices) return;
    if (!force && Date.now() - cnLast < 15000) return;
    if (db.isOnline && !db.isOnline()) return;
    // Ein anderes Fenster ist offen: kurz warten und dann noch einmal
    if (document.querySelector("dialog[open]")) {
      if (!cnTimer) cnTimer = setTimeout(() => { cnTimer = null; checkCancelNotices(true); }, 3000);
      return;
    }
    cnBusy = true; cnLast = Date.now();
    try {
      const list = await db.listCancelNotices();
      if (!list.length || document.querySelector("dialog[open]")) return;
      $("cn-title").textContent = list.length === 1 ? "Ein Teilnehmer hat sich abgemeldet" : `${list.length} Teilnehmer haben sich abgemeldet`;
      $("cancel-notice-dialog").classList.toggle("cn-late", list.some(n => n.late));
      $("cn-error").textContent = "";
      $("cn-list").innerHTML = list.map(n => {
        const when = new Date(n.created_at);
        return `<div class="cn-item${n.late ? " is-late" : ""}">
          <strong>${esc(n.first_name)} ${esc(n.last_name)}</strong>
          ${n.late ? ' <span style="color:#b42318;font-weight:600">· unter 48 Std. – Ausfallgebühr</span>' : ""}<br>
          <span class="small">Kurs: ${n.starts_at ? `${esc(fmtDate(n.starts_at))}, ${esc(fmtTime(n.starts_at))} Uhr` : "?"}${n.location ? " · " + esc(n.location) : ""}</span><br>
          <span class="small muted">abgemeldet am ${esc(fmtShortDate(when))} um ${esc(fmtTime(when))} Uhr</span>
        </div>`;
      }).join("");
      $("cn-ok").onclick = async () => {
        $("cn-ok").disabled = true;
        try { await db.ackCancelNotices(list.map(n => n.id)); $("cancel-notice-dialog").close(); }
        catch (e) { $("cn-error").textContent = window.EHFYErrText ? window.EHFYErrText(e.message) : e.message; }
        finally { $("cn-ok").disabled = false; }
      };
      $("cancel-notice-dialog").showModal();
      loadCourses().catch(() => {}); // Platzanzeige gleich mit auffrischen
    } catch (e) {
      console.warn("Abmelde-Hinweise:", e); // z. B. SQL-Update noch nicht ausgeführt – dann einfach still
    } finally { cnBusy = false; }
  }
  $("cn-later").onclick = () => $("cancel-notice-dialog").close();
  // Neues aus der Datenbank (Live-Änderung, Push angekommen) oder App wieder geöffnet → nachsehen
  window.addEventListener("ehfy-sync", () => checkCancelNotices(false));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkCancelNotices(true); });

  // ---------- Uhrzeit-Felder: vier Ziffern, danach fängt die nächste Ziffer von vorne an ----------
  function timeField(el) {
    el.type = "text"; el.inputMode = "numeric"; el.placeholder = "HH:MM"; el.maxLength = 5; el.autocomplete = "off";
    el.pattern = "[0-2][0-9]:[0-5][0-9]"; el.title = "Uhrzeit, z. B. 09:30";
    const fmt = d => (d.length > 2 ? d.slice(0, 2) + ":" + d.slice(2) : d);
    // Beim Antippen alles markieren: die erste Ziffer ersetzt die alte Uhrzeit
    el.addEventListener("focus", () => setTimeout(() => el.select(), 0));
    el.addEventListener("beforeinput", ev => {
      if (ev.inputType !== "insertText") return;
      const typed = (ev.data || "").replace(/\D/g, "");
      if (!typed) { ev.preventDefault(); return; } // nur Ziffern
      const full = el.value.replace(/\D/g, "").length >= 4, selected = el.selectionEnd > el.selectionStart;
      if (full && !selected) { ev.preventDefault(); el.value = fmt(typed.slice(0, 4)); }
    });
    el.addEventListener("input", () => { el.value = fmt(el.value.replace(/\D/g, "").slice(0, 4)); });
    // Kurze Eingaben ergänzen: 9 → 09:00, 930 → 09:30
    el.addEventListener("blur", () => {
      const d = el.value.replace(/\D/g, "");
      if (!d) return;
      const [h, m] = d.length <= 2 ? [d, "0"] : d.length === 3 ? [d.slice(0, 1), d.slice(1)] : [d.slice(0, 2), d.slice(2)];
      el.value = String(Math.min(23, +h)).padStart(2, "0") + ":" + String(Math.min(59, +m)).padStart(2, "0");
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  ["q-start", "q-end", "cd-start", "cd-end"].forEach(id => $(id) && timeField($(id)));

  // ---------- Terminübersicht ----------
  async function loadCourses() {
    try {
      courses = await db.listCourses();
    } catch (e) {
      alert("Fehler beim Laden: " + e.message);
      return;
    }
    renderStats();
    renderCourses();
    setupPanel();
    await renderAttendance();
    // Ist gerade eine Teilnehmerliste offen, diese mit auffrischen
    if (current && !$("participants-view").classList.contains("hidden")) {
      current = courses.find(c => c.id === current.id) || current;
      await loadRegs();
    }
  }

  function renderStats() {
    const upcoming = courses.filter(c => !isPast(c) && c.status === "offen");
    const booked = upcoming.reduce((s, c) => s + c.booked, 0);
    const free = upcoming.reduce((s, c) => s + Math.max(0, c.capacity - c.booked), 0);
    const next = upcoming[0];
    $("stats").innerHTML = `
      <div class="stat"><b>${upcoming.length}</b><span>kommende Termine</span></div>
      <div class="stat"><b>${booked}</b><span>Anmeldungen (kommend)</span></div>
      <div class="stat"><b>${free}</b><span>freie Plätze</span></div>
      <div class="stat"><b>${next ? new Date(next.starts_at).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "Europe/Berlin" }) : "–"}</b><span>nächster Kurs</span></div>`;
  }

  function renderCourses() {
    let list = courses;
    if (filter === "upcoming") list = courses.filter(c => !isPast(c));
    if (filter === "past") list = courses.filter(isPast).reverse();
    $("course-rows").innerHTML = list.length ? list.map(c => {
      const pill = c.status === "abgesagt" ? '<span class="pill pill-full">abgesagt</span>'
        : c.intern && (c.booked || 0) < 3 ? `<span class="pill pill-muted" title="Per QR-Code entstanden; ab 3 Anmeldungen ein normaler Kurs">per QR · ${c.booked || 0} Anm.</span>`
        : c.intern ? '<span class="pill pill-ok">Kurs (per QR)</span>'
        : !c.online_booking ? '<span class="pill pill-muted">nur telefonisch</span>'
        : '<span class="pill pill-ok">offen</span>';
      return `
        <tr class="${isPast(c) ? "is-past" : ""} row-link" data-open="${c.id}" title="Teilnehmerliste öffnen">
          <td><strong>${fmtShortDate(c.starts_at)}</strong><br><button class="del-mini" data-act="del" data-id="${c.id}" title="Termin löschen">🗑 Löschen</button></td>
          <td>${fmtRange(c.starts_at, c.ends_at)}</td>
          <td>${esc(c.location)}</td>
          <td><span class="cap"><strong>${c.booked}</strong> /
            <button class="cap-btn" data-act="cap-down" data-id="${c.id}" aria-label="Ein Platz weniger">−</button>
            <b>${c.capacity}</b>
            <button class="cap-btn" data-act="cap-up" data-id="${c.id}" aria-label="Ein Platz mehr">+</button></span></td>
          <td>${pill}${db.isPending(c.id) ? '<br><span class="small muted">noch nicht online</span>' : ""}</td>
          <td><div class="btn-row">
            <button class="btn btn-sm" data-act="people" data-id="${c.id}">Teilnehmerliste</button>
            <button class="btn btn-sm btn-outline" data-act="qr" data-id="${c.id}" title="Schüler tragen sich mit dem eigenen Handy ein">QR-Code</button>
            ${c.booked ? `<button class="btn btn-sm btn-teal" data-act="print" data-id="${c.id}" title="Datenblätter, Bescheinigungen und Quittungen für alle Teilnehmer">Kursmappe drucken</button>` : ""}
            <details class="row-more"><summary class="btn btn-sm btn-ghost">Mehr</summary><div class="row-more-box">
              <button class="btn btn-sm btn-outline" data-act="edit" data-id="${c.id}">Bearbeiten</button>
              <button class="btn btn-sm btn-outline" data-act="copy" data-id="${c.id}" title="Gleicher Termin eine Woche später">+1 Woche kopieren</button></div></details>
          </div></td>
        </tr>`;
    }).join("") : '<tr><td colspan="6" class="muted">Keine Termine vorhanden. Lege mit „+ Neuer Termin“ einen an.</td></tr>';
  }

  $("filter").addEventListener("click", ev => {
    const b = ev.target.closest("button");
    if (!b) return;
    filter = b.dataset.f;
    [...$("filter").children].forEach(x => x.classList.toggle("active", x === b));
    renderCourses();
  });

  $("course-rows").addEventListener("click", async ev => {
    const b = ev.target.closest("button[data-act]");
    if (!b) {
      // Antippen der Zeile öffnet die Teilnehmerliste
      const tr = ev.target.closest("tr[data-open]");
      if (tr && !ev.target.closest("a,input,select,details")) openParticipants(courses.find(x => x.id === tr.dataset.open));
      return;
    }
    const c = courses.find(x => x.id === b.dataset.id);
    if (b.dataset.act === "edit") openCourseDialog(c);
    if (b.dataset.act === "people") openParticipants(c);
    if (b.dataset.act === "qr") openQr(c);
    if (b.dataset.act === "cap-up" || b.dataset.act === "cap-down") {
      const capacity = Math.max(0, c.capacity + (b.dataset.act === "cap-up" ? 1 : -1));
      try { await db.saveCourse({ ...c, capacity }); await loadCourses(); } catch (e) { alert(e.message); }
    }
    if (b.dataset.act === "print") {
      try {
        const people = (await db.listRegistrations(c.id)).filter(r => r.status !== "storniert").sort(byName);
        await runDoc("alles", people, c, msg => { if (msg) alert(msg); });
      } catch (e) { alert(e.message); }
    }
    if (b.dataset.act === "copy") {
      const shift = iso => iso && new Date(new Date(iso).getTime() + 7 * 864e5).toISOString();
      const { id, booked, created_at, ...rest } = c;
      openCourseDialog({ ...rest, starts_at: shift(c.starts_at), ends_at: shift(c.ends_at), status: "offen" }, true);
    }
    if (b.dataset.act === "del") {
      const msg = c.booked
        ? `Dieser Termin hat ${c.booked} Anmeldung(en). Termin UND alle Anmeldungen endgültig löschen?\n\nTipp: Stattdessen „Bearbeiten → Status: abgesagt“ wählen, dann bleiben die Daten erhalten.`
        : "Diesen Termin endgültig löschen?";
      if (!confirm(msg)) return;
      try {
        // Abgeschlossene Sehtest-Protokolle bleiben erhalten (als „nur Sehtest“)
        for (const r of await db.listRegistrations(c.id)) if (protoDone(r)) await keepProtocolOnly(r, c);
        await db.deleteCourse(c.id); await window.EHFYFinance.courseCancelled(c.id); await loadCourses();
      } catch (e) { alert(e.message); }
    }
  });

  // ---------- Termin-Dialog ----------
  const dlg = $("course-dialog");
  let editing = null;

  function openCourseDialog(c, isCopy) {
    editing = c && !isCopy ? c : null;
    $("cd-title").textContent = editing ? "Termin bearbeiten" : "Neuer Termin";
    $("cd-error").textContent = "";
    if (c) {
      const s = new Date(c.starts_at);
      $("cd-date").value = localDate(s);
      $("cd-start").value = localTime(s);
      $("cd-end").value = c.ends_at ? localTime(new Date(c.ends_at)) : "";
      $("cd-loc").value = c.location;
      $("cd-addr").value = c.address || "";
      $("cd-cap").value = c.capacity;
      $("cd-note").value = c.note || "";
      $("cd-status").value = c.status;
      $("cd-online").checked = c.online_booking;
    } else {
      const d = new Date();
      d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7));
      $("cd-date").value = localDate(d);
      $("cd-start").value = cfg.locations[0].start;
      $("cd-end").value = cfg.locations[0].end;
      $("cd-loc").value = cfg.defaultLocation;
      $("cd-addr").value = cfg.defaultAddress;
      $("cd-cap").value = cfg.defaultCapacity;
      $("cd-note").value = "";
      $("cd-status").value = "offen";
      $("cd-online").checked = true;
    }
    dlg.showModal();
  }

  // Orte als Vorschläge; bei bekanntem Ort die Adresse automatisch eintragen
  const locByName = name => qList.find(l => l.name.toLowerCase() === name.trim().toLowerCase());
  $("cd-loc").addEventListener("change", () => { const l = locByName($("cd-loc").value); if (l) $("cd-addr").value = l.address; });

  // ---------- Termin freigeben: Ort antippen, Tag antippen, freigeben ----------
  const NONE = -1, NEW = -2; // kein Ort gewählt / neuer Ort
  const qSel = new Set();
  let qCal = null, qIndex = NONE, qList = [];
  const todayKey = EHFYKey(new Date());
  const qFormat = k => new Date(k + "T12:00").toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" });

  function courseMarks() {
    const m = {};
    for (const c of courses) {
      const k = EHFYKey(new Date(c.starts_at));
      m[k] = { cls: "has-course", label: m[k] ? "2×" : c.location.slice(0, 2).toUpperCase(), title: c.location };
    }
    return m;
  }

  // Die Orte liegen in den privaten Einstellungen und gelten damit auf jedem Gerät
  async function loadLocations() {
    const saved = (await db.getSettings().catch(() => ({}))).locations;
    // Gespeicherte Orte ohne echte Adresse bekommen die Adresse aus den Grundeinstellungen
    const known = name => cfg.locations.find(l => l.name === name);
    const list = Array.isArray(saved)
      ? saved.filter(l => l.name).map(l => (!l.address || l.address.startsWith("Adresse folgt")) && known(l.name) ? { ...l, address: known(l.name).address } : l)
      : cfg.locations;
    const selected = qIndex >= 0 && qList[qIndex] ? qList[qIndex].name : null;
    const changed = JSON.stringify(list) !== JSON.stringify(qList);
    qList = list;
    if (selected !== null) qIndex = qList.findIndex(l => l.name === selected);
    $("loc-list").innerHTML = qList.map(l => `<option value="${esc(l.name)}">`).join("");
    return changed;
  }
  function renderChips() {
    $("q-locs").innerHTML = qList.map((l, i) =>
      `<button type="button" class="chip-btn ${i === qIndex ? "active" : ""}" data-i="${i}">${esc(l.name)}</button>`).join("") +
      `<button type="button" class="chip-btn ${qIndex === NEW ? "active" : ""}" data-i="${NEW}">+ Neuer Ort</button>`;
    $("q-delete").classList.toggle("hidden", qIndex < 0);
  }
  function fillForm(l) {
    $("q-loc").value = l.name || "";
    $("q-addr").value = l.address || "";
    $("q-start").value = l.start || "10:00";
    $("q-end").value = l.end || "17:30";
    $("q-cap").value = l.capacity ?? cfg.defaultCapacity;
    $("q-note").value = "";
    $("q-online").checked = true;
    $("q-error").textContent = "";
    $("q-remember-msg").textContent = "";
  }
  const formLocation = () => ({
    name: $("q-loc").value.trim(), address: $("q-addr").value.trim(),
    start: $("q-start").value, end: $("q-end").value,
    capacity: parseInt($("q-cap").value, 10) || 0
  });
  // Orte auf diesem Gerät speichern; übertragen werden sie mit „Synchronisieren“
  async function storeLocations() {
    if (db.isOnline() && !db.status().lastSync) await db.pull();
    const settings = await db.getSettings();
    await db.saveSettings({ ...settings, locations: qList });
    bankData = null;
    $("loc-list").innerHTML = qList.map(l => `<option value="${esc(l.name)}">`).join("");
  }
  async function storeWithMessage(text) {
    try {
      await storeLocations();
      $("q-remember-msg").textContent = `${text} ✓ Bitte noch synchronisieren.`;
    } catch (e) {
      $("q-remember-msg").textContent = `Nicht gespeichert: ${e.message}`;
    }
  }
  function renderQ() {
    renderChips();
    const keys = [...qSel].sort();
    $("q-hint").textContent = qIndex === NONE ? (keys.length ? "Jetzt noch oben einen Ort antippen." : "Ort und Tag antippen, dann freigeben.") : "Tippe alle gewünschten Tage an. Bereits eingetragene Termine sind grau.";
    $("q-sel").textContent = keys.length ? `Ausgewählt: ${keys.map(qFormat).join(", ")}` : "Noch kein Tag ausgewählt.";
    $("q-save").disabled = qIndex === NONE || !keys.length;
    $("q-save").textContent = keys.length > 1 ? `${keys.length} Termine freigeben` : "Termin freigeben";
    if (qCal) qCal.render();
  }
  function setupPanel() {
    if (qCal) {
      qCal.setMarks(courseMarks());
      // Auf einem anderen Gerät geänderte Orte hier ebenfalls zeigen
      loadLocations().then(changed => { if (changed) renderChips(); });
      return;
    }
    qCal = EHFYCalendar($("q-cal"), {
      marks: courseMarks(),
      selected: qSel,
      highlightWeekdays: [0, 6],
      isPickable: key => key >= todayKey,
      onPick: key => { qSel.has(key) ? qSel.delete(key) : qSel.add(key); renderQ(); }
    });
    loadLocations().then(renderQ);
  }
  $("q-locs").addEventListener("click", ev => {
    const b = ev.target.closest("[data-i]");
    if (!b) return;
    qIndex = Number(b.dataset.i);
    if (qIndex === NEW) {
      fillForm({});
      $("q-details").open = true;
      $("q-loc").focus();
    } else {
      fillForm(qList[qIndex]);
    }
    renderQ();
  });
  $("q-loc").addEventListener("change", () => {
    const l = locByName($("q-loc").value);
    if (l && !$("q-addr").value.trim()) $("q-addr").value = l.address;
  });
  // Ort speichern: der gewählte Knopf wird geändert, sonst kommt ein neuer dazu
  $("q-remember").onclick = async () => {
    const data = formLocation();
    if (!data.name) { $("q-remember-msg").textContent = "Bitte einen Namen für den Ort eintragen."; $("q-loc").focus(); return; }
    const same = qList.findIndex(l => l.name.toLowerCase() === data.name.toLowerCase());
    if (same >= 0 && same !== qIndex) { $("q-remember-msg").textContent = `„${data.name}“ gibt es schon.`; return; }
    if (qIndex >= 0) qList[qIndex] = { ...qList[qIndex], ...data };
    else { qList.push(data); qIndex = qList.length - 1; }
    renderQ();
    await storeWithMessage("Gespeichert");
  };
  $("q-delete").onclick = async () => {
    if (qIndex < 0) return;
    if (!confirm(`„${qList[qIndex].name}“ aus der Leiste löschen? Bereits eingetragene Termine bleiben bestehen.`)) return;
    qList.splice(qIndex, 1);
    qIndex = NONE;
    fillForm({});
    $("q-details").open = false;
    renderQ();
    await storeWithMessage("Gelöscht");
  };
  $("q-save").onclick = async () => {
    const start = $("q-start").value, end = $("q-end").value, loc = $("q-loc").value.trim();
    $("q-error").textContent = "";
    if (!loc) { $("q-details").open = true; $("q-error").textContent = "Bitte einen Ort eintragen."; return; }
    if (!start) { $("q-details").open = true; $("q-error").textContent = "Bitte eine Uhrzeit eintragen."; return; }
    if (end && end <= start) { $("q-details").open = true; $("q-error").textContent = "Das Ende muss nach dem Beginn liegen."; return; }
    const keys = [...qSel].sort();
    const dupes = keys.filter(k => courses.some(c => EHFYKey(new Date(c.starts_at)) === k && c.location === loc));
    if (dupes.length && !confirm(`Am ${dupes.map(qFormat).join(", ")} gibt es in ${loc} schon einen Termin. Trotzdem freigeben?`)) return;
    $("q-save").disabled = true;
    try {
      for (const k of keys) {
        await db.saveCourse({
          starts_at: new Date(`${k}T${start}`).toISOString(),
          ends_at: end ? new Date(`${k}T${end}`).toISOString() : null,
          location: loc, address: $("q-addr").value.trim() || loc,
          capacity: parseInt($("q-cap").value, 10) || 0, note: $("q-note").value.trim() || null,
          status: "offen", online_booking: $("q-online").checked
        });
      }
      // Geänderte Angaben merkt sich der Ort; ein neuer Name wird ein neuer Knopf
      const data = formLocation();
      const before = JSON.stringify(qList);
      qIndex = qList.findIndex(l => l.name.toLowerCase() === data.name.toLowerCase());
      if (qIndex < 0) { qList.push(data); qIndex = qList.length - 1; }
      else qList[qIndex] = { ...qList[qIndex], ...data };
      if (JSON.stringify(qList) !== before) {
        await db.saveSettings({ ...(await db.getSettings()), locations: qList });
        bankData = null;
        $("loc-list").innerHTML = qList.map(l => `<option value="${esc(l.name)}">`).join("");
      }
      qSel.clear();
      // Freigeben heißt: gleich online. Ohne Internet bleibt es zum Synchronisieren gespeichert.
      if (db.isOnline()) await db.sync();
      await loadCourses();
      renderQ();
    } catch (e) {
      await loadCourses();
      $("q-error").textContent = e.message;
      renderQ();
    }
  };

  $("course-form").addEventListener("submit", async ev => {
    if (ev.submitter?.value !== "save") return;
    ev.preventDefault();
    const date = $("cd-date").value;
    const starts = new Date(`${date}T${$("cd-start").value}`);
    const ends = $("cd-end").value ? new Date(`${date}T${$("cd-end").value}`) : null;
    if (ends && ends <= starts) { $("cd-error").textContent = "Das Ende muss nach dem Beginn liegen."; return; }
    const wasOpen = editing && editing.status === "offen";
    const row = {
      starts_at: starts.toISOString(),
      ends_at: ends ? ends.toISOString() : null,
      location: $("cd-loc").value.trim(),
      address: $("cd-addr").value.trim(),
      capacity: parseInt($("cd-cap").value, 10),
      note: $("cd-note").value.trim() || null,
      status: $("cd-status").value,
      online_booking: $("cd-online").checked
    };
    if (editing) row.id = editing.id;
    try {
      await db.saveCourse(row);
      dlg.close();
      await loadCourses();
      if (wasOpen && row.status === "abgesagt" && editing.booked > 0 &&
          confirm("Der Termin ist jetzt abgesagt. Möchtest du die angemeldeten Teilnehmer per E-Mail informieren?")) {
        const list = await db.listRegistrations(editing.id);
        location.href = mailtoAll(list, { ...editing, ...row }, true);
      }
    } catch (e) {
      $("cd-error").textContent = e.message;
    }
  });

  // ---------- Teilnehmer ----------
  const participantsStep = () => $("back").click();
  async function openParticipants(c) {
    current = c;
    window.EHFYNav.push(participantsStep);
    $("courses-view").classList.add("hidden");
    $("participants-view").classList.remove("hidden");
    $("p-title").textContent = `${fmtDate(c.starts_at)}`;
    await loadRegs();
    window.scrollTo({ top: 0 });
  }

  async function loadRegs() {
    try { regs = await db.listRegistrations(current.id); } catch (e) { alert(e.message); return; }
    const active = regs.filter(r => r.status !== "storniert");
    $("p-sub").textContent = `${fmtRange(current.starts_at, current.ends_at)} · ${current.location} · ${active.length} von ${current.capacity} Plätzen belegt` +
      (current.status === "abgesagt" ? " · TERMIN ABGESAGT" : "");
    $("p-cap-value").textContent = current.capacity;
    $("p-tools").innerHTML = courseTools(current);
    $("p-mail").href = mailtoAll(regs, current, false);
    const sorted = [...active.sort(byName), ...regs.filter(r => r.status === "storniert").sort(byName)];
    let n = 0;
    $("p-rows").innerHTML = sorted.length ? sorted.map(r => `
      <tr class="${r.status === "storniert" ? "is-past" : ""}">
        <td>${r.status === "storniert" ? "" : ++n}</td>
        <td><strong>${kkName(r, `${esc(r.last_name)}, ${esc(r.first_name)}`)}</strong></td>
        <td>${r.birth_date ? new Date(r.birth_date + "T12:00").toLocaleDateString("de-DE") : "–"}</td>
        <td>${pkgLabel(r.package)}</td>
        <td class="small">${r.street ? `${esc(r.street)}<br>${esc(r.zip || "")} ${esc(r.city || "")}<br>` : ""}${r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : ""}${r.phone ? `<br><a href="tel:${esc(r.phone)}">${esc(r.phone)}</a>` : ""}</td>
        <td class="small">${esc(r.message || "")}</td>
        <td class="no-print">${r.status === "storniert" && !lateCancel(r) ? "" : `<div data-att="${r.id}" class="p-att">
          ${lateCancel(r) ? '<span class="small muted">zu spät abgesagt</span>' : `<div class="att-btns">
            <button class="btn btn-sm btn-ghost att-btn ${r.status === "teilgenommen" ? "on-yes" : ""}" type="button" data-mark="teilgenommen" aria-pressed="${r.status === "teilgenommen"}">✓ Da</button>
            <button class="btn btn-sm btn-ghost att-btn ${r.status === "nicht_erschienen" ? "on-no" : ""}" type="button" data-mark="nicht_erschienen" aria-pressed="${r.status === "nicht_erschienen"}">✗ Nicht da</button></div>`}
          ${absent(r) ? `<div class="att-fee">${feeControls(r)}</div>` : sehtestQuick(r)}</div>`}</td>
        <td><select data-id="${r.id}" aria-label="Status">${Object.entries(STATUS).map(([k, v]) =>
          `<option value="${k}" ${k === r.status ? "selected" : ""}>${v}</option>`).join("")}</select></td>
        <td class="no-print">${r.status === "storniert" ? "" : `<select data-print="${r.id}" aria-label="Dokument drucken">
          <option value="">Drucken …</option><option value="alles">Alles für diese Person</option><option value="bescheinigung">Bescheinigung</option><option value="datenblatt">Datenblatt</option><option value="quittung">Quittung</option><option value="rechnung">Rechnung</option>
          <option value="quittung-mail">Quittung per E-Mail senden</option><option value="rechnung-mail">Rechnung per E-Mail senden</option><option value="bescheinigung-mail">Bescheinigung per E-Mail senden</option><option value="datenblatt-mail">Datenblatt per E-Mail senden</option></select>`}</td>
        <td class="no-print"><button class="btn btn-sm btn-outline" data-del="${r.id}" title="Eintrag löschen">✕</button></td>
      </tr>`).join("") : '<tr><td colspan="10" class="muted">Noch keine Anmeldungen.</td></tr>';
    $("p-sum").innerHTML = current.status === "abgesagt" ? "" : courseSummary(regs, current);
    $("p-add").classList.toggle("hidden", current.status === "abgesagt");
  }
  const byName = (a, b) => a.last_name.localeCompare(b.last_name, "de") || a.first_name.localeCompare(b.first_name, "de");

  $("p-rows").addEventListener("change", async ev => {
    const sel = ev.target.closest("select[data-id]");
    if (!sel) return;
    const patch = { status: sel.value, cancelled_at: sel.value === "storniert" ? new Date().toISOString() : null };
    try { await db.updateRegistration(sel.dataset.id, patch); await loadRegs(); } catch (e) { alert(e.message); }
  });

  $("p-rows").addEventListener("click", async ev => {
    const b = ev.target.closest("button[data-del]");
    if (!b) return;
    const r = regs.find(x => x.id === b.dataset.del);
    if (!confirm(`Anmeldung von ${r.first_name} ${r.last_name} endgültig löschen?`)) return;
    try { await removeRegistration(r); await loadRegs(); } catch (e) { alert(e.message); }
  });

  async function changeCapacity(delta) {
    current = { ...current, capacity: Math.max(0, current.capacity + delta) };
    try { await db.saveCourse(current); await loadRegs(); } catch (e) { alert(e.message); }
  }
  $("p-cap-down").onclick = () => changeCapacity(-1);
  $("p-cap-up").onclick = () => changeCapacity(1);

  $("back").onclick = async () => {
    askToSync(true);
    window.EHFYNav.remove(participantsStep);
    $("participants-view").classList.add("hidden");
    $("courses-view").classList.remove("hidden");
    await loadCourses();
  };

  $("p-print").onclick = () => { a4Done(); window.print(); };

  $("p-csv").onclick = () => {
    const head = ["Nachname", "Vorname", "Geburtsdatum", "Straße", "PLZ", "Ort", "Paket", "E-Mail", "Telefon", "Status", "Nachricht", "Angemeldet am"];
    const rows = regs.slice().sort(byName).map(r => [
      r.last_name, r.first_name, r.birth_date ? new Date(r.birth_date + "T12:00").toLocaleDateString("de-DE") : "",
      r.street || "", r.zip || "", r.city || "", pkgLabel(r.package), r.email || "", r.phone || "", STATUS[r.status], r.message || "",
      r.created_at ? new Date(r.created_at).toLocaleString("de-DE") : ""
    ]);
    const csv = [head, ...rows].map(row => row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `Teilnehmer_${localDate(new Date(current.starts_at))}_${current.location}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  function mailtoAll(list, c, cancelled) {
    const emails = list.filter(r => r.status !== "storniert" && r.email).map(r => r.email);
    const when = `${fmtDate(c.starts_at)}, ${fmtTime(c.starts_at)} Uhr`;
    const subject = cancelled ? `Absage: Erste-Hilfe-Kurs am ${fmtShortDate(c.starts_at)}` : `Dein Erste-Hilfe-Kurs am ${fmtShortDate(c.starts_at)}`;
    const body = cancelled
      ? `Hallo,\n\nleider müssen wir den Erste-Hilfe-Kurs am ${when} absagen. Es entstehen dir keine Kosten.\nNeuen Termin buchen: ${new URL("anmelden.html", location.href).href}\n\nViele Grüße\nErste Hilfe for you`
      : `Hallo,\n\nwir freuen uns auf dich beim Erste-Hilfe-Kurs am ${when}.\nOrt: ${c.address || c.location}\n\nViele Grüße\nErste Hilfe for you`;
    return `mailto:${cfg.email}?bcc=${emails.join(",")}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  // Teilnehmer manuell eintragen
  const rdlg = $("reg-dialog");
  EHFY.birthField($("rd-birth"));
  let addCourse = null, addId = null, editReg = null;
  function regDialogMode(edit) {
    rdlg.querySelector("h2").textContent = edit ? "Schüler-Daten ändern" : "Schüler nachträglich eintragen";
    rdlg.querySelector(".muted.small").classList.toggle("hidden", edit);
    rdlg.querySelector('button[value="save"]').textContent = edit ? "Speichern" : "Eintragen";
    rdlg.querySelector('button[value="sehtest"]').classList.toggle("hidden", edit);
  }
  // Daten eines Schülers ändern (Name, Geburtsdatum, Adresse, Kontakt, Buchung)
  function openEdit(r) {
    editReg = r; addCourse = null; addId = null;
    $("reg-form").reset(); $("rd-error").textContent = ""; $("rd-idinfo").innerHTML = "";
    regDialogMode(true);
    const c = attById[r.course_id] || courses.find(x => x.id === r.course_id);
    $("rd-course").textContent = c ? `Kurs: ${dayText(c.starts_at)} · ${c.location}` : "Nur Sehtest";
    $("rd-first").value = r.first_name || ""; $("rd-last").value = r.last_name || "";
    $("rd-birth").value = r.birth_date ? birthText(r.birth_date) : "";
    $("rd-pkg").value = r.package === "komplett" ? "komplett" : "kurs";
    $("rd-email").value = r.email || ""; $("rd-phone").value = r.phone || "";
    $("rd-street").value = r.street || ""; $("rd-zip").value = r.zip || ""; $("rd-city").value = r.city || "";
    $("rd-here-box").classList.add("hidden");
    rdlg.showModal();
  }
  function openAdd(c) {
    addCourse = c; addId = null; editReg = null;
    regDialogMode(false);
    $("reg-form").reset(); $("rd-error").textContent = ""; $("rd-idinfo").innerHTML = "";
    // Kurstag frei wählbar: der Schüler kommt in diesen Kurs (Datenblatt, Bescheinigung, Teilnehmerliste mit diesem Datum)
    const from = localDate(new Date(Date.now() - 365 * 864e5));
    const pick = courses.filter(x => x.status !== "abgesagt" && (x.id === c.id || dayOf(x.starts_at) >= from)).sort((a, b) => b.starts_at.localeCompare(a.starts_at));
    $("rd-course").innerHTML = `<label for="rd-pick">Kurstag</label> <select id="rd-pick" style="max-width:100%">${pick.map(x => `<option value="${x.id}"${x.id === c.id ? " selected" : ""}>${dayText(x.starts_at)} · ${esc(x.location)}</option>`).join("")}</select>`;
    const here = () => {
      const k = courses.find(x => x.id === $("rd-pick").value) || c, started = localDate(new Date(k.starts_at)) <= localDate(new Date());
      $("rd-here-box").classList.toggle("hidden", !started);
      $("rd-here").checked = started;
    };
    $("rd-pick").onchange = here;
    here();
    rdlg.showModal();
  }
  $("p-add").onclick = () => openAdd(current);
  $("rd-scan").onclick = () => scanId($("rd-idinfo"), res => {
    addId = res;
    $("rd-first").value = res.firstName; $("rd-last").value = res.lastName;
    if (res.birth) $("rd-birth").value = birthText(res.birth);
    return `Übernommen: ${esc(res.firstName)} ${esc(res.lastName)} · geb. ${res.birth ? birthText(res.birth) : "?"} · Ausweis-Nr. ${esc(res.docNumber)}. Bitte die Namen kurz prüfen: Umlaute stehen im Ausweis als AE/OE/UE.`;
  });
  $("reg-form").addEventListener("submit", async ev => {
    const mode = ev.submitter?.value;
    if (mode !== "save" && mode !== "sehtest") return;
    ev.preventDefault();
    const birth = EHFY.parseBirth($("rd-birth").value);
    if ($("rd-birth").value.trim() && !birth) { $("rd-error").textContent = "Bitte das Geburtsdatum so eingeben: TT.MM.JJJJ."; return; }
    if (editReg) {
      try {
        await db.updateRegistration(editReg.id, {
          first_name: $("rd-first").value.trim(), last_name: $("rd-last").value.trim(), birth_date: birth,
          ...(editReg.sehtest_only ? {} : { package: $("rd-pkg").value }),
          email: $("rd-email").value.trim() || null, phone: $("rd-phone").value.trim() || null,
          street: $("rd-street").value.trim() || null, zip: $("rd-zip").value.trim() || null, city: $("rd-city").value.trim() || null
        });
        editReg = null; rdlg.close();
        if (current && !$("participants-view").classList.contains("hidden")) await loadRegs();
        if (!$("students-view").classList.contains("hidden")) await loadStudents();
        await loadCourses();
      } catch (e) { $("rd-error").textContent = e.message; }
      return;
    }
    try {
      const c = ($("rd-pick") && courses.find(x => x.id === $("rd-pick").value)) || addCourse || current;
      const row = await db.addRegistration({
        course_id: c.id,
        first_name: $("rd-first").value.trim(), last_name: $("rd-last").value.trim(),
        birth_date: birth, package: mode === "sehtest" ? "komplett" : $("rd-pkg").value,
        ...(!$("rd-here-box").classList.contains("hidden") && $("rd-here").checked ? { status: "teilgenommen" } : {}),
        ...(addId ? { sehtest_id_doc: addId.idDoc, sehtest_id_no: addId.docNumber } : {}),
        email: $("rd-email").value.trim() || null, phone: $("rd-phone").value.trim() || null,
        street: $("rd-street").value.trim() || null, zip: $("rd-zip").value.trim() || null, city: $("rd-city").value.trim() || null,
        message: "manuell eingetragen"
      });
      rdlg.close();
      // Liste neu laden, wo du gerade bist (Teilnehmerliste oder Anwesenheit)
      const refresh = async () => { if (current && current.id === c.id && !$("participants-view").classList.contains("hidden")) await loadRegs(); await loadCourses(); };
      await refresh();
      if (mode === "sehtest") await openSehtest(row || {}, c, refresh);
    } catch (e) { $("rd-error").textContent = e.message; }
  });

  // ---------- QR-Ausdruck (A4-PDF): großer Code fürs Datenblatt, kleiner Code für die Google-Bewertung ----------
  async function qrSheetPdf(qr, when) {
    const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
    const hex = h => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
    const C = { ink: hex("#0a2a35"), aid: hex("#29b4b6"), aidD: hex("#0b7b7f"), aidL: hex("#dcf5f4"), line: hex("#d9ecec"), soft: hex("#f1f7f8"), mu: hex("#4f6b76"), star: hex("#fbbc04"), white: rgb(1, 1, 1) };
    const pdf = await PDFDocument.create();
    pdf.setTitle("QR-Code Teilnehmerdatenblatt");
    const page = pdf.addPage([595.28, 841.89]);
    const reg = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const W = 595.28, mid = W / 2;
    const text = (t, y, size, font, color, x) => {
      const w = font.widthOfTextAtSize(t, size);
      page.drawText(t, { x: x == null ? mid - w / 2 : x, y, size, font, color });
      return w;
    };
    // Rechteck mit runden Ecken (SVG-Pfad: Ursprung oben links, y nach unten)
    const round = (x, top, w, h, r, o) => page.drawSvgPath(
      `M${r},0 H${w - r} Q${w},0 ${w},${r} V${h - r} Q${w},${h} ${w - r},${h} H${r} Q0,${h} 0,${h - r} V${r} Q0,0 ${r},0 Z`, { x, y: top, ...o });
    const drawQr = (q, x, top, size) => {
      const n = q.getModuleCount(), cell = size / n;
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (!q.isDark(r, c)) continue;
          let e = c; while (e + 1 < n && q.isDark(r, e + 1)) e++;
          page.drawRectangle({ x: x + c * cell, y: top - (r + 1) * cell, width: (e - c + 1) * cell + 0.2, height: cell + 0.5, color: C.ink });
          c = e;
        }
      }
    };
    const star = (x, top, s, color) => {
      const pts = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? s * 0.2 : s / 2;
        pts.push(`${(s / 2 + rr * Math.cos(a)).toFixed(2)},${(s / 2 + rr * Math.sin(a)).toFixed(2)}`);
      }
      page.drawSvgPath(`M${pts.join(" L")} Z`, { x, y: top, color });
    };

    // Rahmen mit dunklem Kopfband
    const L = 56.6, SW = 482, TOP = 806, BOT = 52;
    round(L, TOP, SW, TOP - BOT, 28, { color: C.white, borderColor: C.aid, borderWidth: 3 });
    page.drawSvgPath(`M28,0 H${SW - 28} Q${SW},0 ${SW},28 V30 H0 V28 Q0,0 28,0 Z`, { x: L, y: TOP, color: C.ink });

    // Logo
    try {
      const png = await pdf.embedPng(await (await fetch(new URL("assets/logo.png", location.href).href)).arrayBuffer());
      const lw = 190, lh = lw * png.height / png.width;
      page.drawImage(png, { x: mid - lw / 2, y: 760 - lh, width: lw, height: lh });
    } catch (e) { text(cfg.name || "Erste Hilfe for you", 715, 24, bold, C.ink); }

    text("Teilnehmerdatenblatt", 648, 28, bold, C.ink);
    text(when, 624, 13, bold, C.aidD);

    // Großer QR-Code
    const QS = 250, QB = QS + 24;
    round(mid - QB / 2, 606, QB, QB, 16, { color: C.white, borderColor: C.line, borderWidth: 2 });
    drawQr(qr, mid - QS / 2, 606 - 12, QS);

    // Drei Schritte
    const steps = ["QR-Code scannen", "Daten eintragen", "Unterschreiben"], sz = 11.5, gap = 14;
    const ws = steps.map(t => bold.widthOfTextAtSize(t, sz) + 44);
    let x = mid - (ws.reduce((a, b) => a + b, 0) + gap * 2) / 2;
    steps.forEach((t, i) => {
      round(x, 316, ws[i], 26, 13, { color: C.aidL });
      text(String(i + 1), 299, sz, bold, C.aidD, x + 14);
      text(t, 299, sz, bold, C.ink, x + 30);
      x += ws[i] + gap;
    });

    // Kleiner Bewertungs-Code
    const review = cfg.googleReviewUrl;
    if (review) {
      const g = window.qrcode(0, "M"); g.addData(review); g.make();
      const bx = L + 30, bw = SW - 60, btop = 272, bh = 118, rq = 86;
      round(bx, btop, bw, bh, 16, { color: C.soft, borderColor: C.line, borderWidth: 1.5 });
      round(bx + 16, btop - 16, rq + 10, rq + 10, 8, { color: C.white });
      drawQr(g, bx + 21, btop - 21, rq);
      const tx = bx + 16 + rq + 10 + 22;
      text("Hat dir der Kurs gefallen?", btop - 38, 15, bold, C.ink, tx);
      for (let i = 0; i < 5; i++) star(tx + i * 19, btop - 46, 16, C.star);
      // „Google“ in den bekannten Farben
      let gx = tx + 5 * 19 + 8;
      [["G", "#4285f4"], ["o", "#ea4335"], ["o", "#fbbc04"], ["g", "#4285f4"], ["l", "#34a853"], ["e", "#ea4335"]].forEach(([ch, col]) => {
        page.drawText(ch, { x: gx, y: btop - 59, size: 14, font: bold, color: hex(col) });
        gx += bold.widthOfTextAtSize(ch, 14);
      });
      text("Bewerte uns auf Google – das hilft uns sehr.", btop - 82, 11, reg, C.ink, tx);
      text("Kamera auf den kleinen Code halten.", btop - 98, 9.5, reg, C.mu, tx);
    }

    text("Erste Hilfe for you · Erste-Hilfe-Kurse für Führerschein & Beruf", 100, 10.5, bold, C.ink);
    text(`Tel. ${cfg.phone || ""} · www.ehfy.de`, 85, 10.5, reg, C.mu);
    return pdf.save();
  }

  // ---------- QR-Code: Schüler tragen sich mit dem eigenen Handy ein und unterschreiben mit dem Finger ----------
  function qrDialog() {
    let d = $("qr-dialog");
    if (d) return d;
    d = document.createElement("dialog");
    d.id = "qr-dialog"; d.className = "qr-dlg";
    d.innerHTML = `<h3 id="qr-title" style="margin:0 0 4px"></h3>
      <p class="small muted" style="margin:0 0 10px">Schüler scannen den Code mit der Handy-Kamera, tragen ihre Daten ein und unterschreiben mit dem Finger. Sie stehen danach sofort in der Teilnehmerliste.</p>
      <div id="qr-img" class="qr-img"></div>
      <p class="small" id="qr-msg" role="status"></p>
      <div class="btn-row"><button class="btn btn-sm btn-ghost" type="button" id="qr-print">Drucken</button><button class="btn btn-sm btn-ghost" type="button" id="qr-copy">Link kopieren</button><button class="btn btn-sm btn-ghost" type="button" id="qr-new">Neuer Code (alter wird ungültig)</button><button class="btn btn-sm" type="button" id="qr-close">Schließen</button></div>`;
    document.body.appendChild(d);
    $("qr-close").onclick = () => d.close();
    d.addEventListener("close", () => loadCourses().catch(() => {}));
    return d;
  }
  // c = Kurs; ohne Kurs: fester QR-Code, der immer gilt (Schüler wählen das Kursdatum selbst)
  async function openQr(c, renew) {
    const d = qrDialog();
    $("qr-title").textContent = c ? `${dayText(c.starts_at)} · ${fmtRange(c.starts_at, c.ends_at)}` : "Fester QR-Code (immer gültig)";
    $("qr-img").innerHTML = '<p class="muted">QR-Code wird erstellt …</p>';
    $("qr-msg").textContent = "";
    if (!d.open) d.showModal();
    try {
      const token = c ? await db.checkinToken(c.id, renew) : await db.checkinGeneralToken(renew);
      const link = new URL(`vor-ort.html?${c ? "k" : "g"}=${token}`, location.href).href;
      const qr = window.qrcode(0, "M");
      qr.addData(link); qr.make();
      $("qr-img").innerHTML = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
      $("qr-copy").onclick = async () => { try { await navigator.clipboard.writeText(link); $("qr-msg").textContent = "Link kopiert ✓"; } catch (e) { $("qr-msg").textContent = link; } };
      $("qr-new").onclick = () => { if (confirm(`Neuen QR-Code erstellen? Der bisherige Code funktioniert dann nicht mehr${c ? "" : " – auch nicht mehr auf Ausdrucken"}.`)) openQr(c, true); };
      $("qr-msg").textContent = c ? "Gültig von 2 Tagen vor bis 14 Tage nach dem Kurstag. Es geht keine Anmelde-Mail raus."
        : "Gilt immer. Die Schüler wählen das Kursdatum aus (Kurse der letzten 7 und nächsten 30 Tage). Es geht keine Anmelde-Mail raus.";
      // Als PDF: so geht es auch am iPhone (in der App über „Teilen / Drucken“)
      $("qr-print").onclick = async () => {
        const win = openTab();
        $("qr-msg").textContent = "PDF wird erstellt …";
        try {
          await ensurePdf();
          const bytes = await qrSheetPdf(qr, c ? `Kurs am ${dayText(c.starts_at)} in Siegen` : "Erste-Hilfe-Kurs in Siegen");
          showPdf(bytes, "QR-Code Teilnehmerdatenblatt.pdf", win);
          $("qr-msg").textContent = "";
        } catch (e) { if (win) win.close(); $("qr-msg").textContent = "PDF konnte nicht erstellt werden: " + e.message; }
      };
    } catch (e) { $("qr-img").innerHTML = ""; $("qr-msg").textContent = e.message; }
  }

  // ---------- Schüler vor Ort erfassen (vor allem am Handy) ----------
  // Ausweis/Pass oder Teilnehmerdatenblatt fotografieren, Angaben prüfen, speichern, nächster.
  // Kursdatum ist heute, lässt sich aber ändern. Gibt es an dem Tag noch keinen Kurs, wird er beim Speichern angelegt.
  let cap = null; // { idRes, sheetFile, done: [registrations] }
  const CAP_FIELDS = [["first", "Vorname"], ["last", "Nachname"], ["birth", "Geburtsdatum", "TT.MM.JJJJ"], ["idno", "Ausweis-Nr. (freiwillig)"]];
  const CAP_MORE = [["street", "Straße und Nr."], ["zip", "PLZ"], ["city", "Ort"], ["phone", "Telefon"], ["email", "E-Mail"]];
  const capInput = ([k, l, ph]) => `<div class="field"><label for="cap-${k}">${l}</label><input id="cap-${k}" autocomplete="off"${ph ? ` placeholder="${ph}" inputmode="numeric"` : ""}${k === "email" ? ' type="email"' : k === "phone" ? ' type="tel"' : ""}></div>`;
  function capDialog() {
    let d = $("cap-dialog");
    if (d) return d;
    d = document.createElement("dialog");
    d.id = "cap-dialog"; d.className = "cap-dlg";
    d.innerHTML = `<div class="cap-head"><h3>Schüler vor Ort erfassen</h3><button class="btn btn-sm btn-ghost" type="button" id="cap-close">Fertig</button></div>
      <div class="cap-grid">
        <div class="field"><label for="cap-date">Kursdatum</label><input type="date" id="cap-date"></div>
        <div class="field"><label for="cap-loc">Ort</label><input id="cap-loc" list="loc-list" autocomplete="off"></div>
      </div>
      <div class="field hidden" id="cap-prev-box"><label for="cap-prev">An diesem Tag war kein Kurs – Schüler kommt in diesen Kurs:</label><select id="cap-prev"></select></div>
      <p class="small" id="cap-course-info"></p>
      <button class="btn btn-sm btn-outline hidden" type="button" id="cap-qr" style="margin-bottom:10px">QR-Code: Schüler tragen sich selbst ein</button>
      <div class="cap-grid hidden" id="cap-times">
        <div class="field"><label for="cap-start">Beginn</label><input id="cap-start"></div>
        <div class="field"><label for="cap-end">Ende</label><input id="cap-end"></div>
      </div>
      <button class="btn cap-read" type="button" id="cap-read">📷 Daten auslesen</button>
      <p class="small muted" style="margin:4px 0 0">Ausweis (Vorder- und Rückseite), Teilnehmerdatenblatt oder Zettel fotografieren.</p>
      <p class="small" id="cap-info" role="status"></p>
      <div class="cap-grid">${CAP_FIELDS.map(capInput).join("")}</div>
      <details class="cap-more"><summary>Adresse, Telefon, E-Mail</summary><div class="cap-grid">${CAP_MORE.map(capInput).join("")}</div></details>
      <div class="cap-grid">
        <div class="field"><label for="cap-pkg">Gebucht</label><select id="cap-pkg"><option value="kurs">Erste-Hilfe-Kurs</option><option value="komplett">Kurs + Sehtest</option></select></div>
        <label class="check-line" id="cap-here-box"><input type="checkbox" id="cap-here" checked> Ist da (als „✓ Da“ eintragen)</label>
      </div>
      <p class="form-error" id="cap-error"></p>
      <button class="btn cap-save" type="button" id="cap-save">Speichern und nächster Schüler</button>
      <div id="cap-done"></div>`;
    document.body.appendChild(d);
    timeField($("cap-start")); timeField($("cap-end"));
    $("cap-close").onclick = () => d.close();
    d.addEventListener("close", () => { if (cap && cap.done.length) loadCourses().catch(() => {}); });
    $("cap-date").addEventListener("change", capCourseInfo);
    $("cap-loc").addEventListener("input", capCourseInfo);
    $("cap-prev").addEventListener("change", capCourseInfo);
    $("cap-read").onclick = () => pickPhoto(async file => {
      const btn = $("cap-read");
      btn.disabled = true; btn.textContent = "⏳ Foto wird gelesen …";
      try { await capRead(file); }
      catch (e) { $("cap-info").innerHTML = `<strong style="color:var(--danger)">Das Foto konnte nicht gelesen werden:</strong> ${esc(e.message || String(e))}`; }
      finally { btn.disabled = false; btn.textContent = "📷 Daten auslesen"; }
    });
    $("cap-save").onclick = capSave;
    $("cap-qr").onclick = () => { const c = capCourse(); if (c) openQr(c); };
    $("cap-done").addEventListener("click", async ev => {
      const b = ev.target.closest("[data-cap-del]");
      if (!b) return;
      const r = cap.done.find(x => x.id === b.dataset.capDel);
      if (!r || !confirm(`${r.first_name} ${r.last_name} wieder löschen?`)) return;
      try { await removeRegistration(r); cap.done = cap.done.filter(x => x !== r); capRenderDone(); await loadCourses(); } catch (e) { $("cap-error").textContent = e.message; }
    });
    return d;
  }
  // Ein Foto, automatisch erkannt: Ausweis-Rückseite / Reisepass (Lesezeile), Ausweis-Vorderseite oder Datenblatt/Zettel
  async function capRead(file) {
    const info = $("cap-info"), A = window.EHFYAusweis;
    const set = (k, v) => { if (v) $("cap-" + k).value = v; };
    const put = (k, v) => { if (v && !$("cap-" + k).value.trim()) $("cap-" + k).value = v; };
    info.textContent = "Foto wird gelesen … (beim ersten Mal lädt die Texterkennung, das dauert etwas)";
    const small = await shrinkPhoto(file);
    const mrz = await A.read(file, pct => { info.textContent = `Foto wird gelesen … ${pct} %`; });
    if (mrz) {
      // Ausweis oder Pass: die Angaben aus der Lesezeile sind verlässlich und ersetzen alles andere
      cap.idRes = mrz;
      set("first", mrz.firstName); set("last", mrz.lastName); set("birth", mrz.birth && birthText(mrz.birth)); set("idno", mrz.docNumber);
      const unsure = mrz.allOk ? "" : " <strong style=\"color:var(--danger)\">Nummer oder Geburtsdatum unsicher gelesen – bitte mit dem Ausweis vergleichen.</strong>";
      if (mrz.idDoc === "reisepass") {
        info.innerHTML = `✓ <strong>Reisepass erkannt:</strong> ${esc(mrz.firstName)} ${esc(mrz.lastName)}. Im Reisepass steht keine Adresse – bitte unten eintragen.${unsure}`;
        $("cap-dialog").querySelector(".cap-more").open = true;
        return;
      }
      info.textContent = "Ausweis erkannt – Adresse wird gelesen …";
      const back = await A.readSheet(small).catch(() => ({}));
      set("street", back.street); set("zip", back.zip); set("city", back.city);
      $("cap-dialog").querySelector(".cap-more").open = true;
      info.innerHTML = `✓ <strong>Ausweis erkannt:</strong> ${esc(mrz.firstName)} ${esc(mrz.lastName)}, Ausweis-Nr. ${esc(mrz.docNumber)}. `
        + (back.zip || back.street ? "Adresse übernommen – bitte kurz prüfen." : "Die Adresse wurde nicht erkannt – bitte eintragen.")
        + " Umlaute stehen im Ausweis als AE/OE/UE." + unsure;
      return;
    }
    const res = await A.readSheet(small, pct => { info.textContent = `Foto wird gelesen … ${pct} %`; });
    if (/personalausweis|identity\s*card|carte\s*d.identit|bundesrepublik|reisepass|passport|aufenthaltstitel/i.test(res.text)) {
      // Vorderseite: Nummer steht oben rechts, der Rest kommt sicherer von der Rückseite
      const nr = res.text.toUpperCase().match(/\b[CFGHJKLMNPRTVWXYZ][CFGHJKLMNPRTVWXYZ0-9]{8}\b/);
      if (nr) set("idno", nr[0]);
      put("first", res.firstName); put("last", res.lastName); put("birth", res.birth && birthText(res.birth));
      info.innerHTML = `✓ <strong>Ausweis erkannt (Vorderseite).</strong> 👉 Bitte jetzt die <strong>Rückseite</strong> fotografieren – dort stehen die Adresse und die Lesezeile mit Name, Geburtsdatum und Ausweisnummer.`;
      return;
    }
    // Teilnehmerdatenblatt oder Zettel: Angaben vorschlagen, Foto beim Schüler speichern
    cap.sheetFile = small;
    put("first", res.firstName); put("last", res.lastName); put("birth", res.birth && birthText(res.birth));
    put("street", res.street); put("zip", res.zip); put("city", res.city); put("phone", res.phone); put("email", res.email);
    const got = ["firstName", "lastName", "birth", "street", "zip", "phone", "email"].filter(k => res[k]).length;
    if (res.street || res.zip || res.phone || res.email) $("cap-dialog").querySelector(".cap-more").open = true;
    const tips = "Tipps: nah ran, sodass Ausweis oder Zettel das Bild füllt · gerade von oben · gutes Licht, keine Spiegelung · beim Ausweis die Rückseite mit den „&lt;&lt;&lt;“-Zeilen.";
    info.innerHTML = got ? `✓ <strong>Datenblatt/Zettel:</strong> ${got} Angaben erkannt – bitte prüfen und ergänzen. Das Foto wird beim Schüler gespeichert.`
      : `<strong style="color:var(--danger)">Nicht lesbar.</strong> Bitte noch einmal fotografieren oder eintippen. ${tips}`;
  }
  // Große Handyfotos verkleinern: schneller zu lesen und kleiner gespeichert
  async function shrinkPhoto(file) {
    try {
      const img = await createImageBitmap(file);
      const k = Math.min(1, 2000 / Math.max(img.width, img.height));
      const cv = document.createElement("canvas");
      cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
      const blob = await new Promise(ok => cv.toBlob(ok, "image/jpeg", 0.85));
      return blob ? new File([blob], "datenblatt.jpg", { type: "image/jpeg" }) : file;
    } catch (e) { return file; }
  }
  const capDay = c => localDate(new Date(c.starts_at));
  function capSame() {
    const day = $("cap-date").value, loc = $("cap-loc").value.trim().toLowerCase();
    const same = courses.filter(c => capDay(c) === day && c.status !== "abgesagt");
    return same.find(c => c.location.toLowerCase() === loc) || (!loc && same[0]) || null;
  }
  // Nachtragen für einen vergangenen Tag ohne Kurs: der Schüler kommt in den Kurs davor (oder einen gewählten)
  function capCourse() {
    const c = capSame();
    if (c) return c;
    const sel = $("cap-prev");
    if (sel && !sel.closest(".hidden") && sel.value && sel.value !== "neu") return courses.find(x => x.id === sel.value) || null;
    return null;
  }
  function capCourseInfo() {
    const day = $("cap-date").value, box = $("cap-prev-box");
    const past = !capSame() && day && day < localDate(new Date());
    box.classList.toggle("hidden", !past);
    if (past) {
      const before = courses.filter(x => x.status !== "abgesagt" && capDay(x) < day).sort((a, b) => b.starts_at.localeCompare(a.starts_at)).slice(0, 30);
      const keep = $("cap-prev").dataset.day === day ? $("cap-prev").value : "";
      $("cap-prev").innerHTML = before.map(x => `<option value="${x.id}">${dayText(x.starts_at)} · ${esc(x.location)}</option>`).join("") + '<option value="neu">Neuen Kurs an diesem Tag anlegen</option>';
      $("cap-prev").dataset.day = day;
      if (keep) $("cap-prev").value = keep;
    }
    const c = capCourse();
    $("cap-times").classList.toggle("hidden", Boolean(c));
    $("cap-qr").classList.toggle("hidden", !c);
    $("cap-here-box").classList.toggle("hidden", !day || day > localDate(new Date()));
    if (c) { $("cap-course-info").innerHTML = `✓ Kurs: <strong>${dayText(c.starts_at)}, ${fmtRange(c.starts_at, c.ends_at)} · ${esc(c.location)}</strong>`; return; }
    const l = qList.find(x => x.name.toLowerCase() === $("cap-loc").value.trim().toLowerCase());
    if (l && !$("cap-start").dataset.touched) { $("cap-start").value = l.start || "10:00"; $("cap-end").value = l.end || "17:30"; }
    $("cap-course-info").textContent = "An diesem Tag gibt es hier noch keinen Kurs. Er wird beim ersten Speichern angelegt.";
  }
  function capReset() {
    cap.idRes = null; cap.sheetFile = null;
    [...CAP_FIELDS, ...CAP_MORE].forEach(([k]) => { $("cap-" + k).value = ""; });
    $("cap-dialog").querySelector(".cap-more").open = false;
    $("cap-error").textContent = "";
  }
  function capRenderDone() {
    $("cap-done").innerHTML = cap.done.length ? `<h4>Gerade erfasst (${cap.done.length})</h4>` + cap.done.slice().reverse().map(r =>
      `<div class="cap-row"><span>${kkName(r, `${esc(r.last_name)}, ${esc(r.first_name)}`)}${r.birth_date ? ` <span class="small muted">· ${birthText(r.birth_date)}</span>` : ""}</span><button class="btn btn-sm btn-ghost" type="button" data-cap-del="${r.id}" style="color:var(--danger)">Löschen</button></div>`).join("") : "";
  }
  function openCapture() {
    const d = capDialog(), today = localDate(new Date());
    cap = { idRes: null, sheetFile: null, done: [] };
    capReset();
    $("cap-date").value = today;
    // Ort ist in der Regel Siegen
    $("cap-loc").value = cfg.defaultLocation || "Siegen";
    $("cap-start").value = "10:00"; $("cap-end").value = "17:30";
    $("cap-info").textContent = ""; $("cap-done").innerHTML = "";
    capCourseInfo();
    d.showModal();
    d.scrollTop = 0;
  }
  async function capSave() {
    const err = $("cap-error"), btn = $("cap-save");
    err.textContent = "";
    const first = $("cap-first").value.trim(), last = $("cap-last").value.trim();
    if (!first || !last) { err.textContent = "Bitte Vor- und Nachname eintragen."; return; }
    const birth = EHFY.parseBirth($("cap-birth").value);
    if ($("cap-birth").value.trim() && !birth) { err.textContent = "Bitte das Geburtsdatum so eingeben: TT.MM.JJJJ."; return; }
    const day = $("cap-date").value, loc = $("cap-loc").value.trim();
    if (!day) { err.textContent = "Bitte das Kursdatum eintragen."; return; }
    btn.disabled = true;
    try {
      let c = capCourse();
      if (!c) {
        if (!loc) throw new Error("Bitte den Ort eintragen.");
        const start = $("cap-start").value || "10:00", end = $("cap-end").value;
        const l = qList.find(x => x.name.toLowerCase() === loc.toLowerCase());
        c = await db.saveCourse({
          starts_at: new Date(`${day}T${start}`).toISOString(), ends_at: end && end > start ? new Date(`${day}T${end}`).toISOString() : null,
          location: loc, address: (l && l.address) || loc, capacity: (l && l.capacity) || cfg.defaultCapacity || 12,
          note: null, status: "offen", online_booking: false
        });
        courses.push({ ...c, booked: 0 });
      }
      const idno = $("cap-idno").value.trim();
      const here = $("cap-here").checked && day <= localDate(new Date());
      const row = await db.addRegistration({
        course_id: c.id, first_name: first, last_name: last, birth_date: birth, package: $("cap-pkg").value,
        ...(here ? { status: "teilgenommen" } : {}),
        ...(idno ? { sehtest_id_no: idno, sehtest_id_doc: cap.idRes ? cap.idRes.idDoc : null } : {}),
        email: $("cap-email").value.trim() || null, phone: $("cap-phone").value.trim() || null,
        street: $("cap-street").value.trim() || null, zip: $("cap-zip").value.trim() || null, city: $("cap-city").value.trim() || null,
        message: "manuell eingetragen" // keine Anmelde-Mail
      });
      let note = "";
      if (cap.sheetFile) {
        try {
          await db.saveTemplate(protocolKey(row.id), await protocolPdf(cap.sheetFile));
          await db.updateRegistration(row.id, { protocol_added_on: localDate(new Date()) });
          row.protocol_added_on = localDate(new Date());
        } catch (e) { note = " Das Foto vom Datenblatt konnte nicht gespeichert werden (kein Internet?). Die Angaben sind gespeichert."; }
      }
      cap.done.push(row);
      capReset();
      capRenderDone();
      capCourseInfo();
      $("cap-info").textContent = `✓ ${first} ${last} gespeichert.${note} Nächster Schüler:`;
      $("cap-dialog").scrollTop = 0;
    } catch (e) { err.textContent = e.message; }
    finally { btn.disabled = false; }
  }
  $("cap-open").onclick = openCapture;
  $("qr-general").onclick = () => openQr(null);

  // ---------- Abgleich: lokal arbeiten, dann „Synchronisieren“ ----------
  const changes = n => `${n} Änderung${n === 1 ? "" : "en"}`;
  function renderSync() {
    const st = db.status();
    $("sync-dot").className = "sync-dot " + (st.online ? "on" : "off");
    const parts = [st.online ? "Online" : "Offline – du arbeitest auf diesem Gerät"];
    parts.push(st.pending ? `${changes(st.pending)} noch nicht synchronisiert` : "Alles übertragen");
    if (st.remoteHint) parts.unshift("Neue Anmeldung eingegangen – bitte synchronisieren");
    if (st.newRegs) parts.unshift(`${st.newRegs} neue Anmeldung${st.newRegs === 1 ? "" : "en"}`);
    if (st.lastSync) parts.push(`Letzter Abgleich ${new Date(st.lastSync).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`);
    if (!st.live) parts.push("Demo: nur dieses Gerät");
    $("sync-text").textContent = st.error || parts.join(" · ");
    $("sync-text").style.color = st.error ? "var(--danger)" : "";
    $("sync-btn").disabled = !st.online || st.syncing;
    $("sync-btn").textContent = st.syncing ? "Wird übertragen …" : st.pending ? `Synchronisieren (${st.pending})` : "Synchronisieren";
    if (!st.pending) askedAt = 0;
    renderReminder(st);
    if (courses.length) renderStart();
  }
  const runSync = () => { db.clearNew(); return db.sync().catch(() => {}); };

  // ---------- Herunterziehen zum Aktualisieren (Handy): ganz oben nach unten ziehen und loslassen ----------
  (function pullToRefresh() {
    const bar = document.createElement("div");
    bar.className = "ptr no-print";
    bar.innerHTML = '<span class="ptr-icon">↻</span><span class="ptr-text">Zum Aktualisieren ziehen</span>';
    document.body.appendChild(bar);
    const LIMIT = 80;
    let startY = null, dy = 0, busy = false;
    const reset = () => { startY = null; dy = 0; bar.style.transform = ""; bar.classList.remove("ready"); };
    document.addEventListener("touchstart", ev => {
      if (busy || ev.touches.length !== 1 || window.scrollY > 0 || document.querySelector("dialog[open]")
        || $("app-view").classList.contains("hidden") || ev.target.closest("canvas, input, select, textarea, .table-wrap")) return;
      startY = ev.touches[0].clientY;
    }, { passive: true });
    document.addEventListener("touchmove", ev => {
      if (startY === null) return;
      dy = ev.touches[0].clientY - startY;
      if (dy <= 0 || window.scrollY > 0) { reset(); return; }
      const pull = Math.min(dy * 0.5, LIMIT + 20);
      bar.style.transform = `translate(-50%, ${pull}px)`;
      bar.classList.toggle("ready", dy * 0.5 >= LIMIT);
      bar.querySelector(".ptr-text").textContent = dy * 0.5 >= LIMIT ? "Loslassen zum Aktualisieren" : "Zum Aktualisieren ziehen";
    }, { passive: true });
    document.addEventListener("touchend", async () => {
      if (startY === null) return;
      const go = dy * 0.5 >= LIMIT;
      if (!go) { reset(); return; }
      busy = true; startY = null;
      bar.classList.add("busy");
      bar.querySelector(".ptr-text").textContent = "Wird aktualisiert …";
      bar.style.transform = `translate(-50%, ${LIMIT * 0.6}px)`;
      try { await runSync(); await loadCourses(); refreshViews(); } catch (e) { /* Meldung zeigt die Sync-Leiste */ }
      setTimeout(() => { bar.classList.remove("busy"); busy = false; reset(); }, 400);
    });
  })();
  $("sync-btn").onclick = runSync;

  // ---------- Erinnerung ans Synchronisieren ----------
  let shownPending = 0;
  function renderReminder(st) {
    const bar = $("sync-reminder");
    // Nicht bei jeder Eingabe stören: Die Leiste erscheint nur ohne Internet. Gefragt wird beim Wechseln oder Verlassen.
    bar.classList.toggle("hidden", !st.pending || st.online || $("app-view").classList.contains("hidden"));
    document.body.classList.toggle("has-reminder", !bar.classList.contains("hidden"));
    $("sr-text").textContent = st.online ? `${changes(st.pending)} noch nicht synchronisiert` : `${changes(st.pending)} warten auf Internet`;
    $("sr-btn").disabled = !st.online || st.syncing;
    $("sr-btn").textContent = st.syncing ? "Wird übertragen …" : "Jetzt synchronisieren";
    shownPending = st.pending;
  }
  $("sr-btn").onclick = runSync;

  var askedAt = 0; // Bei so vielen offenen Änderungen wurde zuletzt gefragt
  function askToSync(onlyNew) {
    const st = db.status();
    if (onlyNew && st.pending <= askedAt) return;
    askedAt = st.pending;
    // Mit Internet wird ohnehin automatisch übertragen: nur ohne Internet nachfragen
    if (st.online && st.pending) { runSync(); return; }
    if (!st.pending || $("app-view").classList.contains("hidden") || document.querySelector("dialog[open]")) return;
    $("rm-text").textContent = `${changes(st.pending)} ${st.pending === 1 ? "ist" : "sind"} noch nicht synchronisiert. Teilnehmer und deine anderen Geräte sehen sie erst danach.`;
    $("rm-sync").disabled = !st.online;
    $("remind-dialog").showModal();
  }
  $("rm-sync").onclick = () => { $("remind-dialog").close(); runSync(); };
  $("rm-later").onclick = () => $("remind-dialog").close();
  // Nach der Sync-Frage gleich nach offenen Sehtest-Bescheinigungen fragen
  $("remind-dialog").addEventListener("close", () => setTimeout(() => askCertsOnce(), 300));

  async function swRegistration() {
    return "serviceWorker" in navigator ? navigator.serviceWorker.getRegistration().catch(() => null) : null;
  }
  // Beim Schließen des Fensters fragt der Browser nach
  window.addEventListener("beforeunload", ev => {
    if (db.status().pending) { ev.preventDefault(); ev.returnValue = ""; }
  });
  // Beim Minimieren: Mitteilung, sofern erlaubt. Bei der Rückkehr fragt die Verwaltung nach.
  let leftPending = false;
  document.addEventListener("visibilitychange", async () => {
    const reg = await swRegistration();
    if (document.visibilityState === "hidden") {
      const n = db.status().pending;
      leftPending = Boolean(n);
      if (n && reg && "Notification" in window && Notification.permission === "granted") {
        reg.showNotification("Bitte synchronisieren", { body: `${changes(n)} noch nicht synchronisiert.`, icon: "assets/icon-192.png", tag: "ehfy-sync-erinnerung" }).catch(() => {});
      }
      return;
    }
    if (reg && reg.getNotifications) (await reg.getNotifications({ tag: "ehfy-sync-erinnerung" }).catch(() => [])).forEach(x => x.close());
    if (leftPending) { leftPending = false; askToSync(); }
  });

  let lastView = "";
  window.addEventListener("ehfy-sync", () => {
    renderSync();
    // Listen auffrischen, aber nur wenn sich etwas geändert hat und kein Fenster offen ist
    if (document.querySelector("dialog[open]")) return;
    const view = JSON.stringify([db.status().lastSync, db.status().pending, db.status().newRegs]);
    if (view === lastView) return;
    lastView = view;
    if (!$("start-view").classList.contains("hidden") || !$("courses-view").classList.contains("hidden") || !$("attendance-view").classList.contains("hidden") || !$("fee-view").classList.contains("hidden")) loadCourses();
    if (!$("participants-view").classList.contains("hidden") && current) loadRegs();
    if (!$("invoices-view").classList.contains("hidden")) loadInvoices();
    if (!$("students-view").classList.contains("hidden")) loadStudents();
    if (!$("sehtest-view").classList.contains("hidden")) loadSehtests();
  });

  // ---------- Bereiche: Termine, Rechnungen, Vorlagen ----------
  let navRestoring = false;
  $("main-tabs").addEventListener("click", ev => {
    const b = ev.target.closest("button[data-view]");
    if (!b) return;
    // Für den Zurück-Knopf merken, woher du kommst
    const was = $("main-tabs").querySelector("button.active");
    // Beim Wechsel in einen anderen Bereich einmal fragen, ob synchronisiert werden soll
    if (was && was !== b) askToSync(true);
    if (was && was !== b && !navRestoring) window.EHFYNav.push(() => { navRestoring = true; was.click(); navRestoring = false; });
    $("main-tabs").querySelectorAll("button[data-view]").forEach(x => x.classList.toggle("active", x === b));
    document.querySelectorAll("[data-section]").forEach(el => el.classList.add("hidden"));
    $("nav-more").classList.toggle("hidden", !b.closest("#nav-more"));
    $("nav-more-btn").setAttribute("aria-expanded", String(!$("nav-more").classList.contains("hidden")));
    $("nav-more-btn").classList.toggle("active", Boolean(b.closest("#nav-more")));
    if (b.dataset.view === "start") { $("start-view").classList.remove("hidden"); loadCourses(); }
    if (b.dataset.view === "termine") { $("courses-view").classList.remove("hidden"); loadCourses(); }
    // Kurstag öffnet die Anwesenheit, „Bezahlung“ dieselbe Seite direkt bei Bezahlung
    if (b.dataset.view === "anwesenheit" || b.dataset.view === "bezahlung") {
      attTab = b.dataset.view === "bezahlung" ? "bezahlung" : (wantTab || "anwesenheit");
      wantTab = null;
      try { localStorage.setItem("ehfy-att-tab", attTab); } catch (e) { /* egal */ }
      $("attendance-view").classList.remove("hidden"); loadCourses();
    }
    if (b.dataset.view === "schueler") { $("students-view").classList.remove("hidden"); loadStudents(); }
    if (b.dataset.view === "sehtests") { $("sehtest-view").classList.remove("hidden"); loadSehtests(); }
    if (b.dataset.view === "gebuehren") { $("fee-view").classList.remove("hidden"); loadCourses(); }
    if (b.dataset.view === "schreiben") { $("mail-view").classList.remove("hidden"); loadMailView(); }
    if (b.dataset.view === "zahlungen") { $("pay-view").classList.remove("hidden"); loadPayments().catch(e => { $("pay-error").textContent = e.message; }); }
    if (b.dataset.view === "finanzen") { $("finance-view").classList.remove("hidden"); window.EHFYFinance.render(); }
    if (b.dataset.view === "rechnungen") { $("invoices-view").classList.remove("hidden"); loadInvoices(); }
    if (b.dataset.view === "vorlagen") { $("templates-view").classList.remove("hidden"); renderTemplates(); renderBank(); renderPush(); applyPrices().then(renderPrices); }
  });

  $("nav-more-btn").onclick = () => {
    const open = $("nav-more").classList.toggle("hidden");
    $("nav-more-btn").setAttribute("aria-expanded", String(!open));
  };

  // ---------- Start: heute, zu erledigen, nächste Kurse ----------
  let uncheckedCount = 0, feeTotal = 0;
  let wantTab = null; // Startseite → Kurstag direkt auf einer bestimmten Seite (Sehtest, Bezahlung …)
  const goView = v => document.querySelector(`#main-tabs [data-view="${v}"]`).click();
  function goCourse(id) {
    const c = courses.find(x => x.id === id);
    if (!c) return;
    goView("termine");
    openParticipants(c);
  }
  // ---------- Gesendete Schreiben: alles, was per E-Mail rausging, im System nachlesen ----------
  const mailCard = m => `<details class="mail-card"><summary><span class="mail-when">${new Date(m.created_at).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
      <strong>${esc(m.kind || "E-Mail")}</strong>${m.invoice_number ? ` · Nr. ${esc(m.invoice_number)}` : ""} · ${esc(m.person || "")} <span class="small muted">an ${esc(m.to_addr || "")}</span></summary>
      <p class="small" style="margin:8px 0 4px"><strong>Betreff:</strong> ${esc(m.subject || "")}</p>
      <pre class="mail-body">${esc(m.body || "")}</pre>${m.attachment ? `<p class="small muted">Anhang: ${esc(m.attachment)}</p>` : ""}</details>`;
  async function showMails(registrationId, who, invoiceId) {
    let list = await db.listMailLog(registrationId);
    if (invoiceId) list = list.filter(m => m.invoice_id === invoiceId);
    let d = $("mail-dialog");
    if (!d) {
      d = document.createElement("dialog"); d.id = "mail-dialog"; d.className = "qr-dlg";
      d.innerHTML = '<h3 style="margin:0 0 8px" id="ml-title"></h3><div id="ml-list"></div><div class="btn-row" style="margin-top:10px"><button class="btn btn-ghost" type="button" id="ml-close">Schließen</button></div>';
      document.body.appendChild(d); $("ml-close").onclick = () => d.close();
    }
    $("ml-title").textContent = `Gesendete Schreiben · ${who}`;
    $("ml-list").innerHTML = list.length ? list.map(mailCard).join("").replace("<details ", "<details open ") : '<p class="muted small">Noch nichts protokolliert. (Schreiben werden ab jetzt festgehalten.)</p>';
    d.showModal();
  }
  async function loadMailView() {
    $("mail-error").textContent = "";
    try {
      const list = await db.listMailLog(null);
      const words = $("mail-filter").value.toLowerCase().split(/\s+/).filter(Boolean);
      const shown = list.filter(m => words.every(w => [m.kind, m.person, m.to_addr, m.subject, m.invoice_number].join(" ").toLowerCase().includes(w)));
      $("mail-list").innerHTML = shown.length ? shown.map(mailCard).join("") : '<p class="muted">Noch keine Schreiben.</p>';
    } catch (e) { $("mail-error").textContent = e.message.includes("mail_log") ? "Bitte einmal das SQL „update-schreiben.sql“ in Supabase ausführen." : e.message; }
  }
  $("mail-filter").addEventListener("input", () => loadMailView());
  // Verschickten Text einer Rechnung/Quittung ansehen (Schülerkarte, Liste „Per E-Mail verschickt“)
  document.addEventListener("click", ev => {
    const b = ev.target.closest("[data-show-mail]");
    if (!b) return;
    ev.preventDefault(); ev.stopPropagation();
    showMails(b.dataset.reg || null, b.dataset.who || "", b.dataset.showMail).catch(e => alert(e.message));
  }, true);

  // ---------- Notizen (Start): freier Text, automatisch gespeichert in den Einstellungen ----------
  let notesTimer = null, notesLoaded = false;
  async function loadNotes() {
    if (notesLoaded && document.activeElement === $("notes-text")) return;
    const n = (await db.getSettings().catch(() => ({}))).notes || "";
    if (document.activeElement !== $("notes-text")) $("notes-text").value = n;
    $("notes-info").textContent = n.trim() ? `– ${n.trim().split("\n")[0].slice(0, 50)}${n.trim().length > 50 ? " …" : ""}` : "";
    if (!notesLoaded && n.trim()) $("notes-box").open = true;
    notesLoaded = true;
  }
  $("notes-text").addEventListener("input", () => {
    clearTimeout(notesTimer);
    $("notes-info").textContent = "– wird gespeichert …";
    notesTimer = setTimeout(async () => {
      try {
        await db.saveSettings({ ...(await db.getSettings().catch(() => ({}))), notes: $("notes-text").value });
        $("notes-info").textContent = "– gespeichert ✓";
      } catch (e) { $("notes-info").textContent = "– nicht gespeichert: " + e.message; }
    }, 800);
  });
  function renderStart() {
    loadNotes().catch(() => {});
    if (!$("start-today")) return;
    const today = localDate(new Date()), day = c => localDate(new Date(c.starts_at));
    $("start-date").textContent = new Date().toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    const todays = courses.filter(c => day(c) === today);
    const upcoming = courses.filter(c => day(c) > today && c.status !== "abgesagt").sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const people = c => attRegs.filter(r => r.course_id === c.id && r.status !== "storniert");
    // Am Kurstag: große Zahlen, jede führt direkt zur passenden Seite im Kurstag. Erfassen und QR-Code stehen im Kurs.
    const live = todays.filter(c => c.status !== "abgesagt");
    $("start-view").querySelector(".start-capture").classList.toggle("hidden", live.length > 0);
    $("start-today").innerHTML = `<h2>Heute</h2>` + (todays.length ? todays.map(c => {
      const list = people(c), here = list.filter(r => r.status === "teilgenommen");
      if (c.status === "abgesagt") return `<p class="start-big">${esc(c.location)} · ${fmtRange(c.starts_at, c.ends_at)} · ABGESAGT</p>`;
      const unchecked = list.filter(r => r.status === "angemeldet").length;
      const st = here.filter(r => isST(r) && !r.sehtest_void_at);
      const stOpen = st.filter(r => r.sehtest_passed == null).length, certOpen = st.filter(r => r.sehtest_passed === true && r.sehtest_nr && !r.sehtest_issued_at).length;
      const unpaid = here.filter(r => !isPaid(r) && billState(r) !== "verzichtet").length;
      const tile = (n, label, tab, bad) => `<button class="day-tile ${bad && n ? "bad" : n ? "" : "ok"}" type="button" data-day-tab="${tab}" data-day-course="${c.id}"><b>${n}</b><span>${label}</span></button>`;
      return `<p class="start-big">${esc(c.location)} · ${fmtRange(c.starts_at, c.ends_at)}</p>
        <div class="day-tiles">
          ${tile(`${here.length}/${list.length}`, unchecked ? `da · ${unchecked} nicht abgehakt` : "da", "anwesenheit", unchecked > 0)}
          ${tile(stOpen, `Sehtests offen (von ${st.length})`, "sehtest", true)}
          ${tile(certOpen, "Sehtest-Bescheinigungen schreiben", "sehtest", true)}
          ${tile(unpaid, "nicht bezahlt", "bezahlung", true)}
        </div>
        <div class="btn-row" style="margin-top:10px"><button class="btn" type="button" data-day-tab="anwesenheit" data-day-course="${c.id}">Kurstag öffnen</button>
          <button class="btn btn-ghost" type="button" data-cap-open>📷 Schüler erfassen</button><button class="btn btn-ghost" type="button" data-qr-general>▦ QR-Code (immer gültig)</button></div>`;
    }).join("") : `<p class="start-big">Heute ist kein Kurs.</p>${upcoming[0] ? `<p class="small muted">Nächster Kurs: ${dayText(upcoming[0].starts_at)} in ${esc(upcoming[0].location)}</p>` : ""}`);
    const st = db.status(), unwritten = attRegs.filter(needsCert).length, ehOpen = attRegs.filter(needsEh).length;
    const todo = [
      [unwritten, unwritten === 1 ? "Sehtest-Bescheinigung noch nicht geschrieben" : "Sehtest-Bescheinigungen noch nicht geschrieben", 'data-go="sehtests"'],
      [ehOpen, ehOpen === 1 ? "Erste-Hilfe-Bescheinigung noch nicht geschrieben" : "Erste-Hilfe-Bescheinigungen noch nicht geschrieben", "data-eh-open"],
      [uncheckedCount, uncheckedCount === 1 ? "Schüler noch nicht abgehakt" : "Schüler noch nicht abgehakt", 'data-unchecked'],
      [feeTotal, feeTotal === 1 ? "Ausfallgebühr offen" : "Ausfallgebühren offen", 'data-go="gebuehren"'],
      [st.pending, st.pending === 1 ? "Änderung nicht synchronisiert" : "Änderungen nicht synchronisiert", "data-sync"]
    ].filter(x => x[0]);
    $("start-todo").innerHTML = `<h2>Zu erledigen</h2>` + (todo.length
      ? todo.map(([n, text, attr]) => `<button class="todo-item" type="button" ${attr}><b>${n}</b><span>${text}</span><span aria-hidden="true">›</span></button>`).join("")
      : '<p class="start-big">✓ Alles erledigt</p>');
    $("start-next").innerHTML = (upcoming.length ? upcoming.slice(0, 5).map(c => `<button class="next-row" type="button" data-open="${c.id}">
        <strong>${dayText(c.starts_at)}</strong><span>${esc(c.location)} · ${fmtRange(c.starts_at, c.ends_at)}</span><span class="next-cap">${c.booked} / ${c.capacity}</span></button>`).join("")
      : '<p class="muted">Keine kommenden Kurse.</p>') + '<button class="btn btn-ghost" type="button" data-go="termine" style="margin-top:8px">Alle Termine und neuen Termin freigeben</button>';
  }
  $("start-view").addEventListener("click", ev => {
    const go = ev.target.closest("[data-go]"), open = ev.target.closest("[data-open]");
    if (go) return goView(go.dataset.go);
    const qr = ev.target.closest("[data-qr]");
    if (qr) return openQr(courses.find(c => c.id === qr.dataset.qr));
    // Große Zahlen am Kurstag: direkt zur passenden Seite im Kurstag, Kurs aufgeklappt
    const dt = ev.target.closest("[data-day-tab]");
    if (dt) {
      wantTab = dt.dataset.dayTab;
      attOpen.add(dt.dataset.dayCourse);
      return goView("anwesenheit");
    }
    if (ev.target.closest("[data-cap-open]")) return $("cap-open").click();
    if (ev.target.closest("[data-qr-general]")) return $("qr-general").click();
    if (open) return goCourse(open.dataset.open);
    if (ev.target.closest("[data-sync]")) return runSync();
    if (ev.target.closest("[data-eh-open]")) return askCertificates();
    if (ev.target.closest("[data-unchecked]")) {
      const d = $("att-unchecked").querySelector("details");
      if (d) { d.open = true; d.scrollIntoView({ behavior: "smooth", block: "start" }); }
    }
  });
  $("start-search").addEventListener("keydown", ev => { if (ev.key === "Enter") ev.preventDefault(); });
  $("start-search").addEventListener("input", () => {
    const v = $("start-search").value;
    if (!v.trim()) return;
    $("start-search").value = "";
    goView("schueler");
    $("sc-search").value = v;
    $("sc-search").focus();
    $("sc-search").dispatchEvent(new Event("input"));
  });

  // ---------- Sehtest abhaken: gemacht, Ergebnis, Verlauf, Sehhilfe, Ausweis, Protokoll ----------
  const ID_DOCS = [["personalausweis", "Personalausweis"], ["reisepass", "Reisepass"], ["aufenthaltstitel", "Aufenthaltstitel"], ["sonstiges", "Sonstiges (z. B. Duldung)"]];
  const aidKind = r => r.sehtest_aid_kind || (r.sehtest_aid === false ? "ohne" : null);
  async function handleSehtest(btn, r, c) {
    const today = () => (c ? dayOf(c.starts_at) : localDate(new Date()));
    const group = btn.dataset.st, raw = btn.dataset.val;
    if (group === "done") {
      const done = Boolean(sehtestDay(r, c));
      // Eine schon vergebene Protokoll-Nummer bleibt erhalten
      return db.updateRegistration(r.id, done
        ? { sehtest_on: null, sehtest_none: true, sehtest_passed: null, sehtest_aid: null, sehtest_aid_kind: null, sehtest_flow: null, sehtest_id_doc: null }
        : { sehtest_on: today(), sehtest_none: false });
    }
    const field = { passed: "sehtest_passed", flow: "sehtest_flow", aid: "sehtest_aid_kind", iddoc: "sehtest_id_doc" }[group];
    const value = group === "passed" ? raw === "true" : raw;
    const cur = group === "aid" ? aidKind(r) : r[field];
    const patch = { [field]: cur === value ? null : value };
    if (group === "aid") patch.sehtest_aid = patch.sehtest_aid_kind ? patch.sehtest_aid_kind !== "ohne" : null;
    // Wer Angaben zum Sehtest hat, hat ihn auch gemacht
    if (patch[field] !== null && !sehtestDay(r, c)) { patch.sehtest_on = today(); patch.sehtest_none = false; }
    // Die fortlaufende Nummer vergibt die Datenbank beim ersten Ergebnis, deshalb mit Internet sofort online
    if (group === "passed" && patch.sehtest_passed !== null && !r.sehtest_nr) return db.updateRegistrationNow(r.id, patch);
    return db.updateRegistration(r.id, patch);
  }
  // Nächste Protokoll-Nummer, nur als Vorschau. Die endgültige vergibt die Datenbank beim Ergebnis.
  async function draftNr() {
    // Eingestellte Startnummer (aus der Datenbank), sonst wie bisher S26-…
    try { const next = await db.getNextSehtestNr(); if (next) return next; } catch (e) { /* offline: Schätzung unten */ }
    const yy = String(new Date().getFullYear()).slice(2);
    const used = (await db.listAllRegistrations()).map(x => (String(x.sehtest_nr || "").match(new RegExp(`^S${yy}-(\\d+)$`)) || [])[1]).filter(Boolean).map(Number);
    return `S${yy}-${String((used.length ? Math.max(...used) : 0) + 1).padStart(3, "0")}`;
  }
  // Angefangene, aber noch nicht bestätigte Sehtests (außer diesem). Solange es solche gibt, zeigt kein Protokoll
  // eine vorläufige Nummer – sonst stünde dieselbe Nummer auf zwei Protokollen.
  async function openDrafts(exceptId) {
    return (await db.listAllRegistrations()).filter(x => x.id !== exceptId && !x.sehtest_nr && x.sehtest_passed == null
      && !x.sehtest_void_at && x.status !== "storniert" && stStarted(x)).sort(byName);
  }
  const draftList = list => list.map(x => `• ${x.first_name} ${x.last_name}`).join("\n");
  async function safeDraftNr(exceptId) { return (await openDrafts(exceptId)).length ? "" : draftNr(); }
  const nrTaken = async (nr, id) => (await db.listAllRegistrations()).some(x => x.id !== id && x.sehtest_nr === nr);
  const nrError = (e, nr) => (/duplicate|unique/i.test(e.message || "") ? new Error(`Die Protokoll-Nummer ${nr} ist schon vergeben.`) : e);
  // Sehtest wiederholen: neuer Eintrag „nur Sehtest“ mit denselben Personendaten.
  // Er bekommt beim Ergebnis die nächste Nummer, das alte Protokoll mit seiner Nummer bleibt erhalten.
  async function againSehtest(r, done) {
    if (!confirm(`Neuen Sehtest für ${r.first_name} ${r.last_name} anlegen?\n\nEr bekommt beim Ergebnis die nächste fortlaufende Nummer. Das bisherige Protokoll${r.sehtest_nr ? ` (Nr. ${r.sehtest_nr})` : ""} bleibt erhalten.`)) return;
    const row = await db.addRegistration({
      course_id: null, first_name: r.first_name, last_name: r.last_name, birth_date: r.birth_date || null,
      phone: r.phone || null, email: r.email || null, street: r.street || null, zip: r.zip || null, city: r.city || null,
      package: "kurs", sehtest_only: true, sehtest_on: localDate(new Date()), sehtest_none: false,
      sehtest_id_doc: r.sehtest_id_doc || null, sehtest_id_no: r.sehtest_id_no || null,
      message: "manuell eingetragen" // keine Anmelde-Mail
    });
    if (done) await done();
    await openSehtest(row, null, done);
  }
  // Nummer ändern: Nur diese eine Nummer ändert sich, bestätigte Nummern anderer Sehtests bleiben.
  // Ist die gewünschte Nummer belegt, warnen und anbieten, den anderen Eintrag als Ausschuss zu markieren.
  async function changeNr(r, nrIn) {
    if (r.sehtest_issued_at && !confirm(`Achtung: Für Nr. ${r.sehtest_nr} (${r.first_name} ${r.last_name}) ist die Sehtest-Bescheinigung schon geschrieben. Die Nummer steht auf der Bescheinigung und sollte nicht mehr geändert werden.\n\nTrotzdem ändern?`)) return false;
    const nr = nrIn || (prompt("Neue Protokoll-Nummer:", r.sehtest_nr || "") || "").trim();
    if (!nr || nr === r.sehtest_nr) return false;
    try { await db.setSehtestNr(r.id, nr, false); }
    catch (e) {
      const m = String(e.message || "").match(/BELEGT\|([^|]*)\|(\w+)/);
      if (!m) throw e;
      const ok = confirm(`Achtung: Die Nummer ${nr} ist schon belegt – ${m[1]} (Bescheinigung ${m[2] === "ja" ? "schon geschrieben" : "noch nicht geschrieben"}).\n\n`
        + `Soll der Sehtest von ${m[1]} als AUSSCHUSS markiert werden (Schüler wollte doch keinen / Bescheinigung verschrieben)? Dann ist die Nummer frei und wird hier vergeben.`);
      if (!ok) return false;
      await db.setSehtestNr(r.id, nr, true);
    }
    if (r.sehtest_issued_at) await db.updateRegistration(r.id, { sehtest_issued_at: null });
    return true;
  }
  // Als Ausschuss markieren: Nummer wird frei, der Eintrag bleibt zur Nachvollziehbarkeit
  async function voidAsk(r) {
    const reason = prompt(`Sehtest von ${r.first_name} ${r.last_name}${r.sehtest_nr ? ` (Nr. ${r.sehtest_nr})` : ""} als AUSSCHUSS markieren?\n\nDie Nummer wird dann frei. Grund (freiwillig), z. B. „Schüler wollte keinen“ oder „Bescheinigung verschrieben“:`, "");
    if (reason === null) return false;
    await db.voidSehtest(r.id, reason.trim());
    return true;
  }
  // „Bescheinigung geschrieben“: auf Anhieb erkennbar, ob die Bescheinigung schon geschrieben ist
  const issuedOk = r => Boolean(r.sehtest_issued_at);
  const issuedTag = r => r.sehtest_void_at ? ` <span class="st-void">Ausschuss${r.sehtest_void_nr ? ` (Nr. ${esc(r.sehtest_void_nr)})` : ""}${r.sehtest_void_reason ? ` · ${esc(r.sehtest_void_reason)}` : ""}</span>`
    : !r.sehtest_nr ? "" : r.sehtest_passed === false ? ' <span class="small muted">· keine Bescheinigung nötig</span>' : r.sehtest_issued_at ? ' <span class="st-fix">✓ Bescheinigung geschrieben</span>' : ' <span class="st-reissue">✗ Bescheinigung noch nicht geschrieben</span>';
  const issuedBtn = r => r.sehtest_nr && !r.sehtest_void_at ? (r.sehtest_passed === false ? "" : `<button class="btn btn-sm btn-ghost att-btn ${issuedOk(r) ? "on-yes" : ""}" type="button" data-st-issued aria-pressed="${issuedOk(r)}">${issuedOk(r) ? "✓ Bescheinigung geschrieben" : "📄 Sehtest-Bescheinigung schreiben ›"}</button>`)
    + '<button class="btn btn-sm btn-ghost" type="button" data-st-void style="color:var(--danger)">Ausschuss</button>' : "";
  async function toggleIssued(r) {
    if (r.sehtest_issued_at) {
      if (!confirm(`Haken „Bescheinigung geschrieben“ bei Nr. ${r.sehtest_nr} entfernen?`)) return;
      return db.updateRegistration(r.id, { sehtest_issued_at: null });
    }
    // Nicht direkt abhaken: erst das Fenster mit allen Angaben und der großen Nummer, dort schreiben und bestätigen
    return certSheet(r, null);
  }
  // ---------- Erste-Hilfe-Bescheinigung geschrieben? Wie beim Sehtest: nachfragen und sichtbar abhaken ----------
  const ehCourse = r => attById[r.course_id] || courses.find(x => x.id === r.course_id);
  const ehDue = r => r.status === "teilgenommen" && !r.sehtest_only && !r.eh_cert_at;
  // Erinnerung erst, wenn der Kurs vorbei ist – und nur für Kurse der letzten 30 Tage (alte Kurse nie)
  const needsEh = r => ehDue(r) && (() => { const c = ehCourse(r), end = c && new Date(c.ends_at || c.starts_at); return !!c && end <= new Date() && Date.now() - end < 30 * 864e5; })();
  // Klick neben das Fenster (auf den abgedunkelten Hintergrund) schließt es
  const closeOutside = (d, close) => d.addEventListener("click", ev => {
    if (ev.target !== d) return;
    const b = d.getBoundingClientRect();
    if (ev.clientX < b.left || ev.clientX > b.right || ev.clientY < b.top || ev.clientY > b.bottom) close();
  });
  const ehBtn = r => r.status !== "teilgenommen" || r.sehtest_only ? "" : `<button class="chip-btn ${r.eh_cert_at ? "on" : ""}" type="button" data-eh-cert aria-pressed="${!!r.eh_cert_at}">📄 ${r.eh_cert_at ? "EH-Bescheinigung geschrieben ✓" : "EH-Bescheinigung noch nicht geschrieben ›"}</button>`;
  async function toggleEh(r) {
    if (r.eh_cert_at) {
      if (!confirm(`Haken „Erste-Hilfe-Bescheinigung geschrieben“ bei ${r.first_name} ${r.last_name} entfernen?`)) return;
      return db.updateRegistration(r.id, { eh_cert_at: null });
    }
    return ehAsk([r], true);
  }
  // Nach dem Drucken/Senden oder per Knopf: „Ja, geschrieben“ hakt ab
  function ehAsk(people, withPrint) {
    const list = people.filter(ehDue);
    if (!list.length) return Promise.resolve();
    return new Promise(resolve => {
      const d = document.createElement("dialog");
      d.className = "qr-dlg";
      d.innerHTML = `<h3 style="margin:0 0 6px">Erste-Hilfe-Bescheinigung geschrieben?</h3>
        <p style="margin:0 0 10px">${list.map(r => `<strong>${esc(r.last_name)}, ${esc(r.first_name)}</strong>`).join("<br>")}</p>
        <p class="form-error" id="eh-error" role="alert"></p>
        <div class="btn-row" style="flex-wrap:wrap"><button class="btn" type="button" data-eh-yes>✓ Ja, ${list.length > 1 ? `alle ${list.length} ` : ""}geschrieben</button>
          ${withPrint ? '<button class="btn btn-ghost" type="button" data-eh-print>🖨 Erst drucken</button>' : ""}
          <button class="btn btn-ghost" type="button" data-eh-no>Noch nicht</button></div>`;
      document.body.appendChild(d);
      const close = () => { d.close(); d.remove(); refreshViews(); resolve(); };
      d.addEventListener("click", async ev => {
        if (ev.target.closest("[data-eh-no]")) return close();
        if (ev.target.closest("[data-eh-print]")) return runDoc("bescheinigung", list, ehCourse(list[0]), msg => { $("eh-error").textContent = msg; }, true);
        if (ev.target.closest("[data-eh-yes]")) {
          try { const at = new Date().toISOString(); for (const r of list) await db.updateRegistration(r.id, { eh_cert_at: at }); close(); }
          catch (e) { $("eh-error").textContent = e.message; }
        }
      });
      d.oncancel = e => { e.preventDefault(); close(); };
      closeOutside(d, close);
      d.showModal();
    });
  }
  // ---------- Nachfragen: Sehtest-Bescheinigung schon geschrieben? (bis „Ja“ kommt) ----------
  // Nur bestandene Sehtests bekommen eine Bescheinigung – bei „nicht bestanden“ nicht nachfragen
  function needsCert(r) { return r.sehtest_passed === true && Boolean(r.sehtest_nr) && !r.sehtest_issued_at && !r.sehtest_void_at; }
  const openCerts = async () => (await db.listAllRegistrations()).filter(needsCert);
  function certDialog() {
    let d = $("cert-dialog");
    if (d) return d;
    d = document.createElement("dialog");
    d.id = "cert-dialog"; d.className = "qr-dlg";
    d.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><h3 style="margin:0 0 6px">Bescheinigungen schon geschrieben?</h3>
      <button class="btn btn-sm btn-ghost" type="button" id="cert-x" aria-label="Schließen">✕ Schließen</button></div>
      <div id="cert-list"></div>
      <div class="btn-row" style="margin-top:12px"><button class="btn btn-ghost" type="button" id="cert-later">Nein, noch nicht</button></div>`;
    document.body.appendChild(d);
    $("cert-later").onclick = () => d.close();
    $("cert-x").onclick = () => d.close();
    closeOutside(d, () => d.close());
    $("cert-list").addEventListener("click", async ev => {
      const eh = ev.target.closest("[data-eh-ok]"), ehp = ev.target.closest("[data-eh-pr]");
      if (eh || ehp) {
        const id = (eh || ehp).dataset.ehOk || (eh || ehp).dataset.ehPr;
        const r = (await db.listAllRegistrations()).find(x => x.id === id);
        if (!r) return;
        if (ehp) return runDoc("bescheinigung", [r], ehCourse(r), msg => { ehp.textContent = msg; }, true);
        await db.updateRegistration(r.id, { eh_cert_at: new Date().toISOString() });
        eh.closest(".cert-row").remove();
        if (!$("cert-list").querySelector(".cert-row")) d.close();
        return;
      }
      const b = ev.target.closest("[data-cert]");
      if (!b) return;
      const r = (await openCerts()).find(x => x.id === b.dataset.cert);
      d.close();
      if (r) certSheet(r, null);
    });
    d.addEventListener("close", refreshViews);
    return d;
  }
  // Erinnerung nur einmal je App-Start; danach steht es still unter „Zu erledigen“ auf der Startseite
  let certsAsked = false;
  async function askCertsOnce() {
    if (certsAsked) return;
    if ($("app-view").classList.contains("hidden") || document.querySelector("dialog[open]")) return;
    certsAsked = true;
    return askCertificates();
  }
  async function askCertificates(onlyIds) {
    if ($("app-view").classList.contains("hidden") || document.querySelector("dialog[open]")) return;
    const all = await db.listAllRegistrations().catch(() => []);
    let list = all.filter(needsCert);
    if (onlyIds) list = list.filter(r => onlyIds.includes(r.id));
    const ehList = onlyIds ? [] : all.filter(needsEh);
    if (!list.length && !ehList.length) return;
    const d = certDialog();
    $("cert-list").innerHTML = (list.length ? '<p class="small muted" style="margin:6px 0 2px">Sehtest-Bescheinigung</p>' : "") + list.map(r => `<div class="cert-row"><span><strong>Nr. ${esc(r.sehtest_nr)}</strong> · ${kkName(r, `${esc(r.last_name)}, ${esc(r.first_name)}`)}${r.sehtest_on ? ` <span class="small muted">· ${birthText(r.sehtest_on)}</span>` : ""}</span>
      <button class="btn btn-sm" type="button" data-cert="${r.id}">Jetzt schreiben ›</button></div>`).join("")
      + (ehList.length ? '<p class="small muted" style="margin:10px 0 2px">Erste-Hilfe-Bescheinigung</p>' : "") + ehList.map(r => { const c = ehCourse(r); return `<div class="cert-row"><span><strong>${kkName(r, `${esc(r.last_name)}, ${esc(r.first_name)}`)}</strong>${c ? ` <span class="small muted">· Kurs ${shortDay(c.starts_at)}</span>` : ""}</span>
      <span class="att-btns"><button class="btn btn-sm btn-ghost" type="button" data-eh-pr="${r.id}">🖨</button><button class="btn btn-sm" type="button" data-eh-ok="${r.id}">✓ Ist geschrieben</button></span></div>`; }).join("");
    d.showModal();
  }
  // Name, der die Karteikarte öffnet
  // Beleg mit Schüler: Name öffnet dessen Karteikarte
  function invWho(i) { return i.registration_id ? kkName({ id: i.registration_id }, esc(billName(i))) : esc(billName(i)); }
  function kkName(r, text) { return `<span class="kk-name" data-card="${r.id}" role="button" tabindex="0" title="Karteikarte öffnen">${text}</span>`; }
  function refreshViews() {
    if (!$("pay-view").classList.contains("hidden")) loadPayments().catch(() => {});
    if (!$("sehtest-view").classList.contains("hidden")) loadSehtests();
    if (!$("students-view").classList.contains("hidden")) loadStudents();
    if (!$("start-view").classList.contains("hidden") || !$("attendance-view").classList.contains("hidden")) loadCourses();
  }

  // Sehtest-Protokoll als PDF-Bytes, mit allem, was schon eingetragen ist
  async function protocolBytes(r, c) {
    await ensurePdf();
    return EHFYDocs.sehtestProtocols([await protocolItem(r, c)], await issuer(), loadFont);
  }
  // Alle Sehtest-Protokolle eines Kurses in einer PDF
  async function protocolsBytes(list, c) {
    await ensurePdf();
    const items = [];
    for (const r of list) items.push(await protocolItem(r, c));
    return EHFYDocs.sehtestProtocols(items, await issuer(), loadFont);
  }
  async function protocolItem(r, c) {
    const day = sehtestDay(r, c) || (c ? dayOf(c.starts_at) : "");
    return {
      first_name: r.first_name, last_name: r.last_name, birth_date: r.birth_date, nr: r.sehtest_nr,
      nrDraft: r.sehtest_nr ? "" : await safeDraftNr(r.id), marks: r.sehtest_marks,
      date: day ? `${day}T12:00:00` : null, passed: r.sehtest_passed, flow: r.sehtest_flow, aid: aidKind(r), idDoc: r.sehtest_id_doc, idNo: r.sehtest_id_no,
      examiner: r.sehtest_examiner || (r.sehtest_passed != null ? (await issuer(), examiners()[0]) : ""),
      signature: r.sehtest_passed != null || r.sehtest_signed_at ? await signatureBytes() : null
    };
  }
  async function sehtestPdf(r, c, showError) {
    showError("");
    const win = openTab();
    try {
      const bytes = await protocolBytes(r, c);
      showPdf(bytes, `Sehtest-Protokoll${r.sehtest_nr ? "_" + r.sehtest_nr : ""}_${r.last_name}_${r.first_name}.pdf`, win);
    } catch (e) { if (win) win.close(); showError(e.message); }
  }

  // ---------- Sehtest am Computer: Ringe ankreuzen, Ergebnis wird berechnet ----------
  const S = window.EHFYSehtest;
  const RESULT_TEXT = {
    bestanden: "Sehtest bestanden", nicht: "Sehtest nicht bestanden",
    offen: "Noch nicht fertig"
  };
  const STATE_TEXT = { bestanden: "bestanden", nicht: "nicht bestanden", offen: "läuft", leer: "offen" };
  // ---------- Ausweis fotografieren: nur Vorname, Nachname, Geburtsdatum, Ausweisnummer ----------
  // Die Erkennung läuft auf dem Gerät; das Foto wird weder hochgeladen noch gespeichert.
  const norm = t => String(t || "").toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]/g, "");
  // Kamera öffnen und das Foto zurückgeben. Das Feld hängt sichtbar-unsichtbar an der Seite:
  // Sonst meldet das iPhone (Safari) das aufgenommene Foto manchmal gar nicht zurück.
  function pickPhoto(onFile) {
    const input = document.createElement("input");
    input.type = "file"; input.accept = "image/*"; input.setAttribute("capture", "environment");
    input.style.cssText = "position:fixed;left:-1000px;top:0;width:1px;height:1px;opacity:0";
    (document.querySelector("dialog[open]") || document.body).appendChild(input);
    input.addEventListener("change", () => {
      const file = input.files && input.files[0];
      setTimeout(() => input.remove(), 1000);
      if (file) onFile(file);
    });
    input.click();
  }
  function scanId(info, apply) {
    pickPhoto(async file => {
      info.innerHTML = "Ausweis wird gelesen … (beim ersten Mal lädt die Texterkennung, das dauert etwas)";
      try {
        const res = await window.EHFYAusweis.read(file, pct => { info.textContent = `Ausweis wird gelesen … ${pct} %`; });
        if (!res) { info.innerHTML = '<strong style="color:var(--danger)">Keine maschinenlesbare Zeile gefunden.</strong> Bitte die Seite mit den Zeilen voller „&lt;&lt;&lt;“ gerade, scharf und ohne Spiegelung fotografieren (beim Personalausweis die Rückseite). Führerscheine haben diese Zeilen nicht – dann bitte von Hand eintragen.'; return; }
        info.innerHTML = apply(res) + (res.allOk ? "" : ' <br><strong style="color:var(--danger)">Nummer oder Geburtsdatum unsicher gelesen – bitte mit dem Ausweis vergleichen.</strong>');
      } catch (e) { info.textContent = e.message; }
    });
  }

  let stRun = null; // { r, c, marks, set, flow, aid, idDoc, birth, draft, done }
  const SET_LABEL = ["Test 1–3", "Test 4–6"];
  function stDialog() {
    let d = $("st-dialog");
    if (d) return d;
    d = document.createElement("dialog");
    d.id = "st-dialog"; d.className = "wide";
    d.innerHTML = `<div class="st-dlg">
      <div class="st-head"><div><h3 id="sd-name"></h3><p class="small muted" id="sd-birth"></p></div>
        <div class="field st-nr"><label for="sd-nr">Protokoll-Nr. <span class="small muted" id="sd-nr-hint"></span></label><input id="sd-nr" autocomplete="off"></div></div>
      <div class="st-extra st-top">
        <h4 class="st-step" id="sd-step1">① Ausweis kontrollieren</h4>
        <div class="st-group"><span class="st-label">Ausweis:</span>${ID_DOCS.map(([k, l]) => `<button class="btn btn-sm btn-ghost att-btn" type="button" data-pick="idDoc" data-val="${k}">${l}</button>`).join("")}</div>
        <div class="st-group"><label class="st-label" for="sd-idno">Ausweis-Nr.:</label><input id="sd-idno" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="60" placeholder="beliebig, wie auf dem Dokument"><button class="btn btn-sm" type="button" id="sd-scan">📷 Ausweis fotografieren</button></div>
        <p class="small" id="sd-idinfo" role="status"></p>
        <h4 class="st-step" id="sd-step2">② Geld kassieren <span class="small muted" style="font-weight:400">(nur Vermerk für dich – auf die Teilnehmerliste kommt nur, wen du dort ankreuzt)</span></h4>
        <div class="st-group" id="sd-pay"><span class="st-label">Bezahlt:</span>${PAY_KINDS.map(([k, l]) => `<button class="btn btn-sm btn-ghost att-btn" type="button" data-sdpay="${k}">${l}</button>`).join("")}</div>
        <h4 class="st-step">③ Sehtest</h4>
        <div class="st-group"><span class="st-label">Sehhilfe:</span><button class="btn btn-sm btn-ghost att-btn" type="button" data-pick="aid" data-val="ohne">Keine</button><button class="btn btn-sm btn-ghost att-btn" type="button" data-pick="aid" data-val="brille">Brille</button><button class="btn btn-sm btn-ghost att-btn" type="button" data-pick="aid" data-val="linse">Kontaktlinse</button></div>
        <details class="st-more"><summary class="small">Prüfer, Datum, Unterschrift <span class="muted" id="sd-more-info"></span></summary>
          <div class="st-group" id="sd-exam"><span class="st-label">Prüfer:</span></div>
          <div class="st-group"><label class="st-label" for="sd-date">Datum:</label><input type="date" id="sd-date"></div>
          <div class="st-group"><span class="st-label">Unterschrift:</span><span class="small" id="sd-signinfo"></span></div>
        </details>
      </div>
      <div class="st-sets" id="sd-sets" role="tablist"></div>
      <p class="small muted" style="margin:6px 0 8px">Ring antippen: 1× = richtig ✓, 2× = falsch ✗, 3× = wieder leer. Je Test werden zwei Zeilen abgefragt (10 Ringe): 2× 0,7, 0,7 + 1,0 oder 2× 1,0. Bestanden mit höchstens 4 Fehlern, ab 5 Fehlern nicht bestanden. Die 0,32-Zeile ist zum Üben.</p>
      <div id="sd-grid"></div>
      <p class="st-result" id="sd-result"></p>
      <div class="st-extra">
        <div class="st-group"><span class="st-label">Verlauf:</span><button class="btn btn-sm btn-ghost att-btn" type="button" data-pick="flow" data-val="fluessig">Flüssig</button><button class="btn btn-sm btn-ghost att-btn" type="button" data-pick="flow" data-val="zoegerlich">Zögerlich</button></div>
      </div>
      <p class="small" id="sd-error" style="color:var(--danger)"></p>
      <div class="btn-row"><button class="btn" type="button" id="sd-save">Ergebnis übernehmen und Protokoll erstellen</button>
        <button class="btn btn-ghost" type="button" id="sd-keep">Zwischenspeichern</button><button class="btn btn-ghost" type="button" id="sd-close">Schließen</button></div>
    </div>`;
    document.body.appendChild(d);
    d.addEventListener("click", ev => {
      const ring = ev.target.closest("[data-ring]");
      if (ring) {
        const n = Number(ring.dataset.t), i = Number(ring.dataset.ring), m = S.marksOf(stRun.marks, n).split("");
        m[i] = m[i] === "." ? "r" : m[i] === "r" ? "f" : ".";
        stRun.marks[n] = m.join("");
        return stRender();
      }
      const set = ev.target.closest("[data-set]");
      if (set) { stRun.set = Number(set.dataset.set); return stRender(); }
      const rest = ev.target.closest("[data-rest]");
      if (rest) {
        const n = Number(rest.dataset.rest), rows = S.rowsToFill(stRun.marks, n), t = S.test(n);
        stRun.marks[n] = S.marksOf(stRun.marks, n).split("").map((x, i) => (x === "." && rows.includes(t.rings[i].row) ? "r" : x)).join("");
        return stRender();
      }
      const clear = ev.target.closest("[data-clear]");
      if (clear) { delete stRun.marks[clear.dataset.clear]; return stRender(); }
      const read = ev.target.closest("[data-read]");
      if (read) {
        const n = read.dataset.read, cur = stReadOf(stRun.marks, n).v;
        stSetRead(n, { v: cur === read.dataset.val ? null : read.dataset.val });
        // „nichts erkannt“: offene Ringe der abgefragten Zeilen als falsch → Test nicht bestanden, Ergebnis kann übernommen werden
        if (read.dataset.val === "nichts" && cur !== "nichts") {
          const k = Number(n), rows = S.rowsToFill(stRun.marks, k), t = S.test(k);
          stRun.marks[k] = S.marksOf(stRun.marks, k).split("").map((x, i) => (x === "." && rows.includes(t.rings[i].row) ? "f" : x)).join("");
        }
        stRender();
        return stReadSave(0);
      }
      const pick = ev.target.closest("[data-pick]");
      if (pick) { const k = pick.dataset.pick; stRun[k] = stRun[k] === pick.dataset.val ? null : pick.dataset.val; return stRender(); }
    });
    $("sd-scan").onclick = () => scanId($("sd-idinfo"), res => {
      stRun.idDoc = res.idDoc;
      $("sd-idno").value = res.docNumber;
      const r = stRun.r, same = norm(`${r.first_name} ${r.last_name}`) === norm(`${res.firstName} ${res.lastName}`);
      const birthOk = !r.birth_date || !res.birth || r.birth_date === res.birth;
      if (!r.birth_date && res.birth) stRun.birth = res.birth;
      stRender();
      return `Gelesen: ${esc(res.lastName)}, ${esc(res.firstName)} · geb. ${res.birth ? birthText(res.birth) : "?"} · Nr. ${esc(res.docNumber)}`
        + (same && birthOk ? ' <strong style="color:var(--ok)">✓ passt zur Person</strong>' : ' <strong style="color:var(--danger)">Name oder Geburtsdatum weichen ab – bitte prüfen</strong>')
        + (!r.birth_date && res.birth ? " · Geburtsdatum wird übernommen" : "");
    });
    $("sd-idno").addEventListener("input", () => stRun && stRender());
    // Notiz je Test: speichert kurz nach dem Tippen von selbst (ohne die Ansicht neu aufzubauen)
    d.addEventListener("input", ev => {
      const note = ev.target.closest("[data-note]");
      if (!note || !stRun) return;
      stSetRead(note.dataset.note, { t: note.value });
      stReadSave(700);
    });
    d.addEventListener("close", () => { if (stReadTimer) stReadSave(0); });
    $("sd-close").onclick = () => d.close();
    $("sd-keep").onclick = () => stSave(false);
    $("sd-save").onclick = () => stSave(true);
    return d;
  }
  // ---------- Lesen je Test (flüssig / zögerlich / nichts erkannt) und Notiz – nur intern, nicht aufs Protokoll ----------
  // Steht in sehtest_marks unter „lesen“: { "1": { v: "fluessig", t: "Notiz" }, … }. Kein Datenbank-Update nötig;
  // Bewertung und Protokoll lesen dort nur die Schlüssel 1–6.
  const READ_OPTS = [["fluessig", "flüssig gelesen"], ["zoegerlich", "zögerlich gelesen"], ["nichts", "nichts erkannt"]];
  const stReadOf = (marks, n) => (marks && marks.lesen && marks.lesen[n]) || {};
  function stSetRead(n, change) {
    const lesen = { ...(stRun.marks.lesen || {}) }, cur = { ...(lesen[n] || {}), ...change };
    if (!cur.v) delete cur.v;
    if (!cur.t || !String(cur.t).trim()) delete cur.t;
    if (Object.keys(cur).length) lesen[n] = cur; else delete lesen[n];
    if (Object.keys(lesen).length) stRun.marks.lesen = lesen; else delete stRun.marks.lesen;
  }
  // Sofort speichern: nur „lesen“ zum zuletzt gespeicherten Stand dazu (Ring-Kreuze bleiben bis „Zwischenspeichern“ unberührt)
  let stReadTimer = null, stReadBusy = Promise.resolve();
  function stReadSave(delay) {
    clearTimeout(stReadTimer);
    const run = stRun;
    stReadTimer = setTimeout(() => {
      stReadTimer = null;
      const next = { ...(run.saved || {}) };
      if (run.marks.lesen) next.lesen = JSON.parse(JSON.stringify(run.marks.lesen)); else delete next.lesen;
      run.saved = next; run.r.sehtest_marks = next;
      stReadBusy = stReadBusy.then(() => db.updateRegistration(run.r.id, { sehtest_marks: next }))
        .then(() => { if (stRun === run) $("sd-error").textContent = ""; })
        .catch(e => { if (stRun === run) $("sd-error").textContent = `Lesen/Notiz nicht gespeichert: ${e.message}`; });
    }, delay);
  }
  function stReadBlock(n) {
    const rd = stReadOf(stRun.marks, n);
    return `<div class="st-read ${rd.v ? "is-done" : "is-todo"}">
      <div class="st-read-head"><span class="st-label">Lesen <small>(nur intern)</small></span></div>
      <div class="st-read-opts" role="radiogroup" aria-label="Test ${n}: wie gelesen">${READ_OPTS.map(([k, l]) =>
        `<button type="button" role="radio" class="st-read-opt ${rd.v === k ? "on" : ""} opt-${k}" data-read="${n}" data-val="${k}" aria-checked="${rd.v === k}"><span class="st-box" aria-hidden="true">${rd.v === k ? "✓" : ""}</span><span>${l}</span></button>`).join("")}</div>
      <textarea class="st-note" rows="2" maxlength="300" data-note="${n}" placeholder="Notiz zu Test ${n} (freiwillig)" aria-label="Notiz zu Test ${n}">${esc(rd.t || "")}</textarea>
    </div>`;
  }
  const stReadTag = n => {
    const v = stReadOf(stRun.marks, n).v;
    return v ? `<span class="st-read-tag done">${(READ_OPTS.find(o => o[0] === v) || [, v])[1]}</span>` : '<span class="st-read-tag todo">noch nicht gemacht</span>';
  };
  // Ein Test als Block: Überschrift mit Stand, darunter die Ringzeilen
  function stBlock(n) {
    const t = S.test(n), m = S.marksOf(stRun.marks, n), ev = S.evaluate(stRun.marks, n);
    let i = 0;
    const rows = t.rows.map((row, k) => `<div class="st-line ${k === 0 ? "practice" : "counted"}"><span class="st-visus">${S.VISUS[k]}${k === 0 ? "<small>Übung</small>" : ""}</span>${row.split(" ").map(dir => {
      const idx = i++, mk = m[idx];
      return `<button type="button" class="st-ring m-${mk === "." ? "leer" : mk}" data-t="${n}" data-ring="${idx}" aria-label="Test ${n}, Ring ${idx + 1}: ${mk === "r" ? "richtig" : mk === "f" ? "falsch" : "offen"}">
        <svg viewBox="-12 -12 24 24" aria-hidden="true"><path d="${S.ringPath(20, dir)}"/></svg><span>${mk === "r" ? "✓" : mk === "f" ? "✗" : ""}</span></button>`;
    }).join("")}</div>`).join("");
    const rowText = r => `${r.name}: ${r.err} Fehler${r.open ? ` (${r.open} offen)` : ""}`;
    const info = ev.used.length ? ev.used.map(rowText).join(" · ") + (ev.used.length >= 2 ? ` · zusammen ${ev.wrong} von höchstens 4 Fehlern` : "")
      : "Zwei Zeilen abfragen: 2× 0,7, 0,7 + 1,0 oder 2× 1,0.";
    const warn = ev.warn ? '<p class="small st-warn">Achtung: Schon 4 Fehler – noch ein Fehler und der Test ist nicht bestanden.</p>' : "";
    return `<section class="st-block is-${ev.state} ${stReadOf(stRun.marks, n).v ? "read-done" : "read-todo"}">
      <div class="st-block-head"><h4>${t.title} ${stReadTag(n)}</h4><span class="st-badge">${STATE_TEXT[ev.state]}</span></div>
      <p class="small muted" style="margin:0 0 6px">${info}</p>
      <div class="st-grid">${rows}</div>${warn}
      <div class="btn-row" style="margin-top:6px"><button class="btn btn-sm btn-ghost" type="button" data-rest="${n}">Übrige der abgefragten Zeilen richtig</button><button class="btn btn-sm btn-ghost" type="button" data-clear="${n}">Leeren</button></div>
      ${stReadBlock(n)}
    </section>`;
  }
  function stRender() {
    const { r, marks } = stRun, all = S.overall(marks);
    $("sd-sets").innerHTML = S.SETS.map((set, k) => `<button type="button" role="tab" class="st-set ${k === stRun.set ? "active" : ""} is-${all.sets[k]}" data-set="${k}" aria-selected="${k === stRun.set}">
      <strong>${SET_LABEL[k]}</strong><em>${STATE_TEXT[all.sets[k]]}</em></button>`).join("");
    $("sd-grid").innerHTML = S.SETS[stRun.set].map(stBlock).join("");
    $("sd-result").className = `st-result is-${all.state}`;
    $("sd-result").innerHTML = `${RESULT_TEXT[all.state]}${all.otherFree ? ` <span class="small">(alternativ ${all.sets[0] === "leer" ? "Test 1–3" : "Test 4–6"} noch möglich)</span>` : ""}`;
    document.querySelectorAll("#st-dialog [data-pick]").forEach(b => { const on = stRun[b.dataset.pick] === b.dataset.val; b.classList.toggle("on-yes", on); b.setAttribute("aria-pressed", on); });
    $("sd-save").disabled = all.state === "offen";
    $("sd-name").textContent = `${r.first_name} ${r.last_name}`;
    // Schritte abhaken: ① Ausweis-Nr. eingetragen, ② bezahlt
    $("sd-step1").classList.toggle("done", !!$("sd-idno").value.trim());
    $("sd-step2").classList.toggle("done", !!r.payment_method);
    $("sd-more-info").textContent = [stRun.examiner, $("sd-date").value && birthText($("sd-date").value)].filter(Boolean).join(" · ");
  }
  async function openSehtest(r, c, done) {
    // Hinweis: Läuft noch ein anderer Sehtest ohne bestätigte Nummer?
    const others = r.sehtest_nr || r.sehtest_passed != null ? [] : await openDrafts(r.id);
    if (others.length && !confirm(`Achtung: Diese Sehtests sind angefangen, aber noch nicht bestätigt:\n${draftList(others)}\n\nDie Nummer wird erst bei „Ergebnis übernehmen“ vergeben. Am besten zuerst diese abschließen (oder als Ausschuss markieren).\n\nTrotzdem diesen Sehtest öffnen? Er zeigt dann noch keine Nummer an.`)) return;
    const d = stDialog();
    clearTimeout(stReadTimer); stReadTimer = null;
    stRun = { r, c, done, marks: { ...(r.sehtest_marks || {}) }, saved: { ...(r.sehtest_marks || {}) }, set: 0, flow: r.sehtest_flow || null, aid: aidKind(r), idDoc: r.sehtest_id_doc || null, signed: r.sehtest_signed_at ? "ja" : null, draft: r.sehtest_nr || others.length ? "" : await draftNr() };
    const noSig = !(await signatureBytes());
    $("sd-signinfo").textContent = noSig ? "Noch keine Unterschrift hinterlegt – bitte unter Mehr → Einstellungen → Unterschrift erfassen." : "✍ Deine hinterlegte Unterschrift und das Datum kommen automatisch aufs Protokoll.";
    $("sd-signinfo").style.color = noSig ? "var(--danger)" : "var(--muted)";
    // Mit der Tafel weitermachen, die schon angefangen ist
    const sets = S.overall(stRun.marks).sets;
    if (sets[0] === "leer" && sets[1] !== "leer") stRun.set = 1;
    $("sd-date").value = sehtestDay(r, c) || (c ? dayOf(c.starts_at) : localDate(new Date()));
    $("sd-idno").value = r.sehtest_id_no || "";
    // Prüfer: Namen aus den Einstellungen, vorausgewählt der bisherige oder der erste
    await issuer();
    // Zuletzt gewählter Prüfer bleibt voreingestellt, bis ein anderer gewählt wird
    let lastEx = ""; try { lastEx = localStorage.getItem("ehfy-pruefer") || ""; } catch (e) { /* egal */ }
    stRun.examiner = r.sehtest_examiner || (bankData && bankData.lastExaminer) || lastEx || examiners()[0] || "";
    const examDraw = () => {
      const names = [...new Set([...examiners(), stRun.examiner].filter(Boolean))];
      $("sd-exam").innerHTML = '<span class="st-label">Prüfer:</span>' + names.map(n => `<button class="btn btn-sm btn-ghost att-btn ${n === stRun.examiner ? "on-yes" : ""}" type="button" data-sdexam="${esc(n)}">${esc(n)}</button>`).join("");
    };
    examDraw();
    $("sd-exam").onclick = async e => {
      const b = e.target.closest("[data-sdexam]");
      if (!b) return;
      stRun.examiner = b.dataset.sdexam; examDraw(); stRender();
      try { localStorage.setItem("ehfy-pruefer", stRun.examiner); } catch (err) { /* egal */ }
      // Auch für die anderen Geräte merken
      try {
        const value = { ...(await db.getSettings().catch(() => ({}))), lastExaminer: stRun.examiner };
        await db.saveSettings(value); bankData = value;
      } catch (err) { /* nicht schlimm, dann nur auf diesem Gerät */ }
    };
    const payMark = () => $("sd-pay").querySelectorAll("[data-sdpay]").forEach(b => b.classList.toggle("on-yes", r.payment_method === b.dataset.sdpay));
    payMark();
    $("sd-pay").onclick = async e => {
      const b = e.target.closest("[data-sdpay]");
      if (!b) return;
      r.payment_method = r.payment_method === b.dataset.sdpay ? null : b.dataset.sdpay;
      payMark(); stRender();
      try {
        // wie im Kurstag: PayPal/Überweisung → auf die Teilnehmerliste, PayPal privat → nicht
        const patch = { payment_method: r.payment_method };
        if (r.payment_method === "paypal" || r.payment_method === "ueberweisung") patch.on_list = true;
        if (r.payment_method === OWN) patch.on_list = false;
        await db.updateRegistration(r.id, patch);
        Object.assign(r, patch);
        // Beleg mit Nummer erst über „erstellen“ (keine Nummer ohne deine Bestätigung)
      } catch (err) { $("sd-error").textContent = err.message; }
    };
    $("sd-idinfo").innerHTML = "";
    $("sd-birth").innerHTML = r.birth_date ? `geb. <strong>${birthText(r.birth_date)}</strong>` : '<span style="color:var(--danger)">Geburtsdatum fehlt – Ausweis fotografieren oder in der Teilnehmerliste eintragen</span>';
    $("sd-nr").value = r.sehtest_nr || stRun.draft;
    $("sd-nr-hint").textContent = r.sehtest_reissue ? "(geändert – Bescheinigung neu ausstellen)" : r.sehtest_issued_at ? "(fest – Bescheinigung ausgestellt)" : r.sehtest_nr ? "(änderbar, spätere rücken nach)" : stRun.draft ? "(vorläufig – fest erst bei „Ergebnis übernehmen“)" : "(kommt erst bei „Ergebnis übernehmen“ – andere Sehtests sind noch offen)";
    $("sd-error").textContent = "";
    stRender();
    d.showModal();
    d.scrollTop = 0;
  }
  // ---------- ④ Bescheinigung schreiben: alle Angaben auf einen Blick, danach gleich der nächste Schüler ----------
  const ID_LABEL = Object.fromEntries(ID_DOCS);
  const AID_LABEL = { ohne: "ohne Sehhilfe", brille: "mit Brille", linse: "mit Kontaktlinsen" };
  // Erst beim Aufruf nachschlagen: PAY_KINDS steht weiter unten in der Datei
  const payLabel = k => (Object.fromEntries(PAY_KINDS)[k] || k);
  function certDlg() {
    let d = $("cs-dialog");
    if (d) return d;
    d = document.createElement("dialog");
    d.id = "cs-dialog"; d.className = "qr-dlg";
    d.innerHTML = `<h3 style="margin:0 0 4px">Sehtest-Bescheinigung schreiben</h3>
      <div id="cs-body"></div>
      <p class="small" id="cs-error" style="color:var(--danger)"></p>
      <div class="btn-row" style="margin-top:10px;flex-wrap:wrap">
        <button class="btn" type="button" id="cs-done">✓ Bescheinigung ist geschrieben – bestätigen</button>
        <button class="btn btn-ghost" type="button" id="cs-pdf">Protokoll (PDF)</button>
        <button class="btn btn-ghost" type="button" id="cs-close">Später</button></div>`;
    document.body.appendChild(d);
    $("cs-close").onclick = () => d.close();
    d.addEventListener("close", refreshViews);
    return d;
  }
  async function certSheet(r, c) {
    const d = certDlg(), ok = r.sehtest_passed === true;
    const line = (k, v) => `<tr><th style="text-align:left;padding:4px 10px 4px 0;font-weight:400;color:var(--muted)">${k}</th><td style="padding:4px 0"><strong>${v}</strong></td></tr>`;
    const day = sehtestDay(r, c);
    $("cs-body").innerHTML = `${r.sehtest_nr ? `<div class="cs-nr"><span>Diese Nummer auf die Bescheinigung:</span><b>${esc(r.sehtest_nr)}</b></div>`
        : '<div class="cs-nr cs-nr-miss"><span>Noch keine feste Nummer.</span><b>–</b><span class="small">Bitte erst synchronisieren (Internet), dann dieses Fenster neu öffnen. Nicht ohne Nummer schreiben!</span></div>'}
      <p style="margin:8px 0;font-size:1.15em"><strong style="color:${ok ? "var(--ok)" : "var(--danger)"}">${ok ? "✓ Bestanden" : "✗ Nicht bestanden"}</strong></p>
      <table style="border-collapse:collapse;font-size:1.1em">
        ${line("Name", `${esc(r.last_name)}, ${esc(r.first_name)}`)}
        ${line("Geburtsdatum", r.birth_date ? birthText(r.birth_date) : '<span style="color:var(--danger)">fehlt</span>')}
        ${line("Ausweis", `${r.sehtest_id_doc ? esc(ID_LABEL[r.sehtest_id_doc] || r.sehtest_id_doc) + " · " : ""}${r.sehtest_id_no ? esc(r.sehtest_id_no) : '<span style="color:var(--danger)">keine Nr.</span>'}`)}
        ${line("Sehhilfe", AID_LABEL[aidKind(r)] || "–")}
        ${line("Datum", day ? birthText(day) : "–")}
        ${line("Bezahlt", r.payment_method ? esc(payLabel(r.payment_method)) : '<span style="color:var(--danger)">nein</span>')}
      </table>${ok ? '<p class="small muted" style="margin-top:8px">Erst die Bescheinigung mit diesen Angaben schreiben, dann bestätigen.</p>' : `<p class="small muted">Sehtest durchgeführt und abgeschlossen: nicht bestanden. Keine Sehtest-Bescheinigung, Protokoll aufbewahren.</p>${ehDue(r) ? '<p style="margin:6px 0 0"><strong>Die Erste-Hilfe-Bescheinigung bekommt der Schüler trotzdem.</strong></p>' : ""}`}
      ${ehDue(r) ? `<label class="cs-eh"><input type="checkbox" id="cs-eh" checked> <span><strong>Erste-Hilfe-Bescheinigung ist auch geschrieben</strong> – wird beim Bestätigen gleich mit abgehakt</span></label>` : ""}`;
    $("cs-error").textContent = "";
    $("cs-done").textContent = ok ? "✓ Bescheinigung ist geschrieben – bestätigen" : "✓ Erledigt";
    $("cs-done").disabled = ok && !r.sehtest_nr;
    $("cs-done").onclick = async () => {
      $("cs-done").disabled = true;
      try {
        if (ok && !r.sehtest_nr) { $("cs-error").textContent = "Ohne feste Nummer kann nicht bestätigt werden. Bitte erst synchronisieren."; return; }
        const now = new Date().toISOString(), withEh = ehDue(r) && $("cs-eh") && $("cs-eh").checked;
        const patch = { ...(ok && !r.sehtest_issued_at ? { sehtest_issued_at: now } : {}), ...(withEh ? { eh_cert_at: now } : {}) };
        if (Object.keys(patch).length) await db.updateRegistration(r.id, patch);
        d.close();
      } catch (e) { $("cs-error").textContent = e.message; }
      finally { $("cs-done").disabled = false; }
    };
    $("cs-pdf").onclick = () => sehtestPdf(r, c, msg => { $("cs-error").textContent = msg; });
    d.showModal();
  }
  async function stSave(withResult) {
    const { r, c, marks, flow, aid, idDoc, draft } = stRun;
    const btn = withResult ? $("sd-save") : $("sd-keep");
    $("sd-error").textContent = "";
    const all = S.overall(marks);
    const patch = {
      sehtest_examiner: stRun.examiner || null,
      sehtest_marks: marks, sehtest_flow: flow, sehtest_aid_kind: aid, sehtest_aid: aid ? aid !== "ohne" : null, sehtest_id_doc: idDoc,
      sehtest_id_no: $("sd-idno").value.trim() || null,
      ...(stRun.birth ? { birth_date: stRun.birth } : {}),
      sehtest_on: $("sd-date").value || (c ? dayOf(c.starts_at) : localDate(new Date())), sehtest_none: false,
      // Mit Ergebnis ist das Protokoll von dir unterschrieben (hinterlegte Unterschrift, automatisch)
      sehtest_signed_at: withResult ? r.sehtest_signed_at || new Date().toISOString() : r.sehtest_signed_at || null
    };
    const typed = $("sd-nr").value.trim();
    // Eigene Nummer nur, wenn sie von der vorgeschlagenen abweicht; sonst vergibt die Datenbank sie
    // Zwischenspeichern vergibt nie eine Nummer: Fest wird sie erst beim Übernehmen des Ergebnisses
    // (dann die zu diesem Zeitpunkt nächste freie Nummer, auch wenn inzwischen ein anderer Sehtest fertig wurde)
    const own = typed && typed !== (r.sehtest_nr || draft) && (withResult || r.sehtest_nr) ? typed : "";
    if (withResult) patch.sehtest_passed = all.state === "bestanden";
    // Sehtest gemacht → automatisch „Mit Sehtest“, aber nur bei QR/von Hand Eingetragenen (online weiß man es schon).
    // Nur beim ersten Ergebnis, damit eine spätere Änderung von Hand bleibt.
    // Sehtest gemacht = 55 € (Kurs + Sehtest), für alle. Danach von Hand änderbar.
    if (withResult && !r.sehtest_only && r.package !== "komplett" && r.sehtest_passed == null) patch.package = "komplett";
    if (withResult && !r.payment_method) { $("sd-error").textContent = "Bitte zuerst bei ② eintragen, wie bezahlt wurde (Bar, PayPal oder Überweisung)."; $("sd-step2").scrollIntoView({ block: "center", behavior: "smooth" }); return; }
    if (withResult && !patch.sehtest_id_no && !confirm("Es ist keine Ausweis-Nr. eingetragen. Trotzdem abschließen?")) { $("sd-idno").focus(); return; }
    if (withResult && !r.sehtest_nr) {
      const others = await openDrafts(r.id);
      if (others.length && !confirm(`Hinweis: Diese Sehtests sind noch offen und müssen noch abgeschlossen werden:\n${draftList(others)}\n\nDieser Sehtest bekommt jetzt die nächste Nummer. Die offenen bekommen ihre Nummer erst, wenn du sie bestätigst – steht auf deren Papier-Protokoll schon eine Nummer, bitte durchstreichen.\n\nJetzt bestätigen?`)) return;
    }
    btn.disabled = true;
    // Ausstehende Lesen/Notiz-Speicherung: steckt in „marks“ ohnehin mit drin
    clearTimeout(stReadTimer); stReadTimer = null;
    await stReadBusy;
    try {
      if (own && r.sehtest_nr) {
        if (!(await changeNr(r, own))) return;
        await db.updateRegistration(r.id, patch);
      } else if (own) {
        if (await nrTaken(own, r.id)) throw new Error(`Die Protokoll-Nummer ${own} ist schon vergeben.`);
        try { await db.updateRegistrationOnline(r.id, { ...patch, sehtest_nr: own }); } catch (e) { throw nrError(e, own); }
      } else if (withResult && !r.sehtest_nr) await db.updateRegistrationNow(r.id, patch);
      else await db.updateRegistration(r.id, patch);
      stRun.saved = { ...marks };
      $("st-dialog").close();
      const fresh = (await db.listAllRegistrations()).find(x => x.id === r.id) || { ...r, ...patch };
      if (stRun.done) await stRun.done();
      // ④ Alles für die Bescheinigung auf einen Blick, ein Tipp auf „geschrieben“, dann direkt der Nächste
      if (withResult) await certSheet(fresh, c);
    } catch (e) { $("sd-error").textContent = e.message; }
    finally { btn.disabled = withResult ? S.overall(stRun.marks).state === "offen" : false; }
  }
  // Knopf je nach Stand: bestätigt → Protokoll öffnen; etwas zwischengespeichert → weitermachen; sonst durchführen
  const stStarted = r => !!(r.sehtest_marks && Object.keys(r.sehtest_marks).length) || !!r.sehtest_flow || !!r.sehtest_id_doc || !!r.sehtest_id_no || !!r.sehtest_aid_kind;
  const stRunLabel = r => r.sehtest_passed === false ? "✗ Nicht bestanden · Protokoll öffnen" : r.sehtest_passed != null ? "Protokoll öffnen" : stStarted(r) ? "Sehtest weitermachen" : "Sehtest durchführen";
  // Kurzer Stand und sichtbarer Knopf „Sehtest durchführen“
  function sehtestState(r) {
    if (r.sehtest_void_at) return "";
    if (r.sehtest_passed === true) return `bestanden${r.sehtest_nr ? " · " + esc(r.sehtest_nr) : ""}`;
    if (r.sehtest_passed === false) return `nicht bestanden${r.sehtest_nr ? " · " + esc(r.sehtest_nr) : ""}`;
    return stStarted(r) ? "zwischengespeichert" : "";
  }
  // Bezahlt (bar / PayPal / Überweisung) und Häkchen „auf die Teilnehmerliste“
  const PAY_KINDS = [["bar", "Bar"], ["paypal", "PayPal"], ["ueberweisung", "Überweisung"], ["paypal_privat", "PayPal privat"]];
  // PayPal privat: zählt nicht zum Gesamteinkommen und kommt nicht auf die Teilnehmerliste
  const OWN = "paypal_privat";
  // Nicht online angemeldet (QR-Datenblatt oder von Hand): ob mit Sehtest, ist nicht sicher
  const unsurePkg = r => !r.sehtest_only && r.package !== "komplett" && r.message === "manuell eingetragen";
  // Sehtest gewünscht? (bei Online-Anmeldung schon gewählt, bei QR/von Hand hier umschalten) – nicht bei „nur Sehtest“
  const pkgRow = r => r.sehtest_only ? "" : `<div class="att-btns pkg-row"><span class="small">Sehtest:</span>
      <button class="btn btn-sm btn-ghost att-btn ${r.package !== "komplett" ? "on-yes" : ""}" type="button" data-pkg="kurs" aria-pressed="${r.package !== "komplett"}">Ohne Sehtest</button>
      <button class="btn btn-sm btn-ghost att-btn ${r.package === "komplett" ? "on-yes" : ""}" type="button" data-pkg="komplett" aria-pressed="${r.package === "komplett"}">👁 Mit Sehtest</button></div>`;
  const payRow = r => pkgRow(r) + payOnly(r);
  // Rechnung (Kursgebühr) noch offen oder darauf verzichtet? Dann gilt der Schüler als nicht bezahlt.
  const billState = (r, invs) => {
    const b = (invs || attInvs || []).find(i => i.registration_id === r.id && i.type === "rechnung" && i.status !== "storniert" && !String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr"));
    return b && (b.status === "offen" || b.status === "verzichtet") ? b.status : null;
  };
  const isPaid = (r, invs) => !!r.payment_method && !billState(r, invs);
  const unpaidTag = (r, invs, cls = "pay-tag unpaid") => { const s = billState(r, invs); return `<span class="${cls}">${s === "offen" ? "Rechnung offen" : s === "verzichtet" ? "verzichtet (nicht bezahlt)" : "Nicht bezahlt"}</span>`; };
  const payOnly = (r, invs) => `<div class="att-btns pay-row">${isPaid(r, invs) ? '<span class="pay-tag paid">✓ Bezahlt</span>' : unpaidTag(r, invs)}${PAY_KINDS.map(([k, l]) =>
      `<button class="btn btn-sm btn-ghost att-btn ${r.payment_method === k ? "on-paid" : ""}" type="button" data-pay="${k}" aria-pressed="${r.payment_method === k}">${l}</button>`).join("")}
    <label class="small onlist"><input type="checkbox" data-onlist ${r.on_list ? "checked" : ""}> Auf Teilnehmerliste</label></div>`;
  // ---------- Kurs-Abrechnung (ganz unten bei jedem Kurs): mit/ohne Sehtest, Geld je Zahlart, gesamt ----------
  const priceOf = r => { const p = cfg.packages.find(x => x.key === r.package) || cfg.packages[0]; return Math.max(0, Number(p.price) - (Number(r.discount) || 0)); };
  // Berechnungen zählen nur Schüler mit Haken „Auf Teilnehmerliste“ (PayPal privat nie)
  const listed = r => r.on_list && r.status !== "storniert" && r.status !== "nicht_erschienen" && r.payment_method !== OWN;
  function courseSummary(list, c) {
    const people = list.filter(listed);
    const btns = `<div class="btn-row" style="margin-top:8px"><button class="btn btn-sm" type="button" data-list-print="${c ? c.id : ""}">🖨 Teilnehmerliste (Preise &amp; Unterschriften)</button></div>`;
    if (!people.length) return `<div class="course-sum"><p class="small muted" style="margin:0">Noch niemand auf der Teilnehmerliste – Berechnung erscheint, sobald du „Auf Teilnehmerliste“ ankreuzt.</p></div>`;
    const withST = people.filter(r => r.package === "komplett").length;
    const sums = { bar: 0, paypal: 0, ueberweisung: 0, paypal_privat: 0 }; let open = 0, openN = 0;
    people.forEach(r => { const bs = billState(r); if (bs === "verzichtet") return; if (!bs && sums[r.payment_method] != null) sums[r.payment_method] += priceOf(r); else { open += priceOf(r); openN++; } });
    const paid = sums.bar + sums.paypal + sums.ueberweisung;
    const cell = (k, v, strong) => `<div class="sum-cell${strong ? " strong" : ""}"><span>${k}</span><b>${v}</b></div>`;
    return `<div class="course-sum">
      <p class="small muted" style="margin:0 0 6px">Nur Schüler auf der Teilnehmerliste</p>
      <div class="sum-grid">${cell("Auf der Liste", people.length)}${cell("Mit Sehtest", withST)}${cell("Ohne Sehtest", people.length - withST)}</div>
      <div class="sum-grid">${PAY_KINDS.filter(([k]) => k !== OWN).map(([k, l]) => cell(l, eur(sums[k]))).join("")}${cell("Gesamt eingenommen", eur(paid), true)}</div>
      ${btns}
      ${openN ? `<p class="small" style="margin:6px 0 0;color:var(--danger)"><strong>Noch offen: ${eur(open)}</strong> (${openN} ${openN === 1 ? "Person" : "Personen"} nicht bezahlt)</p>` : '<p class="small" style="margin:6px 0 0;color:var(--ok)"><strong>✓ Alle haben bezahlt</strong></p>'}
    </div>`;
  }
  // Abrechnung als eigene Druckseite (ohne die Knöpfe der Verwaltung)
  async function printSummary(courseId) {
    const c = courses.find(x => x.id === courseId);
    if (!c) return;
    const all = await db.listRegistrations(c.id);
    // PayPal privat ist privat: kommt auf keinen Ausdruck
    const people = all.filter(listed).sort(byName);
    const sums = { bar: 0, paypal: 0, ueberweisung: 0, paypal_privat: 0 }; let open = 0;
    people.forEach(r => { const bs = billState(r); if (bs === "verzichtet") return; if (!bs && sums[r.payment_method] != null) sums[r.payment_method] += priceOf(r); else open += priceOf(r); });
    const paid = sums.bar + sums.paypal + sums.ueberweisung, withST = people.filter(r => r.package === "komplett").length;
    const pay = Object.fromEntries(PAY_KINDS);
    const html = `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Abrechnung ${dayOf(c.starts_at)}</title>
      <style>body{font:12pt/1.35 -apple-system,Segoe UI,Arial,sans-serif;margin:18mm;color:#111}h1{font-size:17pt;margin:0}p{margin:2px 0 12px}
      table{border-collapse:collapse;width:100%;margin-top:8px}th,td{border:1px solid #999;padding:5px 7px;text-align:left}th{background:#eee}
      td.r,th.r{text-align:right}.tot td{font-weight:700;background:#f4f4f4}.open{color:#b3261e}@page{size:A4;margin:0}</style></head><body>
      <h1>${esc(cfg.name)} – Abrechnung</h1>
      <p>${esc(dayText(c.starts_at))} · ${esc(c.location)} · gedruckt am ${new Date().toLocaleDateString("de-DE")}</p>
      <table><thead><tr><th>#</th><th>Name</th><th>Geb.-Datum</th><th>Sehtest</th><th>Bezahlt</th><th class="r">Betrag</th></tr></thead><tbody>
      ${people.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.last_name)}, ${esc(r.first_name)}</td><td>${birthText(r.birth_date)}</td><td>${r.package === "komplett" ? "ja" : "nein"}</td>
        <td class="${r.payment_method ? "" : "open"}">${r.payment_method ? esc(pay[r.payment_method] || r.payment_method) : "offen"}</td><td class="r">${eur(priceOf(r))}</td></tr>`).join("")}
      </tbody></table>
      <table style="width:60%;margin-top:16px"><tbody>
        <tr><td>Teilnehmer</td><td class="r">${people.length}</td></tr>
        <tr><td>davon mit Sehtest</td><td class="r">${withST}</td></tr>
        <tr><td>davon ohne Sehtest</td><td class="r">${people.length - withST}</td></tr>
        ${PAY_KINDS.filter(([k]) => k !== OWN).map(([k, l]) => `<tr><td>${l}</td><td class="r">${eur(sums[k])}</td></tr>`).join("")}
        <tr class="tot"><td>Gesamt eingenommen</td><td class="r">${eur(paid)}</td></tr>

        ${open ? `<tr class="open"><td>Noch offen</td><td class="r">${eur(open)}</td></tr>` : ""}
      </tbody></table></body></html>`;
    // Unsichtbarer Rahmen: Druckfenster öffnen, ohne die Verwaltung zu verlassen
    const f = document.createElement("iframe");
    f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    document.body.appendChild(f);
    f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
    setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } finally { setTimeout(() => f.remove(), 60000); } }, 300);
  }
  // Teilnehmerliste (mit Preisen und Unterschriften) direkt drucken – von überall mit einem Tipp
  async function printCourseList(courseId, showError) {
    const c = courses.find(x => x.id === courseId) || attById[courseId];
    if (!c) return;
    const people = (await db.listRegistrations(c.id)).filter(r => r.status !== "storniert").sort(byName);
    await runDoc("teilnehmerliste", people, c, showError);
  }
  document.addEventListener("click", ev => {
    const l = ev.target.closest("[data-list-print]");
    if (l) printCourseList(l.dataset.listPrint, msg => showError(msg)).catch(e => showError(e.message));
  });
  document.addEventListener("click", ev => {
    const b = ev.target.closest("[data-sum-print]");
    if (b) printSummary(b.dataset.sumPrint).catch(e => showError(e.message));
  });
  // Auf der Teilnehmerliste + Zahlart gewählt → sofort der passende Beleg mit fortlaufender Nummer:
  // bar → Quittung, PayPal/Überweisung → Rechnung (PayPal gleich bezahlt, Überweisung offen bis das Geld da ist).
  // Beleg mit Nummer nur nach deiner Bestätigung: mode "ask" fragt erst, "sure" = schon bestätigt, sonst nichts
  async function autoBill(r, mode) {
    if (mode !== "ask" && mode !== "sure") return;
    const show = mode === "ask";
    try {
      if (!r.on_list || !r.payment_method || r.payment_method === OWN || r.status === "storniert" || r.status === "nicht_erschienen") return;
      const c = attById[r.course_id] || courses.find(x => x.id === r.course_id);
      if (!c) return;
      const ex = await db.invoicesForRegistrations([r.id]);
      if (ex.some(i => i.registration_id === r.id && i.status !== "storniert" && !String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr"))) return;
      await ensurePdf();
      const type = r.payment_method === "bar" ? "quittung" : "rechnung";
      if (show && !confirm(`${type === "quittung" ? "Quittung" : "Rechnung"} für ${r.first_name} ${r.last_name} jetzt erstellen?\n\nSie bekommt eine feste Nummer. Danach kannst du sie drucken oder per E-Mail senden.\n\n„Abbrechen“: noch keine Nummer – später über „${type === "quittung" ? "Quittung" : "Rechnung"} erstellen“.`)) return;
      const [inv] = await billsFor(type, [r], c, false, true);
      if (!inv || inv.draft) return;
      if (r.payment_method === "paypal" && inv.status === "offen") await db.setInvoiceStatus(inv.id, "bezahlt");
      await db.markInvoicesPrinted([inv.id]);
      if (show) await billOpen({ ...inv, status: r.payment_method === "paypal" ? "bezahlt" : inv.status }, r);
    } catch (e) { /* Beleg lässt sich auch später über „📄 Quittung/Rechnung“ erstellen */ }
  }
  async function payClick(ev, r) {
    const pkg = ev.target.closest("[data-pkg]");
    if (pkg) { if (r.package !== pkg.dataset.pkg) await db.updateRegistration(r.id, { package: pkg.dataset.pkg }); return true; }
    const pay = ev.target.closest("[data-pay]");
    if (pay) {
      const method = r.payment_method === pay.dataset.pay ? null : pay.dataset.pay;
      const patch = { payment_method: method };
      if (method === "paypal" || method === "ueberweisung") patch.on_list = true;   // nachweisbar → automatisch auf die Teilnehmerliste
      if (method === OWN) patch.on_list = false;                                     // PayPal privat → nicht auf die Liste
      await db.updateRegistration(r.id, patch);
      await autoBill({ ...r, ...patch }, "ask");
      return true;
    }
    const box = ev.target.closest("[data-onlist]");
    if (box) { await db.updateRegistration(r.id, { on_list: box.checked }); await autoBill({ ...r, on_list: box.checked }, "ask"); return true; }
    return false;
  }
  const sehtestQuick = r => payRow(r) + `<div class="att-btns st-quick"><button class="btn btn-sm" type="button" data-st-run>${stRunLabel(r)}</button>${sehtestState(r) ? `<span class="small">Sehtest: <strong>${sehtestState(r)}</strong></span>${issuedTag(r)}${issuedBtn(r)}` : ""}<button class="btn btn-sm btn-ghost" type="button" data-st-print>Protokoll</button>${r.sehtest_nr ? '<button class="btn btn-sm btn-ghost" type="button" data-st-again>Neuer Sehtest (neue Nr.)</button>' : ""}</div>`;
  const courseDone = r => (r.status === "teilgenommen" ? "Ja" : r.status === "nicht_erschienen" ? "Nein, nicht erschienen" : r.status === "storniert" ? "Nein, abgesagt" : "Noch nicht abgehakt");

  // ---------- Gutschein oder Rabatt je Teilnehmer ----------
  function discountControls(r) {
    return `<div class="st-row"><span class="st-label">Gutschein:</span>
      <input class="fin-input" data-discount inputmode="decimal" placeholder="0,00" value="${r.discount ? String(r.discount).replace(".", ",") : ""}" aria-label="Gutschein in Euro"> €
      <input class="disc-note" data-discount-note maxlength="80" placeholder="z. B. Flyer Fahrschule" value="${esc(r.discount_note || "")}" aria-label="Grund für den Gutschein">
    </div>`;
  }
  const discountField = target => target.closest("input[data-discount],input[data-discount-note]");
  async function saveDiscount(input, id) {
    const row = input.closest(".st-row");
    const amount = parseFloat(row.querySelector("[data-discount]").value.replace(",", "."));
    await db.updateRegistration(id, {
      discount: Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null,
      discount_note: row.querySelector("[data-discount-note]").value.trim() || null
    });
  }

  // ---------- Anwesenheit, Ausfallgebühr und zweite Chance ----------
  const FEE = cfg.documents.noShowFee;
  let attRegs = [], attById = {}, attInvs = [];
  const attOpen = new Set(); // geöffnete Ordner bleiben beim Aktualisieren offen
  const dayText = iso => new Date(iso).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
  const shortDay = s => new Date(s.length > 10 ? s : s + "T12:00").toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
  const samePerson = (a, b) => (a.email && b.email && a.email.toLowerCase() === b.email.toLowerCase())
    || (`${a.first_name}|${a.last_name}|${a.birth_date}`.toLowerCase() === `${b.first_name}|${b.last_name}|${b.birth_date}`.toLowerCase());
  const courseOf = r => attById[r.course_id];
  // Zu spät abgesagt: weniger als 48 Stunden vor Kursbeginn
  const lateCancel = r => {
    if (r.status !== "storniert" || !r.cancelled_at || !courseOf(r)) return false;
    return new Date(courseOf(r).starts_at) - new Date(r.cancelled_at) < cfg.cancelHours * 3600000;
  };
  const absent = r => r.status === "nicht_erschienen" || lateCancel(r);
  // Nachholtermin einer zweiten Chance: nach dem verpassten Kurs bis zum Fristende angemeldet – für irgendeinen späteren Kurs
  const followUp = r => !r.chance_until || !courseOf(r) ? null : attRegs.filter(x => x.id !== r.id && x.status !== "storniert" && samePerson(x, r) && courseOf(x)
    && courseOf(x).starts_at > courseOf(r).starts_at && new Date(x.created_at) >= new Date(courseOf(r).starts_at) && x.created_at.slice(0, 10) <= r.chance_until)
    .sort((a, b) => courseOf(a).starts_at.localeCompare(courseOf(b).starts_at))[0] || null;
  // Erster verpasster Kurs zu diesem (zweiten) – egal, in welchem Stand die Gebühr ist
  const missedBefore = r => r.status !== "nicht_erschienen" ? null : attRegs.find(x => x.id !== r.id && x.chance_until && samePerson(x, r) && courseOf(x) && followUp(x) && followUp(x).id === r.id) || null;
  // Zweite Chance läuft noch und der Nachholtermin wurde auch verpasst → 2 Ausfallgebühren
  const chanceBefore = r => { const x = missedBefore(r); return x && x.fee_state === "chance" ? x : null; };
  // Beide Gebühren laufen gemeinsam (eine Rechnung über 2 × 50 €): der erste Kurs wird nur beim zweiten angezeigt
  const twinFirst = x => { const f = followUp(x); return !!f && f.status === "nicht_erschienen" && !!x.fee_state && x.fee_state !== "chance" && x.fee_state === f.fee_state; };

  function feeControls(r) {
    if (r.fee_state === "rechnung") {
      const days = Math.floor((Date.now() - new Date(r.fee_state_at)) / 864e5), late = days - cfg.documents.paymentDays;
      return `<span class="small">Rechnung gesendet am ${shortDay(r.fee_state_at)}${late > 0 ? ` · <strong style="color:var(--danger)">seit ${late} ${late === 1 ? "Tag" : "Tagen"} überfällig</strong>` : ""}</span>`;
    }
    if (r.fee_state === "erlassen") return '<span class="small">Ausfallgebühr gutgeschrieben</span>';
    if (r.fee_state === "bezahlt") return `<span class="small">Ausfallgebühr bezahlt${r.fee_state_at ? " am " + shortDay(r.fee_state_at) : ""}</span>`;
    if (r.fee_state === "erledigt") return '<span class="small">Als erledigt abgehakt</span>';
    if (r.fee_state === "unbezahlt") return `<span class="small" style="color:var(--danger)">Ausfallgebühr nicht bezahlt (vermerkt am ${shortDay(r.fee_state_at)})</span>`;
    if (!r.email) return '<span class="small muted">Keine E-Mail hinterlegt</span>';
    const before = chanceBefore(r);
    if (before) return `<span class="small">Zweite Chance nicht genutzt (auch am ${shortDay(courseOf(r).starts_at)} nicht erschienen).</span> <button class="btn btn-sm" type="button" data-fee="both">Rechnung über 2 Ausfallgebühren senden (${2 * FEE} €)</button>`;
    if (r.fee_state === "chance") return `<span class="small">Zweite Chance gesendet, Frist bis ${shortDay(r.chance_until)}.</span> <button class="btn btn-sm btn-ghost" type="button" data-fee="bill">Rechnung ${FEE} € senden</button>`;
    return `<button class="btn btn-sm" type="button" data-fee="bill">Rechnung ${FEE} € senden</button>
      <button class="btn btn-sm btn-ghost" type="button" data-fee="chance">Zweite Chance senden</button>`;
  }
  // Hat dieselbe Person von früher noch eine offene oder nicht bezahlte Ausfallgebühr?
  const oldDebt = r => attRegs.find(x => x.id !== r.id && (x.fee_state === "rechnung" || x.fee_state === "unbezahlt") && samePerson(x, r) && courseOf(x));
  const debtTag = r => { const d = oldDebt(r); return d ? `<span class="pay-tag unpaid" style="margin-top:4px">⚠ Offene Ausfallgebühr ${FEE} € (Kurs ${shortDay(courseOf(d).starts_at)})</span>` : ""; };
  // ---------- Rubrik „Zahlungen“: je Kurs Name, Betrag, bezahlt?, Zahlart, Rechnung/Quittung, Ausfallgebühren ----------
  let payCourseId = null;
  async function loadPayments() {
    const all = await db.listAllRegistrations();
    const today = localDate(new Date());
    const list = courses.filter(c => c.status !== "abgesagt" && localDate(new Date(c.starts_at)) <= today)
      .sort((a, b) => b.starts_at.localeCompare(a.starts_at)).slice(0, 60);
    if (!list.length) { $("pay-list").innerHTML = '<p class="muted">Noch keine vergangenen Kurse.</p>'; return; }
    if (!payCourseId || !list.some(c => c.id === payCourseId)) payCourseId = list[0].id;
    await loadDue(all, list);
    $("pay-course").innerHTML = list.map(c => {
      const n = all.filter(r => r.course_id === c.id && listed(r));
      const open = n.filter(r => !r.payment_method).length;
      return `<option value="${c.id}"${c.id === payCourseId ? " selected" : ""}>${dayText(c.starts_at)} · ${esc(c.location)}${open ? ` · ${open} offen` : ""}</option>`;
    }).join("");
    const regsC = all.filter(r => r.course_id === payCourseId && (r.status !== "storniert" || r.fee_state)).sort(byName);
    const invs = regsC.length ? await db.invoicesForRegistrations(regsC.map(r => r.id)).catch(() => []) : [];
    const docOf = r => invs.filter(i => i.registration_id === r.id);
    const feeText = { rechnung: "Rechnung gesendet, offen", bezahlt: "bezahlt", unbezahlt: "nicht bezahlt", chance: "zweite Chance läuft", erlassen: "gutgeschrieben", erledigt: "erledigt" };
    const onlyOpen = $("pay-open").checked;
    let rows = "", fees = "", sum = 0, sumOpen = 0, own = 0, nPaid = 0, nOpen = 0;
    // Eine Karte je Person: links Name und Angaben, rechts Betrag und Status – sauber getrennt
    const card = (r, amount, paid, label, info, docs) => `<div class="pay-card ${paid ? "is-paid" : "is-open"}">
        <div class="pay-who"><strong>${kkName(r, `${esc(r.last_name)}, ${esc(r.first_name)}`)}</strong>
          <span class="pay-info">${info}</span>
          ${docs ? `<span class="pay-docs">${docs}</span>` : ""}</div>
        <div class="pay-amount"><b>${eur(amount)}</b><span class="chip ${paid ? "ok" : "no"}">${label}</span></div>
      </div>`;
    const docText = r => docOf(r).map(i => `${i.type === "rechnung" ? "Rechnung" : "Quittung"} ${esc(i.number || "Entwurf")}${i.status === "bezahlt" ? " ✓" : i.status === "offen" && i.type === "rechnung" ? " (offen)" : ""}${i.sent_at ? ` <span class="mail-badge">✉ per E-Mail ${new Date(i.sent_at).toLocaleDateString("de-DE")}</span>` : ""}`).join(" · ");
    for (const r of regsC) {
      const away = r.status === "nicht_erschienen" || r.status === "storniert";
      if (away) {
        if (!r.fee_state && r.status === "storniert") continue;
        const paid = r.fee_state === "bezahlt";
        if (onlyOpen && (paid || r.fee_state === "erlassen" || r.fee_state === "erledigt")) continue;
        fees += card(r, FEE, paid, paid ? "✓ bezahlt" : "offen", `Ausfallgebühr · ${feeText[r.fee_state] || "noch nicht angeschrieben"}`, docText(r));
        continue;
      }
      if (!listed(r)) continue; // nur Schüler auf der Teilnehmerliste
      const price = priceOf(r), bs = billState(r, invs), paid = isPaid(r, invs);
      if (onlyOpen && (paid || bs === "verzichtet")) continue;
      if (r.payment_method === OWN) own += price; else if (paid) { sum += price; nPaid++; } else if (bs !== "verzichtet") { sumOpen += price; nOpen++; }
      const info = [r.payment_method ? payLabel(r.payment_method) : "noch keine Zahlart", withSehtestText(r), r.on_list ? "auf Teilnehmerliste" : ""].filter(Boolean).map(esc).join(" · ");
      rows += card(r, price, paid, paid ? "✓ bezahlt" : bs === "offen" ? "Rechnung offen" : bs === "verzichtet" ? "verzichtet" : "nicht bezahlt", info, docText(r));
    }
    const tile = (label, value, cls = "") => `<div class="pay-tile ${cls}"><span>${label}</span><b>${value}</b></div>`;
    $("pay-list").innerHTML = `<div class="pay-tiles">${tile(`Bezahlt (${nPaid})`, eur(sum), "ok")}${tile(`Offen (${nOpen})`, eur(sumOpen), sumOpen ? "no" : "")}</div><p class="small muted" style="margin:-6px 0 10px">Nur Schüler mit Haken „Auf Teilnehmerliste“.</p>
      ${rows ? `<h3 class="pay-h">Kursgebühren</h3>${rows}` : '<p class="muted">Niemand.</p>'}
      ${fees ? `<h3 class="pay-h">Ausfallgebühren</h3>${fees}` : ""}`;
  }
  const withSehtestText = r => (r.package === "komplett" ? "mit Sehtest" : "ohne Sehtest");
  // ---------- Oben: alle noch nicht bezahlten Kursgebühren aus allen Kursen, mit einem Tipp erledigt ----------
  // „✓ Geld eingegangen“ setzt die Rechnung auf bezahlt (fehlt sie, wird sie mit Nummer erstellt), „Kulanz“ verzichtet mit Grund.
  let dueRegs = [], dueInvs = [];
  const courseBill = (r, invs) => invs.find(i => i.registration_id === r.id && i.type === "rechnung" && i.status !== "storniert" && !String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr"));
  async function loadDue(all, list) {
    const ids = new Set(list.map(c => c.id)), byId = Object.fromEntries(list.map(c => [c.id, c]));
    const regsAll = all.filter(r => ids.has(r.course_id) && listed(r));
    dueInvs = regsAll.length ? await db.invoicesForRegistrations(regsAll.map(r => r.id)).catch(() => []) : [];
    dueRegs = regsAll.filter(r => !isPaid(r, dueInvs) && billState(r, dueInvs) !== "verzichtet")
      .sort((a, b) => byId[a.course_id].starts_at.localeCompare(byId[b.course_id].starts_at) || byName(a, b));
    const sum = dueRegs.reduce((k, r) => k + priceOf(r), 0);
    $("pay-due").innerHTML = dueRegs.length ? `<section class="pay-due"><h3 class="pay-h" style="margin-top:0">Noch nicht bezahlt – alle Kurse (${dueRegs.length} · ${eur(sum)})</h3>
      <div class="field" style="margin:0 0 8px"><input id="pay-due-q" type="search" placeholder="Name suchen …" autocomplete="off"></div>
      ${dueRegs.map(r => { const inv = courseBill(r, dueInvs); return `<div class="pay-card is-open" data-due="${r.id}" data-q="${esc(`${r.first_name} ${r.last_name}`.toLowerCase())}">
        <div class="pay-who"><strong>${kkName(r, `${esc(r.last_name)}, ${esc(r.first_name)}`)}</strong>
          <span class="pay-info">Kurs ${shortDay(byId[r.course_id].starts_at)} · ${r.payment_method ? esc(payLabel(r.payment_method)) : "noch keine Zahlart"}${inv ? ` · Rechnung ${esc(inv.number || "Entwurf")}` : ""}</span>
          <span class="att-btns" style="margin-top:6px"><button class="btn btn-sm" type="button" data-due-paid>✓ Geld eingegangen</button><button class="btn btn-sm btn-ghost" type="button" data-due-waive>Kulanz / verzichten</button></span></div>
        <div class="pay-amount"><b>${eur(priceOf(r))}</b><span class="chip no">offen</span></div></div>`; }).join("")}</section>`
      : '<p class="pay-due-ok">✓ Alle Kursgebühren bezahlt.</p>';
  }
  // Fehlt der Beleg noch, wird er jetzt erstellt (Zahlart Überweisung, falls keine gewählt) – dann bezahlt bzw. verzichtet
  async function dueBill(r) {
    let inv = courseBill(r, dueInvs);
    if (!inv && r.payment_method === "bar") return null; // bar = Quittung, gilt als bezahlt
    if (!inv) {
      const patch = { payment_method: r.payment_method || "ueberweisung", on_list: true };
      if (patch.payment_method !== r.payment_method) await db.updateRegistration(r.id, patch);
      await autoBill({ ...r, ...patch, payment_method: patch.payment_method === "paypal" ? "ueberweisung" : patch.payment_method }, "sure");
      inv = courseBill(r, await db.invoicesForRegistrations([r.id]));
    }
    return inv;
  }
  $("pay-due").addEventListener("input", ev => {
    if (ev.target.id !== "pay-due-q") return;
    const words = ev.target.value.toLowerCase().split(/\s+/).filter(Boolean);
    $("pay-due").querySelectorAll("[data-due]").forEach(el => { el.hidden = !words.every(w => el.dataset.q.includes(w)); });
  });
  $("pay-due").addEventListener("click", async ev => {
    const b = ev.target.closest("[data-due-paid], [data-due-waive]");
    if (!b) return;
    const r = dueRegs.find(x => x.id === b.closest("[data-due]").dataset.due);
    if (!r) return;
    $("pay-error").textContent = "";
    b.disabled = true;
    try {
      if (b.hasAttribute("data-due-paid")) {
        if (!confirm(`Geld von ${r.first_name} ${r.last_name} (${eur(priceOf(r))}) eingegangen?${courseBill(r, dueInvs) ? "" : "\n\nDabei wird die Rechnung mit fester Nummer erstellt."}`)) return;
        const inv = await dueBill(r);
        if (inv) await db.setInvoiceStatus(inv.id, "bezahlt");
        else if (!r.payment_method) await db.updateRegistration(r.id, { payment_method: "ueberweisung" });
      } else {
        if (!courseBill(r, dueInvs) && !confirm(`Für ${r.first_name} ${r.last_name} gibt es noch keine Rechnung. Zum Verzichten wird sie jetzt mit fester Nummer erstellt. Weiter?`)) return;
        const inv = await dueBill(r);
        if (!inv) throw new Error("Bar bezahlt – hier gibt es nichts zu verzichten.");
        await waiveAsk(inv);
      }
      await loadPayments();
    } catch (e) { $("pay-error").textContent = e.message; }
    finally { b.disabled = false; }
  });
  $("pay-course").addEventListener("change", () => { payCourseId = $("pay-course").value; loadPayments().catch(e => { $("pay-error").textContent = e.message; }); });
  $("pay-open").addEventListener("change", () => loadPayments().catch(e => { $("pay-error").textContent = e.message; }));

  // Kurstag: oben das Wichtigste (Name, Geb., Ausweis, Da/Nicht da, mit/ohne Sehtest, Stand auf einen Blick),
  // alles andere (Zahlart, Sehtest-Knöpfe, Gutschein) aufklappbar. Aufgeklappte Zeilen bleiben offen.
  const attMoreOpen = new Set();
  function attChips(r) {
    const chips = [];
    chips.push(isPaid(r) ? `<span class="chip ok">✓ ${esc(payLabel(r.payment_method))}</span>` : unpaidTag(r, null, "chip no"));
    if (r.sehtest_void_at) chips.push('<span class="chip">Sehtest: Ausschuss</span>');
    else if (r.sehtest_passed === true) chips.push(`<span class="chip ok">👁 bestanden${r.sehtest_nr ? " · " + esc(r.sehtest_nr) : ""}</span>`);
    else if (r.sehtest_passed === false) chips.push(`<span class="chip no">👁 nicht bestanden</span>`);
    else if (r.package === "komplett" || r.sehtest_only) chips.push(`<button class="btn btn-sm" type="button" data-st-run>👁 ${stStarted(r) ? "Sehtest weitermachen" : "Sehtest durchführen"}</button>`);
    // Bescheinigung: ein Tipp genügt
    if (r.sehtest_passed === true && r.sehtest_nr && !r.sehtest_void_at)
      chips.push(`<button class="chip-btn ${r.sehtest_issued_at ? "on" : ""}" type="button" data-st-issued aria-pressed="${!!r.sehtest_issued_at}">📄 ${r.sehtest_issued_at ? "Sehtest-Bescheinigung geschrieben ✓" : "Sehtest-Bescheinigung schreiben ›"}</button>`);
    chips.push(ehBtn(r));
    return `<div class="att-chips">${chips.join("")}</div>`;
  }
  function attRow(r) {
    const late = lateCancel(r), away = absent(r);
    return `<div class="att-row" data-att="${r.id}">
      <div class="att-name">${kkName(r, `${esc(r.first_name)} ${esc(r.last_name)}`)}${late ? ' <span class="small muted">(zu spät abgesagt)</span>' : ""}${dupTag(r)}
        <span class="small muted" style="display:block;font-weight:400">geb. ${birthText(r.birth_date)}${r.sehtest_id_no ? ` · Ausweis-Nr. ${esc(r.sehtest_id_no)}` : ""}${r.package === "komplett" ? " · <strong>Sehtest gebucht</strong>" : ""}</span>${away ? "" : debtTag(r)}</div>
      ${late ? "" : `<div class="att-btns">
        <button class="btn btn-sm btn-ghost att-btn ${r.status === "teilgenommen" ? "on-yes" : ""}" type="button" data-mark="teilgenommen" aria-pressed="${r.status === "teilgenommen"}">✓ Da</button>
        <button class="btn btn-sm btn-ghost att-btn ${r.status === "nicht_erschienen" ? "on-no" : ""}" type="button" data-mark="nicht_erschienen" aria-pressed="${r.status === "nicht_erschienen"}">✗ Nicht da</button>
      </div>`}
      ${away ? `<div class="att-fee">${feeControls(r)}</div>` : pkgRow(r) + attChips(r)}
      ${away ? "" : `<details class="att-more" data-more="${r.id}" ${attMoreOpen.has(r.id) ? "open" : ""}><summary>Bezahlung, Sehtest, Gutschein …</summary>
        ${payOnly(r)}
        <div class="att-btns st-quick">${r.package === "komplett" || r.sehtest_only || r.sehtest_nr ? `<button class="btn btn-sm" type="button" data-st-run>${stRunLabel(r)}</button>` : ""}<button class="btn btn-sm btn-ghost" type="button" data-st-print>Protokoll</button>${r.sehtest_nr ? '<button class="btn btn-sm btn-ghost" type="button" data-st-again>Neuer Sehtest (neue Nr.)</button>' : ""}${r.sehtest_nr && !r.sehtest_void_at ? '<button class="btn btn-sm btn-ghost" type="button" data-st-void style="color:var(--danger)">Ausschuss</button>' : ""}</div>
        ${discountControls(r)}
        <div class="att-btns" style="margin-top:10px"><button class="btn btn-sm btn-ghost" type="button" data-att-del style="color:var(--danger)">✕ Schüler komplett löschen (z. B. doppelt eingetragen)</button></div></details>`}
    </div>`;
  }
  // Doppelt im selben Kurs? (gleiche E-Mail oder gleicher Name + Geburtsdatum)
  const dupTag = r => attRegs.some(x => x.id !== r.id && x.course_id === r.course_id && x.status !== "storniert" && samePerson(x, r))
    ? ' <span class="chip no" style="font-size:.75rem;padding:2px 8px">⚠ doppelt?</span>' : "";
  ["att-section", "att-unchecked"].forEach(id => $(id).addEventListener("toggle", ev => {
    const d = ev.target.closest && ev.target.closest("details[data-more]");
    if (d) d.open ? attMoreOpen.add(d.dataset.more) : attMoreOpen.delete(d.dataset.more);
  }, true));
  const attWords = () => $("att-filter").value.toLowerCase().split(/\s+/).filter(Boolean);
  const attPeople = c => {
    const words = attWords();
    return attRegs.filter(r => r.course_id === c.id && (r.status !== "storniert" || lateCancel(r))
      && words.every(w => `${r.first_name} ${r.last_name}`.toLowerCase().includes(w))).sort(byName);
  };
  // Kurs absagen, Absage aufheben, Teilnehmer informieren (in Anwesenheit und Teilnehmerliste)
  function courseTools(c) {
    const off = c.status === "abgesagt";
    const withMail = attRegs.filter(r => r.course_id === c.id && r.email && r.status !== "storniert").length;
    return off
      ? `<div class="att-row" data-course="${c.id}"><span class="small"><strong>Abgesagt${c.cancel_reason ? ": " + esc(c.cancel_reason) : ""}</strong>${c.cancel_notified_at ? ` · informiert am ${shortDay(c.cancel_notified_at)}` : ""}</span>
          <div class="att-btns">${withMail && !c.cancel_notified_at ? `<button class="btn btn-sm" type="button" data-course-act="notify">Teilnehmer informieren (${withMail})</button>` : ""}
          <button class="btn btn-sm btn-ghost" type="button" data-course-act="reopen">Absage aufheben</button></div></div>`
      : `<details class="att-print" data-course="${c.id}"><summary>🖨 Für den ganzen Kurs drucken … (oder oben auf „🖨 Drucken“)</summary>
          <div class="att-btns" style="padding:8px 0">
            <button class="btn btn-sm" type="button" data-course-print="dokumentation">Dokumentation (§ 68 FeV)</button>
            <button class="btn btn-sm" type="button" data-course-print="datenblatt">Teilnehmerdatenblätter (alle, mit Dokumentation)</button>
            <button class="btn btn-sm" type="button" data-course-print="protokolle">Sehtest-Protokolle (alle)</button>
            <button class="btn btn-sm" type="button" data-course-print="bescheinigung">Bescheinigungen (alle)</button>
            <button class="btn btn-sm" type="button" data-course-print="quittung">Quittungen (Bar)</button>
            <button class="btn btn-sm" type="button" data-course-print="rechnung">Rechnungen (PayPal/Überweisung)</button>
            <button class="btn btn-sm" type="button" data-course-print="teilnehmerliste">Teilnehmerliste</button>
          </div></details>
        <div class="att-row" data-course="${c.id}"><button class="btn btn-sm" type="button" data-course-act="list">🖨 Teilnehmerliste mit Preisen &amp; Unterschriften</button>
          <button class="btn btn-sm btn-teal" type="button" data-course-act="add">+ Schüler nachträglich eintragen</button>
          <button class="btn btn-sm btn-ghost" type="button" data-course-act="cancel">Kurs absagen</button></div>`;
  }
  // ---------- Kurstag: drei Seiten – Anwesenheit, Sehtest, Bezahlung ----------
  let attTab = (() => { try { return localStorage.getItem("ehfy-att-tab") || "anwesenheit"; } catch (e) { return "anwesenheit"; } })();
  const isST = r => r.package === "komplett" || r.sehtest_only || !!r.sehtest_nr || r.sehtest_passed != null;
  const nameBlock = (r, extra = "", noCard) => `<div class="att-name">${noCard ? `${esc(r.first_name)} ${esc(r.last_name)}` : kkName(r, `${esc(r.first_name)} ${esc(r.last_name)}`)}${lateCancel(r) ? ' <span class="small muted">(zu spät abgesagt)</span>' : ""}${dupTag(r)}
      <span class="small muted" style="display:block;font-weight:400">geb. ${birthText(r.birth_date)}${extra}</span>${absent(r) ? "" : debtTag(r)}</div>`;
  // Anwesenheit: da / nicht da, Sehtest ja / nein
  // Per QR-Code am Kurstag selbst eingetragen und unterschrieben = da (keine Anwesenheit nötig)
  const qrHere = r => !!r.checkin_at && r.status === "teilgenommen" && (() => { const c = attById[r.course_id]; return !c || localDate(new Date(r.checkin_at)) >= dayOf(c.starts_at); })();
  function rowAtt(r) {
    const late = lateCancel(r), away = absent(r);
    return `<div class="att-row" data-att="${r.id}">${nameBlock(r)}
      ${late ? "" : qrHere(r) ? '<div class="att-btns"><span class="chip ok">✓ da – selbst eingetragen und unterschrieben (QR-Code)</span></div>' : `<div class="att-btns">
        <button class="btn btn-sm btn-ghost att-btn ${r.status === "teilgenommen" ? "on-yes" : ""}" type="button" data-mark="teilgenommen" aria-pressed="${r.status === "teilgenommen"}">✓ Da</button>
        <button class="btn btn-sm btn-ghost att-btn ${r.status === "nicht_erschienen" ? "on-no" : ""}" type="button" data-mark="nicht_erschienen" aria-pressed="${r.status === "nicht_erschienen"}">✗ Nicht da</button></div>`}
      ${away ? `<div class="att-fee">${feeControls(r)}</div><div class="att-btns"><button class="btn btn-sm btn-ghost" type="button" data-att-free style="color:var(--danger)">Rechtzeitig abgesagt – ohne Gebühr löschen</button></div>` : pkgRow(r) + payOnly(r) + (ehBtn(r) ? `<div class="att-chips">${ehBtn(r)}</div>` : "")}
      ${away ? "" : `<details class="att-more" data-more="${r.id}" ${attMoreOpen.has(r.id) ? "open" : ""}><summary class="small">Daten ändern, löschen …</summary>
        ${qrHere(r) ? '<div class="att-btns"><button class="btn btn-sm btn-ghost" type="button" data-mark="nicht_erschienen">Doch nicht da</button></div>' : ""}
        <div class="att-btns"><button class="btn btn-sm" type="button" data-reg-edit>✎ Daten ändern (Name, Adresse, Geburtsdatum …)</button><button class="btn btn-sm btn-ghost" type="button" data-att-del style="color:var(--danger)">✕ Schüler komplett löschen (z. B. doppelt eingetragen)</button></div></details>`}
    </div>`;
  }
  // Sehtest: antippen öffnet den Sehtest (Ausweis, bezahlt, Test, Protokoll)
  function rowST(r) {
    let state;
    if (r.sehtest_void_at) state = '<span class="chip">Ausschuss</span>';
    else if (r.sehtest_passed === true) state = `<span class="chip ok">bestanden · Nr. ${esc(r.sehtest_nr || "–")}</span>`;
    else if (r.sehtest_passed === false) state = `<span class="chip no">nicht bestanden${r.sehtest_nr ? " · Nr. " + esc(r.sehtest_nr) : ""}</span>`;
    else state = `<span class="chip">${stStarted(r) ? "angefangen" : "offen"}</span>`;
    const cert = r.sehtest_passed === true && r.sehtest_nr && !r.sehtest_void_at
      ? `<button class="chip-btn ${r.sehtest_issued_at ? "on" : ""}" type="button" data-st-issued aria-pressed="${!!r.sehtest_issued_at}">📄 ${r.sehtest_issued_at ? "Sehtest-Bescheinigung geschrieben ✓" : "Sehtest-Bescheinigung schreiben ›"}</button>` : "";
    return `<div class="att-row" data-att="${r.id}">
      <button class="st-pick" type="button" data-st-run>${nameBlock(r, `${r.sehtest_id_no ? ` · Ausweis-Nr. ${esc(r.sehtest_id_no)}` : ' · <span style="color:var(--danger)">Ausweis-Nr. fehlt</span>'}`, true)}<span class="st-pick-go">${r.sehtest_passed != null ? "Öffnen ›" : "Sehtest ›"}</span></button>
      <div class="att-chips">${state}${isPaid(r) ? `<span class="chip ok">✓ ${esc(payLabel(r.payment_method))}</span>` : unpaidTag(r, null, "chip no")}${cert}
        <button class="btn btn-sm btn-ghost" type="button" data-st-print>Protokoll</button>
        ${r.sehtest_nr && !r.sehtest_void_at ? '<button class="btn btn-sm btn-ghost" type="button" data-st-again>Neuer Sehtest</button><button class="btn btn-sm btn-ghost" type="button" data-st-void style="color:var(--danger)">Ausschuss</button>' : ""}</div>
    </div>`;
  }
  // Bezahlung: Betrag, Zahlart, Teilnehmerliste, Gutschein
  function rowPay(r) {
    return `<div class="att-row" data-att="${r.id}">${nameBlock(r, ` · <strong>${eur(priceOf(r))}</strong>${r.package === "komplett" ? " (mit Sehtest)" : ""}`)}
      ${payOnly(r)}
      ${r.street && r.city ? "" : '<button class="btn btn-sm btn-ghost" type="button" data-reg-edit style="color:var(--danger)">Adresse fehlt – eintragen</button>'}
      ${companyLine(r)}
      <details class="att-more" data-more="${r.id}" ${attMoreOpen.has(r.id) ? "open" : ""}><summary class="small">Gutschein …</summary>${discountControls(r)}</details>
    </div>`;
  }
  // Ist am Kurs alles eingetragen? Dann wandert er nach unten zu „Vergangene Kurse“
  function courseOpenItems(c) {
    const people = attRegs.filter(r => r.course_id === c.id && r.status !== "storniert");
    const here = people.filter(r => r.status === "teilgenommen");
    const n = { unchecked: people.filter(r => r.status === "angemeldet").length,
      unpaid: here.filter(r => !r.payment_method).length,
      sehtest: here.filter(r => isST(r) && !r.sehtest_void_at && (r.sehtest_passed == null || (r.sehtest_passed === true && !r.sehtest_issued_at))).length };
    return n;
  }
  const openText = n => [n.unchecked && `${n.unchecked} nicht abgehakt`, n.unpaid && `${n.unpaid} nicht bezahlt`, n.sehtest && `${n.sehtest} Sehtest offen`].filter(Boolean).join(" · ");
  function attFolder(c, active) {
    const list = attPeople(c);
    const yes = list.filter(r => r.status === "teilgenommen").length, no = list.filter(absent).length;
    const open = active || attOpen.has(c.id);
    const off = c.status === "abgesagt";
    const todo = off ? "" : openText(courseOpenItems(c));
    const sub = off ? "ABGESAGT" : `${list.length} angemeldet · ${yes} da · ${no} nicht da${todo ? ` · <span style="color:var(--danger)">${todo}</span>` : " · ✓ alles erledigt"}`;
    let body = "";
    if (open) {
      if (off) body = courseTools(c) + list.map(r => `<div class="att-row"><div class="att-name">${kkName(r, `${esc(r.first_name)} ${esc(r.last_name)}`)}</div></div>`).join("");
      else if (attTab === "sehtest") {
        const st = list.filter(r => !absent(r) && isST(r)), rest = list.filter(r => !absent(r) && !isST(r));
        body = (st.length ? st.map(rowST).join("") : '<p class="small muted">Niemand mit Sehtest. Auf der Seite „Anwesenheit“ bei „Mit Sehtest“ antippen.</p>')
          + (rest.length ? `<details class="att-more" style="margin-top:10px"><summary class="small">Ohne Sehtest-Wunsch (${rest.length}) – nur bei Bedarf aufklappen</summary>
              ${rest.map(r => `<div class="att-row" data-att="${r.id}">${nameBlock(r)}<div class="att-btns"><button class="btn btn-sm btn-ghost" type="button" data-st-run>Sehtest trotzdem durchführen</button></div></div>`).join("")}</details>` : "");
      } else if (attTab === "drucken") {
        const here = list.filter(r => !absent(r));
        const b = (k, l) => `<button class="btn btn-sm" type="button" data-course-print="${k}">${l}</button>`;
        body = `<div class="print-course" data-course="${c.id}"><h4 style="margin:4px 0 8px">Für den ganzen Kurs</h4><div class="att-btns">
            ${b("dokumentation", "📄 Dokumentation (§ 68 FeV)")}${b("datenblatt", "Teilnehmerdatenblätter (alle, mit Dokumentation)")}${b("protokolle", "Sehtest-Protokolle (alle)")}
            ${b("bescheinigung", "Bescheinigungen (alle)")}${b("quittung", "Quittungen (Bar)")}${b("rechnung", "Rechnungen (PayPal/Überweisung)")}${b("teilnehmerliste", "Teilnehmerliste")}</div></div>
          <h4 style="margin:16px 0 4px">Einzeln je Schüler</h4>`
          + (here.length ? here.map(r => `<div class="att-row" data-att="${r.id}"><div class="att-name">${kkName(r, `${esc(r.first_name)} ${esc(r.last_name)}`)}<span class="small muted" style="display:block;font-weight:400">geb. ${birthText(r.birth_date)}</span></div>
            <div class="att-btns"><button class="btn btn-sm btn-ghost" type="button" data-one-print="datenblatt">Datenblatt</button><button class="btn btn-sm btn-ghost" type="button" data-one-print="bescheinigung">Bescheinigung</button>${isST(r) ? '<button class="btn btn-sm btn-ghost" type="button" data-st-print>Sehtest-Protokoll</button>' : ""}${billBtns(r, attInvs)}</div></div>`).join("")
            : '<p class="small muted">Noch niemand da.</p>');
      } else if (attTab === "bezahlung") {
        const here = list.filter(r => !absent(r));
        body = (here.length ? here.map(rowPay).join("") : '<p class="small muted">Noch niemand da.</p>') + (attWords().length ? "" : courseSummary(list, c));
      } else body = courseTools(c) + (list.length ? list.map(rowAtt).join("") : '<p class="small muted">Noch keine Anmeldungen.</p>');
    }
    return `<details class="att-folder" data-folder="${c.id}" ${open ? "open" : ""}>
      <summary>${dayText(c.starts_at)} · ${esc(c.location)} <small>${sub}</small></summary>
      <div class="att-body">${body}</div></details>`;
  }
  const attBody = list => (list.length ? list.map(attRow).join("") : '<p class="small muted">Noch keine Anmeldungen.</p>');
  function chanceRow(r) {
    const c = courseOf(r), f = followUp(r);
    let info, action = "";
    if (f && f.status === "teilgenommen") { info = `Kurs am ${shortDay(courseOf(f).starts_at)} absolviert.`; action = '<button class="btn btn-sm" type="button" data-fee="waive">Ausfallgebühr gutschreiben</button>'; }
    else if (f && f.status === "nicht_erschienen") { info = `Auch am ${shortDay(courseOf(f).starts_at)} nicht erschienen → 2 Ausfallgebühren.`; action = r.email ? `<button class="btn btn-sm" type="button" data-fee="both">Rechnung über 2 Ausfallgebühren senden (${2 * FEE} €)</button>` : '<span class="small muted">Keine E-Mail hinterlegt</span>'; }
    else if (f) { info = `Angemeldet für ${shortDay(courseOf(f).starts_at)}.`; action = '<button class="btn btn-sm" type="button" data-fee="came">✓ Ist gekommen</button><button class="btn btn-sm btn-ghost" type="button" data-fee="notcame" style="color:var(--danger)">✗ Nicht gekommen</button>'; }
    else if (localDate(new Date()) > r.chance_until) { info = `Frist am ${shortDay(r.chance_until)} abgelaufen, nicht angemeldet.`; action = `<button class="btn btn-sm" type="button" data-fee="bill">Rechnung ${FEE} € senden</button>`; }
    else { info = `Frist bis ${shortDay(r.chance_until)}.`; }
    return `<div class="att-row" data-att="${r.id}"><div class="att-name">${kkName(r, `${esc(r.first_name)} ${esc(r.last_name)}`)} <span class="small muted">(Kurs ${shortDay(c.starts_at)})</span></div><div class="att-fee"><span class="small">${info}</span> ${action}</div>${feeActs(r, action.includes('data-fee="waive"') ? ["paid", "unpaid", "done"] : ["paid", "waive", "unpaid", "done"])}</div>`;
  }
  // Alle Knöpfe zum Klären einer Ausfallgebühr in einer Leiste (je nach Stand die passenden)
  const FEE_BTN = {
    paid: '<button class="btn btn-sm" type="button" data-fee="paid">✓ Bezahlt</button>',
    waive: '<button class="btn btn-sm btn-ghost" type="button" data-fee="waive">Kulanz – gutschreiben</button>',
    unpaid: '<button class="btn btn-sm btn-ghost" type="button" data-fee="unpaid" style="color:var(--danger)">✗ Nicht bezahlt</button>',
    done: '<button class="btn btn-sm btn-ghost" type="button" data-fee="done">Erledigt, aus der Liste</button>',
    tochance: '<button class="btn btn-sm btn-ghost" type="button" data-fee="tochance">Auf zweite Chance umstellen</button>',
    reopen: '<button class="btn btn-sm btn-ghost" type="button" data-fee="reopen">↺ Wieder offen</button>',
    free: '<button class="btn btn-sm btn-ghost" type="button" data-att-free style="color:var(--danger)">Rechtzeitig abgesagt – ohne Gebühr löschen</button>'
  };
  // Welche Knöpfe zur Ausfallgebühr passen (wie auf der Seite „Ausfallgebühren“)
  const feeKeys = r => ["bezahlt", "erlassen", "erledigt"].includes(r.fee_state) ? ["reopen"]
    : r.fee_state === "unbezahlt" ? ["paid", "waive", "done", "reopen"]
    : r.fee_state === "rechnung" ? ["paid", "waive", "tochance", "unpaid", "done"]
    : r.fee_state === "chance" ? ["paid", "waive", "unpaid", "done"]
    : ["paid", "waive", "done", "free"];
  const feeActs = (r, keys) => `<div class="att-btns fee-acts" style="margin-top:6px">${keys.map(k => FEE_BTN[k]).join("")}</div>`;
  async function renderAttendance() {
    // Nicht neu aufbauen, solange du in einem Feld tippst
    if (document.activeElement && document.activeElement.matches("#att-section input[data-discount],#att-section input[data-discount-note]")) return;
    let [regsAll] = await Promise.all([db.listAllRegistrations()]);
    // Einmalig: Wer schon einen bestätigten Sehtest hat, aber (QR/von Hand) noch „Ohne Sehtest“ steht → „Mit Sehtest“
    try {
      if (!localStorage.getItem("ehfy-pkgfix-2")) {
        localStorage.setItem("ehfy-pkgfix-2", "1");
        const fix = regsAll.filter(r => !r.sehtest_only && r.package !== "komplett" && r.sehtest_passed != null && !r.sehtest_void_at && r.status !== "storniert"
          && r.course_id && (attById[r.course_id] || courses.find(c => c.id === r.course_id)) && localDate(new Date((courses.find(c => c.id === r.course_id) || {}).starts_at || 0)) >= "2026-11-14");
        for (const r of fix) await db.updateRegistration(r.id, { package: "komplett" });
        if (fix.length) regsAll = await db.listAllRegistrations();
      }
    } catch (e) { /* nicht schlimm */ }
    attRegs = regsAll;
    attById = Object.fromEntries(courses.map(c => [c.id, c]));
    // Vorhandene Belege (für „Quittung 26-04 öffnen“ statt „erstellen“)
    try { const from = localDate(new Date(Date.now() - 60 * 864e5)); attInvs = await db.invoicesForRegistrations(regsAll.filter(r => { const c = attById[r.course_id]; return c && dayOf(c.starts_at) >= from; }).map(r => r.id)); } catch (e) { attInvs = []; }
    const today = localDate(new Date());
    // Die Anwesenheit zeigt nur den Kurstag. Abgehakt wird danach unter „Termine“.
    // Oben: heute und vergangene Kurse (ab Neustart 14.11.2026), bei denen noch etwas fehlt.
    // Ist alles eingetragen, rutscht der Kurs nach unten zu „Vergangene Kurse“.
    const SINCE = "2026-11-14";
    const past = courses.filter(c => { const k = localDate(new Date(c.starts_at)); return k < today && k >= SINCE && c.status !== "abgesagt"; })
      .sort((a, b) => b.starts_at.localeCompare(a.starts_at));
    const pending = c => openText(courseOpenItems(c)) !== "";
    const folders = [...courses.filter(c => localDate(new Date(c.starts_at)) === today), ...past.filter(pending)];
    const done = past.filter(c => !pending(c));
    const next = courses.filter(c => localDate(new Date(c.starts_at)) > today && c.status !== "abgesagt").sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0];
    document.querySelectorAll("#att-tabs [data-att-tab]").forEach(b => b.classList.toggle("active", b.dataset.attTab === attTab));
    $("att-cards").innerHTML = (folders.length ? folders.map(c => attFolder(c, true)).join("")
      : `<p class="muted">Heute ist kein Kurs.${next ? ` Nächster Kurs: <strong>${dayText(next.starts_at)} in ${esc(next.location)}</strong>.` : ""}</p>`)
      + (done.length ? `<h3 class="start-h" style="margin:22px 0 8px">Vergangene Kurse (alles erledigt)</h3>${done.map(c => attFolder(c, false)).join("")}` : "");
    // Ältere Kurse ohne Häkchen: stehen unter „Termine“, bis ✓ Da oder ✗ Nicht da gesetzt ist
    const unchecked = attRegs.filter(r => r.status === "angemeldet" && courseOf(r)
      && courseOf(r).status !== "abgesagt" && localDate(new Date(courseOf(r).starts_at)) < today)
      .sort((a, b) => courseOf(b).starts_at.localeCompare(courseOf(a).starts_at));
    uncheckedCount = unchecked.length;
    $("att-unchecked").innerHTML = unchecked.length ? `<details class="card att-card" style="margin-bottom:18px"><summary><strong>Noch nicht abgehakt (${unchecked.length})</strong> <span class="small muted">– bitte eintragen, wer da war</span></summary>
      ${unchecked.slice(0, 40).map(r => `<div class="small muted" style="margin-top:8px">Kurs ${shortDay(courseOf(r).starts_at)} · ${esc(courseOf(r).location)}</div>${attRow(r)}`).join("")}</details>` : "";
    renderFees();
    renderStart();
  }

  // ---------- Rubrik „Ausfallgebühren“: wer nicht da war, bis bezahlt oder erledigt ----------
  function renderFees() {
    const today = localDate(new Date());
    const past = r => courseOf(r) && localDate(new Date(courseOf(r).starts_at)) < today;
    // Verpasster Nachholtermin steht bei der laufenden zweiten Chance (ein Knopf für beide), nicht doppelt
    const notYet = attRegs.filter(r => absent(r) && past(r) && !r.fee_state && !followUpOf(r) && !chanceBefore(r));
    const chances = attRegs.filter(r => r.fee_state === "chance" && courseOf(r));
    const bills = attRegs.filter(r => r.fee_state === "rechnung" && courseOf(r) && !twinFirst(r));
    const unpaid = attRegs.filter(r => r.fee_state === "unbezahlt" && courseOf(r) && !twinFirst(r));
    const total = notYet.length + chances.length + bills.length;
    feeTotal = total;
    $("nav-more-btn").innerHTML = `<span class="dots" aria-hidden="true">•••</span>Mehr${total ? ` <span class="nav-badge">${total}</span>` : ""}`;
    const tab = document.querySelector('#main-tabs [data-view="gebuehren"]');
    if (tab) tab.innerHTML = `Ausfallgebühren${total ? ` <span class="nav-badge">${total}</span>` : ""}`;
    const byDay = (a, b) => courseOf(b).starts_at.localeCompare(courseOf(a).starts_at);
    const closed = attRegs.filter(r => ["bezahlt", "erlassen", "erledigt"].includes(r.fee_state) && courseOf(r) && !twinFirst(r));
    const twinNote = r => { const x = missedBefore(r); return x && x.fee_state === r.fee_state && r.fee_state ? ` <span class="small muted">+ Kurs ${shortDay(courseOf(x).starts_at)} · 2 Ausfallgebühren (${2 * FEE} €)</span>` : ""; };
    const row = (r, inner, keys) => `<div class="att-row" data-att="${r.id}"><div class="att-name">${kkName(r, `${esc(r.first_name)} ${esc(r.last_name)}`)} <span class="small muted">(Kurs ${shortDay(courseOf(r).starts_at)})</span>${twinNote(r)}</div><div class="att-fee">${inner}${r.fee_state ? ' <button class="btn btn-sm btn-ghost" type="button" data-mails>✉ Gesendete Schreiben</button>' : ""}</div>${feeActs(r, keys)}</div>`;
    const section = (title, hint, list, html) => `<article class="card att-card" style="margin-bottom:14px"><h3 style="margin-top:0">${title} (${list.length})</h3><p class="small muted" style="margin:0 0 6px">${hint}</p>${list.length ? list.sort(byDay).map(html).join("") : '<p class="small muted">Niemand.</p>'}</article>`;
    $("fee-list").innerHTML =
      section("Rechnung gesendet – Zahlung offen", "Wenn bezahlt ist: „Bezahlt“ drücken. Dann verschwindet die Person aus der Liste, und die Rechnung steht auf bezahlt.", bills,
        r => row(r, feeControls(r), missedBefore(r) ? ["paid", "waive", "unpaid", "done"] : ["paid", "waive", "tochance", "unpaid", "done"]))
      + section("Zweite Chance läuft", "Die Person darf sich innerhalb der Frist für einen neuen Kurs anmelden.", chances, r => chanceRow(r).replace('<div class="att-fee">', `<div class="att-fee">`))
      + section("Nicht erschienen – noch nicht angeschrieben", "Rechnung oder zweite Chance per E-Mail senden. Ohne E-Mail-Adresse: anrufen und danach „Erledigt“.", notYet,
        r => row(r, feeControls(r), ["paid", "waive", "done", "free"]))
      + `<details class="card att-card" style="margin-bottom:14px"><summary><strong>Nicht bezahlt (${unpaid.length})</strong> <span class="small muted">– aus der Liste genommen, bleibt aber vermerkt</span></summary>
          <p class="small muted" style="margin:6px 0">Meldet sich die Person wieder an, siehst du am Kurstag bei ihr „⚠ Offene Ausfallgebühr“. Dann kannst du das Geld vor Ort kassieren und hier „Doch bezahlt“ drücken.</p>
          ${unpaid.length ? unpaid.sort(byDay).map(r => row(r, feeControls(r), ["paid", "waive", "done", "reopen"])).join("") : '<p class="small muted">Niemand.</p>'}</details>
        <details class="card att-card" style="margin-bottom:14px"><summary><strong>Abgeschlossen (${closed.length})</strong> <span class="small muted">– bezahlt, gutgeschrieben oder erledigt</span></summary>
          <p class="small muted" style="margin:6px 0">Versehentlich abgehakt? „↺ Wieder offen“ holt die Person zurück in die offene Liste.</p>
          ${closed.length ? closed.sort(byDay).slice(0, 60).map(r => row(r, feeControls(r), ["reopen"])).join("") : '<p class="small muted">Niemand.</p>'}</details>`;
  }
  // Wurde für einen Nicht-Erschienenen schon ein Nachholtermin gebucht (ohne zweite Chance)? Dann nicht anmahnen.
  const followUpOf = r => attRegs.find(x => x.id !== r.id && x.status !== "storniert" && samePerson(x, r) && courseOf(x) && courseOf(x).starts_at > courseOf(r).starts_at);

  // Ordner: Inhalt erst beim Öffnen aufbauen, Zustand merken
  $("att-section").addEventListener("toggle", ev => {
    const box = ev.target;
    if (!box.matches || !box.matches("details[data-folder]") || attWords().length) return;
    if (box.querySelector(".att-body") && box.open && box.querySelector(".att-body").children.length) return; // schon gefüllt
    const key = box.dataset.folder;
    if (box.open) {
      if (attOpen.has(key)) return; // beim Neuaufbau bleibt alles, wie es ist
      attOpen.clear();
      attOpen.add(key);
      renderAttendance().then(() => {
        const now = document.querySelector(`details[data-folder="${key}"]`);
        if (now) { now.scrollIntoView({ block: "start" }); window.scrollBy(0, -90); }
      });
    } else attOpen.delete(key);
  }, true);
  $("att-filter").addEventListener("input", renderAttendance);
  $("att-tabs").addEventListener("click", ev => {
    const b = ev.target.closest("[data-att-tab]");
    if (!b) return;
    attTab = b.dataset.attTab;
    try { localStorage.setItem("ehfy-att-tab", attTab); } catch (e) { /* egal */ }
    renderAttendance();
  });
  $("att-section").addEventListener("change", async ev => {
    const input = discountField(ev.target);
    if (!input) return;
    input.blur();
    try { await saveDiscount(input, input.closest("[data-att]").dataset.att); await loadCourses(); }
    catch (e) { $("att-error").textContent = e.message; }
  });

  const feeDate = r => shortDay(courseOf(r).starts_at);
  // first: verpasster erster Kurs bei verpasster zweiter Chance → eine Rechnung über beide Ausfallgebühren
  async function sendFeeBill(r, first) {
    const service = localDate(new Date(courseOf(r).starts_at));
    const text = `Ausfallgebühr Erste-Hilfe-Kurs am ${feeDate(r)}\nNicht erschienen oder nicht rechtzeitig abgemeldet`;
    const items = first ? [{ text: `Ausfallgebühr Erste-Hilfe-Kurs am ${feeDate(first)}\nNicht erschienen, zweite Chance nicht genutzt`, qty: 1, price: FEE }, { text: `Ausfallgebühr Erste-Hilfe-Kurs am ${feeDate(r)}\nNachholtermin, nicht erschienen`, qty: 1, price: FEE }]
      : [{ text, qty: 1, price: FEE }];
    const found = (await db.invoicesForRegistrations([r.id])).find(i => i.type === "rechnung" && i.status !== "storniert" && String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr"));
    const inv = found || await db.createInvoice({
      type: "rechnung", registration_id: r.id, status: "offen", payment: "ueberweisung",
      issued_on: localDate(new Date()), service_date: service,
      recipient: { name: `${r.first_name} ${r.last_name}`, birth_date: r.birth_date || null, street: r.street || "", zip: r.zip || "", city: r.city || "", email: r.email },
      items
    });
    if (inv.draft) throw new Error("Die Rechnung konnte ohne Internet keine Nummer bekommen.");
    const days = cfg.documents.paymentDays;
    const body = [
      `Guten Tag ${r.first_name} ${r.last_name},`, "",
      first
        ? `Sie waren für den Erste-Hilfe-Kurs am ${feeDate(first)} angemeldet und sind nicht erschienen. Wir haben Ihnen eine zweite Chance gegeben; zum Nachholtermin am ${feeDate(r)} sind Sie ebenfalls nicht erschienen. Wie angekündigt, fällt die Ausfallgebühr deshalb für beide Termine an (2 × ${FEE},00 € = ${2 * FEE},00 €).`
        : `Sie waren für den Erste-Hilfe-Kurs am ${feeDate(r)} angemeldet, sind aber nicht erschienen oder haben sich nicht mindestens ${cfg.cancelHours} Stunden vorher abgemeldet.`, "",
      `Die Teilnehmerzahl unserer Kurse ist begrenzt. Ihr Platz war für Sie reserviert, und gegebenenfalls mussten wir andere Interessenten abweisen. Dadurch ist uns ein Nachteil entstanden. Die Ausfallgebühr von ${FEE},00 € je Termin fällt deshalb unabhängig vom Grund an, auch bei Krankheit.`, "",
      `Bitte bezahlen Sie die beigefügte Rechnung Nr. ${inv.number} innerhalb von ${days} Tagen per PayPal an ${cfg.issuer.paypal}.`, "",
      "Sollte die Zahlung nicht fristgerecht eingehen, behalten wir uns vor, rechtliche Schritte einzuleiten. Dadurch können weitere Kosten entstehen.", "",
      "Diese Rechnung wurde maschinell erstellt und ist mit der eingefügten digitalen Unterschrift gültig.", "",
      "Mit freundlichen Grüßen", cfg.issuer.owner, cfg.issuer.name, `Tel. ${cfg.issuer.phone}`
    ].join("\n");
    const bytes = await EHFYDocs.invoices([inv], await issuer(true), loadFont, days);
    const filename = `Rechnung_${inv.number}.pdf`;
    await db.sendInvoiceMail({
      invoice_id: inv.id, registration_id: r.id, kind: "Rechnung Ausfallgebühr", person: `${r.first_name} ${r.last_name}`,
      to: r.email, subject: `Rechnung ${inv.number} – ${first ? `Ausfallgebühren Erste-Hilfe-Kurse am ${feeDate(first)} und ${feeDate(r)}` : `Ausfallgebühr Erste-Hilfe-Kurs am ${feeDate(r)}`}`, text: body,
      filename, pdfBase64: await toBase64(new File([bytes], filename, { type: "application/pdf" }))
    });
    const now = new Date().toISOString();
    await db.updateRegistration(r.id, { fee_state: "rechnung", fee_state_at: now });
    if (first) await db.updateRegistration(first.id, { fee_state: "rechnung", fee_state_at: now });
  }
  async function sendChance(r, afterBill) {
    const until = new Date(); until.setDate(until.getDate() + 7);
    const untilDay = localDate(until);
    const link = new URL("anmelden.html", location.href).href;
    const body = [
      `Guten Tag ${r.first_name} ${r.last_name},`, "",
      `Sie waren für den Erste-Hilfe-Kurs am ${feeDate(r)} angemeldet, sind aber nicht erschienen oder haben sich nicht rechtzeitig abgemeldet. Normalerweise müssten Sie dafür eine Ausfallgebühr von ${FEE},00 € bezahlen.`, "",
      afterBill ? "Die Ihnen zugesandte Rechnung über die Ausfallgebühr ist storniert. Wir geben Ihnen stattdessen noch eine Chance:" : "Wir geben Ihnen noch eine Chance:", "",
      `Wenn Sie sich bis zum ${shortDay(untilDay)} für den nächsten Kurs anmelden und daran teilnehmen, bezahlen Sie nur den Betrag für den absolvierten Kurs. Die Ausfallgebühr wird Ihnen dann gutgeschrieben.`, "",
      `Zur Anmeldung: ${link}`, "",
      `Melden Sie sich nicht rechtzeitig an, wird die Ausfallgebühr von ${FEE},00 € fällig. Melden Sie sich an und erscheinen wieder nicht, müssen Sie für beide Termine bezahlen.`, "",
      "Mit freundlichen Grüßen", cfg.issuer.owner, cfg.issuer.name, `Tel. ${cfg.issuer.phone}`
    ].join("\n");
    await db.sendInvoiceMail({ to: r.email, subject: `Noch eine Chance: Ihr Erste-Hilfe-Kurs am ${feeDate(r)}`, text: body, textOnly: true,
      registration_id: r.id, kind: "Zweite Chance", person: `${r.first_name} ${r.last_name}` });
    await db.updateRegistration(r.id, { fee_state: "chance", fee_state_at: new Date().toISOString(), chance_until: untilDay });
  }
  // Knöpfe für Anwesenheit und Ausfallgebühr, in beiden Bereichen dieselben
  async function attendanceAction(target, r, err) {
    err.textContent = "";
    const mark = target.closest("[data-mark]");
    const fee = target.closest("[data-fee]");
    if (!r || (!mark && !fee)) return false;
    const btn = mark || fee;
    btn.disabled = true;
    try {
      if (fee && (fee.dataset.fee === "came" || fee.dataset.fee === "notcame")) {
        const f = followUp(r);
        if (!f) throw new Error("Nachholtermin nicht gefunden.");
        if (fee.dataset.fee === "came") {
          if (!confirm(`${r.first_name} ${r.last_name} ist am ${feeDate(f)} gekommen? Die Ausfallgebühr für den ${feeDate(r)} wird gutgeschrieben.`)) return true;
          await db.updateRegistration(f.id, { status: "teilgenommen" });
          await db.updateRegistration(r.id, { fee_state: "erlassen", fee_state_at: new Date().toISOString() });
        } else {
          if (!confirm(`${r.first_name} ${r.last_name} ist am ${feeDate(f)} auch nicht gekommen? Dann fallen 2 Ausfallgebühren an.`)) return true;
          await db.updateRegistration(f.id, { status: "nicht_erschienen" });
        }
        await loadCourses();
        return true;
      }
      if (mark) {
        const value = r.status === mark.dataset.mark ? "angemeldet" : mark.dataset.mark;
        await db.updateRegistration(r.id, { status: value });
        await window.EHFYFinance.autoTrips();
      } else if (fee.dataset.fee === "paid") {
        if (!confirm(`Ausfallgebühr von ${r.first_name} ${r.last_name} ist bezahlt?`)) return true;
        await db.updateRegistration(r.id, { fee_state: "bezahlt", fee_state_at: new Date().toISOString() });
        for (const inv of await db.invoicesForRegistrations([r.id])) {
          if (inv.type === "rechnung" && inv.status === "offen" && String(inv.items?.[0]?.text || "").startsWith("Ausfallgebühr")) await db.setInvoiceStatus(inv.id, "bezahlt");
        }
      } else if (fee.dataset.fee === "unpaid") {
        if (!confirm(`${r.first_name} ${r.last_name} hat die Ausfallgebühr nicht bezahlt? Die Person kommt aus der offenen Liste unter „Nicht bezahlt“. Meldet sie sich wieder an, wird die offene Gebühr angezeigt.`)) return true;
        await db.updateRegistration(r.id, { fee_state: "unbezahlt", fee_state_at: new Date().toISOString() });
      } else if (fee.dataset.fee === "done") {
        if (!confirm(`${r.first_name} ${r.last_name} als erledigt aus der Liste nehmen?`)) return true;
        await db.updateRegistration(r.id, { fee_state: "erledigt", fee_state_at: new Date().toISOString() });
      } else if (fee.dataset.fee === "waive") {
        if (!confirm(`Ausfallgebühr von ${r.first_name} ${r.last_name} gutschreiben (Kulanz)? Es wird nichts mehr verlangt.`)) return true;
        await db.updateRegistration(r.id, { fee_state: "erlassen", fee_state_at: new Date().toISOString() });
        // Offene Rechnung über die Ausfallgebühr: als „verzichtet“ vermerken (Nummer bleibt)
        for (const inv of await db.invoicesForRegistrations([r.id])) {
          if (inv.type === "rechnung" && inv.status === "offen" && String(inv.items?.[0]?.text || "").startsWith("Ausfallgebühr")) await db.waiveInvoice(inv.id, "Kulanz (Ausfallgebühr gutgeschrieben)");
        }
      } else if (fee.dataset.fee === "reopen") {
        if (!confirm(`${r.first_name} ${r.last_name} wieder in die offene Liste holen?`)) return true;
        const bill = (await db.invoicesForRegistrations([r.id])).find(i => i.type === "rechnung" && i.status !== "storniert" && String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr"));
        if (bill && bill.status !== "offen") await db.setInvoiceStatus(bill.id, "offen");
        await db.updateRegistration(r.id, bill ? { fee_state: "rechnung", fee_state_at: new Date().toISOString() } : { fee_state: null, fee_state_at: null });
      } else {
        if (!db.isOnline()) throw new Error("Zum Senden braucht es Internet.");
        await ensurePdf();
        if (fee.dataset.fee === "tochance") {
          if (!confirm(`Rechnung von ${r.first_name} ${r.last_name} stornieren und stattdessen die zweite Chance per E-Mail an ${r.email} senden?`)) return true;
          await sendChance(r, true);
          // Offene Ausfallgebühr-Rechnung stornieren (nicht löschen, Nummer bleibt nachvollziehbar)
          for (const inv of await db.invoicesForRegistrations([r.id])) {
            if (inv.type === "rechnung" && inv.status === "offen" && String(inv.items?.[0]?.text || "").startsWith("Ausfallgebühr")) await db.setInvoiceStatus(inv.id, "storniert");
          }
        } else if (fee.dataset.fee === "chance") {
          if (!confirm(`Zweite Chance per E-Mail an ${r.email} senden?`)) return true;
          await sendChance(r);
        } else if (fee.dataset.fee === "both") {
          // Von der zweiten Chance (erster Kurs) oder vom verpassten Nachholtermin aus
          const first = chanceBefore(r) || r, second = chanceBefore(r) ? r : followUp(r);
          if (!second) throw new Error("Nachholtermin nicht gefunden.");
          if (!confirm(`Eine Rechnung über 2 Ausfallgebühren (${2 * FEE} €) an ${second.email || first.email} senden?\nKurs ${feeDate(first)} und Nachholtermin ${feeDate(second)}.`)) return true;
          await sendFeeBill({ ...second, email: second.email || first.email }, first);
        } else {
          if (!confirm(`Rechnung über ${FEE} € an ${r.email} senden?`)) return true;
          await sendFeeBill(r);
        }
      }
      // Zwei Ausfallgebühren mit einer Rechnung: der erste Kurs geht immer mit
      if (fee && ["paid", "unpaid", "done", "waive", "reopen"].includes(fee.dataset.fee)) {
        const x = missedBefore(r);
        if (x && x.fee_state && x.fee_state !== "chance" && x.fee_state === r.fee_state) {
          const now = (await db.listAllRegistrations()).find(y => y.id === r.id);
          if (now) await db.updateRegistration(x.id, { fee_state: now.fee_state, fee_state_at: now.fee_state_at });
        }
      }
      await loadCourses();
    } catch (e) { err.textContent = e.message; }
    finally { btn.disabled = false; }
    return true;
  }
  // ---------- Kurs absagen ----------
  let cancelCourse = null;
  const reasonText = { "Zu wenig Teilnehmer": "wegen zu weniger Teilnehmer", "Krankheitsfall": "wegen eines Krankheitsfalls" };
  $("cc-no").onclick = () => $("cancel-dialog").close();
  $("cc-ok").onclick = async () => {
    const c = cancelCourse;
    $("cancel-dialog").close();
    try {
      await db.saveCourse({ ...c, status: "abgesagt", cancel_reason: $("cc-reason").value, cancel_notified_at: null });
      await window.EHFYFinance.courseCancelled(c.id);
      attOpen.add(c.id);
      await loadCourses();
    } catch (e) { $("att-error").textContent = e.message; }
  };
  async function notifyCancelled(c) {
    const list = attRegs.filter(r => r.course_id === c.id && r.email && r.status !== "storniert");
    if (!db.isOnline()) throw new Error("Zum Senden braucht es Internet.");
    if (!confirm(`Absage per E-Mail an ${list.length} Teilnehmer senden?`)) return;
    const link = new URL("anmelden.html", location.href).href;
    const day = shortDay(c.starts_at);
    let done = 0;
    try {
      for (const r of list) {
        await db.sendInvoiceMail({
          registration_id: r.id, kind: "Kursabsage", person: `${r.first_name} ${r.last_name}`,
          to: r.email, textOnly: true, subject: `Absage: Ihr Erste-Hilfe-Kurs am ${day}`,
          text: [`Guten Tag ${r.first_name} ${r.last_name},`, "",
            `leider müssen wir den Erste-Hilfe-Kurs am ${day} in ${c.location} ${reasonText[c.cancel_reason] || "absagen"}${reasonText[c.cancel_reason] ? " absagen" : ""}. Wir bitten um Entschuldigung.`, "",
            "Für Sie entstehen dadurch keine Kosten.", "",
            `Einen neuen Termin können Sie hier auswählen: ${link}`, "",
            "Mit freundlichen Grüßen", cfg.issuer.owner, cfg.issuer.name, `Tel. ${cfg.issuer.phone}`].join("\n")
        });
        done++;
      }
    } catch (e) { throw new Error(`Nur ${done} von ${list.length} E-Mails wurden gesendet. ${e.message}`); }
    await db.saveCourse({ ...c, cancel_notified_at: new Date().toISOString() });
    await loadCourses();
  }

  async function attClick(ev) {
    const errBox = $(ev.currentTarget.dataset.err || "att-error");
    const cp = ev.target.closest("[data-course-print]");
    if (cp) {
      // Eine Sorte Dokument für alle Schüler des Kurses (anwesend, nicht abgesagt)
      const c = attById[cp.closest("[data-course]").dataset.course], kind = cp.dataset.coursePrint;
      let people = attRegs.filter(r => r.course_id === c.id && r.status !== "storniert" && r.status !== "nicht_erschienen").sort(byName);
      if (kind === "quittung") people = people.filter(r => r.payment_method === "bar");
      if (kind === "rechnung") people = people.filter(r => r.payment_method === "paypal" || r.payment_method === "ueberweisung");
      if (!people.length) { errBox.textContent = kind === "quittung" ? "Niemand hat bar bezahlt." : kind === "rechnung" ? "Niemand hat per PayPal oder Überweisung bezahlt." : "Keine Schüler da."; return; }
      errBox.textContent = "";
      return runDoc(kind, people, c, msg => { errBox.textContent = msg; });
    }
    const act = ev.target.closest("[data-course-act]");
    if (act) {
      const c = attById[act.closest("[data-course]").dataset.course];
      errBox.textContent = "";
      try {
        if (act.dataset.courseAct === "cancel") {
          cancelCourse = c;
          $("cc-info").textContent = `${dayText(c.starts_at)} · ${c.location}`;
          $("cancel-dialog").showModal();
        }
        if (act.dataset.courseAct === "reopen") {
          await db.saveCourse({ ...c, status: "offen", cancel_reason: null, cancel_notified_at: null });
          await loadCourses();
        }
        if (act.dataset.courseAct === "notify") await notifyCancelled(c);
        if (act.dataset.courseAct === "add") openAdd(c);
        if (act.dataset.courseAct === "list") await printCourseList(c.id, msg => { errBox.textContent = msg; });
      } catch (e) { errBox.textContent = e.message; }
      return;
    }
    const row = ev.target.closest("[data-att]");
    if (!row) return;
    const r = attRegs.find(x => x.id === row.dataset.att) || regs.find(x => x.id === row.dataset.att);
    if (r) {
      try { if (await payClick(ev, r)) { await loadCourses(); return; } } catch (e) { errBox.textContent = e.message; return; }
    }
    if (r && ev.target.closest("[data-reg-edit]")) return openEdit(r);
    if (r && ev.target.closest("[data-bill-co]")) return billCompanyAsk(r).then(() => loadCourses()).catch(e => { errBox.textContent = e.message; });
    const bill = ev.target.closest("[data-bill]");
    if (r && bill && bill.dataset.bill === "edit") { const inv = attInvs.find(i => i.id === bill.dataset.billId); if (inv) return correctBill(inv).then(() => loadCourses()).catch(e => { errBox.textContent = e.message; }); return; }
    if (r && bill) return billAction(bill.dataset.bill, bill.dataset.billType, r, courseOf(r), () => loadCourses()).catch(e => { errBox.textContent = e.message; });
    const one = ev.target.closest("[data-one-print]");
    if (r && one) return runDoc(one.dataset.onePrint, [r], courseOf(r), msg => { errBox.textContent = msg; });
    if (r && ev.target.closest("[data-mails]")) return showMails(r.id, `${r.first_name} ${r.last_name}`).catch(e => { errBox.textContent = e.message; });
    if (r && ev.target.closest("[data-att-free]")) {
      if (!confirm(`${r.first_name} ${r.last_name} hat rechtzeitig abgesagt?\n\nDie Anmeldung wird gelöscht – keine Ausfallgebühr, keine Rechnung, keine E-Mail.`)) return;
      try { await removeRegistration(r); await loadCourses(); } catch (e) { errBox.textContent = e.message; }
      return;
    }
    if (r && ev.target.closest("[data-att-del]")) {
      const keep = protoDone(r);
      if (!confirm(`${r.first_name} ${r.last_name} wirklich komplett löschen?` + (keep
        ? "\n\nDer Sehtest ist schon abgeschlossen: Das Protokoll bleibt unter „Sehtests“ erhalten, aus dem Kurs wird die Person entfernt."
        : "\n\nDas kann nicht rückgängig gemacht werden."))) return;
      try { await removeRegistration(r); attMoreOpen.delete(r.id); await loadCourses(); } catch (e) { errBox.textContent = e.message; }
      return;
    }
    if (r && ev.target.closest("[data-st-print]")) return sehtestPdf(r, courseOf(r), msg => { errBox.textContent = msg; });
    if (r && ev.target.closest("[data-st-run]")) return openSehtest(r, courseOf(r), loadCourses).catch(e => { errBox.textContent = e.message; });
    if (r && ev.target.closest("[data-st-again]")) return againSehtest(r, loadCourses).catch(e => { errBox.textContent = e.message; });
    if (r && ev.target.closest("[data-st-nr]")) return changeNr(r).then(loadCourses).catch(e => { errBox.textContent = e.message; });
    if (r && ev.target.closest("[data-st-issued]")) return toggleIssued(r).then(loadCourses).catch(e => { errBox.textContent = e.message; });
    if (r && ev.target.closest("[data-eh-cert]")) return toggleEh(r).then(loadCourses).catch(e => { errBox.textContent = e.message; });
    if (r && ev.target.closest("[data-st-void]")) return voidAsk(r).then(loadCourses).catch(e => { errBox.textContent = e.message; });
    const stBtn = ev.target.closest("[data-st]");
    if (r && stBtn) {
      try { await handleSehtest(stBtn, r, courseOf(r)); await loadCourses(); } catch (e) { errBox.textContent = e.message; }
      return;
    }
    await attendanceAction(ev.target, r, errBox);
  }
  ["att-section", "att-unchecked", "fee-list", "p-tools", "p-rows"].forEach(id => $(id).addEventListener("click", attClick));

  // ---------- Schülerdatenbank: alle Anmeldungen aller Kurse, je Person zusammengefasst ----------
  let studentRegs = [], studentCourses = {};
  const dayOf = iso => (iso ? localDate(new Date(iso)) : "");
  const birthText = d => (d ? new Date(d + "T12:00").toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }) : "–");
  // Sehtest: eigenes Datum, sonst bei Komplettpaket der Kurstag
  const sehtestDay = (r, c) => {
    if (r.sehtest_none) return "";
    if (r.sehtest_on) return r.sehtest_on;
    if (r.package === "komplett" && r.status === "teilgenommen" && c) return dayOf(c.starts_at);
    return "";
  };
  // Einträge aus der Schülerkartei ohne angelegten Kurs (WordPress): nur Datum
  const courseFor = r => studentCourses[r.course_id] || (r.legacy_course_date
    ? { id: null, virtual: true, starts_at: new Date(`${r.legacy_course_date}T10:00:00`).toISOString(), ends_at: new Date(`${r.legacy_course_date}T17:30:00`).toISOString(), location: "Ort unbekannt", status: "offen" }
    : null);
  let studentInvs = [];
  const sentDate = i => new Date(i.sent_at).toLocaleDateString("de-DE");
  // Rechnung per E-Mail gesendet? Deutlich sichtbar beim Schüler
  function billInfo(entries) {
    const ids = new Set(entries.map(r => r.id));
    const mine = studentInvs.filter(i => ids.has(i.registration_id) && !i.draft && (i.type === "rechnung" || i.sent_at))
      .sort((a, b) => String(b.issued_on).localeCompare(String(a.issued_on)));
    if (!mine.length) return "";
    return `<div><label>Rechnung</label>${mine.map(i => {
      const art = i.type === "quittung" ? "Quittung" : "Rechnung", paid = i.status === "bezahlt" ? " · ✓ bezahlt" : i.type === "rechnung" && i.status === "offen" ? " · noch offen" : "";
      return i.sent_at
        ? `<div class="qi-row"><span class="qi-mail">✉ ${art} ${esc(i.number)} per E-Mail gesendet am ${sentDate(i)}</span><span class="small muted">an ${esc(i.sent_to || "")}${paid}</span><button class="btn btn-sm btn-ghost" type="button" data-show-mail="${i.id}" data-reg="${i.registration_id || ""}" data-who="${esc(billName(i))}">📄 Text ansehen</button></div>`
        : `<div class="qi-row"><span>${art} ${esc(i.number)} erstellt – <strong>nicht</strong> per E-Mail gesendet</span><span class="small muted">${paid.replace(" · ", "")}</span></div>`;
    }).join("")}</div>`;
  }
  async function loadStudents() {
    const [regsAll, list] = await Promise.all([db.listAllRegistrations(), db.listCourses()]);
    studentRegs = regsAll;
    studentCourses = Object.fromEntries(list.map(c => [c.id, c]));
    studentInvs = await db.invoicesForRegistrations(regsAll.map(r => r.id)).catch(() => []);
    renderStudents();
  }
  function renderStudents() {
    if (document.activeElement && document.activeElement.matches("#sc-list input")) return;
    const words = $("sc-search").value.toLowerCase().split(/\s+/).filter(Boolean);
    const people = new Map();
    for (const r of studentRegs) {
      const c = courseFor(r);
      const hay = [r.first_name, r.last_name, birthText(r.birth_date), r.email, r.phone, c && c.location, r.sehtest_nr].join(" ").toLowerCase();
      if (!words.every(w => hay.includes(w))) continue;
      const key = `${r.last_name}|${r.first_name}|${r.birth_date || ""}`.toLowerCase();
      if (!people.has(key)) people.set(key, []);
      people.get(key).push(r);
    }
    const when = r => { const c = courseFor(r); return c ? c.starts_at : ""; };
    const sorted = [...people.values()].map(l => l.sort((a, b) => when(b).localeCompare(when(a))))
      .sort((a, b) => when(b[0]).localeCompare(when(a[0])));
    $("sc-count").textContent = `${sorted.length} ${sorted.length === 1 ? "Person" : "Personen"} · Stand vom letzten Synchronisieren`;
    const limit = 100;
    $("sc-list").innerHTML = sorted.length ? sorted.slice(0, limit).map(entries => {
      const p = entries[0];
      return `<article class="sc-person">
        <h3>${kkName(p, `${esc(p.last_name)}, ${esc(p.first_name)}`)}${studentInvs.some(i => i.sent_at && i.type === "rechnung" && entries.some(r => r.id === i.registration_id)) ? ' <span class="mail-badge">✉ Rechnung gesendet</span>' : ""}</h3>
        <p class="small muted" style="margin:2px 0 0">geb. ${birthText(p.birth_date)}${p.email ? ` · <a href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : ""}${p.phone ? ` · <a href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : ""}</p>
        ${quickInfo(entries)}
        ${entries.map(r => studentEntry(r)).join("")}
      </article>`;
    }).join("") + (sorted.length > limit ? `<p class="muted small">Es werden die neuesten ${limit} angezeigt. Bitte die Suche genauer eingeben.</p>` : "")
      : '<p class="muted">Keine Schüler gefunden.</p>';
    // Eigene Spalte: abgeschlossene Sehtest-Protokolle (auch von gelöschten Schülern)
    const protos = studentRegs.filter(r => protoDone(r) && words.every(w => [r.first_name, r.last_name, birthText(r.birth_date), r.sehtest_nr, r.sehtest_on && birthText(r.sehtest_on)].join(" ").toLowerCase().includes(w)))
      .sort((a, b) => String(b.sehtest_on || "").localeCompare(String(a.sehtest_on || "")));
    $("sc-protos").innerHTML = `<h3 style="margin:0 0 8px">Sehtest-Protokolle <span class="small muted">(${protos.length})</span></h3>` + (protos.length ? protos.slice(0, 100).map(r => `<div class="sc-proto" data-proto-id="${r.id}">
        <div><strong>${r.sehtest_nr ? "Nr. " + esc(r.sehtest_nr) : "ohne Nr."}</strong> · ${kkName(r, `${esc(r.last_name)}, ${esc(r.first_name)}`)}<br>
        <span class="small muted">${r.sehtest_on ? birthText(r.sehtest_on) : ""} · ${r.sehtest_passed === true ? "bestanden" : r.sehtest_passed === false ? "nicht bestanden" : "hochgeladen"}${r.sehtest_only && !r.course_id ? " · nur Sehtest" : ""}</span></div>
        <button class="btn btn-sm btn-ghost" type="button" data-proto-open>Protokoll</button></div>`).join("") : '<p class="small muted">Keine Protokolle gefunden.</p>');
  }
  $("sc-list").addEventListener("click", ev => {
    const b = ev.target.closest("[data-qi-proto]");
    if (!b) return;
    ev.stopPropagation();
    const r = studentRegs.find(x => x.id === b.dataset.qiProto);
    if (r) sehtestPdf(r, courseFor(r), m => { $("sc-error").textContent = m; });
  }, true);
  $("sc-protos").addEventListener("click", ev => {
    const b = ev.target.closest("[data-proto-open]");
    if (!b) return;
    const r = studentRegs.find(x => x.id === b.closest("[data-proto-id]").dataset.protoId);
    if (!r) return;
    const show = m => { $("sc-error").textContent = m; };
    if (r.sehtest_passed == null && r.protocol_added_on) {
      const win = openTab();
      return db.getTemplate(`protokolle/${r.id}`).then(async bytes => showPdf(new Uint8Array(await new Response(bytes).arrayBuffer()), `Sehtest-Protokoll_${r.last_name}_${r.first_name}.pdf`, win)).catch(e => { if (win) win.close(); show(e.message); });
    }
    sehtestPdf(r, courseFor(r), show);
  });
  // Andere Kurstage zur Auswahl (letzte 60 und nächste 120 Tage, dazu der aktuelle)
  function moveOptions(cur) {
    const from = Date.now() - 60 * 864e5, to = Date.now() + 120 * 864e5;
    const list = courses.filter(x => x.id === cur.id || (x.status !== "abgesagt" && new Date(x.starts_at) >= from && new Date(x.starts_at) <= to));
    return list.map(x => `<option value="${x.id}"${x.id === cur.id ? " selected" : ""}>${dayText(x.starts_at)} · ${esc(x.location)}</option>`).join("");
  }
  // Auskunft auf einen Blick (z. B. für Straßenverkehrsamt / Ersatzbescheinigung): Kurs gemacht? Sehtest, Ergebnis, Sehhilfe, Protokoll
  const AID_TEXT = { ohne: "ohne Sehhilfe", brille: "mit Brille", linse: "mit Kontaktlinsen" };
  function quickInfo(entries) {
    // Je Kurs der richtige Stand: teilgenommen nur nach „Da“, nicht teilgenommen nur nach ausdrücklich „Nicht da“
    const today = localDate(new Date());
    const kurs = entries.filter(r => { const c = courseFor(r); return c && !c.virtual; }).map(r => {
      const c = courseFor(r), d = dayOf(c.starts_at), dt = birthText(d);
      if (c.status === "abgesagt") return `<span class="muted">Kurs am ${dt} abgesagt</span>`;
      if (r.status === "teilgenommen") return `<span class="qi-ok">✓ ${dt}</span>`;
      if (r.status === "nicht_erschienen") return `<span class="qi-no">✗ nicht teilgenommen (${dt})</span>`;
      if (r.status === "storniert") return `<span class="muted">abgemeldet (${dt})</span>`;
      return d >= today ? `<span>angemeldet für ${dt}</span>` : `<span class="muted">${dt} – noch nicht abgehakt</span>`;
    });
    const seh = entries.filter(r => r.sehtest_passed != null && !r.sehtest_void_at).sort((a, b) => String(b.sehtest_on || "").localeCompare(String(a.sehtest_on || "")));
    const sehHtml = seh.length ? seh.map(r => `<div class="qi-row"><span class="${r.sehtest_passed ? "qi-ok" : "qi-no"}">${r.sehtest_passed ? "✓ bestanden" : "✗ nicht bestanden"}</span>
        <span>${AID_TEXT[aidKind(r)] || (r.sehtest_aid ? "mit Sehhilfe" : r.sehtest_aid === false ? "ohne Sehhilfe" : "")}</span>
        <span class="small muted">${r.sehtest_nr ? "Nr. " + esc(r.sehtest_nr) + " · " : ""}${r.sehtest_on ? birthText(r.sehtest_on) : ""}</span>
        <button class="btn btn-sm btn-ghost" type="button" data-qi-proto="${r.id}">Protokoll öffnen</button></div>`).join("")
      : '<span class="muted">kein Sehtest</span>';
    return `<div class="quick-info">
      <div><label>Erste-Hilfe-Kurs</label>${kurs.length ? `<strong>${kurs.join("<br>")}</strong>` : '<span class="muted">kein Kurs</span>'}</div>
      <div><label>Sehtest</label>${sehHtml}</div>${billInfo(entries)}</div>`;
  }
  // Schülerkarte: Oben steht die Auskunft (Kurs, Sehtest, Ergebnis). Hier nur noch, was man tun kann – ohne Wiederholungen.
  // Selten Gebrauchtes (Kurstag ändern, Papier-Protokoll, Nummer, Gutschein, Löschen) liegt unter „Mehr …“.
  const scMoreOpen = new Set();
  function studentEntry(r) {
    const c = courseFor(r);
    const off = r.status === "storniert" || !c || c.status === "abgesagt";
    const head = c ? `${dayText(c.starts_at)} · ${esc(c.location)}${c.virtual ? " · nur angemeldet" : c.status === "abgesagt" ? " · Kurs abgesagt" : ""}`
      : r.sehtest_only ? "Nur Sehtest, kein Kurs" : "Termin gelöscht";
    const runLabel = r.sehtest_passed != null ? "Sehtest ansehen / ändern" : stRunLabel(r);
    return `<div class="sc-entry" data-reg="${r.id}">
      <div class="sc-head"><strong>${head}</strong>${r.status === "storniert" ? ' <span class="small muted">(storniert)</span>' : ""}</div>
      ${!off && !c.virtual ? `<div class="att-btns">
        <button class="btn btn-sm btn-ghost att-btn ${r.status === "teilgenommen" ? "on-yes" : ""}" type="button" data-mark="teilgenommen" aria-pressed="${r.status === "teilgenommen"}">✓ Da</button>
        <button class="btn btn-sm btn-ghost att-btn ${r.status === "nicht_erschienen" ? "on-no" : ""}" type="button" data-mark="nicht_erschienen" aria-pressed="${r.status === "nicht_erschienen"}">✗ Nicht da</button>
      </div>` : ""}
      ${c && !c.virtual && absent(r) ? `<div class="att-fee"><span class="small"><strong>Ausfallgebühr:</strong></span> ${feeControls(r)}${r.fee_state ? ' <button class="btn btn-sm btn-ghost" type="button" data-mails>✉ Gesendete Schreiben</button>' : ""}</div>${feeActs(r, feeKeys(r))}` : ""}
      ${!off && !c.virtual && !absent(r) ? `${r.sehtest_only ? "" : pkgRow(r)}<div class="small" style="margin:6px 0 2px">Betrag: <strong>${eur(priceOf(r))}</strong>${r.discount ? ` <span class="muted">(Gutschein − ${eur(r.discount)}${r.discount_note ? ": " + esc(r.discount_note) : ""})</span>` : ""}</div>${payOnly(r, studentInvs)}` : ""}
      ${!off && ehBtn(r) ? `<div class="att-chips">${ehBtn(r)}</div>` : ""}
      ${isST(r) ? `<div class="btn-row"><button class="btn btn-sm" type="button" data-st-run>${runLabel}</button>${issuedBtn(r)}</div>` : ""}
      ${off ? "" : `<div class="btn-row">
        ${absent(r) ? "" : `<button class="btn btn-sm btn-ghost" type="button" data-sc-print="bescheinigung">Bescheinigung</button>
        <button class="btn btn-sm btn-ghost" type="button" data-sc-print="datenblatt">Datenblatt</button>
        ${billBtns(r, studentInvs)}`}
        ${absent(r) ? "" : ["rechnung", "quittung"].filter(t => studentInvs.some(i => i.registration_id === r.id && i.type === t && !i.draft && i.status !== "storniert" && !String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr"))).map(t => `<button class="btn btn-sm btn-ghost" type="button" data-sc-mail="${t}">✉ ${t === "rechnung" ? "Rechnung" : "Quittung"} (erneut) per E-Mail senden</button>`).join("")}
        <button class="btn btn-sm" type="button" data-reg-edit>✎ Daten ändern</button>
        ${r.fee_state || r.email ? '<button class="btn btn-sm btn-ghost" type="button" data-mails>✉ Gesendete Schreiben</button>' : ""}
      </div>`}
      <details class="sc-more" data-scmore="${r.id}" ${scMoreOpen.has(r.id) ? "open" : ""}><summary class="small">Mehr … (Kurstag ändern, Papier-Protokoll, Nummer, Gutschein, Löschen)</summary>
        <div class="sc-facts">
          ${c && !c.virtual ? `<div><label for="sc-mv-${r.id}">Kurstag ändern</label><select id="sc-mv-${r.id}" data-sc-move>${moveOptions(c)}</select></div>` : ""}
          ${r.checkin_at ? `<div><label>Datenblatt</label><span class="small">✍ selbst eingetragen und unterschrieben (QR-Code) am ${birthText(r.checkin_at.slice(0, 10))}</span></div>` : ""}
          <div><label>Papier-Protokoll (eingescannt)</label>${r.protocol_added_on ? `<span class="small">hochgeladen am ${birthText(r.protocol_added_on)}</span><br><button class="btn btn-sm btn-ghost" type="button" data-proto="print">Ansehen / drucken</button> <button class="btn btn-sm btn-ghost" type="button" data-proto="remove">Entfernen</button>` : `<button class="btn btn-sm btn-ghost" type="button" data-proto="add">Papier-Protokoll hochladen</button>`}</div>
        </div>
        ${isST(r) ? "" : '<div class="btn-row"><button class="btn btn-sm btn-ghost" type="button" data-st-run>Sehtest trotzdem durchführen (kein Sehtest-Wunsch)</button></div>'}
        ${r.sehtest_nr ? '<div class="btn-row"><button class="btn btn-sm btn-ghost" type="button" data-st-nr>Protokoll-Nr. ändern</button><button class="btn btn-sm btn-ghost" type="button" data-st-again>Neuer Sehtest (neue Nr.)</button></div>' : ""}
        ${off ? "" : companyLine(r)}
        ${off ? "" : '<div class="btn-row"><button class="btn btn-sm btn-ghost" type="button" data-sc-mail="rechnung">✉ Rechnung per E-Mail senden (auch an Betrieb)</button><button class="btn btn-sm btn-ghost" type="button" data-sc-mail="quittung">✉ Quittung per E-Mail senden</button></div>'}
        ${off ? "" : discountControls(r)}
        <div style="margin-top:8px"><button class="btn btn-sm btn-ghost" type="button" data-sc-del style="color:var(--danger)">✕ Aus der Liste löschen</button></div>
      </details>
    </div>`;
  }
  document.addEventListener("toggle", ev => {
    const d = ev.target;
    if (d && d.dataset && d.dataset.scmore) d.open ? scMoreOpen.add(d.dataset.scmore) : scMoreOpen.delete(d.dataset.scmore);
  }, true);
  // Anmeldung löschen. Hat die Person den Sehtest abgeschlossen (oder ein hochgeladenes Protokoll),
  // bleibt das Protokoll erhalten: Der Eintrag wird zu „nur Sehtest“ und steht weiter unter Sehtests.
  const protoDone = r => (r.sehtest_passed != null && !r.sehtest_void_at) || !!r.protocol_added_on;
  async function keepProtocolOnly(r, c) {
    c = c || attById[r.course_id] || studentCourses[r.course_id] || null;
    await db.updateRegistration(r.id, {
      course_id: null, sehtest_only: true, status: "teilgenommen", on_list: false,
      sehtest_on: r.sehtest_on || (c ? dayOf(c.starts_at) : localDate(new Date())), sehtest_none: false
    });
  }
  async function removeRegistration(r) {
    if (protoDone(r)) return keepProtocolOnly(r);
    if (r.protocol_added_on) await db.removeTemplate(`protokolle/${r.id}`);
    await db.deleteRegistration(r.id);
  }
  // Das Suchfeld oben führt von überall direkt zu den Schülern
  $("sc-search").addEventListener("input", () => {
    if ($("students-view").classList.contains("hidden") && $("sc-search").value.trim()) {
      document.querySelector('#main-tabs [data-view="schueler"]').click();
    } else renderStudents();
  });
  const protocolKey = id => `protokolle/${id}`;
  let protoFor = null;
  // Fotos werden zur PDF, damit jedes Protokoll gleich gedruckt werden kann
  async function protocolPdf(file) {
    if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return file;
    if (!/^image\/(jpeg|png)$/.test(file.type)) throw new Error("Bitte eine PDF-Datei oder ein Foto (JPG oder PNG) wählen.");
    await ensurePdf();
    const { PDFDocument } = window.PDFLib;
    const pdf = await PDFDocument.create();
    const bytes = await file.arrayBuffer();
    const img = file.type === "image/png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
    const page = pdf.addPage([595.28, 841.89]);
    const scale = Math.min(555 / img.width, 800 / img.height, 1);
    page.drawImage(img, { x: (595.28 - img.width * scale) / 2, y: (841.89 - img.height * scale) / 2, width: img.width * scale, height: img.height * scale });
    return new File([await pdf.save()], "protokoll.pdf", { type: "application/pdf" });
  }
  $("sc-file").addEventListener("change", async ev => {
    const file = ev.target.files[0];
    ev.target.value = "";
    if (!file || !protoFor) return;
    $("sc-error").textContent = "";
    try {
      await db.saveTemplate(protocolKey(protoFor), await protocolPdf(file));
      await db.updateRegistration(protoFor, { protocol_added_on: localDate(new Date()) });
      await loadStudents();
    } catch (e) { $("sc-error").textContent = e.message; }
  });
  const scShow = msg => { $("sc-error").textContent = msg; };
  $("sc-list").addEventListener("change", ev => studentChange(ev, loadStudents, scShow));
  async function studentChange(ev, refresh, show) {
    const disc = discountField(ev.target);
    if (disc) {
      disc.blur();
      try { await saveDiscount(disc, disc.closest("[data-reg]").dataset.reg); await refresh(); }
      catch (e) { show(e.message); }
      return;
    }
    const mv = ev.target.closest("select[data-sc-move]");
    if (mv) {
      const r = studentRegs.find(x => x.id === mv.closest("[data-reg]").dataset.reg), to = courses.find(x => x.id === mv.value);
      if (!r || !to || to.id === r.course_id) return;
      if (!confirm(`${r.first_name} ${r.last_name} auf ${dayText(to.starts_at)} (${to.location}) verschieben?`)) { mv.value = r.course_id; return; }
      try { await db.updateRegistration(r.id, { course_id: to.id }); await refresh(); await loadCourses(); }
      catch (e) { show(e.message); }
      return;
    }
    const input = ev.target.closest("input[data-sehtest]");
    if (!input) return;
    const id = input.closest("[data-reg]").dataset.reg;
    input.blur();
    try {
      await db.updateRegistration(id, input.value ? { sehtest_on: input.value, sehtest_none: false } : { sehtest_on: null, sehtest_none: true });
      await refresh();
    } catch (e) { show(e.message); }
  }
  $("sc-list").addEventListener("click", ev => studentClick(ev, loadStudents, scShow));
  async function studentClick(ev, loadStudents, show) {
    const box = ev.target.closest("[data-reg]");
    if (!box) return;
    const r = studentRegs.find(x => x.id === box.dataset.reg);
    if (!r) return;
    // Zahlung, Teilnehmerliste, mit/ohne Sehtest, Erste-Hilfe-Bescheinigung
    try { if (await payClick(ev, r)) { await loadStudents(); return; } } catch (e) { show(e.message); return; }
    if (ev.target.closest("[data-eh-cert]")) return toggleEh(r).then(loadStudents).catch(e => show(e.message));
    if (ev.target.closest("[data-mails]")) return showMails(r.id, `${r.first_name} ${r.last_name}`).catch(e => show(e.message));
    if (ev.target.closest("[data-att-free]")) {
      if (!confirm(`${r.first_name} ${r.last_name} hat rechtzeitig abgesagt?\n\nDie Anmeldung wird gelöscht – keine Ausfallgebühr, keine Rechnung, keine E-Mail.`)) return;
      try { await removeRegistration(r); await loadStudents(); } catch (e) { show(e.message); }
      return;
    }
    if (ev.target.closest("[data-st-print]")) return sehtestPdf(r, courseFor(r), show);
    if (ev.target.closest("[data-st-run]")) return openSehtest(r, courseFor(r), loadStudents).catch(e => show(e.message));
    if (ev.target.closest("[data-st-again]")) return againSehtest(r, loadStudents).catch(e => show(e.message));
    if (ev.target.closest("[data-st-nr]")) return changeNr(r).then(loadStudents).catch(e => show(e.message));
    if (ev.target.closest("[data-st-issued]")) return toggleIssued(r).then(loadStudents).catch(e => show(e.message));
    if (ev.target.closest("[data-st-void]")) return voidAsk(r).then(loadStudents).catch(e => show(e.message));
    const stBtn = ev.target.closest("[data-st]");
    if (stBtn) {
      try { await handleSehtest(stBtn, r, courseFor(r)); await loadStudents(); } catch (e) { show(e.message); }
      return;
    }
    if (ev.target.closest("[data-mark],[data-fee]")) {
      await attendanceAction(ev.target, r, { set textContent(v) { show(v); } });
      await loadStudents();
      return;
    }
    const bill = ev.target.closest("[data-bill]");
    if (bill && bill.dataset.bill === "edit") { const inv = studentInvs.find(i => i.id === bill.dataset.billId); if (inv) return correctBill(inv).then(() => loadStudents()).catch(e => show(e.message)); return; }
    if (bill) return billAction(bill.dataset.bill, bill.dataset.billType, r, courseFor(r), () => loadStudents()).catch(e => show(e.message));
    const mailKind = ev.target.closest("[data-sc-mail]");
    if (mailKind) {
      return (async () => {
        await ensurePdf();
        const [inv] = await billsForOne(mailKind.dataset.scMail, r, courseFor(r));
        if (!inv) return;
        await sendBill({ ...inv, recipient: { ...inv.recipient, email: inv.recipient.email || r.email || "" } });
      })().catch(e => show(e.message));
    }
    const printKind = ev.target.closest("[data-sc-print]");
    if (printKind) return runDoc(printKind.dataset.scPrint, [r], courseFor(r), show);
    if (ev.target.closest("[data-reg-edit]")) return openEdit(r);
    if (ev.target.closest("[data-bill-co]")) return billCompanyAsk(r).then(() => loadStudents()).catch(e => show(e.message));
    if (ev.target.closest("[data-sc-del]")) {
      if (!confirm(`${r.first_name} ${r.last_name} endgültig aus der Liste löschen?${protoDone(r) ? "\n\nDas Sehtest-Protokoll bleibt erhalten (unter Sehtests)." : ""}`)) return;
      try { await removeRegistration(r); await loadStudents(); } catch (e) { show(e.message); }
      return;
    }
    const proto = ev.target.closest("[data-proto]");
    if (!proto) return;
    show("");
    if (proto.dataset.proto === "add") { protoFor = r.id; $("sc-file").click(); return; }
    if (proto.dataset.proto === "print") {
      const win = openTab();
      try {
        const bytes = await db.getTemplate(protocolKey(r.id));
        if (!bytes) throw new Error("Das Protokoll konnte nicht geladen werden.");
        showPdf(bytes, `Protokoll_${r.last_name}_${r.first_name}.pdf`, win);
      } catch (e) { if (win) win.close(); show(e.message); }
      return;
    }
    if (proto.dataset.proto === "remove") {
      if (!confirm(`Protokoll von ${r.first_name} ${r.last_name} endgültig entfernen?`)) return;
      try {
        await db.removeTemplate(protocolKey(r.id));
        await db.updateRegistration(r.id, { protocol_added_on: null });
        await loadStudents();
      } catch (e) { show(e.message); }
    }
  }

  // ---------- Karteikarte: Tipp auf einen Namen (egal wo) öffnet alles zu dieser Person ----------
  // Gleiche Inhalte und Knöpfe wie die Schülerkarte: Kurs, Da/Nicht da, Zahlung, Betrag, Belege (erstellen, öffnen,
  // per E-Mail senden, korrigieren), Bescheinigungen, Sehtest und Protokoll, Ausfallgebühr/Kulanz, Daten ändern.
  let kkId = null;
  const kkShow = msg => { const e = $("kk-error"); if (e) e.textContent = msg; };
  async function kkLoad() {
    const [regsAll, list] = await Promise.all([db.listAllRegistrations(), db.listCourses()]);
    studentRegs = regsAll;
    studentCourses = Object.fromEntries(list.map(c => [c.id, c]));
    studentInvs = await db.invoicesForRegistrations(regsAll.map(r => r.id)).catch(() => []);
  }
  const personKey = r => `${r.last_name}|${r.first_name}|${r.birth_date || ""}`.toLowerCase().trim();
  function kkRender() {
    const r = studentRegs.find(x => x.id === kkId);
    if (!r) { $("kk-body").innerHTML = '<p class="muted">Dieser Eintrag ist nicht mehr vorhanden.</p>'; return; }
    const when = x => { const c = courseFor(x); return c ? c.starts_at : ""; };
    const entries = studentRegs.filter(x => personKey(x) === personKey(r)).sort((a, b) => when(b).localeCompare(when(a)));
    const addr = [r.street, [r.zip, r.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    $("kk-title").textContent = `${r.last_name}, ${r.first_name}`;
    $("kk-body").innerHTML = `<p class="small" style="margin:0 0 4px">geb. <strong>${birthText(r.birth_date)}</strong>${r.email ? ` · <a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : ' · <span class="muted">keine E-Mail</span>'}${r.phone ? ` · <a href="tel:${esc(r.phone)}">${esc(r.phone)}</a>` : ""}</p>
      <p class="small" style="margin:0 0 8px">${addr ? esc(addr) : '<span style="color:var(--danger)">Adresse fehlt</span>'} <button class="btn btn-sm btn-ghost" type="button" data-kk-edit="${r.id}">✎ Daten ändern</button></p>
      ${kkGlance(r)}
      <details class="kk-more"><summary class="small"><strong>Verlauf: alle Kurse, Sehtests und Belege dieser Person</strong></summary>${quickInfo(entries)}</details>
      <h4 class="kk-h">Ändern und erledigen</h4>
      ${[r, ...entries.filter(x => x.id !== r.id)].map(x => `<article class="sc-person kk-entry">${studentEntry(x)}</article>`).join("")}`;
  }
  // „Auf einen Blick“: Kurs, Teilnahme, Sehtest, bezahlt (wie, wann), Bescheinigungen
  function kkGlance(r) {
    const c = courseFor(r), day = v => v ? birthText(String(v).slice(0, 10)) : "";
    const ok = t => `<span class="qi-ok">✓ ${t}</span>`, no = t => `<span class="qi-no">✗ ${t}</span>`;
    const isFee = i => String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr");
    const invs = studentInvs.filter(i => i.registration_id === r.id && !i.draft && i.status !== "storniert" && !isFee(i));
    const bill = invs.find(i => i.type === "rechnung"), rec = invs.find(i => i.type === "quittung");
    const kurs = c && !c.virtual ? `${dayText(c.starts_at)} · ${esc(c.location)}${c.status === "abgesagt" ? " · <strong>abgesagt</strong>" : ""}` : r.sehtest_only ? "nur Sehtest, kein Kurs" : c ? `angemeldet für ${birthText(r.legacy_course_date)}` : "–";
    const past = c && !c.virtual && new Date(c.starts_at) < new Date();
    const teil = r.status === "teilgenommen" ? ok("teilgenommen") : r.status === "nicht_erschienen" ? no("nicht erschienen") : r.status === "storniert" ? no("abgemeldet") : past ? "<span>noch nicht abgehakt</span>" : "<span>angemeldet</span>";
    // Sehtest mit Ergebnis: antippen öffnet direkt das Protokoll; Sehhilfe gleich dabei
    const aid = AID_TEXT[aidKind(r)] || (r.sehtest_aid ? "mit Sehhilfe" : r.sehtest_aid === false ? "ohne Sehhilfe" : "");
    const proto = html => `<button type="button" class="kk-proto" data-qi-proto="${r.id}" title="Protokoll öffnen">${html}<span class="kk-proto-go">📄 Protokoll ›</span></button>`;
    const seh = r.sehtest_void_at ? "<span>Ausschuss</span>"
      : r.sehtest_passed === true ? proto(ok(`bestanden${aid ? ` <strong>${aid}</strong>` : ""}${r.sehtest_nr ? ` · Nr. <strong>${esc(r.sehtest_nr)}</strong>` : ""}${r.sehtest_on ? ` · ${day(r.sehtest_on)}` : ""}`))
      : r.sehtest_passed === false ? proto(no(`nicht bestanden${aid ? ` (${aid})` : ""}${r.sehtest_nr ? ` · Nr. ${esc(r.sehtest_nr)}` : ""}${r.sehtest_on ? ` · ${day(r.sehtest_on)}` : ""}`))
      : isST(r) ? "<span>gebucht, noch nicht gemacht</span>" : '<span class="muted">kein Sehtest</span>';
    const st = billState(r, studentInvs);
    const when = (bill && bill.paid_on) || (rec && rec.issued_on);
    const paid = absent(r) ? '<span class="muted">– (nicht teilgenommen)</span>'
      : isPaid(r, studentInvs) ? ok(`bezahlt · ${esc(payLabel(r.payment_method))}${when ? ` am ${day(when)}` : ' <span class="muted">(Datum nicht erfasst)</span>'} · ${eur(priceOf(r))}${rec ? ` · Quittung ${esc(rec.number)}` : bill ? ` · Rechnung ${esc(bill.number)}` : ""}`)
      : st === "offen" ? no(`nicht bezahlt – Rechnung ${esc(bill.number)} offen seit ${day(bill.issued_on)} · ${eur(priceOf(r))}`)
      : st === "verzichtet" ? no(`verzichtet${bill && bill.waive_note ? " (" + esc(bill.waive_note) + ")" : ""}`)
      : no(`nicht bezahlt · ${eur(priceOf(r))}`);
    const eh = r.sehtest_only ? '<span class="muted">– (nur Sehtest)</span>' : r.eh_cert_at ? ok(`geschrieben am ${day(r.eh_cert_at)}`) : r.status === "teilgenommen" ? no("noch nicht geschrieben") : '<span class="muted">–</span>';
    const stc = r.sehtest_passed === true && !r.sehtest_void_at ? proto(r.sehtest_issued_at ? ok(`geschrieben am ${day(r.sehtest_issued_at)}${r.sehtest_nr ? ` · Nr. ${esc(r.sehtest_nr)}` : ""}`) : no("noch nicht geschrieben")) : '<span class="muted">–</span>';
    const fee = absent(r) ? `<div><label>Ausfallgebühr</label>${r.fee_state === "bezahlt" ? ok("bezahlt") : r.fee_state === "erlassen" ? ok("gutgeschrieben (Kulanz)") : r.fee_state === "erledigt" ? "<span>erledigt</span>" : r.fee_state === "rechnung" ? no("Rechnung gesendet, offen") : r.fee_state === "chance" ? `<span>zweite Chance bis ${day(r.chance_until)}</span>` : r.fee_state === "unbezahlt" ? no("nicht bezahlt") : no("noch nicht angeschrieben")}</div>` : "";
    return `<div class="kk-glance">
      <div><label>Kurs</label><strong>${kurs}</strong></div>
      <div><label>Teilgenommen</label>${teil}</div>
      <div><label>Sehtest</label>${seh}</div>
      <div><label>Bezahlt</label>${paid}</div>
      <div><label>EH-Bescheinigung</label>${eh}</div>
      <div><label>Sehtest-Bescheinigung</label>${stc}</div>${fee}
    </div>`;
  }
  async function kkRefresh() { await kkLoad(); kkRender(); }
  function kkDialog() {
    let d = $("kk-dialog");
    if (d) return d;
    d = document.createElement("dialog");
    d.id = "kk-dialog"; d.className = "kk-dlg";
    d.innerHTML = `<div class="kk-bar"><h3 id="kk-title" style="margin:0"></h3><button class="btn btn-sm btn-ghost" type="button" id="kk-x">✕ Schließen</button></div>
      <p class="form-error" id="kk-error" role="alert"></p><div id="kk-body"></div>`;
    document.body.appendChild(d);
    $("kk-x").onclick = () => d.close();
    closeOutside(d, () => d.close());
    // Protokoll aus der Auskunft oben
    d.addEventListener("click", ev => {
      const b = ev.target.closest("[data-qi-proto]");
      if (!b) return;
      ev.stopPropagation();
      const r = studentRegs.find(x => x.id === b.dataset.qiProto);
      if (r) sehtestPdf(r, courseFor(r), kkShow);
    }, true);
    d.addEventListener("click", ev => {
      const ed = ev.target.closest("[data-kk-edit]");
      if (ed) { const r = studentRegs.find(x => x.id === ed.dataset.kkEdit); if (r) openEdit(r); return; }
      kkShow("");
      studentClick(ev, kkRefresh, kkShow);
    });
    d.addEventListener("change", ev => studentChange(ev, kkRefresh, kkShow));
    d.addEventListener("close", () => { kkId = null; refreshViews(); });
    // Nach „Daten ändern“ die Karte gleich auffrischen
    $("reg-dialog").addEventListener("close", () => { if (kkId && d.open) kkRefresh().catch(e => kkShow(e.message)); });
    return d;
  }
  async function openCard(id) {
    const d = kkDialog();
    kkId = id;
    kkShow("");
    $("kk-body").innerHTML = '<p class="muted">Wird geladen …</p>';
    if (!d.open) d.showModal();
    try { await kkLoad(); kkRender(); } catch (e) { kkShow(e.message); }
  }
  // ---------- Schnellsuche auf jeder Seite: Vorname, Nachname oder Sehtest-Nr. → Karteikarte ----------
  const kkNorm = t => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss");
  let kkAll = [], kkHits = [], kkSel = 0;
  async function kkSearch() {
    const q = kkNorm($("kk-q").value.trim()), box = $("kk-results");
    if (q.length < 2) { box.classList.add("hidden"); $("kk-q").setAttribute("aria-expanded", "false"); return; }
    if (!kkAll.length) kkAll = await db.listAllRegistrations().catch(() => []);
    const words = q.split(/\s+/).filter(Boolean);
    const people = new Map();
    for (const r of kkAll) {
      const raw = `${r.first_name} ${r.last_name} ${r.sehtest_nr || ""} ${r.sehtest_void_nr || ""}`;
      // „Müller“ findet man mit „müller“, „muller“ und „mueller“
      const hay = `${kkNorm(raw)} ${kkNorm(raw.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue"))}`;
      if (!words.every(w => hay.includes(w))) continue;
      const key = personKey(r), c = courses.find(x => x.id === r.course_id), when = c ? c.starts_at : r.sehtest_on || r.legacy_course_date || "";
      const p = people.get(key);
      if (!p || String(when) > String(p.when)) people.set(key, { r, when, c, nrs: [...new Set([...(p ? p.nrs : []), r.sehtest_nr].filter(Boolean))] });
      else if (r.sehtest_nr && !p.nrs.includes(r.sehtest_nr)) p.nrs.push(r.sehtest_nr);
    }
    kkHits = [...people.values()].sort((a, b) => String(b.when).localeCompare(String(a.when))).slice(0, 12);
    kkSel = 0;
    box.innerHTML = kkHits.length ? kkHits.map((h, i) => `<button type="button" class="kk-hit${i === kkSel ? " sel" : ""}" role="option" data-hit="${i}">
        <strong>${esc(h.r.last_name)}, ${esc(h.r.first_name)}</strong>
        <span class="small muted">${h.r.birth_date ? "geb. " + birthText(h.r.birth_date) : ""}${h.c ? ` · Kurs ${shortDay(h.c.starts_at)}` : h.r.sehtest_only ? " · nur Sehtest" : ""}${h.nrs.length ? ` · Sehtest-Nr. ${h.nrs.map(esc).join(", ")}` : ""}</span></button>`).join("")
      : '<p class="small muted" style="margin:8px 12px">Niemand gefunden.</p>';
    box.classList.remove("hidden"); $("kk-q").setAttribute("aria-expanded", "true");
  }
  function kkPick(i) {
    const h = kkHits[i];
    if (!h) return;
    $("kk-results").classList.add("hidden"); $("kk-q").setAttribute("aria-expanded", "false");
    openCard(h.r.id);
  }
  $("kk-q").addEventListener("focus", () => { kkAll = []; if ($("kk-q").value.trim()) kkSearch(); });
  $("kk-q").addEventListener("input", () => kkSearch());
  $("kk-q").addEventListener("keydown", ev => {
    const box = $("kk-results");
    if (ev.key === "Escape") { box.classList.add("hidden"); return; }
    if (ev.key === "Enter") { ev.preventDefault(); kkPick(kkSel); return; }
    if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && kkHits.length) {
      ev.preventDefault();
      kkSel = (kkSel + (ev.key === "ArrowDown" ? 1 : kkHits.length - 1)) % kkHits.length;
      box.querySelectorAll(".kk-hit").forEach((b, i) => b.classList.toggle("sel", i === kkSel));
    }
  });
  $("kk-results").addEventListener("click", ev => { const b = ev.target.closest("[data-hit]"); if (b) kkPick(Number(b.dataset.hit)); });
  document.addEventListener("click", ev => { if (!ev.target.closest(".kk-search")) $("kk-results").classList.add("hidden"); });

  // Überall: Namen mit data-card öffnen die Karteikarte (vor allen anderen Klicks dieser Zeile)
  document.addEventListener("click", ev => {
    const n = ev.target.closest("[data-card]");
    if (!n) return;
    ev.preventDefault(); ev.stopPropagation();
    openCard(n.dataset.card);
  }, true);
  document.addEventListener("keydown", ev => {
    const n = ev.target.closest && ev.target.closest("[data-card]");
    if (n && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); openCard(n.dataset.card); }
  });

  // ---------- Reiter „Sehtests“: alle Sehtests mit Nummer und Datum, Personen nur für den Sehtest ----------
  let seRegs = [], seCourses = {}, seOld = false;
  const seOpen = new Set(), seShut = new Set();
  const seCourse = r => seCourses[r.course_id] || null;
  // Gehört in die Sehtest-Liste: gebucht, nur Sehtest oder schon angefangen
  const seRelevant = r => r.sehtest_only || r.package === "komplett" || r.sehtest_nr || r.sehtest_passed != null
    || (r.sehtest_marks && Object.keys(r.sehtest_marks).length) || sehtestDay(r, seCourse(r));
  async function showNextNr() {
    $("se-next-msg").textContent = "";
    try {
      const next = await db.getNextSehtestNr();
      $("se-next").value = next || "";
      $("se-next-info").textContent = next ? `Der nächste bestätigte Sehtest bekommt die Nummer ${next}.` : `Noch keine Startnummer eingestellt. Ohne Startnummer: ${await draftNr()}.`;
    } catch (e) { $("se-next-info").textContent = "Die nächste Nummer kann nur mit Internet angezeigt werden."; }
  }
  $("se-next-save").onclick = async () => {
    const nr = $("se-next").value.trim();
    $("se-next-msg").textContent = "";
    if (!nr) { $("se-next-msg").textContent = "Bitte eine Nummer eintragen."; return; }
    if (!confirm(`Ab jetzt bekommt der nächste bestätigte Sehtest die Nummer ${nr}, danach geht es fortlaufend weiter. Speichern?`)) return;
    try { await db.setNextSehtestNr(nr); await showNextNr(); $("se-next-msg").textContent = "✓ Gespeichert."; }
    catch (e) { $("se-next-msg").textContent = e.message; }
  };
  async function loadSehtests() {
    showNextNr();
    const [regsAll, list] = await Promise.all([db.listAllRegistrations(), db.listCourses()]);
    seCourses = Object.fromEntries(list.map(c => [c.id, c]));
    // Auch die übrigen Kursteilnehmer laden: Sie stehen im Ordner unter „Weitere“, falls jemand spontan den Sehtest macht
    seRegs = regsAll.filter(r => r.status !== "storniert" && (seRelevant(r) || seCourse(r)));
    renderSehtests();
  }
  function seRow(r) {
    const c = seCourse(r), state = sehtestState(r), day = sehtestDay(r, c);
    return `<article class="se-row" data-se="${r.id}">
        <div class="se-nr">${r.sehtest_nr ? esc(r.sehtest_nr) : '<span class="muted">ohne Nr.</span>'}</div>
        <div class="se-who"><strong>${kkName(r, `${esc(r.last_name)}, ${esc(r.first_name)}`)}</strong><br><span class="small muted">geb. ${birthText(r.birth_date)}${r.sehtest_id_no ? ` · Ausweis-Nr. ${esc(r.sehtest_id_no)}` : ""}${r.package === "komplett" ? " · Sehtest gebucht" : ""}${r.payment_method ? ` · bezahlt (${esc(payLabel(r.payment_method))})` : ""}</span></div>
        <div class="se-day small">${day ? birthText(day) : "–"}</div>
        <div class="se-res small ${r.sehtest_passed === true ? "ok" : r.sehtest_passed === false ? "no" : ""}">${r.sehtest_void_at ? "" : state || "noch offen"}${issuedTag(r)}</div>
        <div class="se-act"><button class="btn btn-sm" type="button" data-st-run>${stRunLabel(r)}</button>
          <button class="btn btn-sm btn-ghost" type="button" data-st-print>Protokoll drucken</button>${issuedBtn(r)}
          ${r.sehtest_nr ? '<button class="btn btn-sm btn-ghost" type="button" data-st-nr>Nr. ändern</button><button class="btn btn-sm btn-ghost" type="button" data-st-again>Neuer Sehtest (neue Nr.)</button>' : ""}
          ${r.sehtest_only && !protoDone(r) ? '<button class="btn btn-sm btn-ghost" type="button" data-se-del style="color:var(--danger)">Löschen</button>' : ""}</div>
      </article>`;
  }
  // Ordner: ein Kurs (Kursdatum) oder ein Tag mit Personen nur für den Sehtest
  function seGroups(list) {
    const today = localDate(new Date()), map = new Map();
    for (const r of list) {
      const c = seCourse(r), day = c ? dayOf(c.starts_at) : (sehtestDay(r, null) || "");
      const key = c ? c.id : `nur-${day}`;
      if (!map.has(key)) map.set(key, { key, c, day, main: [], more: [] });
      map.get(key)[seRelevant(r) ? "main" : "more"].push(r);
    }
    // Kurse ohne Sehtest-Buchung nur zeigen, wenn heute Kurs ist (für spontane Sehtests)
    const groups = [...map.values()].filter(g => g.main.length || g.day === today);
    const now = groups.filter(g => g.day >= today).sort((a, b) => a.day.localeCompare(b.day) || (a.c ? 0 : 1));
    const past = groups.filter(g => g.day < today).sort((a, b) => b.day.localeCompare(a.day));
    return { now, past, today };
  }
  function seFolder(g, open) {
    const done = g.main.filter(r => r.sehtest_passed != null), ok = g.main.filter(r => r.sehtest_passed === true).length;
    const title = g.c ? `${dayText(g.c.starts_at)} · ${esc(g.c.location)}${g.c.status === "abgesagt" ? " · ABGESAGT" : ""}`
      : `Nur Sehtest · ${g.day ? dayText(g.day + "T12:00") : "ohne Datum"}`;
    const info = `${g.main.length} Sehtest${g.main.length === 1 ? "" : "s"} · ${ok} bestanden${done.length - ok ? ` · ${done.length - ok} nicht bestanden` : ""}${g.main.length - done.length ? ` · ${g.main.length - done.length} offen` : ""}`;
    return `<details class="att-folder se-folder" data-se-folder="${g.key}" ${open ? "open" : ""}>
      <summary>${title} <small>${info}</small></summary>
      <div class="att-body">${open ? seFolderBody(g) : ""}</div></details>`;
  }
  function seFolderBody(g) {
    const main = g.main.slice().sort(byName), more = g.more.slice().sort(byName);
    return `<div class="se-list">${main.length ? main.map(seRow).join("") : '<p class="small muted">Niemand hat den Sehtest gebucht.</p>'}</div>
      ${more.length ? `<details class="se-more"${seSearching() ? " open" : ""}><summary class="small">Weitere Kursteilnehmer ohne gebuchten Sehtest (${more.length})</summary><div class="se-list">${more.map(seRow).join("")}</div></details>` : ""}`;
  }
  const seWords = () => $("se-search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const seSearching = () => seWords().length > 0;
  let seLast = { now: [], past: [] };
  function renderSehtests() {
    const words = seWords();
    const day = r => sehtestDay(r, seCourse(r)) || "";
    const list = seRegs.filter(r => {
      const c = seCourse(r);
      const hay = [r.first_name, r.last_name, r.sehtest_nr, birthText(r.birth_date), r.phone, r.email, day(r) && birthText(day(r)), c && birthText(dayOf(c.starts_at)), c && c.location].join(" ").toLowerCase();
      return words.every(w => hay.includes(w));
    });
    const relevant = list.filter(seRelevant);
    $("se-count").textContent = `${relevant.length} ${relevant.length === 1 ? "Sehtest" : "Sehtests"} · nach Kurstag in Ordnern. Ordner antippen, dann nacheinander testen.`;
    const { now, past, today } = seGroups(list);
    seLast = { now, past };
    // Offen: heutiger Kurs; beim Suchen alle Treffer
    const isOpen = g => words.length > 0 || seOpen.has(g.key) || (g.day === today && !seShut.has(g.key));
    const pastShown = words.length || seOld ? past : past.slice(0, 12);
    $("se-list").innerHTML = (now.length || past.length)
      ? (now.length ? `<h3 class="se-head">Heute und demnächst</h3>${now.map(g => seFolder(g, isOpen(g))).join("")}` : "")
        + (pastShown.length ? `<h3 class="se-head">Frühere Kurse</h3>${pastShown.map(g => seFolder(g, isOpen(g))).join("")}` : "")
        + (pastShown.length < past.length ? `<button class="btn btn-ghost" type="button" data-se-old>Ältere Kurse zeigen (${past.length - pastShown.length})</button>` : "")
      : `<p class="muted">${words.length ? "Nichts gefunden." : "Noch keine Sehtests."}</p>`;
  }
  // Ordner beim Öffnen füllen und Zustand merken
  $("se-list").addEventListener("toggle", ev => {
    const f = ev.target.closest && ev.target.closest("[data-se-folder]");
    if (!f || ev.target !== f) return;
    const key = f.dataset.seFolder;
    if (f.open) { seOpen.add(key); seShut.delete(key); } else { seOpen.delete(key); seShut.add(key); }
    if (f.open) {
      const g = [...seLast.now, ...seLast.past].find(x => x.key === key);
      if (g) f.querySelector(".att-body").innerHTML = seFolderBody(g);
    }
  }, true);
  $("se-search").addEventListener("input", renderSehtests);
  let seId = null; // gelesene Ausweisdaten für die neue Person
  $("se-new").onclick = () => { seId = null; $("se-idinfo").innerHTML = ""; $("se-form").classList.remove("hidden"); $("se-first").focus(); };
  $("se-scan").onclick = () => scanId($("se-idinfo"), res => {
    seId = res;
    $("se-first").value = res.firstName; $("se-last").value = res.lastName;
    if (res.birth) $("se-birth").value = res.birth;
    return `Übernommen: ${esc(res.firstName)} ${esc(res.lastName)} · geb. ${res.birth ? birthText(res.birth) : "?"} · Ausweis-Nr. ${esc(res.docNumber)}. Bitte die Namen kurz prüfen: Umlaute stehen im Ausweis als AE/OE/UE, und einzelne Buchstaben können falsch gelesen sein.`;
  });
  $("se-cancel").onclick = () => { $("se-form").reset(); $("se-form").classList.add("hidden"); };
  $("se-form").addEventListener("submit", async ev => {
    ev.preventDefault();
    $("se-error").textContent = "";
    const first = $("se-first").value.trim(), last = $("se-last").value.trim();
    if (!first || !last) { $("se-error").textContent = "Bitte Vor- und Nachnamen eintragen."; return; }
    try {
      const row = await db.addRegistration({
        course_id: null, first_name: first, last_name: last, birth_date: $("se-birth").value || null,
        phone: $("se-phone").value.trim() || null, email: $("se-mail").value.trim() || null,
        street: $("se-street").value.trim() || null, zip: $("se-zip").value.trim() || null, city: $("se-city").value.trim() || null,
        package: "kurs", sehtest_only: true, sehtest_on: localDate(new Date()), sehtest_none: false,
        ...(seId ? { sehtest_id_doc: seId.idDoc, sehtest_id_no: seId.docNumber } : {}),
        message: "manuell eingetragen" // keine Anmelde-Mail
      });
      $("se-form").reset(); $("se-form").classList.add("hidden");
      await loadSehtests();
      await openSehtest(row, null, loadSehtests);
    } catch (e) { $("se-error").textContent = e.message; }
  });
  $("se-blank").onclick = async () => {
    const win = openTab();
    try {
      await ensurePdf();
      showPdf(await EHFYDocs.sehtestProtocols([{}], await issuer(), loadFont), "Sehtest-Protokoll_leer.pdf", win);
    } catch (e) { if (win) win.close(); $("se-error").textContent = e.message; }
  };
  $("se-list").addEventListener("click", async ev => {
    if (ev.target.closest("[data-se-old]")) { seOld = true; renderSehtests(); return; }
    const box = ev.target.closest("[data-se]");
    if (!box) return;
    const r = seRegs.find(x => x.id === box.dataset.se), c = seCourse(r), show = msg => { $("se-error").textContent = msg; };
    show("");
    if (ev.target.closest("[data-st-run]")) return openSehtest(r, c, loadSehtests).catch(e => show(e.message));
    if (ev.target.closest("[data-st-again]")) return againSehtest(r, loadSehtests).catch(e => show(e.message));
    if (ev.target.closest("[data-st-print]")) return sehtestPdf(r, c, show);
    if (ev.target.closest("[data-st-nr]")) return changeNr(r).then(loadSehtests).catch(e => show(e.message));
    if (ev.target.closest("[data-st-issued]")) return toggleIssued(r).then(loadSehtests).catch(e => show(e.message));
    if (ev.target.closest("[data-st-void]")) return voidAsk(r).then(loadSehtests).catch(e => show(e.message));
    if (ev.target.closest("[data-se-del]")) {
      if (!confirm(`${r.first_name} ${r.last_name} (nur Sehtest) endgültig löschen?${r.sehtest_nr ? `\n\nDie Protokoll-Nr. ${r.sehtest_nr} wird frei. War es die zuletzt vergebene Nummer, bekommt der nächste Sehtest wieder diese Nummer.` : ""}`)) return;
      try { await db.deleteRegistration(r.id); await loadSehtests(); } catch (e) { show(e.message); }
    }
  });

  // ---------- Sicherung ----------
  const BK_KEY = "ehfy-letzte-sicherung";
  function showLastBackup() {
    let last = null;
    try { last = localStorage.getItem(BK_KEY); } catch (e) { /* ohne Speicher */ }
    $("bk-last").textContent = last ? `Letzte Sicherung auf diesem Gerät: ${new Date(last).toLocaleDateString("de-DE")}` : "Auf diesem Gerät wurde noch keine Sicherung gespeichert.";
  }
  showLastBackup();
  $("bk-save").onclick = async ev => {
    const btn = ev.target, label = btn.textContent;
    $("bk-error").textContent = "";
    btn.disabled = true; btn.textContent = "Wird erstellt …";
    try {
      const pending = db.status().pending;
      if (pending && !confirm(`${pending} Änderung(en) sind noch nicht synchronisiert. Sie sind in der Sicherung enthalten, aber noch nicht online. Trotzdem sichern?`)) return;
      const data = await db.backupData();
      const now = new Date();
      const file = JSON.stringify({ app: "ehfy", version: 1, created_at: now.toISOString(), ...data });
      bkReady = new File([file], "EHfy-Sicherung-Daten.json", { type: "application/json" });
      $("bk-done").textContent = "✓ Daten-Sicherung ist fertig. Jetzt speichern:";
      $("bk-store").classList.remove("hidden");
    } catch (e) { $("bk-error").textContent = e.message; }
    finally { btn.disabled = false; btn.textContent = label; }
  };
  // ---------- Sicherung mit allen Dokumenten als ZIP (Ordner je Dokumentart, darin je Kurstag) ----------
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  // Einfache ZIP-Datei ohne Kompression (PDFs sind schon gepackt); Dateinamen in UTF-8
  function makeZip(files) {
    const enc = new TextEncoder(), parts = [], central = [];
    const now = new Date(), dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data), crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true); h.setUint32(14, crc, true);
      h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      parts.push(h, name, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
      c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true); c.setUint32(16, crc, true);
      c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true);
      c.setUint32(42, offset, true);
      central.push(c, name);
      offset += 30 + name.length + data.length;
    }
    const size = central.reduce((n, x) => n + x.byteLength, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
    e.setUint32(12, size, true); e.setUint32(16, offset, true);
    return new Blob([...parts, ...central, e], { type: "application/zip" });
  }
  const fileSafe = t => String(t || "").replace(/[\/\\:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80);

  async function backupZip(progress) {
    await ensurePdf();
    const data = await db.backupData(), now = new Date();
    const files = [{ name: "EHfy-Daten (zum Wiederherstellen).json", data: new TextEncoder().encode(JSON.stringify({ app: "ehfy", version: 1, created_at: now.toISOString(), ...data })) }];
    const notes = [];
    const courses = new Map((data.courses || []).map(c => [c.id, c]));
    const regs = (data.registrations || []).filter(r => r.status !== "storniert");
    const who = r => fileSafe(`${r.last_name}, ${r.first_name}`);
    const folderDay = (r, c) => c ? `${dayOf(c.starts_at)} ${fileSafe(c.location || "")}`.trim() : (r.sehtest_on || r.legacy_course_date || "ohne Datum");
    const tpl = {};
    for (const k of ["bescheinigung", "datenblatt"]) tpl[k] = await db.getTemplate(k).catch(() => null);
    const jobs = [];
    for (const r of regs) {
      const c = courses.get(r.course_id) || null;
      // Sehtest-Protokoll: nur abgeschlossene (Ergebnis übernommen), nicht Ausschuss
      if (r.sehtest_passed != null && !r.sehtest_void_at) {
        jobs.push(async () => files.push({ name: `Sehtest-Protokolle/${folderDay(r, c)}/${r.sehtest_nr ? "Nr " + fileSafe(r.sehtest_nr) + " - " : ""}${who(r)}.pdf`, data: await protocolBytes(r, c) }));
      }
      // Hochgeladene (eingescannte) Protokolle
      if (r.protocol_added_on) {
        jobs.push(async () => { const b = await db.getTemplate(`protokolle/${r.id}`).catch(() => null); if (b) files.push({ name: `Sehtest-Protokolle/${folderDay(r, c)}/${who(r)} (hochgeladen).pdf`, data: new Uint8Array(await new Response(b).arrayBuffer()) }); });
      }
      if (!c || c.virtual) continue;
      // Teilnehmerdatenblatt für jeden im Kurs, Erste-Hilfe-Bescheinigung für alle, die teilgenommen haben
      if (tpl.datenblatt) jobs.push(async () => files.push({ name: `Teilnehmerdatenblaetter/${folderDay(r, c)}/${who(r)}.pdf`, data: await EHFYDocs.datasheets(tpl.datenblatt, c, [r], loadFont) }));
      if (tpl.bescheinigung && r.status === "teilgenommen") jobs.push(async () => files.push({ name: `Erste-Hilfe-Bescheinigungen/${folderDay(r, c)}/${who(r)}.pdf`, data: await EHFYDocs.certificates(tpl.bescheinigung, c, [r], loadFont, { infoLeafletHanded: cfg.documents.infoLeafletHanded }) }));
    }
    // Teilnehmerlisten je Kurs (nur markierte Teilnehmer)
    for (const c of courses.values()) {
      const list = regs.filter(r => r.course_id === c.id && r.on_list && r.payment_method !== "paypal_privat").sort((a, b) => `${a.last_name} ${a.first_name}`.localeCompare(`${b.last_name} ${b.first_name}`, "de"));
      if (list.length) jobs.push(async () => files.push({ name: `Teilnehmerlisten/${dayOf(c.starts_at)} ${fileSafe(c.location || "")}.pdf`, data: await EHFYDocs.participantList(c, list, await issuer(), loadFont, cfg.packages) }));
    }
    if (!tpl.datenblatt) notes.push("Teilnehmerdatenblätter fehlen: Die Vorlage „Teilnehmerdatenblatt“ ist noch nicht hochgeladen.");
    if (!tpl.bescheinigung) notes.push("Bescheinigungen fehlen: Die Vorlage „Bescheinigung“ ist noch nicht hochgeladen.");
    // Rechnungen und Quittungen: nur die von dir bestätigten („erstellen“) oder per E-Mail gesendeten (ohne Unterschrift, wie gedruckt)
    const allInv = (data.invoices || []).filter(i => !i.draft && i.number);
    await loadConfirmed();
    const okInv = allInv.filter(isConfirmed);
    if (allInv.length > okInv.length) notes.push(`${allInv.length - okInv.length} ältere Belege ohne Bestätigung (automatisch nummeriert, nie gesendet) sind nicht in der Sicherung, aber weiter in den Daten (.json).`);
    for (const inv of okInv) {
      const folder = inv.status === "storniert" ? "Storniert" : inv.type === "quittung" ? "Quittungen" : "Rechnungen";
      const year = String(inv.issued_on || "").slice(0, 4) || "ohne Jahr";
      jobs.push(async () => files.push({
        name: `${folder}/${year}/${fileSafe(inv.number)} - ${fileSafe(billName(inv))}${inv.status === "storniert" ? " (storniert)" : ""}.pdf`,
        data: inv.type === "quittung" ? await receiptPdf([inv]) : await EHFYDocs.invoice(inv, await issuer(), loadFont, cfg.documents.paymentDays)
      }));
    }
    for (let i = 0; i < jobs.length; i++) {
      progress(i + 1, jobs.length);
      try { await jobs[i](); } catch (e) { notes.push(`Ein Dokument konnte nicht erstellt werden: ${e.message}`); }
    }
    files.push({ name: "LIESMICH.txt", data: new TextEncoder().encode([
      `EHfy-Sicherung vom ${now.toLocaleString("de-DE")}`, "",
      "Ordner:", "- Sehtest-Protokolle: abgeschlossene Protokolle, je Kurstag",
      "- Erste-Hilfe-Bescheinigungen und Teilnehmerdatenblaetter: je Kurstag",
      "- Rechnungen und Quittungen: je Jahr", "- EHfy-Daten (zum Wiederherstellen).json: alle Daten für „Aus einer Sicherung wiederherstellen“", "",
      "Die Datei enthält persönliche Daten. Bitte sicher aufbewahren.", ...(notes.length ? ["", "Hinweise:", ...notes] : [])
    ].join("\r\n")) });
    // Immer derselbe Name: Beim Speichern wird die alte Sicherung ersetzt
    return { blob: makeZip(files), count: files.length - 2, name: "EHfy-Sicherung.zip" };
  }
  // Speichern mit festem Namen, damit die alte Sicherung ersetzt wird:
  // Computer: Speichern-Fenster (gleiche Datei wählen → ersetzen); iPhone: Teilen → „In Dateien sichern“ → „Ersetzen“
  let bkReady = null, lastSavedName = "";
  async function storeBackup(file) {
    lastSavedName = "";
    // Computer mit Chrome/Edge: Speichern-Fenster mit freier Ordnerwahl (z. B. Schreibtisch)
    if (window.showSaveFilePicker) {
      const h = await window.showSaveFilePicker({ suggestedName: file.name, types: [{ description: file.type === "application/zip" ? "ZIP-Datei" : "Sicherung", accept: { [file.type]: [file.name.slice(file.name.lastIndexOf("."))] } }] });
      const w = await h.createWritable(); await w.write(file); await w.close();
    } else if (isIOS && navigator.canShare && navigator.canShare({ files: [file] })) {
      // iPhone/iPad: Teilen → „In Dateien sichern“
      await navigator.share({ files: [file], title: file.name });
    } else {
      // Mac (Safari, auch die Dock-App) und andere: als Datei speichern – mit Datum im Namen, damit nichts überschrieben wird.
      // Landet im Ordner „Downloads“ (oder dort, wo Safari fragt, siehe Hinweis bei der Sicherung).
      const dot = file.name.lastIndexOf("."), name = `${file.name.slice(0, dot)}_${localDate(new Date())}${file.name.slice(dot)}`;
      const url = URL.createObjectURL(file), a = document.createElement("a");
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 120000);
      lastSavedName = name;
    }
    try { localStorage.setItem(BK_KEY, new Date().toISOString()); } catch (e) { /* ohne Speicher */ }
    showLastBackup();
  }
  $("bk-store").onclick = async () => {
    if (!bkReady) return;
    $("bk-error").textContent = "";
    try {
      await storeBackup(bkReady);
      $("bk-done").textContent = lastSavedName ? `✓ Gespeichert als „${lastSavedName}“ – im Finder unter „Downloads“ (oder im gewählten Ordner).` : `✓ ${bkReady.name} gespeichert.`;
      $("bk-store").classList.add("hidden");
    } catch (e) { if (e.name !== "AbortError") $("bk-error").textContent = e.message; }
  };
  $("bk-zip").onclick = async ev => {
    const btn = ev.target, label = btn.textContent;
    $("bk-error").textContent = "";
    btn.disabled = true; btn.textContent = "Wird erstellt …";
    try {
      const pending = db.status().pending;
      if (pending && !confirm(`${pending} Änderung(en) sind noch nicht synchronisiert. Trotzdem sichern?`)) return;
      const res = await backupZip((i, n) => { btn.textContent = `Dokumente ${i} von ${n} …`; });
      bkReady = new File([res.blob], res.name, { type: "application/zip" });
      $("bk-done").innerHTML = `✓ Sicherung mit ${res.count} Dokumenten ist fertig. Jetzt speichern:`;
      $("bk-store").classList.remove("hidden");
    } catch (e) { $("bk-error").textContent = e.message; }
    finally { btn.disabled = false; btn.textContent = label; }
  };

  // Aus unserer eigenen ZIP-Sicherung die Daten-Datei (.json) lesen (ohne Kompression gespeichert)
  function jsonFromZip(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength), dec = new TextDecoder();
    for (let p = 0; p + 30 <= b.length && v.getUint32(p, true) === 0x04034b50;) {
      const method = v.getUint16(p + 8, true), size = v.getUint32(p + 18, true), nl = v.getUint16(p + 26, true), xl = v.getUint16(p + 28, true);
      const name = dec.decode(b.subarray(p + 30, p + 30 + nl)), start = p + 30 + nl + xl;
      if (/\.json$/i.test(name) && method === 0) return dec.decode(b.subarray(start, start + size));
      p = start + size;
    }
    throw new Error("In dieser ZIP-Datei ist keine EHfy-Sicherung.");
  }
  let bkData = null;
  $("bk-file").addEventListener("change", async ev => {
    const file = ev.target.files[0];
    bkData = null;
    $("bk-error").textContent = ""; $("bk-preview").textContent = "";
    $("bk-restore").classList.add("hidden");
    if (!file) return;
    try {
      const data = JSON.parse(/\.zip$/i.test(file.name) ? jsonFromZip(new Uint8Array(await file.arrayBuffer())) : await file.text());
      if (data.app !== "ehfy" || !Array.isArray(data.courses) || !Array.isArray(data.registrations)) throw new Error("Das ist keine EHfy-Sicherung.");
      bkData = data;
      $("bk-preview").innerHTML = `<p>Sicherung vom ${new Date(data.created_at).toLocaleString("de-DE")}: <strong>${data.courses.length} Kurse</strong>, <strong>${data.registrations.length} Anmeldungen</strong>, ${(data.invoices || []).length} Belege.</p>
        <p class="muted">Es werden nur fehlende Kurse und Anmeldungen ergänzt. Vorhandene Einträge bleiben unverändert. Belege lassen sich hier nicht einspielen, sie bleiben in der Datei.</p>`;
      $("bk-restore").classList.remove("hidden");
    } catch (e) { $("bk-error").textContent = e instanceof SyntaxError ? "Die Datei konnte nicht gelesen werden." : e.message; }
  });
  $("bk-restore").onclick = async ev => {
    const d = bkData;
    if (!d || !confirm(`Fehlende Daten aus dieser Sicherung ergänzen?`)) return;
    ev.target.disabled = true;
    $("bk-error").textContent = "";
    try {
      const courseRows = d.courses.map(({ booked, registrations, ...row }) => row);
      await db.importLegacy(courseRows, d.registrations);
      // Einstellungen: Vorhandenes hat Vorrang, Fehlendes kommt aus der Sicherung
      const current = await db.getSettings();
      const merged = { ...(d.settings || {}), ...current };
      if (Object.keys(merged).length !== Object.keys(current).length) await db.saveSettings(merged);
      bankData = null;
      $("bk-preview").innerHTML = "<strong>Wiederherstellung fertig ✓</strong> Fehlende Einträge wurden ergänzt.";
      $("bk-restore").classList.add("hidden");
      $("bk-file").value = "";
      bkData = null;
      await loadCourses();
    } catch (e) { $("bk-error").textContent = `Nicht abgeschlossen: ${e.message}`; }
    ev.target.disabled = false;
  };

  // ---------- Alte Teilnehmer importieren ----------
  let importPlan = null;
  const nameList = list => list.length ? `<ul>${list.map(x => `<li>${esc(x.who)}: ${esc(x.why)}</li>`).join("")}</ul>` : "";
  $("im-file").addEventListener("change", async ev => {
    const file = ev.target.files[0];
    $("im-error").textContent = "";
    $("im-preview").innerHTML = "";
    $("im-start").classList.add("hidden");
    importPlan = null;
    if (!file) return;
    try {
      if (/\.csv$/i.test(file.name)) {
        // WordPress: oft Windows-Zeichensatz
        const bytes = await file.arrayBuffer();
        let text;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch (x) { text = new TextDecoder("windows-1252").decode(bytes); }
        importPlan = await EHFYImport.planWordpress(EHFYImport.parseCsv(text), { existing: await db.listAllRegistrations(), courses, siegenAddress: cfg.defaultAddress });
        const p = importPlan;
        const days = [...new Set(p.courses.map(c => new Date(c.starts_at).toLocaleDateString("de-DE")))];
        $("im-preview").innerHTML = `<p><strong>${p.card} Personen</strong> kommen in die Schülerkartei, <strong>${p.coming}</strong> auf kommende Kurse.
          ${p.duplicates} Doppelte bleiben unverändert, ${p.skipped.length} werden nicht übernommen.</p>
          ${days.length ? `<p><strong>Neue Kurse werden angelegt (Siegen, 10:00 bis 17:30):</strong> ${days.join(", ")}</p>` : ""}
          ${p.skipped.length ? `<p><strong>Nicht übernommen:</strong></p>${nameList(p.skipped.slice(0, 30))}` : ""}
          ${p.check.length ? `<p><strong>Werden übernommen, bitte prüfen (${p.check.length}):</strong></p>${nameList(p.check.slice(0, 30))}` : ""}`;
      } else {
        const rows = JSON.parse(await file.text());
        if (rows && rows.format === "ehfy-papierlisten") {
          const prices = Object.fromEntries(cfg.packages.map(x => [x.key, Number(x.price)]));
          importPlan = await EHFYImport.planPaper(rows, { existing: await db.listAllRegistrations(), courses: await db.listCourses(), siegenAddress: cfg.defaultAddress, prices });
          importPlan.paper = true;
          paperPreview();
          $("im-start").classList.remove("hidden");
          return;
        }
        if (!Array.isArray(rows)) throw new Error("Das ist nicht die erwartete Datei.");
        importPlan = await EHFYImport.plan(rows, { siegenAddress: cfg.defaultAddress });
        const p = importPlan;
        $("im-preview").innerHTML = `<p><strong>${p.regs.length} Teilnehmer in ${p.courses.length} Kursen</strong> werden übernommen.
          ${p.merged} doppelte Einträge werden zusammengelegt, ${p.skipped.length} nicht übernommen.</p>
          ${p.skipped.length ? `<p><strong>Nicht übernommen:</strong></p>${nameList(p.skipped)}` : ""}
          ${p.check.length ? `<p><strong>Werden übernommen, bitte prüfen:</strong></p>${nameList(p.check)}` : ""}`;
      }
      $("im-start").classList.remove("hidden");
    } catch (e) { $("im-error").textContent = e instanceof SyntaxError ? "Die Datei konnte nicht gelesen werden." : e.message; }
  });
  // Papierlisten: Vorschau mit Abgleich gegen die Schüler im System
  function paperPreview() {
    const p = importPlan, its = p.items;
    const who = (l, f, b) => `${esc(l)}, ${esc(f)}${b ? ` · ${birthText(b)}` : ""}`;
    const sure = its.filter(i => i.level === "sicher"), unsure = its.filter(i => i.level === "pruefen"), fresh = its.filter(i => !i.match);
    const days = [...new Set(its.map(i => i.day))];
    const row = (i, n) => {
      const r = i.match, same = r && r.last_name === i.p.last && r.first_name === i.p.first && r.birth_date === i.p.birth;
      return `<tr><td><input type="checkbox" data-pi="${n}" ${i.take ? "checked" : ""} aria-label="Zuordnen"></td><td>${birthText(i.day)}</td>
        <td>${who(i.p.last, i.p.first, i.p.birth)}</td><td>${same ? "gleich" : `<strong>${who(r.last_name, r.first_name, r.birth_date)}</strong>`}</td></tr>`;
    };
    const table = (list, title, hint) => list.length ? `<p style="margin:14px 0 4px"><strong>${title} (${list.length})</strong> <span class="muted">${hint}</span></p>
      <div class="table-wrap"><table class="pp-table"><thead><tr><th>✓</th><th>Kurs</th><th>Papierliste</th><th>Im System</th></tr></thead><tbody>
      ${list.map(i => row(i, its.indexOf(i))).join("")}</tbody></table></div>` : "";
    const perDay = days.map(d => { const l = its.filter(i => i.day === d); return `${birthText(d)}: ${l.length} · ${eur(l.reduce((s, i) => s + i.amount, 0))}`; });
    $("im-preview").innerHTML = `<p><strong>${days.length} Kurse, ${its.length} Personen.</strong> ${p.courses.length} Kurse werden neu angelegt, ${days.length - p.courses.length} gibt es schon.
        Alle kommen auf die Teilnehmerliste (mit Sehtest, Zahlart und Betrag).</p>
      <p>Im System erkannt: <strong>${sure.length}</strong> sicher, <strong>${unsure.length}</strong> unsicher · neu: <strong>${fresh.length}</strong></p>
      ${table(sure, "Sicher erkannt", "– Geburtsdatum gleich, Name sehr ähnlich. Häkchen = zuordnen, Schreibweise aus dem System.")}
      ${table(unsure, "Bitte prüfen", "– nur ankreuzen, wenn es dieselbe Person ist.")}
      ${fresh.length ? `<details style="margin-top:12px"><summary><strong>Neu angelegt (${fresh.length})</strong> – nicht im System gefunden</summary><p>${fresh.map(i => `${birthText(i.day)}: ${who(i.p.last, i.p.first, i.p.birth)}`).join("<br>")}</p></details>` : ""}
      ${p.firm && p.firm.length ? `<p style="margin-top:10px"><strong>Firmenkurse für Finanzen (${p.firm.length}):</strong><br>${p.firm.map(f => `${birthText(f.date)} · ${esc(f.text)} · ${eur(f.amount)}`).join("<br>")}</p>` : ""}
      <details style="margin-top:8px"><summary>Summen je Kurs</summary><p>${perDay.join("<br>")}</p></details>
      ${p.skipped.length ? `<p><strong>Nicht übernommen:</strong></p>${nameList(p.skipped)}` : ""}`;
    $("im-preview").querySelectorAll("[data-pi]").forEach(cb => { cb.onchange = () => { its[Number(cb.dataset.pi)].take = cb.checked; }; });
  }
  // Teilnehmerdatenblätter mehrerer Kurse in einer PDF (je Kurs vorne die Dokumentation § 68 FeV)
  async function bulkDatasheets(courseIds, progress) {
    await ensurePdf();
    const all = await db.listCourses();
    const list = courseIds.map(id => all.find(c => c.id === id)).filter(Boolean).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const parts = [];
    for (const [i, c] of list.entries()) {
      progress(`Datenblätter werden erstellt: Kurs ${i + 1} von ${list.length} …`);
      const people = (await db.listRegistrations(c.id)).filter(r => r.status !== "storniert").sort(byName);
      if (people.length) parts.push(await docBytes("datenblatt", people, c, false, false));
    }
    if (!parts.length) throw new Error("Keine Teilnehmer gefunden.");
    showPdf(await joinPdfs(parts), `Datenblaetter_${list.length}_Kurse.pdf`);
  }
  async function runPaperImport() {
    const p = importPlan, w = await EHFYImport.buildPaper(p);
    const firmText = p.firm && p.firm.length ? `\n${p.firm.length} Firmenkurs(e) kommen in Finanzen.` : "";
    const ask = p.items.length ? `${p.items.length} Personen in ${new Set(p.items.map(i => i.day)).size} Kursen übernehmen?\n\n${w.updates.length} vorhandene Schüler werden zugeordnet, ${w.regs.length} neu angelegt.${firmText}`
      : `Übernehmen?${firmText}${w.courseNotes.length ? `\n${w.courseNotes.length} Kurs(e) werden ergänzt (Ort / Tagessumme).` : ""}`;
    if (!confirm(ask)) return;
    $("im-start").disabled = true;
    $("im-error").textContent = "";
    const note = document.createElement("p");
    $("im-preview").prepend(note);
    try {
      note.textContent = "Kurse und neue Teilnehmer werden übertragen …";
      await db.importLegacy(w.courses, w.regs, n => { note.textContent = `${n} von ${w.regs.length} neuen Teilnehmern übertragen …`; });
      let n = 0;
      for (const u of w.updates) { await db.updateRegistration(u.id, u.patch); note.textContent = `${++n} von ${w.updates.length} vorhandenen Schülern zugeordnet …`; }
      // Firmenkurse in Finanzen eintragen (vorhandene mit gleicher Kennung werden ersetzt, nichts doppelt)
      if (p.firm && p.firm.length) {
        const st = await db.getSettings().catch(() => ({}));
        const finance = { ...(st.finance || {}) };
        const ids = new Set(p.firm.map(f => f.id));
        finance.firm = [...(finance.firm || []).filter(f => !ids.has(f.id)), ...p.firm];
        await db.saveSettings({ ...st, finance });
      }
      if (w.courseNotes.length) {
        const all = await db.listCourses();
        for (const x of w.courseNotes) { const c = all.find(k => k.id === x.id); if (c) await db.saveCourse({ ...c, ...x.patch }); }
      }
      const ids = [...new Set(p.items.map(i => i.course.id))];
      note.innerHTML = `<strong>Import fertig ✓</strong> Die Kurse stehen unter Termine (vergangene), die Teilnehmerliste fürs Finanzamt kannst du dort drucken. Ein zweiter Import derselben Datei verdoppelt nichts.
        <br><button class="btn btn-sm" type="button" id="im-sheets" style="margin-top:8px">📄 Teilnehmerdatenblätter aller ${ids.length} Kurse (eine PDF)</button>`;
      $("im-sheets").onclick = () => bulkDatasheets(ids, t => { $("im-error").textContent = t; }).then(() => { $("im-error").textContent = ""; }).catch(e => { $("im-error").textContent = e.message; });
      $("im-start").classList.add("hidden");
      $("im-file").value = "";
      importPlan = null;
      await loadCourses();
    } catch (e) {
      note.remove();
      $("im-error").textContent = `Import nicht abgeschlossen: ${e.message} Du kannst ihn gefahrlos wiederholen.`;
    }
    $("im-start").disabled = false;
  }
  $("im-start").onclick = async () => {
    const p = importPlan;
    if (p && p.paper) return runPaperImport();
    if (!p || !confirm(`${p.regs.length} Teilnehmer jetzt übernehmen?`)) return;
    $("im-start").disabled = true;
    $("im-error").textContent = "";
    const note = document.createElement("p");
    $("im-preview").prepend(note);
    try {
      await db.importLegacy(p.courses, p.regs, n => { note.textContent = `${n} von ${p.regs.length} übertragen …`; });
      note.innerHTML = "<strong>Import fertig ✓</strong> Die Teilnehmer stehen jetzt im Bereich Schüler. Bitte speichere eine neue Sicherung und lösche danach die Importdatei.";
      $("im-start").classList.add("hidden");
      $("im-file").value = "";
      importPlan = null;
      await loadCourses();
    } catch (e) {
      note.remove();
      $("im-error").textContent = `Import nicht abgeschlossen: ${e.message} Du kannst ihn gefahrlos wiederholen.`;
    }
    $("im-start").disabled = false;
  };

  // ---------- Absender: öffentliche Angaben + Bankverbindung aus der Verwaltung ----------
  let bankData = null;
  async function issuer(forMail) {
    if (!bankData) bankData = await db.getSettings().catch(() => ({}));
    // Deine hinterlegte Unterschrift nur auf Belegen, die per E-Mail rausgehen. Gedruckt unterschreibst du selbst.
    return { ...cfg.issuer, ...bankData, signature: forMail ? await signatureBytes() : null };
  }
  const BANK_FIELDS = { bank: "st-bank", accountHolder: "st-holder", iban: "st-iban", bic: "st-bic", taxNumber: "st-tax" };
  // Sehtest-Prüfer (Namen aus den Einstellungen; ohne Eintrag: du selbst)
  const examiners = () => {
    const list = (bankData && Array.isArray(bankData.examiners) ? bankData.examiners : []).map(x => String(x).trim()).filter(Boolean);
    return list.length ? list : [cfg.issuer.owner].filter(Boolean);
  };
  $("exam-save").onclick = async () => {
    $("exam-msg").textContent = "";
    const value = { ...(await db.getSettings().catch(() => ({}))) };
    value.examiners = $("exam-names").value.split("\n").map(x => x.trim()).filter(Boolean);
    try { await db.saveSettings(value); bankData = value; $("exam-msg").textContent = "Gespeichert ✓"; }
    catch (e) { $("exam-msg").textContent = e.message; }
  };
  // Preise (Einstellungen): überschreiben die Standardpreise aus config.js, gelten sofort für Abrechnung, Liste und Belege
  async function applyPrices() {
    const p = (await db.getSettings().catch(() => ({}))).prices || {};
    cfg.packages.forEach(x => { if (Number(p[x.key]) > 0) x.price = Number(p[x.key]); });
    if (Number(p.noShowFee) > 0) cfg.documents.noShowFee = Number(p.noShowFee);
  }
  function renderPrices() {
    $("price-kurs").value = String(cfg.packages.find(x => x.key === "kurs").price).replace(".", ",");
    $("price-komplett").value = String(cfg.packages.find(x => x.key === "komplett").price).replace(".", ",");
  }
  $("price-save").onclick = async () => {
    const n = id => Number(String($(id).value).replace(",", "."));
    const kurs = n("price-kurs"), komplett = n("price-komplett");
    if (!(kurs > 0) || !(komplett > 0)) { $("price-info").textContent = "Bitte gültige Preise eingeben."; return; }
    try {
      await db.saveSettings({ ...(await db.getSettings().catch(() => ({}))), prices: { kurs, komplett } });
      await applyPrices();
      $("price-info").textContent = "✓ Gespeichert. Gilt ab sofort für neue Abrechnungen, Listen, Quittungen und Rechnungen.";
    } catch (e) { $("price-info").textContent = e.message; }
  };
  async function renderBank() {
    bankData = await db.getSettings().catch(() => ({}));
    for (const [k, id] of Object.entries(BANK_FIELDS)) $(id).value = bankData[k] || "";
    $("exam-names").value = (bankData.examiners || []).join("\n");
    $("st-status").textContent = "";
  }
  $("bank-form").addEventListener("submit", async ev => {
    ev.preventDefault();
    const value = { ...(await db.getSettings().catch(() => ({}))) };
    for (const [k, id] of Object.entries(BANK_FIELDS)) value[k] = $(id).value.trim();
    try {
      await db.saveSettings(value);
      bankData = value;
      $("st-status").textContent = "Gespeichert ✓";
    } catch (e) { $("st-status").textContent = e.message; }
  });

  // ---------- Dokumente als PDF ----------
  const TEMPLATES = { bescheinigung: "Bescheinigung", datenblatt: "Teilnehmerdatenblatt" };
  // Quittung: auf deiner Vorlage, solange keine hochgeladen ist im EHfy-Design
  // Quittung immer im EHfy-Design (eine hochgeladene Quittungs-Vorlage wird nicht mehr benutzt)
  const receiptPdf = async (list, forMail) => EHFYDocs.receipts(list, await issuer(forMail), loadFont, null);
  const eur = n => Number(n).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
  let pdfReady = null;
  const fontCache = {};
  const loadFont = w => (fontCache[w] = fontCache[w] || fetch(`assets/fonts/jakarta-${w}.ttf`).then(r => r.arrayBuffer()));

  function loadScript(src) {
    return new Promise((ok, fail) => {
      const el = document.createElement("script");
      el.src = src; el.onload = ok; el.onerror = () => fail(new Error(`${src} konnte nicht geladen werden.`));
      document.head.appendChild(el);
    });
  }
  // Die PDF-Bausteine werden erst geladen, wenn sie gebraucht werden
  function ensurePdf() {
    pdfReady = pdfReady || Promise.all([loadScript("assets/vendor/pdf-lib.min.js"), loadScript("assets/vendor/fontkit.umd.min.js")])
      .then(() => loadScript("assets/docs.js"));
    return pdfReady;
  }

  async function template(key) {
    const bytes = await db.getTemplate(key);
    if (!bytes) throw new Error(`Die Vorlage „${TEMPLATES[key]}“ fehlt noch. Bitte unter „Einstellungen“ hochladen.`);
    return bytes;
  }

  // Als App auf dem iPhone gestartet? Dann keine neuen Fenster, sondern der PDF-Dialog
  const appMode = window.navigator.standalone === true;

  // PDF im vorher geöffneten Tab anzeigen (Pop-up-Blocker) oder im Dialog anbieten
  // Am Mac/PC zeigt die App PDFs zuerst in einer Vorschau (mit „Drucken“-Knopf). iPhone/iPad wie bisher.
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const usePreview = !isIOS;
  // iPhone/iPad: kein neuer Tab mehr – Safari druckt eine PDF im Tab wie eine Webseite (mit Rand, verkleinert).
  // Stattdessen das PDF-Fenster mit „🖨 Drucken“ in Originalgröße, „Teilen“ und „PDF öffnen“.
  function openTab() {
    if (appMode || usePreview || isIOS) return null;
    const win = window.open("", "_blank");
    if (win) win.document.write("<p style='font:16px system-ui,sans-serif;padding:24px'>PDF wird erstellt …</p>");
    return win;
  }
  // ---------- Drucken immer in der vorgesehenen Größe (Handy, Windows, Mac – alle Browser) ----------
  // Druckt man eine PDF aus der Browser-Anzeige, verkleinern viele Browser sie (Chrome „An Seite anpassen“,
  // Safari druckt das Fenster mit, Android zeigt PDFs im Fenster gar nicht). Darum werden die Seiten vorab als
  // Bild (ca. 220 dpi) in die Seite gelegt und mit @page in genau ihrer Größe ohne Rand gedruckt:
  // A4 bleibt A4, die A5-Bescheinigung bleibt A5 – nichts wird verkleinert oder vergrößert.
  const PT_MM = 25.4 / 72;
  const fmtName = (w, h) => {
    const near = (a, b) => Math.abs(a - b) < 1.5, lo = Math.min(w, h), hi = Math.max(w, h), quer = w > h ? " quer" : "";
    if (near(lo, 210) && near(hi, 297)) return "A4" + quer;
    if (near(lo, 148) && near(hi, 210)) return "A5" + quer;
    if (near(lo, 105) && near(hi, 148)) return "A6" + quer;
    return `${Math.round(w)} × ${Math.round(h)} mm`;
  };
  let a4Urls = [], a4Css = "";
  async function prepareA4(bytes) {
    try {
      if (!window.pdfjsLib) await loadScript("assets/vendor/pdfjs.min.js");
      const lib = window.pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = "assets/vendor/pdfjs.worker.min.js";
      const doc = await lib.getDocument({ data: new Uint8Array(bytes).slice() }).promise, urls = [], sizes = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i), base = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: 3 });
        sizes.push([+(base.width * PT_MM).toFixed(2), +(base.height * PT_MM).toFixed(2)]);
        const cv = document.createElement("canvas");
        cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
        const ctx = cv.getContext("2d");
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        urls.push(await new Promise((ok, fail) => cv.toBlob(b => (b ? ok(URL.createObjectURL(b)) : fail(new Error("Bild"))), "image/png")));
        cv.width = cv.height = 0; page.cleanup();
      }
      doc.destroy();
      // Seitengröße fürs Drucken: eine Größe → @page; gemischt (z. B. Kursmappe A4 + A5) → benannte Seiten
      const key = ([w, h]) => `pg${Math.round(w * 10)}x${Math.round(h * 10)}`;
      const kinds = [...new Map(sizes.map(z => [key(z), z])).entries()];
      a4Css = `@page { size: ${sizes[0][0]}mm ${sizes[0][1]}mm; margin: 0; }`
        + (kinds.length > 1 ? kinds.map(([k, [w, h]]) => `@page ${k} { size: ${w}mm ${h}mm; margin: 0; } .${k} { page: ${k}; }`).join(" ") : "");
      // Bilder gleich in die Seite legen (am Bildschirm unsichtbar), damit sie beim Drucken schon geladen sind
      a4Urls.forEach(u => URL.revokeObjectURL(u)); a4Urls = urls;
      let box = $("print-a4");
      if (!box) { box = document.createElement("div"); box.id = "print-a4"; box.setAttribute("aria-hidden", "true"); document.body.appendChild(box); }
      box.innerHTML = urls.map((u, i) => { const [w, h] = sizes[i];
        return `<div class="a4-page ${key(sizes[i])}" style="width:${w}mm;height:${(h - 0.5).toFixed(2)}mm"><img src="${u}" alt="" style="width:${w}mm;height:${h}mm"></div>`; }).join("");
      await Promise.all([...box.querySelectorAll("img")].map(im => (im.complete ? null : new Promise(ok => { im.onload = im.onerror = ok; }))));
      const names = [...new Set(sizes.map(([w, h]) => fmtName(w, h)))];
      return { urls, css: a4Css, format: names.join(" + ") };
    } catch (e) { console.warn("Druck in Originalgröße nicht möglich, normaler Druck", e); return null; }
  }
  function a4Done() {
    document.body.classList.remove("printing-a4");
    const st = $("print-a4-page");
    if (st) st.remove();
  }
  window.addEventListener("afterprint", a4Done);
  // prep = Ergebnis von prepareA4; fallback = bisheriger Druckweg, falls die Vorbereitung nicht geklappt hat
  async function printA4(prep, fallback) {
    const res = await prep;
    if (!res || !$("print-a4")) return fallback();
    let st = $("print-a4-page");
    if (!st) { st = document.createElement("style"); st.id = "print-a4-page"; document.head.appendChild(st); }
    st.textContent = res.css;
    document.body.classList.add("printing-a4");
    window.print();
    // Manche Handys melden „afterprint“ nicht: spätestens beim nächsten Klick aufräumen
    setTimeout(() => document.addEventListener("pointerdown", a4Done, { once: true }), 1500);
  }
  // Vorschau: PDF ansehen, dann erst drucken oder speichern
  let pvUrl = null, pvA4 = null;
  function previewDlg() {
    let d = $("pv-dialog");
    if (d) return d;
    d = document.createElement("dialog");
    d.id = "pv-dialog"; d.className = "pv-dlg";
    d.innerHTML = `<div class="pv-bar"><strong id="pv-name"></strong>
        <div class="btn-row"><button class="btn" type="button" id="pv-print">🖨 Drucken</button>
        <a class="btn btn-ghost" id="pv-dl" href="#">Speichern</a>
        <button class="btn btn-ghost" type="button" id="pv-close">Schließen</button></div>
        <span class="small muted pv-hint" id="pv-hint"></span></div>
      <div id="pv-pages" class="pv-pages hidden"></div>
      <iframe id="pv-frame" title="Vorschau"></iframe>`;
    document.body.appendChild(d);
    $("pv-close").onclick = () => d.close();
    $("pv-print").onclick = () => printA4(pvA4, () => { try { $("pv-frame").contentWindow.focus(); $("pv-frame").contentWindow.print(); } catch (e) { window.open(pvUrl, "_blank"); } });
    d.addEventListener("close", () => { $("pv-frame").src = "about:blank"; $("pv-pages").innerHTML = ""; if (pvUrl) { URL.revokeObjectURL(pvUrl); pvUrl = null; } });
    return d;
  }
  function previewPdf(bytes, name) {
    const d = previewDlg();
    if (pvUrl) URL.revokeObjectURL(pvUrl);
    pvUrl = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    // Vorschau aus den vorbereiteten Seiten statt der PDF-Anzeige des Browsers. Deren eigenes Drucker-Symbol
    // druckt verkleinert – so gibt es nur „🖨 Drucken“ in Originalgröße. Klappt die Vorbereitung nicht: wie bisher.
    const url = pvUrl, mine = pvA4 = prepareA4(bytes), frame = $("pv-frame"), pages = $("pv-pages");
    $("pv-name").textContent = name;
    frame.src = "about:blank"; frame.classList.add("hidden");
    pages.classList.remove("hidden"); pages.innerHTML = '<p class="pv-wait">Vorschau wird vorbereitet …</p>';
    $("pv-print").textContent = "🖨 Drucken"; $("pv-hint").textContent = "";
    $("pv-dl").href = pvUrl; $("pv-dl").download = name;
    if (!d.open) d.showModal();
    mine.then(res => {
      if (pvA4 !== mine || pvUrl !== url) return;
      if (res) {
        pages.innerHTML = res.urls.map((u, i) => `<img src="${u}" alt="Seite ${i + 1}">`).join("");
        $("pv-print").textContent = `🖨 Drucken (${res.format})`;
        $("pv-hint").textContent = `Im Druckfenster: Papierformat ${res.format}, Skalierung Standard bzw. 100 %.`;
      } else { pages.classList.add("hidden"); pages.innerHTML = ""; frame.classList.remove("hidden"); frame.src = url; }
    });
  }
  function showPdf(bytes, name, win) {
    if (!win && usePreview) return previewPdf(bytes, name);
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    if (win && !win.closed) { win.location.href = url; setTimeout(() => URL.revokeObjectURL(url), 60000); }
    else { URL.revokeObjectURL(url); pdfDialog(bytes, name); }
  }

  // ---------- PDF-Dialog und Versand per E-Mail ----------
  // Über das Teilen-Menü landet die PDF als Anhang direkt in deiner Mail-App (mit dem dort eingerichteten Konto).
  const pdlg = $("pdf-dialog");
  let pd = null;
  function pdfDialog(bytes, name, mail, fix) {
    $("pd-company").innerHTML = "";
    $("pd-fix").classList.toggle("hidden", !fix);
    $("pd-fix").textContent = fix ? fix.label : "";
    $("pd-fix").disabled = false;
    $("pd-fix").onclick = fix ? async () => {
      $("pd-fix").disabled = true; $("pd-fix").textContent = "Wird angelegt …";
      try { await fix.run(); } catch (e) { $("pd-status").textContent = e.message; $("pd-fix").disabled = false; $("pd-fix").textContent = fix.label; }
    } : null;
    if (pd) URL.revokeObjectURL(pd.url);
    const file = new File([bytes], name, { type: "application/pdf" });
    pd = { file, url: URL.createObjectURL(file), mail, a4: prepareA4(bytes) };
    // Drucken in A4: erst zeigen, wenn die Seiten vorbereitet sind (in Originalgröße)
    const pb = $("pd-print"), mine = pd;
    pb.classList.remove("hidden"); pb.disabled = true; pb.textContent = "🖨 Drucken – wird vorbereitet …";
    pd.a4.then(res => {
      if (pd !== mine) return;
      if (res) { pb.disabled = false; pb.textContent = `🖨 Drucken (${res.format})`; } else pb.classList.add("hidden");
    });
    const canShare = Boolean(navigator.canShare && navigator.canShare({ files: [file] }));
    $("pd-title").textContent = mail ? "Per E-Mail senden" : "PDF ist fertig";
    $("pd-name").textContent = name;
    $("pd-open").href = pd.url;
    $("pd-download").href = pd.url;
    $("pd-download").download = name;
    $("pd-share").classList.toggle("hidden", !canShare);
    $("pd-share").textContent = mail ? "Über Mail-App (PDF im Anhang)" : "Teilen / Drucken";
    $("pd-share").className = mail ? "btn btn-ghost" : "btn";
    $("pd-mail").classList.toggle("hidden", !mail);
    $("pd-mailto").classList.toggle("hidden", !mail);
    $("pd-status").textContent = "";
    $("pd-status").className = "form-error";
    $("pd-status").style.color = "";
    $("pd-send").disabled = false;
    $("pd-send").textContent = "Jetzt senden";
    if (mail) {
      $("pd-to").value = mail.to || "";
      $("pd-subject").value = mail.subject;
      $("pd-text").value = mail.body;
      $("pd-from").textContent = `von ${cfg.email}${db.live ? "" : " (Demo: wird nicht wirklich verschickt)"}`;
    }
    $("pd-hint").textContent = "";
    pdlg.showModal();
  }
  // Aktuelle Werte aus dem Formular (falls du Betreff oder Text geändert hast)
  const mailFields = () => ({ to: $("pd-to").value.trim(), subject: $("pd-subject").value.trim(), body: $("pd-text").value });

  async function toBase64(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  // Direkt über dein Postfach info@ehfy.de senden
  $("pd-mail").addEventListener("submit", async ev => {
    ev.preventDefault();
    const m = mailFields();
    $("pd-send").disabled = true;
    $("pd-send").textContent = "Wird gesendet …";
    try {
      const file = pd.mail.file ? new File([pd.mail.file], pd.file.name, { type: "application/pdf" }) : pd.file;
      const res = await db.sendInvoiceMail({
        invoice_id: pd.mail.invoice_id, to: m.to, subject: m.subject, text: m.body,
        filename: pd.file.name, pdfBase64: await toBase64(file)
      });
      // Quittung/Rechnung eines Schülers per E-Mail gesendet → er gehört auf die Teilnehmerliste (zählt bei den Einnahmen)
      if (pd.mail.registration_id) {
        const reg = (await db.listAllRegistrations()).find(x => x.id === pd.mail.registration_id);
        if (reg && !reg.on_list && reg.payment_method !== OWN) await db.updateRegistration(reg.id, { on_list: true }).catch(() => {});
      }
      $("pd-status").className = "small";
      $("pd-status").style.color = "var(--aid-dark)";
      $("pd-status").textContent = res && res.demo ? `Demo: Versand an ${m.to} wurde nur vermerkt.` : `Gesendet an ${m.to} ✓ – beim Schüler als „Rechnung per E-Mail gesendet“ vermerkt.`;
      $("pd-send").textContent = "Gesendet ✓";
      if (!$("invoices-view").classList.contains("hidden")) loadInvoices();
      if (!$("students-view").classList.contains("hidden")) loadStudents().catch(() => {});
    } catch (e) {
      $("pd-status").className = "form-error";
      $("pd-status").style.color = "";
      $("pd-status").textContent = e.message;
      $("pd-send").disabled = false;
      $("pd-send").textContent = "Erneut senden";
    }
  });
  $("pd-print").onclick = () => printA4(pd.a4, () => window.open(pd.url, "_blank"));
  $("pd-share").onclick = async () => {
    const { file, mail } = pd;
    const m = mail && mailFields();
    try {
      await navigator.share(mail ? { files: [file], title: m.subject, text: m.body } : { files: [file], title: file.name });
    } catch (e) {
      if (e.name !== "AbortError") $("pd-hint").textContent = "Teilen hat nicht geklappt: " + e.message;
    }
  };
  $("pd-mailto").onclick = () => {
    const m = mailFields();
    $("pd-mailto").href = `mailto:${m.to}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`;
  };
  $("pd-close").onclick = () => pdlg.close();

  function billMail(inv) {
    const isReceipt = inv.type === "quittung";
    const doc = isReceipt ? "Quittung" : "Rechnung";
    const subject = `${doc} ${inv.number} – Erste Hilfe for you`;
    const rc = inv.recipient || {}, firma = !isReceipt && rc.bill_to === "firma" && rc.company && rc.company.name;
    const lines = [
      firma ? "Sehr geehrte Damen und Herren," : `Hallo ${rc.name},`, "",
      firma ? `anbei erhalten Sie die ${doc} Nr. ${inv.number} über ${eur(inv.total)} für den Erste-Hilfe-Kurs von ${rc.name}.`
        : `anbei erhalten Sie Ihre ${doc} Nr. ${inv.number} über ${eur(inv.total)}.`,
      !isReceipt && inv.status === "offen" ? `Bitte überweisen Sie den Betrag innerhalb von ${cfg.documents.paymentDays} Tagen – Bankverbindung und PayPal finden Sie in der Rechnung.` : "",
      "", `Diese ${doc} wurde maschinell erstellt und ist mit der eingefügten digitalen Unterschrift gültig.`,
      "", "Herzlichen Dank für Ihr Vertrauen!", "", "Viele Grüße",
      cfg.issuer.owner, cfg.issuer.name, `Tel. ${cfg.issuer.phone}`, cfg.issuer.web
    ];
    return { invoice_id: inv.id, to: (firma ? rc.company.email : rc.email) || "", subject, body: lines.filter((l, i) => l !== "" || lines[i - 1] !== "").join("\n") };
  }

  // Bescheinigung (mit deiner Unterschrift) oder Datenblatt (ohne, das unterschreibt der Schüler) per E-Mail
  async function docMail(kind, r, course) {
    await ensurePdf();
    const bytes = await docBytes(kind, [r], course, true);
    const isCert = kind === "bescheinigung", day = EHFYDocs.fmtDate(course.starts_at);
    const doc = isCert ? "Ihre Teilnahmebescheinigung" : "Ihr Teilnehmerdatenblatt";
    const lines = [
      `Hallo ${r.first_name} ${r.last_name},`, "",
      `anbei erhalten Sie ${doc} zum Erste-Hilfe-Kurs am ${day}.`,
      isCert ? "Die Bescheinigung wurde maschinell erstellt und ist mit der eingefügten digitalen Unterschrift gültig." : "Bitte prüfen Sie Ihre Angaben und melden Sie sich, falls etwas nicht stimmt.",
      "", "Viele Grüße", cfg.issuer.owner, cfg.issuer.name, `Tel. ${cfg.issuer.phone}`, cfg.issuer.web
    ];
    const name = `${isCert ? "Bescheinigung" : "Datenblatt"}_${r.last_name}_${r.first_name}.pdf`;
    pdfDialog(bytes, name, { to: r.email || "", subject: `${isCert ? "Teilnahmebescheinigung" : "Teilnehmerdatenblatt"} Erste-Hilfe-Kurs am ${day} – Erste Hilfe for you`, body: lines.join("\n") });
  }

  async function sendBill(inv) {
    if (inv.draft) throw new Error("Dieser Beleg ist noch ein Entwurf ohne Nummer. Bitte zuerst „Synchronisieren“, dann senden.");
    await ensurePdf();
    const bytes = inv.type === "quittung"
      ? await receiptPdf([inv], true)
      : await EHFYDocs.invoice(inv, await issuer(true), loadFont, cfg.documents.paymentDays);
    pdfDialog(bytes, `${inv.type === "quittung" ? "Quittung" : "Rechnung"}_${inv.number}.pdf`,
      { ...billMail(inv), registration_id: String(inv.items?.[0]?.text || "").startsWith("Ausfallgebühr") ? null : inv.registration_id });
    companyChooser(inv);
  }
  // Rechnung an Schüler oder Betrieb (Firma zahlt). Gleiche Nummer; nur der Empfänger wird umgestellt.
  // Der Betrieb ist versteckt (selten gebraucht) und erscheint erst nach Antippen.
  // Wer bekommt die Rechnung? Bei „Betrieb“ der Betrieb (mit Hinweis auf den Schüler)
  const billName = inv => { const rc = inv.recipient || {}; return rc.bill_to === "firma" && rc.company && rc.company.name ? `${rc.company.name} (für ${rc.name})` : (rc.name || ""); };
  function companyChooser(inv) {
    const box = $("pd-company");
    if (!inv || inv.type !== "rechnung") { box.innerHTML = ""; return; }
    let cur = { ...inv, recipient: { ...(inv.recipient || {}) } };
    const rc = () => cur.recipient, co = () => rc().company || {};
    const draw = () => {
      const has = !!co().name, firma = rc().bill_to === "firma" && has;
      const paid = cur.status === "bezahlt";
      box.innerHTML = `${cur.status === "storniert" ? "" : `<div class="pd-who"><span class="small"><strong>Zahlung:</strong></span>
          <label><input type="radio" name="pd-paid" value="offen" ${paid ? "" : "checked"}> noch offen (mit Bitte um Überweisung)</label>
          <label><input type="radio" name="pd-paid" value="bezahlt" ${paid ? "checked" : ""}> bereits bezahlt</label></div>`}
        ${has ? `<div class="pd-who"><span class="small"><strong>Rechnung an:</strong></span>
          <label><input type="radio" name="pd-who" value="person" ${firma ? "" : "checked"}> Schüler: ${esc(rc().name || "")}${rc().email ? ` (${esc(rc().email)})` : ""}</label>
          <label><input type="radio" name="pd-who" value="firma" ${firma ? "checked" : ""}> Betrieb: ${esc(co().name)}${co().email ? ` (${esc(co().email)})` : ""}</label></div>` : ""}
        <details class="pd-co"><summary class="small">${has ? "Betrieb ändern …" : "Rechnung an einen Betrieb (Firma zahlt) …"}</summary>
          <div class="form-grid" style="margin-top:8px">
            <div class="field full"><label for="co-name">Betrieb / Firma</label><input id="co-name" value="${esc(co().name || "")}"></div>
            <div class="field full"><label for="co-attn">z. Hd. (freiwillig)</label><input id="co-attn" value="${esc(co().attn || "")}"></div>
            <div class="field full"><label for="co-street">Straße und Nr.</label><input id="co-street" value="${esc(co().street || "")}"></div>
            <div class="field"><label for="co-zip">PLZ</label><input id="co-zip" inputmode="numeric" value="${esc(co().zip || "")}"></div>
            <div class="field"><label for="co-city">Ort</label><input id="co-city" value="${esc(co().city || "")}"></div>
            <div class="field full"><label for="co-email">E-Mail des Betriebs</label><input id="co-email" type="email" inputmode="email" value="${esc(co().email || "")}"></div>
          </div>
          <div class="btn-row" style="margin-top:8px"><button class="btn btn-sm" type="button" id="co-save">Betrieb als Rechnungsempfänger übernehmen</button></div>
        </details>`;
      box.querySelectorAll('input[name="pd-who"]').forEach(x => x.onchange = () => apply(null, x.value));
      box.querySelectorAll('input[name="pd-paid"]').forEach(x => x.onchange = () => setPaid(x.value));
      $("co-save").onclick = () => {
        const c = { name: $("co-name").value.trim(), attn: $("co-attn").value.trim(), street: $("co-street").value.trim(),
          zip: $("co-zip").value.trim(), city: $("co-city").value.trim(), email: $("co-email").value.trim() };
        if (!c.name) { $("pd-status").textContent = "Bitte den Namen des Betriebs eintragen."; return; }
        apply(c, "firma");
      };
    };
    // Speichern, PDF neu erstellen, Empfänger-Adresse und Text anpassen
    async function apply(company, billTo) {
      $("pd-status").textContent = "";
      try {
        const rec = await db.setInvoiceRecipient(cur.id, company, billTo);
        cur = { ...cur, recipient: { ...(rec || { ...rc(), bill_to: billTo, ...(company ? { company } : {}) }), ...(rc().paid_via ? { paid_via: rc().paid_via } : {}) } };
        await refresh();
        $("pd-status").textContent = billTo === "firma" ? `Rechnung jetzt an ${cur.recipient.company.name} (gleiche Nummer ${cur.number}).` : `Rechnung jetzt an ${cur.recipient.name} (gleiche Nummer ${cur.number}).`;
        draw();
      } catch (e) { $("pd-status").className = "form-error"; $("pd-status").style.color = ""; $("pd-status").textContent = e.message; }
    }
    // Zahlung offen / bezahlt umstellen (gleiche Nummer), PDF und E-Mail-Text neu
    async function setPaid(status) {
      $("pd-status").textContent = "";
      try {
        await db.setInvoiceStatus(cur.id, status);
        cur = { ...cur, status };
        await refresh();
        $("pd-status").textContent = status === "bezahlt" ? "Rechnung steht jetzt auf „bereits bezahlt“." : "Rechnung steht jetzt auf „noch offen“ – mit Bitte um Überweisung.";
        draw();
      } catch (e) { $("pd-status").className = "form-error"; $("pd-status").style.color = ""; $("pd-status").textContent = e.message; }
    }
    async function refresh() {
        const bytes = await EHFYDocs.invoice(cur, await issuer(true), loadFont, cfg.documents.paymentDays);
        URL.revokeObjectURL(pd.url);
        pd.file = new File([bytes], pd.file.name, { type: "application/pdf" });
        if (pd.mail) pd.mail.file = null;
        pd.url = URL.createObjectURL(pd.file);
        $("pd-open").href = pd.url; $("pd-download").href = pd.url;
        const m = billMail(cur);
        $("pd-to").value = m.to; $("pd-text").value = m.body;
        $("pd-status").className = "small"; $("pd-status").style.color = "var(--aid-dark)";
        if (!$("invoices-view").classList.contains("hidden")) loadInvoices();
    }
    draw();
  }

  // Quittungen/Rechnungen: vorhandene wiederverwenden, fehlende mit neuer Nummer anlegen
  // preview = true: fehlende Belege nur als Vorschau ohne Nummer (die Nummer wird erst beim Drucken oder Senden fest vergeben)
  // Beleg für einen Schüler zum Senden: steht er nicht auf der Teilnehmerliste, erst fragen
  async function billsForOne(type, r, course) {
    if (r.payment_method === OWN) throw new Error("Bei „PayPal privat“ wird keine Rechnung und keine Quittung erstellt.");
    // Wer ausdrücklich eine Rechnung/Quittung bekommt, kommt automatisch auf die Teilnehmerliste (siehe billsFor)
    return billsFor(type, [r], course, false, true);
  }
  // Wer bekommt automatisch einen Beleg mit fester Nummer? Nur wer auf der Teilnehmerliste steht
  // (Quittung zusätzlich nur bei Barzahlung). Alle anderen nur, wenn du ausdrücklich „erstellen“ drückst.
  const onList = r => !!r.on_list && r.payment_method !== OWN && r.status !== "storniert" && r.status !== "nicht_erschienen";
  const billable = (r, type) => onList(r) && (type === "rechnung" || r.payment_method === "bar");
  async function billsFor(type, people, course, preview, force) {
    const existing = await db.invoicesForRegistrations(people.map(r => r.id));
    const day = localDate(new Date(course.starts_at));
    // Quittung = bar am Kurstag bezahlt; Rechnung = normal mit Zahlungsziel ab heute
    const cash = type === "quittung";
    const out = [];
    for (const r of people.filter(x => x.payment_method !== OWN)) { // PayPal privat: kein Beleg
      // Rechnung für jemanden, der schon bezahlt hat (bar, PayPal, Überweisung): steht als „bereits bezahlt“ drauf
      // Bar bezahlt: Rechnung gleich als bezahlt. PayPal/Überweisung: erst offen (Geld evtl. noch nicht da) –
      // beim Senden kannst du selbst „noch offen“ oder „bereits bezahlt“ wählen.
      const paidVia = !cash && r.payment_method === "bar" ? "bar" : null;
      let inv = existing.find(i => i.registration_id === r.id && i.type === type);
      if (!inv && !billable(r, type) && !force) continue; // nicht auf der Teilnehmerliste: kein Beleg im Voraus
      if (!inv) {
        const data = {
          type, registration_id: r.id, status: cash || paidVia ? "bezahlt" : "offen", payment: cash ? "bar" : "ueberweisung",
          issued_on: cash ? day : localDate(new Date()), service_date: day,
          recipient: { name: `${r.first_name} ${r.last_name}`, birth_date: r.birth_date || null, street: r.street || "", zip: r.zip || "", city: r.city || "", email: r.email || "", ...(preview ? {} : { confirmed_at: new Date().toISOString() }), ...(paidVia ? { paid_via: paidVia } : {}), ...(!billable(r, type) ? { manual: true } : {}),
            // Zahlt eine Firma/Schule für den Schüler: Rechnung an diesen Empfänger
            ...(type === "rechnung" && r.bill_company && r.bill_company.name ? { company: r.bill_company, bill_to: "firma" } : {}) },
          items: [...EHFYDocs.receiptItems(r, course, cfg.packages),
            ...(Number(r.discount) > 0 ? [{ text: `Gutschein${r.discount_note ? ": " + r.discount_note : ""}`, qty: 1, price: -Number(r.discount) }] : [])]
        };
        inv = preview
          ? { ...data, preview: true, number: "Vorschau", total: data.items.reduce((n, i) => n + i.qty * i.price, 0) }
          : await db.createInvoice(data);
        // Beleg erstellt = Schüler gehört auf die Teilnehmerliste (zählt dann auch bei den Einnahmen)
        if (!preview && !r.on_list) { r.on_list = true; await db.updateRegistration(r.id, { on_list: true }).catch(() => {}); }
      }
      // Ältere Belege kennen das Geburtsdatum noch nicht
      out.push({ ...inv, recipient: { ...inv.recipient, birth_date: inv.recipient.birth_date || r.birth_date || null } });
    }
    return out;
  }

  // Ein Dokument-Typ als PDF-Bytes (eine Seite pro Teilnehmer, gleiche Reihenfolge)
  async function docBytes(kind, people, course, forMail, preview, force) {
    const D = window.EHFYDocs;
    // Deine Unterschrift kommt nur auf Bescheinigungen, die per E-Mail rausgehen
    if (kind === "bescheinigung") return D.certificates(await template("bescheinigung"), course, people, loadFont, { infoLeafletHanded: cfg.documents.infoLeafletHanded, signature: forMail ? await signatureBytes() : null });
    if (kind === "datenblatt") {
      const sheets = await D.datasheets(await template("datenblatt"), course, people, loadFont);
      if (people.length < 2) return sheets;
      // Alle Datenblätter eines Kurses: vorne die ausgefüllte Dokumentation (§ 68 FeV)
      const doc = await D.documentation(course, people.length, await issuer(), loadFont, {
        helper: people.length > 15 ? DOC_HELPER : "", approval: DOC_APPROVAL, printed: new Date() });
      return joinPdfs([doc, sheets]);
    }
    if (kind === "quittung" || kind === "rechnung") {
      const list = await billsFor(kind, people, course, preview, force);
      if (!list.length) return null; // niemand auf der Teilnehmerliste
      return kind === "quittung" ? receiptPdf(list) : D.invoices(list, await issuer(), loadFont, cfg.documents.paymentDays);
    }
    if (kind === "dokumentation") {
      // Dokumentation einzeln: Anzahl = anwesende Teilnehmende des Kurses
      const n = people.filter(r => r.status !== "storniert" && r.status !== "nicht_erschienen").length;
      return D.documentation(course, n, await issuer(), loadFont, { helper: n > 15 ? DOC_HELPER : "", approval: DOC_APPROVAL, printed: new Date() });
    }
    if (kind === "protokolle") {
      const list = people.filter(r => !r.sehtest_void_at && (r.sehtest_passed != null || stStarted(r)));
      if (!list.length) throw new Error("In diesem Kurs gibt es noch keine Sehtest-Protokolle.");
      return protocolsBytes(list, course);
    }
    if (kind === "teilnehmerliste") {
      const list = people.filter(r => r.on_list && r.status !== "storniert" && r.payment_method !== OWN);
      if (!list.length) throw new Error("Noch niemand für die Teilnehmerliste markiert. Bitte bei den Teilnehmern „Auf Teilnehmerliste“ ankreuzen.");
      return D.participantList(course, list, await issuer(), loadFont, cfg.packages);
    }
  }
  // Dokumentation: Ausbildungshelfer ab 16 Teilnehmenden, Anerkennung der Ausbildungsstelle
  const DOC_HELPER = "Canan Cinar";
  const DOC_APPROVAL = "Anerkannt nach § 68 FeV durch Bezirksregierung Arnsberg · AZ: 25.01.30-001/2019-001";
  async function joinPdfs(parts) {
    const { PDFDocument } = window.PDFLib;
    const out = await PDFDocument.create();
    for (const b of parts) { const d = await PDFDocument.load(b); (await out.copyPages(d, d.getPageIndices())).forEach(p => out.addPage(p)); }
    return out.save();
  }
  const DOC_NAMES = { dokumentation: "Dokumentation", protokolle: "Sehtest-Protokolle", teilnehmerliste: "Teilnehmerliste", bescheinigung: "Bescheinigungen", datenblatt: "Datenblaetter", quittung: "Quittungen", rechnung: "Rechnungen", alles: "Kursmappe" };
  // „alles“: pro Teilnehmer Datenblatt, Bescheinigung und Quittung hintereinander
  const BUNDLE = ["datenblatt", "bescheinigung", "quittung"];

  async function makeDoc(kind, people, course, win) {
    await ensurePdf();
    const who = people.length === 1 ? `_${people[0].last_name}_${people[0].first_name}` : "";
    const name = `${DOC_NAMES[kind]}_${localDate(new Date(course.starts_at))}_${course.location}${who}.pdf`;
    if ((kind === "quittung" || kind === "rechnung") && people.every(r => r.payment_method === OWN)) throw new Error("PayPal privat: Dafür wird kein Beleg erstellt.");
    const type = kind === "rechnung" ? "rechnung" : ["quittung", "alles"].includes(kind) ? "quittung" : null;
    const existing = type ? await db.invoicesForRegistrations(people.map(r => r.id)) : [];
    const has = r => existing.some(i => i.registration_id === r.id && i.type === type);
    // Einzelner Schüler, nicht auf der Teilnehmerliste: Beleg nur, wenn du ausdrücklich „erstellen“ drückst
    const single = kind !== "alles" && people.length === 1 && !has(people[0]) && !billable(people[0], type);
    // Kursmappe: wer eine Quittung bekommt, zuerst – so bleiben die Seiten richtig zugeordnet
    if (kind === "alles") people = [...people.filter(r => has(r) || billable(r, "quittung")), ...people.filter(r => !has(r) && !billable(r, "quittung"))];
    const build = (preview, force) => kind === "alles"
      ? Promise.all(BUNDLE.map(k => docBytes(k, people, course, false, preview))).then(parts => EHFYDocs.bundle(parts.filter(Boolean)))
      : docBytes(kind, people, course, false, preview, force).then(b => {
        if (!b) throw new Error("Dafür gibt es keinen Beleg: Niemand davon steht auf der Teilnehmerliste.");
        return b;
      });
    // Quittung/Rechnung: Fehlt noch ein Beleg, erst Vorschau – Nummern werden nur über den Knopf fest vergeben
    if (type) {
      // Auf der Teilnehmerliste (Quittung: bar bezahlt): Beleg steht direkt zur Verfügung.
      // Nur wer NICHT auf der Liste steht, bekommt erst die Vorschau und den Knopf „erstellen“.
      const missing = single ? 1 : 0;
      if (missing) {
        if (win && !win.closed) win.close();
        const label = type === "rechnung" ? "Rechnung" : "Quittung";
        const many = missing > 1 ? `${missing} ${label}en` : label;
        const skipped = single ? 0 : people.filter(r => !has(r) && !billable(r, type) && r.payment_method !== OWN).length;
        pdfDialog(await build(true, single), name.replace(".pdf", "_Vorschau.pdf"), null, {
          label: single ? `🖨 ${label} erstellen (Nummer wird vergeben, kommt auf die Teilnehmerliste)` : `🖨 ${many} drucken (Nummer wird jetzt vergeben)`,
          run: async () => { const bytes = await build(false, single); await markPrinted(type, people); pdfDialog(bytes, name); }
        });
        $("pd-title").textContent = `${label}-Vorschau – noch keine Nummer`;
        if (skipped) $("pd-name").textContent += ` · ${skipped} ${skipped === 1 ? "Schüler steht" : "Schüler stehen"} nicht auf der Teilnehmerliste und ${skipped === 1 ? "bekommt" : "bekommen"} keine ${label}.`;
        return;
      }
    }
    // Werden dabei neue Belege mit Nummer erstellt? Erst bestätigen.
    if (type) {
      const fresh = people.filter(r => !has(r) && billable(r, type));
      const L = type === "rechnung" ? "Rechnung" : "Quittung";
      if (fresh.length && !confirm(`${fresh.length === 1 ? `1 ${L}` : `${fresh.length} ${L}en`} jetzt mit fester Nummer erstellen?\n${fresh.slice(0, 12).map(r => `· ${r.last_name}, ${r.first_name}`).join("\n")}${fresh.length > 12 ? "\n…" : ""}`)) {
        if (win && !win.closed) win.close();
        return;
      }
    }
    const bytes = await build(false);
    if (type) await markPrinted(type, people);
    // Einzelner Beleg: drucken oder per E-Mail senden
    if (type && kind !== "alles" && people.length === 1) {
      const inv = (await db.invoicesForRegistrations([people[0].id])).find(i => i.type === type && i.status !== "storniert" && !i.draft && !String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr"));
      if (inv) { if (win && !win.closed) win.close(); return billOpen(inv, people[0]); }
    }
    showPdf(bytes, name, win);
  }
  // Je Schüler: Vorschau (ohne Nummer) oder erstellen (Nummer wird vergeben, Beleg steht dann unter „Rechnungen“)
  const billBtns = (r, invs) => ["quittung", "rechnung"].map(t => {
    const L = t === "quittung" ? "Quittung" : "Rechnung";
    const h = (invs || []).find(i => i.registration_id === r.id && i.type === t && i.status !== "storniert" && !i.draft);
    return h ? `<button class="btn btn-sm btn-ghost" type="button" data-bill="make" data-bill-type="${t}">📄 ${L} ${esc(h.number)} öffnen</button><button class="btn btn-sm btn-ghost" type="button" data-bill="edit" data-bill-id="${h.id}" title="${L} korrigieren">✎</button>`
      : billable(r, t) ? `<button class="btn btn-sm" type="button" data-bill="make" data-bill-type="${t}">📄 ${L} erstellen</button>`
      : `<button class="btn btn-sm btn-ghost" type="button" data-bill="preview" data-bill-type="${t}">${L}-Vorschau</button><button class="btn btn-sm" type="button" data-bill="make" data-bill-type="${t}">${L} erstellen</button>`;
  }).join("");
  async function billAction(mode, type, r, course, done, sure) {
    await ensurePdf();
    const L = type === "quittung" ? "Quittung" : "Rechnung";
    if (mode === "preview") {
      const b = await docBytes(type, [r], course, false, true, true);
      if (!b) throw new Error(`Für ${r.first_name} ${r.last_name} gibt es keine ${L}.`);
      pdfDialog(b, `${L}_Vorschau_${r.last_name}_${r.first_name}.pdf`, null, {
        label: `🖨 ${L} erstellen (Nummer wird vergeben${r.on_list ? "" : ", kommt auf die Teilnehmerliste"})`, run: () => billAction("make", type, r, course, done, true) });
      $("pd-title").textContent = `${L}-Vorschau – noch keine Nummer`;
      return;
    }
    // Neuer Beleg: erst bestätigen („erstellen“ vergibt die feste Nummer). Vorhandener: gleich öffnen.
    const ex = (await db.invoicesForRegistrations([r.id])).find(i => i.registration_id === r.id && i.type === type && i.status !== "storniert" && !i.draft
      && !String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr"));
    if (!ex && !sure && !confirm(`${L} für ${r.first_name} ${r.last_name} jetzt erstellen?\n\nSie bekommt eine feste Nummer${r.on_list ? "" : " und der Schüler kommt auf die Teilnehmerliste (zählt bei den Einnahmen)"}. Danach kannst du sie drucken oder per E-Mail senden.`)) return;
    const list = await billsForOne(type, r, course);
    if (!list.length) return;
    await markPrinted(type, [r]);
    await billOpen(list[0], r);
    if (done) done();
  }
  // Beleg zeigen: drucken (ohne deine Unterschrift) oder per E-Mail senden (mit Unterschrift) – jederzeit wieder
  async function billOpen(inv, r) {
    await ensurePdf();
    const L = inv.type === "quittung" ? "Quittung" : "Rechnung", days = cfg.documents.paymentDays;
    const print = inv.type === "quittung" ? await receiptPdf([inv]) : await EHFYDocs.invoices([inv], await issuer(), loadFont, days);
    const mailed = inv.type === "quittung" ? await receiptPdf([inv], true) : await EHFYDocs.invoices([inv], await issuer(true), loadFont, days);
    const m = billMail(inv);
    pdfDialog(print, `${L}_${inv.number}${r ? `_${r.last_name}_${r.first_name}` : ""}.pdf`, { ...m, to: m.to || (r && r.email) || "", file: mailed, registration_id: inv.registration_id });
    $("pd-title").textContent = `${L} ${inv.number}: drucken oder per E-Mail senden`;
    companyChooser(inv);
  }
  // Belege, die gedruckt (geöffnet) werden, bekommen den Vermerk „gedruckt“
  async function markPrinted(type, people) {
    try {
      const list = (await db.invoicesForRegistrations(people.map(r => r.id))).filter(i => i.type === type && !i.draft && !i.printed_at);
      await db.markInvoicesPrinted(list.map(i => i.id));
    } catch (e) { /* Vermerk nicht kritisch */ }
  }

  async function runDoc(kind, people, course = current, showError = msg => { $("doc-error").textContent = msg; }, noAsk) {
    showError("");
    if (!people.length) { showError("Es gibt keine angemeldeten Teilnehmer."); return; }
    const win = openTab();
    try {
      await makeDoc(kind, people, course, win);
      // Bescheinigungen gedruckt → kurz nachfragen, ob sie geschrieben sind, und abhaken
      if (!noAsk && (kind === "bescheinigung" || kind === "alles") && !document.querySelector("dialog[open]")) setTimeout(() => ehAsk(people, false), 600);
    }
    catch (e) { if (win) win.close(); showError(e.message); }
  }

  document.querySelectorAll("[data-doc]").forEach(b => {
    b.onclick = () => runDoc(b.dataset.doc, regs.filter(r => r.status !== "storniert").sort(byName));
  });
  $("p-rows").addEventListener("change", ev => {
    const sel = ev.target.closest("select[data-print]");
    if (!sel || !sel.value) return;
    const kind = sel.value;
    sel.value = "";
    const people = regs.filter(r => r.id === sel.dataset.print);
    if (kind === "bescheinigung-mail" || kind === "datenblatt-mail") {
      $("doc-error").textContent = "";
      docMail(kind.replace("-mail", ""), people[0], current).catch(e => { $("doc-error").textContent = e.message; });
      return;
    }
    if (kind.endsWith("-mail")) {
      $("doc-error").textContent = "";
      (async () => {
        await ensurePdf();
        const [inv] = await billsForOne(kind.replace("-mail", ""), people[0], current);
        if (!inv) return;
        await sendBill({ ...inv, recipient: { ...inv.recipient, email: inv.recipient.email || people[0].email || "" } });
      })().catch(e => { $("doc-error").textContent = e.message; });
      return;
    }
    runDoc(kind, people);
  });

  // ---------- Rechnungen ----------
  const INV_STATUS = {
    verzichtet: '<span class="pill pill-muted" title="Nicht bezahlt, Forderung ausgebucht – zählt nicht als Einnahme">verzichtet</span>',
    offen: '<span class="pill pill-warn">offen</span>',
    bezahlt: '<span class="pill">bezahlt</span>',
    storniert: '<span class="pill pill-muted">storniert</span>'
  };
  let invoices = [], invRegs = new Map();
  // Fürs Finanzamt (Download/Druck): nur Belege von Schülern auf der Teilnehmerliste, freie Rechnungen,
  // Ausfallgebühren und Belege, die du ausdrücklich erstellt hast
  // Bestätigt = über „erstellen“ bestätigt, per E-Mail gesendet oder nachträglich mit „✓ Bestätigen“ (ältere Belege)
  let confirmedIds = new Set();
  const isConfirmed = i => !!(i.sent_at || (i.recipient && i.recipient.confirmed_at) || confirmedIds.has(i.id));
  const loadConfirmed = async () => { confirmedIds = new Set(((await db.getSettings().catch(() => ({}))) || {}).confirmedInvoices || []); };
  const forOffice = i => {
    if (!isConfirmed(i)) return false; // nicht bestätigt: nicht im Download und nicht in der Sicherung
    if (!i.registration_id || (i.recipient && i.recipient.manual) || String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr")) return true;
    const r = invRegs.get(i.registration_id);
    return !r || (!!r.on_list && r.payment_method !== OWN);
  };
  const thisYear = new Date().getFullYear();
  $("inv-year").innerHTML = [thisYear + 1, thisYear, thisYear - 1, thisYear - 2]
    .map(y => `<option value="${y}" ${y === thisYear ? "selected" : ""}>${y}</option>`).join("");
  $("inv-year").onchange = () => { invMonth = ""; loadInvoices(); };
  const INV_MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
  let invMonth = ""; // Standard: ganzes Jahr, nach Monaten gegliedert
  const inMonth = i => !invMonth || i.issued_on.slice(5, 7) === invMonth;
  $("inv-month").onchange = () => { invMonth = $("inv-month").value; renderInvoiceRows(); };
  $("inv-search").addEventListener("input", () => renderInvoiceRows());
  // Alle Belege des gewählten Monats als eine PDF, in Nummernfolge
  async function printMonth(type, label) {
    $("inv-print-error").textContent = "";
    const list = invoices.filter(i => i.type === type && inMonth(i) && !i.draft && i.status !== "storniert" && issued(i) && forOffice(i)).sort((a, b) => a.seq - b.seq);
    if (!list.length) { $("inv-print-error").textContent = `Für diese Auswahl gibt es keine ${label}.`; return; }
    const win = openTab();
    try {
      await ensurePdf();
      const bytes = type === "quittung" ? await receiptPdf(list) : await EHFYDocs.invoices(list, await issuer(), loadFont, cfg.documents.paymentDays);
      showPdf(bytes, `${label}_${$("inv-year").value}${invMonth ? "-" + invMonth : ""}.pdf`, win);
    } catch (e) { if (win) win.close(); $("inv-print-error").textContent = e.message; }
  }
  // Rechnungen und Quittungen zusammen, in Nummernfolge, als eine PDF
  async function allBelegePdf(list) {
    await ensurePdf();
    const { PDFDocument } = window.PDFLib;
    const receiptsList = list.filter(i => i.type === "quittung"), billsList = list.filter(i => i.type !== "quittung");
    const load = async (bytes) => PDFDocument.load(bytes);
    const fromReceipts = receiptsList.length ? await load(await receiptPdf(receiptsList)) : null;
    const fromBills = billsList.length ? await load(await EHFYDocs.invoices(billsList, await issuer(), loadFont, cfg.documents.paymentDays)) : null;
    const out = await PDFDocument.create();
    for (const inv of list) {
      const isReceipt = inv.type === "quittung";
      const [page] = await out.copyPages(isReceipt ? fromReceipts : fromBills, [(isReceipt ? receiptsList : billsList).indexOf(inv)]);
      out.addPage(page);
    }
    return out.save();
  }
  // Stornierte Belege zählen nirgends mit: nicht drucken, nicht herunterladen, nicht in den Summen
  const belegeOf = all => (all ? invoices : invoices.filter(inMonth)).filter(i => !i.draft && i.status !== "storniert" && forOffice(i)).sort((a, b) => a.seq - b.seq);
  function saveFile(bytes, name) {
    // In der iPhone-App geht das Speichern über den PDF-Dialog
    if (appMode) return pdfDialog(bytes, name);
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  async function belegeAction(list, name, button, run) {
    const err = $("inv-print-error");
    err.textContent = "";
    if (!list.length) { err.textContent = "Für diese Auswahl gibt es keine Belege."; return; }
    const label = button.textContent;
    button.disabled = true; button.textContent = "Wird erstellt …";
    try { run(await allBelegePdf(list), name); }
    catch (e) { err.textContent = e.message; }
    finally { button.disabled = false; button.textContent = label; }
  }
  const periodName = all => `Belege_${$("inv-year").value}${!all && invMonth ? "-" + invMonth : ""}.pdf`;
  window.EHFYAdmin = { ensurePdf, showPdf, saveFile, openTab, loadFont, settingsChanged() { bankData = null; } };
  $("inv-print-all").onclick = async ev => {
    const list = belegeOf(false);
    if (!list.length) { $("inv-print-error").textContent = "Für diese Auswahl gibt es keine Belege."; return; }
    const win = openTab();
    await belegeAction(list, periodName(false), ev.target, (bytes, name) => showPdf(bytes, name, win));
    if (win && $("inv-print-error").textContent) win.close();
  };
  $("inv-dl-all").onclick = ev => belegeAction(belegeOf(false), periodName(false), ev.target, saveFile);
  $("inv-dl-year").onclick = ev => belegeAction(belegeOf(true), periodName(true), ev.target, saveFile);
  $("inv-print-bills").onclick = () => printMonth("rechnung", "Rechnungen");
  $("inv-print-receipts").onclick = () => printMonth("quittung", "Quittungen");

  // Schüler auf der Teilnehmerliste (bar, PayPal, Überweisung), die noch keinen Beleg haben – z. B. von vor dem Automatismus.
  // Nach deinem OK bekommen sie ihn nachträglich, fortlaufend nach Kursdatum.
  async function missingBills() {
    const y = $("inv-year").value;
    if (!courses.length) await loadCourses().catch(() => {});
    const cOf = r => courses.find(c => c.id === r.course_id);
    const cand = [...invRegs.values()].filter(r => r.on_list && ["bar", "paypal", "ueberweisung"].includes(r.payment_method)
      && r.status !== "storniert" && r.status !== "nicht_erschienen" && cOf(r) && String(dayOf(cOf(r).starts_at)).slice(0, 4) === y);
    if (!cand.length) return [];
    const ex = await db.invoicesForRegistrations(cand.map(r => r.id));
    return cand.filter(r => !ex.some(i => i.registration_id === r.id && i.status !== "storniert" && !String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr")))
      .sort((a, b) => cOf(a).starts_at.localeCompare(cOf(b).starts_at) || `${a.last_name} ${a.first_name}`.localeCompare(`${b.last_name} ${b.first_name}`, "de"));
  }
  async function showMissingBills() {
    const list = await missingBills();
    const cOf = r => courses.find(c => c.id === r.course_id);
    $("inv-missing").innerHTML = list.length ? `<div class="card" style="margin:0 0 14px;border-color:var(--danger)">
      <strong>${list.length} ${list.length === 1 ? "Schüler steht" : "Schüler stehen"} auf der Teilnehmerliste, aber ohne Beleg</strong>
      <p class="small muted" style="margin:4px 0 8px">Bar → Quittung, PayPal → Rechnung (bezahlt), Überweisung → Rechnung (offen). Nummern fortlaufend nach Kursdatum.</p>
      <details><summary class="small">Wer? (${list.length})</summary><ul class="small" style="margin:6px 0">${list.map(r => `<li>${kkName(r, `${esc(r.last_name)}, ${esc(r.first_name)}`)} · Kurs ${shortDay(cOf(r).starts_at)} · ${esc(payLabel(r.payment_method))}</li>`).join("")}</ul></details>
      <div class="btn-row" style="margin-top:8px"><button class="btn" type="button" id="inv-missing-go">Jetzt ${list.length} ${list.length === 1 ? "Beleg" : "Belege"} erstellen</button></div></div>` : "";
    const go = $("inv-missing-go");
    if (go) go.onclick = async () => {
      if (!confirm(`${list.length} ${list.length === 1 ? "Beleg" : "Belege"} mit fortlaufender Nummer erstellen?`)) return;
      go.disabled = true;
      for (let n = 0; n < list.length; n++) { go.textContent = `Erstelle ${n + 1} von ${list.length} …`; await autoBill(list[n], "sure"); }
      await loadInvoices();
    };
  }
  async function loadInvoices() {
    try {
      invoices = await db.listInvoices(Number($("inv-year").value));
      invRegs = new Map((await db.listAllRegistrations()).map(r => [r.id, r]));
      await loadConfirmed();
    } catch (e) { alert(e.message); return; }
    showMissingBills().catch(() => {});
    const valid = invoices.filter(i => i.status !== "storniert" && i.status !== "verzichtet" && issued(i));
    const open = valid.filter(i => i.status === "offen");
    const sum = list => list.reduce((s, i) => s + Number(i.total), 0);
    $("inv-stats").innerHTML = `
      <div class="stat"><b>${valid.length}</b><span>Belege ${$("inv-year").value}</span></div>
      <div class="stat"><b>${eur(sum(valid))}</b><span>Umsatz</span></div>
      <div class="stat"><b>${open.length}</b><span>offene Rechnungen</span></div>
      <div class="stat"><b>${eur(sum(open))}</b><span>noch offen</span></div>`;
    renderInvoiceRows();
  }
  // Ausgestellt = per E-Mail gesendet oder gedruckt. Nur diese stehen in der Liste; der Rest eingeklappt darunter.
  const issued = i => !!(i.sent_at || i.printed_at || i.draft);
  function renderInvoiceRows() {
    const counts = {};
    const notIssued = invoices.filter(i => i.status !== "storniert" && !issued(i));
    const live = invoices.filter(i => i.status !== "storniert"), cancelled = invoices.filter(i => i.status === "storniert");
    for (const i of live) counts[i.issued_on.slice(5, 7)] = (counts[i.issued_on.slice(5, 7)] || 0) + 1;
    $("inv-month").innerHTML = `<option value="">Ganzes Jahr (${live.length})</option>` + INV_MONTHS.map((m, n) => {
      const key = String(n + 1).padStart(2, "0");
      return `<option value="${key}" ${key === invMonth ? "selected" : ""}>${m} (${counts[key] || 0})</option>`;
    }).join("");
    // Suche (Nummer, Name, Betrieb, E-Mail): sucht im ganzen geladenen Jahr, auch Stornierte
    const words = ($("inv-search").value || "").toLowerCase().split(/\s+/).filter(Boolean);
    const hay = i => { const rc = i.recipient || {}, co = rc.company || {}; return [i.number, rc.name, rc.email, co.name, co.email, i.sent_to, ...(rc.history || []).map(h => h.name)].join(" ").toLowerCase(); };
    const shown = words.length ? invoices.filter(i => words.every(w => hay(i).includes(w))) : live.filter(inMonth);
    const hidden = []; // alle Belege stehen in der Liste; nicht ausgegebene sind dort gekennzeichnet
    $("inv-hidden").innerHTML = hidden.length ? `<details class="card" style="margin-top:16px"><summary><strong>Nicht gesendet und nicht gedruckt (${hidden.length})</strong> <span class="small muted">– stehen nicht in der Liste und zählen nirgends mit</span></summary>
      <p class="small muted">Belege, die irgendwann angelegt, aber nie per E-Mail verschickt oder als gedruckt vermerkt wurden. Hast du einen davon doch ausgedruckt und abgegeben, tippe auf „Wurde gedruckt“.</p>
      <div class="table-wrap"><table><thead><tr><th>Nr.</th><th>Datum</th><th>Art</th><th>Empfänger</th><th>Betrag</th><th></th></tr></thead><tbody>
      ${hidden.sort((a, b) => (b.seq || 0) - (a.seq || 0)).map(i => `<tr class="is-past"><td>${esc(i.number)}</td><td>${new Date(i.issued_on + "T12:00").toLocaleDateString("de-DE")}</td>
        <td>${i.type === "quittung" ? "Quittung" : "Rechnung"}</td><td>${invWho(i)}</td><td>${eur(i.total)}</td>
        <td><button class="btn btn-sm btn-outline" data-inv="pdf" data-id="${i.id}">PDF</button> <button class="btn btn-sm btn-outline" data-inv="printed" data-id="${i.id}">🖨 Wurde gedruckt</button></td></tr>`).join("")}</tbody></table></div></details>` : "";
    const of = t => shown.filter(i => i.type === t && !i.draft && forOffice(i)).length;
    $("inv-print-bills").textContent = `Nur Rechnungen (${of("rechnung")})`;
    $("inv-print-receipts").textContent = `Nur Quittungen (${of("quittung")})`;
    $("inv-print-all").textContent = `Alles drucken (${of("rechnung") + of("quittung")})`;
    $("inv-dl-all").textContent = `Herunterladen (${of("rechnung") + of("quittung")})`;
    $("inv-dl-year").textContent = `Ganzes Jahr herunterladen (${live.filter(i => !i.draft && forOffice(i)).length})`;
    $("inv-cancelled").innerHTML = cancelled.length ? `<details class="card" style="margin-top:16px"><summary><strong>Stornierte Belege (${cancelled.length})</strong> <span class="small muted">– zählen nirgends mit, nur zur Aufbewahrung</span></summary>
      <div class="table-wrap"><table><thead><tr><th>Nr.</th><th>Datum</th><th>Art</th><th>Empfänger</th><th>Betrag</th><th></th></tr></thead><tbody>
      ${cancelled.sort((a, b) => b.seq - a.seq).map(i => `<tr class="is-past"><td><strong>${esc(i.number)}</strong></td><td>${new Date(i.issued_on + "T12:00").toLocaleDateString("de-DE")}</td>
        <td>${i.type === "quittung" ? "Quittung" : "Rechnung"}</td><td>${invWho(i)}</td><td>${eur(i.total)}</td>
        <td><button class="btn btn-sm btn-outline" data-inv="pdf" data-id="${i.id}">PDF</button></td></tr>`).join("")}</tbody></table></div></details>` : "";
    const sent = shown.filter(i => i.sent_at && !i.draft).sort((a, b) => String(b.sent_at).localeCompare(String(a.sent_at)));
    $("inv-sent").innerHTML = `<details class="card" style="margin-bottom:16px"><summary><strong>✉ Per E-Mail verschickt (${sent.length})</strong> <span class="small muted">– wer hat eine Rechnung oder Quittung bekommen (${$("inv-month").selectedOptions[0] ? esc($("inv-month").selectedOptions[0].textContent.replace(/ \(\d+\)$/, "")) : ""})</span></summary>
      ${sent.length ? `<div class="table-wrap"><table><thead><tr><th>Gesendet am</th><th>Empfänger</th><th>Beleg</th><th>an E-Mail</th><th>Status</th></tr></thead><tbody>
      ${sent.map(i => `<tr><td>${new Date(i.sent_at).toLocaleDateString("de-DE")}</td><td><strong>${invWho(i)}</strong></td>
        <td>${i.type === "quittung" ? "Quittung" : "Rechnung"} ${esc(i.number)} · ${eur(i.total)}</td><td class="small">${esc(i.sent_to || "")}</td><td>${INV_STATUS[i.status]} <button class="btn btn-sm btn-ghost" type="button" data-show-mail="${i.id}" data-reg="${i.registration_id || ""}" data-who="${esc(billName(i))}">📄 Text</button></td></tr>`).join("")}
      </tbody></table></div>` : '<p class="muted small">In dieser Auswahl wurde noch nichts per E-Mail verschickt.</p>'}</details>`;
    const MONTH_NAME = d => new Date(d + "T12:00").toLocaleDateString("de-DE", { month: "long", year: "numeric" });
    let lastMonth = "";
    $("inv-rows").innerHTML = shown.length ? [...shown].sort((a, b) => String(b.issued_on).localeCompare(String(a.issued_on)) || (b.seq || 0) - (a.seq || 0)).map(i => {
      const m = String(i.issued_on).slice(0, 7), head = m !== lastMonth ? `<tr class="inv-month-row"><td colspan="7">${MONTH_NAME(i.issued_on)}</td></tr>` : "";
      lastMonth = m;
      return head + `
      <tr class="${i.status === "storniert" ? "is-past" : ""}">
        <td><strong>${esc(i.number)}</strong>${i.draft ? '<br><span class="small muted">Nummer folgt beim Abgleich</span>' : ""}</td>
        <td>${new Date(i.issued_on + "T12:00").toLocaleDateString("de-DE")}</td>
        <td>${i.type === "quittung" ? "Quittung" : "Rechnung"}</td>
        <td>${invWho(i)}${!isConfirmed(i) && i.status !== "storniert" ? `<br><span class="small" style="color:var(--danger)">nicht bestätigt – nicht im Download</span> <button class="btn btn-sm btn-ghost" data-inv="confirm" data-id="${i.id}">✓ Bestätigen</button>` : forOffice(i) ? "" : '<br><span class="small muted">nicht auf der Teilnehmerliste – nicht im Download</span>'}${i.registration_id ? "" : `<br><button class="btn btn-sm" data-inv="link" data-id="${i.id}">Schüler zuordnen</button>`}</td>
        <td><strong>${eur(i.total)}</strong></td>
        <td>${INV_STATUS[i.status]}${i.sent_at ? `<br><span class="mail-badge" title="${esc(i.sent_to || "")}">✉ gesendet ${new Date(i.sent_at).toLocaleDateString("de-DE")}</span>` : ""}${i.printed_at ? `<br><span class="small muted">🖨 gedruckt ${new Date(i.printed_at).toLocaleDateString("de-DE")}</span>` : ""}${!issued(i) && i.status !== "storniert" ? `<br><span class="small muted">noch nicht gesendet/gedruckt vermerkt</span> <button class="btn btn-sm btn-ghost" data-inv="printed" data-id="${i.id}">🖨 wurde gedruckt</button>` : ""}${i.status === "verzichtet" && i.waive_note ? `<br><span class="small muted">Grund: ${esc(i.waive_note)}</span>` : ""}</td>
        <td><div class="btn-row">
          <button class="btn btn-sm btn-outline" data-inv="pdf" data-id="${i.id}">👁 Ansehen</button>
          ${i.status !== "storniert" && !i.draft ? `<button class="btn btn-sm btn-outline" data-inv="mail" data-id="${i.id}">✉ ${i.sent_at ? "Erneut senden" : "Per E-Mail senden"}</button><button class="btn btn-sm btn-outline" data-inv="edit" data-id="${i.id}">✎ Ändern</button>` : ""}
          ${i.status === "offen" ? `<button class="btn btn-sm btn-outline" data-inv="paid" data-id="${i.id}">✓ bezahlt</button>${i.type === "rechnung" ? `<button class="btn btn-sm btn-outline" data-inv="waive" data-id="${i.id}" title="Nicht bezahlt – du verzichtest darauf">Verzichten</button>` : ""}` : ""}
          ${i.status === "bezahlt" || i.status === "verzichtet" ? `<button class="btn btn-sm btn-ghost" data-inv="reopen" data-id="${i.id}" title="Doch noch nicht bezahlt">↺ wieder offen</button>` : ""}
          ${i.status !== "storniert" ? `<button class="btn btn-sm btn-outline" data-inv="cancel" data-id="${i.id}" title="Stornieren">✕</button>` : ""}
        </div></td>
      </tr>`; }).join("") : '<tr><td colspan="7" class="muted">Für diese Auswahl gibt es keine Rechnungen oder Quittungen.</td></tr>';
  }

  // Beleg ohne Schüler: passenden Schüler suchen, zuordnen und fehlende Daten (Adresse, E-Mail, Geburtsdatum) ergänzen
  async function linkInvoiceAsk(inv) {
    const all = (await db.listAllRegistrations()).filter(r => r.status !== "storniert");
    const norm = t => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
    const name = norm(inv.recipient.name);
    const hits = all.filter(r => { const a = norm(`${r.first_name} ${r.last_name}`), b = norm(`${r.last_name} ${r.first_name}`); return a === name || b === name || name.includes(norm(r.last_name)) && name.includes(norm(r.first_name)); })
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const courseText = r => { const c = courses.find(x => x.id === r.course_id); return c ? `Kurs ${dayText(c.starts_at)}` : "nur Sehtest"; };
    let r = null;
    if (hits.length === 1 && confirm(`${inv.number} (${inv.recipient.name}) diesem Schüler zuordnen?\n\n${hits[0].first_name} ${hits[0].last_name} · geb. ${birthText(hits[0].birth_date)} · ${courseText(hits[0])}`)) r = hits[0];
    else if (hits.length > 1) {
      const pick = prompt(`Mehrere passende Schüler für ${inv.recipient.name}. Nummer eingeben:\n\n${hits.slice(0, 9).map((x, n) => `${n + 1}) ${x.first_name} ${x.last_name} · geb. ${birthText(x.birth_date)} · ${courseText(x)}`).join("\n")}`, "1");
      r = hits[Number(pick) - 1] || null;
    }
    if (!r) {
      const q = norm(prompt(`Keinen eindeutigen Schüler gefunden. Nachname des Schülers für ${inv.number} eingeben:`, (inv.recipient.name || "").split(" ").pop()) || "");
      if (!q) return;
      const list = all.filter(x => norm(x.last_name).includes(q) || norm(x.first_name).includes(q)).slice(0, 9);
      if (!list.length) { alert("Kein Schüler mit diesem Namen gefunden."); return; }
      const pick = prompt(`Nummer eingeben:\n\n${list.map((x, n) => `${n + 1}) ${x.first_name} ${x.last_name} · geb. ${birthText(x.birth_date)} · ${courseText(x)}`).join("\n")}`, "1");
      r = list[Number(pick) - 1];
      if (!r) return;
    }
    await db.linkInvoice(inv.id, r.id);
    // Fehlende Schüler-Daten aus der Rechnung ergänzen (vorhandene bleiben unverändert)
    const rc = inv.recipient || {}, patch = {};
    if (!r.street && rc.street) patch.street = rc.street;
    if (!r.zip && rc.zip) patch.zip = rc.zip;
    if (!r.city && rc.city) patch.city = rc.city;
    if (!r.email && rc.email) patch.email = rc.email;
    if (!r.birth_date && rc.birth_date) patch.birth_date = rc.birth_date;
    if (inv.type === "rechnung" && !r.payment_method && inv.status === "bezahlt") patch.payment_method = inv.payment === "bar" ? "bar" : "ueberweisung";
    if (Object.keys(patch).length) await db.updateRegistration(r.id, patch);
    const added = Object.keys(patch).map(k => ({ street: "Straße", zip: "PLZ", city: "Ort", email: "E-Mail", birth_date: "Geburtsdatum", payment_method: "Zahlart" }[k]));
    alert(`${inv.number} ist jetzt ${r.first_name} ${r.last_name} zugeordnet.${added.length ? `\nErgänzt: ${added.join(", ")}.` : ""}${!(r.street || patch.street) ? "\n\nAdresse fehlt noch: bitte unter Kurstag → Daten ändern eintragen." : ""}`);
  }
  async function invoicePdf(inv, win) {
    await ensurePdf();
    const bytes = inv.type === "quittung"
      ? await receiptPdf([inv])
      : await EHFYDocs.invoice(inv, await issuer(), loadFont, cfg.documents.paymentDays);
    showPdf(bytes, `${inv.type === "quittung" ? "Quittung" : "Rechnung"}_${inv.number}.pdf`, win);
  }

  // Stornierte Belege: nur ansehen
  $("inv-cancelled").addEventListener("click", async ev => {
    const b = ev.target.closest("button[data-inv='pdf']");
    if (!b) return;
    const inv = invoices.find(i => i.id === b.dataset.id), win = openTab();
    try { await invoicePdf(inv, win); } catch (e) { if (win) win.close(); alert(e.message); }
  });
  // Knöpfe in der eingeklappten Liste „nicht gesendet/gedruckt“ wie in der Hauptliste
  $("inv-hidden").addEventListener("click", ev => {
    const b = ev.target.closest("button[data-inv]");
    if (b) invAction(b).catch(e => alert(e.message));
  });
  async function invAction(b) {
    const inv = invoices.find(i => i.id === b.dataset.id);
    if (b.dataset.inv === "pdf") { const win = openTab(); try { await invoicePdf(inv, win); } catch (e) { if (win) win.close(); throw e; } }
    if (b.dataset.inv === "printed") { await db.markInvoicesPrinted([inv.id]); await loadInvoices(); }
  }
  $("inv-rows").addEventListener("click", async ev => {
    const b = ev.target.closest("button[data-inv]");
    if (!b) return;
    const inv = invoices.find(i => i.id === b.dataset.id);
    try {
      if (b.dataset.inv === "pdf") {
        const win = openTab();
        try { await invoicePdf(inv, win); } catch (e) { if (win) win.close(); throw e; }
      }
      if (b.dataset.inv === "mail") await sendBill(inv);
      if (b.dataset.inv === "edit") await correctBill(inv);
      if (b.dataset.inv === "printed") { await db.markInvoicesPrinted([inv.id]); await loadInvoices(); }
      if (b.dataset.inv === "confirm" && confirm(`${inv.type === "quittung" ? "Quittung" : "Rechnung"} ${inv.number} (${billName(inv)}) bestätigen? Sie kommt dann in den Download und in die Sicherung.`)) {
        const st = await db.getSettings();
        await db.saveSettings({ ...st, confirmedInvoices: [...new Set([...(st.confirmedInvoices || []), inv.id])] });
        await loadInvoices();
      }
      if (b.dataset.inv === "link") { await linkInvoiceAsk(inv); await loadInvoices(); }
      if (b.dataset.inv === "paid") { await db.setInvoiceStatus(inv.id, "bezahlt"); await loadInvoices(); }
      if (b.dataset.inv === "reopen" && confirm(`${inv.number} wieder auf „offen“ setzen (noch nicht bezahlt)?`)) { await db.setInvoiceStatus(inv.id, "offen"); await loadInvoices(); }
      if (b.dataset.inv === "waive") await waiveAsk(inv);
      if (b.dataset.inv === "cancel" && confirm(`${inv.number} stornieren?\n\nDie Nummer bleibt erhalten und wird als storniert markiert.`)) {
        await db.setInvoiceStatus(inv.id, "storniert"); await loadInvoices();
      }
    } catch (e) { alert(e.message); }
  });

  // ---------- Rechnungsempfänger je Schüler (Firma, Schule …) ----------
  const companyLine = r => `<div class="att-btns"><span class="small">${r.bill_company && r.bill_company.name ? `🏢 Rechnung an: <strong>${esc(r.bill_company.name)}</strong>` : "Rechnung an den Teilnehmer"}</span>
    <button class="btn btn-sm btn-ghost" type="button" data-bill-co>${r.bill_company && r.bill_company.name ? "Empfänger ändern" : "🏢 Firma/Schule zahlt …"}</button></div>`;
  function billCompanyAsk(r) {
    return new Promise(resolve => {
      const co = r.bill_company || {};
      const d = document.createElement("dialog");
      d.className = "qr-dlg";
      d.innerHTML = `<h3 style="margin:0 0 4px">Rechnungsempfänger für ${esc(r.first_name)} ${esc(r.last_name)}</h3>
        <p class="small muted" style="margin:0 0 10px">Zahlt eine Firma, Schule oder ein Amt? Dann geht die Rechnung an diesen Empfänger, mit „Teilnehmer/in: ${esc(r.first_name)} ${esc(r.last_name)}“. Gibt es schon eine Rechnung, wird sie mit gleicher Nummer umgestellt.</p>
        <div class="form-grid">
          <div class="field full"><label for="bc-name">Firma / Schule</label><input id="bc-name" value="${esc(co.name || "")}"></div>
          <div class="field full"><label for="bc-attn">z. Hd. (freiwillig)</label><input id="bc-attn" value="${esc(co.attn || "")}"></div>
          <div class="field full"><label for="bc-street">Straße und Nr.</label><input id="bc-street" value="${esc(co.street || "")}"></div>
          <div class="field"><label for="bc-zip">PLZ</label><input id="bc-zip" inputmode="numeric" value="${esc(co.zip || "")}"></div>
          <div class="field"><label for="bc-city">Ort</label><input id="bc-city" value="${esc(co.city || "")}"></div>
          <div class="field full"><label for="bc-email">E-Mail (für die Rechnung)</label><input id="bc-email" type="email" value="${esc(co.email || "")}"></div>
        </div>
        <p class="form-error" id="bc-error" role="alert"></p>
        <div class="btn-row"><button class="btn" type="button" id="bc-ok">Speichern</button>${co.name ? '<button class="btn btn-ghost" type="button" id="bc-del">Doch der Teilnehmer zahlt</button>' : ""}<button class="btn btn-ghost" type="button" id="bc-cancel">Abbrechen</button></div>`;
      document.body.appendChild(d);
      const close = () => { d.close(); d.remove(); resolve(); };
      $("bc-cancel").onclick = close;
      const apply = async company => {
        await db.updateRegistration(r.id, { bill_company: company });
        r.bill_company = company;
        // Vorhandene Rechnung (Kursgebühr) gleich mit umstellen – gleiche Nummer
        const bill = (await db.invoicesForRegistrations([r.id])).find(i => i.type === "rechnung" && i.status !== "storniert" && !String(i.items?.[0]?.text || "").startsWith("Ausfallgebühr"));
        if (bill) await db.setInvoiceRecipient(bill.id, company, company ? "firma" : "person");
        close();
      };
      $("bc-ok").onclick = async () => {
        const c = { name: $("bc-name").value.trim(), attn: $("bc-attn").value.trim(), street: $("bc-street").value.trim(), zip: $("bc-zip").value.trim(), city: $("bc-city").value.trim(), email: $("bc-email").value.trim() };
        if (!c.name) { $("bc-error").textContent = "Bitte den Namen der Firma oder Schule eintragen."; return; }
        try { await apply(c); } catch (e) { $("bc-error").textContent = e.message; }
      };
      if ($("bc-del")) $("bc-del").onclick = async () => { try { await apply(null); } catch (e) { $("bc-error").textContent = e.message; } };
      d.showModal();
    });
  }

  // Verzichten mit Grund: Frist überschritten, Kulanz, Gutschein oder eigener Text
  const WAIVE_REASONS = ["Zahlungsfrist nach Aufforderung überschritten", "Kulanz", "Gutschein", "Sonstiges"];
  function waiveAsk(inv) {
    return new Promise(resolve => {
      const d = document.createElement("dialog");
      d.className = "qr-dlg";
      d.innerHTML = `<h3 style="margin:0 0 4px">Auf ${esc(inv.number)} verzichten</h3>
        <p class="small muted" style="margin:0 0 10px">${esc(billName(inv))} · ${eur(inv.total)}. Die Rechnung bleibt mit ihrer Nummer erhalten, wird als „verzichtet“ vermerkt und zählt nicht als Einnahme. Später wieder auf „offen“ setzbar.</p>
        <div class="waive-reasons">${WAIVE_REASONS.map((t, n) => `<label><input type="radio" name="wv" value="${esc(t)}" ${n === 0 ? "checked" : ""}> ${esc(t)}</label>`).join("")}</div>
        <div class="field" style="margin-top:8px"><label for="wv-note">Notiz (freiwillig)</label><input id="wv-note" maxlength="200" placeholder="z. B. 2 Erinnerungen ohne Antwort"></div>
        <p class="form-error" id="wv-error" role="alert"></p>
        <div class="btn-row"><button class="btn" type="button" id="wv-ok">Verzichten</button><button class="btn btn-ghost" type="button" id="wv-cancel">Abbrechen</button></div>`;
      document.body.appendChild(d);
      const close = () => { d.close(); d.remove(); resolve(); };
      $("wv-cancel").onclick = close;
      $("wv-ok").onclick = async () => {
        const reason = (d.querySelector('input[name="wv"]:checked') || {}).value || "";
        const extra = $("wv-note").value.trim();
        if (reason === "Sonstiges" && !extra) { $("wv-error").textContent = "Bitte bei „Sonstiges“ kurz den Grund eintragen."; return; }
        const note = reason === "Sonstiges" ? extra : extra ? `${reason}: ${extra}` : reason;
        try { await db.waiveInvoice(inv.id, note); close(); await loadInvoices(); } catch (e) { $("wv-error").textContent = e.message; }
      };
      d.showModal();
    });
  }

  // Beleg korrigieren: Name, Adresse, E-Mail. Gleiche Nummer, alte Angaben bleiben als Verlauf erhalten.
  // Bankverbindung kommt immer aus den Einstellungen – dort ändern, dann neu öffnen/senden.
  function correctBill(inv) {
    return new Promise(resolve => {
      const rc = inv.recipient || {}, L = inv.type === "quittung" ? "Quittung" : "Rechnung";
      const d = document.createElement("dialog");
      d.className = "qr-dlg";
      d.innerHTML = `<h3 style="margin:0 0 4px">${L} ${esc(inv.number)} korrigieren</h3>
        <p class="small muted" style="margin:0 0 10px">Für falschen Namen, falsche Adresse oder E-Mail. Nummer, Datum, Betrag und Leistung bleiben gleich; die alten Angaben werden aufbewahrt, auf dem Beleg steht „Korrigiert am …“. Ist der <strong>Betrag oder die Leistung</strong> falsch: ${L} stornieren (✕) und neu erstellen.</p>
        <div class="form-grid">
          <div class="field full"><label for="ce-name">Name</label><input id="ce-name" value="${esc(rc.name || "")}"></div>
          <div class="field full"><label for="ce-street">Straße und Nr.</label><input id="ce-street" value="${esc(rc.street || "")}"></div>
          <div class="field"><label for="ce-zip">PLZ</label><input id="ce-zip" inputmode="numeric" value="${esc(rc.zip || "")}"></div>
          <div class="field"><label for="ce-city">Ort</label><input id="ce-city" value="${esc(rc.city || "")}"></div>
          <div class="field full"><label for="ce-email">E-Mail</label><input id="ce-email" type="email" value="${esc(rc.email || "")}"></div>
        </div>
        ${inv.type === "rechnung" ? `<div class="pd-who" style="margin-top:10px"><span class="small"><strong>Rechnungsempfänger:</strong></span>
          <label><input type="radio" name="ce-who" value="person" ${rc.bill_to === "firma" && rc.company && rc.company.name ? "" : "checked"}> Teilnehmer/in (Name oben)</label>
          <label><input type="radio" name="ce-who" value="firma" ${rc.bill_to === "firma" && rc.company && rc.company.name ? "checked" : ""}> Betrieb / Firma (zahlt für den Teilnehmer)</label></div>
        <div class="form-grid" id="ce-co" style="margin-top:6px">
          <div class="field full"><label for="ce-co-name">Betrieb / Firma</label><input id="ce-co-name" value="${esc((rc.company || {}).name || "")}"></div>
          <div class="field full"><label for="ce-co-attn">z. Hd. (freiwillig)</label><input id="ce-co-attn" value="${esc((rc.company || {}).attn || "")}"></div>
          <div class="field full"><label for="ce-co-street">Straße und Nr.</label><input id="ce-co-street" value="${esc((rc.company || {}).street || "")}"></div>
          <div class="field"><label for="ce-co-zip">PLZ</label><input id="ce-co-zip" inputmode="numeric" value="${esc((rc.company || {}).zip || "")}"></div>
          <div class="field"><label for="ce-co-city">Ort</label><input id="ce-co-city" value="${esc((rc.company || {}).city || "")}"></div>
          <div class="field full"><label for="ce-co-email">E-Mail des Betriebs</label><input id="ce-co-email" type="email" value="${esc((rc.company || {}).email || "")}"></div>
        </div>` : ""}
        <p class="small muted">Bankverbindung falsch? Unter Mehr → Einstellungen → Bankverbindung ändern – sie wird beim nächsten Öffnen oder Senden automatisch übernommen.</p>
        <p class="form-error" id="ce-error" role="alert"></p>
        <div class="btn-row"><button class="btn" type="button" id="ce-mail">Speichern und neu senden</button><button class="btn btn-ghost" type="button" id="ce-pdf">Speichern und öffnen</button><button class="btn btn-ghost" type="button" id="ce-cancel">Abbrechen</button></div>`;
      document.body.appendChild(d);
      const close = () => { d.close(); d.remove(); resolve(); };
      $("ce-cancel").onclick = close;
      // Betriebsfelder nur zeigen, wenn „Betrieb“ gewählt ist
      const showCo = () => { const co = $("ce-co"); if (co) co.classList.toggle("hidden", (d.querySelector('input[name="ce-who"]:checked') || {}).value !== "firma"); };
      d.querySelectorAll('input[name="ce-who"]').forEach(x => x.onchange = showCo); showCo();
      const save = async () => {
        const ch = { name: $("ce-name").value.trim(), street: $("ce-street").value.trim(), zip: $("ce-zip").value.trim(), city: $("ce-city").value.trim(), email: $("ce-email").value.trim() };
        if (!ch.name) throw new Error("Bitte einen Namen eintragen.");
        const same = ["name", "street", "zip", "city", "email"].every(k => (rc[k] || "") === ch[k]);
        let cur = inv;
        if (!same) cur = { ...cur, recipient: await db.correctInvoiceRecipient(inv.id, ch) };
        // Empfänger Teilnehmer oder Betrieb (nur Rechnungen)
        const who = (d.querySelector('input[name="ce-who"]:checked') || {}).value;
        if (inv.type === "rechnung" && who) {
          const old = rc.company || {}, wasFirma = rc.bill_to === "firma" && !!old.name;
          if (who === "firma") {
            const co = { name: $("ce-co-name").value.trim(), attn: $("ce-co-attn").value.trim(), street: $("ce-co-street").value.trim(),
              zip: $("ce-co-zip").value.trim(), city: $("ce-co-city").value.trim(), email: $("ce-co-email").value.trim() };
            if (!co.name) throw new Error("Bitte den Namen des Betriebs eintragen.");
            const coSame = wasFirma && ["name", "attn", "street", "zip", "city", "email"].every(k => (old[k] || "") === co[k]);
            if (!coSame) cur = { ...cur, recipient: await db.setInvoiceRecipient(inv.id, co, "firma") };
          } else if (wasFirma) cur = { ...cur, recipient: await db.setInvoiceRecipient(inv.id, null, "person") };
        }
        return cur;
      };
      $("ce-mail").onclick = async () => { try { const fresh = await save(); close(); await loadInvoices(); await sendBill(fresh); } catch (e) { $("ce-error").textContent = e.message; } };
      $("ce-pdf").onclick = async () => { const win = openTab(); try { const fresh = await save(); close(); await loadInvoices(); await invoicePdf(fresh, win); } catch (e) { if (win) win.close(); $("ce-error").textContent = e.message; } };
      d.showModal();
    });
  }

  // Neue Rechnung mit freien Positionen
  const idlg = $("inv-dialog");
  function itemRow(it = { text: "", qty: 1, price: "" }) {
    const row = document.createElement("div");
    row.className = "iv-item";
    row.style.cssText = "display:grid;grid-template-columns:1fr 70px 100px 42px;gap:8px;align-items:end;margin-bottom:10px";
    row.innerHTML = `
      <div class="field"><label>Beschreibung</label><textarea rows="2" style="min-height:56px" required>${esc(it.text)}</textarea></div>
      <div class="field"><label>Menge</label><input type="number" min="0" step="any" value="${it.qty}" required></div>
      <div class="field"><label>Preis €</label><input type="number" min="0" step="0.01" value="${it.price}" required></div>
      <button type="button" class="btn btn-sm btn-ghost" title="Position entfernen">✕</button>`;
    row.querySelector("button").onclick = () => { row.remove(); sumItems(); };
    row.addEventListener("input", sumItems);
    $("iv-items").appendChild(row);
  }
  function readItems() {
    return [...$("iv-items").querySelectorAll(".iv-item")].map(r => {
      const [qty, price] = r.querySelectorAll("input");
      return { text: r.querySelector("textarea").value.trim(), qty: Number(qty.value), price: Number(price.value) };
    }).filter(i => i.text);
  }
  function sumItems() { $("iv-sum").textContent = eur(readItems().reduce((s, i) => s + i.qty * i.price, 0)); }

  $("iv-add").onclick = () => itemRow();

  // Namensvorschläge aus deinen Anmeldungen (zuletzt besuchte Kurse zuerst). Antippen übernimmt alle Daten.
  let ivPeople = [], ivCourses = {}, ivPick = null;
  async function loadIvPeople() {
    try {
      const [regsAll, list] = await Promise.all([db.listAllRegistrations(), db.listCourses()]);
      ivCourses = Object.fromEntries(list.map(c => [c.id, c]));
      const when = r => { const c = ivCourses[r.course_id]; return c ? c.starts_at : r.legacy_course_date ? `${r.legacy_course_date}T10:00:00` : r.created_at || ""; };
      ivPeople = regsAll.filter(r => r.status !== "storniert" && (r.first_name || r.last_name))
        .map(r => ({ r, when: when(r) })).sort((a, b) => String(b.when).localeCompare(String(a.when)));
    } catch { ivPeople = []; }
  }
  function ivSuggest() {
    const box = $("iv-sugg"), q = $("iv-name").value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const hits = ivPeople.filter(({ r }) => { const t = `${r.first_name} ${r.last_name} ${r.last_name} ${r.city || ""}`.toLowerCase(); return words.every(w => t.includes(w)); }).slice(0, 8);
    if (!hits.length) { box.classList.add("hidden"); return; }
    box.innerHTML = hits.map(({ r, when }, n) => `<button type="button" data-ivp="${n}" style="display:block;width:100%;text-align:left;padding:10px 12px;border:0;border-bottom:1px solid var(--line,#eee);background:none;font:inherit;cursor:pointer">
        <strong>${esc(r.first_name)} ${esc(r.last_name)}</strong><span class="small muted" style="display:block">${when ? "Kurs " + new Date(when).toLocaleDateString("de-DE") : "ohne Kurs"}${r.city ? " · " + esc(r.city) : ""}${r.on_list ? " · auf Teilnehmerliste" : ""}</span></button>`).join("");
    box.querySelectorAll("[data-ivp]").forEach(b => b.onmousedown = b.onclick = ev => { ev.preventDefault(); ivTake(hits[Number(b.dataset.ivp)].r); });
    box.classList.remove("hidden");
  }
  async function ivTake(r) {
    $("iv-sugg").classList.add("hidden");
    $("iv-name").value = `${r.first_name} ${r.last_name}`;
    $("iv-street").value = r.street || ""; $("iv-zip").value = r.zip || ""; $("iv-city").value = r.city || ""; $("iv-email").value = r.email || "";
    const c = ivCourses[r.course_id] || (r.legacy_course_date ? { starts_at: `${r.legacy_course_date}T10:00:00` } : null);
    if (c) $("iv-service").value = localDate(new Date(c.starts_at));
    $("iv-cash").checked = r.payment_method === "bar";
    // Positionen wie beim Kurs, mit dem Teilnehmer dabei (falls die Rechnung später an einen Betrieb geht)
    $("iv-items").innerHTML = "";
    const who = `Teilnehmer/in: ${r.first_name} ${r.last_name}${r.birth_date ? ", geb. " + birthText(r.birth_date) : ""}`;
    const items = c ? EHFYDocs.receiptItems(r, c, cfg.packages) : [{ text: "Erste-Hilfe-Kurs", qty: 1, price: cfg.prices.kurs }];
    items.forEach((it, k) => itemRow({ ...it, text: k === 0 ? `${it.text}\n${who}` : it.text }));
    if (Number(r.discount) > 0) itemRow({ text: `Gutschein${r.discount_note ? ": " + r.discount_note : ""}`, qty: 1, price: -Number(r.discount) });
    sumItems();
    // Mit der Anmeldung verknüpfen – außer sie hat schon eine gültige Rechnung
    let note = "";
    try {
      const old = (await db.invoicesForRegistrations([r.id])).find(i => i.type === "rechnung" && i.status !== "storniert");
      ivPick = old ? null : r;
      if (old) note = ` Achtung: ${r.first_name} hat schon die Rechnung Nr. ${old.number}. Die neue wird nicht mit der Anmeldung verknüpft.`;
    } catch { ivPick = r; }
    $("iv-picked").textContent = `Daten von ${r.first_name} ${r.last_name} übernommen${c ? " (Kurs " + new Date(c.starts_at).toLocaleDateString("de-DE") + ")" : ""}. Du kannst alles noch ändern.${note}`;
    $("iv-picked").classList.remove("hidden");
  }
  // Name später ändern (z. B. Firma statt Schüler) behält die Verknüpfung; Feld leeren hebt sie auf
  $("iv-name").addEventListener("input", () => { if (!$("iv-name").value.trim()) { ivPick = null; $("iv-picked").classList.add("hidden"); } ivSuggest(); });
  $("iv-name").addEventListener("focus", ivSuggest);
  $("iv-name").addEventListener("blur", () => setTimeout(() => $("iv-sugg").classList.add("hidden"), 200));

  $("inv-new").onclick = () => {
    ivPick = null; $("iv-picked").classList.add("hidden"); $("iv-sugg").classList.add("hidden");
    loadIvPeople();
    $("inv-form").reset();
    $("iv-items").innerHTML = "";
    itemRow({ text: "Erste-Hilfe-Schulung", qty: 1, price: cfg.prices.kurs });
    $("iv-date").value = localDate(new Date());
    $("iv-error").textContent = "";
    sumItems();
    idlg.showModal();
  };
  $("inv-form").addEventListener("submit", async ev => {
    if (ev.submitter?.value !== "save") return;
    ev.preventDefault();
    const items = readItems();
    if (!items.length) { $("iv-error").textContent = "Bitte mindestens eine Position eintragen."; return; }
    const bar = $("iv-cash").checked;
    const win = openTab();
    try {
      const inv = await db.createInvoice({
        type: "rechnung", items, payment: bar ? "bar" : "ueberweisung", status: bar ? "bezahlt" : "offen",
        issued_on: $("iv-date").value, service_date: $("iv-service").value || null,
        ...(ivPick ? { registration_id: ivPick.id } : {}),
        recipient: { name: $("iv-name").value.trim(), street: $("iv-street").value.trim(), zip: $("iv-zip").value.trim(), city: $("iv-city").value.trim(), email: $("iv-email").value.trim(), confirmed_at: new Date().toISOString(),
          ...(ivPick ? { birth_date: ivPick.birth_date || null, manual: true } : {}) }
      });
      idlg.close();
      // Freie Rechnung (z. B. AED-Einweisung, Gruppe): zählt bei den Rechnungen, kommt auf keine Teilnehmerliste
      await db.markInvoicesPrinted([inv.id]).catch(() => {});
      $("inv-year").value = String(inv.year);
      await loadInvoices();
      await invoicePdf(inv, win);
    } catch (e) { if (win) win.close(); $("iv-error").textContent = e.message; }
  });

  // ---------- Push-Mitteilungen auf diesem Gerät ----------
  const pushSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const b64ToBytes = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), c => c.charCodeAt(0));
  const pushMsg = t => { $("push-status").textContent = t; };

  // Ist das Gerät noch mit einem alten Schlüssel angemeldet (z. B. nach Schlüsselwechsel)? Dann neu anmelden.
  const sameKey = (sub, key) => {
    const a = sub && sub.options && sub.options.applicationServerKey;
    if (!a || !key) return true;
    const x = new Uint8Array(a), y = b64ToBytes(key);
    return x.length === y.length && x.every((v, i) => v === y[i]);
  };
  async function pushRenew() {
    try {
      if (!pushSupported || !db.live || !cfg.vapidPublicKey || Notification.permission !== "granted") return;
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && await reg.pushManager.getSubscription();
      if (!sub) return;
      // Passt der Schlüssel: Anmeldung in Supabase auffrischen (falls sie dort entfernt wurde)
      if (sameKey(sub, cfg.vapidPublicKey)) return db.savePushSubscription(sub.toJSON(), navigator.userAgent.slice(0, 120));
      await db.removePushSubscription(sub.endpoint).catch(() => {});
      await sub.unsubscribe();
      const fresh = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.vapidPublicKey) });
      await db.savePushSubscription(fresh.toJSON(), navigator.userAgent.slice(0, 120));
    } catch (e) { /* beim nächsten Öffnen wieder versuchen */ }
  }
  setTimeout(pushRenew, 3000);
  async function renderPush() {
    await pushRenew();
    $("push-on").classList.add("hidden");
    $("push-off").classList.add("hidden");
    $("push-test").classList.add("hidden");
    if (isIos && !appMode) return pushMsg("Auf dem iPhone gehen Mitteilungen nur in der installierten App: In Safari auf Teilen → „Zum Home-Bildschirm“, dann die App von dort öffnen.");
    if (!pushSupported) return pushMsg("Dieser Browser unterstützt keine Mitteilungen.");
    if (Notification.permission === "denied") return pushMsg("Mitteilungen sind für diese App blockiert. Du kannst sie in den Einstellungen deines Geräts wieder erlauben.");
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) {
      $("push-off").classList.remove("hidden");
      $("push-test").classList.remove("hidden");
      pushMsg("Eingeschaltet: Dieses Gerät meldet neue Anmeldungen.");
    } else {
      $("push-on").classList.remove("hidden");
      if (Notification.permission === "granted") $("push-test").classList.remove("hidden");
      pushMsg("Ausgeschaltet.");
    }
  }
  $("push-on").onclick = async () => {
    try {
      if (await Notification.requestPermission() !== "granted") return renderPush();
      if (!db.live || !cfg.vapidPublicKey) {
        pushMsg("Erlaubt. Echte Mitteilungen kommen erst, wenn Supabase eingerichtet ist – „Test-Mitteilung“ funktioniert schon.");
        $("push-test").classList.remove("hidden");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const old = await reg.pushManager.getSubscription();
      if (old) { await db.removePushSubscription(old.endpoint).catch(() => {}); await old.unsubscribe(); }
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.vapidPublicKey) });
      await db.savePushSubscription(sub.toJSON(), navigator.userAgent.slice(0, 120));
      await renderPush();
    } catch (e) { pushMsg("Hat nicht geklappt: " + e.message); }
  };
  $("push-off").onclick = async () => {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub) { await db.removePushSubscription(sub.endpoint); await sub.unsubscribe(); }
      await renderPush();
    } catch (e) { pushMsg("Hat nicht geklappt: " + e.message); }
  };
  $("push-test").onclick = async () => {
    try {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification("Neue Anmeldung", { body: "Max Mustermann hat sich für den Erste-Hilfe-Kurs am So., 08.11. in Siegen angemeldet. (Test)", icon: "assets/icon-192.png" });
    } catch (e) { pushMsg("Hat nicht geklappt: " + e.message); }
  };

  // ---------- Unterschrift: einmal mit Finger oder Maus zeichnen, geschützt gespeichert (als kleine PDF) ----------
  const signatureBytes = () => db.getTemplate("unterschrift").catch(() => null);
  // Gezeichnete Unterschrift (PNG) als eine PDF-Seite, wie die hinterlegte Unterschrift
  async function sigToPdf(png) {
    await ensurePdf();
    const { PDFDocument } = window.PDFLib, pdf = await PDFDocument.create();
    const img = await pdf.embedPng(png);
    pdf.addPage([img.width, img.height]).drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    return pdf.save();
  }
  const bigSign = title => EHFYSign.big({ title, ok: "Unterschrift bestätigen" });

  // Einstellungen: Tippen aufs Feld öffnet das große Unterschriftsfeld, danach wird gespeichert
  // Einstellungen: Knopf öffnet sofort das große Feld (quer); nach „Unterschrift bestätigen“ wird gleich gespeichert
  function signaturePad() {
    $("sig-open").onclick = async () => {
      $("sig-msg").textContent = "";
      const png = await bigSign("Deine Unterschrift");
      if (!png) return;
      $("sig-preview").innerHTML = `<img src="${png}" alt="Deine Unterschrift">`;
      $("sig-preview").classList.remove("hidden");
      $("sig-msg").textContent = "Wird gespeichert …";
      try {
        await db.saveTemplate("unterschrift", new Blob([await sigToPdf(png)], { type: "application/pdf" }));
        $("sig-msg").textContent = "✓ Unterschrift gespeichert.";
        await showSignature();
      } catch (e) { $("sig-msg").textContent = e.message; }
    };
  }
  async function showSignature() {
    const has = !!(await signatureBytes());
    $("sig-state").innerHTML = has ? '<span class="pill">Unterschrift hinterlegt</span> Neu unterschreiben ersetzt sie.' : '<span class="pill pill-warn">fehlt noch</span>';
    $("sig-open").textContent = has ? "✍ Neu unterschreiben (großes Feld, quer)" : "✍ Unterschreiben (großes Feld, quer)";
  }
  if ($("sig-open")) { signaturePad(); }

  // ---------- Vorlagen ----------
  async function renderTemplates() {
    showSignature().catch(() => {});
    const cards = await Promise.all(Object.entries(TEMPLATES).map(async ([key, label]) => {
      const has = Boolean(await db.getTemplate(key).catch(() => null));
      return `<div class="card">
        <h3>${label}</h3>
        <p>${has ? '<span class="pill">Vorlage vorhanden</span>' : '<span class="pill pill-warn">fehlt noch</span>'}</p>
        <div class="field" style="margin:14px 0"><label for="tpl-${key}">PDF hochladen${has ? " (ersetzt die bisherige)" : ""}</label>
          <input type="file" id="tpl-${key}" accept="application/pdf" data-tpl="${key}"></div>
        <button class="btn btn-sm btn-ghost" data-test="${key}" ${has ? "" : "disabled"}>Testdruck mit Beispieldaten</button>
        <p class="form-error" id="tpl-err-${key}"></p>
      </div>`;
    }));
    $("tpl-cards").innerHTML = cards.join("");
  }
  $("tpl-cards").addEventListener("change", async ev => {
    const input = ev.target.closest("input[data-tpl]");
    if (!input || !input.files[0]) return;
    const key = input.dataset.tpl, file = input.files[0];
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") { $("tpl-err-" + key).textContent = "Bitte eine PDF-Datei wählen."; return; }
    try { await db.saveTemplate(key, file); await renderTemplates(); } catch (e) { $("tpl-err-" + key).textContent = e.message; }
  });
  $("tpl-cards").addEventListener("click", async ev => {
    const b = ev.target.closest("button[data-test]");
    if (!b) return;
    const sample = [{ first_name: "Max", last_name: "Mustermann", birth_date: "2008-01-15", street: "Musterstraße 1", zip: "57072", city: "Siegen", package: "komplett" }];
    const course = { starts_at: new Date().toISOString(), location: cfg.defaultLocation, address: cfg.defaultAddress };
    const win = openTab();
    try {
      // Testdruck der Quittung ohne echte Nummer
      if (b.dataset.test === "quittung") {
        await ensurePdf();
        const items = EHFYDocs.receiptItems(sample[0], course, cfg.packages);
        const bytes = await receiptPdf([{ number: "MUSTER", status: "bezahlt", issued_on: localDate(new Date()), total: items[0].price, items,
          recipient: { name: "Max Mustermann", birth_date: sample[0].birth_date } }]);
        showPdf(bytes, "Quittung_Muster.pdf", win);
      } else await makeDoc(b.dataset.test, sample, course, win);
    }
    catch (e) { if (win) win.close(); $("tpl-err-" + b.dataset.test).textContent = e.message; }
  });

  init();
})();
