// The Host's rules for guests of its shares (`rules.list` / `rules.set`), as the original app's
// access rules page. Every change writes the whole list once; nothing shows that the Host has not
// confirmed.

import { computed, signal, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import type { AccessRule, HostShares, RecentDenial } from "@/contracts/host-settings";
import { isGuestHost } from "@/hosts";
import { HostSharingSheet } from "@/sharing";
import {
  Badge,
  Button,
  ExternalLinkIcon,
  IconButton,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  MoreIcon,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  tooltipBubble,
  Trash2Icon,
} from "@/ui";

import {
  ALL_SHARES,
  BLANK_EFFECTS,
  BLANK_OPERATIONS,
  BLANK_TIMES,
  buildSubject,
  type ClientKind,
  denialContext,
  denialLine,
  groupName,
  KINDS,
  LABELS,
  MAX_RULES,
  OPERATIONS,
  permissionLabel,
  ruleEffect,
  ruleHumanSentence,
  shareHint,
  shareLabel,
  SUBJECTS,
  type Target,
  TIMES,
} from "./access-model";
import { LoadError, WriteProblem } from "./common";
import { createHostData, createWriter, useHostSettingsPort } from "./state";
import {
  type Choice,
  SettingsEmpty,
  SettingsGroup,
  SettingsPageBody,
  SettingsRow,
  settingsCardPadX,
} from "../settings-ui";

interface Loaded {
  readonly rules: readonly AccessRule[];
  readonly denials: readonly RecentDenial[];
  readonly shares: HostShares;
}

const SHARED_ACCESS_TIP =
  "Guests cannot see or act on unshared resources. Guests cannot manage shares, Bots or schedules, and workspace access does not grant control of your Agents.";

const ACCESS_RULES_TIP =
  "Rules use host time. Global rules can only restrict custom permissions. Guests with legacy full Host access can still update, restart or stop the service.";

/** Compact inline select used inside the fill-in-the-blank sentence builder. */
function SentenceBlank(props: {
  readonly label: string;
  readonly value: string | null;
  readonly options: readonly Choice[];
  readonly disabled?: boolean;
  readonly onChange: (next: string) => void;
}) {
  return (
    <Select
      value={props.value}
      disabled={props.disabled}
      onValueChange={(next) => {
        if (next != null && next !== props.value) props.onChange(next);
      }}
    >
      <SelectTrigger size="sm" accessibilityLabel={props.label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <Each of={props.options} key={(option) => option.value}>
          {(option) => <SelectItem value={option().value}>{option().label}</SelectItem>}
        </Each>
      </SelectContent>
    </Select>
  );
}

export function HostAccessRulesSettingsPage(props: { readonly serverId: string }) {
  const store = AitStoreContext();
  const port = useHostSettingsPort();
  const sharingOpen = signal(false);
  const composerOpen = signal(false);
  const host = computed(() => store.hosts().find((one) => one.id === props.serverId));
  const hostName = computed(() => host()?.name ?? props.serverId);
  const isGuest = computed(() => isGuestHost(host()));
  const online = () => port.host(props.serverId).online;
  const data = createHostData<Loaded>(online, async () => {
    try {
      const [rules, shares] = await Promise.all([
        port.accessRules(props.serverId),
        port.shares(props.serverId),
      ]);
      const accepted = shares.shares.filter((share) => share.state === "accepted" && share.shareId);
      return {
        rules: rules.rules,
        denials: rules.recentDenials,
        shares: { ...shares, shares: accepted },
      };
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

  const subjectOptions: readonly Choice[] = SUBJECTS.map((value) => ({
    value,
    label: LABELS[value] ?? value,
  }));
  const kindOptions: readonly Choice[] = KINDS.map((value) => ({
    value,
    label: LABELS[value] ?? value,
  }));
  const effectOptions: readonly Choice[] = [
    { value: "deny", label: BLANK_EFFECTS.deny },
    { value: "allow", label: BLANK_EFFECTS.allow },
  ];
  const operationOptions: readonly Choice[] = OPERATIONS.map((value) => ({
    value,
    label: BLANK_OPERATIONS[value],
  }));
  const timeOptions: readonly Choice[] = TIMES.map((value) => ({
    value,
    label: BLANK_TIMES[value],
  }));
  const scopes = computed<readonly Choice[]>(() => [
    { value: ALL_SHARES, label: "in all shares" },
    ...(data.value()?.shares.shares ?? []).map((share) => ({
      value: share.shareId ?? "",
      label: `in ${shareLabel(share)}`,
    })),
  ]);
  const groups = computed<readonly Choice[]>(() =>
    (data.value()?.shares.groups ?? []).map((group) => ({ value: group.groupId, label: group.name })),
  );
  const scopeShare = computed(() =>
    data.value()?.shares.shares.find((share) => share.shareId === scope()),
  );
  const customScope = computed(() => typeof scopeShare()?.permission === "object");
  // A global rule cannot widen custom permissions.
  const effect = computed(() => (customScope() ? "deny" : requested()));
  const subject = computed(() => buildSubject(target(), id(), kind()));
  const shareId = () => (scope() === ALL_SHARES ? null : scope());
  const badId = () =>
    (target() === "device" || target() === "user") && id().trim() !== "" && subject() === null;
  const full = () => (data.value()?.rules.length ?? 0) >= MAX_RULES;

  const resetDraft = () => {
    target.set("everyone");
    id.set("");
    kind.set("web");
    operation.set("write");
    scope.set(ALL_SHARES);
    when.set("night");
    requested.set("deny");
  };

  const add = async () => {
    const loaded = data.value();
    const who = subject();
    if (!loaded || !who || full()) return;
    const ok = await save([
      ...loaded.rules,
      {
        subject: who,
        operation: operation(),
        shareId: shareId(),
        when: when(),
        allow: effect() === "allow",
      },
    ]);
    if (ok) {
      resetDraft();
      composerOpen.set(false);
    }
  };

  const sharesList = () => data.value()?.shares.shares ?? [];
  const rulesList = () => data.value()?.rules ?? [];
  const denialsList = () => data.value()?.denials ?? [];
  const hasCustomShare = computed(() =>
    sharesList().some((share) => typeof share.permission === "object"),
  );
  const customNote = computed(
    () => customScope() || (scope() === ALL_SHARES && hasCustomShare()),
  );
  const hasLegacyAccess = computed(() =>
    sharesList().some((share) => share.permission === "operate"),
  );

  return (
    <SettingsPageBody>
      <If when={!online()}>
        <SettingsGroup title="Shared access" bare>
          <SettingsEmpty message="This Host is unavailable. Connect to it to manage sharing." />
        </SettingsGroup>
      </If>
      <If when={data.error()}>
        {(message) => <LoadError message={message()} onRetry={() => void data.reload()} />}
      </If>
      <If when={online() && data.value() === undefined && data.error() == null}>
        <SettingsGroup title="Shared access">
          <SettingsRow title="Loading…" />
        </SettingsGroup>
      </If>
      <WriteProblem
        problem={writer.problem()}
        onReload={() => {
          writer.clear();
          void data.reload();
        }}
      />

      <If when={online() && data.value() !== undefined}>
        <SettingsGroup
          title="Shared access"
          description="Shares set default guest access; rules override them."
          tooltip={SHARED_ACCESS_TIP}
          bare={sharesList().length === 0}
          action={
            <If when={!isGuest()}>
              <View class="flex-row items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  accessibilityLabel="Share this node"
                  onPress={() => sharingOpen.set(true)}
                >
                  Share…
                </Button>
                <Menu>
                  <MenuTrigger
                    size="sm"
                    variant="ghost"
                    icon={MoreIcon}
                    accessibilityLabel="Sharing actions"
                  />
                  <MenuContent align="end">
                    <MenuItem
                      icon={ExternalLinkIcon}
                      accessibilityLabel="Edit in Shared"
                      onSelect={() => store.openSettings("sharing", props.serverId)}
                    >
                      Edit in Shared
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </View>
            </If>
          }
        >
          <If
            when={sharesList().length > 0}
            else={
              <SettingsEmpty message="No active shares yet. Share a workspace, project, or this node." />
            }
          >
            <Each of={sharesList()} key={(share) => share.settingId}>
              {(share) => (
                <SettingsRow
                  title={shareLabel(share())}
                  description={shareHint(data.value()!.shares, share())}
                  trailing={
                    <Badge size="sm">{permissionLabel(share().permission) ?? ""}</Badge>
                  }
                />
              )}
            </Each>
          </If>
        </SettingsGroup>

        <SettingsGroup
          title="Access rules"
          description="Denials take priority and apply only to shared resources."
          tooltip={ACCESS_RULES_TIP}
          bare={rulesList().length === 0 && !composerOpen()}
          action={
            <If when={!composerOpen()}>
              <Button
                size="sm"
                variant="outline"
                disabled={writer.busy() || full()}
                onPress={() => composerOpen.set(true)}
              >
                Add rule
              </Button>
            </If>
          }
        >
          <If when={rulesList().length === 0 && !composerOpen()}>
            <SettingsEmpty message="No access rules yet." />
          </If>

          <If when={rulesList().length > 0}>
            <Each
              of={rulesList()}
              key={(rule, index) => `${index}:${JSON.stringify(rule)}`}
            >
              {(rule, index) => {
                const sentence = () =>
                  ruleHumanSentence(data.value()!.shares, denialsList(), rule());
                const detail = () =>
                  rule().when === "always"
                    ? ruleEffect(data.value()!.shares, rule())
                    : `${LABELS[rule().when]} · ${ruleEffect(data.value()!.shares, rule())}`;
                return (
                  <SettingsRow
                    title={sentence()}
                    description={detail()}
                    wrapTitle
                    wrapDescription
                    trailing={
                      <IconButton
                        size="sm"
                        variant="ghost"
                        icon={Trash2Icon}
                        accessibilityLabel={`Remove · ${sentence()}`}
                        tooltip={tooltipBubble("Remove")}
                        disabled={writer.busy()}
                        onPress={() =>
                          void save(rulesList().filter((_, at) => at !== index()))
                        }
                      />
                    }
                  />
                );
              }}
            </Each>
          </If>

          <If when={composerOpen()}>
            <View class="gap-3 py-3">
              <View class="flex-row flex-wrap items-center gap-2">
                <SentenceBlank
                  label="Who"
                  value={target()}
                  options={subjectOptions}
                  onChange={(next) => {
                    target.set(next as Target);
                    id.set(next === "group" ? (groups()[0]?.value ?? "") : "");
                  }}
                />
                <If when={target() === "group"}>
                  <SentenceBlank
                    label="Group"
                    value={id() || null}
                    options={groups()}
                    onChange={(next) => id.set(next)}
                  />
                </If>
                <If when={target() === "kind"}>
                  <SentenceBlank
                    label="Client"
                    value={kind()}
                    options={kindOptions}
                    onChange={(next) => kind.set(next as ClientKind)}
                  />
                </If>
                <SentenceBlank
                  label="Effect"
                  value={effect()}
                  disabled={customScope()}
                  options={effectOptions}
                  onChange={(next) => requested.set(next as "deny" | "allow")}
                />
                <SentenceBlank
                  label="Operation"
                  value={operation()}
                  options={operationOptions}
                  onChange={(next) => operation.set(next as AccessRule["operation"])}
                />
                <SentenceBlank
                  label="Scope"
                  value={scope()}
                  options={scopes()}
                  onChange={(next) => scope.set(next)}
                />
                <SentenceBlank
                  label="When"
                  value={when()}
                  options={timeOptions}
                  onChange={(next) => when.set(next as AccessRule["when"])}
                />
              </View>

              <If when={target() === "user" || target() === "device"}>
                <View class="gap-1">
                  <Input
                    size="sm"
                    accessibilityLabel={target() === "user" ? "User UUID" : "Device UUID"}
                    value={id()}
                    placeholder={`${LABELS[target()]} UUID`}
                    onValueChange={(next) => id.set(next)}
                  />
                  <If when={badId()}>
                    <Text class="text-xs text-destructive">
                      UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)
                    </Text>
                  </If>
                </View>
              </If>

              <If when={customNote()}>
                <Text class="text-xs text-muted-foreground">
                  Global rules can only restrict custom permissions.
                </Text>
              </If>

              <View class="flex-row items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={writer.busy()}
                  onPress={() => {
                    resetDraft();
                    composerOpen.set(false);
                  }}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={subject() === null || writer.busy() || full()}
                  onPress={() => void add()}
                >
                  Save rule
                </Button>
              </View>
            </View>
          </If>
        </SettingsGroup>

        <If when={hasCustomShare() && !composerOpen()}>
          <Text class={`${settingsCardPadX()} text-xs text-muted-foreground`}>
            Global rules can only restrict custom permissions.
          </Text>
        </If>
        <If when={hasLegacyAccess()}>
          <Text class={`${settingsCardPadX()} text-xs text-muted-foreground`}>
            Guests with legacy full Host access can still update, restart or stop the service. Read
            and write rules do not restrict these three actions.
          </Text>
        </If>

        <If when={denialsList().length > 0}>
          <SettingsGroup title="Recently blocked">
            <Each of={denialsList()}>
              {(denial) => (
                <SettingsRow
                  title={denialLine(denial(), denialsList())}
                  description={denialContext(data.value()!.shares, denial())}
                  wrapTitle
                  wrapDescription
                />
              )}
            </Each>
          </SettingsGroup>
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
    </SettingsPageBody>
  );
}
