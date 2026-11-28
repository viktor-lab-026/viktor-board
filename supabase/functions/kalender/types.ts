// Schnittstellen der Edge Function. Die Kernlogik (handler.ts) kennt nur diese
// Interfaces; index.ts verdrahtet die echten Implementierungen (Supabase, Resend,
// web-push), die Tests In-Memory-Attrappen.

export interface Member {
  id: string;
  name: string;
  email: string;
  /** Geräte-Token = Zugang. Steht nur in der „Gerät verbinden“-Mail. */
  token: string;
  /** Eigenes Token nur für Abmeldelinks in Mails. */
  unsub_token: string;
  notify_email: boolean;
  notify_push: boolean;
  created_at: string;
}

export interface PersonRef {
  id: string;
  name: string;
}

export interface EventRow {
  id: string;
  title: string;
  description: string;
  location: string;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  created_by: string;
  sequence: number;
  created_at: string;
  updated_at: string;
}

/** Termin mit Ersteller und Angemeldeten (nur id + name, nie E-Mail). */
export interface EventFull extends EventRow {
  creator: PersonRef;
  attendees: PersonRef[];
}

export interface EventInput {
  title: string;
  description: string;
  location: string;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
}

export interface PushSubscriptionRow {
  endpoint: string;
  member_id: string;
  p256dh: string;
  auth: string;
}

export interface MemberPatch {
  name?: string;
  notify_email?: boolean;
  notify_push?: boolean;
}

export interface Store {
  getMemberByToken(token: string): Promise<Member | null>;
  getMemberByUnsubToken(unsubToken: string): Promise<Member | null>;
  getMemberByEmail(email: string): Promise<Member | null>;
  /** Legt ein Mitglied an. Gibt `null` zurück, wenn die E-Mail schon existiert. */
  createMember(input: { name: string; email: string; token: string }): Promise<Member | null>;
  updateMember(id: string, patch: MemberPatch): Promise<Member>;
  listMembers(): Promise<Member[]>;

  /** Termine mit `ends_at > from` (bzw. alle bei `null`), aufsteigend nach `starts_at`. */
  listEvents(from: string | null): Promise<EventFull[]>;
  getEvent(id: string): Promise<EventFull | null>;
  createEvent(input: EventInput & { created_by: string }): Promise<EventFull>;
  updateEvent(
    id: string,
    patch: EventInput & { sequence: number; updated_at: string },
  ): Promise<EventFull>;
  deleteEvent(id: string): Promise<void>;

  /** true, wenn neu angemeldet; false, wenn schon angemeldet. */
  addSignup(eventId: string, memberId: string): Promise<boolean>;
  removeSignup(eventId: string, memberId: string): Promise<void>;

  upsertPushSubscription(sub: PushSubscriptionRow): Promise<void>;
  /** Mit memberId nur das eigene Abo, ohne (z.B. bei 404/410) jedes. */
  deletePushSubscription(endpoint: string, memberId?: string): Promise<void>;
  listPushSubscriptions(memberIds: string[]): Promise<PushSubscriptionRow[]>;

  /** Treffer im Rate-Limit-Eimer seit `since`. */
  countRateHits(bucket: string, subject: string, since: string): Promise<number>;
  addRateHit(bucket: string, subject: string): Promise<void>;
}

export interface MailAttachment {
  filename: string;
  /** Klartext (UTF-8); der Mailer kodiert selbst Base64. */
  content: string;
  contentType: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: MailAttachment[];
}

export interface Mailer {
  send(msg: MailMessage): Promise<void>;
}

export interface PushResult {
  /** HTTP-Status des Push-Dienstes (201 ok; 404/410 = Abo weg). */
  statusCode: number;
}

export interface PushSender {
  send(sub: PushSubscriptionRow, payload: string): Promise<PushResult>;
}

export interface Config {
  kalenderKey: string;
  /** URL von kalender.html, z.B. https://name.github.io/viktor-board/kalender.html */
  appUrl: string;
  /** Öffentliche URL der Function (für Abmeldelinks). */
  functionUrl: string;
  vapidPublicKey: string | null;
  /** Adresse hinter ORGANIZER im ICS. */
  organizerEmail: string;
}

export interface Logger {
  error(...args: unknown[]): void;
}

export interface Deps {
  store: Store;
  /** null = Mailkanal aus (RESEND_API_KEY/MAIL_FROM fehlt). */
  mailer: Mailer | null;
  /** null = Pushkanal aus (VAPID fehlt). */
  push: PushSender | null;
  config: Config;
  now?: () => Date;
  newToken?: () => string;
  /** EdgeRuntime.waitUntil, falls vorhanden; sonst wird die Benachrichtigung abgewartet. */
  waitUntil?: (p: Promise<unknown>) => void;
  log?: Logger;
}
