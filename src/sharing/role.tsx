// Role selection, permission badges, and custom permissions editor aligned 1:1 with upstream
// `vendor/ait/apps/mobile/src/components/sharing/share-permission.tsx` and `custom-permissions.tsx`.

import { computed, Scroll, signal, Text, View } from "nsh";

import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
} from "@/ui";

import type {
  CustomAccess,
  ShareAccessLevel,
  ShareGrant,
  SharePermission,
  ShareResourceKind,
  ShareSetInput,
  ShareSetting,
} from "./port";

export const PERMISSION_LABELS: Readonly<Record<SharePermission, string>> = {
  viewer: "Viewer",
  submitter: "Submitter",
  collaborator: "Collaborator",
  operate: "Legacy access",
  custom: "Custom",
};

export function grantPermissionKey(grant: ShareGrant | string): SharePermission | null {
  const key = typeof grant === "string" ? grant : "custom";
  if (
    key === "viewer" ||
    key === "submitter" ||
    key === "collaborator" ||
    key === "operate" ||
    key === "custom"
  ) {
    return key;
  }
  return null;
}

export function isElevatedGrant(grant: ShareGrant): boolean {
  if (typeof grant === "string") return grant !== "viewer";
  return grant.custom.create || grant.custom.control === "own" || grant.custom.terminal === "edit";
}

/** Builds a `share.set.request` body that preserves audience/group/recipients when changing role. */
export function changeRolePayload(setting: ShareSetting, permission: ShareGrant): ShareSetInput {
  return {
    resourceKind: setting.resourceKind,
    resourceKey: setting.resourceKey,
    ...(setting.audience !== "people" && setting.groupId ? { groupId: setting.groupId } : {}),
    audience: setting.audience,
    recipients: setting.audience === "people" ? [] : [...setting.recipients],
    displayName: setting.displayName ?? undefined,
    projectName: setting.projectName ?? undefined,
    permission,
  };
}

export function initialCustomAccess(grant: ShareGrant): CustomAccess {
  if (typeof grant !== "string") return grant.custom;
  const collaborate = grant === "collaborator" || grant === "operate";
  const inbox = grant === "submitter";
  const level: ShareAccessLevel = inbox ? "disabled" : collaborate ? "edit" : "view";
  return {
    files: level,
    download: !inbox,
    agents: inbox ? "disabled" : "all",
    control: collaborate ? "own" : "disabled",
    create: collaborate,
    approve: false,
    terminal: level,
    git: inbox ? "disabled" : collaborate ? "local" : "view",
  };
}

export function PermissionBadge(props: { readonly permission: ShareGrant | string }) {
  const key = computed(() => grantPermissionKey(props.permission));
  return (
    <If when={key()}>
      {(k) => (
        <Badge size="sm" variant="outline">
          {PERMISSION_LABELS[k()]}
        </Badge>
      )}
    </If>
  );
}

