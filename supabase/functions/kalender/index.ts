// Einstieg der Edge Function `kalender`: verdrahtet Supabase, Resend und web-push
// mit der testbaren Kernlogik aus handler.ts.

import { createClient } from "npm:@supabase/supabase-js@2";
import { createHandler } from "./handler.ts";
import { ResendMailer } from "./resend.ts";
import { SupabaseStore } from "./supabase_store.ts";
import type { Deps, PushSender } from "./types.ts";
import { WebPushSender } from "./webpush.ts";

const env = (name: string) => (Deno.env.get(name) ?? "").trim();

const SUPABASE_URL = env("SUPABASE_URL");
const db = createClient(SUPABASE_URL, env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const MAIL_FROM = env("MAIL_FROM");
const RESEND_API_KEY = env("RESEND_API_KEY");
const mailer = RESEND_API_KEY && MAIL_FROM ? new ResendMailer({ apiKey: RESEND_API_KEY, from: MAIL_FROM }) : null;

const VAPID_PUBLIC_KEY = env("VAPID_PUBLIC_KEY");
const VAPID_PRIVATE_KEY = env("VAPID_PRIVATE_KEY");
const VAPID_SUBJECT = env("VAPID_SUBJECT");
let push: PushSender | null = null;
if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && VAPID_SUBJECT) {
  try {
    push = new WebPushSender(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  } catch (e) {
    console.error("VAPID-Konfiguration ungültig, Push ist aus:", e);
  }
}

// noreply@<Domain aus MAIL_FROM> als ORGANIZER im ICS (nie eine Mitgliedsadresse).
const fromDomain = /@([^>\s]+)>?\s*$/.exec(MAIL_FROM)?.[1];
const organizerEmail = fromDomain ? `noreply@${fromDomain}` : "noreply@kalender.invalid";

// deno-lint-ignore no-explicit-any
const edge = (globalThis as any).EdgeRuntime as { waitUntil?: (p: Promise<unknown>) => void } | undefined;

const deps: Deps = {
  store: new SupabaseStore(db),
  mailer,
  push: VAPID_PUBLIC_KEY ? push : null,
  config: {
    kalenderKey: env("KALENDER_KEY"),
    appUrl: env("APP_URL"),
    functionUrl: `${SUPABASE_URL.replace(/\/+$/, "")}/functions/v1/kalender`,
    vapidPublicKey: push ? VAPID_PUBLIC_KEY : null,
    organizerEmail,
  },
  waitUntil: typeof edge?.waitUntil === "function" ? (p) => edge.waitUntil!(p) : undefined,
};

Deno.serve(createHandler(deps));
