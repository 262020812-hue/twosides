import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(3000),
  
  // Database
  DATABASE_URL: z.string().url().min(1),
  
  // Redis
  REDIS_URL: z.string().url().min(1).default("redis://localhost:6379"),
  REDIS_CLUSTER_NODES: z.string().optional(),
  
  // GeoIP
  GEOIP_PROVIDER: z.enum(["ipinfo", "maxmind", "mock"]).default("mock"),
  GEOIP_API_KEY: z.string().optional(),
  
  // Session
  SESSION_SECRET: z.string().min(32),
  COOKIE_DOMAIN: z.string().optional(),
  COOKIE_SECURE: z.coerce.boolean().default(false),
  
  // CORS
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  
  // Admin
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD_HASH: z.string().optional(),
  
  // Monitoring
  SENTRY_DSN: z.string().optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  
  // Rate limiting
  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60_000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().default(60),
  
  // Matchmaking
  MATCHMAKING_ENABLED: z.coerce.boolean().default(true),
  
  // Feature flags
  ENABLE_CAPTCHA: z.coerce.boolean().default(false),
  CAPTCHA_SECRET: z.string().optional(),
  
  // Cleanup
  CLEANUP_INTERVAL_MS: z.coerce.number().default(60_000),
  
  // Server ID for distributed systems
  SERVER_ID: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (cachedEnv) return cachedEnv;
  
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    console.error("❌ Invalid environment configuration:");
    console.error(result.error.flatten().fieldErrors);
    throw new Error("Invalid environment configuration");
  }
  
  cachedEnv = result.data;
  return cachedEnv;
}

export const env = getEnv();
