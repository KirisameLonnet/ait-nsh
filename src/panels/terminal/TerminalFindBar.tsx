// Floating find bar for searching terminal scrollback and screen text.
import { signal, Text, View } from "nsh";

import { ChevronDownIcon, ChevronUpIcon, CloseIcon, IconButton, SearchInput } from "@/ui";

export interface TerminalFindBarProps {
  readonly open: boolean;
  readonly onFind: (query: string, backwards: boolean) => Promise<number>;
  readonly onClose: () => void;
}

export function TerminalFindBar(props: TerminalFindBarProps) {
  const query = signal("");
  const matchCount = signal<number | null>(null);
  let seq = 0;

  const runSearch = async (text: string, backwards: boolean) => {
    const id = ++seq;
    if (!text) {
      matchCount.set(null);
      await props.onFind("", false);
      return;
    }
    const count = await props.onFind(text, backwards);
    if (id !== seq) return;
    matchCount.set(count);
  };

  const statusText = () => {
    if (!query()) return "";
    const count = matchCount();
    if (count == null) return "";
    if (count === 0) return "No matches";
    return count === 1 ? "1 match" : `${count} matches`;
  };

  const close = () => {
    seq += 1;
    query.set("");
    matchCount.set(null);
    void props.onFind("", false);
    props.onClose();
  };

  return (
    <If when={props.open}>
      <View
        testID="terminal-find-bar"
        class="absolute top-2 right-2 z-20 flex-row items-center gap-1.5 rounded-lg border border-border bg-popover px-2 py-1.5 shadow-md"
      >
        <View class="w-52">
          <SearchInput
            size="sm"
            autoFocus
            value={query()}
            placeholder="Find in terminal"
            accessibilityLabel="Find in terminal"
            onValueChange={(value) => {
              query.set(value);
              void runSearch(value, false);
            }}
            onSubmit={() => {
              if (query()) void runSearch(query(), false);
            }}
          />
        </View>
        <If when={statusText()}>
          <Text class="px-1 text-xs text-muted-foreground">{statusText()}</Text>
        </If>
        <IconButton
          size="sm"
          variant="ghost"
          icon={ChevronUpIcon}
          disabled={!query() || matchCount() === 0}
          accessibilityLabel="Previous match"
          onPress={() => void runSearch(query(), true)}
        />
        <IconButton
          size="sm"
          variant="ghost"
          icon={ChevronDownIcon}
          disabled={!query() || matchCount() === 0}
          accessibilityLabel="Next match"
          onPress={() => void runSearch(query(), false)}
        />
        <IconButton
          size="sm"
          variant="ghost"
          icon={CloseIcon}
          accessibilityLabel="Close find"
          onPress={close}
        />
      </View>
    </If>
  );
}
