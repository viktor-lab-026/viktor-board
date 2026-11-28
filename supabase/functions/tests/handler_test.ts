import { assert, assertEquals, assertFalse, assertStringIncludes } from "jsr:@std/assert@1";
import { createHandler, timingSafeEqual } from "../kalender/handler.ts";
import type { Deps } from "../kalender/types.ts";
import { MemoryMailer, MemoryPush, MemoryStore } from "./memory_store.ts";

const KEY = "geheimer-kalender-schluessel-123";
const FN_URL = "https://proj.supabase.co/functions/v1/kalender";

interface Setup {
  store: MemoryStore;
  mailer: MemoryMailer;
  push: MemoryPush;
  handle: (req: Request) => Promise<Response>;
  clock: { t: Date };
  errors: unknown[];
}

function setup(overrides: Partial<Deps> = {}): Setup {
  const clock = { t: new Date("2026-11-28T10:00:00Z") };
  const store = new MemoryStore();
  store.clock = () => clock.t;
  const mailer = new MemoryMailer();
  const push = new MemoryPush();
  const errors: unknown[] = [];
  const handle = createHandler({
    store,
    mailer,
    push,
    config: {
      kalenderKey: KEY,
      appUrl: "https://example.github.io/viktor-board/kalender.html",
      functionUrl: FN_URL,
      vapidPublicKey: "BPUBLICKEY",
      organizerEmail: "noreply@example.org",
    },
    now: () => clock.t,
    log: { error: (...a: unknown[]) => errors.push(a) },
    ...overrides,
  });
  return { store, mailer, push, handle, clock, errors };
}

// deno-lint-ignore no-explicit-any
type J = any;

async function post(s: Setup, body: Record<string, unknown>): Promise<{ status: number; body: J; raw: string }> {
  const res = await s.handle(
    new Request(FN_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: KEY, ...body }),
    }),
  );
  assertEquals(res.headers.get("access-control-allow-origin"), "*");
  const raw = await res.text();
  return { status: res.status, body: JSON.parse(raw), raw };
}

async function get(s: Setup, qs: string) {
  const res = await s.handle(new Request(`${FN_URL}?${qs}`));
  return { status: res.status, headers: res.headers, text: await res.text() };
}

async function join(s: Setup, name: string, email: string) {
  const r = await post(s, { action: "join", name, email });
  assertEquals(r.status, 200, r.raw);
  assertEquals(r.body.status, "joined");
  return { token: r.body.token as string, id: r.body.member.id as string };
}

const evBody = (extra: Record<string, unknown> = {}) => ({
  title: "Grillen",
  starts_at: "2026-12-05T17:00:00Z",
  ends_at: "2026-12-05T20:00:00Z",
  all_day: false,
  description: "Bring <Salat> mit & gute Laune",
  location: "Hof",
  ...extra,
});

Deno.test("OPTIONS beantwortet CORS", async () => {
  const s = setup();
  const res = await s.handle(new Request(FN_URL, { method: "OPTIONS" }));
  assertEquals(res.status, 204);
  assertEquals(res.headers.get("access-control-allow-origin"), "*");
  assertStringIncludes(res.headers.get("access-control-allow-headers")!, "content-type");
});

Deno.test("timingSafeEqual", () => {
  assert(timingSafeEqual("abc", "abc"));
  assertFalse(timingSafeEqual("abc", "abd"));
  assertFalse(timingSafeEqual("abc", "abcd"));
  assertFalse(timingSafeEqual("", "abc"));
});

Deno.test("bad_key bei falschem/fehlendem Schlüssel", async () => {
  const s = setup();
  const r = await post(s, { action: "list", key: "falsch" });
  assertEquals(r.status, 401);
  assertEquals(r.body.error, "bad_key");
  assert(typeof r.body.message === "string" && r.body.message.length > 0);
  const r2 = await s.handle(new Request(FN_URL, { method: "POST", body: JSON.stringify({ action: "list" }) }));
  assertEquals(r2.status, 401);
  const g = await get(s, "feed=1&key=falsch");
  assertEquals(g.status, 401);
});

Deno.test("bad_key auch wenn KALENDER_KEY nicht gesetzt ist", async () => {
  const s = setup();
  const h = createHandler({
    store: s.store,
    mailer: null,
    push: null,
    config: { kalenderKey: "", appUrl: "", functionUrl: FN_URL, vapidPublicKey: null, organizerEmail: "x@y.z" },
  });
  const res = await h(new Request(FN_URL, { method: "POST", body: JSON.stringify({ action: "list", key: "" }) }));
  assertEquals(res.status, 401);
});

