import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as RemoteDelegation from "./RemoteDelegation.ts";

const local = EnvironmentId.make("env-local");
const cloud = EnvironmentId.make("env-cloud");
const m5 = EnvironmentId.make("env-m5");
const expiredPeer = EnvironmentId.make("env-expired");
const readOnlyPeer = EnvironmentId.make("env-readonly");
const projectId = ProjectId.make("proj-1");
const inheritedInstance = ProviderInstanceId.make("inst-claude");
const inheritedModel = "claude-opus-5-6";
const repoKey = "github.com/envision/test-repo";

const scope = {
  environmentId: local,
  requestNamespace: "ns-1",
  thread: { threadId: ThreadId.make("thread-1") },
} as McpInvocationContext.McpInvocationScope;

const baseContext = (
  overrides: Partial<RemoteDelegation.DelegateAutoSelectContext> = {},
): RemoteDelegation.DelegateAutoSelectContext => ({
  parentProjectId: projectId,
  localCheckoutClean: true,
  inheritedInstanceId: inheritedInstance,
  inheritedModel,
  weights: { [local]: 50, [cloud]: 100 },
  ...overrides,
});

const makeHarness = (opts: {
  readonly canonicalKey?: string | null;
  readonly localCpu?: number;
  readonly localIoPressure?: "none" | "elevated" | "severe";
  readonly peerProjects?: ReadonlyArray<{ readonly canonicalKey: string }>;
  readonly peerProviders?: ReadonlyArray<{
    readonly providerInstanceId: string;
    readonly driverKind: string;
    readonly canRunChildTask: boolean;
    readonly models?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  }>;
  readonly peerDiskPressure?: "none" | "elevated" | "severe";
  readonly peerLoadPerCpu?: number | null;
  readonly peerCpuUsedPercent?: number;
  readonly extraLinks?: ReadonlyArray<Record<string, unknown>>;
  readonly beforeRemoteCall?: Effect.Effect<void>;
}) => {
  const calls: Array<{ readonly envId: EnvironmentId; readonly tool: string }> = [];
  const layer = RemoteDelegation.layer.pipe(
    Layer.provide(
      Layer.mock(PeerForwarding.PeerForwarding)({
        call: (_scope, tool, envId) => {
          calls.push({ envId, tool: tool.name });
          const response =
            tool.name === "t3_project_list"
              ? {
                  projects: (opts.peerProjects ?? [{ canonicalKey: repoKey }]).map((p, i) => ({
                    id: ProjectId.make(`remote-${i}`),
                    title: `Repo ${i}`,
                    repositoryIdentity: { canonicalKey: p.canonicalKey },
                  })),
                  nextCursor: null,
                }
              : tool.name === "orchestrator_capabilities"
                ? {
                    providers: opts.peerProviders ?? [
                      {
                        providerInstanceId: inheritedInstance,
                        driverKind: "claudeAgent",
                        canRunChildTask: true,
                        models: [{ id: inheritedModel, label: "Claude Opus 5.6", options: [] }],
                      },
                    ],
                  }
                : {
                    environmentId: envId,
                    machine: {
                      pressure: {
                        memory: "none",
                        cpu: "none",
                        io: "none",
                        disk: opts.peerDiskPressure ?? "none",
                      },
                      cpuCount: 16,
                      cpuUsedPercent: opts.peerCpuUsedPercent ?? 5,
                      memoryAvailableGb: 56,
                      memoryTotalGb: 64,
                      diskFreeGb: 200,
                      ...(opts.peerLoadPerCpu === undefined
                        ? {}
                        : { loadPerCpu: opts.peerLoadPerCpu }),
                      activeThreadCount: 0,
                    },
                  };
          return (
            opts.beforeRemoteCall
              ? opts.beforeRemoteCall.pipe(Effect.andThen(Effect.succeed(response)))
              : Effect.succeed(response)
          ) as never;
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
            expiresAt: DateTime.makeUnsafe("2035-01-01T00:00:00.000Z"),
            lastError: null,
          },
          {
            environmentId: m5,
            label: "m5",
            status: "reachable",
            access: "full-access",
            expiresAt: DateTime.makeUnsafe("2035-01-01T00:00:00.000Z"),
            lastError: null,
          },
          {
            environmentId: expiredPeer,
            label: "expired",
            status: "reachable",
            access: "full-access",
            expiresAt: DateTime.makeUnsafe("2020-01-01T00:00:00.000Z"),
            lastError: null,
          },
          {
            environmentId: readOnlyPeer,
            label: "ro",
            status: "reachable",
            access: "read-only",
            expiresAt: DateTime.makeUnsafe("2035-01-01T00:00:00.000Z"),
            lastError: null,
          },
          ...(opts.extraLinks ?? []),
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
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(local),
      }),
    ),
    Layer.provide(Layer.mock(ProviderRegistry.ProviderRegistry)({})),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        listActiveShellIndex: () => Effect.succeed([]),
      }),
    ),
    Layer.provide(Layer.mock(ProjectionStore.ProjectionStoreV2)({})),
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        getById: () => Effect.succeedSome({ id: projectId, workspaceRoot: "/repo" } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
        resolve: () =>
          Effect.succeed(
            opts.canonicalKey === null
              ? null
              : ({ canonicalKey: opts.canonicalKey ?? repoKey } as never),
          ),
      }),
    ),
    Layer.provide(NodeCrypto.layer),
  );
  return { layer, calls };
};

