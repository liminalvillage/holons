// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/flows
 *
 * A holon's value picture, in one place: what moved (REA events, shared
 * expenses, OpenCollective) and where its resources are allocated (the
 * interior/exterior split behind Flow Management).
 *
 * Both halves are Sankey diagrams over the same `ValueFlowTrack` shape, so
 * `layoutSankey` renders either and every surface draws identical geometry.
 *
 * Allocation is a set of RIGHTS over the fund, and `usage.ts` reads how much
 * of each right is already spent or claimed — from the expenses lens as
 * mutual credit with the holon, and from the collective's expense queue — so
 * the allocation Sankey can carry that column too.
 *
 * A recipient can be a holon with a split of its own — a member's id is their
 * personal holon's id — and `cascade.ts` follows a share down through those
 * splits, rail-agnostic: the same resolver mirrors what nested Bundles pay
 * on-chain and sizes the rights held downstream off-chain. `cascade-load.ts`
 * reads the splits it runs through off the settings lens.
 *
 * The same walk also yields the ledger behind the picture — one dated, named
 * row per thing that happened, searchable via `filterLedger` — so a reader can
 * check the diagram against the entries it was drawn from.
 *
 * Everything here is pure. The OpenCollective query lives here but the fetch
 * does not — apps own that, behind their own `/api/opencollective` route.
 */

export type {
  TrackId,
  ValueFlowGraph,
  ValueFlowLink,
  ValueFlowNode,
  ValueFlowSegment,
  ValueFlowTrack,
} from './types.js';

export {
  DEFAULT_WINDOW_DAYS,
  HUB_ID,
  buildValueFlows,
  type BuildFlowsInput,
} from './build.js';

export {
  DAY_MS,
  DEFAULT_WINDOW_PRESET,
  FLOWS_WINDOW_PRESETS,
  formatLocalDate,
  isWindowPreset,
  parseLocalDate,
  resolveWindow,
  windowFromChoice,
  windowSpanDays,
  type FlowsWindow,
  type FlowsWindowChoice,
  type FlowsWindowPreset,
  type WindowedInput,
} from './window.js';

export {
  DEFAULT_LEDGER_WINDOW_DAYS,
  buildLedger,
  filterLedger,
  foldForSearch,
  ledgerSearchText,
  ledgerTrackKey,
  sortLedger,
  summarizeLedger,
  type LedgerDirection,
  type LedgerEntry,
  type LedgerFilter,
  type LedgerResult,
  type LedgerSource,
  type LedgerTotals,
} from './ledger.js';

export {
  layoutSankey,
  nodeBreakdown,
  rolledUpNodes,
  type BreakdownRow,
  type NodeBreakdown,
  type SankeyLayout,
  type SankeyLayoutLink,
  type SankeyLayoutNode,
  type SankeyOptions,
} from './layout.js';

export {
  CHORD_OTHERS_ID,
  buildPeopleFlows,
  chordBreakdown,
  layoutChord,
  type BuildPeopleFlowsInput,
  type ChordGroup,
  type ChordLayout,
  type ChordOptions,
  type ChordRibbon,
  type PeopleFlowParty,
  type PeopleFlowTrack,
  type PeopleFlowTrackId,
} from './chord.js';

export {
  DEFAULT_ALLOCATION_CONFIG,
  allocate,
  calculateZonePercentages,
  interiorSharePercentages,
  normalizeAllocationConfig,
  normalizeInteriorShares,
  resolveInteriorMembers,
  sharesFromMembers,
  type AllocationConfig,
  type AllocationMember,
  type AllocationPartner,
  type AllocationResult,
  type AllocationSlice,
  type InteriorMode,
  type InteriorShares,
} from './allocation.js';

export {
  combinePeopleTracks,
  combineTracks,
  type CombineOptions,
} from './combine.js';

export {
  DEFAULT_CASCADE_DEPTH,
  DEFAULT_CASCADE_NODES,
  cascadeRights,
  resolveCascade,
  summarizeCascade,
  type CascadeInputs,
  type CascadeLeaf,
  type CascadeLeafReason,
  type CascadeNode,
  type CascadeResult,
  type CascadeSummary,
  type ResolveChild,
} from './cascade.js';

export {
  DEFAULT_CASCADE_CONCURRENCY,
  DEFAULT_CASCADE_HOLONS,
  childResolver,
  loadCascadeChildren,
  type LoadCascadeOptions,
  type LoadedCascade,
} from './cascade-load.js';

