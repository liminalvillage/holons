// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/org — organizations (the Business edition's tenant): the
 * organization record, its team tree, RBAC ranks read from the signed
 * `_members` logs, and invites with pending seats.
 *
 * Opt-in per holon: a holon is an organization only when its guarded
 * `settings.organization` record says so (and `settings.edition` is `org`).
 * Community holons never meet anything here — their logs carry only
 * admin/member and every rule below reads them exactly as before.
 */

export * from './types.js';
export {
  DEFAULT_INVITE_TTL_DAYS,
  DEFAULT_PLAN,
  assertMay,
  createOrganization,
  isOrganization,
  isSlug,
  myRank,
  orgModules,
  organizationOf,
  readOrganization,
  readSettings,
  setOrgModules,
  slugify,
  toggleableOverrides,
  updateOrganization,
  type CreateOrganizationInput,
  type OrgModuleRow,
  type OrganizationPatch,
} from './organization.js';
export {
  buildTeamTree,
  createTeam,
  flattenTeamTree,
  readTeams,
  reportingChain,
  reportsTo,
  teamDescendants,
  teamPath,
  teamsOf,
  updateTeam,
  wouldCreateCycle,
  type CreateTeamInput,
  type TeamPatch,
} from './teams.js';
export {
  DIVISION_LENSES,
  createDivision,
  divisionsAvailable,
  organizationPath,
  readDivisions,
  readParentOrganization,
  type CreateDivisionInput,
  type Division,
} from './divisions.js';
export { grantableRoles, isSteward, mayGrant, mayInOrg, mayInTeam, orgSeatForTeamRole, teamRank } from './rbac.js';
export { seatKey, seatsOf, unseatKey, whyNotSeat } from './seats.js';
export { reseatRotatedKey, reseatRotatedKeyEverywhere, type ReseatResult } from './rotation.js';
export { buildMemberDirectory, listOrgMembers, removeFromOrg, setOrgRole, setTeamRole, syncTeamStewards, teamSeatsOf, joinedKeysOf, whyNotOffboard } from './members.js';
export {
  acceptRedemptions,
  createInvite,
  inviteEmail,
  inviteLanding,
  inviteLink,
  inviteRelayTicket,
  joinWithInvite,
  inviteStatus,
  listInvites,
  parseInviteLink,
  readInvite,
  readRedemptions,
  redeemInvite,
  redemptionDigest,
  revokeInvite,
  signRedemption,
  tokenPubkey,
  whyNotRedeemable,
  type AcceptResult,
  type CreateInviteInput,
  type CreatedInvite,
  type EmailMessage,
  type EmailTransport,
  type RedeemInput,
} from './invites.js';
