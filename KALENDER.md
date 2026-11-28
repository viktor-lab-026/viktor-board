# Eventkalender

Gemeinsamer Kalender: Jeder mit dem Link trägt Termine ein, sieht, wer sie eingetragen hat, meldet sich für Termine an, wird per E-Mail und Push benachrichtigt und holt sich Termine als ICS in den eigenen Kalender.

## Entscheidungen

- **Zugang:** offen für jeden mit Link. Der Link enthält einen Kalender-Schlüssel (`kalender.html?k=<KALENDER_KEY>`). Kein Passwort, kein Konto. Beim ersten Besuch gibt man Name und E-Mail an und erhält ein geheimes Geräte-Token (localStorage).
- **Backend:** Supabase (Postgres + eine Edge Function). Das Frontend bleibt statisch auf GitHub Pages.
- **Benachrichtigung:** E-Mail (Resend) und Web-Push (VAPID), pro Person abschaltbar.
- **Datenschutz:** E-Mail-Adressen verlassen den Server nie. Tabellen sind per RLS für `anon` komplett gesperrt; nur die Edge Function (Service Role) liest und schreibt. Nach außen gehen ausschließlich Namen.
- **Zeit:** gespeichert als UTC (`timestamptz`), Anzeige in `Europe/Berlin`, ICS in UTC (`...Z`), ganztägige Termine als `VALUE=DATE`.

## Dateien

| Pfad | Zweck |
|---|---|
| `kalender.html` | Oberfläche (eine Datei, Vanilla JS, wie `mobil.html`) |
| `kalender-config.js` | `window.KALENDER = { api: "<Function-URL>" }`; leer = Demo-Modus |
| `kalender-sw.js` | Service Worker für Push |
| `kalender.webmanifest` | Installierbare Web-App (für Push auf dem iPhone nötig) |
| `supabase/migrations/*_kalender.sql` | Tabellen, Indizes, RLS |
| `supabase/functions/kalender/` | Edge Function (API, ICS, Mail, Push) |
| `supabase/functions/_shared/ics.ts` | ICS-Erzeugung (reine Funktion, getestet) |
| `supabase/config.toml` | `verify_jwt = false` für die Function |

## Datenmodell

```
members(id uuid pk, name text, email citext unique, token uuid unique,
        unsub_token uuid unique default gen_random_uuid(),
        notify_email bool default true, notify_push bool default true, created_at)
events(id uuid pk, title text, description text, location text,
       starts_at timestamptz, ends_at timestamptz, all_day bool,
       created_by uuid -> members, sequence int default 0, created_at, updated_at)
signups(event_id -> events on delete cascade, member_id -> members on delete cascade,
        created_at, pk(event_id, member_id))
push_subscriptions(endpoint text pk, member_id -> members on delete cascade,
                   p256dh text, auth text, created_at)
```

## API-Vertrag

Eine Function unter `<SUPABASE_URL>/functions/v1/kalender`. CORS offen (`*`), `OPTIONS` beantwortet.

### POST (JSON)

Body immer `{ "action": "...", "key": "<KALENDER_KEY>", "token": "<member token, falls vorhanden>", ... }`.
Antwort `200 { ... }` oder Fehler `{ "error": "<code>", "message": "<deutscher Text>" }` mit Status 400/401/403/404/429/500.
Fehlercodes: `bad_key` (401), `bad_token` (401), `forbidden` (403), `not_found` (404), `invalid` (400), `rate_limited` (429), `server` (500, unerwarteter interner Fehler).
Ausnahme: Die Aktion `unsubscribe` braucht weder `key` noch `token`.

Event-Objekt in allen Antworten:

```json
{ "id": "uuid", "title": "", "description": "", "location": "",
  "starts_at": "ISO-UTC", "ends_at": "ISO-UTC", "all_day": false,
  "created_by": { "id": "uuid", "name": "" },
  "attendees": [ { "id": "uuid", "name": "" } ],
  "mine": false, "attending": false, "created_at": "ISO-UTC" }
```

Bei `all_day` ist `starts_at` Mitternacht UTC des ersten Tages und `ends_at` Mitternacht UTC des Tages **nach** dem letzten Tag (exklusiv, wie in ICS).

