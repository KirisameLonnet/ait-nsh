// Test entry: the approval queue on a mock core whose phases the test moves.

import { mount, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type DaemonClientPort,
  InteractionContext,
  type InteractionPort,
  type PermissionRequest,
  type PermissionResolutionState,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { PermissionQueuePanel } from "./PermissionCard";

initThemeBus(BUILTIN_THEME_PRESETS);

const calls = signal<readonly string[]>([]);
const record = (call: string) => calls.update((all) => [...all, call]);

const base: PermissionRequest = {
  id: "perm",
  agentId: "s1/a1",
  kind: "tool",
  title: "Run a command",
  createdAt: 1,
  phase: "open",
  options: [
    { id: "allow", label: "Allow", emphasis: "primary", payload: { actionId: "allow" } },
    { id: "deny", label: "Deny", emphasis: "ghost", payload: { actionId: "deny" } },
  ],
};
const request = signal<PermissionRequest>(base);

/** What the core does with the next answer before the call fails. */
let outcome: "uncertain" | "rejected" | "local" = "local";

interface Question {
  phase: PermissionResolutionState;
  selected: boolean;
  error: string | null;
}
const question = signal<Question>({ phase: "open", selected: false, error: null });
const listeners = new Set<() => void>();
const moveQuestion = (next: Partial<Question>) => {
  question.update((all) => ({ ...all, ...next }));
  for (const listener of listeners) listener();
};

function questionView() {
  const { phase, selected, error } = question();
  return {
    requestId: "perm",
    index: 0,
    questions: [
      {
        name: "Color",
        header: "Color",
        question: "Which color?",
        options: [{ label: "Blue", description: null, selected }],
        multiSelect: false,
        allowOther: false,
        allowEmpty: false,
        multiline: false,
        placeholder: null,
        otherText: "",
        answered: selected,
      },
    ],
    canGoBack: false,
    canGoNext: selected && (phase === "open" || phase === "rejected"),
    isLast: true,
    dismissLabel: "Dismiss",
    phase,
    error: error == null ? null : { code: "refused", message: error, retryable: false },
  };
}

const session = {
  question: () => ({
    view: questionView,
    onChange(listener: (view: ReturnType<typeof questionView>) => void) {
      const tell = () => listener(questionView());
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    toggle() {
      record("toggle");
      moveQuestion({ selected: true });
    },
    setOther() {},
    goTo() {},
    async next() {
      record("next");
      moveQuestion({ phase: "uncertain" });
      throw new Error("connection lost");
    },
    async dismiss() {
      record("dismiss");
    },
  }),
};

const store: AitStorePort = { ...createMockAitStore(), pendingPermissions: () => [request()] };
const daemon: DaemonClientPort = {
  ...createMockDaemonClient(),
  async respondPermission() {
    record("respond");
    if (outcome === "uncertain") request.set({ ...base, phase: "uncertain" });
    if (outcome === "rejected") {
      request.set({ ...base, phase: "rejected", error: "The host refused" });
    }
    throw new Error(outcome === "local" ? "Local failure" : "The call failed");
  },
  async checkPermissionStatus() {
    record("check");
    throw new Error("still offline");
  },
};
const interaction = { session: () => session } as unknown as InteractionPort;

const controls: readonly [string, () => void][] = [
  ["next uncertain", () => (outcome = "uncertain")],
  ["next rejected", () => (outcome = "rejected")],
  ["phase submitting", () => request.set({ ...base, phase: "submitting" })],
  ["phase open", () => request.set(base)],
  ["plan", () => request.set({ ...base, kind: "plan", phase: "uncertain", planMarkdown: "Do it" })],
  ["question", () => request.set({ ...base, id: "ask", kind: "question" })],
  ["question rejected", () => moveQuestion({ phase: "rejected", error: "Bad answer" })],
];

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <InteractionContext.Provider value={interaction}>
            <Scroll class="flex-1 bg-background">
              <View class="flex-row flex-wrap gap-2">
                <Each of={controls} key={([label]) => label}>
                  {(control) => (
                    <View role="button" onPress={() => control()[1]()}>
                      <Text>{control()[0]}</Text>
                    </View>
                  )}
                </Each>
              </View>
              <Text>{`calls ${calls().join(",")}`}</Text>
              <PermissionQueuePanel agentId="s1/a1" onViewSession={() => record("view")} />
            </Scroll>
          </InteractionContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
