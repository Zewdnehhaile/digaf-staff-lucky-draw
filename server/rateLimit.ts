import type { Request, Response, NextFunction } from "express";
import { getClientIp } from "./config";

const buckets = new Map<string, number[]>();

export function checkRateLimit(key: string, maxHits: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - windowMs;
  const timestamps = (buckets.get(key) || []).filter((ts) => ts > cutoff);
  if (timestamps.length >= maxHits) {
    const oldest = timestamps[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    buckets.set(key, timestamps);
    return { allowed: false, retryAfterSec };
  }
  timestamps.push(now);
  buckets.set(key, timestamps);
  return { allowed: true, retryAfterSec: 0 };
}

export function rateLimitMiddleware(scope: string, maxHits: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req.headers, req.socket.remoteAddress);
    const result = checkRateLimit(`${scope}:${ip}`, maxHits, windowMs);
    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSec));
      return res.status(429).json({
        error: `Too many requests. Please wait ${result.retryAfterSec} seconds and try again.`,
      });
    }
    next();
  };
}
