// Inline code-review comments: the form and cards shown under diff lines, and the floating
// button that hands the drafts to an agent's composer as one `review` attachment.
import { Text, View } from "nsh";

import type { ReviewCommentDraft } from "@/contracts";
import { type ComposerRecipient, SendIcon } from "@/panels/files";
import {
  BotIcon,
  Button,
  IconButton,
  Input,
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuTrigger,
  PencilIcon,
  SpringReveal,
  Trash2Icon,
} from "@/ui";

export interface CommentAnchor {
  readonly path: string;
  readonly side: "old" | "new";
  readonly number: number;
}

export function CommentForm(props: {
  anchor: CommentAnchor;
  value: string;
  onValueChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: (body: string) => void;
  submitLabel?: string;
}) {
  const submit = () => {
    const text = props.value.trim();
    if (text) props.onSubmit(text);
  };
  return (
    <View class="gap-2 bg-muted px-3 py-2.5">
      <Text class="text-xs text-muted-foreground">
        {`${props.anchor.path} · line ${props.anchor.number}${props.anchor.side === "old" ? " (before)" : ""}`}
      </Text>
      <Input
        multiline
        grow={8}
        autoFocus
        value={props.value}
        onValueChange={props.onValueChange}
        onSubmit={submit}
        submitBehavior="submit"
        placeholder="Leave a comment"
        accessibilityLabel="Review comment"
      />
      <View class="flex-row justify-end gap-2">
        <Button size="sm" variant="ghost" accessibilityLabel="Cancel review comment" onPress={props.onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={!props.value.trim()}
          accessibilityLabel="Save review comment"
          onPress={submit}
        >
          {props.submitLabel ?? "Comment"}
        </Button>
      </View>
    </View>
  );
}

export function CommentCard(props: {
  draft: ReviewCommentDraft;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <View class="flex-row items-start gap-2 bg-muted px-3 py-2">
      <Text class="min-w-0 flex-1 text-sm text-foreground">{props.draft.body}</Text>
      <View class="flex-row items-center gap-1">
        <IconButton
          size="sm"
          icon={PencilIcon}
          accessibilityLabel="Edit review comment"
          onPress={props.onEdit}
        />
        <IconButton
          size="sm"
          icon={Trash2Icon}
          accessibilityLabel="Delete review comment"
          onPress={props.onRemove}
        />
      </View>
    </View>
  );
}

export function SendReviewButton(props: {
  count: number;
  recipients: readonly ComposerRecipient[];
  onSend: (recipient?: ComposerRecipient) => void;
}) {
  const label = () => `Send feedback (${props.count})`;
  return (
    <If when={props.count > 0}>
      <SpringReveal from="up" class="absolute right-4 bottom-4">
        <If
          when={props.recipients.length > 1}
          else={
            <Button icon={SendIcon} onPress={() => props.onSend(props.recipients[0])}>
              {label()}
            </Button>
          }
        >
          <Menu>
            <MenuTrigger icon={SendIcon}>{label()}</MenuTrigger>
            <MenuContent>
              <MenuGroup>
                <MenuGroupLabel>Choose an agent</MenuGroupLabel>
                <Each of={props.recipients} key={(item) => item.composerKey}>
                  {(item) => (
                    <MenuItem icon={BotIcon} onSelect={() => props.onSend(item())}>
                      {item().label}
                    </MenuItem>
                  )}
                </Each>
              </MenuGroup>
            </MenuContent>
          </Menu>
        </If>
      </SpringReveal>
    </If>
  );
}
