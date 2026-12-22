// Regression tests for API key auth: the /api/* gate fails closed, so without
// a configured AUTH_KEY/APIKEYSECRET every request to it is rejected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual } from "../../src/storage.js";
import worker from "../../src/_worker.js";
import { createMockEnv, authedRequest } from "./mockStorage.js";

test("timingSafeEqual: correctness for equal, unequal, different-length, and empty/undefined inputs", async () => {
  assert.equal(await timingSafeEqual("secret", "secret"), true);
  assert.equal(await timingSafeEqual("secret", "wrong!"), false);
  assert.equal(await timingSafeEqual("short", "a-much-longer-value"), false);
  assert.equal(await timingSafeEqual("", ""), true);
  assert.equal(await timingSafeEqual(undefined, undefined), true);
  assert.equal(await timingSafeEqual(undefined, "x"), false);
  assert.equal(await timingSafeEqual("x", undefined), false);
});

test("the REST API key check also uses a constant-time comparison and still accepts/rejects correctly", async () => {
  const env = createMockEnv({ APIKEYSECRET: "top-secret-key" });

  const denied = await worker.fetch(
    new Request("https://example.com/api/files"),
    env,
  );
  assert.equal(denied.status, 401);

  const deniedWrong = await worker.fetch(
    new Request("https://example.com/api/files?key=not-the-key"),
    env,
  );
  assert.equal(deniedWrong.status, 401);

  const allowed = await worker.fetch(
    new Request("https://example.com/api/files?key=top-secret-key"),
    env,
  );
  assert.equal(allowed.status, 200);
});

test("/api/* is fully denied (fail closed) when AUTH_KEY/APIKEYSECRET is not configured", async () => {
  const env = createMockEnv({ APIKEYSECRET: undefined, AUTH_KEY: undefined });

  // Its own client address, so the ban these bad keys trigger stays local.
  const ip = { "cf-connecting-ip": "203.0.113.7" };

  // No key supplied at all.
  const noKey = await worker.fetch(
    new Request("https://example.com/api/files", { headers: ip }),
    env,
  );
  assert.equal(noKey.status, 401);

  // A plausible guess must not work either — there is no valid key while
  // unconfigured, so nothing an attacker sends can succeed.
  const guessedKey = await worker.fetch(
    new Request("https://example.com/api/files?key=admin", { headers: ip }),
    env,
  );
  assert.equal(guessedKey.status, 401);

  const emptyKey = await worker.fetch(
    new Request("https://example.com/api/files", {
      headers: { ...ip, "x-api-key": "" },
    }),
    env,
  );
  assert.equal(emptyKey.status, 401);

  // This must hold across the whole management surface, not just one route.
  for (const path of [
    "/api/files",
    "/api/files/mkdir",
    "/api/upload?filename=/x.txt",
    "/api/admin/settings",
    "/api/jobs/status",
  ]) {
    const res = await worker.fetch(
      new Request(`https://example.com${path}`, { method: "POST", headers: ip }),
      env,
    );
    assert.ok(
      [401, 403].includes(res.status),
      `${path} should be denied when no API key is configured`,
    );
  }
});

test("/api/system/info stays public even when AUTH_KEY/APIKEYSECRET is not configured", async () => {
  const env = createMockEnv({ APIKEYSECRET: undefined, AUTH_KEY: undefined });
  const res = await worker.fetch(
    new Request("https://example.com/api/system/info"),
    env,
  );
  assert.equal(res.status, 200);
});

test("the API key check prefers the x-api-key header over a same-named ?key= query param used by a route for something else", async () => {
  // /api/files/info's OWN query parameter happens to also be named "key"
  // (the storage key being looked up) — this must not be confused with the
  // auth key, or the header-based form of authentication becomes unusable
  // on this route.
  const env = createMockEnv({ APIKEYSECRET: "top-secret-key" });
  await worker.fetch(
    authedRequest(env, "https://example.com/api/upload?filename=/info.txt", {
      method: "PUT",
      body: "12345",
    }),
    env,
  );

  const res = await worker.fetch(
    authedRequest(env, "https://example.com/api/files/info?key=/info.txt"),
    env,
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).size, 5);
});