Deno.test("join neu: Token + member mit eigener E-Mail; bekannt: mail_sent ohne Token, Link per Mail", async () => {
  const s = setup();
  const r = await post(s, { action: "join", name: "  Anna ", email: "Anna@Example.org " });
  assertEquals(r.status, 200);
  assertEquals(r.body.status, "joined");
  assert(/^[0-9a-f-]{36}$/.test(r.body.token));
  assertEquals(r.body.member.name, "Anna");
  assertEquals(r.body.member.email, "anna@example.org");
  assertEquals(r.body.member.notify_email, true);
  assertEquals(r.body.member.notify_push, true);
  assertEquals(Object.keys(r.body.member).sort(), ["email", "id", "name", "notify_email", "notify_push"]);
  assertEquals(s.mailer.sent.length, 0);

  const again = await post(s, { action: "join", name: "Mallory", email: "ANNA@example.org" });
  assertEquals(again.status, 200);
  assertEquals(again.body, { status: "mail_sent" });
  assertFalse(again.raw.includes(r.body.token));
  assertEquals(s.mailer.sent.length, 1);
  const mail = s.mailer.sent[0];
  assertEquals(mail.to, "anna@example.org");
  assertStringIncludes(mail.text, `k=${KEY}`);
  assertStringIncludes(mail.text, `t=${r.body.token}`);
  assertStringIncludes(mail.text, `${FN_URL}?unsubscribe=${s.store.members[0].unsub_token}`);
  assertEquals(s.store.members.length, 1);
  assertEquals(s.store.members[0].name, "Anna"); // Name wird nicht überschrieben
});

Deno.test("join: Validierung von Name und E-Mail", async () => {
  const s = setup();
  for (
    const [name, email] of [
      ["", "a@b.de"],
      ["x".repeat(61), "a@b.de"],
      ["Anna", "keine-mail"],
      ["Anna", "a@b"],
      ["Anna", "a b@c.de"],
      ["An\nna", "a@b.de"],
      [123, "a@b.de"],
    ]
  ) {
    const r = await post(s, { action: "join", name, email });
    assertEquals(r.status, 400, `${name} ${email}`);
    assertEquals(r.body.error, "invalid");
  }
  const ok = await post(s, { action: "join", name: "Ü".repeat(60), email: "ue@b.de" });
  assertEquals(ok.status, 200);
});

Deno.test("Rate-Limit: höchstens 5 join pro E-Mail und Stunde", async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) {
    const r = await post(s, { action: "join", name: "A", email: "a@b.de" });
    assertEquals(r.status, 200);
  }
  const r = await post(s, { action: "join", name: "A", email: "A@B.de" });
  assertEquals(r.status, 429);
  assertEquals(r.body.error, "rate_limited");
  // andere Adresse geht weiter
  assertEquals((await post(s, { action: "join", name: "B", email: "c@b.de" })).status, 200);
  // nach einer Stunde wieder frei
  s.clock.t = new Date(s.clock.t.getTime() + 3600_000 + 1000);
  assertEquals((await post(s, { action: "join", name: "A", email: "a@b.de" })).status, 200);
});

Deno.test("bad_token: unbekannt, kaputt oder fehlend bei Pflicht", async () => {
  const s = setup();
  for (const token of [crypto.randomUUID(), "nicht-uuid", undefined]) {
    const r = await post(s, { action: "me", token });
    assertEquals(r.status, 401);
    assertEquals(r.body.error, "bad_token");
  }
  const r = await post(s, { action: "event_create", token: crypto.randomUUID(), ...evBody() });
  assertEquals(r.body.error, "bad_token");
});

Deno.test("me und me_update", async () => {
  const s = setup();
  const a = await join(s, "Anna", "anna@x.de");
  const me = await post(s, { action: "me", token: a.token });
  assertEquals(me.body.member.email, "anna@x.de");
  const up = await post(s, { action: "me_update", token: a.token, name: "Anna B.", notify_push: false });
  assertEquals(up.body.member.name, "Anna B.");
  assertEquals(up.body.member.notify_push, false);
  assertEquals(up.body.member.notify_email, true);
  const bad = await post(s, { action: "me_update", token: a.token, notify_email: "nein" });
  assertEquals(bad.status, 400);
});

