import "../../tests/offline";
import { describe, expect, test } from "bun:test";
import { createFcmAdapter, FcmAuthError, FcmDispatchError } from "../src/index";

const auth = (token: string | null) => ({
  getClient: async () => ({ getAccessToken: async () => token }),
});

const answering = (status: number, error: object) =>
  createFcmAdapter({
    synthetic: true,
    auth: auth("access-token"),
    fetch: async () => Response.json({ error }, { status }),
    projectId: "site",
  });

const failure = async (adapter: ReturnType<typeof createFcmAdapter>) =>
  adapter.send({ body: "Hi", to: "device-token" }).then(
    () => {
      throw new Error("expected the send to fail");
    },
    (error: unknown) => error,
  );

describe("what an FCM failure means for health", () => {
  test("a stale or malformed device token never counts", async () => {
    expect(
      await failure(
        answering(404, {
          details: [{ errorCode: "UNREGISTERED" }],
          message: "Requested entity was not found.",
          status: "NOT_FOUND",
        }),
      ),
    ).toMatchObject({ code: "UNREGISTERED", dispatchFailure: "person" });
    expect(
      await failure(
        answering(400, {
          details: [{ errorCode: "INVALID_ARGUMENT" }],
          message:
            "The registration token is not a valid FCM registration token",
          status: "INVALID_ARGUMENT",
        }),
      ),
    ).toMatchObject({ dispatchFailure: "person" });
  });

  test("a malformed message is the app's refusal", async () => {
    expect(
      await failure(
        answering(400, {
          details: [{ errorCode: "INVALID_ARGUMENT" }],
          message: "Invalid JSON payload received.",
          status: "INVALID_ARGUMENT",
        }),
      ),
    ).toMatchObject({ dispatchFailure: "refused" });
  });

  test("the app's own keys and Google's state are told apart", async () => {
    expect(
      await failure(
        answering(401, {
          details: [{ errorCode: "THIRD_PARTY_AUTH_ERROR" }],
          message: "Auth error from APNS or Web Push Service",
        }),
      ),
    ).toMatchObject({ dispatchFailure: "credentials" });
    expect(
      await failure(
        answering(429, {
          details: [{ errorCode: "QUOTA_EXCEEDED" }],
          message: "Quota exceeded",
        }),
      ),
    ).toMatchObject({ dispatchFailure: "busy" });
    expect(
      await failure(answering(503, { message: "The service is unavailable" })),
    ).toMatchObject({ dispatchFailure: "down" });
  });

  test("Google auth without a token is a credentials problem", async () => {
    const adapter = createFcmAdapter({
      synthetic: true,
      auth: auth(null),
      fetch: async () => Response.json({}),
      projectId: "site",
    });
    const error = await failure(adapter);
    expect(error).toBeInstanceOf(FcmAuthError);
    expect(error).toMatchObject({ dispatchFailure: "credentials" });
  });

  test("the error class is exported for callers", () => {
    expect(
      new FcmDispatchError({ message: "x", status: 502 }).dispatchFailure,
    ).toBe("down");
  });
});
