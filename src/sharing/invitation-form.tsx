// ADR-316 direct-share invitation link form, aligned with upstream
// `vendor/ait/apps/mobile/src/components/sharing/share-invitation-form.tsx`.
// - Issued links are bound to (center, accountId, shareId) and wiped immediately when any changes.
// - Writes are sent once: `core_connection_lost`, `core_timeout`, and `core_offline` all lock
//   re-issuing and offer "Check status" rather than letting the user blindly issue duplicates.

import { Clipboard, computed, effect, signal, Text, token, View } from "nsh";

import { Button, CheckIcon, Icon, Input } from "@/ui";

import { CopyIcon } from "./icons";
import { normalizeCenterUrl } from "./invite-link";
import {
  isUnknownShareOutcome,
  SHARE_INVITE_UNKNOWN_RESULT,
  shareErrorMessage,
  useSharingPort,
} from "./state";

interface IssuedLinkBinding {
  readonly url: string;
  readonly center: string;
  readonly accountId: string | null;
  readonly shareId: string;
}

export function ShareInvitationForm(props: {
  readonly center: string;
  readonly shareId: string;
  readonly disabled?: boolean;
  /** Reads the share again; the form stays locked until it answers `true`. */
  readonly onCheckStatus: () => Promise<boolean>;
}) {
  const port = useSharingPort();
  const recipient = signal("");
  const submitting = signal(false);
  const binding = signal<IssuedLinkBinding | null>(null);
  const copied = signal(false);
  const error = signal<string | null>(null);
  const unknown = signal(false);

  const scopeCenter = computed(() => normalizeCenterUrl(props.center));
  const scopeAccountId = computed(() => port.account().accountId);

  // Immediately wipe any secret token if center, account ID, or share ID changes.
  effect(() => {
    const currentCenter = scopeCenter();
    const currentAccountId = scopeAccountId();
    const currentShareId = props.shareId;
    const held = binding();
    if (
      held &&
      (held.center !== currentCenter ||
        held.accountId !== currentAccountId ||
        held.shareId !== currentShareId)
    ) {
      binding.set(null);
      copied.set(false);
      error.set(null);
      unknown.set(false);
    }
  });

  const link = computed(() => {
    const held = binding();
    if (!held) return null;
    if (
      held.center !== scopeCenter() ||
      held.accountId !== scopeAccountId() ||
      held.shareId !== props.shareId
    ) {
      return null;
    }
    return held.url;
  });

  const locked = computed(() => props.disabled === true || submitting() || unknown());

  const canSubmit = computed(() => {
    const contact = recipient().trim();
    return Boolean(contact && contact !== "@" && !locked());
  });

  const generate = async () => {
    if (!canSubmit()) return;
    const targetCenter = scopeCenter();
    const targetAccountId = scopeAccountId();
    const targetShareId = props.shareId;
    submitting.set(true);
    binding.set(null);
    copied.set(false);
    error.set(null);
    unknown.set(false);
    try {
      const issued = await port.createInvitation(props.center, targetShareId, recipient().trim());
      // An account ID still unresolved when the request left is the one the port verified.
      const accountId = targetAccountId ?? scopeAccountId();
      if (
        scopeCenter() !== targetCenter ||
        scopeAccountId() !== accountId ||
        props.shareId !== targetShareId
      ) {
        return;
      }
      binding.set({
        url: issued,
        center: targetCenter,
        accountId,
        shareId: targetShareId,
      });
    } catch (cause) {
      if (isUnknownShareOutcome(cause)) {
        unknown.set(true);
        error.set(SHARE_INVITE_UNKNOWN_RESULT);
      } else {
        error.set(shareErrorMessage(cause) || "Could not generate an invitation link.");
      }
    } finally {
      submitting.set(false);
    }
  };

  const copy = async () => {
    const current = link();
    if (!current) return;
    error.set(null);
    try {
      await Clipboard.writeText(current);
      copied.set(true);
    } catch {
      error.set("Unable to copy to clipboard.");
    }
  };

  return (
    <View class="gap-2">
      <View class="flex-row flex-wrap items-center gap-2">
        <View class="min-w-[160px] flex-1">
          <Input
            size="sm"
            accessibilityLabel="Email or username"
            placeholder="Email or username"
            value={recipient()}
            disabled={locked()}
            onValueChange={(value) => {
              recipient.set(value);
              binding.set(null);
              error.set(null);
              copied.set(false);
            }}
          />
        </View>
        <Button
          size="sm"
          disabled={!canSubmit()}
          pending={submitting()}
          onPress={() => void generate()}
        >
          Generate invitation link
        </Button>
      </View>

      <If when={link()}>
        {(issued) => (
          <View class="flex-row items-center gap-2 rounded-lg bg-muted px-3 py-2">
            <Text class="line-clamp-2 min-w-0 flex-1 font-mono text-xs text-foreground">
              {issued()}
            </Text>
            <Button
              size="sm"
              variant="outline"
              accessibilityLabel={copied() ? "Copied" : "Copy link"}
              onPress={() => void copy()}
            >
              <View class="flex-row items-center gap-1.5">
                <Icon
                  icon={copied() ? CheckIcon : CopyIcon}
                  size={12}
                  tint={token(copied() ? "success" : "foreground")}
                />
                <Text class={`text-xs ${copied() ? "text-success" : "text-foreground"}`}>
                  {copied() ? "Copied" : "Copy link"}
                </Text>
              </View>
            </Button>
          </View>
        )}
      </If>

      <If when={error()}>
        {(message) => (
          <View class="items-start gap-1.5">
            <Text class="text-xs text-destructive">{message()}</Text>
            <If when={unknown()}>
              <Button
                size="sm"
                variant="outline"
                onPress={() => {
                  void props.onCheckStatus().then((read) => {
                    if (!read) return;
                    unknown.set(false);
                    error.set(null);
                  });
                }}
              >
                Check status
              </Button>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