| action | zusätzliche Felder | Antwort |
|---|---|---|
| `join` | `name`, `email` | neu: `{ status:"joined", token, member }`. E-Mail schon bekannt: `{ status:"mail_sent" }`, die Function schickt einen Link `APP_URL?k=<key>&t=<token>` an die Adresse (kein Token in der Antwort, sonst könnte man sich als andere ausgeben). |
| `me` | – (token Pflicht) | `{ member }` |
| `me_update` | `name?`, `notify_email?`, `notify_push?` | `{ member }` |
| `list` | `from?` (ISO, Standard: heute minus 1 Tag) | `{ events:[...], vapid_public_key }`, aufsteigend nach `starts_at`. Token optional (ohne: `mine`/`attending` = false). `vapid_public_key` ist `null`, wenn Push nicht eingerichtet ist. |
| `event_create` | `title`, `starts_at`, `ends_at`, `all_day`, `description?`, `location?` | `{ event }` + Benachrichtigung an alle anderen Mitglieder |
| `event_update` | `id` + Felder wie create | `{ event }`, nur Ersteller; `sequence`+1; Benachrichtigung an Angemeldete |
| `event_delete` | `id` | `{ ok:true }`, nur Ersteller; Absage-Mail (ICS `METHOD:CANCEL`) an Angemeldete |
| `signup` | `event_id` | `{ event }` + Benachrichtigung an Ersteller und übrige Angemeldete |
| `signout` | `event_id` | `{ event }` (keine Benachrichtigung) |
| `push_subscribe` | `subscription` (PushSubscription-JSON) | `{ ok:true }` |
| `push_unsubscribe` | `endpoint` | `{ ok:true }` |
| `unsubscribe` | `unsub_token` (ohne `key`, ohne `token`) | `{ ok:true }`, setzt `notify_email=false`; unbekanntes Token → `not_found` |

`member` = `{ id, name, email, notify_email, notify_push }` (eigene E-Mail darf man sehen).

Grenzen: `title` 1–120 Zeichen, `description` ≤ 2000, `location` ≤ 200, `name` 1–60, `ends_at` > `starts_at`. Rate-Limit: höchstens 10 neue Termine pro Mitglied und Stunde, 5 `join` pro E-Mail und Stunde.

### GET

| Aufruf | Antwort |
|---|---|
| `?ics=<eventId>&key=<key>` | `text/calendar`, ein Termin, `Content-Disposition: attachment; filename="termin.ics"` |
| `?feed=1&key=<key>` | `text/calendar`, alle Termine (zum Abonnieren per `webcal://`) |
| `?unsubscribe=<unsub_token>` | ändert nichts (Schutz vor Link-Scannern), sondern leitet per 302 auf `APP_URL?abmelden=<unsub_token>` weiter. Die Seite zeigt dort eine Schaltfläche und ruft die POST-Aktion `unsubscribe` auf. Ungültiges Token → Weiterleitung mit leerem `abmelden=`. |

### Benachrichtigungen

- **Neuer Termin:** an alle Mitglieder außer dem Ersteller. Mail mit Titel, Zeit, Ort, „eingetragen von <Name>“, Link zum Kalender, ICS im Anhang. Push mit denselben Kerninfos.
- **Anmeldung:** an Ersteller und übrige Angemeldete: „<Name> kommt zu <Titel>“.
- **Änderung/Absage:** an Angemeldete, mit aktualisiertem ICS (gleiche `UID`, höhere `SEQUENCE`).
- **Push-Payload** (JSON-String an den Service Worker): `{ "title", "body", "url": "APP_URL?k=<key>", "tag": "event-<eventId>", "event_id" }`.
- Jede Mail hat unten einen Abmeldelink (`?unsubscribe=<unsub_token>`, nie das Geräte-Token). Das Geräte-Token steht ausschließlich in der „Gerät verbinden“-Mail. Kein `List-Unsubscribe`-Header.
- Push-Abos mit Status 404/410 werden gelöscht.
- Versandfehler dürfen die eigentliche Aktion nie scheitern lassen.

### ICS

`UID:<eventId>@kalender`, `DTSTAMP`, `DTSTART`/`DTEND` (UTC bzw. `VALUE=DATE`), `SUMMARY`, `DESCRIPTION`, `LOCATION`, `ORGANIZER;CN=<Name>` ohne echte Adresse (`mailto:noreply@...`), `SEQUENCE`, CRLF-Zeilenenden, Zeilenfaltung bei 75 Oktetten, Escaping von `\ ; ,` und Zeilenumbrüchen.

### Secrets der Function

`KALENDER_KEY`, `APP_URL`, `RESEND_API_KEY`, `MAIL_FROM`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`SUPABASE_URL` und `SUPABASE_SERVICE_ROLE_KEY` setzt Supabase selbst). Fehlt `RESEND_API_KEY` oder VAPID, wird der jeweilige Kanal still übersprungen.

## Einrichtung

**Stand 28.11.2026:** Bis auf den Mailversand (Schritt 5 und die zugehörigen Secrets in Schritt 7) ist alles für das Projekt „Event Kalender“ (`ychbmtwrzuawvgfqnepn`) erledigt: Tabellen angelegt und als Migration vermerkt, Secrets `KALENDER_KEY`, `APP_URL` und VAPID gesetzt, Function deployt, URL in `kalender-config.js` eingetragen. Offen ist nur der Mailversand (Resend-Konto, `RESEND_API_KEY` und `MAIL_FROM` als Secrets). Die Anleitung unten gilt für eine Neueinrichtung.

