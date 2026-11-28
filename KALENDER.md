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
Antwort `200 { ... }` oder Fehler `{ "error": "<code>", "message": "<deutscher Text>" }` mit Status 400/401/403/404/429.
Fehlercodes: `bad_key` (401), `bad_token` (401), `forbidden` (403), `not_found` (404), `invalid` (400), `rate_limited` (429).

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
| `list` | `from?` (ISO, Standard: heute minus 1 Tag) | `{ events:[...], vapid_public_key }`, aufsteigend nach `starts_at`. Token optional (ohne: `mine`/`attending` = false). |
| `event_create` | `title`, `starts_at`, `ends_at`, `all_day`, `description?`, `location?` | `{ event }` + Benachrichtigung an alle anderen Mitglieder |
| `event_update` | `id` + Felder wie create | `{ event }`, nur Ersteller; `sequence`+1; Benachrichtigung an Angemeldete |
| `event_delete` | `id` | `{ ok:true }`, nur Ersteller; Absage-Mail (ICS `METHOD:CANCEL`) an Angemeldete |
| `signup` | `event_id` | `{ event }` + Benachrichtigung an Ersteller und übrige Angemeldete |
| `signout` | `event_id` | `{ event }` (keine Benachrichtigung) |
| `push_subscribe` | `subscription` (PushSubscription-JSON) | `{ ok:true }` |
| `push_unsubscribe` | `endpoint` | `{ ok:true }` |

`member` = `{ id, name, email, notify_email, notify_push }` (eigene E-Mail darf man sehen).

Grenzen: `title` 1–120 Zeichen, `description` ≤ 2000, `location` ≤ 200, `name` 1–60, `ends_at` > `starts_at`. Rate-Limit: höchstens 10 neue Termine pro Mitglied und Stunde, 5 `join` pro E-Mail und Stunde.

### GET

| Aufruf | Antwort |
|---|---|
| `?ics=<eventId>&key=<key>` | `text/calendar`, ein Termin, `Content-Disposition: attachment; filename="termin.ics"` |
| `?feed=1&key=<key>` | `text/calendar`, alle Termine (zum Abonnieren per `webcal://`) |
| `?unsubscribe=<token>` | setzt `notify_email=false`, kleine HTML-Bestätigung |

### Benachrichtigungen

- **Neuer Termin:** an alle Mitglieder außer dem Ersteller. Mail mit Titel, Zeit, Ort, „eingetragen von <Name>“, Link zum Kalender, ICS im Anhang. Push mit denselben Kerninfos.
- **Anmeldung:** an Ersteller und übrige Angemeldete: „<Name> kommt zu <Titel>“.
- **Änderung/Absage:** an Angemeldete, mit aktualisiertem ICS (gleiche `UID`, höhere `SEQUENCE`).
- Jede Mail hat unten einen Abmeldelink (`?unsubscribe=<token>`). Push-Abos mit Status 404/410 werden gelöscht.
- Versandfehler dürfen die eigentliche Aktion nie scheitern lassen.

### ICS

`UID:<eventId>@kalender`, `DTSTAMP`, `DTSTART`/`DTEND` (UTC bzw. `VALUE=DATE`), `SUMMARY`, `DESCRIPTION`, `LOCATION`, `ORGANIZER;CN=<Name>` ohne echte Adresse (`mailto:noreply@...`), `SEQUENCE`, CRLF-Zeilenenden, Zeilenfaltung bei 75 Oktetten, Escaping von `\ ; ,` und Zeilenumbrüchen.

### Secrets der Function

`KALENDER_KEY`, `APP_URL`, `RESEND_API_KEY`, `MAIL_FROM`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`SUPABASE_URL` und `SUPABASE_SERVICE_ROLE_KEY` setzt Supabase selbst). Fehlt `RESEND_API_KEY` oder VAPID, wird der jeweilige Kanal still übersprungen.

## Einrichtung

Siehe Abschnitt „Einrichtung“ am Ende (wird mit der Umsetzung ergänzt).
