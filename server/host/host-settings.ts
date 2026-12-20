import {
  autoRecallEnabled, roomMemoryCaptureEnabled, showToolCallsEnabled, skillAuthoringEnabled, skillReviewSteps,
  type AppConfig, cacheKeepWarmSettings, localVmIdleTimeoutMinutes, localVmMaxInstances,
  localVmMode, localVmPreservesInstalledApps, mcpCallTimeoutMinutes, roomTurnTimeoutMinutes,
  threadEventLogMaxBytes, threadEventLogRetentionDays,
} from "../config.ts";

export function hostSettings(cfg: AppConfig, hostedModels: boolean, maxConcurrentPerBot: number) {
  const eventLogMaxBytes = threadEventLogMaxBytes(cfg);
  const eventLogRetentionDays = threadEventLogRetentionDays(cfg);
  return {
    budgets: {
      ...(cfg.budgets?.monthlyUsd !== undefined ? { monthlyUsd: cfg.budgets.monthlyUsd } : {}),
      ...(cfg.budgets?.warnAtPercent !== undefined ? { warnAtPercent: cfg.budgets.warnAtPercent } : {}),
    },
    billing: { currency: cfg.billing?.currency ?? "USD", prices: cfg.billing?.prices ?? {} },
    rooms: { turnTimeoutMinutes: roomTurnTimeoutMinutes(cfg) },
    mcp: { callTimeoutMinutes: mcpCallTimeoutMinutes(cfg) },
    chatUpdates: hostedModels ? undefined : cfg.chatUpdates ?? { enabled: false },
    smartVoice: hostedModels ? undefined : cfg.smartVoice ?? { enabled: false },
    newBots: cfg.newBots?.effort ? { effort: cfg.newBots.effort } : {},
    threads: {
      maxConcurrentPerBot,
      ...(eventLogMaxBytes !== null ? { eventLogMaxBytes } : {}),
      ...(eventLogRetentionDays !== null ? { eventLogRetentionDays } : {}),
    },
    localVm: {
      mode: localVmMode(cfg),
      maxInstances: localVmMaxInstances(cfg),
      idleTimeoutMinutes: localVmIdleTimeoutMinutes(cfg),
      preserveInstalledApps: localVmPreservesInstalledApps(cfg),
    },
    onboarding: {
      completedAt: cfg.onboarding?.completedAt ?? "",
      version: cfg.onboarding?.version ?? 0,
      reelSeen: cfg.onboarding?.reelSeen === true,
      hintsSeen: cfg.onboarding?.hintsSeen ?? [],
      ...(cfg.onboarding?.firstTurnAt ? { firstTurnAt: cfg.onboarding.firstTurnAt } : {}),
    },
    cacheKeepWarm: cacheKeepWarmSettings(cfg),
    computerName: cfg.computerName ?? "",
    everyBotRules: cfg.everyBotRules ?? "",
    automaticRecovery: cfg.automaticRecovery ?? { enabled: false },
    signIn: { admins: cfg.signIn?.admins ?? [], members: cfg.signIn?.members ?? [] },
  };
}

export function configuredFeatures(cfg: AppConfig) {
  return {
    skillAuthoring: skillAuthoringEnabled(cfg),
    skillReview: cfg.features?.skillReview === true,
    skillReviewSteps: skillReviewSteps(cfg),
    showToolCalls: showToolCallsEnabled(cfg),
    autoRecall: autoRecallEnabled(cfg),
    roomMemoryCapture: roomMemoryCaptureEnabled(cfg),
  };
}
