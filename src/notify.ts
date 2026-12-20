export interface NotifyTargets {
  signal: { phone: string; apikey: string };
  whatsapp: { phone: string; apikey: string };
  webhook: { url: string };
}

export type NotifyLog = (line: string) => void;

/**
 * Benachrichtigungen — nicht blockierend: send() reiht ein, die Zustellung
 * läuft seriell im Hintergrund (wie beim Surfer-Controller mit Queue).
 * Kanäle: Signal & WhatsApp über CallMeBot (GET), Webhook (POST {message}).
 */
export class Notifier {
  private queue: string[] = [];
  private busy = false;
  private cfg: NotifyTargets;
  private log: NotifyLog;
  private fetchImpl: typeof fetch;

  constructor(cfg: NotifyTargets, log: NotifyLog, fetchImpl: typeof fetch = fetch) {
    this.cfg = cfg;
    this.log = log;
    this.fetchImpl = fetchImpl;
  }

  setConfig(cfg: NotifyTargets): void {
    this.cfg = cfg;
  }

  configured(): boolean {
    const c = this.cfg;
    return Boolean(
      (c.signal.phone && c.signal.apikey) || (c.whatsapp.phone && c.whatsapp.apikey) || c.webhook.url,
    );
  }

  /** Reiht eine Nachricht ein (nicht awaiten nötig). */
  send(text: string): void {
    if (!this.configured()) return;
    this.queue.push(text);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length) {
        const text = this.queue.shift() as string;
        await this.deliver(text);
      }
    } finally {
      this.busy = false;
    }
  }

  private async deliver(text: string): Promise<void> {
    const c = this.cfg;
    const enc = encodeURIComponent;
    const jobs: Array<Promise<void>> = [];
    if (c.signal.phone && c.signal.apikey) {
      const url = `https://api.callmebot.com/signal/send.php?phone=${enc(c.signal.phone)}&apikey=${enc(c.signal.apikey)}&text=${enc(text)}`;
      jobs.push(this.get(url, "Signal"));
    }
    if (c.whatsapp.phone && c.whatsapp.apikey) {
      const url = `https://api.callmebot.com/whatsapp.php?phone=${enc(c.whatsapp.phone)}&text=${enc(text)}&apikey=${enc(c.whatsapp.apikey)}`;
      jobs.push(this.get(url, "WhatsApp"));
    }
    if (c.webhook.url) jobs.push(this.post(c.webhook.url, text));
    await Promise.allSettled(jobs);
  }

  private async get(url: string, label: string): Promise<void> {
    try {
      const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) this.log(`Notify ${label}: HTTP ${res.status}`);
    } catch (e) {
      this.log(`Notify ${label}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async post(url: string, text: string): Promise<void> {
    try {
      const res = await this.fetchImpl(url, {
        method: "POST",
        signal: AbortSignal.timeout(8000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      if (!res.ok) this.log(`Notify Webhook: HTTP ${res.status}`);
    } catch (e) {
      this.log(`Notify Webhook: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
