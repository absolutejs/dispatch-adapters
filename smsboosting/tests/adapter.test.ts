import "../../tests/offline";
import { expect, test } from "bun:test";
import {
  createDispatcher,
  type MessagingMessage,
  type MessagingDeliveryEvent,
} from "@absolutejs/dispatch";
import {
  createMemoryWebhookInboxStore,
  createMemoryIdempotentOperationStore,
} from "@absolutejs/reliability";
import {
  createSmsBoostingAdapter,
  createSmsBoostingClient,
  createSmsBoostingReportHandler,
  drainSmsBoostingReports,
  type SmsBoostingOutcome,
} from "../src";

const message: MessagingMessage = {
  to: { transport: "sms", address: "+12025550100" },
  content: { kind: "text", text: "测试 & hello" },
};
const accepted = {
  status: 0,
  success: 1,
  fail: 0,
  array: [["12025550100", "987654321012345678"]],
};
function fixture(data: unknown) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const config = {
    account: "example",
    password: "secret",
    baseUrl: "https://gateway.example/api",
    fetch: async (url: URL, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json(data);
    },
  };
  return { calls, config };
}
test("normal Dispatch send posts JSON over HTTPS and replays the exact ID", async () => {
  const { calls, config } = fixture(accepted);
  const adapter = createSmsBoostingAdapter({
    ...config,
    defaultSender: "ACME",
    idempotencyStore:
      createMemoryIdempotentOperationStore<SmsBoostingOutcome>(),
  });
  const dispatch = createDispatcher({ synthetic: true, messaging: adapter });
  const keyed = { ...message, idempotencyKey: "abc" };
  const result = await dispatch.messaging(keyed);
  expect(await dispatch.messaging(keyed)).toEqual(result);
  expect(result.id).toBe(accepted.array[0]![1]);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url.href).toBe("https://gateway.example/api/sendsms");
  expect(calls[0]!.init.redirect).toBe("error");
  expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
    account: "example",
    password: "secret",
    sender: "ACME",
    numbers: "12025550100",
    smstype: 0,
    content: "测试 & hello",
  });
});
test("refusals, ambiguous replies and policy blocks stay distinct", async () => {
  for (const [reply, eligible] of [
    [{ status: -10 }, true],
    [{ status: -3 }, false],
    [{ status: -12 }, false],
    [{ ...accepted, status: -10 }, false],
    [{ ...accepted, success: 0 }, false],
    [{ ...accepted, array: [[123, 5]] }, false],
    [{}, false],
  ] as const) {
    const { config } = fixture(reply),
      adapter = createSmsBoostingAdapter(config);
    const error = await adapter.send(message).catch((error) => error);
    expect(error).toBeInstanceOf(Error);
    expect(adapter.isFailoverEligible(error)).toBe(eligible);
  }
  const { config, calls } = fixture(accepted);
  const adapter = createSmsBoostingAdapter({
    ...config,
    schedulingTimeZone: "UTC",
  });
  await expect(
    adapter.send({ ...message, privacy: { contentRetention: "discard" } }),
  ).rejects.toThrow();
  await expect(
    adapter.send({
      ...message,
      sendAt: "2099-01-01T10:00:00Z",
      consent: { programId: "auth", purpose: "login" },
    }),
  ).rejects.toThrow();
  expect(calls).toHaveLength(0);
  await adapter.send({ ...message, sendAt: "2099-01-01T12:00:00+02:00" });
  expect(JSON.parse(String(calls[0]!.init.body)).sendtime).toBe(
    "20990101100000",
  );
  expect(() =>
    createSmsBoostingClient({ ...config, baseUrl: "http://example.com" }),
  ).toThrow("HTTPS");
});
test("read operations, signed credentials and job submission follow documented formats", async () => {
  const balance = fixture({ status: 0, balance: "2.50", gift: "0" });
  const client = createSmsBoostingClient({
    ...balance.config,
    signing: { key: "key", nextSequence: () => 1 },
  });
  expect((await client.getBalance()).balance).toBe("2.50");
  expect(balance.calls[0]!.url.searchParams.get("password")).toMatch(
    /^[a-f0-9]{32}$/,
  );
  const inbound = fixture({
    status: 0,
    cnt: 1,
    array: [[123, 12025550100, 20261202100203, "5L2g5aW9"]],
  });
  expect(
    (await createSmsBoostingClient(inbound.config).receive(123))[0]?.text,
  ).toBe("你好");
  const reports = fixture({
    status: 0,
    array: [[123, 12025550100, 20261202100203, 3]],
  });
  expect(
    (await createSmsBoostingClient(reports.config).getReports(["123"]))[0]
      ?.status,
  ).toBe("3");
  const job = fixture({ status: 0, jobid: 2 });
  expect(
    await createSmsBoostingClient(job.config).createJob({
      job: "test",
      numbersrc: 0,
      numbers: "12025550100",
      content: "hi",
    }),
  ).toBe("2");
});
test("report intake authenticates, validates atomically and deduplicates repeat reports", async () => {
  const inbox = createMemoryWebhookInboxStore<MessagingDeliveryEvent>();
  const handler = createSmsBoostingReportHandler({
    synthetic: true as const,
    account: "example",
    inbox,
    verify: (req) => req.headers.get("authorization") === "verified",
  });
  const row = [3, "12025550100", 20261202100203, 0, "success"];
  const put = (array: unknown[], authorized = true) =>
    handler(
      new Request("https://app.example/reports", {
        method: "PUT",
        headers: { authorization: authorized ? "verified" : "" },
        body: JSON.stringify({ type: "report", cnt: array.length, array }),
      }),
    );
  expect((await put([row], false)).status).toBe(401);
  expect((await put([row, {}])).status).toBe(400);
  expect(
    await drainSmsBoostingReports({
      synthetic: true as const,
      inbox,
      onEvent: () => {},
    }),
  ).toBe(0);
  await put([row]);
  await Bun.sleep(10);
  await put([row]);
  expect(
    await drainSmsBoostingReports({
      synthetic: true as const,
      inbox,
      onEvent: (event) => {
        expect(event.messageId).toBe("3");
      },
    }),
  ).toBe(1);
});

