// The corner path in a room too narrow for it, over the project's name at its natural width.

import { mount, Text, View } from "nsh";

import { Breadcrumb } from "./Breadcrumb";

mount(() => (
  <View class="flex-1 items-start gap-4 bg-background p-4">
    <View testID="narrow" class="flex-row" style={{ width: 130 }}>
      <Breadcrumb path={["ait-nsh", "A workspace with a title far longer than the room"]} />
    </View>
    <Text testID="natural" class="text-sm">ait-nsh</Text>
  </View>
));
