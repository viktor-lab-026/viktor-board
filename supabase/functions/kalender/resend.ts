// Mailversand über die Resend-HTTP-API (nur fetch, keine npm-Abhängigkeit).

import type { Mailer, MailMessage } from "./types.ts";

export function base64Utf8(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export interface ResendOptions {
  apiKey: string;
  from: string;
  fetch?: typeof fetch;
  /** Mindestabstand zwischen zwei Mails (Resend erlaubt standardmäßig 2/s). */
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class ResendMailer implements Mailer {
  private last = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private fetchFn: typeof fetch;
  private sleep: (ms: number) => Promise<void>;

  constructor(private opts: ResendOptions) {
    this.fetchFn = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Mails werden nacheinander verschickt (Ratenbegrenzung von Resend). */
  send(msg: MailMessage): Promise<void> {
    const run = this.queue.then(() => this.sendNow(msg));
    this.queue = run.catch(() => {});
    return run;
  }

  private async sendNow(msg: MailMessage): Promise<void> {
    const body = JSON.stringify({
      from: this.opts.from,
      to: [msg.to],
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
      attachments: msg.attachments?.map((a) => ({
        filename: a.filename,
        content: base64Utf8(a.content),
        content_type: a.contentType,
      })),
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      const wait = this.last + (this.opts.minIntervalMs ?? 600) - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.last = Date.now();
      const res = await this.fetchFn("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${this.opts.apiKey}`,
          "Content-Type": "application/json",
        },
        body,
      });
      if (res.ok) {
        await res.body?.cancel();
        return;
      }
      const text = (await res.text()).slice(0, 300);
      if (res.status === 429 && attempt < 2) {
        const retry = Number(res.headers.get("retry-after"));
        await this.sleep(Number.isFinite(retry) && retry > 0 ? Math.min(retry, 10) * 1000 : 1000);
        continue;
      }
      throw new Error(`Resend ${res.status}: ${text}`);
    }
  }
}