export {
  PASSED_SEGMENT,
  RETAINED_ID,
  UNATTRIBUTED_ID,
  USAGE_SEGMENT_KINDS,
  allocationToGraph,
  cascadeToGraph,
  partyIdOf,
  partyNodeId,
  segmentTotal,
  type AllocationGraphLabels,
  type UsageSegmentKind,
} from './allocation-graph.js';

export {
  DEFAULT_USAGE_WINDOW_DAYS,
  buildFundUsage,
  fundAccount,
  inboundTotal,
  lifetimeOf,
  lifetimeTotals,
  mergeInboundUsage,
  movedOf,
  rightsTotal,
  usageOf,
  usageTotals,
  usageUnits,
  type BuildFundUsageInput,
  type FundAccount,
  type FundAccountOtherUse,
  type FundMoved,
  type FundUsage,
  type FundPayee,
  type FundUsageParty,
  type FundUse,
  type InboundRight,
} from './usage.js';

export { SYNODIC_MONTH_DAYS, lunationAt, type Lunation } from './lunation.js';

export {
  COLLECTIVE_OVERVIEW_QUERY,
  OPENCOLLECTIVE_API_URL,
  OPEN_EXPENSE_STATUSES,
  collectiveDonateUrl,
  collectiveExpenseUrl,
  collectiveUrl,
  isValidCollectiveSlug,
  normalizeCollectiveSlug,
  parseOpenCollectiveResponse,
  type OpenCollectiveExpense,
  type OpenCollectiveSnapshot,
  type OpenCollectiveTransaction,
} from './opencollective.js';

export {
  POT_KEY,
  addPotToken,
  loadPotRecord,
  normalizePotRecord,
  normalizePotToken,
  normalizePotWalk,
  normalizeTreasury,
  readPotRecord,
  readPotTokens,
  removePotToken,
  savePotRecord,
  savePotTreasury,
  savePotWalk,
  withPotToken,
  withoutPotToken,
  type PotRecord,
  type PotToken,
  type PotWalk,
  type TreasuryRecord,
} from './pot-record.js';

export { ERC20_META_ABI, formatHolding, fromBaseUnits, nativeUnit, treasuryLines, type TreasuryLine } from './holdings.js';

export {
  ALLOCATION_KEY,
  COLLECTIVE_KEY,
  allocationSplitHash,
  hasAllocationConfig,
  readAllocationAliases,
  readAllocationBuckets,
  readAllocationClaimWindow,
  readAllocationClaimed,
  readApplicationsOpen,
  readAllocationCodes,
  seatClaim,
  parseSeatClaim,
  readAllocationConfig,
  readAllocationGenesis,
  readCollectiveSlug,
  readInteriorShares,
  readZoneAssignments,
  readZonePeople,
  saveAllocationAliases,
  saveAllocationClaimed,
  saveAllocationCodes,
  saveAllocationConfig,
  saveCollectiveSlug,
  toAllocationPartners,
  type AllocationGenesis,
  type ClaimCodes,
  type SaveAllocationExtra,
} from './settings.js';

export {
  FLOW_CLAIMS_LENS,
  buildClaim,
  buildPayout,
  buildTransfer,
  buildClaimVerdict,
  foldClaims,
  claimTotalsOf,
  isClaim,
  isPayout,
  isTransfer,
  type BuildClaimInput,
  type BuildTransferInput,
  type Claim,
  type ClaimBody,
  type ClaimRail,
  type ClaimStatus,
  type ClaimTotals,
  type FoldClaimsInput,
  type FoldedClaims,
  type Payout,
  type PayoutBody,
  type RightsLookup,
  type Transfer,
  type TransferBody,
  type TransferStatus,
} from './claims.js';
export { foldClaimsFromLenses, selfKeyedPartyOf, type ClaimsContext, type ClaimsFromLensesInput } from './claims.js';
export {
  loadJudgedClaims,
  partyStandings,
  type JudgedClaims,
  type LoadJudgedClaimsOptions,
  type PartyStanding,
} from './claims-load.js';

export { KNOWN_CHAINS, describeChain, explorerAddressUrl, requiredChainId, safeAppUrl, type ChainInfo } from './chain.js';

export {
  FLOW_MINTS_LENS,
  buildMint,
  foldMints,
  foldMintsFromLenses,
  isMint,
  mintedTotal,
  mintedUnits,
  type BuildMintInput,
  type FoldMintsInput,
  type FoldedMints,
  type Mint,
  type MintBody,
  type MintStatus,
  type MintsContext,
  type MintsFromLensesInput,
} from './mints.js';
export { loadMints } from './mints-load.js';

