/**
 * GeoIP eligibility (Bangladesh only).
 * Provider is configurable; failure handling depends on environment:
 *  - production: fail CLOSED (deny) — a broken provider must not open the gate.
 *  - development with mock provider: private/loopback ranges are treated as BD so
 *    local Docker development works. NEVER use the mock provider in production.
 */
export interface GeoResult {
  countryCode: string;
  isEligible: boolean;
  provider: string;
  ip: string;
}

function isPrivateOrLoopback(ip: string): boolean {
  return (
    ip === "127.0.0.1" ||
    ip === "::1" ||
    ip.startsWith("192.168.") ||
    ip.startsWith("10.") ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
  );
}

export class GeoIPService {
  private provider: string;
  private apiKey?: string;
  private isProd: boolean;

  constructor(provider?: string, apiKey?: string, isProd?: boolean) {
    this.provider = provider ?? process.env.GEOIP_PROVIDER ?? "mock";
    this.apiKey = apiKey ?? process.env.GEOIP_API_KEY ?? undefined;
    this.isProd = isProd ?? process.env.NODE_ENV === "production";
    if (this.isProd && this.provider === "mock") {
      // Fail loud at boot rather than silently open the platform.
      throw new Error("GEOIP_PROVIDER=mock is not allowed in production. Configure ipinfo or maxmind.");
    }
  }

  async lookup(ip: string): Promise<GeoResult> {
    switch (this.provider) {
      case "ipinfo":
        return this.lookupIpinfo(ip);
      case "maxmind":
        return this.lookupMaxmind(ip);
      default:
        return this.lookupMock(ip);
    }
  }

  private async lookupMock(ip: string): Promise<GeoResult> {
    // Development only (constructor refuses mock in production).
    if (isPrivateOrLoopback(ip)) {
      return { countryCode: "BD", isEligible: true, provider: "mock", ip };
    }
    // Any other IP in dev: assume BD so local testing works; prod is guarded above.
    return { countryCode: "BD", isEligible: true, provider: "mock", ip };
  }

  private async lookupIpinfo(ip: string): Promise<GeoResult> {
    try {
      if (isPrivateOrLoopback(ip)) {
        return { countryCode: this.isProd ? "" : "BD", isEligible: !this.isProd, provider: "ipinfo", ip };
      }
      const res = await fetch(`https://ipinfo.io/${ip}/json?token=${this.apiKey}`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new Error(`ipinfo ${res.status}`);
      const data = (await res.json()) as { country?: string };
      const countryCode = data.country ?? "";
      return { countryCode, isEligible: countryCode === "BD", provider: "ipinfo", ip };
    } catch {
      // Fail closed in production; in dev allow (provider outage shouldn't brick local work)
      return { countryCode: "", isEligible: !this.isProd, provider: "ipinfo", ip };
    }
  }

  private async lookupMaxmind(ip: string): Promise<GeoResult> {
    // MaxMind GeoIP2 web-service integration point.
    // Requires MAXMIND_ACCOUNT_ID / MAXMIND_LICENSE_KEY; uses the same REST shape.
    // Kept dependency-free: HTTPS GET to the MaxMind insights endpoint.
    try {
      const account = process.env.MAXMIND_ACCOUNT_ID ?? "";
      const license = process.env.MAXMIND_LICENSE_KEY ?? this.apiKey ?? "";
      if (!account || !license) throw new Error("MaxMind credentials missing");
      if (isPrivateOrLoopback(ip)) {
        return { countryCode: this.isProd ? "" : "BD", isEligible: !this.isProd, provider: "maxmind", ip };
      }
      const auth = Buffer.from(`${account}:${license}`).toString("base64");
      const res = await fetch(`https://geoip.maxmind.com/geoip/v2.1/country/${encodeURIComponent(ip)}`, {
        headers: { Accept: "application/json", Authorization: `Basic ${auth}` },
      });
      if (!res.ok) throw new Error(`maxmind ${res.status}`);
      const data = (await res.json()) as { country?: { iso_code?: string } };
      const countryCode = data.country?.iso_code ?? "";
      return { countryCode, isEligible: countryCode === "BD", provider: "maxmind", ip };
    } catch {
      return { countryCode: "", isEligible: !this.isProd, provider: "maxmind", ip };
    }
  }
}
