import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

/** Constant-time string comparison (hashing first makes both sides the same length). */
export const safeEqual = (a: string, b: string) =>
  timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

/**
 * Groups addresses one visitor controls: IPv4 as-is (incl. IPv4-mapped IPv6), IPv6 by its /64,
 * because one home connection usually gets a whole /64 and could rotate addresses to dodge per-IP caps.
 */
export function ipBucket(ip: string | undefined): string {
  if (!ip) return "unknown";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("%")[0].split("::");
  const h = head ? head.split(":") : [], t = tail ? tail.split(":") : [];
  const full = ip.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return full.slice(0, 4).map((x) => (parseInt(x, 16) || 0).toString(16)).join(":") + "::/64";
}

// ponytail: per-process salt; after a restart old sessions' ipKeys stop matching, so the per-IP cap undercounts until they leave.
const ipSalt = randomBytes(16).toString("hex");
export const ipKeyOf = (ip: string | undefined) => sha256(ipSalt + ipBucket(ip)).slice(0, 16);
