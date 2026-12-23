import "../../tests/offline";
import { describe, expect, test } from "bun:test";
import {
  ApnsDispatchError,
  ApnsProviderKeyError,
  createApnsAdapter,
} from "../src/index";

const meaning = (reason: string | undefined, status: number) =>
  new ApnsDispatchError({
    message: "[dispatch-apns] failed",
    ...(reason === undefined ? {} : { reason }),
    status,
  }).dispatchFailure;

describe("what an APNs failure means for health", () => {
  test("one device's problem never counts against the app", () => {
    expect(meaning("BadDeviceToken", 400)).toBe("person");
    expect(meaning("DeviceTokenNotForTopic", 400)).toBe("person");
    expect(meaning("Unregistered", 410)).toBe("person");
  });

  test("the app's own key, certificate or topic is a credentials problem", () => {
    expect(meaning("InvalidProviderToken", 403)).toBe("credentials");
    expect(meaning("BadTopic", 400)).toBe("credentials");
    expect(meaning("MissingTopic", 400)).toBe("credentials");
  });

  test("Apple being busy or down is told apart", () => {
    expect(meaning("TooManyRequests", 429)).toBe("busy");
    expect(meaning("ServiceUnavailable", 503)).toBe("down");
    expect(meaning(undefined, 502)).toBe("down");
    expect(meaning("SomethingNew", 500)).toBe("down");
  });

  test("a payload Apple refuses is the app's refusal", () => {
    expect(meaning("PayloadTooLarge", 413)).toBe("refused");
  });

  test("an unknown 4xx reason is left to the status and text", () => {
    expect(meaning("SomethingNew", 400)).toBeUndefined();
    expect(meaning(undefined, 400)).toBeUndefined();
  });
});

test("a key that can't sign is a credentials problem, raised before any request", async () => {
  let requests = 0;
  const adapter = createApnsAdapter({
    synthetic: true,
    bundleId: "com.absolute.site",
    keyId: "ABC123DEFG",
    privateKey:
      "-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----",
    teamId: "DEF123GHIJ",
    transport: {
      send: async () => {
        requests += 1;
        return { body: "", headers: {}, status: 200 };
      },
    },
  });
  const failure = await adapter.send({ body: "Hi", to: "token" }).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(ApnsProviderKeyError);
  expect(failure).toMatchObject({ dispatchFailure: "credentials" });
  expect(requests).toBe(0);
});
