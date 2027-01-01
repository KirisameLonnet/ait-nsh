// The newest download at the bottom of the window, after upstream `components/download-toast.tsx`.
// An unknown outcome stays until dismissed.

import { cleanup, computed, effect, Text, View } from "nsh";

import { Button, Progress } from "@/ui";

import { type FileDownloadEntry, FileDownloadPortContext } from "./downloads";

const AUTO_DISMISS_MS = 3_000;

export function formatSpeed(bytesPerSecond: number): string {
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  if (bytesPerSecond < 1024 * 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function formatEta(seconds: number): string {
  if (seconds < 1) return "< 1s";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

export function downloadStatusText(entry: FileDownloadEntry): string {
  if (entry.status === "downloading") {
    const progress = entry.progress;
    if (!progress) return "Starting...";
    return `${Math.round(progress.percent * 100)}% · ${formatSpeed(progress.speed)} · ${formatEta(progress.eta)}`;
  }
  if (entry.status === "complete") return "Download complete";
  if (entry.status === "cancelled") return "Download cancelled.";
  return entry.message ?? "Download failed";
}

export function DownloadToast() {
  const port = FileDownloadPortContext();
  const newest = computed(() => port?.downloads()[0]);

  effect(() => {
    const entry = newest();
    if (!port || !entry || entry.status === "downloading" || entry.status === "unknown") return;
    const timer = setTimeout(() => port.dismissDownload(entry.id), AUTO_DISMISS_MS);
    cleanup(() => clearTimeout(timer));
  });

  return (
    <If when={newest()}>
      {(entry) => (
        <View class="absolute right-4 bottom-4 w-80 gap-1 rounded-lg border border-border bg-popover px-4 py-3 shadow-md">
          <View class="flex-row items-center gap-3">
            <View class="min-w-0 flex-1 gap-1">
              <Text class="truncate text-sm font-semibold text-foreground">{entry().fileName}</Text>
              <Text class="text-xs text-muted-foreground">{downloadStatusText(entry())}</Text>
            </View>
            <Button
              size="sm"
              variant="ghost"
              onPress={() =>
                entry().status === "downloading"
                  ? port?.cancelDownload(entry().id)
                  : port?.dismissDownload(entry().id)
              }
            >
              {entry().status === "downloading" ? "Cancel" : "Dismiss"}
            </Button>
          </View>
          <If when={entry().status === "downloading" ? entry().progress : undefined}>
            {(progress) => <Progress value={progress().percent * 100} />}
          </If>
        </View>
      )}
    </If>
  );
}