test("batch preserves partial acceptance and refuses ambiguous recipient mappings", async () => {
  const { config, calls } = fixture({ ...accepted, fail: 1 });
  const client = createSmsBoostingClient(config);
  const messages = [
    { numbers: "12025550100", content: "first" },
    { numbers: "12025550101", content: "second" },
  ];
  expect(await client.sendBatch(messages)).toEqual({
    accepted: [{ number: "12025550100", id: "987654321012345678" }],
    failed: 1,
  });
  expect(JSON.parse(String(calls[0]!.init.body)).smsarray).toEqual(messages);
  await expect(
    client.sendBatch([{ numbers: "12,34", content: "invalid" }]),
  ).rejects.toThrow();
  expect(calls).toHaveLength(1);
  const other = fixture({ ...accepted, array: [["999", "1"]] });
  await expect(
    createSmsBoostingClient(other.config).send(messages[0]!),
  ).rejects.toThrow("recipient");
});

test("readiness rejects malformed gift credit instead of coercing it to a positive balance", async () => {
  const inspect = (gift: unknown) =>
    createSmsBoostingAdapter(fixture({ status: 0, balance: "0", gift }).config)
      .capabilities!.readiness!.inspect!();
  expect((await inspect("0.01")).ready).toBe(true);
  expect((await inspect(undefined)).ready).toBe(false);
  await expect(inspect([1])).rejects.toThrow("Invalid SMSBoosting balance");
  await expect(inspect("Infinity")).rejects.toThrow(
    "Invalid SMSBoosting balance",
  );
});
