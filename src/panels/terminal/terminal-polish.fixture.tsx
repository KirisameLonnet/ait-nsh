import { mount, signal, Text, View } from "nsh";

import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { KeyBar } from "./KeyBar";
import { RenameTerminalDialog } from "./RenameTerminalDialog";

initThemeBus(BUILTIN_THEME_PRESETS);

const ctrlSig = signal(false);
const sentSig = signal<string[]>([]);
const openSig = signal(false);
const titleSig = signal("Terminal 1");
const failRenameSig = signal(false);

mount(() => (
  <View class="gap-3 p-4">
    <Text>{`title:${titleSig()}`}</Text>
    <View role="button" onPress={() => openSig.set(true)}>
      <Text>open-rename</Text>
    </View>
    <View role="button" onPress={() => failRenameSig.update((v) => !v)}>
      <Text>toggle-fail</Text>
    </View>
    <KeyBar
      ctrl={ctrlSig()}
      onToggleCtrl={() => ctrlSig.update((v) => !v)}
      onSendKey={(key) => {
        sentSig.update((prev) => [...prev, key]);
        ctrlSig.set(false);
      }}
    />
    <Text>{`sent:${sentSig().join(",")}`}</Text>
    <RenameTerminalDialog
      open={openSig()}
      initialTitle={titleSig()}
      onOpenChange={(isOpen) => openSig.set(isOpen)}
      onSubmit={async (next) => {
        if (failRenameSig()) throw new Error("Rename denied");
        titleSig.set(next);
      }}
    />
  </View>
));
