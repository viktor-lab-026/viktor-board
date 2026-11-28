// Kernlogik der Edge Function: Routing, Prüfung, Aktionen, Benachrichtigungen.
// Keine Deno-/npm-Abhängigkeiten – DB, Mail und Push kommen über `Deps` herein.

import { cancelIcs, eventIcs, feedIcs, type IcsEvent } from "../_shared/ics.ts";
import {
  mailCancelledEvent,
  mailLoginLink,
  mailNewEvent,
  mailSignup,
  mailUpdatedEvent,
  type PushPayload,
  pushPayload,
} from "./messages.ts";
import type { Deps, EventFull, MailMessage, Member } from "./types.ts";
import * as v from "./validate.ts";
import { ApiError } from "./validate.ts";

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Max-Age": "86400",
};

export const LIMITS = {
  joinPerHour: 5,
  createPerHour: 10,
  maxBodyBytes: 64 * 1024,
};

const HOUR = 3600_000;
const DAY = 86400_000;

// ---------------------------------------------------------------- Hilfen

/** Zeitkonstanter Vergleich (Laufzeit hängt nur von der Länge der Eingabe ab). */
export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  const len = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8", ...extra },
  });
}

function errorResponse(e: ApiError): Response {
  return json({ error: e.code, message: e.message }, e.status);
}

const iso = (s: string) => new Date(s).toISOString();

export function publicMember(m: Member) {
  return {
    id: m.id,
    name: m.name,
    email: m.email,
    notify_email: m.notify_email,
    notify_push: m.notify_push,
  };
}

/** Event-Objekt laut Vertrag – enthält nur Namen, nie E-Mail-Adressen. */
export function eventJson(ev: EventFull, me: Member | null) {
  return {
    id: ev.id,
    title: ev.title,
    description: ev.description ?? "",
    location: ev.location ?? "",
    starts_at: iso(ev.starts_at),
    ends_at: iso(ev.ends_at),
    all_day: ev.all_day,
    created_by: { id: ev.creator.id, name: ev.creator.name },
    attendees: ev.attendees.map((a) => ({ id: a.id, name: a.name })),
    mine: !!me && ev.created_by === me.id,
    attending: !!me && ev.attendees.some((a) => a.id === me.id),
    created_at: iso(ev.created_at),
  };
}

function toIcs(ev: EventFull, sequence = ev.sequence): IcsEvent {
  return {
    id: ev.id,
    title: ev.title,
    description: ev.description,
    location: ev.location,
    starts_at: ev.starts_at,
    ends_at: ev.ends_at,
    all_day: ev.all_day,
    sequence,
    organizer_name: ev.creator.name,
    created_at: ev.created_at,
    updated_at: ev.updated_at,
  };
}

function withParams(base: string, params: Record<string, string>): string {
  try {
    const u = new URL(base);
    for (const [k, val] of Object.entries(params)) u.searchParams.set(k, val);
    return u.toString();
  } catch {
    const qs = new URLSearchParams(params).toString();
    return `${base}${base.includes("?") ? "&" : "?"}${qs}`;
  }
}

// ---------------------------------------------------------------- Handler

