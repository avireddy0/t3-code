import type { HostResourcesSnapshot } from "@t3tools/contracts";

export interface LoadBalancedCandidate {
  readonly environmentId: string;
  readonly resources: HostResourcesSnapshot | null;
  /** Client receipt time avoids comparing clocks on different machines. */
  readonly receivedAt?: number | undefined;
  readonly weight: number;
}

const ELEVATED_PRESSURE_MULTIPLIER = 0.25;
const MAX_LOAD_PER_CPU = 2.0;

/** Callers supply only connected machines hosting the project and selected provider. */
export function chooseLoadBalancedEnvironment(
  candidates: ReadonlyArray<LoadBalancedCandidate>,
  now: number,
): string | null {
  let selected: string | null = null;
  let bestScore = 0;
  for (const { environmentId, resources, receivedAt, weight } of candidates) {
    const sampledAt = receivedAt ?? resources?.sampledAt ?? 0;
    if (
      !resources ||
      !Number.isFinite(weight) ||
      weight <= 0 ||
      now - sampledAt > 15_000 ||
      sampledAt > now + 5_000 ||
      resources.cpuUtilization === null ||
      resources.cpuUtilization >= 0.95 ||
      resources.totalMemoryBytes <= 0 ||
      resources.cpuCount <= 0
    ) {
      continue;
    }
    const pressure = resources.pressure;
    const psiCalm = pressure !== undefined && pressure.cpu === "none" && pressure.io === "none";
    if (
      pressure?.io === "severe" ||
      pressure?.cpu === "severe" ||
      pressure?.memory === "severe" ||
      pressure?.disk === "severe" ||
      (!psiCalm && (resources.loadPerCpu ?? 0) >= MAX_LOAD_PER_CPU)
    ) {
      continue;
    }
    const memoryAvailable = resources.availableMemoryBytes / resources.totalMemoryBytes;
    if (memoryAvailable <= 0.05) continue;
    const elevated =
      pressure?.io === "elevated" ||
      pressure?.cpu === "elevated" ||
      pressure?.memory === "elevated" ||
      pressure?.disk === "elevated";
    const pressureMultiplier = elevated ? ELEVATED_PRESSURE_MULTIPLIER : 1;
    const activeThreads = Math.max(0, resources.activeThreadCount ?? 0);
    const slotDamping = 1 / (1 + activeThreads);
    const score =
      weight *
      resources.cpuCount *
      (1 - resources.cpuUtilization) *
      memoryAvailable *
      pressureMultiplier *
      slotDamping;
    if (score > bestScore) {
      selected = environmentId;
      bestScore = score;
    }
  }
  return selected;
}
