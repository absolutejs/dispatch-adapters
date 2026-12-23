import { recheckDispatchPermit } from "@absolutejs/dispatch";
import {
  consumeDispatchPermit,
  dispatchJson,
  type DispatchAttempt,
  type DispatchResult,
  type DispatchCapture,
  type DispatchFixture,
  type EmailAdapter,
} from "@absolutejs/dispatch";
import { createHash } from "node:crypto";
const provider = "resend";
const fail = () => Error("Dispatch Resend evidence unavailable");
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
export function createVerifiedResendAdapter(options: {
  account: string;
  credential: () => Promise<string>;
  capture: DispatchCapture;
  fixture?: DispatchFixture;
}) {
  const { account, credential, capture, fixture } = options;
  const retriesDisabled = async (a: DispatchAttempt) =>
    a.provider === provider && valid(account) && a.account === account;
  function prepare(a: DispatchAttempt) {
    check(a.account === account && a.provider === provider && valid(account));
    const m: any = a.message;

    fields(m, "to from subject html text cc bcc tenant idempotencyKey");
    const list = (x: any) => {
      const arr = x === undefined ? [] : Array.isArray(x) ? x : [x];
      check(arr.every(valid));
      return arr;
    };
    const to = list(m.to),
      cc = list(m.cc),
      bcc = list(m.bcc);
    check(
      to.length &&
        valid(m.from) &&
        valid(m.subject) &&
        (valid(m.text) || valid(m.html)) &&
        [m.text, m.html].every((x) => x === undefined || valid(x)),
    );
    const value = createHash("sha256")
      .update(
        JSON.stringify([
          a.tenant,
          a.account,
          a.businessKey,
          a.fingerprint,
          a.authorizationId,
          a.attempt,
        ]),
      )
      .digest("hex");
    return {
      from: m.from,
      to,
      subject: m.subject,
      text: m.text,
      html: m.html,
      ...(cc.length ? { cc } : {}),
      ...(bcc.length ? { bcc } : {}),
      tags: [{ name: "dispatch_attempt", value }],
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

      check(/^[a-zA-Z0-9_-]{1,128}$/.test(id));
      const row = await dispatchJson(
        {
          url: "https://api.resend.com/emails/" + id,
          authorization: "Bearer " + secret,
        },
        fixture,
      );
      check(
        row.id === id &&
          row.from === expected.from &&
          row.subject === expected.subject &&
          (row.text ?? undefined) === expected.text &&
          (row.html ?? undefined) === expected.html,
      );
      for (const k of ["to", "cc", "bcc"] as const)
        check(
          JSON.stringify(row[k] ?? []) === JSON.stringify(expected[k] ?? []),
        );
      check(
        Array.isArray(row.tags) &&
          row.tags.length === 1 &&
          row.tags[0]?.name === "dispatch_attempt" &&
          row.tags[0]?.value === expected.tags[0]!.value,
      );

      return record;
    } catch {
      throw fail();
    }
  }
  const adapter: EmailAdapter = {
    name: provider,
    async send(message) {
      const a = consumeDispatchPermit(message, provider);
      try {
        const expected = prepare(a),
          secret = await credential();
        check(valid(secret));

        await recheckDispatchPermit(a);
        const { id } = await dispatchJson(
          {
            url: "https://api.resend.com/emails",
            authorization: "Bearer " + secret,
            body: JSON.stringify(expected),
            headers: {
              "Content-Type": "application/json",
              "Idempotency-Key": expected.tags[0]!.value,
            },
          },
          fixture,
        );
        check(valid(id) && /^[a-zA-Z0-9_-]{1,128}$/.test(id));
        const result = { id, provider, at: Date.now() };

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
