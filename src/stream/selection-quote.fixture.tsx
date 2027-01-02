import { mount, signal, Text, View } from "nsh";

import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Toaster } from "@/ui";

import { SelectionActionBar } from "./SelectionActionBar";

initThemeBus(BUILTIN_THEME_PRESETS);

const selectionSig = signal("Selected snippet");
const quotedSig = signal("");

mount(() => (
  <View class="gap-3 p-4">
    <Toaster />
    <SelectionActionBar
      text={selectionSig()}
      bounds={{ origin: { x: 16, y: 80 }, size: { width: 120, height: 20 } }}
      onQuote={(text) => quotedSig.set(text)}
      onClear={() => selectionSig.set("")}
    />
    <View role="button" onPress={() => selectionSig.set("Selected snippet")}>
      <Text>restore</Text>
    </View>
    <Text>{`quoted:${quotedSig()}`}</Text>
  </View>
));
