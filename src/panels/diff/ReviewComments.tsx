// Inline code-review comments: the form and cards shown under diff lines, and the floating
// button that hands the drafts to an agent's composer as one `review` attachment.
import { signal, Text, View } from "nsh";

import type { ReviewCommentDraft } from "@/contracts";
import { CloseIcon, SendIcon } from "@/panels/files";
import { Button, IconButton, Input, SpringReveal } from "@/ui";

export interface CommentAnchor {
  readonly path: string;
  readonly side: "old" | "new";
  readonly number: number;
}

export function CommentForm(props: {
  anchor: CommentAnchor;
  onCancel: () => void;
  onSubmit: (body: string) => void;
}) {
  const body = signal("");
  const submit = () => {
    const text = body().trim();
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
        value={body()}
        onValueChange={(value) => body.set(value)}
        onSubmit={submit}
        submitBehavior="submit"
        placeholder="Leave a review comment"
        accessibilityLabel="Review comment"
      />
      <View class="flex-row justify-end gap-2">
        <Button size="sm" variant="ghost" onPress={props.onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={!body().trim()} onPress={submit}>
          Add comment
        </Button>
      </View>
    </View>
  );
}

export function CommentCard(props: { draft: ReviewCommentDraft; onRemove: () => void }) {
  return (
    <View class="flex-row items-start gap-2 bg-muted px-3 py-2">
      <Text class="min-w-0 flex-1 text-sm text-foreground">{props.draft.body}</Text>
      <IconButton size="sm" icon={CloseIcon} accessibilityLabel="Delete comment" onPress={props.onRemove} />
    </View>
  );
}

export function SendReviewButton(props: { count: number; onSend: () => void }) {
  return (
    <If when={props.count > 0}>
      <SpringReveal from="up" class="absolute right-4 bottom-4">
        <Button icon={SendIcon} onPress={props.onSend}>
          {`Send ${props.count} review ${props.count === 1 ? "comment" : "comments"}`}
        </Button>
      </SpringReveal>
    </If>
  );
}
