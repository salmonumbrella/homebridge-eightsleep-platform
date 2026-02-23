import {
  AmbientMetrics,
  Device,
  EightSleepClientJSON,
  HotFlashStatus,
  Level,
  Routine,
  RoutinesResponse,
  TemperatureStatus,
  TokenResponse,
  UserProfile,
} from "./types";

const AUTH_URL = "https://auth-api.8slp.net/v1/tokens";
const API_BASE = "https://client-api.8slp.net/v1";
const APP_API_BASE = "https://app-api.8slp.net";
const CLIENT_ID = "0894c7f33bb94800a03f1f4df13a4f38";
const CLIENT_SECRET = "f0954a3ed5763ba3d06834c73731a32f15f168f47d4f164751275def86db0c76";

export class EightSleepClient {
  private email: string;
  private password: string;
  private accessToken: string | null = null;
  private tokenExpiry: number = 0;
  private loginPromise: Promise<void> | null = null;

  constructor(opts: { email: string; password: string } | EightSleepClientJSON) {
    this.email = opts.email;
    this.password = opts.password;
    if ("accessToken" in opts && opts.accessToken) {
      this.accessToken = opts.accessToken;
      this.tokenExpiry = opts.tokenExpiry ?? 0;
    }
  }

  toJSON(): EightSleepClientJSON {
    return {
      email: this.email,
      password: this.password,
      accessToken: this.accessToken ?? undefined,
      tokenExpiry: this.tokenExpiry || undefined,
    };
  }

  async login(): Promise<void> {
    const body = new URLSearchParams({
      grant_type: "password",
      username: this.email,
      password: this.password,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    });

    const res = await fetch(AUTH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Eight Sleep auth failed (${res.status}): ${text}`);
    }

    const data: TokenResponse = await res.json();
    this.accessToken = data.access_token;
    this.tokenExpiry = Date.now() + data.expires_in * 1000;
  }

  private async ensureToken(): Promise<void> {
    if (!this.accessToken || Date.now() >= this.tokenExpiry - 60_000) {
      if (!this.loginPromise) {
        this.loginPromise = this.login().finally(() => {
          this.loginPromise = null;
        });
      }
      await this.loginPromise;
    }
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    opts?: { baseUrl?: string; retry?: boolean },
  ): Promise<T> {
    const retry = opts?.retry ?? true;
    await this.ensureToken();

    const url = `${opts?.baseUrl ?? API_BASE}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.accessToken}`,
      "Content-Type": "application/json",
    };

    const res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    // 401: token expired, re-auth and retry once
    if (res.status === 401 && retry) {
      this.accessToken = null;
      return this.request<T>(method, path, body, { baseUrl: opts?.baseUrl, retry: false });
    }

    // 429: rate limited, respect Retry-After header or default 2s
    if (res.status === 429 && retry) {
      const retryAfter = parseInt(res.headers.get("Retry-After") ?? "2", 10);
      const delay = Math.min(Math.max(retryAfter, 1), 60) * 1000;
      await new Promise((resolve) => setTimeout(resolve, delay));
      return this.request<T>(method, path, body, { baseUrl: opts?.baseUrl, retry: false });
    }

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Eight Sleep API error (${res.status} ${method} ${path}): ${text}`);
    }

    const text = await res.text();
    if (!text) return {} as T;
    return JSON.parse(text) as T;
  }

  // --- User endpoints ---

  async getMe(): Promise<UserProfile> {
    const res = await this.request<{ user: UserProfile }>("GET", "/users/me");
    return res.user;
  }

  // --- Device endpoints ---

  async getDevice(deviceId: string): Promise<Device> {
    const res = await this.request<{ result: Device }>(
      "GET",
      `/devices/${deviceId}?filter=deviceId,leftUserId,rightUserId,modelString,firmwareVersion,sensorInfo`,
    );
    // Ensure deviceId is always present (filter may omit it)
    return { ...res.result, deviceId };
  }

  async getDeviceHeatingLevels(deviceId: string): Promise<{ left: number; right: number }> {
    const res = await this.request<{
      result: { leftHeatingLevel: number; rightHeatingLevel: number };
    }>("GET", `/devices/${deviceId}?filter=leftHeatingLevel,rightHeatingLevel`);
    return {
      left: res.result.leftHeatingLevel,
      right: res.result.rightHeatingLevel,
    };
  }

  // --- Temperature endpoints (per-user, not per-device) ---

  async getTemperatureStatus(userId: string): Promise<TemperatureStatus> {
    return this.request<TemperatureStatus>("GET", `/users/${userId}/temperature`);
  }

  async turnOn(userId: string): Promise<void> {
    await this.request<void>("PUT", `/users/${userId}/temperature`, {
      currentState: { type: "smart" },
    });
  }

  async turnOff(userId: string): Promise<void> {
    await this.request<void>("PUT", `/users/${userId}/temperature`, {
      currentState: { type: "off" },
    });
  }

  async setLevel(userId: string, level: Level): Promise<void> {
    await this.request<void>("PUT", `/users/${userId}/temperature`, {
      currentLevel: level,
    });
  }

  // --- Ambient temperature endpoints ---

  async getAmbientTemperature(deviceId: string): Promise<number | null> {
    const hourAgo = new Date();
    hourAgo.setHours(hourAgo.getHours() - 1);
    const metrics = await this.request<AmbientMetrics>(
      "GET",
      `/v1/devices/${deviceId}/metrics/ambient?granularity=minute&from=${hourAgo.toISOString()}&scope=roomTemperature`,
      undefined,
      { baseUrl: APP_API_BASE },
    );
    const timeseries = metrics.metrics?.roomTemperature?.timeseries;
    if (timeseries?.length) {
      return timeseries[timeseries.length - 1].value ?? null;
    }
    return null;
  }

  // --- Hot flash mode endpoints ---

  async getHotFlashStatus(userId: string): Promise<HotFlashStatus> {
    return this.request<HotFlashStatus>("GET", `/users/${userId}/temperature/hot-flash-mode`);
  }

  async activateHotFlash(userId: string): Promise<void> {
    await this.request<void>("POST", `/users/${userId}/temperature/hot-flash-mode/activate`);
  }

  async deactivateHotFlash(userId: string): Promise<void> {
    await this.request<void>("POST", `/users/${userId}/temperature/hot-flash-mode/deactivate`);
  }

  // --- Routine/Alarm endpoints (uses app-api.8slp.net) ---

  async getRoutines(userId: string): Promise<RoutinesResponse> {
    return this.request<RoutinesResponse>("GET", `/v2/users/${userId}/routines`, undefined, {
      baseUrl: APP_API_BASE,
    });
  }

  async updateRoutine(userId: string, routineId: string, routine: Routine): Promise<void> {
    await this.request<void>("PUT", `/v2/users/${userId}/routines/${routineId}`, routine, {
      baseUrl: APP_API_BASE,
    });
  }
}
