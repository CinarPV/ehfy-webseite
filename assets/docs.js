// Dokumente als PDF: Bescheinigung und Teilnehmerdatenblatt (aus deinen Vorlagen),
// Quittung und Rechnung (im EHfy-Design neu erzeugt). Alles passiert im Browser.
// Benötigt pdf-lib und fontkit (assets/vendor).
(function (root) {
  const TZ = "Europe/Berlin";
  const C = {
    ink: [0.039, 0.145, 0.251], muted: [0.373, 0.443, 0.502], line: [0.89, 0.918, 0.933],
    aid: [0.043, 0.482, 0.498], blue: [0.016, 0.404, 0.604], teal: [0.161, 0.706, 0.714], soft: [0.957, 0.973, 0.976]
  };
  const rgb = a => root.PDFLib.rgb(a[0], a[1], a[2]);

  const fmtDate = d => new Date(d).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: TZ });
  const fmtBirth = s => (s ? new Date(s + "T12:00:00Z").toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }) : "");
  const fmtLongDate = d => new Date(d).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", timeZone: TZ });
  const eur = n => Number(n).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";

  // Schriften einmal laden und je Dokument einbetten (enthält ä, ö, ü, ß, ş, ı, ğ …)
  async function fonts(pdf, loadFont) {
    pdf.registerFontkit(root.fontkit);
    const [r, b, x] = await Promise.all(["400", "700", "800"].map(w => loadFont(w)));
    return {
      regular: await pdf.embedFont(r, { subset: true }),
      bold: await pdf.embedFont(b, { subset: true }),
      black: await pdf.embedFont(x, { subset: true })
    };
  }

  // Positionen in den Vorlagen (Punkte, Ursprung unten links, A4 = 595 × 842)
  const CERT = {
    // Linien: von x1 bis x2, der Text steht immer mittig darauf
    name: { x1: 145.5, x2: 376, y: 464.5, size: 12 },
    birth: { x1: 414, x2: 494.5, y: 464.5, size: 12 },
    date: { x1: 112.5, x2: 275.5, y: 418.5, size: 12 },
    infoYes: { x: 389.6, y: 350.7 },
    // Uhrzeiten: Die Linien „von: ___ bis: ___“ der Vorlage sind leer; Beginn und Ende kommen aus dem Kalender
    timeFrom: { x1: 333, x2: 416, y: 416.5, size: 10.5 },
    timeTo: { x1: 436, x2: 505, y: 416.5, size: 10.5 },
    // Vorlage vom 14.11.2026 (Aktenzeichen 25.01.30-001/2019-001): „Ort, Datum: Siegen, den ___“ (Text bei y 63,6–74,4)
    issued: { x1: 146.5, x2: 247.5, y: 66.5, size: 11 },
    // Deine Unterschrift (nur beim Versand per E-Mail) über „Unterschrift Lehrgangsleiter“ (y 86–97), unter „Stempelfeld“ (y 130)
    sign: { x: 355, y: 98, w: 140, h: 30 }
  };
  const SHEET = {
    date: { x: 166, y: 652, size: 12 },
    last: { x: 92, y: 451, size: 12 },
    first: { x: 106, y: 396, size: 12 },
    birth: { x: 130, y: 342, size: 12 },
    street: { x: 108, y: 287, size: 12 },
    city: { x: 348, y: 287, size: 12 },
    signDate: { x: 60, y: 82, size: 11 },
    // Unterschrift des Teilnehmers (Selbsteintragung per QR-Code) rechts neben Ort/Datum
    sign: { x: 345, y: 64, w: 200, h: 56 }
  };

  const text = (page, s, p, font, color = C.ink) => page.drawText(String(s || ""), { x: p.x, y: p.y, size: p.size, font, color: rgb(color) });

  // Mittig auf eine Linie schreiben; zu langer Text wird kleiner, damit er auf die Linie passt
  function centered(page, s, line, font) {
    const value = String(s || "");
    const room = line.x2 - line.x1 - 4;
    let size = line.size;
    while (size > 6 && font.widthOfTextAtSize(value, size) > room) size -= 0.25;
    const width = font.widthOfTextAtSize(value, size);
    page.drawText(value, { x: line.x1 + (line.x2 - line.x1 - width) / 2, y: line.y, size, font, color: rgb(C.ink) });
  }

  // Eine Seite der Vorlage pro Teilnehmer, ausgefüllt
  async function fillTemplate(templateBytes, people, loadFont, fill) {
    const { PDFDocument } = root.PDFLib;
    const tpl = await PDFDocument.load(templateBytes);
    const out = await PDFDocument.create();
    const f = await fonts(out, loadFont);
    // Seite 1 der Vorlage einmal je Teilnehmer übernehmen
    const pages = await out.copyPages(tpl, people.map(() => 0));
    for (let i = 0; i < pages.length; i++) { out.addPage(pages[i]); await fill(pages[i], people[i], f, out); }
    return out.save();
  }

  function certificates(templateBytes, course, people, loadFont, opts) {
    let sig;
    return fillTemplate(templateBytes, people, loadFont, async (page, r, f, out) => {
      if (sig === undefined) sig = opts.signature ? (await out.embedPdf(opts.signature).catch(() => [null]))[0] : null;
      if (sig) { const k = Math.min(CERT.sign.w / sig.width, CERT.sign.h / sig.height); page.drawPage(sig, { x: CERT.sign.x, y: CERT.sign.y, width: sig.width * k, height: sig.height * k }); }
      centered(page, `${r.first_name} ${r.last_name}`, CERT.name, f.bold);
      centered(page, fmtBirth(r.birth_date), CERT.birth, f.bold);
      centered(page, fmtDate(course.starts_at), CERT.date, f.bold);
      // Uhrzeit von/bis aus dem Kalender (wie in der Vorlage: 10.00 Uhr)
      const hm = d => new Date(d).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: TZ }).replace(":", ".") + " Uhr";
      [[course.starts_at, CERT.timeFrom], [course.ends_at, CERT.timeTo]].forEach(([d, pos]) => {
        if (!d) return;
        centered(page, hm(d), pos, f.bold);
      });
      // Die Anschrift der Ausbildungsstelle (Siegen) steht fest in der Vorlage und bleibt immer gleich
      // „Ja ☒“ (Informationsschrift) ist in der neuen Vorlage schon angekreuzt – kein zweites Kreuz
      // Oben steht der Kurstag, unten das Ausstellungsdatum (Tag des Ausdrucks)
      centered(page, fmtDate(new Date()), CERT.issued, f.bold);
    });
  }

  function datasheets(templateBytes, course, people, loadFont) {
    return fillTemplate(templateBytes, people, loadFont, async (page, r, f, out) => {
      text(page, fmtDate(course.starts_at), SHEET.date, f.bold);
      text(page, r.last_name, SHEET.last, f.bold);
      text(page, r.first_name, SHEET.first, f.bold);
      text(page, fmtBirth(r.birth_date), SHEET.birth, f.bold);
      text(page, r.street, SHEET.street, f.bold);
      text(page, [r.zip, r.city].filter(Boolean).join(" "), SHEET.city, f.bold);
      // Ort ist immer Siegen
      text(page, `Siegen, ${fmtDate(course.starts_at)}`, SHEET.signDate, f.regular);
      if (r.signature_png && /^data:image\/png;base64,/.test(r.signature_png)) {
        const png = await out.embedPng(r.signature_png), k = Math.min(SHEET.sign.w / png.width, SHEET.sign.h / png.height);
        page.drawImage(png, { x: SHEET.sign.x, y: SHEET.sign.y, width: png.width * k, height: png.height * k });
      }
    });
  }

  // Quittung auf der hochgeladenen Vorlage: Name und Geburtsdatum statt Anschrift
  const RECEIPT = {
    date: { x: 126, y: 565, size: 10 },
    number: { x: 320, y: 563.5, size: 10 },
    name: { x: 174, y: 490, size: 11 },
    birthLabel: { x: 90.1, y: 463.5, size: 10 },
    birth: { x: 170, y: 464.5, size: 11 },
    service: { x: 90.1, y: 364.5, size: 10 },
    detail: { x: 90.1, y: 349, size: 9 },
    amount: { x: 122, y: 292, size: 10 },
    confirm: { x: 247, y: 267, size: 9.5 },
    place: { x: 112, y: 196, size: 10 },
    sign: { x: 300, y: 190, w: 120, h: 40 } // deine Unterschrift rechts neben Ort/Datum
  };
  function receiptsFromTemplate(templateBytes, list, issuer, loadFont) {
    const { rgb: color } = root.PDFLib;
    const white = color(1, 1, 1), plain = n => eur(n).replace(" €", "");
    let sig;
    return fillTemplate(templateBytes, list, loadFont, async (page, inv, f, out) => {
      if (sig === undefined) sig = await embedSig(out, issuer);
      const r = inv.recipient || {};
      const [service = "", detail = ""] = String((inv.items && inv.items[0] && inv.items[0].text) || "").split("\n");
      text(page, fmtDate(inv.issued_on), RECEIPT.date, f.bold);
      text(page, `Quittungs-Nr.: ${inv.number}`, RECEIPT.number, f.bold);
      text(page, r.name, RECEIPT.name, f.bold);
      // Zeilen „Adresse“ und „PLZ / Wohnort“ der Vorlage überdecken
      page.drawRectangle({ x: 85, y: 431, width: 347, height: 43, color: white });
      page.drawText("Geburtsdatum:", { ...RECEIPT.birthLabel, font: f.regular, color: color(0, 0, 0) });
      page.drawLine({ start: { x: 166, y: 462 }, end: { x: 423, y: 462 }, thickness: 0.6, color: color(0, 0, 0) });
      text(page, fmtBirth(r.birth_date), RECEIPT.birth, f.bold);
      // Die feste Zeile der Vorlage durch die gebuchte Leistung ersetzen
      page.drawRectangle({ x: 85, y: 358, width: 347, height: 18, color: white });
      page.drawText(service, { ...RECEIPT.service, font: f.regular, color: color(0, 0, 0) });
      text(page, detail, RECEIPT.detail, f.regular);
      text(page, eur(inv.total), RECEIPT.amount, f.bold);
      text(page, plain(inv.total), RECEIPT.confirm, f.bold);
      text(page, issuer.city, RECEIPT.place, f.bold);
      drawSig(page, sig, RECEIPT.sign.x, RECEIPT.sign.y, RECEIPT.sign.w, RECEIPT.sign.h);
      if (inv.preview) page.drawText("VORSCHAU", { x: 120, y: 400, size: 60, font: f.black, color: root.PDFLib.rgb(0.16, 0.71, 0.71), opacity: 0.22, rotate: root.PDFLib.degrees(28) });
      if (inv.status === "storniert") page.drawText("STORNIERT", { x: 150, y: 400, size: 64, font: f.black, color: color(0.85, 0.2, 0.15), opacity: 0.25, rotate: root.PDFLib.degrees(25) });
    });
  }

  // ---------- Quittung & Rechnung im EHfy-Design ----------
  const A4 = [595.28, 841.89];
  const M = 56; // Rand

  function logo(page, f, x, y, s = 1) {
    // Herzlinie + "EHfy" wie im Logo
    page.drawSvgPath("M0 0 H42 L49 -11 L58 11 L69 -36 L81 12 L89 -8 L95 0 H120", {
      x, y, borderColor: rgb(C.teal), borderWidth: 3.6 * s, scale: 0.42 * s, borderLineCap: 1
    });
    const size = 30 * s, wEH = f.black.widthOfTextAtSize("EHf", size);
    page.drawText("EHf", { x: x + 49 * s, y: y - 4 * s, size, font: f.black, color: rgb(C.blue) });
    page.drawText("y", { x: x + 49 * s + wEH, y: y - 4 * s, size, font: f.black, color: rgb(C.teal) });
    page.drawText("Erste Hilfe for you", { x: x + 51 * s, y: y - 18 * s, size: 8.5 * s, font: f.bold, color: rgb(C.blue) });
  }

  function stripes(page, h = 9) {
    // Rettungsstreifen am oberen Rand
    for (let x = -h * 2; x < A4[0] + h; x += h * 2) {
      page.drawSvgPath(`M${x} 0 L${x + h} 0 L${x + h * 2} ${h} L${x + h} ${h} Z`, { x: 0, y: A4[1], color: rgb(C.teal) });
    }
  }

  function frame(page, f, issuer, title, rows) {
    stripes(page);
    logo(page, f, M, A4[1] - 62);
    // Absender rechts
    const right = [issuer.name, issuer.owner, issuer.street, `${issuer.zip} ${issuer.city}`, `Tel. ${issuer.phone}`, issuer.email].filter(Boolean);
    right.forEach((t, i) => {
      const w = f.regular.widthOfTextAtSize(t, 8.5);
      page.drawText(t, { x: A4[0] - M - w, y: A4[1] - 40 - i * 11.5, size: 8.5, font: i === 0 ? f.bold : f.regular, color: rgb(i === 0 ? C.ink : C.muted) });
    });
    page.drawText(title, { x: M, y: A4[1] - 170, size: 30, font: f.black, color: rgb(C.ink) });
    // Kenndaten rechts neben dem Titel
    rows.forEach(([k, v], i) => {
      const y = A4[1] - 152 - i * 15;
      const wk = f.regular.widthOfTextAtSize(k, 9), wv = f.bold.widthOfTextAtSize(v, 9);
      page.drawText(k, { x: A4[0] - M - 150, y, size: 9, font: f.regular, color: rgb(C.muted) });
      page.drawText(v, { x: A4[0] - M - wv, y, size: 9, font: f.bold, color: rgb(C.ink) });
    });
  }

  function footer(page, f, issuer, extra) {
    page.drawLine({ start: { x: M, y: 64 }, end: { x: A4[0] - M, y: 64 }, thickness: 0.8, color: rgb(C.line) });
    const parts = [`${issuer.name} · ${issuer.owner} · ${issuer.street} · ${issuer.zip} ${issuer.city}`,
      [issuer.phone && `Tel. ${issuer.phone}`, issuer.email, issuer.web, issuer.taxNumber && `St.-Nr. ${issuer.taxNumber}`].filter(Boolean).join(" · "),
      [issuer.bank, issuer.iban && `IBAN ${issuer.iban}`, issuer.bic && `BIC ${issuer.bic}`, issuer.paypal && `PayPal ${issuer.paypal}`].filter(Boolean).join(" · ")].filter(Boolean);
    if (extra) parts.push(extra);
    parts.forEach((t, i) => {
      const w = f.regular.widthOfTextAtSize(t, 7.5);
      page.drawText(t, { x: (A4[0] - w) / 2, y: 50 - i * 10, size: 7.5, font: f.regular, color: rgb(C.muted) });
    });
  }

  // Rechnung an einen Betrieb: Firma als Empfänger, der Schüler steht darunter als Teilnehmer
  function billTo(rc) {
    const co = rc && rc.company;
    if (!rc || rc.bill_to !== "firma" || !co || !co.name) return rc;
    return { name: co.name, attn: co.attn ? `z. Hd. ${co.attn}` : "", street: co.street, zip: co.zip, city: co.city,
      extra: `Teilnehmer/in: ${rc.name}${rc.birth_date ? ", geb. " + fmtBirth(rc.birth_date) : ""}` };
  }
  function addressBlock(page, f, label, r, y) {
    page.drawText(label.toUpperCase(), { x: M, y, size: 7.5, font: f.bold, color: rgb(C.aid) });
    [r.name, r.attn, r.street, [r.zip, r.city].filter(Boolean).join(" "), r.extra].filter(Boolean).forEach((t, i) => {
      page.drawText(t, { x: M, y: y - 16 - i * 15, size: i === 0 ? 12 : 11, font: i === 0 ? f.bold : f.regular, color: rgb(C.ink) });
    });
  }

  function itemsTable(page, f, items, y, withQty) {
    const cols = withQty ? [M, M + 290, M + 340, A4[0] - M] : [M, A4[0] - M];
    page.drawRectangle({ x: M, y: y - 6, width: A4[0] - 2 * M, height: 22, color: rgb(C.soft) });
    const head = withQty ? ["Leistung", "Menge", "Einzelpreis", "Betrag"] : ["Leistung", "Betrag"];
    head.forEach((h, i) => {
      const last = i === head.length - 1, size = 8.5, w = f.bold.widthOfTextAtSize(h, size);
      const x = last ? cols[cols.length - 1] - 8 - w : (withQty && i > 0 ? cols[i] : cols[i] + 8);
      page.drawText(h, { x, y, size, font: f.bold, color: rgb(C.muted) });
    });
    let yy = y - 28;
    for (const it of items) {
      const lines = String(it.text).split("\n");
      lines.forEach((t, k) => page.drawText(t, { x: M + 8, y: yy - k * 13, size: k ? 9 : 10.5, font: k ? f.regular : f.bold, color: rgb(k ? C.muted : C.ink) }));
      const sum = eur(it.qty * it.price), ws = f.bold.widthOfTextAtSize(sum, 10.5);
      page.drawText(sum, { x: A4[0] - M - 8 - ws, y: yy, size: 10.5, font: f.bold, color: rgb(C.ink) });
      if (withQty) {
        page.drawText(String(it.qty).replace(".", ","), { x: cols[1], y: yy, size: 10.5, font: f.regular, color: rgb(C.ink) });
        page.drawText(eur(it.price), { x: cols[2], y: yy, size: 10.5, font: f.regular, color: rgb(C.ink) });
      }
      yy -= 14 + lines.length * 13;
      page.drawLine({ start: { x: M, y: yy + 12 }, end: { x: A4[0] - M, y: yy + 12 }, thickness: 0.6, color: rgb(C.line) });
    }
    return yy;
  }

  function totalBox(page, f, total, y, label) {
    const w = 210, x = A4[0] - M - w;
    page.drawRectangle({ x, y: y - 14, width: w, height: 40, color: rgb(C.ink) });
    page.drawText(label, { x: x + 14, y: y + 2, size: 9.5, font: f.bold, color: root.PDFLib.rgb(0.75, 0.83, 0.88) });
    const t = eur(total), wt = f.black.widthOfTextAtSize(t, 17);
    page.drawText(t, { x: x + w - 14 - wt, y: y - 1, size: 17, font: f.black, color: root.PDFLib.rgb(1, 1, 1) });
  }

  // Deine hinterlegte Unterschrift (eine PDF-Seite) einmal je Dokument einbetten und in ein Feld zeichnen
  async function embedSig(pdf, issuer) {
    if (!issuer || !issuer.signature) return null;
    try { return (await pdf.embedPdf(issuer.signature))[0]; } catch (e) { return null; }
  }
  function drawSig(page, sig, x, y, maxW, maxH) {
    if (!sig) return;
    const k = Math.min(maxW / sig.width, maxH / sig.height);
    page.drawPage(sig, { x, y, width: sig.width * k, height: sig.height * k });
  }

  // Steht nur auf Belegen, die per E-Mail rausgehen (dort ist deine hinterlegte Unterschrift eingefügt)
  const SIG_NOTE = "Maschinell erstellt – mit der eingefügten digitalen Unterschrift gültig.";
  const KLEIN = "Gemäß § 19 UStG (Kleinunternehmerregelung) wird keine Umsatzsteuer berechnet.";

  // Auf der Quittung steht nie der Kursort, nur das Datum (gilt auch für ältere Belege)
  const withoutPlace = inv => ({ ...inv, items: (inv.items || []).map(i => ({ ...i, text: String(i.text || "").replace(/^(Kurs am [^\n]*?\d{4}) in [^\n]*$/m, "$1") })) });
  async function receipts(list, issuer, loadFont, templateBytes) {
    const invoices = list.map(withoutPlace);
    if (templateBytes) return receiptsFromTemplate(templateBytes, invoices, issuer, loadFont);
    const { PDFDocument } = root.PDFLib;
    const pdf = await PDFDocument.create();
    const f = await fonts(pdf, loadFont);
    const sig = await embedSig(pdf, issuer);
    for (const inv of invoices) {
      const page = pdf.addPage(A4);
      frame(page, f, issuer, "Quittung", [["Quittungs-Nr.", inv.number], ["Datum", fmtDate(inv.issued_on)], ["Zahlungsart", "Bar"],
        ...(inv.recipient && inv.recipient.corrected_at ? [["Korrigiert am", fmtDate(inv.recipient.corrected_at)]] : [])]);
      addressBlock(page, f, "Erhalten von", { name: inv.recipient.name, street: inv.recipient.birth_date ? `geb. ${fmtBirth(inv.recipient.birth_date)}` : "" }, A4[1] - 230);
      const y = itemsTable(page, f, inv.items, A4[1] - 340, false);
      totalBox(page, f, inv.total, y - 20, "Gesamtbetrag");
      const yy = y - 80;
      page.drawText(`Den Betrag von ${eur(inv.total)} habe ich heute in bar erhalten.`, { x: M, y: yy, size: 11, font: f.regular, color: rgb(C.ink) });
      page.drawText(KLEIN, { x: M, y: yy - 18, size: 8.5, font: f.regular, color: rgb(C.muted) });
      // Ort/Datum, Unterschrift und Stempelfeld
      const sy = 170;
      page.drawText(`${issuer.city}, ${fmtDate(inv.issued_on)}`, { x: M, y: sy + 6, size: 11, font: f.regular, color: rgb(C.ink) });
      drawSig(page, sig, M + 110, sy + 1, 100, 40);
      page.drawLine({ start: { x: M, y: sy }, end: { x: M + 220, y: sy }, thickness: 0.8, color: rgb(C.ink) });
      page.drawText("Ort, Datum · Unterschrift", { x: M, y: sy - 13, size: 8, font: f.regular, color: rgb(C.muted) });
      if (sig) page.drawText(SIG_NOTE, { x: M, y: sy - 26, size: 8, font: f.regular, color: rgb(C.muted) });
      page.drawRectangle({ x: A4[0] - M - 170, y: sy - 20, width: 170, height: 90, borderColor: rgb(C.line), borderWidth: 1, borderDashArray: [4, 3] });
      page.drawText("Stempelfeld", { x: A4[0] - M - 160, y: sy - 12, size: 8, font: f.regular, color: rgb(C.muted) });
      if (inv.preview) page.drawText("VORSCHAU", { x: 120, y: 400, size: 60, font: f.black, color: root.PDFLib.rgb(0.16, 0.71, 0.71), opacity: 0.22, rotate: root.PDFLib.degrees(28) });
      if (inv.status === "storniert") page.drawText("STORNIERT", { x: 150, y: 420, size: 64, font: f.black, color: root.PDFLib.rgb(0.85, 0.2, 0.15), opacity: 0.25, rotate: root.PDFLib.degrees(30) });
      footer(page, f, issuer);
    }
    return pdf.save();
  }

  async function invoices(list, issuer, loadFont, paymentDays) {
    const { PDFDocument } = root.PDFLib;
    const pdf = await PDFDocument.create();
    const f = await fonts(pdf, loadFont);
    f.sig = await embedSig(pdf, issuer);
    for (const inv of list) invoicePage(pdf, f, inv, issuer, paymentDays);
    return pdf.save();
  }
  const invoice = (inv, issuer, loadFont, paymentDays) => invoices([inv], issuer, loadFont, paymentDays);

  function invoicePage(pdf, f, inv, issuer, paymentDays) {
    const page = pdf.addPage(A4);
    const rows = [["Rechnungs-Nr.", inv.number], ["Rechnungsdatum", fmtDate(inv.issued_on)]];
    if (inv.service_date) rows.push(["Leistungsdatum", fmtDate(inv.service_date)]);
    if (issuer.taxNumber) rows.push(["Steuernummer", issuer.taxNumber]);
    // Korrigierte Fassung (z. B. Adresse berichtigt): gleiche Nummer, mit Hinweis
    if (inv.recipient && inv.recipient.corrected_at) rows.push(["Korrigiert am", fmtDate(inv.recipient.corrected_at)]);
    frame(page, f, issuer, "Rechnung", rows);
    addressBlock(page, f, "Rechnung an", billTo(inv.recipient), A4[1] - 222);
    const y = itemsTable(page, f, inv.items, A4[1] - 340, true);
    totalBox(page, f, inv.total, y - 20, "Rechnungsbetrag");
    let yy = y - 80;
    const due = new Date(inv.issued_on); due.setDate(due.getDate() + (paymentDays || 14));
    // Schon bezahlt (Schüler hat bar, per PayPal oder per Überweisung bezahlt): keine Zahlungsaufforderung
    const via = inv.status === "bezahlt" ? { bar: "in bar", paypal: "per PayPal", ueberweisung: "per Überweisung" }[(inv.recipient && inv.recipient.paid_via) || ""] : null;
    const pay = via
      ? [`Der Rechnungsbetrag wurde bereits ${via} bezahlt. Es ist keine Zahlung mehr offen.`]
      : inv.payment === "bar" && inv.status !== "offen"
      ? [`Den Rechnungsbetrag haben wir am ${fmtDate(inv.issued_on)} in bar erhalten.`]
      : inv.status === "bezahlt"
      ? [`Der Rechnungsbetrag wurde bereits bezahlt. Es ist keine Zahlung mehr offen.`]
      : [`Bitte überweisen Sie den Rechnungsbetrag innerhalb von ${paymentDays || 14} Tagen (bis zum ${fmtDate(due)}).`];
    pay.filter(Boolean).forEach(t => { page.drawText(t, { x: M, y: yy, size: 10.5, font: f.regular, color: rgb(C.ink) }); yy -= 16; });
    // Noch offen: Bankverbindung gut sichtbar in einem Kasten – Empfänger (dein Name), IBAN, BIC, Verwendungszweck
    const open = !via && inv.status === "offen" && inv.payment !== "bar";
    if (open && issuer.iban) {
      const iban = String(issuer.iban).replace(/\s+/g, "").replace(/(.{4})/g, "$1 ").trim();
      const lines = [["Empfänger", issuer.accountHolder || issuer.owner || issuer.name || ""], ["IBAN", iban],
        ...(issuer.bic ? [["BIC", issuer.bic]] : []), ...(issuer.bank ? [["Bank", issuer.bank]] : []),
        ["Verwendungszweck", `Rechnung ${inv.number}`], ["Betrag", eur(inv.total)]];
      const h = 30 + lines.length * 17, top = yy - 2;
      page.drawRectangle({ x: M, y: top - h, width: A4[0] - 2 * M, height: h, color: rgb(C.soft), borderColor: rgb(C.aid), borderWidth: 1.5 });
      page.drawText("BITTE ÜBERWEISEN AN", { x: M + 14, y: top - 18, size: 9, font: f.bold, color: rgb(C.aid) });
      lines.forEach(([k, v], i) => {
        const ly = top - 38 - i * 17, big = k === "IBAN" || k === "Empfänger";
        page.drawText(k, { x: M + 14, y: ly, size: 9.5, font: f.regular, color: rgb(C.muted) });
        page.drawText(String(v), { x: M + 130, y: ly, size: big ? 12 : 10.5, font: f.bold, color: rgb(C.ink) });
      });
      yy = top - h - 18;
      if (issuer.paypal) { page.drawText(`Oder per PayPal an ${issuer.paypal}`, { x: M, y: yy, size: 10, font: f.regular, color: rgb(C.ink) }); yy -= 16; }
    }
    page.drawText(KLEIN, { x: M, y: yy - 4, size: 8.5, font: f.regular, color: rgb(C.muted) });
    page.drawText("Herzlichen Dank für Ihr Vertrauen!", { x: M, y: yy - 34, size: 11, font: f.bold, color: rgb(C.aid) });
    if (f.sig) {
      drawSig(page, f.sig, M, yy - 92, 120, 44);
      page.drawText(issuer.owner || issuer.name || "", { x: M, y: yy - 106, size: 9, font: f.regular, color: rgb(C.muted) });
      page.drawText(SIG_NOTE, { x: M, y: yy - 119, size: 8, font: f.regular, color: rgb(C.muted) });
    }
    if (inv.preview) page.drawText("VORSCHAU", { x: 120, y: 400, size: 60, font: f.black, color: root.PDFLib.rgb(0.16, 0.71, 0.71), opacity: 0.22, rotate: root.PDFLib.degrees(28) });
      if (inv.status === "storniert") page.drawText("STORNIERT", { x: 150, y: 420, size: 64, font: f.black, color: root.PDFLib.rgb(0.85, 0.2, 0.15), opacity: 0.25, rotate: root.PDFLib.degrees(30) });
    footer(page, f, issuer);
  }

  // Mehrere PDFs mit je einer Seite pro Teilnehmer zu einer Mappe verschränken:
  // Teilnehmer 1 (Datenblatt, Bescheinigung, Quittung), Teilnehmer 2 (…) usw.
  async function bundle(parts) {
    const { PDFDocument } = root.PDFLib;
    const out = await PDFDocument.create();
    const docs = await Promise.all(parts.map(b => PDFDocument.load(b)));
    const copies = await Promise.all(docs.map(d => out.copyPages(d, d.getPageIndices())));
    const n = Math.max(...copies.map(c => c.length));
    for (let i = 0; i < n; i++) for (const c of copies) if (c[i]) out.addPage(c[i]);
    return out.save();
  }

  // Inhalt der Quittung für eine Anmeldung
  function receiptItems(reg, course, packages) {
    const p = packages.find(x => x.key === reg.package) || packages[0];
    // Auf allen Belegen steht als Kursort immer Siegen (Sitz der Ausbildungsstelle), egal wo der Kurs stattfand
    const when = `${fmtLongDate(course.starts_at)} in Siegen`;
    const name = p.key === "komplett" ? "Erste-Hilfe-Kurs Komplettpaket (mit Sehtest und 2 Passbildern gratis)" : "Erste-Hilfe-Kurs";
    const text = `${name}\nKurs am ${when}`;
    return [{ text, qty: 1, price: p.price }];
  }

  // ---------- Sehtest-Protokoll (DIN 58220 Teil 6) im EHfy-Design ----------
  const ST = () => root.EHFYSehtest;
  // Landoltring als gefüllte Fläche (Form aus assets/sehtest.js)
  function landolt(page, cx, cy, d, dir, color) {
    page.drawSvgPath(ST().ringPath(d, dir), { x: cx, y: cy, color: rgb(color) });
  }
  // Kreuz im Kästchen am Ring: Haken = richtig, X = falsch
  function ringMark(page, x, y, s, mark) {
    const ink = rgb(C.ink), w = 1.1;
    if (mark === "r") {
      page.drawLine({ start: { x: x + s * 0.18, y: y + s * 0.5 }, end: { x: x + s * 0.42, y: y + s * 0.2 }, thickness: w, color: ink });
      page.drawLine({ start: { x: x + s * 0.42, y: y + s * 0.2 }, end: { x: x + s * 0.85, y: y + s * 0.85 }, thickness: w, color: ink });
    }
    if (mark === "f") {
      page.drawLine({ start: { x: x + s * 0.18, y: y + s * 0.18 }, end: { x: x + s * 0.82, y: y + s * 0.82 }, thickness: w, color: ink });
      page.drawLine({ start: { x: x + s * 0.18, y: y + s * 0.82 }, end: { x: x + s * 0.82, y: y + s * 0.18 }, thickness: w, color: ink });
    }
  }
  const TEST_WORD = { bestanden: "bestanden", nicht: "nicht bestanden", offen: "noch offen" };

  const box = (page, x, y, s, checked, f) => {
    page.drawRectangle({ x, y, width: s, height: s, borderColor: rgb(C.ink), borderWidth: 0.8, color: root.PDFLib.rgb(1, 1, 1) });
    if (checked) page.drawText("X", { x: x + s * 0.18, y: y + s * 0.16, size: s * 0.9, font: f.black, color: rgb(C.ink) });
  };
  // Kästchen mit Beschriftung; gibt die Breite zurück
  function choice(page, f, x, y, label, checked) {
    box(page, x, y - 1.5, 10, checked, f);
    page.drawText(label, { x: x + 15, y, size: 10, font: f.regular, color: rgb(C.ink) });
    return 15 + f.regular.widthOfTextAtSize(label, 10) + 16;
  }
  function field(page, f, x, y, w, label, value) {
    page.drawText(label, { x, y, size: 8, font: f.bold, color: rgb(C.aid) });
    page.drawLine({ start: { x, y: y - 20 }, end: { x: x + w, y: y - 20 }, thickness: 0.7, color: rgb(C.muted) });
    if (value) {
      let size = 12;
      while (size > 7 && f.bold.widthOfTextAtSize(value, size) > w - 4) size -= 0.25;
      page.drawText(value, { x: x + 2, y: y - 16, size, font: f.bold, color: rgb(C.ink) });
    }
  }

  function sehtestPage(pdf, f, p, issuer) {
    const page = pdf.addPage(A4);
    const W = A4[0];
    const rows = [["Protokoll-Nr.", p.nr || (p.nrDraft ? `${p.nrDraft} (vorläufig)` : "–")], ["Datum", p.date ? fmtDate(p.date) : "–"]];
    frame(page, f, issuer, "Sehtest-Protokoll", rows);
    page.drawText("zum straßenverkehrsbezogenen Sehtest gemäß DIN 58220 Teil 6", { x: M, y: A4[1] - 188, size: 10, font: f.bold, color: rgb(C.muted) });

    // Angaben zur Person
    let y = A4[1] - 216;
    const half = (W - 2 * M - 20) / 2;
    field(page, f, M, y, half, "NAME", p.last_name);
    field(page, f, M + half + 20, y, half, "VORNAME", p.first_name);
    y -= 38;
    field(page, f, M, y, 120, "GEBURTSDATUM", fmtBirth(p.birth_date));
    field(page, f, M + 140, y, 110, "FÜHRERSCHEINKLASSE", p.license || "");
    page.drawText("SEHHILFE", { x: M + 270, y, size: 8, font: f.bold, color: rgb(C.aid) });
    let x = M + 270;
    x += choice(page, f, x, y - 16, "keine", p.aid === "ohne");
    x += choice(page, f, x, y - 16, "Brille", p.aid === "brille");
    choice(page, f, x, y - 16, "Kontaktlinse", p.aid === "linse");
    y -= 38;
    page.drawText("AUSWEISDOKUMENT", { x: M, y, size: 8, font: f.bold, color: rgb(C.aid) });
    // Nummer in eigener, breiter Zeile rechts neben der Überschrift; lange Nummern (Pässe aus aller Welt, Duldung …) werden kleiner
    const nx = M + 112, room = W - M - nx - 22;
    page.drawText("Nr.", { x: nx, y: y - 1, size: 9, font: f.regular, color: rgb(C.ink) });
    page.drawLine({ start: { x: nx + 18, y: y - 3 }, end: { x: W - M, y: y - 3 }, thickness: 0.7, color: rgb(C.muted) });
    if (p.idNo) {
      const t = String(p.idNo).replace(/\s+/g, " ").trim();
      let size = 10;
      while (size > 5 && f.bold.widthOfTextAtSize(t, size) > room) size -= 0.25;
      page.drawText(t, { x: nx + 20, y: y - 1, size, font: f.bold, color: rgb(C.ink) });
    }
    x = M;
    [["personalausweis", "Personalausweis"], ["reisepass", "Reisepass"], ["aufenthaltstitel", "Aufenthaltstitel"], ["sonstiges", "Sonstiges (z. B. Duldung)"]]
      .forEach(([k, label]) => { x += choice(page, f, x, y - 16, label, p.idDoc === k); });

    // Ringtafeln: links Test 1–3, rechts gleichwertig Test 4–6
    const top = y - 36, visW = 30, colW = (W - 2 * M - visW) / 2, cellH = 104, headH = 18, rowH = 16.5;
    const gx = M, gy = top - headH - 3 * cellH;
    page.drawRectangle({ x: gx, y: top - headH, width: W - 2 * M, height: headH, color: rgb(C.ink) });
    const white = root.PDFLib.rgb(1, 1, 1);
    page.drawText("Visus", { x: gx + 4, y: top - 13, size: 8.5, font: f.bold, color: white });
    ["Prüfung (Test 1–3)", "oder alternativ (Test 4–6)"].forEach((t, i) => {
      const w = f.bold.widthOfTextAtSize(t, 9.5);
      page.drawText(t, { x: gx + visW + colW * i + (colW - w) / 2, y: top - 13, size: 9.5, font: f.bold, color: white });
    });
    const shade = { 0: [0.93, 0.95, 0.96], 3: [0.86, 0.9, 0.92], 4: [0.86, 0.9, 0.92] };
    for (let r = 0; r < 3; r++) {
      const cy0 = top - headH - r * cellH; // Oberkante der Zelle
      for (let col = 0; col < 2; col++) {
        const t = ST().test(r + 1 + col * 3), x0 = gx + visW + col * colW;
        const marks = ST().marksOf(p.marks, t.n), ev = ST().evaluate(p.marks, t.n);
        page.drawText(t.title, { x: x0 + 8, y: cy0 - 13, size: 8.5, font: f.bold, color: rgb(C.ink) });
        if (TEST_WORD[ev.state]) {
          const vis = ev.used.length ? ev.visusText : "";
          const note = `${TEST_WORD[ev.state]}${vis ? ` (Visus ${vis})` : ""}${ev.wrong ? ` · ${ev.wrong} Fehler` : ""}`, wn = f.bold.widthOfTextAtSize(note, 7.5);
          page.drawText(note, { x: x0 + colW - 8 - wn, y: cy0 - 13, size: 7.5, font: f.bold, color: rgb(ev.state === "nicht" ? [0.75, 0.2, 0.15] : C.aid) });
        }
        let idx = 0;
        t.rows.forEach((row, k) => {
          const ry = cy0 - 26 - k * rowH; // Mitte der Zeile
          if (shade[k]) page.drawRectangle({ x: x0 + 3, y: ry - rowH / 2 + 0.5, width: colW - 6, height: rowH - 1, color: rgb(shade[k]) });
          row.split(" ").forEach((dir, i) => {
            const rx = x0 + 18 + i * ((colW - 24) / 5);
            landolt(page, rx, ry, 11, dir, C.ink);
            box(page, rx + 9, ry - 4.5, 9, false, f);
            ringMark(page, rx + 9, ry - 4.5, 9, marks[idx++]);
          });
          if (col === 0) {
            if (shade[k]) page.drawRectangle({ x: gx + 3, y: ry - rowH / 2 + 0.5, width: visW - 6, height: rowH - 1, color: rgb(shade[k]) });
            page.drawText(ST().VISUS[k], { x: gx + 6, y: ry - 3, size: 8.5, font: f.bold, color: rgb(C.ink) });
          }
        });
      }
      page.drawLine({ start: { x: gx, y: cy0 - cellH }, end: { x: W - M, y: cy0 - cellH }, thickness: 0.7, color: rgb(C.muted) });
    }
    // Rahmen und Spaltenlinien
    page.drawRectangle({ x: gx, y: gy, width: W - 2 * M, height: headH + 3 * cellH, borderColor: rgb(C.ink), borderWidth: 1 });
    [gx + visW, gx + visW + colW].forEach(lx => page.drawLine({ start: { x: lx, y: gy }, end: { x: lx, y: top }, thickness: 0.7, color: rgb(C.ink) }));

    // Ergebnis und Verlauf
    y = gy - 26;
    page.drawText("ERGEBNIS", { x: M, y: y + 14, size: 8, font: f.bold, color: rgb(C.aid) });
    x = M;
    x += choice(page, f, x, y, "bestanden", p.passed === true);
    choice(page, f, x, y, "nicht bestanden", p.passed === false);
    page.drawText("VERLAUF", { x: M + 260, y: y + 14, size: 8, font: f.bold, color: rgb(C.aid) });
    x = M + 260;
    x += choice(page, f, x, y, "flüssig", p.flow === "fluessig");
    choice(page, f, x, y, "zögerlich", p.flow === "zoegerlich");

    // Datum, Prüfer, Unterschrift
    const sy = 104, w3 = (W - 2 * M - 40) / 3;
    [["Datum", p.date ? fmtDate(p.date) : ""], ["Prüfer", p.examiner || ""], ["Unterschrift", ""]].forEach(([label, value], i) => {
      const lx = M + i * (w3 + 20);
      if (value) page.drawText(value, { x: lx + 2, y: sy + 5, size: 11, font: f.regular, color: rgb(C.ink) });
      page.drawLine({ start: { x: lx, y: sy }, end: { x: lx + w3, y: sy }, thickness: 0.8, color: rgb(C.ink) });
      page.drawText(label, { x: lx, y: sy - 12, size: 8, font: f.regular, color: rgb(C.muted) });
      // Hinterlegte Unterschrift unten rechts über der Linie
      if (i === 2 && p._sig) {
        const h = Math.min(46, w3 * p._sig.height / p._sig.width), w = h * p._sig.width / p._sig.height;
        page.drawPage(p._sig, { x: lx + (w3 - w) / 2, y: sy + 1, width: w, height: h });
      }
    });
    // Fußzeile ohne Bankverbindung und Steuernummer
    const foot = `${issuer.name} · ${issuer.owner} · ${issuer.street} · ${issuer.zip} ${issuer.city}${issuer.phone ? " · Tel. " + issuer.phone : ""}`;
    page.drawLine({ start: { x: M, y: 64 }, end: { x: W - M, y: 64 }, thickness: 0.8, color: rgb(C.line) });
    page.drawText(foot, { x: (W - f.regular.widthOfTextAtSize(foot, 7.5)) / 2, y: 50, size: 7.5, font: f.regular, color: rgb(C.muted) });
  }

  async function sehtestProtocols(list, issuer, loadFont) {
    const { PDFDocument } = root.PDFLib;
    const pdf = await PDFDocument.create();
    const f = await fonts(pdf, loadFont);
    for (const p of list) {
      if (p.signature) [p._sig] = await pdf.embedPdf(p.signature);
      sehtestPage(pdf, f, p, issuer);
    }
    return pdf.save();
  }

  // ---------- Dokumentation einer Schulung in Erster Hilfe (§ 68 FeV) – ausgefüllt, als Deckblatt der Datenblätter ----------
  async function documentation(course, count, issuer, loadFont, opts = {}) {
    const { PDFDocument } = root.PDFLib;
    const pdf = await PDFDocument.create();
    const f = await fonts(pdf, loadFont);
    const [W, H] = A4, L = 70;
    const page = pdf.addPage(A4);
    const ink = rgb(C.ink), muted = rgb(C.muted);
    const t = (s, x, y, size = 11, font = f.regular, color = ink) => page.drawText(String(s), { x, y, size, font, color });
    const center = (s, y, size, font = f.bold) => t(s, (W - font.widthOfTextAtSize(s, size)) / 2, y, size, font);
    // Feld: Beschriftung, darunter ausgefüllt auf einer Linie
    const field = (label, value, x, y, w) => {
      t(label, x, y, 11, f.regular);
      const lx = x + f.regular.widthOfTextAtSize(label, 11) + 6;
      page.drawLine({ start: { x: lx, y: y - 3 }, end: { x: x + w, y: y - 3 }, thickness: 0.6, color: muted });
      if (value) t(value, lx + 4, y, 11.5, f.bold);
    };
    const day = fmtDate(course.starts_at);
    const time = d => new Date(d).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: TZ }).replace(/:00$/, "");
    const place = String(course.address || "").split(",").map(x => x.trim()).filter(Boolean);
    const placeText = (place.length > 2 ? place.slice(-2) : place).join(", ") || `${issuer.street}, ${issuer.zip} ${issuer.city}`;
    let y = H - 70;
    center("Dokumentation", y, 15, f.black); y -= 24;
    center("einer Schulung in Erster Hilfe", y, 14, f.bold); y -= 20;
    center("im Sinne des § 68 der Fahrerlaubnis-Verordnung (FeV)", y, 10.5, f.regular); y -= 50;
    field("Datum der Schulung:", day, L, y, 330); y -= 50;
    t("Ausbildungsstelle:", L, y, 11); y -= 22;
    t(issuer.name || "Erste Hilfe for you", L, y, 12, f.bold); y -= 16;
    t(issuer.street || "Hagener Straße 20", L, y, 12, f.bold); y -= 16;
    t(`${issuer.zip || "57072"} ${issuer.city || "Siegen"}`, L, y, 12, f.bold); y -= 20;
    if (opts.approval) t(opts.approval, L, y, 9, f.regular, muted);
    y -= 44;
    t("Angaben zur Erste-Hilfe-Schulung:", L, y, 13, f.bold); y -= 40;
    field("Datum:", day, L, y, 260);
    t(`Uhrzeit:  von ${time(course.starts_at)} Uhr bis ${course.ends_at ? time(course.ends_at) : "17:30"} Uhr`, L + 280, y, 11); y -= 40;
    field("Name der Lehrkraft:", issuer.owner || "", L, y, 455); y -= 30;
    field("Ggf. Name des Ausbildungshelfers:", opts.helper || "", L, y, 455); y -= 44;
    field("Schulungsort:", placeText, L, y, 455); y -= 34;
    field("Anzahl Teilnehmenden:", String(count), L, y, 220);
    t("(entspricht der Anzahl der Teilnehmerdatenblätter als Anlage)", L + 228, y, 9.5, f.regular, muted); y -= 30;
    const small = (s) => { t(s, L, y, 9, f.regular, muted); y -= 12; };
    small("Alle Teilnehmenden sind mit Namen, Vornamen, Geburtsdatum, Anschrift und Unterschrift auf einzelnen");
    small("Teilnehmerdatenblättern zu erfassen."); y -= 8;
    small("Diese Dokumentation mit den Teilnehmerdatenblättern ist fünf Jahre aufzubewahren und auf Anforderung");
    small("der Anerkennungsbehörde vorzulegen.");
    // Unterschrift / Stempel
    y = 210;
    t("Für die Richtigkeit der Angaben:", L, y, 11.5);
    page.drawRectangle({ x: W - L - 210, y: 120, width: 210, height: 110, borderColor: rgb(C.line), borderWidth: 1, borderDashArray: [4, 3] });
    t("Unterschrift der Lehrkraft und", W - L - 200, 140, 8, f.regular, muted);
    t("Stempel der Ausbildungsstelle", W - L - 200, 129, 8, f.regular, muted);
    field("Datum:", fmtDate(opts.printed || new Date()), L, 130, 220);
    return pdf.save();
  }

  // ---------- Teilnehmerliste (z. B. fürs Finanzamt): wer da war, Sehtest, Zahlart, Betrag, Unterschrift ----------
  const PAY = { bar: "bar", paypal: "PayPal", ueberweisung: "Überweisung" };
  async function participantList(course, people, issuer, loadFont, packages) {
    people = people.filter(r => r.payment_method !== "paypal_privat"); // PayPal privat gehört nicht auf die Liste
    const { PDFDocument } = root.PDFLib;
    const pdf = await PDFDocument.create();
    const f = await fonts(pdf, loadFont);
    // A4 hoch – druckt ohne Verkleinern auf normales Papier
    const W = 595.28, H = 841.89, M = 28;
    const cols = [["Nr.", 18], ["Name, Vorname", 120], ["Adresse", 118], ["EH-Kurs", 40], ["Sehtest", 38], ["Bezahlt", 64], ["Betrag", 46]];
    const signW = W - 2 * M - cols.reduce((n, c) => n + c[1], 0);
    cols.push(["Unterschrift", signW]);
    const rowH = 38, perPage = 12, top0 = H - 132; // 12 Schüler pro Seite, Zahlungseingang auf der letzten Seite
    // Sehtest gemacht oder gebucht = Preis mit Sehtest (Spalte und Betrag passen so immer zusammen)
    const withST = r => r.package === "komplett" || (r.sehtest_passed != null && !r.sehtest_void_at);
    const price = r => { const p = packages.find(x => x.key === (withST(r) ? "komplett" : "kurs")) || packages[0]; return Math.max(0, p.price - (Number(r.discount) || 0)); };
    const sums = { bar: 0, paypal: 0, ueberweisung: 0, offen: 0 };
    people.forEach(r => { sums[r.payment_method && sums[r.payment_method] != null ? r.payment_method : "offen"] += price(r); });
    const pages = Math.max(1, Math.ceil(people.length / perPage));
    const NEED = 190; // Platz für Zahlungseingang, Bestätigung und Stempel
    const extraPage = (top0 - 6 - (people.length - (pages - 1) * perPage) * rowH) - NEED < 34 ? 1 : 0;
    const fit = (t, font, size, w) => { t = String(t || ""); while (t && font.widthOfTextAtSize(t, size) > w) t = t.slice(0, -1); return t; };
    const sigs = new Map();
    for (const r of people) if (r.signature_png && /^data:image\/png;base64,/.test(r.signature_png)) { try { sigs.set(r.id, await pdf.embedPng(r.signature_png)); } catch (e) { /* ohne */ } }
    const NOTE = "Unterschrift: vom Teilnehmerdatenblatt übernommen (digital per QR-Code) oder hier von Hand. EH-Kurs = Erste-Hilfe-Kurs teilgenommen.";
    for (let pg = 0; pg < pages; pg++) {
      let page = pdf.addPage([W, H]);
      const t = (txt, x, y, size, font = f.regular, color = C.ink) => page.drawText(String(txt || ""), { x, y, size, font, color: rgb(color) });
      // Kopf
      t("Teilnehmerliste · Erste-Hilfe-Ausbildung nach § 68 FeV", M, H - 42, 15, f.black);
      t(`Seite ${pg + 1} von ${pages + extraPage}`, W - M - 58, H - 42, 9, f.regular, C.muted);
      const time = `${new Date(course.starts_at).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: TZ })} – ${course.ends_at ? new Date(course.ends_at).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: TZ }) : ""} Uhr`;
      const meta = (k, v, x, y, w) => { t(k.toUpperCase(), x, y, 7, f.bold, C.aid); t(fit(v, f.bold, 10, w), x, y - 13, 10, f.bold); };
      meta("Ausbildungsstelle", issuer.name || "Erste Hilfe for you", M, H - 66, 170);
      meta("Datum", fmtLongDate(course.starts_at), M + 185, H - 66, 150);
      meta("Zeit", time, M + 345, H - 66, 190);
      meta("Ausbildungsort", course.address || course.location || "", M, H - 98, 330);
      meta("Lehrkraft", issuer.owner || "", M + 345, H - 98, 190);
      // Tabelle
      let y = top0;
      page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 20, color: rgb(C.ink) });
      let x = M;
      cols.forEach(([k, w]) => { t(k, x + 4, y, 7.5, f.bold, [1, 1, 1]); x += w; });
      y -= 6;
      const list = people.slice(pg * perPage, pg * perPage + perPage);
      list.forEach((r, i) => {
        const top = y, l1 = top - 15, l2 = top - 28;
        if (i % 2) page.drawRectangle({ x: M, y: top - rowH, width: W - 2 * M, height: rowH, color: rgb(C.soft) });
        let cx = M;
        const col = k => { const x0 = cx; cx += cols[k][1]; return x0 + 4; };
        const w = k => cols[k][1] - 7;
        t(String(pg * perPage + i + 1), col(0), l1, 9);
        let x1 = col(1);
        t(fit(`${r.last_name}, ${r.first_name}`, f.bold, 9.5, w(1)), x1, l1, 9.5, f.bold);
        t(r.birth_date ? `geb. ${fmtBirth(r.birth_date)}` : "", x1, l2, 8.5, f.regular, C.muted);
        x1 = col(2);
        t(fit(r.street || "", f.regular, 9, w(2)), x1, l1, 9);
        t(fit([r.zip, r.city].filter(Boolean).join(" "), f.regular, 9, w(2)), x1, l2, 9);
        t("X", col(3) + 10, l1, 9.5, f.bold);
        t(withST(r) ? "ja" : "nein", col(4), l1, 9.5);
        const payTxt = PAY[r.payment_method] || "offen"; let ps = 9.5; while (ps > 7 && f.regular.widthOfTextAtSize(payTxt, ps) > w(5)) ps -= 0.25;
        t(payTxt, col(5), l1, ps, r.payment_method ? f.regular : f.bold, r.payment_method ? C.ink : [0.7, 0.15, 0.12]);
        t(eur(price(r)), col(6), l1, 9.5, f.bold);
        const sx = cx;
        const sig = sigs.get(r.id);
        if (sig) { const k = Math.min((signW - 8) / sig.width, (rowH - 6) / sig.height); page.drawImage(sig, { x: sx + 4, y: top - rowH + 3, width: sig.width * k, height: sig.height * k }); }
        page.drawLine({ start: { x: M, y: top - rowH }, end: { x: W - M, y: top - rowH }, thickness: 0.5, color: rgb(C.line) });
        y -= rowH;
      });
      if (pg === pages - 1) {
        // Zahlungseingang: Summen je Zahlart + Bestätigung mit Datum und Unterschrift/Stempel.
        // Passt das nicht mehr unter die Tabelle (volle Seite), kommt es auf eine eigene Seite.
        if (y - NEED < 34) {
          t(NOTE, M, 22, 7, f.regular, C.muted);
          page = pdf.addPage([W, H]);
          t(`Teilnehmerliste · ${fmtLongDate(course.starts_at)} · ${course.location || ""}`, M, H - 42, 13, f.black);
          t(`Seite ${pages + 1} von ${pages + 1}`, W - M - 58, H - 42, 9, f.regular, C.muted);
          y = H - 60;
        }
        y -= 16;
        const cnt = k => people.filter(r => (r.payment_method && sums[r.payment_method] != null ? r.payment_method : "offen") === k).length;
        const paid = sums.bar + sums.paypal + sums.ueberweisung;
        t("Zahlungseingang", M, y - 10, 12, f.black);
        const boxes = [["Bar", sums.bar, cnt("bar")], ["PayPal", sums.paypal, cnt("paypal")], ["Überweisung", sums.ueberweisung, cnt("ueberweisung")]];
        if (sums.offen) boxes.push(["Nicht bezahlt", sums.offen, cnt("offen")]);
        const bw = 100, bh = 38, by = y - 58;
        let bx = M;
        boxes.forEach(([l, v, n]) => {
          page.drawRectangle({ x: bx, y: by, width: bw, height: bh, borderColor: rgb(C.line), borderWidth: 1, color: rgb(C.soft) });
          t(`${l} (${n})`, bx + 7, by + bh - 13, 8, f.bold, l === "Nicht bezahlt" ? [0.7, 0.15, 0.12] : C.muted);
          t(eur(v), bx + 7, by + 8, 12, f.bold);
          bx += bw + 6;
        });
        page.drawRectangle({ x: bx, y: by, width: W - M - bx, height: bh, color: rgb(C.ink) });
        t(`Gesamt erhalten (${cnt("bar") + cnt("paypal") + cnt("ueberweisung")})`, bx + 8, by + bh - 13, 8, f.bold, [1, 1, 1]);
        t(eur(paid), bx + 8, by + 8, 13, f.black, [1, 1, 1]);
        // Bestätigung des Betriebs: etwa 1 cm darunter, darüber Platz für einen 70-mm-Stempel (ca. 3 cm hoch)
        y = by - 28;
        t("Die oben aufgeführten Beträge wurden in der jeweils angegebenen Zahlungsart erhalten.", M, y, 10);
        const ly = y - 88, sx = W - M - 250;
        t("Datum", M, ly + 4, 8, f.regular, C.muted);
        page.drawLine({ start: { x: M + 30, y: ly + 2 }, end: { x: M + 180, y: ly + 2 }, thickness: 0.7, color: rgb(C.ink) });
        page.drawLine({ start: { x: sx, y: ly + 2 }, end: { x: W - M, y: ly + 2 }, thickness: 0.7, color: rgb(C.ink) });
        t(`Unterschrift / Stempel · ${issuer.name || "Erste Hilfe for you"}`, sx, ly - 10, 8, f.regular, C.muted);
      }
      t(NOTE, M, 22, 7, f.regular, C.muted);
    }
    return pdf.save();
  }


  root.EHFYDocs = { documentation, participantList, certificates, datasheets, receipts, invoice, invoices, bundle, receiptItems, fmtDate, sehtestProtocols };
})(typeof window !== "undefined" ? window : globalThis);
