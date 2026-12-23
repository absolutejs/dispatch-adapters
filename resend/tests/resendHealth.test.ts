import "../../tests/offline";
import { describe, expect, test } from "bun:test";
import {
  createResendAdapter,
  ResendApiError,
  ResendEffectInputError,
} from "../src/index";

const answering = (error: unknown) =>
  createResendAdapter({
    client: { emails: { send: async () => ({ data: null, error }) } },
    defaultFrom: "sender@acme.io",
  });

const failure = async (error: unknown) => {
  try {
    await answering(error).send({
      subject: "Hi",
      text: "Hi",
      to: "alice@example.com",
    });
  } catch (thrown) {
    return thrown;
  }
  throw new Error("expected the send to fail");
};

describe("what a Resend failure means for health", () => {
  test("keeps Resend's name and status and says what it means", async () => {
    const quota = await failure({
      message: "You have reached your daily email sending quota.",
      name: "daily_quota_exceeded",
      statusCode: 429,
    });
    expect(quota).toBeInstanceOf(ResendApiError);
    expect(quota).toBeInstanceOf(ResendEffectInputError);
    expect(quota).toMatchObject({
      code: "daily_quota_exceeded",
      dispatchFailure: "allowance",
      status: 429,
    });
    expect(String(quota)).toContain("daily email sending quota");
  });

  test.each([
    ["invalid_api_key", 403, "credentials"],
    ["restricted_api_key", 401, "credentials"],
    ["invalid_from_address", 422, "sender"],
    ["rate_limit_exceeded", 429, "busy"],
    ["concurrent_idempotent_requests", 409, "person"],
    ["internal_server_error", 500, "down"],
  ] as const)("%s → %s", async (name, statusCode, hint) => {
    expect(
      await failure({ message: "Resend said no", name, statusCode }),
    ).toMatchObject({ dispatchFailure: hint, status: statusCode });
  });

  test("a validation error is left to the text and status", async () => {
    expect(
      await failure({
        message: "Invalid `to` field.",
        name: "validation_error",
        statusCode: 422,
      }),
    ).toMatchObject({ dispatchFailure: undefined, status: 422 });
  });

  test("an error without a message still says where it came from", async () => {
    expect(String(await failure("boom"))).toContain("Resend refused the email");
  });
});
