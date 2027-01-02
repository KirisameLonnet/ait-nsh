// App-harmonized `TextView` wrapper over `shadcn-nsh`'s `TextView`.
// Automatically injects the shared borderless Markdown table styles from `./markdown-styles`
// while preserving caller `classes`/`styles`, cross-cell selection/copy, and static parsers.

import { colorScheme, computed, split } from "nsh";
import {
  TextView as BaseTextView,
  type TextViewClasses,
  type TextViewCustomNode,
  type TextViewDocument,
  type TextViewImage,
  type TextViewProps,
  type TextViewRef,
} from "shadcn-nsh";

import { AitStoreContext } from "@/contracts";

import {
  markdownTableClasses,
  markdownTableStyles,
  mergeTextViewClasses,
  mergeTextViewStyles,
  prefersHighContrast,
} from "./markdown-styles";

export type {
  TextViewClasses,
  TextViewCustomNode,
  TextViewDocument,
  TextViewImage,
  TextViewProps,
  TextViewRef,
};

function TextViewRoot(props: TextViewProps) {
  const store = AitStoreContext();
  const [, rest] = split(props, ["classes", "styles"]);

  const resolvedClasses = computed(() =>
    mergeTextViewClasses(markdownTableClasses(), props.classes),
  );

  const resolvedStyles = computed(() => {
    const settings = store.settings();
    return mergeTextViewStyles(
      markdownTableStyles({
        bodyFontSize: settings.bodyFontSize,
        uiFontSize: settings.uiFontSize,
        dark: colorScheme() === "dark",
        highContrast: prefersHighContrast(),
      }),
      props.styles,
    );
  });

  return (
    <BaseTextView
      {...rest}
      classes={resolvedClasses()}
      styles={resolvedStyles()}
    />
  );
}

/** App-styled Markdown / HTML / block text view with unified borderless tables. */
export const TextView = Object.assign(TextViewRoot, {
  parse: BaseTextView.parse.bind(BaseTextView),
  parseHtml: BaseTextView.parseHtml.bind(BaseTextView),
  plainText: BaseTextView.plainText.bind(BaseTextView),
});
