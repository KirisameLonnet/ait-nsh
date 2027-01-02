// Notification card host backed by shadcn-nsh `Toaster` (`side="start"`, top-right on desktop,
// top-center + swipe-up on phone, countdown progress bar paused on hover, max 3 cards).

import { cleanup, computed, type ViewStyle, windowSize } from "nsh";
import { isAvailable as desktopAvailable, titleBar } from "nsh/desktop";

import { isMobileLayout } from "@/theme";
import {
  onToastEvent,
  Toaster,
  toast,
  type ToastActionOptions,
  type ToastEvent,
  type ToastType,
} from "@/ui";

import { clampCardBody, clampCardTitle } from "./sanitize";
import { getNotificationSource } from "./sources";
import {
  defaultNotificationStore,
  INFO_DURATION_MS,
  MAX_VISIBLE_TOASTS,
  type NotificationStore,
} from "./store";
import type { NotificationLevel, NotificationRecord } from "./types";

const COUNTDOWN_TICK_MS = 50;
const DESKTOP_TOAST_WIDTH = 360;
const DESKTOP_TAB_BAR_CLEARANCE = 40;

function mapLevelToToastType(level: NotificationLevel): ToastType {
  switch (level) {
    case "success":
      return "success";
    case "warning":
    case "attention":
      return "warning";
    case "error":
      return "error";
    case "info":
    default:
      return "info";
  }
}

function buildToastAction(
  record: NotificationRecord,
  open: () => void,
  markRead: () => void,
): ToastActionOptions | undefined {
  const custom = record.actions?.[0];
  if (custom) {
    return {
      label: custom.label,
      onPress: () => {
        markRead();
        custom.onPress?.();
      },
    };
  }
  const source = getNotificationSource(record.source);
  if (source?.onOpen && source.opensFromCard !== false) {
    return {
      label: record.level === "attention" ? "Review" : "Open",
      onPress: open,
    };
  }
  return undefined;
}

interface CountdownEntry {
  readonly totalMs: number;
  remainingMs: number;
}

export interface NotificationToasterProps {
  /** Optional custom store (defaults to the singleton notification store). */
  readonly store?: NotificationStore;
}

/**
 * Mount once at the application shell root. Connects `NotificationStore` to shadcn-nsh's
 * `Toaster` with top-right desktop placement (top-center on mobile, swipe up to dismiss),
 * surface-gate overlay material, countdown progress bar, and hover-pause via `onToastEvent`.
 */
export function NotificationToaster(props: NotificationToasterProps) {
  const store = props.store ?? defaultNotificationStore;
  const countdowns = new Map<string, CountdownEntry>();
  let expanded = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const stopTimer = () => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const ensureTimer = () => {
    if (timer !== undefined || countdowns.size === 0) return;
    timer = setInterval(() => {
      if (expanded) return;
      for (const [id, entry] of countdowns) {
        entry.remainingMs = Math.max(0, entry.remainingMs - COUNTDOWN_TICK_MS);
        const ratio = entry.totalMs > 0 ? entry.remainingMs / entry.totalMs : 0;
        const alive = toast.update(id, { progress: ratio });
        if (!alive || entry.remainingMs <= 0) {
          countdowns.delete(id);
        }
      }
      if (countdowns.size === 0) stopTimer();
    }, COUNTDOWN_TICK_MS);
  };

  const syncCountdown = (record: NotificationRecord) => {
    if (record.progress !== undefined || record.sticky || !Number.isFinite(record.durationMs) || record.durationMs <= 0) {
      countdowns.delete(record.id);
      if (countdowns.size === 0) stopTimer();
      return;
    }
    countdowns.set(record.id, { totalMs: record.durationMs, remainingMs: record.durationMs });
    ensureTimer();
  };

  const pushRecord = (record: NotificationRecord, open: () => void) => {
    const title = clampCardTitle(record.title);
    const description = clampCardBody(record.body);
    const type = mapLevelToToastType(record.level);
    const duration = record.sticky ? Number.POSITIVE_INFINITY : record.durationMs;
    const initialProgress =
      record.progress !== undefined
        ? record.progress
        : !record.sticky && Number.isFinite(duration) && duration > 0
          ? 1
          : undefined;
    const action = buildToastAction(record, open, () => store.markRead(record.id));

    toast(title, {
      id: record.id,
      description,
      type,
      duration,
      progress: initialProgress,
      action,
      closeButton: {},
      testID: `notification-toast-${record.id}`,
      onDismiss: () => {
        countdowns.delete(record.id);
        if (countdowns.size === 0) stopTimer();
        store.notifyToastRemoved(record.id);
      },
    });
    syncCountdown(record);
  };

  const updateRecord = (record: NotificationRecord, open: () => void) => {
    const title = clampCardTitle(record.title);
    const description = clampCardBody(record.body);
    const type = mapLevelToToastType(record.level);
    const duration = record.sticky ? Number.POSITIVE_INFINITY : record.durationMs;
    const action = buildToastAction(record, open, () => store.markRead(record.id));
    const hasCountdown =
      record.progress === undefined && !record.sticky && Number.isFinite(duration) && duration > 0;
    const progress =
      record.progress !== undefined ? record.progress : hasCountdown ? 1 : null;

    const updated = toast.update(record.id, {
      title,
      description: description ?? null,
      type,
      duration,
      progress,
      action: action ?? null,
    });
    if (!updated) {
      pushRecord(record, open);
      return;
    }
    syncCountdown(record);
  };

  const unsubSink = store.setToastSink({
    present: (record, { open }) => pushRecord(record, open),
    update: (record, { open }) => updateRecord(record, open),
    dismiss: (id) => {
      if (id === undefined) {
        countdowns.clear();
        stopTimer();
        toast.dismiss();
      } else {
        countdowns.delete(id);
        if (countdowns.size === 0) stopTimer();
        toast.dismiss(id);
      }
    },
  });

  const unsubEvents = onToastEvent((event: ToastEvent) => {
    if (event.phase === "expanded") {
      expanded = event.expanded === true;
      return;
    }
    if (event.phase === "removed" && event.id) {
      countdowns.delete(event.id);
      if (countdowns.size === 0) stopTimer();
      store.notifyToastRemoved(event.id);
    }
  });

  cleanup(() => {
    unsubSink();
    unsubEvents();
    countdowns.clear();
    stopTimer();
  });

  const align = computed(() => (isMobileLayout() ? "center" : "end") as "center" | "end");
  const stackStyle = computed<ViewStyle>(() => {
    if (isMobileLayout()) {
      return { width: "100%", maxWidth: 420 };
    }
    // `shadcn-nsh` adds `titleBarInset("top")` only when a hidden native title bar is active.
    // When it is 0 (e.g. Linux / standard title bar), clear our own 40pt tab bar & toolbar buttons.
    const nativeInset = desktopAvailable ? titleBar().height : 0;
    const topClearance = nativeInset > 0 ? 0 : DESKTOP_TAB_BAR_CLEARANCE;
    const clampedWidth = Math.min(DESKTOP_TOAST_WIDTH, Math.max(220, windowSize().width - 32));
    return {
      width: clampedWidth,
      maxWidth: "100%",
      marginTop: topClearance,
    };
  });

  return (
    <Toaster
      side="start"
      align={align()}
      maxVisible={MAX_VISIBLE_TOASTS}
      duration={INFO_DURATION_MS}
      style={stackStyle()}
    />
  );
}
