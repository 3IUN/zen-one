export interface NotifyTargets {
  signal: { phone: string; apikey: string };
  whatsapp: { phone: string; apikey: string };
  webhook: { url: string };
}

export type NotifyLog = (line: string) => void;

/**
 * Benachrichtigungen — nicht blockierend: send() reiht ein, die Zustellung
 * läuft seriell im Hintergrund (seriell mit Queue).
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

  /**
   * Zustellung mit Wiederholung: CallMeBot/Netzwerk kann langsam sein (Timeout).
   * 3 Versuche, 15 s Timeout je Versuch, Pausen 5 s / 10 s.
   */
  private async withRetry(label: string, fn: () => Promise<Response>): Promise<void> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fn();
        if (res.ok) return;
        // Bei 4xx (außer 429) bringt Wiederholen nichts
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          this.log(`Notify ${label}: HTTP ${res.status}`);
          return;
        }
        this.log(`Notify ${label}: HTTP ${res.status} (Versuch ${attempt}/3)`);
      } catch (e) {
        this.log(`Notify ${label}: ${e instanceof Error ? e.message : String(e)} (Versuch ${attempt}/3)`);
      }
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 5000));
    }
    this.log(`Notify ${label}: Zustellung endgültig fehlgeschlagen`);
  }

  private async get(url: string, label: string): Promise<void> {
    await this.withRetry(label, () => this.fetchImpl(url, { signal: AbortSignal.timeout(15000) }));
  }

  private async post(url: string, text: string): Promise<void> {
    await this.withRetry("Webhook", () =>
      this.fetchImpl(url, {
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      }),
    );
  }
}
