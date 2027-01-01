// Edge-band blur fixture using the production ScrollEdgeFade component.

import { mount, Scroll, Text, View } from "nsh";

import { ScrollEdgeFade } from "@/ui";

const rows = Array.from({ length: 120 }, (_, index) => index);
const stripes = Array.from({ length: 9 }, (_, index) => index);

function Fixture() {
  return (
    <View style={{ width: 400, height: 500, backgroundColor: "#ffffff" }}>
      <Scroll style={{ width: 400, height: 500 }} scrollbar={false}>
        <View style={{ flexDirection: "row" }}>
          <View accessibilityLabel="stripes" style={{ width: 200, height: 2400, flexDirection: "row" }}>
            <Each of={stripes} key={(index) => index}>
              {() => (
                <View style={{ width: 24, height: 2400, flexDirection: "row" }}>
                  <View style={{ width: 12, height: 2400, backgroundColor: "#000000" }} />
                </View>
              )}
            </Each>
          </View>
          <View style={{ width: 200 }}>
            <Each of={rows} key={(index) => index}>
              {(index) => (
                <View style={{ height: 20, paddingLeft: 8 }}>
                  <Text style={{ fontSize: 11, color: "#000000" }}>{`Demo row ${index()} — small sample text`}</Text>
                </View>
              )}
            </Each>
          </View>
        </View>
      </Scroll>
      <ScrollEdgeFade edge="top" floating bare inset={44} />
      <ScrollEdgeFade edge="bottom" floating bare inset={60} />
    </View>
  );
}

mount(() => <Fixture />);
