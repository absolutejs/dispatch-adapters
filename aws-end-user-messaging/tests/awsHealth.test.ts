import "../../tests/offline";
import { describe, expect, test } from "bun:test";
import {
  AwsEndUserMessagingError,
  createAwsEndUserMessagingAdapter,
} from "../src/index";

const sdkError = (name: string, status: number, extra: object = {}) =>
  Object.assign(new Error(`${name} happened`), {
    $metadata: { httpStatusCode: status },
    name,
    ...extra,
  });

const failing = (error: unknown) =>
  createAwsEndUserMessagingAdapter({
    client: {
      send: async () => {
        throw error;
      },
    },
    originationIdentity: "+15550000000",
  } as Parameters<typeof createAwsEndUserMessagingAdapter>[0]);

const failure = (error: unknown) =>
  failing(error)
    .send({
      content: { kind: "text", text: "Hi" },
      to: { address: "+15551234567", transport: "sms" },
    })
    .then(
      () => {
        throw new Error("expected the send to fail");
      },
      (thrown: unknown) => thrown,
    );

describe("what an AWS End User Messaging failure means for health", () => {
  test("keeps the SDK's name, status and reason", async () => {
    const thrown = await failure(sdkError("ThrottlingException", 400));
    expect(thrown).toBeInstanceOf(AwsEndUserMessagingError);
    expect(thrown).toMatchObject({
      dispatchFailure: "busy",
      name: "ThrottlingException",
      status: 400,
    });
  });

  test.each([
    ["ServiceQuotaExceededException", 402, "allowance"],
    ["AccessDeniedException", 403, "credentials"],
    ["InternalServerException", 500, "down"],
  ] as const)("%s → %s", async (name, status, hint) => {
    expect(await failure(sdkError(name, status))).toMatchObject({
      dispatchFailure: hint,
    });
  });

  test("an opted-out recipient never counts", async () => {
    expect(
      await failure(
        sdkError("ConflictException", 400, {
          Reason: "DESTINATION_PHONE_NUMBER_OPTED_OUT",
        }),
      ),
    ).toMatchObject({
      dispatchFailure: "person",
      reason: "DESTINATION_PHONE_NUMBER_OPTED_OUT",
    });
  });

  test("an unlisted 4xx is left to the status", async () => {
    expect(await failure(sdkError("ValidationException", 400))).toMatchObject({
      dispatchFailure: undefined,
    });
  });

  test("the adapter's own refusals are not wrapped", async () => {
    const thrown = await failing(new Error("unused"))
      .send({
        content: { kind: "text", text: "Hi" },
        to: { address: "+1555", transport: "carrier-pigeon" },
      } as never)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(thrown).not.toBeInstanceOf(AwsEndUserMessagingError);
  });
});
