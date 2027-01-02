// Public entry point for ADR-315 / ADR-316 sharing, invitations, and shared host views.

export {
  type CustomAccess,
  type ShareAccessLevel,
  type ShareAccountInfo,
  type ShareAudience,
  type ShareGrant,
  type ShareGroup,
  type ShareHostInfo,
  type ShareListResult,
  type SharePermission,
  type SharePreset,
  type ShareRecentDevice,
  type ShareRemoveInput,
  type ShareResourceKind,
  type ShareResourceTarget,
  type ShareSetInput,
  type ShareSetting,
  type ShareState,
  type ShareTask,
  type ShareTaskSubmitInput,
  type ShareTimelineVisit,
  type ShareVisitor,
  type SharingPort,
  SharingPortContext,
} from "./port";
export {
  activeSharedAccount,
  assertStillShared,
  closeShareSheet,
  createSharedHostPrefsStore,
  createShareWriter,
  isGuestHost,
  isSharedHostVisible,
  isUnknownShareOutcome,
  isValidShareResourceKey,
  normalizeCenterUrl,
  notifyOutgoingSharesChanged,
  openShareSheet,
  outgoingSharesVersion,
  parseInvitationInput,
  setActiveSharedAccount,
  setSharedHostPrefsStore,
  SHARE_INVITE_UNKNOWN_RESULT,
  SHARE_UNKNOWN_RESULT,
  shareErrorCode,
  shareErrorMessage,
  sharedHostPrefKey,
  sharedHostPrefsStore,
  shareSheetTarget,
  type ShareWriter,
  useSharingPort,
  visibleHosts,
} from "./state";
export {
  type ActiveWorkspaceShare,
  countWorkspaceSharePeople,
  coversWorkspace,
  filterWorkspaceShares,
  type GuestAccessIdentity,
  resolveGuestAccess,
} from "./workspace-shares";
export { HostSharingSheet, ShareResourceSheet } from "./ShareResourceSheet";
export { SharedWithMePage } from "./SharedWithMePage";
export { ShareInvitationForm } from "./invitation-form";
export { DeviceLimitButton, deviceRestrictionLabel } from "./DeviceLimit";
export { TaskInbox } from "./TaskInbox";
export {
  changeRolePayload,
  CustomPermissionsDialog,
  grantPermissionKey,
  isElevatedGrant,
  PERMISSION_LABELS,
  PermissionBadge,
  ShareRoleSelect,
} from "./role";
