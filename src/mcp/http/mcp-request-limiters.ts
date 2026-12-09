/**
 * Hai lớp chặn cho /mcp (mở ra internet, không giới hạn IP):
 * - IP gửi token sai nhiều lần liền thì tạm chặn IP đó (dò token).
 * - Mỗi token có trần số lần gọi mỗi phút (token lộ / AI chạy vòng lặp không làm nghẽn container).
 * Giữ trong bộ nhớ: khởi động lại container là xóa, đủ cho mục đích chặn dò.
 */
export class IpFailureLimiter {
  private readonly byIp = new Map<string, { fails: number; firstAt: number; blockedUntil: number }>();
  constructor(private readonly o: { maxFailures: number; windowMs: number; blockMs: number }) {}

  /** Còn bị chặn bao nhiêu ms (0 = không chặn) */
  blockedMs(ip: string, now: number): number {
    const e = this.byIp.get(ip);
    return e && e.blockedUntil > now ? e.blockedUntil - now : 0;
  }

  recordFailure(ip: string, now: number): void {
    const e = this.byIp.get(ip);
    const fresh = !e || now - e.firstAt > this.o.windowMs;
    const next = fresh ? { fails: 1, firstAt: now, blockedUntil: 0 } : { ...e, fails: e.fails + 1 };
    if (next.fails >= this.o.maxFailures) next.blockedUntil = now + this.o.blockMs;
    this.byIp.set(ip, next);
    if (this.byIp.size > 10_000) this.byIp.clear(); // dò từ quá nhiều IP: thà xóa còn hơn ăn hết bộ nhớ
  }

  recordSuccess(ip: string): void {
    this.byIp.delete(ip);
  }
}

export class PerKeyRateLimiter {
  private readonly hits = new Map<number, number[]>();
  constructor(private readonly o: { limit: number; windowMs: number }) {}

  /** true = cho qua (và đếm lần này); false = vượt trần */
  allow(key: number, now: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.o.windowMs);
    if (recent.length >= this.o.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}
