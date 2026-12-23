import { recheckDispatchPermit } from "@absolutejs/dispatch";
import {
  consumeDispatchPermit,
  dispatchJson,
  dispatchWire,
  type DispatchAttempt,
  type DispatchResult,
  type DispatchCapture,
  type DispatchFixture,
  type MessagingAdapter,
} from "@absolutejs/dispatch";
import { createHash } from "node:crypto";
const provider = "twilio";
const fail = () => Error("Dispatch Twilio evidence unavailable");
function check(condition: unknown): asserts condition {
  if (!condition) throw fail();
}
function fields(obj: any, names: string) {
  check(
    obj &&
      typeof obj === "object" &&
      !Array.isArray(obj) &&
      Object.keys(obj).every((k) => names.split(" ").includes(k)),
  );
}
function valid(s: unknown): s is string {
  return typeof s === "string" && !!s.trim();
}
export function createVerifiedTwilioAdapter(options: {
  account: string;
  credential: () => Promise<string>;
  capture: DispatchCapture;
  fixture?: DispatchFixture;
  serviceSid: string;
  mediaOrigins?: readonly string[];
}) {
  const { account, credential, capture, fixture } = options;
  const retriesDisabled = async (a: DispatchAttempt) =>
    a.provider === provider && valid(account) && a.account === account;
  function prepare(a: DispatchAttempt) {
    check(a.account === account && a.provider === provider && valid(account));
    const m: any = a.message;

    fields(m, "from to content tenant idempotencyKey consent extensions");
    fields(m.to, "transport address");
    fields(m.from, "transport address");
    const { transport, address: to } = m.to,
      from = m.from.address,
      service = options.serviceSid;
    check(
      /^AC[a-f0-9]{32}$/i.test(account) &&
        /^MG[a-f0-9]{32}$/i.test(service) &&
        [from, to].every((s) => valid(s) && /^\+[1-9]\d{6,14}$/.test(s)) &&
        m.from.transport === transport,
    );
    const c = m.content;
    const form = new URLSearchParams({
      To: to,
      From: from,
      MessagingServiceSid: service,
    });
    let hashes: string[] = [];
    if (transport === "mms") {
      fields(c, "kind mediaUrls text");
      fields(m.extensions, "twilio");
      fields(m.extensions.twilio, "sha256");
      hashes = m.extensions.twilio.sha256;
      check(
        c.kind === "media" &&
          Array.isArray(c.mediaUrls) &&
          Array.isArray(hashes) &&
          hashes.length === c.mediaUrls.length &&
          hashes.length > 0 &&
          hashes.length <= 5 &&
          hashes.every((h) => valid(h) && /^[a-f0-9]{64}$/.test(h)),
      );
      for (const url of c.mediaUrls) {
        const u = new URL(url);
        check(
          u.protocol === "https:" &&
            !u.username &&
            !u.password &&
            !u.hash &&
            url === u.href &&
            options.mediaOrigins?.includes(u.origin),
        );
        form.append("MediaUrl", url);
      }
    } else {
      fields(c, "kind text");
      check(
        transport === "sms" &&
          c.kind === "text" &&
          valid(c.text) &&
          m.extensions === undefined,
      );
    }
    if (c.text !== undefined) {
      check(valid(c.text));
      form.set("Body", c.text);
    }
    return {
      transport,
      from,
      to,
      service,
      text: c.text ?? "",
      hashes,
      body: form.toString(),
      root:
        "https://api.twilio.com/2010-04-01/Accounts/" + account + "/Messages",
      auth: (s: string) =>
        "Basic " + Buffer.from(account + ":" + s).toString("base64"),
    };
  }
  async function lookup(attempt: DispatchAttempt) {
    try {
      const a = structuredClone(attempt),
        expected = prepare(a),
        record = await capture.load(a),
        id = record.id;
      check(record.provider === provider && valid(id));
      const secret = await credential();
      check(valid(secret));

      check(/^M[MS][a-f0-9]{32}$/i.test(id));
      const url = expected.root + "/" + id,
        authorization = expected.auth(secret);
      const r = await dispatchJson(
        { url: url + ".json", authorization },
        fixture,
      );
      check(
        r.sid === id &&
          r.account_sid === account &&
          r.direction === "outbound-api" &&
          r.messaging_service_sid === expected.service &&
          r.to === expected.to &&
          r.from === expected.from &&
          r.body === expected.text &&
          r.num_media === String(expected.hashes.length),
      );
      if (expected.hashes.length) {
        const list = await dispatchJson(
          { url: url + "/Media.json", authorization },
          fixture,
        );
        check(
          list.next_page_uri === null &&
            Array.isArray(list.media_list) &&
            list.media_list.length === expected.hashes.length,
        );
        const ids = new Set(),
          hashes = [...expected.hashes];
        for (const item of list.media_list) {
          check(
            item.account_sid === account &&
              item.parent_sid === id &&
              valid(item.sid) &&
              /^ME[a-f0-9]{32}$/i.test(item.sid) &&
              !ids.has(item.sid),
          );
          ids.add(item.sid);
          const bytes = await dispatchWire(
            { url: url + "/Media/" + item.sid, authorization, media: true },
            fixture,
          );
          const i = hashes.indexOf(
            createHash("sha256").update(bytes).digest("hex"),
          );
          check(bytes.length && i >= 0);
          hashes.splice(i, 1);
        }
      }

      return record;
    } catch {
      throw fail();
    }
  }
  const adapter: MessagingAdapter = {
    name: provider,
    async send(message) {
      const a = consumeDispatchPermit(message, provider);
      try {
        const expected = prepare(a),
          secret = await credential();
        check(valid(secret));

        const { transport, root, body, auth } = expected;
        await recheckDispatchPermit(a);
        const { sid: id } = await dispatchJson(
          {
            url: root + ".json",
            authorization: auth(secret),
            body,
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
          },
          fixture,
        );
        check(valid(id) && /^M[MS][a-f0-9]{32}$/i.test(id));
        const result = {
          id,
          provider,
          at: Date.now(),
          delivery: {
            requestedTransport: transport,
            actualTransport: transport,
            attempts: [
              {
                route: "primary" as const,
                transport,
                status: "accepted" as const,
                providerMessageId: id,
              },
            ],
          },
        };

        await capture.save(a, result);
        return result;
      } catch {
        throw fail();
      }
    },
  };
  return {
    adapter,
    lookup,
    retriesDisabled,
    async verifyAcceptance(a: DispatchAttempt, receipt: DispatchResult) {
      try {
        const r = await lookup(a);
        return (
          r.id === receipt.id &&
          receipt.provider === provider &&
          r.at === receipt.at
        );
      } catch {
        return false;
      }
    },
  };
}
