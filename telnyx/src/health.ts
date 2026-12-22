/**
 * `@absolutejs/dispatch-telnyx/health` — a health check of the Telnyx setup
 * that sending alone can't see, for `@absolutejs/health`. Sending itself is
 * watched by `@absolutejs/dispatch/health`; this asks Telnyx whether the
 * Messaging Profile is still enabled and still sends its webhooks to the app
 * (and, with an RCS agent, whether the agent is still attached). If the
 * webhook URL changes, sends still go out but delivery receipts, replies and
 * opt-outs stop arriving, and nothing fails.
 *
 *   const checker = createHealthChecker({
 *     checks: [
 *       createTelnyxReadinessHealthCheck({
 *         client, messagingProfileId, webhookUrl,
 *       }),
 *     ],
 *   });
 *
 * Telnyx is asked at most once per `cacheMs` (default 10 min), however often
 * the check runs.
 */
import type {
  CheckResult,
  HealthCheckDefinition,
  HealthDescription,
} from "@absolutejs/health";
import {
  inspectTelnyxMessagingReadiness,
  type TelnyxReadinessCheck,
  type TelnyxReadinessClientLike,
} from "./readiness";

const MINUTE = 60_000;
const SOURCE = "@absolutejs/dispatch-telnyx";

/* The parts of the readiness report Telnyx itself answers; the rest are the
 * team's own launch attestations, which don't change while the app runs. */
const LIVE = new Set(["profile-enabled", "rcs-attached", "webhook-bound"]);

export type TelnyxReadinessHealthOptions = {
  client: TelnyxReadinessClientLike;
  messagingProfileId: string;
  /** Also check that this RCS agent is attached to the profile. */
  rcsAgentId?: string;
  /** The webhook URL the Messaging Profile should send to. */
  webhookUrl: string;
  /** How long an answer from Telnyx is kept. Default 10 min; a failed read is
   *  kept 1 min. */
  cacheMs?: number;
  /** Default `"telnyx_readiness"`. */
  name?: string;
  /** Change its title, impact, audience, group or summary. */
  describe?: Partial<HealthDescription>;
  /** Clock, for tests. */
  now?: () => number;
};

const credentialsRefused = (error: unknown) => {
  const status =
    error instanceof Object ? Reflect.get(error, "status") : undefined;
  return (
    status === 401 ||
    status === 403 ||
    (error instanceof Error &&
      /unauthori[sz]ed|forbidden/iu.test(error.message))
  );
};

const judge = (checks: TelnyxReadinessCheck[]): CheckResult => {
  const live = checks.filter(({ id }) => LIVE.has(id));
  const failing = live.filter(({ status }) => status !== "pass");
  const observed = { failing: failing.map(({ id }) => id) };
  if (failing.length === 0)
    return {
      message:
        "Telnyx has the Messaging Profile enabled and sending to the app",
      observed,
      status: "pass",
    };
  return {
    message: `Telnyx setup is incomplete: ${failing
      .map(({ detail }) => detail.charAt(0).toLowerCase() + detail.slice(1))
      .join("; ")}`,
    observed,
    status: "fail",
  };
};

export const createTelnyxReadinessHealthCheck = (
  options: TelnyxReadinessHealthOptions,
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
      const report = await inspectTelnyxMessagingReadiness({
        // Launch attestations are left out of the verdict.
        assertions: {
          carrierRegistrationApproved: true,
          consentPolicyInstalled: true,
          durableInboxInstalled: true,
          optOutWorkflowTested: true,
          rcsAgentApproved: true,
        },
        client: options.client,
        messagingProfileId: options.messagingProfileId,
        ...(options.rcsAgentId === undefined
          ? {}
          : { rcsAgentId: options.rcsAgentId }),
        webhookUrl: options.webhookUrl,
      });
      return judge(report.checks);
    } catch (error) {
      cached.keepMs = Math.min(cacheMs, MINUTE);
      if (credentialsRefused(error))
        return {
          message: "Telnyx refuses the app's credentials",
          observed: { failing: ["credentials"] },
          status: "fail",
        };
      return {
        message: "Can't read the Telnyx setup right now",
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
        "Whether the Telnyx Messaging Profile is still enabled and sends its webhooks to the app. When it fails, delivery receipts, replies and opt-outs stop arriving.",
      title: "Telnyx setup",
      ...options.describe,
      audience: options.describe?.audience ?? "team",
      source: SOURCE,
    },
    kind: "readiness",
    name: options.name ?? "telnyx_readiness",
    timeoutMs: 10_000,
  };
};