Deno.test("event_create: Benachrichtigung an alle anderen, nicht an den Ersteller; ICS im Anhang; Push", async () => {
  const s = setup();
  const anna = await join(s, "Anna", "anna@x.de");
  const ben = await join(s, "Ben", "ben@x.de");
  const cem = await join(s, "Cem", "cem@x.de");
  await post(s, { action: "me_update", token: cem.token, notify_email: false });
  await post(s, {
    action: "push_subscribe",
    token: ben.token,
    subscription: { endpoint: "https://push.example/ben", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } },
  });
  await post(s, {
    action: "push_subscribe",
    token: anna.token,
    subscription: { endpoint: "https://push.example/anna", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } },
  });

  const r = await post(s, { action: "event_create", token: anna.token, ...evBody() });
  assertEquals(r.status, 200, r.raw);
  const ev = r.body.event;
  assertEquals(ev.title, "Grillen");
  assertEquals(ev.starts_at, "2026-12-05T17:00:00.000Z");
  assertEquals(ev.created_by, { id: anna.id, name: "Anna" });
  assertEquals(ev.mine, true);
  assertEquals(ev.attending, false);
  assertEquals(ev.attendees, []);
  assertEquals(
    Object.keys(ev).sort(),
    [
      "all_day",
      "attendees",
      "attending",
      "created_at",
      "created_by",
      "description",
      "ends_at",
      "id",
      "location",
      "mine",
      "starts_at",
      "title",
    ],
  );

  // Mail: nur Ben (Cem hat Mail aus, Anna ist Erstellerin)
  assertEquals(s.mailer.sent.map((m) => m.to), ["ben@x.de"]);
  const mail = s.mailer.sent[0];
  assertStringIncludes(mail.subject, "Grillen");
  assertStringIncludes(mail.text, "eingetragen von Anna");
  assertStringIncludes(mail.text, "Samstag, 5. Dezember 2026, 18:00–21:00 Uhr"); // Europe/Berlin
  assertStringIncludes(mail.html, "Bring &lt;Salat&gt; mit &amp; gute Laune");
  assertFalse(mail.html.includes("<Salat>"));
  assertStringIncludes(mail.html, `unsubscribe=${s.store.members.find((m) => m.id === ben.id)!.unsub_token}`);
  assertFalse(mail.html.includes(ben.token) || mail.text.includes(ben.token));
  assertEquals(mail.attachments?.[0].filename, "termin.ics");
  assertStringIncludes(mail.attachments![0].content, `UID:${ev.id}@kalender`);
  assertFalse(mail.attachments![0].content.includes("anna@x.de"));

  // Push: nur Bens Abo
  assertEquals(s.push.sent.map((p) => p.endpoint), ["https://push.example/ben"]);
  const payload = JSON.parse(s.push.sent[0].payload);
  assertStringIncludes(payload.title, "Grillen");
  assertEquals(payload.event_id, ev.id);
  assertStringIncludes(payload.url, `k=${KEY}`);
});

Deno.test("event_create: Validierung", async () => {
  const s = setup();
  const a = await join(s, "Anna", "anna@x.de");
  const bad: Record<string, unknown>[] = [
    { title: "" },
    { title: "x".repeat(121) },
    { description: "x".repeat(2001) },
    { location: "x".repeat(201) },
    { starts_at: "2026-12-05 17:00" },
    { starts_at: "2026-12-05T17:00:00" }, // ohne Zeitzone
    { starts_at: "2026-02-30T17:00:00Z" },
    { ends_at: "2026-12-05T16:00:00Z" }, // vor Beginn
    { ends_at: "2026-12-05T17:00:00Z" }, // gleich
    { all_day: "ja" },
    { all_day: true }, // nicht Mitternacht UTC
  ];
  for (const extra of bad) {
    const r = await post(s, { action: "event_create", token: a.token, ...evBody(extra) });
    assertEquals(r.status, 400, JSON.stringify(extra));
    assertEquals(r.body.error, "invalid");
  }
  const ok = await post(s, {
    action: "event_create",
    token: a.token,
    ...evBody({
      all_day: true,
      starts_at: "2026-12-24T00:00:00Z",
      ends_at: "2026-12-26T00:00:00.000Z",
      title: "x".repeat(120),
    }),
  });
  assertEquals(ok.status, 200);
  assertEquals(ok.body.event.all_day, true);
  assertEquals(ok.body.event.ends_at, "2026-12-26T00:00:00.000Z");
  // Zeitzonen-Offset wird nach UTC normalisiert
  const off = await post(s, {
    action: "event_create",
    token: a.token,
    ...evBody({ starts_at: "2026-12-05T18:00:00+01:00", ends_at: "2026-12-05T19:00:00+01:00" }),
  });
  assertEquals(off.body.event.starts_at, "2026-12-05T17:00:00.000Z");
});

