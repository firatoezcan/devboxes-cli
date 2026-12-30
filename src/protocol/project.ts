export const managedRegions = ["eu"] as const;

export const managedRegionNames = { eu: "EU" } as const satisfies Record<
  (typeof managedRegions)[number],
  string
>;

export const machineSizes = ["medium", "large", "xl"] as const;

export const managedMachineSize = "medium";

export const machineSizeResources = {
  medium: { cpus: 4, memoryBytes: 8 * 1024 ** 3 },
  large: { cpus: 8, memoryBytes: 16 * 1024 ** 3 },
  xl: { cpus: 16, memoryBytes: 32 * 1024 ** 3 },
} as const satisfies Record<(typeof machineSizes)[number], { cpus: number; memoryBytes: number }>;

export const machineSizeNames = {
  medium: "Medium",
  large: "Large",
  xl: "XL",
} as const satisfies Record<(typeof machineSizes)[number], string>;

export const machineResources = (machineSize: (typeof machineSizes)[number]) =>
  `${machineSizeResources[machineSize].cpus} vCPU, ${machineSizeResources[machineSize].memoryBytes / 1024 ** 3} GB`;

export const machineSizeUnits = (machineSize: (typeof machineSizes)[number]) =>
  machineSizeResources[machineSize].cpus / machineSizeResources.medium.cpus;

export const freeRunnerSlots = 3;

export const managedMachineLifetimeMs = 12 * 60 * 60_000;
