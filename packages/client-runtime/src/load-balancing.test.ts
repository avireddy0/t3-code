import type { HostResourcesSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { chooseLoadBalancedEnvironment } from "./load-balancing.ts";

describe("chooseLoadBalancedEnvironment", () => {
  const now = 100_000;
  const base: HostResourcesSnapshot = {
    sampledAt: now,
    cpuUtilization: 0.2,
    cpuCount: 8,
    availableMemoryBytes: 8_000,
    totalMemoryBytes: 16_000,
  };

  it("keeps backwards compatibility when optional telemetry fields are omitted", () => {
    expect(
      chooseLoadBalancedEnvironment(
        [
          { environmentId: "legacy-a", resources: base, weight: 1 },
          {
            environmentId: "legacy-b",
            resources: { ...base, cpuUtilization: 0.5 },
            weight: 1,
          },
        ],
        now,
      ),
    ).toBe("legacy-a");
  });

  it("hard-excludes candidates with severe cpu, io, memory, or disk pressure", () => {
    expect(
      chooseLoadBalancedEnvironment(
        [
          {
            environmentId: "severe-io",
            resources: { ...base, pressure: { cpu: "none", io: "severe", memory: "none" } },
            weight: 10,
          },
          {
            environmentId: "severe-cpu",
            resources: { ...base, pressure: { cpu: "severe", io: "none", memory: "none" } },
            weight: 10,
          },
          {
            environmentId: "severe-memory",
            resources: { ...base, pressure: { cpu: "none", io: "none", memory: "severe" } },
            weight: 10,
          },
          {
            environmentId: "severe-disk",
            resources: {
              ...base,
              pressure: { cpu: "none", io: "none", memory: "none", disk: "severe" },
            },
            weight: 10,
          },
        ],
        now,
      ),
    ).toBeNull();
  });

  it("hard-excludes loadPerCpu >= 2.0 when PSI is absent or pressured, not when PSI is calm", () => {
    expect(
      chooseLoadBalancedEnvironment(
        [
          {
            environmentId: "overloaded-exact",
            resources: { ...base, loadPerCpu: 2.0 },
            weight: 10,
          },
          {
            environmentId: "overloaded-high",
            resources: {
              ...base,
              loadPerCpu: 3.5,
              pressure: { cpu: "elevated", io: "none", memory: "none" },
            },
            weight: 10,
          },
        ],
        now,
      ),
    ).toBeNull();

    expect(
      chooseLoadBalancedEnvironment(
        [
          {
            environmentId: "calm-psi-d-state",
            resources: {
              ...base,
              loadPerCpu: 2.5,
              pressure: { cpu: "none", io: "none", memory: "none" },
            },
            weight: 1,
          },
          {
            environmentId: "overloaded",
            resources: { ...base, loadPerCpu: 2.0 },
            weight: 10,
          },
        ],
        now,
      ),
    ).toBe("calm-psi-d-state");
  });

  it("treats null loadPerCpu (e.g. Windows) as unpenalized", () => {
    expect(
      chooseLoadBalancedEnvironment(
        [{ environmentId: "windows-host", resources: { ...base, loadPerCpu: null }, weight: 1 }],
        now,
      ),
    ).toBe("windows-host");
  });

  it("applies a 0.25 multiplier when any pressure dimension is elevated", () => {
    // Calm score with cpuCount 3 = 3 * 0.8 * 0.5 = 1.2
    // Elevated score with cpuCount 8 = 8 * 0.8 * 0.5 * 0.25 = 0.8
    expect(
      chooseLoadBalancedEnvironment(
        [
          {
            environmentId: "elevated-io",
            resources: {
              ...base,
              cpuCount: 8,
              pressure: { cpu: "none", io: "elevated", memory: "none" },
            },
            weight: 1,
          },
          {
            environmentId: "calm-smaller",
            resources: {
              ...base,
              cpuCount: 3,
              pressure: { cpu: "none", io: "none", memory: "none" },
            },
            weight: 1,
          },
        ],
        now,
      ),
    ).toBe("calm-smaller");

    // Elevated score with cpuCount 8 = 0.8 vs calm score with cpuCount 4 = 1.6 -> calm wins.
    // Multiple elevated dimensions still apply 0.25 once (not 0.25^3):
    // cpuCount 12 elevated = 12 * 0.8 * 0.5 * 0.25 = 1.2 > calm cpuCount 2 = 0.8.
    expect(
      chooseLoadBalancedEnvironment(
        [
          {
            environmentId: "multi-elevated",
            resources: {
              ...base,
              cpuCount: 12,
              pressure: { cpu: "elevated", io: "elevated", memory: "elevated" },
            },
            weight: 1,
          },
          {
            environmentId: "calm-tiny",
            resources: {
              ...base,
              cpuCount: 2,
              pressure: { cpu: "none", io: "none", memory: "none" },
            },
            weight: 1,
          },
        ],
        now,
      ),
    ).toBe("multi-elevated");
  });

  it("applies active-thread slot damping 1 / (1 + max(0, activeThreadCount))", () => {
    // busy-threads: 8 * 0.8 * 0.5 * (1 / (1 + 3)) = 0.8
    // idle-threads: 4 * 0.8 * 0.5 * (1 / (1 + 0)) = 1.6
    expect(
      chooseLoadBalancedEnvironment(
        [
          {
            environmentId: "busy-threads",
            resources: { ...base, activeThreadCount: 3 },
            weight: 1,
          },
          {
            environmentId: "idle-threads",
            resources: { ...base, cpuCount: 4, activeThreadCount: 0 },
            weight: 1,
          },
        ],
        now,
      ),
    ).toBe("idle-threads");

    // Negative activeThreadCount is clamped to 0 (no score boost above 1x).
    expect(
      chooseLoadBalancedEnvironment(
        [
          {
            environmentId: "negative-threads",
            resources: { ...base, cpuCount: 4, activeThreadCount: -5 },
            weight: 1,
          },
          {
            environmentId: "normal",
            resources: { ...base, cpuCount: 5, activeThreadCount: 0 },
            weight: 1,
          },
        ],
        now,
      ),
    ).toBe("normal");
  });
});