Deno.test("Rate-Limit: höchstens 10 neue Termine pro Mitglied und Stunde", async () => {
  const s = setup();
  const a = await join(s, "Anna", "anna@x.de");
  const b = await join(s, "Ben", "ben@x.de");
  for (let i = 0; i < 10; i++) {
    assertEquals((await post(s, { action: "event_create", token: a.token, ...evBody() })).status, 200);
  }
  const r = await post(s, { action: "event_create", token: a.token, ...evBody() });
  assertEquals(r.status, 429);
  assertEquals(r.body.error, "rate_limited");
  assertEquals((await post(s, { action: "event_create", token: b.token, ...evBody() })).status, 200);
  s.clock.t = new Date(s.clock.t.getTime() + 3601_000);
  assertEquals((await post(s, { action: "event_create", token: a.token, ...evBody() })).status, 200);
});

Deno.test("signup/signout: attendees, attending, Benachrichtigung an Ersteller und übrige Angemeldete", async () => {
  const s = setup();
  const anna = await join(s, "Anna", "anna@x.de");
  const ben = await join(s, "Ben", "ben@x.de");
  const cem = await join(s, "Cem", "cem@x.de");
  await join(s, "Dora", "dora@x.de");
  const ev = (await post(s, { action: "event_create", token: anna.token, ...evBody() })).body.event;
  s.mailer.sent = [];

  const r1 = await post(s, { action: "signup", token: ben.token, event_id: ev.id });
  assertEquals(r1.status, 200);
  assertEquals(r1.body.event.attending, true);
  assertEquals(r1.body.event.mine, false);
  assertEquals(r1.body.event.attendees, [{ id: ben.id, name: "Ben" }]);
  assertEquals(s.mailer.sent.map((m) => m.to), ["anna@x.de"]);
  assertEquals(s.mailer.sent[0].subject, "Ben kommt zu Grillen");

  s.mailer.sent = [];
  await post(s, { action: "signup", token: cem.token, event_id: ev.id });
  assertEquals(s.mailer.sent.map((m) => m.to).sort(), ["anna@x.de", "ben@x.de"]);

  // doppelte Anmeldung: keine erneute Benachrichtigung
  s.mailer.sent = [];
  const again = await post(s, { action: "signup", token: cem.token, event_id: ev.id });
  assertEquals(again.body.event.attendees.length, 2);
  assertEquals(s.mailer.sent.length, 0);

  const out = await post(s, { action: "signout", token: ben.token, event_id: ev.id });
  assertEquals(out.body.event.attending, false);
  assertEquals(out.body.event.attendees, [{ id: cem.id, name: "Cem" }]);
  assertEquals(s.mailer.sent.length, 0);

  // list mit und ohne Token
  const l1 = await post(s, { action: "list", token: cem.token });
  assertEquals(l1.body.vapid_public_key, "BPUBLICKEY");
  assertEquals(l1.body.events[0].attending, true);
  const l2 = await post(s, { action: "list" });
  assertEquals(l2.body.events[0].attending, false);
  assertEquals(l2.body.events[0].mine, false);

  const nf = await post(s, { action: "signup", token: ben.token, event_id: crypto.randomUUID() });
  assertEquals(nf.status, 404);
  assertEquals(nf.body.error, "not_found");
  const inv = await post(s, { action: "signup", token: ben.token, event_id: "123" });
  assertEquals(inv.status, 400);
});

