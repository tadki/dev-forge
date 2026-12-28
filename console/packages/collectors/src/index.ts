import type { Collector } from './core/types.js';
import { claudeGlobalCollector } from './platforms/claude-code/claude-global.js';
import { claudeProjectsCollector } from './platforms/claude-code/claude-projects.js';
import { devforgeHooksCollector } from './scan/sources/devforge-hooks.js';
import { devforgeFirelogCollector } from './scan/sources/devforge-firelog.js';
import { devforgeAutopilotsCollector } from './scan/sources/devforge-autopilots.js';
import { devforgeLaunchCollector } from './scan/sources/devforge-launch.js';
import { devforgeAdaptersCollector } from './scan/sources/devforge-adapters.js';
import { devforgePatchesCollector } from './scan/sources/devforge-patches.js';
import { devforgeProjectionsCollector } from './scan/sources/devforge-projections.js';
import { devforgeShadowCollector } from './scan/sources/devforge-shadow.js';
import { multicaCollector } from './platforms/multica/multica.js';
import { servicesCollector } from './scan/sources/services.js';
import { healthCollector } from './scan/sources/health.js';
import { sessionsCollector } from './scan/sources/sessions.js';

export const builtinCollectors: Collector[] = [
  claudeGlobalCollector,
  claudeProjectsCollector,
  devforgeHooksCollector,
  devforgeFirelogCollector,
  devforgeAutopilotsCollector,
  devforgeLaunchCollector,
  devforgeAdaptersCollector,
  devforgePatchesCollector,
  devforgeProjectionsCollector,
  devforgeShadowCollector,
  multicaCollector,
  servicesCollector,
  healthCollector,
  sessionsCollector,
];

export * from './core/types.js';
export * from './core/config.js';
export * from './core/redact.js';
export * from './core/util.js';
export * from './store/registry.js';
export * from './core/effective.js';
export { fixtureCollector } from './scan/sources/fixture.js';
export { servicesCollector } from './scan/sources/services.js';
export { devforgeLaunchCollector } from './scan/sources/devforge-launch.js';
export { parseFirelogLine } from './scan/sources/devforge-firelog.js';
export { loadExternalCollectors } from './scan/external.js';

export { loadRegistryEntries, applyRegistryOverlay, matchesRegistryEntry, editRegistryPlatforms } from './store/overlay.js';
export type { RegistryEntry, RegistryMatch, LoadedRegistry } from './store/overlay.js';
export { syncFirstPartyStore, loadFirstPartyStore, writeStoreRecord, storeFileName } from './store/first-party-store.js';
export { loadProjectionLinks, saveProjectionLinks, upsertLink, markLinkLost, reconcileProjectionLinks } from './store/projection-links.js';
export type { ProjectionLink, LinksFile } from './store/projection-links.js';
export type { StoreSyncResult, StoreRecord, LoadedStore } from './store/first-party-store.js';
export { contentFingerprint, isTruthKind, TRUTH_KINDS, kindFileShape, wrappedFiles } from './core/store-content.js';
export type { KindFileShape } from './core/store-content.js';
export {
  REF_SLOTS,
  refsOfAsset,
  refsOfWrappedContent,
  resolveRef,
  deriveRefRelations,
  checkRegistryRefs,
} from './core/refs.js';
export type { RefResolution, RefResolutionStatus, RegistryRefEntry } from './core/refs.js';
export { splitDiff } from './core/split-diff.js';
export type { SplitRow } from './core/split-diff.js';
export { loadPlatforms, resolvePlatform, resolveWriteChannel, buildPlatformsView, DEFAULT_PLATFORMS } from './platforms/contract.js';
export type {
  PlatformDef,
  PlatformWrite,
  PlatformRead,
  PlatformKindDef,
  ResolvedWrite,
  LoadedPlatforms,
  PlatformAssetLite,
  PlatformKindView,
  PlatformView,
  PlatformsUnadapted,
  PlatformsView,
} from './platforms/contract.js';
export { getAdapter, registeredAdapters, manualApplyNote } from './platforms/adapter.js';
export type { PlatformAdapter, PlanWriteOpts, WritePlan, WriteChannelTarget, AdapterWriteStep, AdapterContentRef } from './platforms/adapter.js';
export { planWrite, planFileWrite, defaultContentField } from './platforms/plan.js';
export {
  clipOutput,
  writeFileWithBackup,
  resolveContent,
  runCommandWithContent,
  rewriteStoreRecord,
  trashStoreRecord,
} from './platforms/executors.js';
export type { CommandDeps, CommandOutcome } from './platforms/executors.js';
export { MULTICA_PREFIX_MARK, extractAgentInstructions, spliceAgentInstructions } from './platforms/multica/multica.js';
export { buildReconcileReport, reconcileDiagnostics } from './scan/reconcile.js';
export { confirmDeclare, appendDeclaration } from './scan/declare.js';
export type { DeclareTarget, DeclareConfirm, DeclareDeclaration } from './scan/declare.js';
export type {
  ReconcileAction,
  ReconcileCopy,
  ReconcileDirection,
  ReconcileItem,
  ReconcileItemType,
  ReconcileOpts,
  ReconcileReport,
  WriteStep,
  ContentRef,
} from './scan/reconcile.js';
export {
  loadCompositionRegistry,
  peelMember,
  resolveComposition,
  projectionDirFor,
  memberFileSet,
  fileUsageIndex,
  isSharedMember,
  declaredPlatforms,
  primaryPlatform,
} from './store/composition.js';
export type {
  CompositionEntry,
  CompositionRegistry,
  CompositionMember,
  ResolvedComposition,
  MemberFileSetOptions,
} from './store/composition.js';
