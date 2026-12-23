import { createBookingClient, type BookingClient } from "./clients/booking.js";
import { createHubSpotClient, type HubSpotClient } from "./clients/hubspot.js";
import { createLiveMcpClient, type LiveMcpClient } from "./clients/liveMcp.js";
import { createMailer, type Mailer } from "./clients/mailer.js";
import { createTelnyxClient, type TelnyxClient } from "./clients/telnyx.js";
import type { Env } from "./config/env.js";
import type { FetchLike } from "./lib/http.js";
import { logger } from "./lib/logger.js";
import { KeyedQueue, RateLimiter } from "./lib/rateLimit.js";
import { MemoryStore } from "./store/memory.js";
import { SupabaseStore } from "./store/supabase.js";
import type { Store } from "./store/types.js";

export interface Deps {
  env: Env;
  store: Store;
  telnyx: TelnyxClient;
  hubspot: HubSpotClient;
  live: LiveMcpClient;
  booking: BookingClient;
  mailer: Mailer;
  limiter: RateLimiter;
  queue: KeyedQueue;
  now: () => Date;
}

function createStore(env: Env): Store {
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    return new SupabaseStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  }
  logger.warn("Supabase is not configured. Conversations are kept in memory and lost on restart.");
  return new MemoryStore();
}

export function createDeps(env: Env, overrides: Partial<Deps> & { fetch?: FetchLike } = {}): Deps {
  const fetchImpl: FetchLike = overrides.fetch ?? ((input, init) => fetch(input, init));
  const now = overrides.now ?? (() => new Date());
  return {
    env,
    store: overrides.store ?? createStore(env),
    telnyx: overrides.telnyx ?? createTelnyxClient(env, fetchImpl),
    hubspot: overrides.hubspot ?? createHubSpotClient(env, fetchImpl),
    live: overrides.live ?? createLiveMcpClient(env, fetchImpl),
    booking: overrides.booking ?? createBookingClient(env, fetchImpl),
    mailer: overrides.mailer ?? createMailer(env),
    limiter: overrides.limiter ?? new RateLimiter(() => now().getTime()),
    queue: overrides.queue ?? new KeyedQueue(),
    now,
  };
}