Deno.test("event_update: nur Ersteller, SEQUENCE+1, Benachrichtigung an Angemeldete mit ICS", async () => {
  const s = setup();
  const anna = await join(s, "Anna", "anna@x.de");
  const ben = await join(s, "Ben", "ben@x.de");
  await join(s, "Cem", "cem@x.de");
  const ev = (await post(s, { action: "event_create", token: anna.token, ...evBody() })).body.event;
  await post(s, { action: "signup", token: ben.token, event_id: ev.id });
  await post(s, { action: "signup", token: anna.token, event_id: ev.id });
  s.mailer.sent = [];

  const forb = await post(s, { action: "event_update", token: ben.token, id: ev.id, ...evBody({ title: "Gekapert" }) });
  assertEquals(forb.status, 403);
  assertEquals(forb.body.error, "forbidden");

  const r = await post(s, {
    action: "event_update",
    token: anna.token,
    id: ev.id,
    ...evBody({ title: "Grillen (verschoben)" }),
  });
  assertEquals(r.status, 200, r.raw);
  assertEquals(r.body.event.title, "Grillen (verschoben)");
  assertEquals(s.store.events[0].sequence, 1);
  // nur Ben (angemeldet), nicht Anna (Erstellerin, obwohl angemeldet), nicht Cem
  assertEquals(s.mailer.sent.map((m) => m.to), ["ben@x.de"]);
  assertStringIncludes(s.mailer.sent[0].attachments![0].content, "SEQUENCE:1");
  assertStringIncludes(s.mailer.sent[0].attachments![0].content, `UID:${ev.id}@kalender`);

  // Teil-Update (nur title) übernimmt die übrigen Felder
  const p = await post(s, { action: "event_update", token: anna.token, id: ev.id, location: "Garten" });
  assertEquals(p.body.event.location, "Garten");
  assertEquals(p.body.event.title, "Grillen (verschoben)");
  assertEquals(s.store.events[0].sequence, 2);

  const nf = await post(s, { action: "event_update", token: anna.token, id: crypto.randomUUID(), ...evBody() });
  assertEquals(nf.status, 404);
});

Deno.test("event_delete: nur Ersteller, Absage mit METHOD:CANCEL an Angemeldete", async () => {
  const s = setup();
  const anna = await join(s, "Anna", "anna@x.de");
  const ben = await join(s, "Ben", "ben@x.de");
  await join(s, "Cem", "cem@x.de");
  const ev = (await post(s, { action: "event_create", token: anna.token, ...evBody() })).body.event;
  await post(s, { action: "signup", token: ben.token, event_id: ev.id });
  s.mailer.sent = [];

  const forb = await post(s, { action: "event_delete", token: ben.token, id: ev.id });
  assertEquals(forb.status, 403);
  assertEquals(s.store.events.length, 1);

  const r = await post(s, { action: "event_delete", token: anna.token, id: ev.id });
  assertEquals(r.body, { ok: true });
  assertEquals(s.store.events.length, 0);
  assertEquals(s.store.signups.length, 0);
  assertEquals(s.mailer.sent.map((m) => m.to), ["ben@x.de"]);
  const ics = s.mailer.sent[0].attachments![0].content;
  assertStringIncludes(ics, "METHOD:CANCEL");
  assertStringIncludes(ics, "STATUS:CANCELLED");
  assertStringIncludes(ics, "SEQUENCE:1");
  assertStringIncludes(s.mailer.sent[0].subject, "Abgesagt");

  const again = await post(s, { action: "event_delete", token: anna.token, id: ev.id });
  assertEquals(again.status, 404);
});

Deno.test("Versandfehler lassen die Aktion nicht scheitern; 404/410-Push-Abos werden gelöscht", async () => {
  const s = setup();
  const anna = await join(s, "Anna", "anna@x.de");
  const ben = await join(s, "Ben", "ben@x.de");
  await join(s, "Cem", "cem@x.de");
  s.mailer.failFor.add("ben@x.de");
  await post(s, {
    action: "push_subscribe",
    token: ben.token,
    subscription: { endpoint: "https://push.example/weg", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } },
  });
  s.push.status.set("https://push.example/weg", 410);
  const r = await post(s, { action: "event_create", token: anna.token, ...evBody() });
  assertEquals(r.status, 200);
  assertEquals(s.mailer.sent.map((m) => m.to), ["cem@x.de"]);
  assertEquals(s.store.subs.length, 0);
  assert(s.errors.length >= 1);
});

Deno.test("waitUntil wird genutzt, wenn vorhanden", async () => {
  const pending: Promise<unknown>[] = [];
  const s = setup({ waitUntil: (p) => pending.push(p) });
  const anna = await join(s, "Anna", "anna@x.de");
  await join(s, "Ben", "ben@x.de");
  const r = await post(s, { action: "event_create", token: anna.token, ...evBody() });
  assertEquals(r.status, 200);
  assertEquals(pending.length, 1);
  await Promise.all(pending);
  assertEquals(s.mailer.sent.length, 1);
});