function CustomRow(props: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly disabled?: boolean;
  readonly onChange: (next: string) => void;
}) {
  return (
    <View class="min-h-[36px] flex-row items-center justify-between gap-3">
      <Text
        class={`min-w-0 flex-1 text-sm ${
          props.disabled ? "text-muted-foreground" : "text-foreground"
        }`}
      >
        {props.label}
      </Text>
      <View class="w-[164px] shrink-0">
        <Select
          value={props.value}
          disabled={props.disabled}
          onValueChange={(next) => {
            if (next != null) props.onChange(next);
          }}
        >
          <SelectTrigger size="sm" class="w-full" accessibilityLabel={props.label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <Each of={props.options} key={(option) => option.value}>
              {(option) => <SelectItem value={option().value}>{option().label}</SelectItem>}
            </Each>
          </SelectContent>
        </Select>
      </View>
    </View>
  );
}

export function CustomPermissionsDialog(props: {
  readonly open: boolean;
  readonly grant: ShareGrant;
  readonly disabled?: boolean;
  readonly onSave: (custom: CustomAccess) => void;
  readonly onClose: () => void;
}) {
  const draft = signal<CustomAccess>(initialCustomAccess(props.grant));

  const patch = (changes: Partial<CustomAccess>) => {
    draft.update((previous) => {
      const next: CustomAccess = { ...previous, ...changes };
      const agentsDisabled = next.agents === "disabled";
      const control = agentsDisabled ? "disabled" : next.control;
      return {
        ...next,
        control,
        create: agentsDisabled ? false : next.create,
        approve: control === "disabled" ? false : next.approve,
        download: next.files === "disabled" && agentsDisabled ? false : next.download,
      };
    });
  };

  const levelOptions = [
    { value: "disabled", label: "Disabled" },
    { value: "view", label: "View only" },
    { value: "edit", label: "Read and write" },
  ];
  const terminalOptions = [
    { value: "disabled", label: "Disabled" },
    { value: "view", label: "View only" },
    { value: "edit", label: "Interactive" },
  ];
  const agentOptions = [
    { value: "disabled", label: "Disabled" },
    { value: "own", label: "Own only" },
    { value: "all", label: "All" },
  ];
  const gitOptions = [
    { value: "disabled", label: "Disabled" },
    { value: "view", label: "View only" },
    { value: "local", label: "Local changes" },
    { value: "push", label: "Allow push" },
  ];
  const boolOptions = [
    { value: "deny", label: "Deny" },
    { value: "allow", label: "Allow" },
  ];

  const hasWriteRisk = computed(() => {
    const d = draft();
    return d.create || d.control === "own" || d.terminal === "edit";
  });

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent class="max-w-[500px]">
        <DialogHeader>
          <DialogTitle>Custom permissions</DialogTitle>
          <DialogDescription>
            Own agents are those created by the guest through this share. Global rules can only
            restrict custom permissions.
          </DialogDescription>
        </DialogHeader>
        <Scroll style={{ maxHeight: 420 }}>
          <View class="gap-3 py-1">
          <View class="gap-2">
            <CustomRow
              label="Files"
              value={draft().files}
              disabled={props.disabled}
              options={levelOptions}
              onChange={(next) => patch({ files: next as ShareAccessLevel })}
            />
            <CustomRow
              label="Download files and export sessions"
              value={draft().download ? "allow" : "deny"}
              disabled={props.disabled || (draft().files === "disabled" && draft().agents === "disabled")}
              options={boolOptions}
              onChange={(next) => patch({ download: next === "allow" })}
            />
          </View>
          <Separator />
          <View class="gap-2">
            <CustomRow
              label="View sessions"
              value={draft().agents}
              disabled={props.disabled}
              options={agentOptions}
              onChange={(next) => patch({ agents: next as CustomAccess["agents"] })}
            />
            <CustomRow
              label="Create agents"
              value={draft().create ? "allow" : "deny"}
              disabled={props.disabled || draft().agents === "disabled"}
              options={boolOptions}
              onChange={(next) => patch({ create: next === "allow" })}
            />
            <CustomRow
              label="Control own agents"
              value={draft().control === "own" ? "allow" : "deny"}
              disabled={props.disabled || draft().agents === "disabled"}
              options={boolOptions}
              onChange={(next) => patch({ control: next === "allow" ? "own" : "disabled" })}
            />
            <CustomRow
              label="Approve requests from own agents"
              value={draft().approve ? "allow" : "deny"}
              disabled={props.disabled || draft().control === "disabled"}
              options={boolOptions}
              onChange={(next) => patch({ approve: next === "allow" })}
            />
            <If when={draft().control === "disabled"}>
              <Text class="text-xs text-muted-foreground">
                {draft().agents === "disabled"
                  ? "Enable session viewing to create or control agents."
                  : "Allow control of own agents to approve their requests."}
              </Text>
            </If>
          </View>
          <Separator />
          <View class="gap-2">
            <CustomRow
              label="Terminal"
              value={draft().terminal}
              disabled={props.disabled}
              options={terminalOptions}
              onChange={(next) => patch({ terminal: next as ShareAccessLevel })}
            />
            <CustomRow
              label="Git access"
              value={draft().git}
              disabled={props.disabled}
              options={gitOptions}
              onChange={(next) => patch({ git: next as CustomAccess["git"] })}
            />
          </View>
          <If when={hasWriteRisk()}>
            <Text class="text-xs text-warning">
              Agents and terminals can run commands as the host user. File and Git restrictions
              apply only to direct actions.
            </Text>
          </If>
          </View>
        </Scroll>
        <DialogFooter>
          <Button size="sm" variant="ghost" onPress={() => props.onClose()}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={props.disabled}
            onPress={() => props.onSave(draft())}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ShareRoleSelect(props: {
  readonly resourceKind: ShareResourceKind;
  readonly permission: ShareGrant;
  readonly label?: string;
  readonly disabled?: boolean;
  /** Removes the trigger box border for compact / narrow SettingsCard rows. */
  readonly frameless?: boolean;
  readonly onChange: (grant: ShareGrant) => void;
}) {
  const editingCustom = signal(false);
  const currentRole = computed<SharePermission>(() =>
    typeof props.permission === "string" ? props.permission : "custom",
  );
  const roles = computed<readonly SharePermission[]>(() =>
    props.resourceKind === "agent"
      ? ["viewer", "collaborator"]
      : ["viewer", "submitter", "collaborator", "custom"],
  );

  return (
    <View class={props.frameless ? "min-w-[116px] shrink-0" : "w-[136px] shrink-0"}>
      <Select
        value={currentRole()}
        disabled={props.disabled}
        onValueChange={(next) => {
          if (next == null) return;
          if (next === "custom") {
            editingCustom.set(true);
            return;
          }
          if (next !== currentRole()) {
            props.onChange(next as ShareGrant);
          }
        }}
      >
        <SelectTrigger
          size="sm"
          class={props.frameless ? "w-full border-0 bg-transparent px-0" : "w-full"}
          accessibilityLabel={props.label ?? `Permission, ${PERMISSION_LABELS[currentRole()]}`}
        >
          <SelectValue placeholder={PERMISSION_LABELS[currentRole()]} />
        </SelectTrigger>
        <SelectContent>
          <Each of={roles()} key={(role) => role}>
            {(role) => (
              <SelectItem value={role()}>{PERMISSION_LABELS[role()]}</SelectItem>
            )}
          </Each>
        </SelectContent>
      </Select>
      <If when={editingCustom()}>
        <CustomPermissionsDialog
          open
          grant={props.permission}
          disabled={props.disabled}
          onClose={() => editingCustom.set(false)}
          onSave={(custom) => {
            editingCustom.set(false);
            props.onChange({ custom });
          }}
        />
      </If>
    </View>
  );
}
