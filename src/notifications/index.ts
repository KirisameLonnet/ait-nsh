// Public API of `src/notifications/`: unified in-app notification cards, extensible source registry,
// and Notification Center panel.

export type {
  NotificationAction,
  NotificationInput,
  NotificationLevel,
  NotificationNavigateContext,
  NotificationRecord,
  NotificationScope,
  NotificationSourceSpec,
  NotificationStorageAdapter,
  NotificationToastSink,
  NotificationUpdate,
  NotificationVisibilityChecker,
} from "./types";

export {
  clampCardBody,
  clampCardTitle,
  MAX_BODY_LENGTH,
  MAX_CARD_BODY_LENGTH,
  MAX_CARD_TITLE_LENGTH,
  MAX_TITLE_LENGTH,
  sanitizeScope,
  scrubNotificationText,
} from "./sanitize";

export {
  BUILTIN_NOTIFICATION_SOURCES,
  getNotificationSource,
  listNotificationSources,
  registerBuiltinNotificationSources,
  registerNotificationSource,
  unregisterNotificationSource,
} from "./sources";

export {
  loadPersistedNotifications,
  MAX_PERSISTED_NOTIFICATIONS,
  NOTIFICATIONS_STORAGE_KEY,
  parseNotifications,
  savePersistedNotifications,
  serializeNotifications,
} from "./storage";

export {
  clearNotifications,
  clearNotificationsForAccount,
  clearNotificationsForHost,
  createNotificationStore,
  defaultNotificationStore,
  dismissNotification,
  INFO_DURATION_MS,
  markAllNotificationsRead,
  markNotificationRead,
  MAX_VISIBLE_TOASTS,
  notifications,
  notify,
  openNotification,
  removeNotification,
  resetNotificationStore,
  resolveNotificationDuration,
  resolveNotificationSticky,
  restoreNotifications,
  setNotificationAccountKey,
  setNotificationNavigator,
  setNotificationVisibilityChecker,
  type NotificationStore,
  type NotificationStoreOptions,
  unreadNotificationCount,
  updateNotification,
  WARNING_DURATION_MS,
} from "./store";

// Convenience aliases matching the concise `notify / update / dismiss` interface.
export { dismissNotification as dismiss, updateNotification as update } from "./store";

export { NotificationToaster, type NotificationToasterProps } from "./toaster";

export {
  formatNotificationTime,
  groupNotificationsByDay,
  NotificationCenterPanel,
  type NotificationCenterPanelProps,
  type NotificationDayGroups,
  notificationsPanelRegistration,
} from "./NotificationCenterPanel";

export {
  HOST_DISCONNECT_GRACE_MS,
  HostConnectionWatcher,
  isTargetCurrentlyVisible,
  NotificationWatchers,
  type HostConnectionSample,
  type HostConnectionTrackerDeps,
  type NotificationWatchersProps,
  type VisibleContextSnapshot,
} from "./watchers";