describe("RemoteDelegation.selectEnvironment", () => {
  it.effect("stays local without probing when checkout is dirty or lacks a repo identity", () => {
    const dirty = makeHarness({});
    const noRepo = makeHarness({ canonicalKey: null });
    return Effect.gen(function* () {
      const a = yield* Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        return yield* remote.selectEnvironment(
          scope,
          undefined,
          baseContext({ localCheckoutClean: false }),
        );
      }).pipe(Effect.provide(dirty.layer));
      const b = yield* Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        return yield* remote.selectEnvironment(scope, undefined, baseContext());
      }).pipe(Effect.provide(noRepo.layer));
      expect(a).toBeUndefined();
      expect(b).toBeUndefined();
      expect(dirty.calls).toEqual([]);
      expect(noRepo.calls).toEqual([]);
    });
  });

  it.effect("enforces explicit positive weights (default-deny 0) and skips expired links", () => {
    const { layer, calls } = makeHarness({ localIoPressure: "severe" });
    return Effect.gen(function* () {
      yield* TestClock.setTime(
        DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-31T00:00:00.000Z")),
      );
      const remote = yield* RemoteDelegation.RemoteDelegation;
      // Neither m5 nor expiredPeer is allowed even with local severe I/O.
      const picked = yield* remote.selectEnvironment(
        scope,
        undefined,
        baseContext({ weights: { [local]: 50, [expiredPeer]: 100 } }),
      );
      expect(picked).toBeUndefined();
      expect(calls).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("skips peers with missing or duplicate matching repository", () => {
    const missing = makeHarness({ peerProjects: [], localIoPressure: "severe" });
    const dup = makeHarness({
      peerProjects: [{ canonicalKey: repoKey }, { canonicalKey: repoKey }],
      localIoPressure: "severe",
    });
    return Effect.gen(function* () {
      const a = yield* Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        return yield* remote.selectEnvironment(scope, undefined, baseContext());
      }).pipe(Effect.provide(missing.layer));
      const b = yield* Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        return yield* remote.selectEnvironment(scope, undefined, baseContext());
      }).pipe(Effect.provide(dup.layer));
      expect(a).toBeUndefined();
      expect(b).toBeUndefined();
    });
  });

  it.effect("skips peers missing a runnable provider instance or matching launch pair", () => {
    const notRunnable = makeHarness({
      peerProviders: [
        {
          providerInstanceId: inheritedInstance,
          driverKind: "claudeAgent",
          canRunChildTask: false,
          models: [{ id: inheritedModel, label: "Claude Opus 5.6" }],
        },
      ],
      localIoPressure: "severe",
    });
    const wrongModel = makeHarness({
      peerProviders: [
        {
          providerInstanceId: inheritedInstance,
          driverKind: "claudeAgent",
          canRunChildTask: true,
          models: [{ id: "other-model", label: "Other Model" }],
        },
      ],
      localIoPressure: "severe",
    });
    const secondaryOnly = makeHarness({
      peerProviders: [
        {
          providerInstanceId: inheritedInstance,
          driverKind: "claudeAgent",
          canRunChildTask: true,
          models: [{ id: "other-model", label: "Other Model" }],
        },
        {
          providerInstanceId: ProviderInstanceId.make("inst-claude-2"),
          driverKind: "claudeAgent",
          canRunChildTask: true,
          models: [{ id: inheritedModel, label: "Claude Opus 5.6" }],
        },
      ],
      localIoPressure: "severe",
    });
    return Effect.gen(function* () {
      const a = yield* Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        return yield* remote.selectEnvironment(scope, undefined, baseContext());
      }).pipe(Effect.provide(notRunnable.layer));
      const b = yield* Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        return yield* remote.selectEnvironment(scope, undefined, baseContext());
      }).pipe(Effect.provide(wrongModel.layer));
      // Driver-only request resolves to inheritedInstance first; reject if only secondary has model.
      const c = yield* Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        return yield* remote.selectEnvironment(
          scope,
          undefined,
          baseContext({
            requestedDriverKind: "claudeAgent" as never,
            requestedModel: inheritedModel,
          }),
        );
      }).pipe(Effect.provide(secondaryOnly.layer));
      // Named non-inherited instance without requestedModel fails delegate() with target_required.
      const d = yield* Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        return yield* remote.selectEnvironment(
          scope,
          undefined,
          baseContext({ requestedProviderInstanceId: ProviderInstanceId.make("inst-claude-2") }),
        );
      }).pipe(Effect.provide(secondaryOnly.layer));
      expect(a).toBeUndefined();
      expect(b).toBeUndefined();
      expect(c).toBeUndefined();
      expect(d).toBeUndefined();
    });
  });

  it.effect("deduplicates concurrent selections sharing a clientRequestId", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const harness = makeHarness({
        localIoPressure: "severe",
        beforeRemoteCall: Deferred.await(gate),
      });
      const result = yield* Effect.gen(function* () {
        const remote = yield* RemoteDelegation.RemoteDelegation;
        const firstFiber = yield* Effect.forkChild(
          remote.selectEnvironment(scope, undefined, baseContext({ clientRequestId: "race-1" })),
        );
        const secondFiber = yield* Effect.forkChild(
          remote.selectEnvironment(scope, undefined, baseContext({ clientRequestId: "race-1" })),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate, undefined);
        const [first, second] = yield* Effect.all([
          Fiber.join(firstFiber),
          Fiber.join(secondFiber),
        ]);
        const projectListCalls = harness.calls.filter((c) => c.tool === "t3_project_list").length;
        return { first, second, projectListCalls };
      }).pipe(Effect.provide(harness.layer));
      expect(result.first).toBe(cloud);
      expect(result.second).toBe(cloud);
      expect(result.projectListCalls).toBe(1);
    }),
  );

  it.effect(
    "excludes peers with severe disk pressure and preserves clientRequestId affinity",
    () => {
      const severeDisk = makeHarness({ peerDiskPressure: "severe", localCpu: 0.9 });
      const healthy = makeHarness({ localIoPressure: "severe" });
      return Effect.gen(function* () {
        const diskPicked = yield* Effect.gen(function* () {
          const remote = yield* RemoteDelegation.RemoteDelegation;
          return yield* remote.selectEnvironment(scope, undefined, baseContext());
        }).pipe(Effect.provide(severeDisk.layer));
        expect(diskPicked).toBeUndefined();

        const { first, second, callCount } = yield* Effect.gen(function* () {
          const remote = yield* RemoteDelegation.RemoteDelegation;
          const first = yield* remote.selectEnvironment(
            scope,
            undefined,
            baseContext({ clientRequestId: "req-1" }),
          );
          const before = healthy.calls.length;
          const second = yield* remote.selectEnvironment(
            scope,
            undefined,
            baseContext({ clientRequestId: "req-1", localCheckoutClean: false }),
          );
          return { first, second, callCount: healthy.calls.length - before };
        }).pipe(Effect.provide(healthy.layer));
        expect(first).toBe(cloud);
        expect(second).toBe(cloud);
        expect(callCount).toBe(0);
      });
    },
  );
});