export function createHandler(deps: Deps): (req: Request) => Promise<Response> {
  const { store, config } = deps;
  const now = () => (deps.now ? deps.now() : new Date());
  const newToken = deps.newToken ?? (() => crypto.randomUUID());
  const log = deps.log ?? console;

  const calendarUrl = () => withParams(config.appUrl, { k: config.kalenderKey });
  const loginUrl = (m: Member) => withParams(config.appUrl, { k: config.kalenderKey, t: m.token });
  // Abmeldelinks tragen nur das unsub_token, nie das Geräte-Token.
  const unsubscribeUrl = (m: Member) => withParams(config.functionUrl, { unsubscribe: m.unsub_token });
  const icsOpts = () => ({ now: now(), organizerEmail: config.organizerEmail });

  function checkKey(key: unknown) {
    if (typeof key !== "string" || !config.kalenderKey || !timingSafeEqual(key, config.kalenderKey)) {
      throw new ApiError("bad_key", "Der Kalender-Link ist ungültig.");
    }
  }

  async function memberFromToken(token: unknown, required: true): Promise<Member>;
  async function memberFromToken(token: unknown, required: false): Promise<Member | null>;
  async function memberFromToken(token: unknown, required: boolean): Promise<Member | null> {
    if (token === undefined || token === null || token === "") {
      if (required) throw new ApiError("bad_token", "Bitte zuerst mit Name und E-Mail anmelden.");
      return null;
    }
    if (!v.isUuid(token)) throw new ApiError("bad_token", "Deine Anmeldung ist ungültig. Bitte neu anmelden.");
    const m = await store.getMemberByToken(token.toLowerCase());
    if (!m) throw new ApiError("bad_token", "Deine Anmeldung ist ungültig. Bitte neu anmelden.");
    return m;
  }

  async function loadEvent(id: unknown): Promise<EventFull> {
    if (!v.isUuid(id)) throw new ApiError("invalid", "Termin-ID ist ungültig.");
    const ev = await store.getEvent(id.toLowerCase());
    if (!ev) throw new ApiError("not_found", "Diesen Termin gibt es nicht (mehr).");
    return ev;
  }

  async function rateLimit(bucket: string, subject: string, max: number, message: string) {
    const since = new Date(now().getTime() - HOUR).toISOString();
    const n = await store.countRateHits(bucket, subject, since);
    if (n >= max) throw new ApiError("rate_limited", message);
    await store.addRateHit(bucket, subject);
  }

  // ------------------------------------------------ Benachrichtigungen

  /** Startet Versand im Hintergrund (waitUntil) oder wartet ihn ab; wirft nie. */
  async function dispatch(task: () => Promise<void>) {
    const p = (async () => {
      try {
        await task();
      } catch (e) {
        log.error("Benachrichtigung fehlgeschlagen:", e);
      }
    })();
    if (deps.waitUntil) {
      try {
        deps.waitUntil(p);
        return;
      } catch (e) {
        log.error("waitUntil nicht nutzbar:", e);
      }
    }
    await p;
  }

  async function notify(
    recipients: Member[],
    buildMail: ((m: Member) => MailMessage) | null,
    push: PushPayload | null,
  ) {
    if (deps.mailer && buildMail) {
      for (const m of recipients) {
        if (!m.notify_email) continue;
        try {
          await deps.mailer.send(buildMail(m));
        } catch (e) {
          log.error("Mailversand fehlgeschlagen:", e);
        }
      }
    }
    if (deps.push && push) {
      const ids = recipients.filter((m) => m.notify_push).map((m) => m.id);
      if (ids.length === 0) return;
      const subs = await store.listPushSubscriptions(ids);
      const payload = JSON.stringify(push);
      await Promise.all(subs.map(async (s) => {
        try {
          const res = await deps.push!.send(s, payload);
          if (res.statusCode === 404 || res.statusCode === 410) {
            await store.deletePushSubscription(s.endpoint);
          }
        } catch (e) {
          const code = (e as { statusCode?: number })?.statusCode;
          if (code === 404 || code === 410) {
            await store.deletePushSubscription(s.endpoint).catch(() => {});
          } else {
            log.error("Push fehlgeschlagen:", e);
          }
        }
      }));
    }
  }

  const mailCtx = (m: Member) => ({ calendarUrl: calendarUrl(), unsubscribeUrl: unsubscribeUrl(m) });

  async function membersByIds(ids: string[]): Promise<Member[]> {
    if (ids.length === 0) return [];
    const set = new Set(ids);
    return (await store.listMembers()).filter((m) => set.has(m.id));
  }

  // ------------------------------------------------ Aktionen

  type Body = Record<string, unknown>;

  const actions: Record<string, (b: Body) => Promise<Response>> = {
    async join(b) {
      const name = v.singleLine(b.name, "Name", 1, 60);
      const email = v.email(b.email);
      await rateLimit(
        "join",
        email,
        LIMITS.joinPerHour,
        "Zu viele Anmeldeversuche. Bitte in einer Stunde erneut versuchen.",
      );
      let existing = await store.getMemberByEmail(email);
      if (!existing) {
        const created = await store.createMember({ name, email, token: newToken() });
        if (created) return json({ status: "joined", token: created.token, member: publicMember(created) });
        existing = await store.getMemberByEmail(email); // parallel angelegt
        if (!existing) throw new Error("Mitglied konnte nicht angelegt werden");
      }
      const m = existing;
      await dispatch(async () => {
        if (!deps.mailer) return;
        const body = mailLoginLink(m.name, loginUrl(m), mailCtx(m));
        await deps.mailer.send({ to: m.email, ...body });
      });
      return json({ status: "mail_sent" });
    },

    async me(b) {
      const me = await memberFromToken(b.token, true);
      return json({ member: publicMember(me) });
    },

    async me_update(b) {
      const me = await memberFromToken(b.token, true);
      const patch: { name?: string; notify_email?: boolean; notify_push?: boolean } = {};
      if (b.name !== undefined) patch.name = v.singleLine(b.name, "Name", 1, 60);
      if (b.notify_email !== undefined) patch.notify_email = v.bool(b.notify_email, "notify_email");
      if (b.notify_push !== undefined) patch.notify_push = v.bool(b.notify_push, "notify_push");
      const updated = Object.keys(patch).length ? await store.updateMember(me.id, patch) : me;
      return json({ member: publicMember(updated) });
    },

    async list(b) {
      const me = await memberFromToken(b.token, false);
      let from: string;
      if (b.from === undefined || b.from === null || b.from === "") {
        const d = now();
        from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - DAY).toISOString();
      } else {
        from = v.isoDate(b.from, "from", true).toISOString();
      }
      const events = await store.listEvents(from);
      return json({
        events: events.map((e) => eventJson(e, me)),
        vapid_public_key: config.vapidPublicKey,
      });
    },

    async event_create(b) {
      const me = await memberFromToken(b.token, true);
      const fields = v.eventFields(b);
      await rateLimit(
        "event_create",
        me.id,
        LIMITS.createPerHour,
        "Du hast in der letzten Stunde schon viele Termine eingetragen. Bitte später weitermachen.",
      );
      const ev = await store.createEvent({ ...fields, created_by: me.id });
      await dispatch(async () => {
        const others = (await store.listMembers()).filter((m) => m.id !== me.id);
        const ics = eventIcs(toIcs(ev), icsOpts());
        await notify(
          others,
          (m) => ({
            to: m.email,
            ...mailNewEvent(ev, mailCtx(m)),
            attachments: [{
              filename: "termin.ics",
              content: ics,
              contentType: "text/calendar; charset=utf-8; method=PUBLISH",
            }],
          }),
          pushPayload("new", ev, calendarUrl()),
        );
      });
      return json({ event: eventJson(ev, me) });
    },

    async event_update(b) {
      const me = await memberFromToken(b.token, true);
      const old = await loadEvent(b.id);
      if (old.created_by !== me.id) {
        throw new ApiError("forbidden", "Nur wer den Termin eingetragen hat, darf ihn ändern.");
      }
      const fields = v.eventFields({
        title: b.title !== undefined ? b.title : old.title,
        description: b.description !== undefined ? b.description : old.description,
        location: b.location !== undefined ? b.location : old.location,
        starts_at: b.starts_at !== undefined ? b.starts_at : iso(old.starts_at),
        ends_at: b.ends_at !== undefined ? b.ends_at : iso(old.ends_at),
        all_day: b.all_day !== undefined ? b.all_day : old.all_day,
      });
      const ev = await store.updateEvent(old.id, {
        ...fields,
        sequence: old.sequence + 1,
        updated_at: now().toISOString(),
      });
      await dispatch(async () => {
        const recipients = await membersByIds(ev.attendees.map((a) => a.id).filter((id) => id !== me.id));
        const ics = eventIcs(toIcs(ev), icsOpts());
        await notify(
          recipients,
          (m) => ({
            to: m.email,
            ...mailUpdatedEvent(ev, mailCtx(m)),
            attachments: [{
              filename: "termin.ics",
              content: ics,
              contentType: "text/calendar; charset=utf-8; method=PUBLISH",
            }],
          }),
          pushPayload("update", ev, calendarUrl()),
        );
      });
      return json({ event: eventJson(ev, me) });
    },

    async event_delete(b) {
      const me = await memberFromToken(b.token, true);
      const ev = await loadEvent(b.id);
      if (ev.created_by !== me.id) {
        throw new ApiError("forbidden", "Nur wer den Termin eingetragen hat, darf ihn löschen.");
      }
      await store.deleteEvent(ev.id);
      await dispatch(async () => {
        const recipients = await membersByIds(ev.attendees.map((a) => a.id).filter((id) => id !== me.id));
        const ics = cancelIcs(toIcs(ev, ev.sequence + 1), icsOpts());
        await notify(
          recipients,
          (m) => ({
            to: m.email,
            ...mailCancelledEvent(ev, mailCtx(m)),
            attachments: [{
              filename: "absage.ics",
              content: ics,
              contentType: "text/calendar; charset=utf-8; method=CANCEL",
            }],
          }),
          pushPayload("cancel", ev, calendarUrl()),
        );
      });
      return json({ ok: true });
    },

    async signup(b) {
      const me = await memberFromToken(b.token, true);
      const before = await loadEvent(b.event_id);
      const isNew = await store.addSignup(before.id, me.id);
      const ev = (await store.getEvent(before.id)) ?? before;
      if (isNew) {
        await dispatch(async () => {
          const ids = new Set([ev.created_by, ...ev.attendees.map((a) => a.id)]);
          ids.delete(me.id);
          const recipients = await membersByIds([...ids]);
          await notify(
            recipients,
            (m) => ({ to: m.email, ...mailSignup(ev, me.name, mailCtx(m)) }),
            pushPayload("signup", ev, calendarUrl(), me.name),
          );
        });
      }
      return json({ event: eventJson(ev, me) });
    },

    async signout(b) {
      const me = await memberFromToken(b.token, true);
      const before = await loadEvent(b.event_id);
      await store.removeSignup(before.id, me.id);
      const ev = (await store.getEvent(before.id)) ?? before;
      return json({ event: eventJson(ev, me) });
    },

    async push_subscribe(b) {
      const me = await memberFromToken(b.token, true);
      const sub = v.pushSubscription(b.subscription);
      await store.upsertPushSubscription({ ...sub, member_id: me.id });
      return json({ ok: true });
    },

    async push_unsubscribe(b) {
      const me = await memberFromToken(b.token, true);
      const endpoint = v.pushEndpoint(b.endpoint);
      await store.deletePushSubscription(endpoint, me.id);
      return json({ ok: true });
    },
  };

  async function unsubscribe(raw: unknown): Promise<Response> {
    const m = v.isUuid(raw) ? await store.getMemberByUnsubToken(raw.toLowerCase()) : null;
    if (!m) throw new ApiError("not_found", "Dieser Abmeldelink ist ungültig.");
    if (m.notify_email) await store.updateMember(m.id, { notify_email: false });
    return json({ ok: true });
  }

  // ------------------------------------------------ GET

  async function handleGet(url: URL): Promise<Response> {
    const p = url.searchParams;
    if (p.has("unsubscribe")) {
      // Nicht direkt abmelden (Link-Scanner rufen GET-Links auf): nur zur Seite
      // weiterleiten; dort bestätigt man per POST-Aktion `unsubscribe`.
      const raw = (p.get("unsubscribe") ?? "").trim();
      const token = v.isUuid(raw) ? raw.toLowerCase() : "";
      if (!config.appUrl) throw new ApiError("not_found", "Abmeldeseite ist nicht eingerichtet.");
      return new Response(null, {
        status: 302,
        headers: {
          ...CORS_HEADERS,
          "Location": withParams(config.appUrl, { abmelden: token }),
          "Cache-Control": "no-store",
        },
      });
    }
    if (p.has("ics")) {
      checkKey(p.get("key"));
      const ev = await loadEvent(p.get("ics"));
      return new Response(eventIcs(toIcs(ev), icsOpts()), {
        headers: {
          ...CORS_HEADERS,
          "Content-Type": "text/calendar; charset=utf-8",
          "Content-Disposition": 'attachment; filename="termin.ics"',
          "Cache-Control": "no-store",
        },
      });
    }
    if (p.has("feed")) {
      checkKey(p.get("key"));
      const events = await store.listEvents(null);
      return new Response(feedIcs(events.map((e) => toIcs(e)), icsOpts()), {
        headers: {
          ...CORS_HEADERS,
          "Content-Type": "text/calendar; charset=utf-8",
          "Content-Disposition": 'inline; filename="kalender.ics"',
          "Cache-Control": "no-cache",
        },
      });
    }
    throw new ApiError("invalid", "Unbekannte Anfrage.");
  }

  // ------------------------------------------------ Einstieg

  return async function handle(req: Request): Promise<Response> {
    try {
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
      if (req.method === "GET") return await handleGet(new URL(req.url));
      if (req.method !== "POST") throw new ApiError("invalid", "Nur GET und POST sind erlaubt.");

      const len = Number(req.headers.get("content-length") ?? "0");
      if (len > LIMITS.maxBodyBytes) throw new ApiError("invalid", "Anfrage zu groß.");
      const raw = await req.text();
      if (new TextEncoder().encode(raw).length > LIMITS.maxBodyBytes) throw new ApiError("invalid", "Anfrage zu groß.");
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new ApiError("invalid", "Ungültiges JSON.");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("invalid", "Ungültige Anfrage.");
      const b = body as Body;
      // `unsubscribe` gilt ohne key und ohne token (Link aus der Mail).
      if (b.action === "unsubscribe") return await unsubscribe(b.unsub_token);
      checkKey(b.key);
      const action = typeof b.action === "string" && Object.hasOwn(actions, b.action) ? actions[b.action] : null;
      if (!action) throw new ApiError("invalid", "Unbekannte Aktion.");
      return await action(b);
    } catch (e) {
      if (e instanceof ApiError) return errorResponse(e);
      log.error("Unerwarteter Fehler:", e);
      return json({ error: "server", message: "Interner Fehler. Bitte später erneut versuchen." }, 500);
    }
  };
}
