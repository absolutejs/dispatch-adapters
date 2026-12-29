import { createHash } from "node:crypto";

export type SmsBoostingConnection = {
  baseUrl: string;
  account: string;
  password: string;
  signing?: { key: string; nextSequence: () => number | Promise<number> };
  fetch?: (input: URL, init: RequestInit) => Promise<Response>;
};

/** What a failure says about the app's setup, read by `@absolutejs/dispatch`
 *  health: `"person"` is the recipient's problem, never the app's. */
export type SmsBoostingFailure =
  | "allowance"
  | "busy"
  | "credentials"
  | "down"
  | "person"
  | "refused";

/* The gateway's documented status codes (smsboosting.com/api-support,
 * "Legacy Submission Status & Error Codes"). Undocumented ones are refused. */
export const SMSBOOSTING_FAILURES: Readonly<
  Record<number, SmsBoostingFailure>
> = {
  [-1]: "credentials", // auth error
  [-2]: "credentials", // IP restricted
  [-3]: "refused", // sensitive words
  [-4]: "refused", // empty body
  [-5]: "refused", // too long
  [-6]: "refused", // template required
  [-7]: "refused", // over recipient limit
  [-8]: "person", // empty number
  [-9]: "person", // invalid number
  [-10]: "allowance", // insufficient channel balance
  [-13]: "credentials", // user locked
};

export class SmsBoostingApiError extends Error {
  readonly dispatchFailure: SmsBoostingFailure;
  constructor(
    readonly operation: string,
    readonly status: number,
  ) {
    super(`SMSBoosting ${operation} returned status ${status}`);
    this.name = "SmsBoostingApiError";
    this.dispatchFailure = SMSBOOSTING_FAILURES[status] ?? "refused";
  }
}

/** The gateway answered with an HTTP error, or didn't answer at all
 *  (`httpStatus` undefined: the request's outcome is unknown). */
export class SmsBoostingHttpError extends Error {
  readonly dispatchFailure: SmsBoostingFailure;
  constructor(
    readonly operation: string,
    readonly httpStatus?: number,
  ) {
    super(
      httpStatus === undefined
        ? `SMSBoosting ${operation} request outcome is unknown`
        : `SMSBoosting ${operation} returned HTTP ${httpStatus}`,
    );
    this.name = "SmsBoostingHttpError";
    this.dispatchFailure =
      httpStatus === undefined || httpStatus >= 500
        ? "down"
        : httpStatus === 401 || httpStatus === 403
          ? "credentials"
          : httpStatus === 429
            ? "busy"
            : "refused";
  }
}

export function numericText(value: unknown): string {
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return String(value);
  throw new Error("Invalid numeric field in SMSBoosting response");
}

export type SmsBoostingJob = {
  job: string;
  numbers: string;
  content: string;
  numbersrc: 0 | 1;
  jobtype?: 0 | 1 | 2 | 3 | 4 | 5;
  period?: number;
  interval?: number;
  min?: number;
  hour?: number;
  day?: number;
  week?: number;
  mon?: number;
  planstarttm?: number;
  planendtm?: number;
  retry?: number;
  flash?: 0 | 1;
};

