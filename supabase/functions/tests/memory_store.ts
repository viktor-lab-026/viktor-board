// In-Memory-Attrappen für Store, Mailer und Push (nur für Tests).

import type {
  EventFull,
  EventInput,
  EventRow,
  Mailer,
  MailMessage,
  Member,
  MemberPatch,
  PushResult,
  PushSender,
  PushSubscriptionRow,
  Store,
} from "../kalender/types.ts";

export class MemoryStore implements Store {
  members: Member[] = [];
  events: EventRow[] = [];
  signups: { event_id: string; member_id: string; created_at: string }[] = [];
  subs: PushSubscriptionRow[] = [];
  hits: { bucket: string; subject: string; created_at: string }[] = [];
  clock: () => Date = () => new Date();
  private seq = 0;

  private id(): string {
    return crypto.randomUUID();
  }
  private ts(): string {
    // streng monoton, damit Sortierungen stabil sind
    return new Date(this.clock().getTime() + this.seq++).toISOString();
  }

  getMemberByToken(token: string) {
    return Promise.resolve(structuredClone(this.members.find((m) => m.token === token) ?? null));
  }
  getMemberByUnsubToken(unsubToken: string) {
    return Promise.resolve(structuredClone(this.members.find((m) => m.unsub_token === unsubToken) ?? null));
  }
  getMemberByEmail(email: string) {
    const e = email.toLowerCase();
    return Promise.resolve(structuredClone(this.members.find((m) => m.email.toLowerCase() === e) ?? null));
  }
  createMember(input: { name: string; email: string; token: string }) {
    if (this.members.some((m) => m.email.toLowerCase() === input.email.toLowerCase())) return Promise.resolve(null);
    const m: Member = {
      id: this.id(),
      unsub_token: this.id(),
      notify_email: true,
      notify_push: true,
      created_at: this.ts(),
      ...input,
    };
    this.members.push(m);
    return Promise.resolve(structuredClone(m));
  }
  updateMember(id: string, patch: MemberPatch) {
    const m = this.members.find((x) => x.id === id);
    if (!m) throw new Error("not found");
    Object.assign(m, patch);
    return Promise.resolve(structuredClone(m));
  }
  listMembers() {
    return Promise.resolve(structuredClone(this.members));
  }

  private full(e: EventRow): EventFull {
    const creator = this.members.find((m) => m.id === e.created_by)!;
    const attendees = this.signups
      .filter((s) => s.event_id === e.id)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((s) => this.members.find((m) => m.id === s.member_id)!)
      .map((m) => ({ id: m.id, name: m.name }));
    return structuredClone({ ...e, creator: { id: creator.id, name: creator.name }, attendees });
  }

  listEvents(from: string | null) {
    const list = this.events
      .filter((e) => !from || new Date(e.ends_at) > new Date(from))
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      .map((e) => this.full(e));
    return Promise.resolve(list);
  }
  getEvent(id: string) {
    const e = this.events.find((x) => x.id === id);
    return Promise.resolve(e ? this.full(e) : null);
  }
  createEvent(input: EventInput & { created_by: string }) {
    const t = this.ts();
    const e: EventRow = { id: this.id(), sequence: 0, created_at: t, updated_at: t, ...input };
    this.events.push(e);
    return Promise.resolve(this.full(e));
  }
  updateEvent(id: string, patch: EventInput & { sequence: number; updated_at: string }) {
    const e = this.events.find((x) => x.id === id)!;
    Object.assign(e, patch);
    return Promise.resolve(this.full(e));
  }
  deleteEvent(id: string) {
    this.events = this.events.filter((e) => e.id !== id);
    this.signups = this.signups.filter((s) => s.event_id !== id);
    return Promise.resolve();
  }
  addSignup(eventId: string, memberId: string) {
    if (this.signups.some((s) => s.event_id === eventId && s.member_id === memberId)) return Promise.resolve(false);
    this.signups.push({ event_id: eventId, member_id: memberId, created_at: this.ts() });
    return Promise.resolve(true);
  }
  removeSignup(eventId: string, memberId: string) {
    this.signups = this.signups.filter((s) => !(s.event_id === eventId && s.member_id === memberId));
    return Promise.resolve();
  }
  upsertPushSubscription(sub: PushSubscriptionRow) {
    this.subs = this.subs.filter((s) => s.endpoint !== sub.endpoint);
    this.subs.push({ ...sub });
    return Promise.resolve();
  }
  deletePushSubscription(endpoint: string, memberId?: string) {
    this.subs = this.subs.filter((s) => !(s.endpoint === endpoint && (!memberId || s.member_id === memberId)));
    return Promise.resolve();
  }
  listPushSubscriptions(memberIds: string[]) {
    return Promise.resolve(structuredClone(this.subs.filter((s) => memberIds.includes(s.member_id))));
  }
  countRateHits(bucket: string, subject: string, since: string) {
    return Promise.resolve(
      this.hits.filter((h) => h.bucket === bucket && h.subject === subject && h.created_at >= since).length,
    );
  }
  addRateHit(bucket: string, subject: string) {
    this.hits.push({ bucket, subject, created_at: this.clock().toISOString() });
    return Promise.resolve();
  }
}

export class MemoryMailer implements Mailer {
  sent: MailMessage[] = [];
  failFor = new Set<string>();
  send(msg: MailMessage) {
    if (this.failFor.has(msg.to)) return Promise.reject(new Error("Resend kaputt"));
    this.sent.push(msg);
    return Promise.resolve();
  }
}

export class MemoryPush implements PushSender {
  sent: { endpoint: string; payload: string }[] = [];
  /** endpoint -> Statuscode, den der Push-Dienst liefern soll */
  status = new Map<string, number>();
  send(sub: PushSubscriptionRow, payload: string): Promise<PushResult> {
    const statusCode = this.status.get(sub.endpoint) ?? 201;
    if (statusCode < 400) this.sent.push({ endpoint: sub.endpoint, payload });
    return Promise.resolve({ statusCode });
  }
}
