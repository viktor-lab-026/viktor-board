import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { base64Utf8, ResendMailer } from "../kalender/resend.ts";

Deno.test("base64Utf8 kodiert UTF-8 korrekt", () => {
  const s = "SUMMARY:Grüße 😀\r\n";
  const back = new TextDecoder().decode(Uint8Array.from(atob(base64Utf8(s)), (c) => c.charCodeAt(0)));
  assertEquals(back, s);
});

Deno.test("ResendMailer: Request-Form, ICS als Base64-Anhang, Retry bei 429", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const answers = [new Response("slow down", { status: 429 }), new Response('{"id":"1"}', { status: 200 })];
  const mailer = new ResendMailer({
    apiKey: "re_test",
    from: "Kalender <kalender@example.org>",
    fetch: (url, init) => {
      calls.push({ url: String(url), init: init! });
      return Promise.resolve(answers.shift()!);
    },
    sleep: () => Promise.resolve(),
  });
  await mailer.send({
    to: "a@b.de",
    subject: "Neuer Termin: Grillen",
    html: "<p>x</p>",
    text: "x",
    attachments: [{
      filename: "termin.ics",
      content: "BEGIN:VCALENDAR\r\nSUMMARY:Grüße\r\n",
      contentType: "text/calendar",
    }],
  });
  assertEquals(calls.length, 2);
  assertEquals(calls[0].url, "https://api.resend.com/emails");
  assertEquals((calls[0].init.headers as Record<string, string>)["Authorization"], "Bearer re_test");
  const body = JSON.parse(calls[1].init.body as string);
  assertEquals(body.to, ["a@b.de"]);
  assertEquals(body.from, "Kalender <kalender@example.org>");
  assertEquals(body.attachments[0].filename, "termin.ics");
  assertEquals(body.attachments[0].content, base64Utf8("BEGIN:VCALENDAR\r\nSUMMARY:Grüße\r\n"));
});

Deno.test("ResendMailer: Fehlerstatus wird als Fehler gemeldet", async () => {
  const mailer = new ResendMailer({
    apiKey: "k",
    from: "f@example.org",
    fetch: () => Promise.resolve(new Response("bad", { status: 422 })),
    sleep: () => Promise.resolve(),
  });
  await assertRejects(() => mailer.send({ to: "a@b.de", subject: "s", html: "h", text: "t" }), Error, "Resend 422");
});
