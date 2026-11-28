// ICS-Erzeugung (RFC 5545) als reine Funktionen – keine Deno-, Netz- oder
// Node-Abhängigkeiten. Wird von der Edge Function und den Tests genutzt.

export interface IcsEvent {
  /** Event-UUID; daraus wird `UID:<id>@kalender`. */
  id: string;
  title: string;
  description?: string | null;
  location?: string | null;
  /** ISO-String oder Date (UTC). */
  starts_at: string | Date;
  /** ISO-String oder Date (UTC). Bei `all_day` exklusiv (Mitternacht nach dem letzten Tag). */
  ends_at: string | Date;
  all_day: boolean;
  /** Wird unverändert als SEQUENCE ausgegeben. */
  sequence: number;
  /** Name des Erstellers für `ORGANIZER;CN=...`. */
  organizer_name?: string | null;
  created_at?: string | Date | null;
  updated_at?: string | Date | null;
}

export type IcsMethod = "PUBLISH" | "REQUEST" | "CANCEL";

export interface IcsOptions {
  /** METHOD des VCALENDAR. Standard: PUBLISH. CANCEL setzt zusätzlich STATUS:CANCELLED. */
  method?: IcsMethod;
  /** Zeitpunkt für DTSTAMP. Standard: jetzt. */
  now?: Date;
  /** Adresse hinter ORGANIZER (nie die echte Adresse eines Mitglieds). */
  organizerEmail?: string;
  /** X-WR-CALNAME (nur sinnvoll beim Feed). */
  calendarName?: string;
  /** Für Abo-Feeds: REFRESH-INTERVAL / X-PUBLISHED-TTL. */
  refreshInterval?: string;
}

export const PRODID = "-//viktor-board//Kalender//DE";
export const DEFAULT_ORGANIZER_EMAIL = "noreply@kalender.invalid";
const CRLF = "\r\n";
const MAX_OCTETS = 75;

const encoder = new TextEncoder();

/** Escaping für TEXT-Werte: `\` `;` `,` und Zeilenumbrüche; übrige Steuerzeichen fliegen raus. */
export function escapeText(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/\r\n?/g, "\n")
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