export {
  DEFAULT_INBOUND_HOLONS,
  DEFAULT_INBOUND_HOPS,
  inboundRightFrom,
  loadInboundRights,
  type InboundRightInput,
  type LoadInboundOptions,
  type LoadedInbound,
  type UpstreamPot,
} from './inbound.js';

export { claimableInbound, defaultPotUnit, hasPot, heldInPot, mintedIn, potBalance, potTotal, potUnits, type PotSources } from './pot.js';
export { scoreAllocationMembers } from './score-load.js';

export {
  ceilingOf,
  claimCeilings,
  claimHeadroom,
  fitsHeadroom,
  partyShares,
  type ClaimCeilingInput,
  type ClaimCeilings,
} from './ceiling.js';
export {
  DEFAULT_CEILING_HOLONS,
  loadClaimCeilings,
  type LoadClaimCeilingsOptions,
  type LoadedClaimCeilings,
} from './ceiling-load.js';
export { loadAllocationInputs, onwardParties, type AllocationInputs } from './cascade-load.js';

export {
  applyStanding,
  applyStandingToRings,
  composeInterior,
  lapsedSeats,
  normalizeAliases,
  normalizeBuckets,
  resolveAlias,
  splitHash,
  type Aliases,
  type AllocationBucket,
  type BucketMode,
  type ClaimWindow,
  type ComposeInteriorInput,
  type ComposedInterior,
  type SplitRule,
} from './buckets.js';

export {
  EMPTY_STANDING,
  FLOW_EXITS_LENS,
  FLOW_NEEDS_LENS,
  buildExit,
  buildNeeds,
  buildStandingVerdict,
  foldExits,
  foldNeeds,
  foldStandingFromLenses,
  isExit,
  isNeeds,
  type ExitBody,
  type FoldStandingInput,
  type FoldedExits,
  type FoldedNeeds,
  type FoldedStanding,
  type NeedsBody,
  type Standing,
  type StandingContext,
  type StandingEntry,
  type StandingFromLensesInput,
  type StandingStatus,
} from './standing.js';
export { loadStanding, standingOf } from './standing-load.js';
export { defaultUpstreams } from './inbound.js';

// ── The flow graph: a whole Pot as one node per party ─────────────────────

