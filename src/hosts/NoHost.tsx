// What the app shows before it knows any Host: the way to add one.

import { Scroll, signal, Text, View } from "nsh";

import { isMobileLayout } from "@/theme";
import { Button } from "@/ui";

import { AddHostMethodModal } from "./AddHostModals";
import { LocalDaemonCard } from "./LocalDaemonCard";

export function NoHost() {
  const adding = signal(false);
  return (
    <Scroll
      class="flex-1 bg-background"
      contentStyle={{
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        padding: isMobileLayout() ? 20 : 32,
      }}
    >
      <Text class="text-base font-semibold text-foreground">Welcome to Ait</Text>
      <Text class="text-sm text-muted-foreground">Add a host to start.</Text>
      <Button
        size={isMobileLayout() ? "md" : "sm"}
        pill={isMobileLayout()}
        onPress={() => adding.set(true)}
      >
        Add host
      </Button>
      <View class="w-full max-w-[480px]">
        <LocalDaemonCard />
      </View>
      <AddHostMethodModal open={adding()} onOpenChange={(open) => adding.set(open)} />
    </Scroll>
  );
}
