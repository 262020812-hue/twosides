import type { Gender } from "./types";

export const GENDERS: { label: string; value: Gender }[] = [
  { label: "Male", value: "MALE" },
  { label: "Female", value: "FEMALE" },
];

export const OPPOSITE_GENDER: Record<Gender, Gender> = {
  MALE: "FEMALE",
  FEMALE: "MALE",
};

export const MATCHMAKING = {
  HEARTBEAT_INTERVAL_MS: 30_000,
  QUEUE_EXPIRY_SECONDS: 300,
  RECENT_MATCH_EXCLUSION_SECONDS: 60,
  STALE_ENTRY_THRESHOLD_SECONDS: 900,
  MATCH_CLEANUP_BATCH_SIZE: 100,
};

export const CHAT = {
  MAX_MESSAGE_LENGTH: 1000,
  MESSAGE_RATE_LIMIT_PER_MINUTE: 30,
  TYPING_DEBOUNCE_MS: 1000,
};

export const SAFETY = {
  MAX_REPORTS_PER_USER_PER_HOUR: 5,
  MAX_BLOCKS_PER_USER: 50,
  TEMPORARY_BAN_DURATION_HOURS: 24,
  RATE_LIMIT_WINDOW_SECONDS: 60,
  RATE_LIMIT_MAX_REQUESTS: 60,
};

export const REDIS_KEYS = {
  queue: (gender: Gender) => `twosides:queue:${gender}`,
  userQueueEntry: (userId: string) => `twosides:user:${userId}:queueEntry`,
  userConversation: (userId: string) => `twosides:user:${userId}:conversation`,
  conversationParticipants: (conversationId: string) =>
    `twosides:conversation:${conversationId}:participants`,
  recentMatchExclusion: (userId: string, partnerId: string) =>
    `twosides:exclusion:${userId}:${partnerId}`,
  rateLimit: (userId: string) => `twosides:ratelimit:${userId}`,
  messageRateLimit: (userId: string) => `twosides:ratelimit:msg:${userId}`,
  serverHeartbeat: (serverId: string) => `twosides:server:${serverId}:heartbeat`,
  bannedUser: (userId: string) => `twosides:ban:${userId}`,
  blockedUsers: (userId: string) => `twosides:block:${userId}`,
  session: (userId: string) => `twosides:session:${userId}`,
} as const;

export const GEO = {
  SUPPORTED_COUNTRY_CODES: ["BD"] as const,
  DEFAULT_COUNTRY_CODE: "BD",
};

export const LIMITS = {
  MAX_MESSAGE_LENGTH: 1000,
  MIN_MESSAGE_LENGTH: 1,
  MAX_DESCRIPTION_LENGTH: 1000,
};

export const SESSION = {
  COOKIE_NAME: "twosides_session",
  MAX_AGE_SECONDS: 24 * 60 * 60,
  HTTP_ONLY: true,
  SAME_SITE: "lax" as const,
};

export const API_ROUTES = {
  HEALTH: "/health",
  READY: "/ready",
  AUTH_CREATE_SESSION: "/api/auth/session",
  AUTH_SESSION: "/api/auth/session/:id",
  MATCH_QUEUE_STATS: "/api/matchmaking/stats",
  REPORTS: "/api/reports",
  BLOCKS: "/api/blocks",
  BANS: "/api/bans",
  CONVERSATIONS: "/api/conversations",
  ADMIN_STATS: "/api/admin/stats",
  ADMIN_REPORTS: "/api/admin/reports",
  ADMIN_BANS: "/api/admin/bans",
} as const;
