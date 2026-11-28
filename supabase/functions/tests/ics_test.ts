import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { cancelIcs, escapeText, eventIcs, feedIcs, foldLine, type IcsEvent, quoteParam } from "../_shared/ics.ts";

const enc = new TextEncoder();
const NOW = new Date("2026-11-28T12:00:00Z");

const base: IcsEvent = {
  id: "11111111-2222-3333-4444-555555555555",
  title: "Grillen",
  description: "",
  location: "",
  starts_at: "2026-12-05T17:00:00.000Z",
  ends_at: "2026-12-05T19:30:00Z",
  all_day: false,
  sequence: 0,
  organizer_name: "Anna",
};

function unfold(ics: string): string[] {
  return ics.replace(/\r\n[ \t]/g, "").split("\r\n").filter((l) => l !== "");
}

Deno.test("escapeText: Backslash, Semikolon, Komma, Zeilenumbrüche", () => {
  assertEquals(escapeText("a\\b;c,d\ne\r\nf\rg"), "a\\\\b\\;c\\,d\\ne\\nf\\ng");
  assertEquals(escapeText("Tab\tbleibt\u0001\u001b"), "Tab\tbleibt"); // HTAB ist in TEXT erlaubt
  assertEquals(escapeText(null), "");
});

Deno.test("quoteParam: DQUOTE und Steuerzeichen raus, immer gequotet", () => {
  assertEquals(quoteParam('Max "Mo" Muster;x:y'), '"Max Mo Muster;x:y"');
  assertEquals(quoteParam("A\r\nB"), '"AB"');
});

Deno.test("foldLine: kurze Zeilen bleiben, lange werden bei 75 Oktetten gefaltet", () => {
  assertEquals(foldLine("SUMMARY:kurz"), "SUMMARY:kurz");
  const line = "DESCRIPTION:" + "x".repeat(200);
  const parts = foldLine(line).split("\r\n");
  assertEquals(enc.encode(parts[0]).length, 75);
  for (const p of parts.slice(1)) {
    assert(p.startsWith(" "));
    assert(enc.encode(p).length <= 75);
  }
  assertEquals(parts.map((p, i) => (i ? p.slice(1) : p)).join(""), line);
});

Deno.test("foldLine: Umlaute und Emoji werden nie mitten im Zeichen getrennt", () => {
  for (let offset = 0; offset < 4; offset++) {
    const line = "SUMMARY:" + "a".repeat(offset) + "äöüßÄÖÜ€😀".repeat(20);
    const folded = foldLine(line);
    const parts = folded.split("\r\n");
    for (const p of parts) {
      assert(enc.encode(p).length <= 75, `zu lang: ${enc.encode(p).length}`);
      assert(!p.includes("�"));
      // jede physische Zeile ist für sich gültiges UTF-8 (keine halben Surrogate)
      assertEquals(new TextDecoder("utf-8", { fatal: true }).decode(enc.encode(p)), p);
      assert(!/[\uD800-\uDBFF]$/.test(p) && !/^ ?[\uDC00-\uDFFF]/.test(p));
    }
    assertEquals(parts.map((p, i) => (i ? p.slice(1) : p)).join(""), line);
  }
});

Deno.test("eventIcs: Pflichtfelder, UTC-Zeiten, CRLF, Organizer ohne echte Adresse", () => {
  const ics = eventIcs({ ...base, description: "Bring was mit, bitte; danke\nZeile 2", location: "Hof, hinten" }, {
    now: NOW,
    organizerEmail: "noreply@example.org",
  });
  assert(ics.endsWith("\r\n"));
  assert(!/[^\r]\n/.test(ics), "nur CRLF");
  const lines = unfold(ics);
  assertEquals(lines[0], "BEGIN:VCALENDAR");
  assert(lines.includes("VERSION:2.0"));
  assert(lines.includes("METHOD:PUBLISH"));
  assert(lines.includes("UID:11111111-2222-3333-4444-555555555555@kalender"));
  assert(lines.includes("DTSTAMP:20261128T120000Z"));
  assert(lines.includes("DTSTART:20261205T170000Z"));
  assert(lines.includes("DTEND:20261205T193000Z"));
  assert(lines.includes("SUMMARY:Grillen"));
  assert(lines.includes("DESCRIPTION:Bring was mit\\, bitte\\; danke\\nZeile 2"));
  assert(lines.includes("LOCATION:Hof\\, hinten"));
  assert(lines.includes('ORGANIZER;CN="Anna":mailto:noreply@example.org'));
  assert(lines.includes("SEQUENCE:0"));
  assertEquals(lines.at(-1), "END:VCALENDAR");
});

Deno.test("eventIcs: ganztägig als VALUE=DATE mit exklusivem Ende", () => {
  const ics = eventIcs({
    ...base,
    all_day: true,
    starts_at: "2026-12-24T00:00:00Z",
    ends_at: "2026-12-27T00:00:00Z",
  }, { now: NOW });
  const lines = unfold(ics);
  assert(lines.includes("DTSTART;VALUE=DATE:20261224"));
  assert(lines.includes("DTEND;VALUE=DATE:20261227"));
  assert(!lines.some((l) => l.startsWith("DTSTART:")));
});

Deno.test("cancelIcs: METHOD:CANCEL, STATUS:CANCELLED, gleiche UID, höhere SEQUENCE", () => {
  const normal = unfold(eventIcs({ ...base, sequence: 2 }, { now: NOW }));
  const cancel = unfold(cancelIcs({ ...base, sequence: 3 }, { now: NOW }));
  assert(cancel.includes("METHOD:CANCEL"));
  assert(cancel.includes("STATUS:CANCELLED"));
  assert(normal.includes("SEQUENCE:2"));
  assert(cancel.includes("SEQUENCE:3"));
  const uid = (l: string[]) => l.find((x) => x.startsWith("UID:"));
  assertEquals(uid(cancel), uid(normal));
});

Deno.test("feedIcs: mehrere Termine, Kalendername, alle Zeilen ≤ 75 Oktette", () => {
  const ics = feedIcs([
    base,
    { ...base, id: "aaaaaaaa-2222-3333-4444-555555555555", title: "Ä".repeat(150), sequence: 4 },
  ], { now: NOW });
  const physical = ics.split("\r\n");
  for (const l of physical) assert(enc.encode(l).length <= 75);
  const lines = unfold(ics);
  assertEquals(lines.filter((l) => l === "BEGIN:VEVENT").length, 2);
  assert(lines.includes("X-WR-CALNAME:Eventkalender"));
  assert(lines.includes("SEQUENCE:4"));
  assertStringIncludes(lines.join("\n"), "SUMMARY:" + "Ä".repeat(150));
});
