import { BlockList, isIP } from "node:net";

/**
 * IP văn phòng: IP lẻ ("115.78.237.244") hoặc dải CIDR ("115.78.237.0/24", IPv6 cũng được). Dùng BlockList có sẵn của
 * Node (khớp đúng theo bit, không tự viết bộ so khớp). IPv4 dạng IPv6 (::ffff:1.2.3.4) được đổi về IPv4 trước khi so.
 */
export type IpRange = { text: string; family: "ipv4" | "ipv6"; address: string; prefix: number };

export function parseIpRange(raw: string): IpRange | null {
  const text = raw.trim();
  const [addr, bits] = text.split("/") as [string, string | undefined];
  const v = isIP(addr);
  if (!v) return null;
  const max = v === 4 ? 32 : 128;
  const prefix = bits === undefined ? max : Number(bits);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max || (bits !== undefined && !/^\d{1,3}$/.test(bits))) return null;
  return { text, family: v === 4 ? "ipv4" : "ipv6", address: addr, prefix };
}

export function parseIpRanges(items: string[]): { ok: true; ranges: IpRange[] } | { ok: false; bad: string[] } {
  const parsed = items.map((t) => [t, parseIpRange(t)] as const);
  const bad = parsed.filter(([, r]) => !r).map(([t]) => t);
  return bad.length > 0 ? { ok: false, bad } : { ok: true, ranges: parsed.map(([, r]) => r!) };
}

export function normalizeIp(ip: string): string {
  const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  return m ? m[1]! : ip;
}

export function ipInRanges(ip: string | null | undefined, ranges: IpRange[]): boolean {
  if (!ip) return false;
  const addr = normalizeIp(ip.trim());
  const v = isIP(addr);
  if (!v) return false;
  const list = new BlockList();
  for (const r of ranges) list.addSubnet(r.address, r.prefix, r.family);
  return list.check(addr, v === 4 ? "ipv4" : "ipv6");
}