/** Parameterwert (z.B. CN): immer in DQUOTE, DQUOTE und Steuerzeichen entfernt. */
export function quoteParam(value: string | null | undefined): string {
  // deno-lint-ignore no-control-regex
  const clean = (value ?? "").replace(/[\u0000-\u001f\u007f"]/g, "").trim();
  return `"${clean}"`;
}

/**
 * Faltet eine Inhaltszeile nach höchstens 75 Oktetten (UTF-8) pro physischer Zeile.
 * Folgezeilen beginnen mit einem Leerzeichen, das mitzählt. Mehrbyte-Zeichen
 * (Umlaute, Emoji) werden nie zerteilt.
 */
export function foldLine(line: string): string {
  if (encoder.encode(line).length <= MAX_OCTETS) return line;
  const parts: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = MAX_OCTETS;
  for (const ch of line) { // iteriert über Codepoints, Surrogatpaare bleiben ganz
    const len = utf8Length(ch);
    if (currentBytes + len > limit) {
      parts.push(current);
      current = "";
      currentBytes = 0;
      limit = MAX_OCTETS - 1; // führendes Leerzeichen der Folgezeile
    }
    current += ch;
    currentBytes += len;
  }
  parts.push(current);
  return parts.join(CRLF + " ");
}

function utf8Length(ch: string): number {
  const cp = ch.codePointAt(0)!;
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  if (cp < 0x10000) return 3;
  return 4;
}

function toDate(v: string | Date): Date {
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error(`Ungültiges Datum: ${String(v)}`);
  return d;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** `20261205T170000Z` */
export function formatUtcDateTime(v: string | Date): string {
  const d = toDate(v);
  return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/** `20261205` (UTC-Kalendertag) */
export function formatUtcDate(v: string | Date): string {
  const d = toDate(v);
  return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

/** Zeilen eines VEVENT (ungefaltet). */
export function eventLines(ev: IcsEvent, opts: IcsOptions = {}): string[] {
  const now = opts.now ?? new Date();
  const lines = [
    "BEGIN:VEVENT",
    `UID:${ev.id}@kalender`,
    `DTSTAMP:${formatUtcDateTime(now)}`,
  ];
  if (ev.all_day) {
    lines.push(`DTSTART;VALUE=DATE:${formatUtcDate(ev.starts_at)}`);
    lines.push(`DTEND;VALUE=DATE:${formatUtcDate(ev.ends_at)}`);
  } else {
    lines.push(`DTSTART:${formatUtcDateTime(ev.starts_at)}`);
    lines.push(`DTEND:${formatUtcDateTime(ev.ends_at)}`);
  }
  lines.push(`SUMMARY:${escapeText(ev.title)}`);
  if (ev.description) lines.push(`DESCRIPTION:${escapeText(ev.description)}`);
  if (ev.location) lines.push(`LOCATION:${escapeText(ev.location)}`);
  const orgMail = opts.organizerEmail || DEFAULT_ORGANIZER_EMAIL;
  lines.push(`ORGANIZER;CN=${quoteParam(ev.organizer_name || "Kalender")}:mailto:${orgMail}`);
  lines.push(`SEQUENCE:${Math.max(0, Math.trunc(ev.sequence || 0))}`);
  if (ev.created_at) lines.push(`CREATED:${formatUtcDateTime(ev.created_at)}`);
  if (ev.updated_at) lines.push(`LAST-MODIFIED:${formatUtcDateTime(ev.updated_at)}`);
  lines.push(`STATUS:${opts.method === "CANCEL" ? "CANCELLED" : "CONFIRMED"}`);
  lines.push("TRANSP:OPAQUE");
  lines.push("END:VEVENT");
  return lines;
}

/** Komplettes VCALENDAR mit beliebig vielen Terminen, gefaltet, CRLF. */
export function buildCalendar(events: IcsEvent[], opts: IcsOptions = {}): string {
  const method = opts.method ?? "PUBLISH";
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${PRODID}`,
    "CALSCALE:GREGORIAN",
    `METHOD:${method}`,
  ];
  if (opts.calendarName) {
    lines.push(`X-WR-CALNAME:${escapeText(opts.calendarName)}`);
    lines.push("X-WR-TIMEZONE:Europe/Berlin");
  }
  if (opts.refreshInterval) {
    lines.push(`REFRESH-INTERVAL;VALUE=DURATION:${opts.refreshInterval}`);
    lines.push(`X-PUBLISHED-TTL:${opts.refreshInterval}`);
  }
  for (const ev of events) lines.push(...eventLines(ev, { ...opts, method }));
  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join(CRLF) + CRLF;
}

/** Einzelner Termin (Download bzw. Mail-Anhang bei neu/geändert). */
export function eventIcs(ev: IcsEvent, opts: Omit<IcsOptions, "method"> = {}): string {
  return buildCalendar([ev], { ...opts, method: "PUBLISH" });
}

/**
 * Absage (METHOD:CANCEL, STATUS:CANCELLED). Der Aufrufer übergibt die bereits
 * erhöhte SEQUENCE (gleiche UID, höhere SEQUENCE).
 */
export function cancelIcs(ev: IcsEvent, opts: Omit<IcsOptions, "method"> = {}): string {
  return buildCalendar([ev], { ...opts, method: "CANCEL" });
}

/** Abo-Feed mit allen Terminen. */
export function feedIcs(events: IcsEvent[], opts: Omit<IcsOptions, "method"> = {}): string {
  return buildCalendar(events, {
    calendarName: "Eventkalender",
    refreshInterval: "PT1H",
    ...opts,
    method: "PUBLISH",
  });
}
