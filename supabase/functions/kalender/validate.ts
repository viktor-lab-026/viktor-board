// Eingabeprüfung. Alle Funktionen werfen ApiError("invalid") mit deutscher Meldung.

export type ErrorCode =
  | "bad_key"
  | "bad_token"
  | "forbidden"
  | "not_found"
  | "invalid"
  | "rate_limited";

export const STATUS: Record<ErrorCode, number> = {
  bad_key: 401,
  bad_token: 401,
  forbidden: 403,
  not_found: 404,
  invalid: 400,
  rate_limited: 429,
};

export class ApiError extends Error {
  constructor(public code: ErrorCode, message: string) {
    super(message);
  }
  get status(): number {
    return STATUS[this.code];
  }
}

const invalid = (msg: string) => new ApiError("invalid", msg);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

/** Länge in Zeichen (Codepoints), passend zu Postgres char_length. */
export const charLength = (s: string) => [...s].length;

// deno-lint-ignore no-control-regex
const CTRL_ALL = /[\u0000-\u001f\u007f]/;
// deno-lint-ignore no-control-regex
const CTRL_EXCEPT_NL = /[\u0000-\u0009\u000b-\u001f\u007f]/;

/** Einzeiliger Text: getrimmt, keine Steuerzeichen, Länge min..max. */
export function singleLine(
  v: unknown,
  label: string,
  min: number,
  max: number,
): string {
  if (typeof v !== "string") throw invalid(`${label} fehlt.`);
  const s = v.trim();
  if (CTRL_ALL.test(s)) throw invalid(`${label} enthält unzulässige Zeichen.`);
  const n = charLength(s);
  if (n < min) throw invalid(min === 1 ? `${label} fehlt.` : `${label} ist zu kurz.`);
  if (n > max) throw invalid(`${label} darf höchstens ${max} Zeichen haben.`);
  return s;
}

/** Optionaler Text (Standard ""), bei multiline sind Zeilenumbrüche erlaubt. */
export function optionalText(
  v: unknown,
  label: string,
  max: number,
  multiline = false,
): string {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw invalid(`${label} ist ungültig.`);
  let s = v.replace(/\r\n?/g, "\n").trim();
  if (!multiline) s = s.replace(/\n/g, " ");
  if ((multiline ? CTRL_EXCEPT_NL : CTRL_ALL).test(s)) {
    throw invalid(`${label} enthält unzulässige Zeichen.`);
  }
  if (charLength(s) > max) throw invalid(`${label} darf höchstens ${max} Zeichen haben.`);
  return s;
}

export function email(v: unknown): string {
  if (typeof v !== "string") throw invalid("E-Mail-Adresse fehlt.");
  const s = v.trim().toLowerCase();
  if (s.length > 254 || !/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]{2,}$/.test(s)) {
    throw invalid("Bitte eine gültige E-Mail-Adresse angeben.");
  }
  const [local, domain] = s.split("@");
  if (local.length > 64 || domain.includes("..") || domain.startsWith(".") || domain.startsWith("-")) {
    throw invalid("Bitte eine gültige E-Mail-Adresse angeben.");
  }
  return s;
}

export function bool(v: unknown, label: string): boolean {
  if (typeof v !== "boolean") throw invalid(`${label} muss true oder false sein.`);
  return v;
}

const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2}))?$/;

/**
 * Strenges ISO-8601-Datum mit Zeitzone (`2026-12-05T17:00:00Z`, `...+01:00`).
 * Reine Daten (`2026-12-05`) nur, wenn allowDateOnly (ganztägig) – gelten als 00:00 UTC.
 * Gibt den Zeitpunkt als Date zurück.
 */
export function isoDate(v: unknown, label: string, allowDateOnly = false): Date {
  if (typeof v !== "string") throw invalid(`${label} fehlt.`);
  const m = ISO_RE.exec(v.trim());
  if (!m) throw invalid(`${label} ist kein gültiges Datum (ISO 8601 mit Zeitzone).`);
  const [, y, mo, d, h, mi, se] = m;
  if (h === undefined && !allowDateOnly) {
    throw invalid(`${label} braucht eine Uhrzeit mit Zeitzone.`);
  }
  const year = +y, month = +mo, day = +d;
  const hour = h === undefined ? 0 : +h, minute = mi === undefined ? 0 : +mi, sec = se === undefined ? 0 : +se;
  if (year < 2000 || year > 2100) throw invalid(`${label} liegt außerhalb von 2000–2100.`);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    month < 1 || month > 12 || probe.getUTCDate() !== day || probe.getUTCMonth() !== month - 1 ||
    hour > 23 || minute > 59 || sec > 59
  ) {
    throw invalid(`${label} ist kein gültiges Datum.`);
  }
  const date = h === undefined ? probe : new Date(v.trim().replace(/(\.\d{3})\d+/, "$1"));
  if (Number.isNaN(date.getTime())) throw invalid(`${label} ist kein gültiges Datum.`);
  return date;
}

export const isUtcMidnight = (d: Date) =>
  d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 &&
  d.getUTCMilliseconds() === 0;

export interface RawEventFields {
  title?: unknown;
  description?: unknown;
  location?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
  all_day?: unknown;
}

export interface CleanEvent {
  title: string;
  description: string;
  location: string;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
}

/** Prüft einen vollständigen Satz Terminfelder und normalisiert Zeiten auf ISO-UTC. */
export function eventFields(raw: RawEventFields): CleanEvent {
  const title = singleLine(raw.title, "Titel", 1, 120);
  const description = optionalText(raw.description, "Beschreibung", 2000, true);
  const location = optionalText(raw.location, "Ort", 200);
  const all_day = raw.all_day === undefined ? false : bool(raw.all_day, "all_day");
  const start = isoDate(raw.starts_at, "Beginn", all_day);
  const end = isoDate(raw.ends_at, "Ende", all_day);
  if (all_day && (!isUtcMidnight(start) || !isUtcMidnight(end))) {
    throw invalid("Ganztägige Termine beginnen und enden um Mitternacht UTC (Ende exklusiv).");
  }
  if (end.getTime() <= start.getTime()) throw invalid("Das Ende muss nach dem Beginn liegen.");
  return {
    title,
    description,
    location,
    starts_at: start.toISOString(),
    ends_at: end.toISOString(),
    all_day,
  };
}

/** Prüft ein PushSubscription-JSON ({ endpoint, keys: { p256dh, auth } }). */
export function pushSubscription(v: unknown): { endpoint: string; p256dh: string; auth: string } {
  if (!v || typeof v !== "object") throw invalid("Push-Abo fehlt.");
  const o = v as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = pushEndpoint(o.endpoint);
  const p256dh = o.keys?.p256dh, auth = o.keys?.auth;
  const B64URL = /^[A-Za-z0-9_\-+/=]+$/;
  if (typeof p256dh !== "string" || p256dh.length < 20 || p256dh.length > 200 || !B64URL.test(p256dh)) {
    throw invalid("Push-Abo: Schlüssel p256dh ungültig.");
  }
  if (typeof auth !== "string" || auth.length < 8 || auth.length > 100 || !B64URL.test(auth)) {
    throw invalid("Push-Abo: Schlüssel auth ungültig.");
  }
  return { endpoint, p256dh, auth };
}

export function pushEndpoint(v: unknown): string {
  if (typeof v !== "string" || v.length > 1000) throw invalid("Push-Endpunkt ungültig.");
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw invalid("Push-Endpunkt ungültig.");
  }
  if (url.protocol !== "https:") throw invalid("Push-Endpunkt muss https sein.");
  return v;
}
