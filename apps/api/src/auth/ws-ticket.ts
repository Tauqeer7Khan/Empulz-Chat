import type { Redis } from "ioredis";

export interface WsTicketPayload {
  userId: string;
  sessionId: string;
}

export type ValkeyTicketClient = Pick<Redis, "set" | "getdel">;

/**
 * Creates a single-use 256-bit opaque WebSocket ticket in Valkey with 30s TTL.
 */
export async function createWsTicket(
  valkey: ValkeyTicketClient,
  payload: WsTicketPayload,
  ticketGenerator?: () => string,
): Promise<string> {
  const crypto = await import("node:crypto");
  const ticket = ticketGenerator ? ticketGenerator() : crypto.randomBytes(32).toString("hex");
  const key = `ws:ticket:${ticket}`;
  await valkey.set(key, JSON.stringify(payload), "EX", 30);
  return ticket;
}

/**
 * Consumes a WebSocket ticket atomically via Valkey GETDEL. Replay is impossible.
 */
export async function consumeWsTicket(
  valkey: ValkeyTicketClient,
  ticket: string,
): Promise<WsTicketPayload | null> {
  const key = `ws:ticket:${ticket}`;
  const data = await valkey.getdel(key);
  if (!data) return null;
  try {
    return JSON.parse(data) as WsTicketPayload;
  } catch {
    return null;
  }
}
