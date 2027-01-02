// The sync row of a Host whose link and whose daemon's link drop and return.

import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { HostRequestContext, type Publication } from "./host-sync";
import { HostSync } from "./HostSync";

initThemeBus(BUILTIN_THEME_PRESETS);

const online = signal(true);
let relay = true;
let phase = "connected";
let readable = true;

const request = async (_: string, method: string): Promise<Publication> => {
  if (!readable) throw new Error("status unavailable");
  if (method === "publication.stop.request") phase = "disconnected";
  return {
    serverId: "srv",
    instanceId: "i",
    platform: "linux",
    management: { autonomous: true, phase },
    hub: {
      status: {
        online: relay && phase === "connected",
        connecting: !relay,
        error: relay ? null : "relay lost",
      },
    },
  };
};

mount(() => (
  <Window id="main" title="Sync">
    <HostRequestContext.Provider value={request}>
      <View class="gap-2 bg-background p-4">
        <Text onPress={() => void (relay = false)}>relay drops</Text>
        <Text onPress={() => void (relay = true)}>relay returns</Text>
        <Text onPress={() => online.set(false)}>host drops</Text>
        <Text onPress={() => online.set(true)}>host returns</Text>
        <Text onPress={() => void (readable = false)}>reads fail</Text>
        <HostSync serverId="srv" name="Box" online={online()} />
      </View>
    </HostRequestContext.Provider>
  </Window>
));
