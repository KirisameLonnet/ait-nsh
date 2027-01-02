// The Host's rules for guests of its shares (`rules.list` / `rules.set`), as the original app's
// access rules page. Every change writes the whole list once; nothing shows that the Host has not
// confirmed.

import { computed, signal, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import type { AccessRule, HostShares, RecentDenial } from "@/contracts/host-settings";
import { isGuestHost } from "@/hosts";
import { HostSharingSheet } from "@/sharing";
import { Badge, Button, Input } from "@/ui";

import {
  ALL_SHARES,
  buildSubject,
  type ClientKind,
  denialContext,
  denialLine,
  KINDS,
  LABELS,
  MAX_RULES,
  OPERATIONS,
  permissionLabel,
  ruleEffect,
  ruleSentence,
  shareHint,
  shareLabel,
  SUBJECTS,
  type Target,
  TIMES,
  groupName,
} from "./access-model";
import { HostCard, HostRow, HostSectionHeader, LoadError, Notice, WriteProblem } from "./common";
import { ChoiceSelect } from "./select";
import { createHostData, createWriter, useHostSettingsPort } from "./state";
import { SettingsDivider } from "../settings-ui";

interface Loaded {
  readonly rules: readonly AccessRule[];
  readonly denials: readonly RecentDenial[];
  readonly shares: HostShares;
}

const choices = (values: readonly string[]) => values.map((value) => ({ value, label: LABELS[value] ?? value }));

function Field(props: { readonly label: string; readonly children: import("nsh").JSX.Element }) {
  return (
    <View class="w-56 gap-1">
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      {props.children}
    </View>
  );
}

export function HostAccessRulesSettingsPage(props: { readonly serverId: string }) {
  const store = AitStoreContext();
  const port = useHostSettingsPort();
  const sharingOpen = signal(false);
  const host = computed(() => store.hosts().find((one) => one.id === props.serverId));
  const hostName = computed(() => host()?.name ?? props.serverId);
  const isGuest = computed(() => isGuestHost(host()));
  const online = () => port.host(props.serverId).online;
  const data = createHostData<Loaded>(online, async () => {
    try {
      const [rules, shares] = await Promise.all([port.accessRules(props.serverId), port.shares(props.serverId)]);
      const accepted = shares.shares.filter((share) => share.state === "accepted" && share.shareId);
      return { rules: rules.rules, denials: rules.recentDenials, shares: { ...shares, shares: accepted } };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Could not load sharing settings. ${detail}`);
    }
  });
  const writer = createWriter();

  const save = (rules: readonly AccessRule[]) =>
    writer.run("Could not update sharing", async () => {
      const loaded = data.value();
      if (!loaded) return;
      const result = await port.setAccessRules(props.serverId, rules);
      data.set({ ...loaded, rules: result.rules, denials: result.recentDenials });
    });

  const target = signal<Target>("everyone");
  const id = signal("");
  const kind = signal<ClientKind>("web");
  const operation = signal<AccessRule["operation"]>("write");
  const scope = signal(ALL_SHARES);
  const when = signal<AccessRule["when"]>("night");
  const requested = signal<"deny" | "allow">("deny");

  const scopes = computed(() => [
    { value: ALL_SHARES, label: "All shares" },
    ...(data.value()?.shares.shares ?? []).map((share) => ({
      value: share.shareId ?? "",
      label: `${shareLabel(share)} · ${groupName(data.value()!.shares, share.groupId)}`,
    })),
  ]);
  const groups = computed(() =>
    (data.value()?.shares.groups ?? []).map((group) => ({ value: group.groupId, label: group.name })),
  );
  const scopeShare = computed(() => data.value()?.shares.shares.find((share) => share.shareId === scope()));
  const customScope = computed(() => typeof scopeShare()?.permission === "object");
  // A global rule cannot widen custom permissions.
  const effect = computed(() => (customScope() ? "deny" : requested()));
  const subject = computed(() => buildSubject(target(), id(), kind()));
  const shareId = () => (scope() === ALL_SHARES ? null : scope());
  const preview = computed(() => {
    const loaded = data.value();
    if (!loaded) return "";
    const sentence = ruleSentence(loaded.shares, loaded.denials, subject(), target(), operation(), shareId());
    return when() === "always" ? sentence : `${sentence}, ${(LABELS[when()] ?? "").toLowerCase()}`;
  });
  const badId = () => (target() === "device" || target() === "user") && id().trim() !== "" && subject() === null;
  const full = () => (data.value()?.rules.length ?? 0) >= MAX_RULES;
  const add = () => {
    const loaded = data.value();
    const who = subject();
    if (!loaded || !who || full()) return;
    void save([
      ...loaded.rules,
      { subject: who, operation: operation(), shareId: shareId(), when: when(), allow: effect() === "allow" },
    ]);
  };
  const customNote = () =>
    customScope() ||
    (scope() === ALL_SHARES && data.value()?.shares.shares.some((share) => typeof share.permission === "object"));

  return (
    <View class="gap-7">
      <HostSectionHeader description="Shares determine what guests can do. Rules can expand or restrict guest access without affecting you." />
      <If when={!online()}>
        <Notice text="This Host is unavailable. Connect to it to manage sharing." />
      </If>
      <If when={data.error()}>
        {(message) => <LoadError message={message()} onRetry={() => void data.reload()} />}
      </If>
      <If when={online() && data.value() === undefined && data.error() == null}>
        <Notice text="Loading…" />
      </If>
      <WriteProblem
        problem={writer.problem()}
        onReload={() => {
          writer.clear();
          void data.reload();
        }}
      />

      <If when={online() && data.value() !== undefined}>
        <View class="gap-2">
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <Text class="text-sm font-semibold text-foreground">Default access from shares</Text>
            <If when={!isGuest()}>
              <View class="flex-row items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  accessibilityLabel="Edit in Shared"
                  onPress={() => store.openSettings("sharing", props.serverId)}
                >
                  Edit in Shared
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  accessibilityLabel="Share this node"
                  onPress={() => sharingOpen.set(true)}
                >
                  Share…
                </Button>
              </View>
            </If>
          </View>
          <If when={(data.value()?.shares.shares.length ?? 0) > 0}>
            <HostCard class="px-5 py-2">
              <Each of={data.value()?.shares.shares ?? []} key={(share) => share.settingId}>
                {(share) => (
                  <HostRow
                    title={shareLabel(share())}
                    description={shareHint(data.value()!.shares, share())}
                    trailing={
                      <Badge size="sm" variant="outline">
                        {permissionLabel(share().permission) ?? ""}
                      </Badge>
                    }
                  />
                )}
              </Each>
            </HostCard>
          </If>
          <Text class="text-xs text-muted-foreground">
            {(data.value()?.shares.shares.length ?? 0) > 0
              ? "Guests cannot see or act on unshared resources."
              : "Use the menu on a workspace or project, or open Host settings to share a whole node."}
          </Text>
        </View>

        <View class="gap-2">
          <Text class="text-sm font-semibold text-foreground">Add rules to shared resources</Text>
          <HostCard class="gap-3 p-5">
            <View class="flex-row flex-wrap gap-2">
              <Field label="Who">
                <ChoiceSelect
                  label="Who"
                  value={target()}
                  options={choices(SUBJECTS)}
                  onChange={(next) => {
                    target.set(next as Target);
                    id.set(next === "group" ? (groups()[0]?.value ?? "") : "");
                  }}
                />
              </Field>
              <If when={target() === "group"}>
                <Field label="Group">
                  <ChoiceSelect label="Group" value={id() || null} options={groups()} onChange={(next) => id.set(next)} />
                </Field>
              </If>
              <If when={target() === "kind"}>
                <Field label="Client">
                  <ChoiceSelect
                    label="Client"
                    value={kind()}
                    options={choices(KINDS)}
                    onChange={(next) => kind.set(next as ClientKind)}
                  />
                </Field>
              </If>
              <Field label="Operation">
                <ChoiceSelect
                  label="Operation"
                  value={operation()}
                  options={choices(OPERATIONS)}
                  onChange={(next) => operation.set(next as AccessRule["operation"])}
                />
              </Field>
              <Field label="Scope">
                <ChoiceSelect label="Scope" value={scope()} options={scopes()} onChange={(next) => scope.set(next)} />
              </Field>
              <Field label="When">
                <ChoiceSelect
                  label="When"
                  value={when()}
                  options={choices(TIMES)}
                  onChange={(next) => when.set(next as AccessRule["when"])}
                />
              </Field>
              <Field label="Effect">
                <ChoiceSelect
                  label="Effect"
                  value={effect()}
                  disabled={customScope()}
                  options={choices(["deny", "allow"])}
                  onChange={(next) => requested.set(next as "deny" | "allow")}
                />
              </Field>
            </View>
            <If when={target() === "user" || target() === "device"}>
              <View class="gap-1">
                <Text class="text-xs text-muted-foreground">{LABELS[target()]}</Text>
                <Input
                  size="sm"
                  accessibilityLabel={target() === "user" ? "User UUID" : "Device UUID"}
                  value={id()}
                  placeholder={`${LABELS[target()]} UUID`}
                  onValueChange={(next) => id.set(next)}
                />
                <If when={badId()}>
                  <Text class="text-xs text-destructive">UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)</Text>
                </If>
              </View>
            </If>
            <SettingsDivider />
            <View class="flex-row items-center justify-between gap-3">
              <View class="min-w-0 flex-1">
                <Text class="text-xs text-muted-foreground">
                  Preview: {preview()} → {LABELS[effect()]}
                </Text>
              </View>
              <Button size="sm" disabled={subject() === null || writer.busy() || full()} onPress={add}>
                Add rule
              </Button>
            </View>
            <Text class="text-xs text-muted-foreground">
              Denials take priority. Rules apply only to shared resources and use host time.
            </Text>
            <If when={customNote()}>
              <Text class="text-xs text-muted-foreground">Global rules can only restrict custom permissions.</Text>
            </If>
          </HostCard>

          <If when={(data.value()?.rules.length ?? 0) > 0}>
            <HostCard class="px-5 py-2">
              <Each of={data.value()?.rules ?? []} key={(rule, index) => `${index}:${JSON.stringify(rule)}`}>
                {(rule, index) => {
                  const sentence = () =>
                    ruleSentence(
                      data.value()!.shares,
                      data.value()!.denials,
                      rule().subject,
                      "everyone",
                      rule().operation,
                      rule().shareId,
                    );
                  const detail = () =>
                    rule().when === "always"
                      ? ruleEffect(data.value()!.shares, rule())
                      : `${ruleEffect(data.value()!.shares, rule())} · ${LABELS[rule().when]}`;
                  return (
                    <HostRow
                      title={sentence()}
                      description={detail()}
                      trailing={
                        <View class="flex-row items-center gap-2">
                          <Badge size="sm" variant="outline">
                            {rule().allow ? "Allow" : "Deny"}
                          </Badge>
                          <Button
                            size="sm"
                            variant="ghost"
                            accessibilityLabel={`Remove · ${sentence()}`}
                            disabled={writer.busy()}
                            onPress={() => void save(data.value()!.rules.filter((_, at) => at !== index()))}
                          >
                            Remove
                          </Button>
                        </View>
                      }
                    />
                  );
                }}
              </Each>
            </HostCard>
          </If>
          <Text class="text-xs text-muted-foreground">
            Guests cannot manage shares, Bots or schedules. Workspace access does not grant control of your Agents.
            Guests with legacy full Host access can still update, restart or stop the service. Read and write rules do
            not restrict these three actions.
          </Text>
        </View>

        <If when={(data.value()?.denials.length ?? 0) > 0}>
          <View class="gap-2">
            <Text class="text-sm font-semibold text-foreground">Recently blocked</Text>
            <HostCard class="px-5 py-2">
              <Each of={data.value()?.denials ?? []}>
                {(denial) => (
                  <HostRow
                    title={denialLine(denial(), data.value()!.denials)}
                    description={denialContext(data.value()!.shares, denial())}
                    trailing={<View />}
                  />
                )}
              </Each>
            </HostCard>
          </View>
        </If>
      </If>

      <If when={!isGuest()}>
        <HostSharingSheet
          open={sharingOpen()}
          serverId={props.serverId}
          hostName={hostName()}
          onClose={() => sharingOpen.set(false)}
        />
      </If>
    </View>
  );
}
