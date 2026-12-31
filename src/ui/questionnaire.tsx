import {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoices,
  QuestionnaireDescription,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSkip,
  QuestionnaireSubmit,
  QuestionnaireTitle,
  type QuestionnaireActionsProps,
  type QuestionnaireAnswer,
  type QuestionnaireChoiceProps,
  type QuestionnaireChoicesProps,
  type QuestionnaireDescriptionProps,
  type QuestionnaireErrorProps,
  type QuestionnaireInputProps,
  type QuestionnaireItemProps,
  type QuestionnaireNextProps,
  type QuestionnairePreviousProps,
  type QuestionnaireProgressProps,
  type QuestionnaireProps,
  type QuestionnaireShortcuts,
  type QuestionnaireSkipProps,
  type QuestionnaireStatus,
  type QuestionnaireSubmitProps,
  type QuestionnaireTitleProps,
} from "nsh-shadcn";

export {
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoices,
  QuestionnaireDescription,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSkip,
  QuestionnaireSubmit,
  QuestionnaireTitle,
  type QuestionnaireActionsProps,
  type QuestionnaireAnswer,
  type QuestionnaireChoiceProps,
  type QuestionnaireChoicesProps,
  type QuestionnaireDescriptionProps,
  type QuestionnaireErrorProps,
  type QuestionnaireInputProps,
  type QuestionnaireItemProps,
  type QuestionnaireNextProps,
  type QuestionnairePreviousProps,
  type QuestionnaireProgressProps,
  type QuestionnaireProps,
  type QuestionnaireShortcuts,
  type QuestionnaireSkipProps,
  type QuestionnaireStatus,
  type QuestionnaireSubmitProps,
  type QuestionnaireTitleProps,
};

export interface QuestionOptionSpec {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly defaultChecked?: boolean;
  readonly disabled?: boolean;
}

export interface QuestionItemSpec {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly multiple?: boolean;
  readonly required?: boolean;
  readonly allowFreeText?: boolean;
  readonly freeTextPlaceholder?: string;
  readonly options: readonly QuestionOptionSpec[];
}

export interface AitQuestionnaireProps {
  readonly questions: readonly QuestionItemSpec[];
  readonly activeItem?: string | null;
  readonly defaultItem?: string | null;
  readonly shortcuts?: QuestionnaireShortcuts;
  readonly submitLabel?: string;
  readonly nextLabel?: string;
  readonly previousLabel?: string;
  readonly skipLabel?: string;
  readonly onItemChange?: (item: string) => void;
  readonly onSubmit: (answers: Record<string, string[]>, raw: readonly QuestionnaireAnswer[]) => void;
}

/**
 * Typed high-level multi-step questionnaire card backed by Rust `nsh-shadcn`.
 * Respects `nsh-shadcn` prop-based text contracts (`label` / `text`).
 */
export function AitQuestionnaire(props: AitQuestionnaireProps) {
  return (
    <Questionnaire
      item={props.activeItem}
      defaultItem={props.defaultItem}
      items={props.questions.map((q) => q.id)}
      shortcuts={props.shortcuts ?? "letters"}
      onItemChange={(e) => props.onItemChange?.(e.item)}
      onSubmit={(e) => {
        const mapped: Record<string, string[]> = {};
        for (const answer of e.answers) {
          mapped[answer.name] = answer.values;
        }
        props.onSubmit(mapped, e.answers);
      }}
    >
      <QuestionnaireProgress />
      <Each of={props.questions} key={(q) => q.id}>
        {(q) => (
          <QuestionnaireItem
            name={q().id}
            multiple={q().multiple}
            required={q().required}
          >
            <QuestionnaireTitle text={q().title} />
            <If when={q().description}>
              {(desc) => <QuestionnaireDescription text={desc()} />}
            </If>
            <QuestionnaireChoices>
              <Each of={q().options} key={(opt) => opt.value}>
                {(opt) => (
                  <QuestionnaireChoice
                    value={opt().value}
                    label={opt().label}
                    description={opt().description}
                    defaultChecked={opt().defaultChecked}
                    disabled={opt().disabled}
                  />
                )}
              </Each>
              <If when={q().allowFreeText}>
                <QuestionnaireInput
                  accessibilityLabel="Custom answer"
                  placeholder={q().freeTextPlaceholder ?? "Type a custom response..."}
                />
              </If>
            </QuestionnaireChoices>
            <QuestionnaireError />
          </QuestionnaireItem>
        )}
      </Each>
      <QuestionnaireActions>
        <QuestionnairePrevious label={props.previousLabel} />
        <QuestionnaireSkip label={props.skipLabel} />
        <QuestionnaireNext label={props.nextLabel} />
        <QuestionnaireSubmit label={props.submitLabel ?? "Submit"} />
      </QuestionnaireActions>
    </Questionnaire>
  );
}
