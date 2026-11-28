// Web-Push über npm:web-push (VAPID).

import webpush from "npm:web-push@3.6.7";
import type { PushResult, PushSender, PushSubscriptionRow } from "./types.ts";

export class WebPushSender implements PushSender {
  constructor(subject: string, publicKey: string, privateKey: string) {
    webpush.setVapidDetails(subject, publicKey, privateKey);
  }

  async send(sub: PushSubscriptionRow, payload: string): Promise<PushResult> {
    try {
      const res = await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
        { TTL: 60 * 60 * 24, urgency: "normal" },
      );
      return { statusCode: res.statusCode };
    } catch (e) {
      const statusCode = (e as { statusCode?: number }).statusCode;
      if (statusCode === 404 || statusCode === 410) return { statusCode };
      throw e;
    }
  }
}
