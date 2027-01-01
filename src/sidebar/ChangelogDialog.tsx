// What's new dialog: displays release notes matching CHANGELOG.md.

import { openUrl, Scroll, Text, View } from "nsh";

import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui";

const FULL_CHANGELOG_URL = "https://github.com/ait-app/ait/blob/main/CHANGELOG.md";

interface ChangelogSection {
  readonly version: string;
  readonly notes: readonly string[];
}

const RELEASES: readonly ChangelogSection[] = [
  {
    version: "Unreleased",
    notes: [
      "First native client foundation on NSH 0.12 for macOS, iOS, Windows, Linux, Android and Web. It uses sample data and does not connect to a Host yet.",
      "System glass on recent macOS and iOS, and flat bordered surfaces on other platforms.",
    ],
  },
];

export interface ChangelogDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function ChangelogDialog(props: ChangelogDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent width={520}>
        <DialogHeader>
          <DialogTitle>What's new</DialogTitle>
        </DialogHeader>
        <Scroll style={{ maxHeight: 360 }}>
          <View class="gap-4 py-1">
            <Each of={RELEASES} key={(release) => release.version}>
              {(release) => (
                <View class="gap-2">
                  <Text class="text-sm font-semibold text-foreground">{release().version}</Text>
                  <Each of={release().notes} key={(note) => note}>
                    {(note) => (
                      <Text class="text-xs text-muted-foreground">{`• ${note()}`}</Text>
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
        <DialogFooter>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => void openUrl(FULL_CHANGELOG_URL)}
          >
            Full changelog
          </Button>
          <Button size="sm" onPress={() => props.onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
