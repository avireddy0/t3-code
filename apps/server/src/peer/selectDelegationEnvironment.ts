import type { EnvironmentId, HostResourcesSnapshot } from "@t3tools/contracts";
import { chooseLoadBalancedEnvironment } from "@t3tools/shared/loadBalancing";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const DEFAULT_PROBE_TIMEOUT = Duration.seconds(2);
const DEFAULT_LOCAL_WEIGHT = 50;
const DEFAULT_PEER_WEIGHT = 0;

export interface SelectDelegationEnvironmentInput<E = never> {
  /** Explicit caller target; returned immediately when provided. */
  readonly requestedEnvironmentId?: EnvironmentId | undefined;
  readonly localEnvironmentId: EnvironmentId;
  readonly peerEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly enabled: boolean;
  readonly weights?: Readonly<Record<string, number>> | undefined;
  readonly readResources: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<HostResourcesSnapshot | null, E>;
  readonly probeTimeout?: Duration.Input | undefined;
}

/**
 * Selects an optimal environment for delegated work when `requestedEnvironmentId`
 * is omitted and server-side load balancing is enabled. Peers without an explicit
 * positive weight default to 0 (excluded). Falls back safely to
 * `localEnvironmentId` on timeout, probe failure, or when no candidate qualifies.
 */
export const selectDelegationEnvironment = Effect.fn("selectDelegationEnvironment")(function* <E>(
  input: SelectDelegationEnvironmentInput<E>,
): Effect.fn.Return<EnvironmentId> {
  if (input.requestedEnvironmentId !== undefined) {
    return input.requestedEnvironmentId;
  }
  if (!input.enabled || input.peerEnvironmentIds.length === 0) {
    return input.localEnvironmentId;
  }
  const eligiblePeers = input.peerEnvironmentIds.filter(
    (id) => id !== input.localEnvironmentId && (input.weights?.[id] ?? DEFAULT_PEER_WEIGHT) > 0,
  );
  if (eligiblePeers.length === 0) {
    return input.localEnvironmentId;
  }
  const probeTimeout = input.probeTimeout ?? DEFAULT_PROBE_TIMEOUT;
  const environmentIds = [...new Set([input.localEnvironmentId, ...eligiblePeers])];
  const candidates = yield* Effect.forEach(
    environmentIds,
    (environmentId) =>
      input.readResources(environmentId).pipe(
        Effect.timeoutOption(probeTimeout),
        Effect.orElseSucceed(() => Option.none<HostResourcesSnapshot | null>()),
        Effect.flatMap((result) =>
          Clock.currentTimeMillis.pipe(
            Effect.map((receivedAt) => ({
              environmentId,
              resources: Option.getOrNull(result),
              receivedAt,
              weight:
                input.weights?.[environmentId] ??
                (environmentId === input.localEnvironmentId
                  ? DEFAULT_LOCAL_WEIGHT
                  : DEFAULT_PEER_WEIGHT),
            })),
          ),
        ),
      ),
    { concurrency: "unbounded" },
  );
  const evaluatedAt = yield* Clock.currentTimeMillis;
  const chosen = chooseLoadBalancedEnvironment(candidates, evaluatedAt);
  return chosen === null ? input.localEnvironmentId : (chosen as EnvironmentId);
});