Einmalig, etwa 30 Minuten. Du brauchst einen Rechner mit Terminal (Mac: Programm „Terminal“) und Node.js (https://nodejs.org, „LTS“ installieren). Alle Befehle werden im Ordner dieses Repos ausgeführt (`cd` in den Ordner `viktor-board`).

1. **Supabase-Projekt anlegen.** Auf https://supabase.com kostenlos registrieren → „New project“. Name z. B. `kalender`, Region „Frankfurt (eu-central-1)“, ein Datenbank-Passwort vergeben und notieren. Warten, bis das Projekt bereit ist. Unter *Project Settings → General* steht die **Reference ID** (z. B. `abcdefghijklmnop`); die brauchst du gleich.

2. **Supabase-CLI anmelden und verknüpfen.**
   ```sh
   npx supabase login                                  # öffnet den Browser, dort bestätigen
   npx supabase link --project-ref <REFERENCE_ID>      # fragt nach dem Datenbank-Passwort aus Schritt 1
   ```
   (Wer die CLI fest installiert hat, lässt `npx` einfach weg.)

3. **Tabellen anlegen.**
   ```sh
   npx supabase db push
   ```
   Legt `members`, `events`, `signups`, `push_subscriptions` und `rate_hits` an. Alle Tabellen sind per RLS gesperrt; nur die Function kommt heran.

4. **VAPID-Schlüssel für Push erzeugen.**
   ```sh
   npx web-push generate-vapid-keys
   ```
   Gibt einen *Public Key* und einen *Private Key* aus. Beide notieren; der private Schlüssel ist geheim.

5. **Resend für E-Mails einrichten.** Auf https://resend.com registrieren. Unter *Domains* eine eigene Domain (oder Subdomain, z. B. `mail.deinedomain.de`) hinzufügen und die angezeigten DNS-Einträge (TXT/MX) bei deinem Domain-Anbieter eintragen, bis Resend „Verified“ zeigt. Dann unter *API Keys* einen Schlüssel mit „Sending access“ anlegen (beginnt mit `re_`). Ohne verifizierte Domain kann Resend nur an deine eigene Adresse senden.

6. **Kalender-Schlüssel ausdenken.** Eine lange Zufallszeichenfolge, z. B.:
   ```sh
   node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
   ```
   Das ist `KALENDER_KEY` – wer ihn kennt, kommt in den Kalender.

7. **Secrets setzen.** Werte in spitzen Klammern ersetzen (eine Zeile, Anführungszeichen beibehalten):
   ```sh
   npx supabase secrets set \
     KALENDER_KEY="<Schlüssel aus Schritt 6>" \
     APP_URL="https://<github-name>.github.io/viktor-board/kalender.html" \
     RESEND_API_KEY="<re_... aus Schritt 5>" \
     MAIL_FROM="Eventkalender <kalender@mail.deinedomain.de>" \
     VAPID_PUBLIC_KEY="<Public Key aus Schritt 4>" \
     VAPID_PRIVATE_KEY="<Private Key aus Schritt 4>" \
     VAPID_SUBJECT="mailto:<deine Adresse>"
   ```
   `SUPABASE_URL` und `SUPABASE_SERVICE_ROLE_KEY` setzt Supabase selbst. Fehlen die Resend- oder VAPID-Werte, läuft der Kalender trotzdem, nur ohne Mail bzw. Push. Kontrolle: `npx supabase secrets list`.

8. **Function hochladen.**
   ```sh
   npx supabase functions deploy kalender
   ```
   `verify_jwt = false` kommt aus `supabase/config.toml`. Die Function-URL lautet
   `https://<REFERENCE_ID>.supabase.co/functions/v1/kalender`.

9. **URL ins Frontend eintragen.** In `kalender-config.js`:
   ```js
   window.KALENDER = { api: "https://<REFERENCE_ID>.supabase.co/functions/v1/kalender" };
   ```
   Committen und pushen, damit GitHub Pages die neue Fassung ausliefert.

10. **Link teilen.** `https://<github-name>.github.io/viktor-board/kalender.html?k=<KALENDER_KEY>` an alle schicken, die mitmachen sollen. Wer den Link öffnet, gibt Name und E-Mail an und ist dabei. Für Push auf dem iPhone muss die Seite über „Teilen → Zum Home-Bildschirm“ installiert werden.

**Prüfen:** `https://<REFERENCE_ID>.supabase.co/functions/v1/kalender?feed=1&key=<KALENDER_KEY>` im Browser öffnen – es sollte eine Kalenderdatei kommen. Fehler zeigt das Supabase-Dashboard unter *Edge Functions → kalender → Logs*.

**Schlüssel wechseln** (z. B. wenn der Link in falsche Hände geraten ist): neuen `KALENDER_KEY` per `npx supabase secrets set KALENDER_KEY="..."` setzen und den neuen Link verteilen. Bestehende Mitglieder bleiben erhalten, alte Links und Feed-Abos funktionieren dann nicht mehr.

**Für Entwickler:** Tests laufen mit `cd supabase/functions && deno test tests/`.