export {
  buildFlowGraph,
  classifyParty,
  isClaimWindowOpen,
  isPlaceholderParty,
  type FlowGraph,
  type FlowGraphLink,
  type FlowGraphNode,
  type FlowPartyKind,
  type FlowPartyMeta,
} from './flow-graph.js';
export {
  FLOW_GRAPH_HEAD_ID,
  FLOW_GRAPH_LENS,
  FLOW_GRAPH_PART_BYTES,
  FLOW_GRAPH_VERSION,
  decodeFlowGraph,
  encodeFlowGraph,
  type DecodedFlowGraph,
  type FlowGraphHead,
  type FlowGraphPart,
} from './flow-graph-doc.js';
export {
  DEFAULT_FLOW_GRAPH_DEPTH,
  DEFAULT_FLOW_GRAPH_HOLONS,
  crawlFlowGraph,
  loadFlowGraph,
  loadPotGraph,
  type PotGraph,
  publishFlowGraph,
  type CrawlFlowGraphOptions,
} from './flow-graph-load.js';
export {
  indexFlowGraph,
  partiesByAddress,
  resolveParty,
  seatersOf,
  holonsAbove,
  type FlowGraphIndex,
  type Seater,
} from './flow-graph-index.js';
export {
  FLOW_DIRECT_ID,
  FLOW_KEPT_ID,
  FLOW_OTHER_FUNDS_ID,
  FLOW_OTHER_PROJECTS_ID,
  centredTrack,
  ecosystemTrack,
  listParties,
  membershipsOf,
  adoptFlowParty,
  refineFlowGraph,
  refineFlowGraphResources,
  upstreamShares,
  graphRights,
  type CentredTrackOptions,
  type FlowGraphDrift,
  type FlowRow,
  type FlowViewLabels,
} from './flow-graph-views.js';
export {
  FLOW_SPACE_MIN_RADIUS,
  FLOW_SPACE_ROOT_RADIUS,
  flowSpaceLinkId,
  flowSpaceRadius,
  flowSpaceWidth,
  layoutFlowSpace,
  type FlowSpace,
  type FlowSpaceLink,
  type FlowSpaceNode,
} from './flow-graph-space.js';
export { FLOW_FORCE_KINDS, layoutFlowForce, type FlowForceOptions } from './flow-graph-force.js';
export {
  POT_TIERS_MORE_PREFIX,
  layoutPotTiers,
  potTierBandPath,
  type PotTierBand,
  type PotTiers,
  type PotTiersOptions,
  type PotTierVessel,
} from './pot-tiers.js';
export { potAccount, potAccountSegments, type PotAccount } from './pot-account.js';
export {
  APPLICATION_NOTE_MAX,
  FLOW_APPLICATIONS_LENS,
  buildApplication,
  buildApplicationVerdict,
  buildWithdrawal,
  foldApplications,
  isApplication,
  isWithdrawal,
  type Application,
  type ApplicationStatus,
  type ApplyBody,
  type FoldApplicationsInput,
  type FoldedApplications,
  type WithdrawBody,
} from './applications.js';
export {
  applyToFund,
  approveApplication,
  declineApplication,
  loadApplications,
  setApplicationsOpen,
  watchApplications,
  withdrawApplication,
  APPLICATIONS_SETTLE_MS,
  type ApplicationsContext,
  type ApprovedApplication,
} from './applications-load.js';
export {
  FLOW_PROJECT_CLAIMS_LENS,
  PROJECT_CLAIM_EVIDENCE_MAX,
  PROJECT_CLAIM_NOTE_MAX,
  buildProjectClaim,
  buildProjectClaimVerdict,
  buildProjectClaimWithdrawal,
  cleanEvidence,
  foldProjectClaims,
  isProjectClaimRequest,
  isProjectClaimWithdrawal,
  type BuildProjectClaimInput,
  type FoldProjectClaimsInput,
  type FoldedProjectClaims,
  type ProjectClaim,
  type ProjectClaimRequestBody,
  type ProjectClaimStatus,
  type ProjectClaimWithdrawBody,
} from './project-claims.js';
export {
  approveProjectClaim,
  declineProjectClaim,
  loadProjectClaims,
  potFunds,
  projectSeats,
  requestProjectClaim,
  withdrawProjectClaim,
  type ApprovedProjectClaim,
  type ProjectClaimsContext,
  type ProjectSeatState,
} from './project-claims-load.js';
export {
  MAX_SPLIT_RINGS,
  MIN_SHARE,
  addRecipient,
  draftChanges,
  fitShares,
  joinRing,
  joinRingOf,
  setShare,
  shareChanges,
  type ShareChange,
  draftFromInputs,
  draftToSave,
  draftWithSave,
  placeablePeople,
  previewDraft,
  removeRecipient,
  setKeep,
  setRing,
  setResourced,
  setRingCount,
  setSteepness,
  type SplitChange,
  type SplitDraft,
  type SplitDraftInput,
  type SplitPreview,
  type SplitPreviewRow,
  type SplitRecipient,
  type SplitSave,
} from './split-draft.js';
export {
  FLOW_SPLIT_PROPOSALS_LENS,
  SPLIT_PROPOSAL_NOTE_MAX,
  buildSplitMark,
  buildSplitProposal,
  buildSplitVerdict,
  foldSplitProposals,
  proposalsAwaiting,
  splitQuorum,
  splitSaveHash,
  storedSplit,
  type FoldedSplitProposals,
  type SplitProposal,
  type SplitProposalStatus,
} from './split-proposals.js';
export {
  applySplitProposal,
  decideSplitProposal,
  loadSplitProposals,
  proposeSplit,
  withdrawSplitProposal,
  type SplitProposalsContext,
} from './split-proposals-load.js';
export {
  accountBalances,
  claimRails,
  logLine,
  potLine,
  type AccountBalance,
  type AccountLine,
  type AccountPlace,
  type RailOption,
  type RailReason,
} from './account.js';

// ── The Pot: value held, rights committed once per lunation ───────────────

