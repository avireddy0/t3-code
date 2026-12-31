import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, type McpInvocationScope } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as RemoteDelegation from "./RemoteDelegation.ts";

const local = EnvironmentId.make("env-local");
const cloud = EnvironmentId.make("env-cloud");
const readOnlyPeer = EnvironmentId.make("env-readonly");
const unreachablePeer = EnvironmentId.make("env-down");

const scope = {
  environmentId: local,
} as McpInvocationScope;

const makeHarness = (opts: {
  readonly enabled: boolean;
  readonly weights?: Record<string, number>;
  readonly localCpu?: number;
  readonly localIoPressure?: "none" | "elevated" | "severe";
  readonly remoteCall?: (envId: EnvironmentId) => Effect.Effect<unknown, unknown>;
}) => {
  const probed: EnvironmentId[] = [];
  const layer = RemoteDelegation.layer.pipe(
    Layer.provide(
      Layer.mock(PeerForwarding.PeerForwarding)({
        call: (_scope, _tool, envId) => {
          probed.push(envId);
          if (opts.remoteCall) return opts.remoteCall(envId) as never;
          return Effect.succeed({
            environmentId: envId,
            machine: {
              pressure: { memory: "none", cpu: "none", io: "none", disk: "none" },
              cpuCount: 16,
              cpuUsedPercent: 5,
              memoryAvailableGb: 56,
              memoryTotalGb: 64,
              diskFreeGb: 200,
            },
          }) as never;
        },
      }),
    ),
    Layer.provide(
      Layer.mock(PeerLinks.PeerLinks)({
        list: Effect.succeed([
          {
            environmentId: cloud,
            label: "cloud",
            status: "reachable",
            access: "full-access",
            expiresAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
            lastError: null,
          },
          {
            environmentId: readOnlyPeer,
            label: "ro",
            status: "reachable",
            access: "read-only",
            expiresAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
            lastError: null,
          },
          {
            environmentId: unreachablePeer,
            label: "down",
            status: "unreachable",
            access: "full-access",
            expiresAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
            lastError: "timeout",
          },
        ] as never),
      }),
    ),
    Layer.provide(
      Layer.mock(HostResources.HostResources)({
        read: Clock.currentTimeMillis.pipe(
          Effect.map((sampledAt) => ({
            sampledAt,
            cpuUtilization: opts.localCpu ?? 0.5,
            cpuCount: 8,
            availableMemoryBytes: 8e9,
            totalMemoryBytes: 16e9,
            diskFreeBytes: 100e9,
            diskTotalBytes: 200e9,
          })),
        ),
        readPressure: Effect.succeed({
          memory: "none",
          cpu: "none",
          io: opts.localIoPressure ?? "none",
          disk: "none",
          diskFreeBytes: null,
          heaviestAgents: [],
        }),
      }),
    ),
    Layer.provide(
      ServerSettings.layerTest({
        delegationLoadBalancingEnabled: opts.enabled,
        delegationLoadBalancingWeights: opts.weights ?? {},
      }),
    ),
    Layer.provide(
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(local),
      }),
    ),
    Layer.provide(Layer.mock(ProviderRegistry.ProviderRegistry)({})),
    Layer.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
    Layer.provide(Layer.mock(ProjectionStore.ProjectionStoreV2)({})),
    Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
    Layer.provide(Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({})),
    Layer.provide(NodeCrypto.layer),
  );
  return { layer, probed };
};

describe("RemoteDelegation.selectEnvironment", () => {
  it.effect("returns undefined (local) without probing when disabled", () => {
    const { layer, probed } = makeHarness({ enabled: false });
    return Effect.gen(function* () {
      const remote = yield* RemoteDelegation.RemoteDelegation;
      const picked = yield* remote.selectEnvironment(scope, undefined);
      expect(picked).toBeUndefined();
      expect(probed).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("returns explicit requestedEnvironmentId immediately without probing", () => {
    const { layer, probed } = makeHarness({ enabled: true });
    return Effect.gen(function* () {
      const remote = yield* RemoteDelegation.RemoteDelegation;
      const picked = yield* remote.selectEnvironment(scope, cloud);
      expect(picked).toBe(cloud);
      expect(probed).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "routes to healthier reachable full-access peer and skips read-only/unreachable",
    () => {
      const { layer, probed } = makeHarness({
        enabled: true,
        localIoPressure: "severe",
      });
      return Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        const picked = yield* remote.selectEnvironment(scope, undefined);
        expect(picked).toBe(cloud);
        expect(probed).toEqual([cloud]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("falls back cleanly to local (undefined) when peer probe fails", () => {
    const { layer, probed } = makeHarness({
      enabled: true,
      localCpu: 0.2,
      remoteCall: () => Effect.fail({ code: "unavailable", message: "timeout" }),
    });
    return Effect.gen(function* () {
      const remote = yield* RemoteDelegation.RemoteDelegation;
      const picked = yield* remote.selectEnvironment(scope, undefined);
      expect(picked).toBeUndefined();
      expect(probed).toEqual([cloud]);
    }).pipe(Effect.provide(layer));
  });
});
