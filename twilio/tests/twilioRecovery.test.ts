import { expect, test } from "bun:test";
import {
  createMemoryTwilioEventStreamStore,
  createMemoryTwilioLifecycleStore,
  createTwilioScheduledMessageManager,
  parseTwilioWebhookEvent,
} from "../src";
const sid = "SM" + "1".repeat(32);
for (const retry of ["release", "expire"]) {
  test("skip superseded delivery after " + retry, async () => {
    let now = Date.now();
    const store = createMemoryTwilioLifecycleStore({
      now: () => now,
      claimTtlMs: 1000,
    });
    const event = (MessageStatus: string) =>
      parseTwilioWebhookEvent({
        MessageSid: sid,
        AccountSid: "AC" + "2".repeat(32),
        MessageStatus,
      });
    const queued = event("queued");
    const claim = await store.begin(queued);
    if (retry === "release")
      await store.release(queued.eventId, claim.claimToken!);
    now += 1001;
    const delivered = event("delivered");
    await store.begin(delivered);
    expect(await store.claimPending()).toEqual([]);
    expect((await store.begin(queued)).disposition).toBe("duplicate");
    now += 1001;
    expect((await store.claimPending()).map((x) => x.event.eventId)).toEqual([
      delivered.eventId,
    ]);
  });
}
for (const store of [
  createMemoryTwilioEventStreamStore(),
  createMemoryTwilioLifecycleStore(),
]) {
  test(
    "bound memory recovery batches " +
      ("exportMessage" in store ? "lifecycle" : "events"),
    async () => {
      for (const limit of [0, 1.1, NaN, 1001])
        await expect(store.claimPending(limit)).rejects.toThrow("limit");
      expect(await store.claimPending(1000)).toEqual([]);
    },
  );
}
for (const action of ["inspect", "cancel"] as const) {
  test(action + " rejects unrelated scheduled resources", async () => {
    const result = async () => ({
      sid: "SM" + "3".repeat(32),
      status: "canceled",
    });
    const manager = createTwilioScheduledMessageManager({
      messages: () => ({ fetch: result, update: result }),
    });
    await expect(manager[action](sid)).rejects.toThrow("invalid scheduled");
  });
}
