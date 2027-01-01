// Test entry: a reader of one agent's stream that can be taken off screen.

import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { createLiveAgents } from "./live";
import { recordingCore } from "./testing";

const counts = signal({ opened: 0, stopped: 0, disposed: 0 });
const count = (name: "opened" | "stopped" | "disposed") =>
  counts.update((all) => ({ ...all, [name]: all[name] + 1 }));

const recorder = recordingCore();
const session = recorder.core.host("s1").agent("a1");
session.onTimeline = () => {
  count("opened");
  return () => count("stopped");
};
session.dispose = () => count("disposed");
const live = createLiveAgents(recorder.core);

const shown = signal(true);
const again = signal(0);

function Reader() {
  const rows = () => `rows ${live.stream("s1/a1").tail.length} run ${again()}`;
  return <Text>{rows()}</Text>;
}

mount(() => (
  <Window id="main">
    {() => (
      <View>
        <If when={shown()}>
          <Reader />
        </If>
        <View role="button" accessibilityLabel="Rerun" onPress={() => again.set(again() + 1)}>
          <Text>rerun</Text>
        </View>
        <View role="button" accessibilityLabel="Other left" onPress={() => live.prune(new Set(["s1/a2"]))}>
          <Text>other</Text>
        </View>
        <View role="button" accessibilityLabel="Hide" onPress={() => shown.set(false)}>
          <Text>hide</Text>
        </View>
        <Text>{`opened ${counts().opened} stopped ${counts().stopped} disposed ${counts().disposed}`}</Text>
      </View>
    )}
  </Window>
));
