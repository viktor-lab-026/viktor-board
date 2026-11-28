// Store-Implementierung mit supabase-js und Service-Role-Key (umgeht RLS).

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import type { EventFull, EventInput, Member, MemberPatch, PersonRef, PushSubscriptionRow, Store } from "./types.ts";

const MEMBER_COLS = "id,name,email,token,unsub_token,notify_email,notify_push,created_at";
const EVENT_SELECT =
  "id,title,description,location,starts_at,ends_at,all_day,created_by,sequence,created_at,updated_at," +
  "creator:members!events_created_by_fkey(id,name)," +
  "signups(created_at,member:members!signups_member_id_fkey(id,name))";

interface EventJoinRow {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  created_by: string;
  sequence: number;
  created_at: string;
  updated_at: string;
  creator: PersonRef | PersonRef[] | null;
  signups: { created_at: string; member: PersonRef | PersonRef[] | null }[] | null;
}

const one = <T>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v);

function mapEvent(r: EventJoinRow): EventFull {
  const creator = one(r.creator) ?? { id: r.created_by, name: "?" };
  const attendees = (r.signups ?? [])
    .slice()
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((s) => one(s.member))
    .filter((m): m is PersonRef => !!m)
    .map((m) => ({ id: m.id, name: m.name }));
  return {
    id: r.id,
    title: r.title,
    description: r.description ?? "",
    location: r.location ?? "",
    starts_at: r.starts_at,
    ends_at: r.ends_at,
    all_day: r.all_day,
    created_by: r.created_by,
    sequence: r.sequence,
    created_at: r.created_at,
    updated_at: r.updated_at,
    creator: { id: creator.id, name: creator.name },
    attendees,
  };
}

function check<T>(res: { data: T; error: { message: string; code?: string } | null }): T {
  if (res.error) throw new Error(`DB: ${res.error.code ?? ""} ${res.error.message}`);
  return res.data;
}

export class SupabaseStore implements Store {
  constructor(private db: SupabaseClient) {}

  async getMemberByToken(token: string): Promise<Member | null> {
    return check(await this.db.from("members").select(MEMBER_COLS).eq("token", token).maybeSingle()) as Member | null;
  }

  async getMemberByUnsubToken(unsubToken: string): Promise<Member | null> {
    return check(
      await this.db.from("members").select(MEMBER_COLS).eq("unsub_token", unsubToken).maybeSingle(),
    ) as Member | null;
  }

  async getMemberByEmail(email: string): Promise<Member | null> {
    return check(await this.db.from("members").select(MEMBER_COLS).eq("email", email).maybeSingle()) as Member | null;
  }

  async createMember(input: { name: string; email: string; token: string }): Promise<Member | null> {
    const res = await this.db.from("members").insert(input).select(MEMBER_COLS).single();
    if (res.error?.code === "23505") return null; // unique_violation: E-Mail existiert
    return check(res) as Member;
  }

  async updateMember(id: string, patch: MemberPatch): Promise<Member> {
    return check(await this.db.from("members").update(patch).eq("id", id).select(MEMBER_COLS).single()) as Member;
  }

  async listMembers(): Promise<Member[]> {
    return check(await this.db.from("members").select(MEMBER_COLS).limit(5000)) as Member[];
  }

  async listEvents(from: string | null): Promise<EventFull[]> {
    let q = this.db.from("events").select(EVENT_SELECT);
    if (from) q = q.gt("ends_at", from);
    const rows = check(await q.order("starts_at", { ascending: true }).limit(2000)) as unknown as EventJoinRow[];
    return rows.map(mapEvent);
  }

  async getEvent(id: string): Promise<EventFull | null> {
    const row = check(await this.db.from("events").select(EVENT_SELECT).eq("id", id).maybeSingle()) as unknown as
      | EventJoinRow
      | null;
    return row ? mapEvent(row) : null;
  }

  async createEvent(input: EventInput & { created_by: string }): Promise<EventFull> {
    const row = check(
      await this.db.from("events").insert(input).select(EVENT_SELECT).single(),
    ) as unknown as EventJoinRow;
    return mapEvent(row);
  }

  async updateEvent(id: string, patch: EventInput & { sequence: number; updated_at: string }): Promise<EventFull> {
    const row = check(
      await this.db.from("events").update(patch).eq("id", id).select(EVENT_SELECT).single(),
    ) as unknown as EventJoinRow;
    return mapEvent(row);
  }

  async deleteEvent(id: string): Promise<void> {
    check(await this.db.from("events").delete().eq("id", id));
  }

  async addSignup(eventId: string, memberId: string): Promise<boolean> {
    const rows = check(
      await this.db.from("signups")
        .upsert({ event_id: eventId, member_id: memberId }, {
          onConflict: "event_id,member_id",
          ignoreDuplicates: true,
        })
        .select("event_id"),
    ) as unknown[] | null;
    return (rows?.length ?? 0) > 0;
  }

  async removeSignup(eventId: string, memberId: string): Promise<void> {
    check(await this.db.from("signups").delete().eq("event_id", eventId).eq("member_id", memberId));
  }

  async upsertPushSubscription(sub: PushSubscriptionRow): Promise<void> {
    check(await this.db.from("push_subscriptions").upsert(sub, { onConflict: "endpoint" }));
  }

  async deletePushSubscription(endpoint: string, memberId?: string): Promise<void> {
    let q = this.db.from("push_subscriptions").delete().eq("endpoint", endpoint);
    if (memberId) q = q.eq("member_id", memberId);
    check(await q);
  }

  async listPushSubscriptions(memberIds: string[]): Promise<PushSubscriptionRow[]> {
    if (memberIds.length === 0) return [];
    return check(
      await this.db.from("push_subscriptions").select("endpoint,member_id,p256dh,auth").in("member_id", memberIds),
    ) as PushSubscriptionRow[];
  }

  async countRateHits(bucket: string, subject: string, since: string): Promise<number> {
    const res = await this.db.from("rate_hits").select("id", { count: "exact", head: true })
      .eq("bucket", bucket).eq("subject", subject).gte("created_at", since);
    check(res);
    return res.count ?? 0;
  }

  async addRateHit(bucket: string, subject: string): Promise<void> {
    check(await this.db.from("rate_hits").insert({ bucket, subject }));
    // Gelegentlich aufräumen: Einträge älter als ein Tag braucht niemand mehr.
    if (Math.random() < 0.05) {
      const old = new Date(Date.now() - 86400_000).toISOString();
      await this.db.from("rate_hits").delete().lt("created_at", old);
    }
  }
}
