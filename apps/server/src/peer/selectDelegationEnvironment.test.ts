import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, type HostResourcesSnapshot } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { selectDelegationEnvironment } from "./selectDelegationEnvironment.ts";

const local = EnvironmentId.make("env-local");
const peerA = EnvironmentId.make("env-peer-a");
const peerB = EnvironmentId.make("env-peer-b");

const snapshot = (
  now: number,
  overrides: Partial<HostResourcesSnapshot> = {},
): HostResourcesSnapshot => ({
  sampledAt: now,
  cpuUtilization: 0.2,
  cpuCount: 8,
  availableMemoryBytes: 8_000,
  totalMemoryBytes: 16_000,
  ...overrides,
});

describe("selectDelegationEnvironment", () => {
  it.effect("returns requested environmentId immediately without probing", () =>
    Effect.gen(function* () {
      let probes = 0;
      const selected = yield* selectDelegationEnvironment({
        requestedEnvironmentId: peerA,
        localEnvironmentId: local,
        peerEnvironmentIds: [peerA, peerB],
        enabled: true,
        readResources: () => {
          probes++;
          return Effect.succeed(null);
        },
      });
      expect(selected).toBe(peerA);
      expect(probes).toBe(0);
    }),
  );

  it.effect("returns local host immediately when load balancing is disabled", () =>
    Effect.gen(function* () {
      let probes = 0;
      const selected = yield* selectDelegationEnvironment({
        localEnvironmentId: local,
        peerEnvironmentIds: [peerA, peerB],
        enabled: false,
        weights: { [local]: 50, [peerA]: 50, [peerB]: 50 },
        readResources: () => {
          probes++;
          return Effect.succeed(null);
        },
      });
      expect(selected).toBe(local);
      expect(probes).toBe(0);
    }),
  );

  it.effect("returns local host immediately when there are no linked peers", () =>
    Effect.gen(function* () {
      let probes = 0;
      const selected = yield* selectDelegationEnvironment({
        localEnvironmentId: local,
        peerEnvironmentIds: [],
        enabled: true,
        readResources: () => {
          probes++;
          return Effect.succeed(null);
        },
      });
      expect(selected).toBe(local);
      expect(probes).toBe(0);
    }),
  );

  it.effect("routes away from a severely pressured local host to the healthiest peer", () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const byEnv: Record<string, HostResourcesSnapshot> = {
        [local]: snapshot(now, {
          pressure: { cpu: "none", io: "severe", memory: "none" },
        }),
        [peerA]: snapshot(now, { cpuUtilization: 0.7, activeThreadCount: 2 }),
        [peerB]: snapshot(now, { cpuUtilization: 0.1, activeThreadCount: 0 }),
      };
      const selected = yield* selectDelegationEnvironment({
        localEnvironmentId: local,
        peerEnvironmentIds: [peerA, peerB],
        enabled: true,
        weights: { [local]: 50, [peerA]: 50, [peerB]: 50 },
        readResources: (id) => Effect.succeed(byEnv[id] ?? null),
      });
      expect(selected).toBe(peerB);
    }),
  );

  it.effect("excludes peers without an explicit positive weight (default-deny 0)", () =>
    Effect.gen(function* () {
      let probes = 0;
      const now = yield* Clock.currentTimeMillis;
      const selected = yield* selectDelegationEnvironment({
        localEnvironmentId: local,
        peerEnvironmentIds: [peerA, peerB],
        enabled: true,
        readResources: (id) => {
          probes++;
          return Effect.succeed(
            snapshot(now, {
              pressure: {
                cpu: "none",
                io: id === local ? "severe" : "none",
                memory: "none",
              },
            }),
          );
        },
      });
      expect(selected).toBe(local);
      expect(probes).toBe(0);
    }),
  );

  it.effect("keeps work local when the local host is healthier or weighted higher", () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const byEnv: Record<string, HostResourcesSnapshot> = {
        [local]: snapshot(now, { cpuUtilization: 0.2 }),
        [peerA]: snapshot(now, { cpuUtilization: 0.2 }),
      };
      const selected = yield* selectDelegationEnvironment({
        localEnvironmentId: local,
        peerEnvironmentIds: [peerA],
        enabled: true,
        weights: { [local]: 80, [peerA]: 20 },
        readResources: (id) => Effect.succeed(byEnv[id] ?? null),
      });
      expect(selected).toBe(local);
    }),
  );

  it.effect("ignores a hanging peer after probeTimeout and still picks a healthy peer", () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const fiber = yield* Effect.forkChild(
        selectDelegationEnvironment({
          localEnvironmentId: local,
          peerEnvironmentIds: [peerA, peerB],
          enabled: true,
          weights: { [local]: 50, [peerA]: 50, [peerB]: 50 },
          probeTimeout: "2 seconds",
          readResources: (id) => {
            if (id === peerA) return Effect.never;
            if (id === local) {
              return Effect.succeed(snapshot(now, { loadPerCpu: 2.5 }));
            }
            return Effect.succeed(snapshot(now, { cpuUtilization: 0.15 }));
          },
        }),
      );
      yield* TestClock.adjust("2 seconds");
      const selected = yield* Fiber.join(fiber);
      expect(selected).toBe(peerB);
    }),
  );

  it.effect(
    "falls back to local host when all probes fail, time out, or return ineligible hosts",
    () =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const failed = yield* selectDelegationEnvironment({
          localEnvironmentId: local,
          peerEnvironmentIds: [peerA, peerB],
          enabled: true,
          weights: { [local]: 50, [peerA]: 50, [peerB]: 50 },
          readResources: () => Effect.fail("unreachable" as const),
        });
        expect(failed).toBe(local);

        const ineligible = yield* selectDelegationEnvironment({
          localEnvironmentId: local,
          peerEnvironmentIds: [peerA, peerB],
          enabled: true,
          weights: { [local]: 50, [peerA]: 50, [peerB]: 50 },
          readResources: (id) =>
            Effect.succeed(
              snapshot(now, {
                pressure: {
                  cpu: id === peerA ? "severe" : "none",
                  io: id === peerB ? "severe" : "none",
                  memory: id === local ? "severe" : "none",
                },
              }),
            ),
        });
        expect(ineligible).toBe(local);
      }),
  );
});
