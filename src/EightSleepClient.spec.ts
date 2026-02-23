import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { EightSleepClient } from "./EightSleepClient";

function seedValidToken(client: EightSleepClient): void {
  const mutable = client as unknown as {
    accessToken: string | null;
    tokenExpiry: number;
  };
  mutable.accessToken = "cached-token";
  mutable.tokenExpiry = Date.now() + 5 * 60_000;
}

function mockUserResponse(): Response {
  return new Response(
    JSON.stringify({
      user: {
        userId: "user-1",
        devices: [],
        currentDevice: { id: "device-1", side: "left" },
        email: "user@example.com",
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

test("retries once on 401 by re-authenticating", async () => {
  const client = new EightSleepClient({ email: "user@example.com", password: "pw" });
  seedValidToken(client);

  let loginCalls = 0;
  client.login = async () => {
    loginCalls += 1;
    seedValidToken(client);
  };

  let endpointCalls = 0;
  const fetchMock = mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.includes("/users/me")) {
      throw new Error(`Unexpected URL: ${url}`);
    }

    endpointCalls += 1;
    if (endpointCalls === 1) {
      return new Response("unauthorized", { status: 401 });
    }
    return mockUserResponse();
  });

  try {
    const me = await client.getMe();
    assert.equal(me.userId, "user-1");
    assert.equal(endpointCalls, 2);
    assert.equal(loginCalls, 1);
  } finally {
    fetchMock.mock.restore();
  }
});

test("retries once on 429 after backoff", async () => {
  const client = new EightSleepClient({ email: "user@example.com", password: "pw" });
  seedValidToken(client);

  let loginCalls = 0;
  client.login = async () => {
    loginCalls += 1;
  };

  let endpointCalls = 0;
  const fetchMock = mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.includes("/users/me")) {
      throw new Error(`Unexpected URL: ${url}`);
    }

    endpointCalls += 1;
    if (endpointCalls === 1) {
      return new Response("rate limited", {
        status: 429,
        headers: { "Retry-After": "2" },
      });
    }
    return mockUserResponse();
  });

  try {
    const me = await client.getMe();
    assert.equal(me.userId, "user-1");
    assert.equal(endpointCalls, 2);
    assert.equal(loginCalls, 0);
  } finally {
    fetchMock.mock.restore();
  }
});