export {
  ZERO_ADDRESS,
  advanceRights,
  collectable,
  divideExactly,
  normalizeAddress,
  rightsRegression,
  rightsRow,
  type AdvanceRightsInput,
  type RightsRow,
  type RightsTable,
} from './rights.js';
export {
  EMPTY_RIGHTS_ROOT,
  encodeRow,
  partyKey,
  rightsProof,
  rightsRoot,
  rowLeaf,
  verifyRightsProof,
} from './rights-tree.js';
export {
  FLOW_RIGHTS_LENS,
  buildRightsEntry,
  buildRightsSignature,
  isRightsSignature,
  rootSignatures,
  foldRights,
  foldRightsFromLenses,
  isRights,
  latestRights,
  rightsByRef,
  tableOf,
  type FoldRightsInput,
  type FoldedRights,
  type PublishedRights,
  type RightsBody,
  type RightsSignature,
  type RightsStatus,
  type RightsFromLensesInput,
} from './rights-log.js';
export { DEFAULT_RIGHTS_HOLONS, cutRights, type CutRights, type CutRightsOptions } from './rights-cut.js';
export { loadRights, type RightsContext } from './rights-load.js';
export {
  POT_ABI,
  POT_ETH,
  POT_ROOT_TYPES,
  orderSignatures,
  potClaimArgList,
  potClaimArgs,
  potCommitment,
  potDomain,
  potPostRootArgs,
  type PotClaimArgs,
  type PotCommitment,
} from './pot-contract.js';
export {
  DEFAULT_POT_CHALLENGE_SECONDS,
  POT_BYTECODE,
  POT_CONSTRUCTOR_ABI,
  potConstructorArgList,
  potConstructorArgs,
  type PotConstructorArgs,
} from './pot-artifact.js';
export {
  DEFAULT_PAYOUT_CONCURRENCY,
  PAYOUT_KEY,
  loadPayoutAddresses,
  payoutAddressOf,
  readPayoutAddress,
  savePayoutAddress,
  type PayoutRecord,
} from './payout.js';

// ── Resources: eight forms of capital, at any level ───────────────────────

export {
  CAPITALS,
  EMPTY_RESOURCE_BASE,
  FINANCIAL_CAPITAL,
  FLOW_RESOURCES_LENS,
  RESOURCE_NOTE_MAX,
  RESOURCE_PROOF_MAX,
  bandwidthWeights,
  buildGift,
  buildGiftVerdict,
  capitalCounts,
  capitalsFromCounts,
  foldResources,
  isCapital,
  isGift,
  giftsShown,
  normalizeCapital,
  rankByResources,
  resourceBaseOf,
  resourceCount,
  type BuildGiftInput,
  type Capital,
  type FoldResourcesInput,
  type FoldedResources,
  type GiftStatus,
  type GiveBody,
  type RankedParty,
  type ResourceBase,
  type ResourceGift,
} from './resources.js';
export {
  RESOURCE_OFFERS_KEY,
  RESOURCE_OFFERS_MAX,
  hasFullTerms,
  normalizeResourceOffer,
  offerIdOf,
  readResourceOffers,
  withResourceOffer,
  withoutResourceOffer,
  type ResourceOffer,
  type ResourceTerms,
} from './resource-offers.js';
export {
  disputeGift,
  giveResource,
  loadResources,
  receiveGift,
  removeResourceOffer,
  resourcesOf,
  saveResourceOffer,
  type ResourcesContext,
} from './resources-load.js';
export { TRACE_MAX_DEPTH, TRACE_MAX_PATHS, traceAmount, trickleAmount, type Trace, type TraceHop, type TracePath } from './flow-graph-trace.js';

export {
  alsoIn,
  buildFractal,
  fractalPath,
  fractalWay,
  ventureBandwidth,
  type Fractal,
  type FractalKind,
  type FractalNode,
  type FractalRole,
  type FractalStanding,
  type VentureNeed,
  type VentureOrigin,
  type VentureYield,
} from './ventures.js';

export { SPLIT_LOOP, isKeyOrLink, linkSeatedHolons, seatableParty, seatingLoop, splitLoopError, type SeatableParty } from './seating.js';
export { DEFAULT_POT_ABOVE_HOLONS, potAbove, type PotAbove, type PotAboveOptions } from './pot-above.js';
export {
  HOLON_DESCRIPTION_MAX,
  HOLON_NAME_MAX,
  STARTER_SPLIT,
  cleanHolonName,
  renameHolon,
  startHolon,
  type StartHolonInput,
  type StartedHolon,
} from './start.js';
export {
  DEFAULT_SAFE_CHAIN,
  NO_PAY_IN,
  PAY_IN_KEY,
  describeSafe,
  lightningUri,
  parseLightning,
  parseSafe,
  readPayIn,
  safeChains,
  savePayIn,
  type PayIn,
  type PayInSafe,
} from './pay-in.js';
