/**
 * `@absolutejs/dispatch-vonage/health` — a health check of the Vonage setup
 * that sending alone can't see, for `@absolutejs/health`. Sending itself is
 * watched by `@absolutejs/dispatch/health`; this asks Vonage whether the
 * application still uses the Messages v1 contract and still sends inbound
 * messages and delivery events to the app. If a webhook URL changes, sends
 * still go out but receipts, replies and opt-outs stop arriving, and nothing
 * fails.
 *
 *   const checker = createHealthChecker({
 *     checks: [
 *       createVonageReadinessHealthCheck({
 *         applicationId, client, inboundWebhookUrl, statusWebhookUrl,
 *       }),
 *     ],
 *   });
 *
 * Vonage is asked at most once per `cacheMs` (default 10 min), however often
 * the check runs.
 */
import type {
  CheckResult,
  HealthCheckDefinition,
  HealthDescription,
} from "@absolutejs/health";
import {
  inspectVonageMessagingReadiness,
  type VonageReadinessCheck,
  type VonageReadinessClientLike,
} from "./readiness";

const MINUTE = 60_000;
const SOURCE = "@absolutejs/dispatch-vonage";

/* The parts of the readiness report Vonage itself answers; the rest are the
 * team's own launch attestations, which don't change while the app runs. */
const LIVE = new Set([
  "application-binding",
  "inbound-webhook",
  "messages-v1",
  "status-webhook",
]);

export type VonageReadinessHealthOptions = {
  applicationId: string;
  client: VonageReadinessClientLike;
  /** The URLs the application should send inbound messages and delivery
   *  events to. */
  inboundWebhookUrl: string;
  statusWebhookUrl: string;
  /** How long an answer from Vonage is kept. Default 10 min; a failed read is
   *  kept 1 min. */
  cacheMs?: number;
  /** Default `"vonage_readiness"`. */
  name?: string;
  /** Change its title, impact, audience, group or summary. */
  describe?: Partial<HealthDescription>;
  /** Clock, for tests. */
  now?: () => number;
};

/* The SDK's VetchError keeps the HTTP `Response` it failed on. */
const credentialsRefused = (error: unknown) => {
  const response =
    error instanceof Object ? Reflect.get(error, "response") : undefined;
  const status = response instanceof Response ? response.status : undefined;
  return (
    status === 401 ||
    status === 403 ||
    (error instanceof Error &&
      /unauthori[sz]ed|forbidden|invalid (?:api key|credentials)/iu.test(
        error.message,
      ))
  );
};

const judge = (checks: VonageReadinessCheck[]): CheckResult => {
  const live = checks.filter(({ id }) => LIVE.has(id));
  const failing = live.filter(({ status }) => status !== "pass");
  const observed = { failing: failing.map(({ id }) => id) };
  if (failing.length === 0)
    return {
      message: "Vonage sends the app's messages and delivery events to it",
      observed,
      status: "pass",
    };
  return {
    message: `Vonage setup is incomplete: ${failing
      .map(({ detail }) => detail.charAt(0).toLowerCase() + detail.slice(1))
      .join("; ")}`,
    observed,
    status: "fail",
  };
};

export const createVonageReadinessHealthCheck = (
  options: VonageReadinessHealthOptions,
): HealthCheckDefinition => {
  const now = options.now ?? Date.now;
  const cacheMs = options.cacheMs ?? 10 * MINUTE;
  let cached: { at: number; keepMs: number; result: Promise<CheckResult> } = {
    at: Number.NEGATIVE_INFINITY,
    keepMs: 0,
    result: Promise.resolve({ status: "pass" }),
  };

  const ask = async (): Promise<CheckResult> => {
    try {
      const report = await inspectVonageMessagingReadiness({
        applicationId: options.applicationId,
        // Launch attestations are left out of the verdict.
        assertions: {
          carrierRegistrationApproved: true,
          consentPolicyInstalled: true,
          durableInboxInstalled: true,
          optOutWorkflowTested: true,
          signedWebhooksEnabled: true,
        },
        client: options.client,
        inboundWebhookUrl: options.inboundWebhookUrl,
        statusWebhookUrl: options.statusWebhookUrl,
      });
      return judge(report.checks);
    } catch (error) {
      cached.keepMs = Math.min(cacheMs, MINUTE);
      if (credentialsRefused(error))
        return {
          message: "Vonage refuses the app's credentials",
          observed: { failing: ["credentials"] },
          status: "fail",
        };
      return {
        message: "Can't read the Vonage setup right now",
        observed: { failing: [] },
        status: "warn",
      };
    }
  };

  return {
    check: () => {
      const at = now();
      if (at - cached.at >= cached.keepMs) {
        cached = { at, keepMs: cacheMs, result: Promise.resolve().then(ask) };
      }
      return cached.result;
    },
    describe: {
      impact: "degraded",
      summary:
        "Whether the Vonage application still sends inbound messages and delivery events to the app. When it fails, delivery receipts, replies and opt-outs stop arriving.",
      title: "Vonage setup",
      ...options.describe,
      audience: options.describe?.audience ?? "team",
      source: SOURCE,
    },
    kind: "readiness",
    name: options.name ?? "vonage_readiness",
    timeoutMs: 10_000,
  };
};