Deno.test("push_subscribe/push_unsubscribe", async () => {
  const s = setup();
  const anna = await join(s, "Anna", "anna@x.de");
  const ben = await join(s, "Ben", "ben@x.de");
  const sub = { endpoint: "https://push.example/1", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
  assertEquals((await post(s, { action: "push_subscribe", token: anna.token, subscription: sub })).body, { ok: true });
  assertEquals(s.store.subs.length, 1);
  const bad = await post(s, { action: "push_subscribe", token: anna.token, subscription: { endpoint: "http://x" } });
  assertEquals(bad.status, 400);
  // fremdes Abo kann man nicht löschen
  await post(s, { action: "push_unsubscribe", token: ben.token, endpoint: sub.endpoint });
  assertEquals(s.store.subs.length, 1);
  assertEquals((await post(s, { action: "push_unsubscribe", token: anna.token, endpoint: sub.endpoint })).body, {
    ok: true,
  });
  assertEquals(s.store.subs.length, 0);
});

Deno.test("keine fremden E-Mail-Adressen in irgendeiner Antwort", async () => {
  const s = setup();
  const anna = await join(s, "Anna", "anna@x.de");
  const ben = await join(s, "Ben", "ben@x.de");
  const ev = (await post(s, { action: "event_create", token: anna.token, ...evBody() })).body.event;
  const responses: { who: string; raw: string }[] = [];
  const record = async (who: string, body: Record<string, unknown>) => {
    const r = await post(s, body);
    responses.push({ who, raw: r.raw });
  };
  await record("ben", { action: "signup", token: ben.token, event_id: ev.id });
  await record("ben", { action: "list", token: ben.token });
  await record("anna", { action: "list", token: anna.token });
  await record("-", { action: "list" });
  await record("ben", { action: "me", token: ben.token });
  await record("anna", { action: "event_update", token: anna.token, id: ev.id, title: "Neu" });
  await record("ben", { action: "signout", token: ben.token, event_id: ev.id });
  await record("-", { action: "join", name: "X", email: "anna@x.de" });
  await record("ben", { action: "event_create", token: ben.token, ...evBody() });
  const ics = await get(s, `ics=${ev.id}&key=${KEY}`);
  responses.push({ who: "-", raw: ics.text });
  const feed = await get(s, `feed=1&key=${KEY}`);
  responses.push({ who: "-", raw: feed.text });
  for (const { who, raw } of responses) {
    if (who !== "anna") assertFalse(raw.includes("anna@x.de"), raw);
    if (who !== "ben") assertFalse(raw.includes("ben@x.de"), raw);
    assertFalse(raw.includes(anna.token) && who !== "anna");
  }
});

Deno.test("GET ics und feed", async () => {
  const s = setup();
  const anna = await join(s, "Anna", "anna@x.de");
  const ev = (await post(s, { action: "event_create", token: anna.token, ...evBody() })).body.event;
  const r = await get(s, `ics=${ev.id}&key=${KEY}`);
  assertEquals(r.status, 200);
  assertStringIncludes(r.headers.get("content-type")!, "text/calendar");
  assertEquals(r.headers.get("content-disposition"), 'attachment; filename="termin.ics"');
  assertStringIncludes(r.text, "BEGIN:VEVENT");
  assertStringIncludes(r.text, 'ORGANIZER;CN="Anna":mailto:noreply@example.org');
  assertEquals((await get(s, `ics=${crypto.randomUUID()}&key=${KEY}`)).status, 404);
  assertEquals((await get(s, `ics=${ev.id}&key=falsch`)).status, 401);

  // Feed enthält auch vergangene Termine
  s.clock.t = new Date("2027-06-01T00:00:00Z");
  const f = await get(s, `feed=1&key=${KEY}`);
  assertEquals(f.status, 200);
  assertStringIncludes(f.text, `UID:${ev.id}@kalender`);
  // list ab heute-1 Tag enthält ihn nicht mehr
  assertEquals((await post(s, { action: "list" })).body.events.length, 0);
  assertEquals((await post(s, { action: "list", from: "2026-01-01T00:00:00Z" })).body.events.length, 1);
});

Deno.test("GET unsubscribe leitet nur weiter und meldet nicht ab", async () => {
  const s = setup();
  await join(s, "Anna", "anna@x.de");
  const unsub = s.store.members[0].unsub_token;
  const res = await s.handle(new Request(`${FN_URL}?unsubscribe=${unsub}`));
  assertEquals(res.status, 302);
  assertEquals(
    res.headers.get("location"),
    `https://example.github.io/viktor-board/kalender.html?abmelden=${unsub}`,
  );
  assertEquals(s.store.members[0].notify_email, true); // GET ändert nichts
  const bad = await s.handle(new Request(`${FN_URL}?unsubscribe=%3Cscript%3E`));
  assertEquals(bad.status, 302);
  assertEquals(bad.headers.get("location"), "https://example.github.io/viktor-board/kalender.html?abmelden=");
});

Deno.test("POST unsubscribe: ohne key/token, per unsub_token; Geräte-Token gilt nicht", async () => {
  const s = setup();
  const anna = await join(s, "Anna", "anna@x.de");
  const unsub = s.store.members[0].unsub_token;
  const call = (body: Record<string, unknown>) =>
    s.handle(new Request(FN_URL, { method: "POST", body: JSON.stringify(body) }));
  // Geräte-Token ist kein Abmelde-Token
  const wrong = await call({ action: "unsubscribe", unsub_token: anna.token });
  assertEquals(wrong.status, 404);
  assertEquals((await wrong.json()).error, "not_found");
  assertEquals((await call({ action: "unsubscribe", unsub_token: "kaputt" })).status, 404);
  assertEquals((await call({ action: "unsubscribe" })).status, 404);
  assertEquals(s.store.members[0].notify_email, true);
  const ok = await call({ action: "unsubscribe", unsub_token: unsub.toUpperCase() });
  assertEquals(ok.status, 200);
  assertEquals(await ok.json(), { ok: true });
  assertEquals(s.store.members[0].notify_email, false);
  // erneut: weiterhin ok
  assertEquals((await call({ action: "unsubscribe", unsub_token: unsub })).status, 200);
  // unsub_token taucht in keiner Antwort an das Mitglied auf
  const me = await post(s, { action: "me", token: anna.token });
  assertFalse(me.raw.includes(unsub));
});

Deno.test("Geräte-Token steht nur in der „Gerät verbinden“-Mail", async () => {
  const s = setup();
  const anna = await join(s, "Anna", "anna@x.de");
  const ben = await join(s, "Ben", "ben@x.de");
  await post(s, {
    action: "push_subscribe",
    token: ben.token,
    subscription: { endpoint: "https://push.example/ben", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } },
  });
  const ev = (await post(s, { action: "event_create", token: anna.token, ...evBody() })).body.event;
  await post(s, { action: "signup", token: ben.token, event_id: ev.id });
  await post(s, { action: "event_update", token: anna.token, id: ev.id, title: "Neu" });
  await post(s, { action: "event_delete", token: anna.token, id: ev.id });
  await post(s, { action: "join", name: "Ben", email: "ben@x.de" }); // Gerät verbinden
  const tokens = [anna.token, ben.token];
  const loginMails = s.mailer.sent.filter((m) => m.subject.startsWith("Gerät verbinden"));
  assertEquals(loginMails.length, 1);
  assertStringIncludes(loginMails[0].text, `t=${ben.token}`);
  for (const m of s.mailer.sent.filter((x) => !x.subject.startsWith("Gerät verbinden"))) {
    const all = m.html + m.text + m.subject + (m.attachments ?? []).map((a) => a.content).join("");
    for (const t of tokens) assertFalse(all.includes(t), m.subject);
  }
  assert(s.mailer.sent.length >= 4);
  for (const p of s.push.sent) for (const t of tokens) assertFalse(p.payload.includes(t));
});

Deno.test("ungültige Anfragen: JSON, Aktion, Methode, Größe", async () => {
  const s = setup();
  const r1 = await s.handle(new Request(FN_URL, { method: "POST", body: "{kaputt" }));
  assertEquals(r1.status, 400);
  assertEquals((await r1.json()).error, "invalid");
  const r2 = await post(s, { action: "drop_tables" });
  assertEquals(r2.status, 400);
  const r3 = await post(s, { action: "toString" });
  assertEquals(r3.status, 400);
  const r4 = await s.handle(new Request(FN_URL, { method: "PUT", body: "{}" }));
  assertEquals(r4.status, 400);
  const r5 = await post(s, { action: "list", pad: "x".repeat(70000) });
  assertEquals(r5.status, 400);
});