export function createSmsBoostingClient(options: SmsBoostingConnection) {
  const base = new URL(options.baseUrl);
  if (
    base.protocol !== "https:" ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw new Error(
      "SMSBoosting requires an HTTPS base URL without credentials, query or fragment",
    );
  if (!options.account.trim() || !options.password)
    throw new Error("SMSBoosting account and password are required");
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  async function request(
    operation: string,
    method: "POST" | "GET",
    fields: Record<string, unknown>,
  ) {
    const url = new URL(operation, base);
    let auth: Record<string, unknown> = {
      account: options.account,
      password: options.password,
    };
    if (options.signing) {
      const seq = await options.signing.nextSequence(),
        time = Math.floor(Date.now() / 1000);
      if (!Number.isSafeInteger(seq) || seq < 1)
        throw new Error("Invalid SMSBoosting request sequence");
      const password = createHash("md5")
        .update(
          options.account + options.password + seq + time + options.signing.key,
        )
        .digest("hex");
      auth = { account: options.account, password, seq, time };
    }
    const payload = { ...fields, ...auth };
    if (method === "GET")
      for (const [key, value] of Object.entries(payload))
        url.searchParams.set(key, String(value));
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(url, {
        method,
        redirect: "error",
        cache: "no-store",
        headers: {
          accept: "application/json",
          "content-type": "application/json;charset=utf-8",
        },
        ...(method === "POST" ? { body: JSON.stringify(payload) } : {}),
      });
    } catch {
      throw new SmsBoostingHttpError(operation);
    }
    if (!response.ok)
      throw new SmsBoostingHttpError(operation, response.status);
    const data = await response.json().catch(() => null);
    if (!data || !Number.isSafeInteger(data.status))
      throw new Error(`Invalid SMSBoosting ${operation} response`);
    if (
      operation === "sendsms" &&
      data.status !== 0 &&
      ((data.success !== undefined && data.success !== 0) ||
        (data.array !== undefined &&
          (!Array.isArray(data.array) || data.array.length > 0)))
    )
      throw new Error("Inconsistent SMSBoosting submission response");
    if (data.status !== 0)
      throw new SmsBoostingApiError(operation, data.status);
    return data as Record<string, unknown>;
  }
  type Submission = {
    numbers: string;
    content: string;
    sender?: string;
    sendtime?: string;
  };
  function validateSubmission(input: Submission) {
    if (
      !/^\d{1,15}$/.test(input.numbers) ||
      !input.content.length ||
      input.content.length > 1024
    )
      throw new Error(
        "SMSBoosting requires one numeric recipient and 1–1024 characters per submission",
      );
  }
  async function submit(
    fields: Record<string, unknown>,
    numbers: readonly string[],
  ) {
    const body = await request("sendsms", "POST", { ...fields, smstype: 0 });
    if (
      typeof body.success !== "number" ||
      !Number.isSafeInteger(body.success) ||
      body.success < 0 ||
      typeof body.fail !== "number" ||
      !Number.isSafeInteger(body.fail) ||
      body.fail < 0 ||
      body.success + body.fail !== numbers.length ||
      !Array.isArray(body.array) ||
      body.array.length !== body.success
    )
      throw new Error("SMSBoosting submission outcome is unknown");
    const remaining = new Map<string, number>();
    for (const number of numbers)
      remaining.set(number, (remaining.get(number) ?? 0) + 1);
    const accepted = body.array.map((row: unknown) => {
      if (!Array.isArray(row))
        throw new Error("Invalid SMSBoosting submission result");
      const number = numericText(row[0]),
        id = numericText(row[1]),
        count = remaining.get(number);
      if (!count)
        throw new Error(
          "Unexpected SMSBoosting recipient in submission response",
        );
      remaining.set(number, count - 1);
      return { number, id };
    });
    return { accepted, failed: body.fail };
  }
  return {
    async send(input: Submission) {
      validateSubmission(input);
      const result = await submit(input, [input.numbers]);
      if (!result.accepted[0])
        throw new Error("SMSBoosting submission was unsuccessful");
      return result.accepted[0].id;
    },
    async sendBatch(messages: readonly Submission[]) {
      if (!messages.length || messages.length > 10000)
        throw new Error("Expected 1–10000 SMSBoosting submissions");
      for (const message of messages) validateSubmission(message);
      return submit(
        { smsarray: messages },
        messages.map((message) => message.numbers),
      );
    },
    async getBalance() {
      const data = await request("getbalance", "GET", {});
      const balance = data.balance ?? data.Balance,
        gift = data.gift ?? data.Gift;
      const validCredit = (value: unknown) =>
        (typeof value === "number" || typeof value === "string") &&
        /^\d+(\.\d+)?$/.test(String(value)) &&
        Number.isFinite(Number(value));
      if (!validCredit(balance) || (gift !== undefined && !validCredit(gift)))
        throw new Error("Invalid SMSBoosting balance");
      return {
        balance: String(balance),
        gift: gift === undefined ? undefined : String(gift),
      };
    },
    async getReports(ids: readonly string[]) {
      if (
        !ids.length ||
        ids.length > 200 ||
        ids.some((id) => !/^\d+$/.test(id))
      )
        throw new Error("Expected 1–200 SMSBoosting message IDs");
      const body = await request("getreport", "GET", { ids: ids.join(",") });
      if (!Array.isArray(body.array))
        throw new Error("Invalid SMSBoosting reports");
      return body.array.map((row: unknown) => {
        if (!Array.isArray(row) || row.length < 4)
          throw new Error("Invalid SMSBoosting report");
        return {
          id: numericText(row[0]),
          number: numericText(row[1]),
          providerTime: numericText(row[2]),
          status: numericText(row[3]),
        };
      });
    },
    async receive(startTime?: number) {
      if (
        startTime !== undefined &&
        (!Number.isSafeInteger(startTime) || startTime < 0)
      )
        throw new Error("Invalid SMSBoosting start time");
      const body = await request(
        "getsms",
        "GET",
        startTime === undefined ? {} : { start_time: startTime },
      );
      if (!Array.isArray(body.array) || body.cnt !== body.array.length)
        throw new Error("Invalid SMSBoosting inbound count");
      return body.array.map((row: unknown) => {
        if (!Array.isArray(row) || typeof row[3] !== "string")
          throw new Error("Invalid SMSBoosting inbound message");
        return {
          id: numericText(row[0]),
          from: numericText(row[1]),
          providerTime: numericText(row[2]),
          text: new TextDecoder("utf-8", { fatal: true }).decode(
            Uint8Array.from(atob(row[3]), (char) => char.charCodeAt(0)),
          ),
        };
      });
    },
    async createJob(input: SmsBoostingJob) {
      if (
        !input.job.trim() ||
        input.job.length > 64 ||
        !input.numbers ||
        input.numbers.length > 4096
      )
        throw new Error("Invalid SMSBoosting job");
      const body = await request("smsjob", "POST", { ...input });
      return numericText(body.jobid);
    },
  };
}
