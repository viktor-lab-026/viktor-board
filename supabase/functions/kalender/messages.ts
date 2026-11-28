// Texte für Mails und Push (Deutsch, schlicht). Alle Nutzereingaben werden in
// HTML escaped; Zeiten in Europe/Berlin.

import type { EventFull, MailMessage } from "./types.ts";

export function escapeHtml(s: string | null | undefined): string {
  return (s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Betreffzeilen: keine Zeilenumbrüche/Steuerzeichen, begrenzte Länge. */
export function cleanSubject(s: string): string {
  // deno-lint-ignore no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return [...t].length > 180 ? [...t].slice(0, 179).join("") + "…" : t;
}

const TZ = "Europe/Berlin";
const fmtDayTime = new Intl.DateTimeFormat("de-DE", {
  timeZone: TZ,
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const fmtDayLong = new Intl.DateTimeFormat("de-DE", {
  timeZone: TZ,
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});
const fmtTime = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const fmtBerlinDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
// Ganztägig: gespeichert als Mitternacht UTC → Kalendertag in UTC formatieren.
const fmtDateUtc = new Intl.DateTimeFormat("de-DE", {
  timeZone: "UTC",
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});

/** Menschlich lesbare Zeitangabe, z.B. „Samstag, 5. Dezember 2026, 18:00–20:00 Uhr“. */
export function formatWhen(ev: Pick<EventFull, "starts_at" | "ends_at" | "all_day">): string {
  const start = new Date(ev.starts_at);
  const end = new Date(ev.ends_at);
  if (ev.all_day) {
    const last = new Date(end.getTime() - 86400000); // Ende ist exklusiv
    if (last.getTime() <= start.getTime()) return `${fmtDateUtc.format(start)} (ganztägig)`;
    return `${fmtDateUtc.format(start)} bis ${fmtDateUtc.format(last)} (ganztägig)`;
  }
  if (fmtBerlinDay.format(start) === fmtBerlinDay.format(end)) {
    return `${fmtDayLong.format(start)}, ${fmtTime.format(start)}–${fmtTime.format(end)} Uhr`;
  }
  return `${fmtDayTime.format(start)} Uhr – ${fmtDayTime.format(end)} Uhr`;
}

export interface MailContext {
  /** Link zum Kalender (mit ?k=...). */
  calendarUrl: string;
  /** Abmeldelink des Empfängers. */
  unsubscribeUrl: string;
}

function layout(innerHtml: string, innerText: string, ctx: MailContext) {
  const html =
    `<!doctype html><html lang="de"><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.5;color:#222;max-width:560px;margin:0 auto;padding:16px">
${innerHtml}
<p><a href="${escapeHtml(ctx.calendarUrl)}">Zum Kalender</a></p>
<hr style="border:none;border-top:1px solid #ddd;margin:24px 0 8px">
<p style="font-size:12px;color:#777">Du bekommst diese Mail, weil du im Eventkalender eingetragen bist.
<a href="${escapeHtml(ctx.unsubscribeUrl)}" style="color:#777">Keine E-Mails mehr erhalten</a></p>
</body></html>`;
  const text = `${innerText}

Zum Kalender: ${ctx.calendarUrl}

--
Keine E-Mails mehr erhalten: ${ctx.unsubscribeUrl}
`;
  return { html, text };
}

function eventBlock(ev: EventFull, byLine: string | null) {
  const when = formatWhen(ev);
  const rows: string[] = [`<p style="margin:0 0 4px"><strong>${escapeHtml(ev.title)}</strong></p>`];
  const text: string[] = [ev.title];
  rows.push(`<p style="margin:0 0 4px">${escapeHtml(when)}</p>`);
  text.push(when);
  if (ev.location) {
    rows.push(`<p style="margin:0 0 4px">Ort: ${escapeHtml(ev.location)}</p>`);
    text.push(`Ort: ${ev.location}`);
  }
  if (byLine) {
    rows.push(`<p style="margin:0 0 4px;color:#555">${escapeHtml(byLine)}</p>`);
    text.push(byLine);
  }
  if (ev.description) {
    rows.push(
      `<p style="margin:12px 0 0;white-space:pre-line">${escapeHtml(ev.description)}</p>`,
    );
    text.push("", ev.description);
  }
  return {
    html: `<div style="border-left:3px solid #2563eb;padding:4px 12px;margin:12px 0">${rows.join("\n")}</div>`,
    text: text.join("\n"),
  };
}

type Body = Omit<MailMessage, "to" | "attachments">;

export function mailNewEvent(ev: EventFull, ctx: MailContext): Body {
  const block = eventBlock(ev, `eingetragen von ${ev.creator.name}`);
  const { html, text } = layout(
    `<p>Es gibt einen neuen Termin im Kalender:</p>\n${block.html}\n<p>Im Anhang findest du den Termin für deinen Kalender.</p>`,
    `Es gibt einen neuen Termin im Kalender:\n\n${block.text}\n\nIm Anhang findest du den Termin für deinen Kalender.`,
    ctx,
  );
  return { subject: cleanSubject(`Neuer Termin: ${ev.title}`), html, text };
}

export function mailUpdatedEvent(ev: EventFull, ctx: MailContext): Body {
  const block = eventBlock(ev, `eingetragen von ${ev.creator.name}`);
  const { html, text } = layout(
    `<p>Ein Termin, für den du angemeldet bist, wurde geändert:</p>\n${block.html}\n<p>Im Anhang findest du den aktualisierten Termin.</p>`,
    `Ein Termin, für den du angemeldet bist, wurde geändert:\n\n${block.text}\n\nIm Anhang findest du den aktualisierten Termin.`,
    ctx,
  );
  return { subject: cleanSubject(`Geändert: ${ev.title}`), html, text };
}

export function mailCancelledEvent(ev: EventFull, ctx: MailContext): Body {
  const block = eventBlock(ev, `eingetragen von ${ev.creator.name}`);
  const { html, text } = layout(
    `<p>Dieser Termin wurde abgesagt:</p>\n${block.html}\n<p>Mit dem Anhang kannst du ihn aus deinem Kalender entfernen.</p>`,
    `Dieser Termin wurde abgesagt:\n\n${block.text}\n\nMit dem Anhang kannst du ihn aus deinem Kalender entfernen.`,
    ctx,
  );
  return { subject: cleanSubject(`Abgesagt: ${ev.title}`), html, text };
}

export function mailSignup(ev: EventFull, who: string, ctx: MailContext): Body {
  const line = `${who} kommt zu ${ev.title}`;
  const block = eventBlock(ev, null);
  const names = ev.attendees.map((a) => a.name).join(", ");
  const { html, text } = layout(
    `<p>${escapeHtml(line)}.</p>\n${block.html}\n<p>Angemeldet: ${escapeHtml(names)}</p>`,
    `${line}.\n\n${block.text}\n\nAngemeldet: ${names}`,
    ctx,
  );
  return { subject: cleanSubject(line), html, text };
}

export function mailLoginLink(name: string, loginUrl: string, ctx: MailContext): Body {
  const { html, text } = layout(
    `<p>Hallo ${escapeHtml(name)},</p>
<p>mit dieser E-Mail-Adresse ist schon jemand im Eventkalender eingetragen. Über diesen Link meldest du dich auf diesem Gerät an:</p>
<p><a href="${
      escapeHtml(loginUrl)
    }" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Im Kalender anmelden</a></p>
<p style="color:#555">Der Link ist dein persönlicher Zugang – bitte nicht weitergeben. Wenn du das nicht angefordert hast, kannst du diese Mail ignorieren.</p>`,
    `Hallo ${name},

mit dieser E-Mail-Adresse ist schon jemand im Eventkalender eingetragen. Über diesen Link meldest du dich auf diesem Gerät an:

${loginUrl}

Der Link ist dein persönlicher Zugang – bitte nicht weitergeben. Wenn du das nicht angefordert hast, kannst du diese Mail ignorieren.`,
    ctx,
  );
  return { subject: "Dein Link zum Eventkalender", html, text };
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  event_id: string;
}

export function pushPayload(
  kind: "new" | "update" | "cancel" | "signup",
  ev: EventFull,
  calendarUrl: string,
  who?: string,
): PushPayload {
  const when = formatWhen(ev);
  const loc = ev.location ? ` · ${ev.location}` : "";
  const map = {
    new: { title: `Neuer Termin: ${ev.title}`, body: `${when}${loc} · von ${ev.creator.name}` },
    update: { title: `Geändert: ${ev.title}`, body: `${when}${loc}` },
    cancel: { title: `Abgesagt: ${ev.title}`, body: when },
    signup: { title: `${who} kommt zu ${ev.title}`, body: `${when}${loc}` },
  } as const;
  return { ...map[kind], url: calendarUrl, tag: `event-${ev.id}`, event_id: ev.id };
}

export function unsubscribePage(ok: boolean): string {
  const msg = ok
    ? "Du bekommst ab jetzt keine E-Mails mehr vom Eventkalender. Du kannst sie im Kalender unter deinen Einstellungen wieder einschalten."
    : "Dieser Abmeldelink ist ungültig oder abgelaufen.";
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${
    ok ? "Abgemeldet" : "Link ungültig"
  }</title></head><body style="font-family:system-ui,sans-serif;max-width:480px;margin:48px auto;padding:0 16px;line-height:1.5"><h1 style="font-size:20px">${
    ok ? "Abgemeldet" : "Link ungültig"
  }</h1><p>${msg}</p></body></html>`;
}
