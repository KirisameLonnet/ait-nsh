import { cleanup, computed, signal, Text, token, View } from "nsh";

import type { QuestionPort } from "@/contracts/interaction";
import { isMobileLayout, desktopLine } from "@/theme";
import { ActionBar, Button, CheckIcon, Icon, Input, OverflowText, ReadingCanvas, SpringReveal } from "@/ui";

import { answerLocked, PermissionStatus } from "./PermissionStatus";

export interface QuestionCardProps {
  readonly flow: QuestionPort;
  readonly title: string;
  readonly reason?: string;
  readonly onCheckStatus?: () => void;
  readonly onViewSession?: () => void;
}

function hasDistinctDescription(label: string, description: string | null | undefined): boolean {
  const desc = description?.trim();
  if (!desc) return false;
  return desc.toLowerCase() !== label.trim().toLowerCase();
}

/**
 * The questionnaire of an agent. The core keeps the selections, the step and how far the answer
 * is; this only shows them.
 */
export function QuestionCard(props: QuestionCardProps) {
  const view = signal(props.flow.view());
  cleanup(props.flow.onChange((next) => view.set(next)));

  const locked = computed(() => answerLocked(view().phase));
  const cardWidth = signal(600);
  const narrowCard = computed(() => isMobileLayout() || cardWidth() < 440);
  const current = computed(() => view().questions[view().index]);
  const error = computed(() =>
    view().phase === "rejected" ? (view().error?.message ?? null) : null,
  );
  // What the host answers shows as the phase; the rejection of the call adds nothing.
  const submit = () => void props.flow.next().catch(() => {});
  const dismiss = () => void props.flow.dismiss().catch(() => {});

  return (
    <SpringReveal from="up" distance={6}>
      <ReadingCanvas
        variant="elevated"
        onLayout={({ bounds }) => {
          const w = Math.round(bounds.size.width);
          if (w > 0) cardWidth.set(w);
        }}
        class={
          isMobileLayout()
            ? "rounded-[20px] overflow-hidden"
            : "rounded-xl overflow-hidden"
        }
      >
        <View
          class={
            isMobileLayout()
              ? `min-h-[48px] flex-row items-center gap-2.5 ${desktopLine("border-b border-ait-divider")} bg-ait-card-header px-5 py-3.5`
              : `min-h-[48px] flex-row items-center gap-2.5 ${desktopLine("border-b border-ait-divider")} bg-ait-card-header px-4 py-3`
          }
        >
          <View class="h-2 w-2 shrink-0 rounded-full bg-warning" />
          <OverflowText
            text={props.title}
            align="start"
            trigger="hover"
            class="text-sm font-medium text-foreground"
            fadeWidth={16}
            surfaceToken="ait-card-header"
          />
        </View>
        <View class={isMobileLayout() ? "gap-4 px-5 pt-3.5 pb-5" : "gap-3.5 px-4 pt-3 pb-4"}>
        <If when={props.reason}>
          {(reason) => <Text class="text-xs text-muted-foreground">{reason()}</Text>}
        </If>

        <If when={view().questions.length > 1}>
          <View class={isMobileLayout() ? "flex-row flex-wrap items-center gap-2" : "flex-row flex-wrap items-center gap-1.5"}>
            <Each of={view().questions} key={(question) => question.name}>
              {(question, index) => (
                <Button
                  size="sm"
                  pill={isMobileLayout()}
                  variant={index() === view().index ? "secondary" : "ghost"}
                  disabled={locked()}
                  onPress={() => props.flow.goTo(index())}
                >
                  {question().header}
                </Button>
              )}
            </Each>
          </View>
        </If>

        <If when={current()}>
          {(question) => (
            <View class="gap-2.5">
              <Text class="text-sm font-medium text-foreground">
                {question().question}
              </Text>
              <View class="gap-1.5">
                <Each of={question().options} key={(option) => option.label}>
                  {(option, index) => (
                    <View
                      role={question().multiSelect ? "checkbox" : "radio"}
                      disabled={locked()}
                      accessibilityLabel={option().label}
                      accessibilityState={{
                        selected: option().selected,
                        checked: option().selected,
                        disabled: locked(),
                      }}
                      onPress={() => {
                        if (!locked()) props.flow.toggle(question().name, index());
                      }}
                      class={`${
                        isMobileLayout()
                          ? "min-h-[52px] flex-row items-start gap-3 rounded-xl border px-4 py-3"
                          : "flex-row items-start gap-3 rounded-lg border px-3 py-2.5"
                      } ${
                        option().selected
                          ? "border-primary bg-ait-selected"
                          : "border-ait-divider bg-background hover:bg-ait-hover"
                      } ${locked() ? "opacity-50" : ""}`}
                    >
                      <View
                        class={`mt-0.5 size-4 shrink-0 items-center justify-center border ${
                          question().multiSelect ? "rounded" : "rounded-full"
                        } ${
                          option().selected
                            ? "border-primary bg-primary"
                            : "border-muted-foreground/50 bg-transparent"
                        }`}
                      >
                        <If when={option().selected}>
                          <If
                            when={question().multiSelect}
                            else={<View class="size-1.5 rounded-full bg-primary-foreground" />}
                          >
                            <Icon icon={CheckIcon} size={10} tint={token("primary-foreground")} />
                          </If>
                        </If>
                      </View>
                      <View class="min-w-0 flex-1 gap-0.5">
                        <Text
                          class={`${isMobileLayout() ? "text-[15px]" : "text-sm"} ${
                            option().selected ? "font-medium text-foreground" : "text-foreground"
                          }`}
                        >
                          {option().label}
                        </Text>
                        <If when={hasDistinctDescription(option().label, option().description)}>
                          <Text class="text-xs text-muted-foreground">
                            {option().description ?? ""}
                          </Text>
                        </If>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
              <If when={question().options.length === 0 || question().allowOther}>
                <Input
                  size={isMobileLayout() ? "md" : "sm"}
                  accessibilityLabel="Custom answer"
                  multiline={question().multiline}
                  readOnly={locked()}
                  value={question().otherText}
                  placeholder={
                    question().placeholder ??
                    (question().options.length > 0 ? "Other..." : "Type your answer...")
                  }
                  onValueChange={(text) => props.flow.setOther(question().name, text)}
                  onSubmit={submit}
                />
              </If>
            </View>
          )}
        </If>

        <PermissionStatus
          phase={view().phase}
          errorMessage={error()}
          onCheckStatus={props.onCheckStatus}
          onViewSession={props.onViewSession}
        />

        <If
          when={narrowCard()}
          else={
            <ActionBar class="gap-3 pt-1">
              <Button
                size="md"
                variant="secondary"
                disabled={locked()}
                onPress={dismiss}
              >
                {view().dismissLabel}
              </Button>
              <Button size="md" disabled={!view().canGoNext || locked()} onPress={submit}>
                {view().isLast ? "Submit" : "Next"}
              </Button>
            </ActionBar>
          }
        >
          <View class="gap-2.5 pt-1">
            <Button
              size="md"
              pill={isMobileLayout()}
              variant="secondary"
              class="w-full"
              disabled={locked()}
              onPress={dismiss}
            >
              {view().dismissLabel}
            </Button>
            <Button
              size="md"
              pill={isMobileLayout()}
              class="w-full"
              disabled={!view().canGoNext || locked()}
              onPress={submit}
            >
              {view().isLast ? "Submit" : "Next"}
            </Button>
          </View>
        </If>
        </View>
      </ReadingCanvas>
    </SpringReveal>
  );
}
