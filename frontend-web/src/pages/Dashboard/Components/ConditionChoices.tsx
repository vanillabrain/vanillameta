import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { valueText } from '@/api/metricCondition';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

type Value = string | number | boolean;
export type ConditionChoice = {
  id: string;
  column: string;
  label: string;
  kind: 'only' | 'except';
  word: string;
  values: Value[];
  selected: Value[];
  measureKeys: string[];
};

const isValues = (value: any) =>
  Array.isArray(value) && value.every(item => ['string', 'number', 'boolean'].includes(typeof item));
/** An answer that asks which values a word of the question means. */
export const validConditionChoices = (value: any, sourceId: number) =>
  value?.proposal?.sourceId === sourceId &&
  Array.isArray(value.proposal.measures) &&
  Array.isArray(value.conditionChoices) &&
  value.conditionChoices.length > 0 &&
  value.conditionChoices.every(
    choice =>
      ['id', 'column', 'label', 'word'].every(key => typeof choice?.[key] === 'string') &&
      ['only', 'except'].includes(choice.kind) &&
      isValues(choice.values) &&
      isValues(choice.selected) &&
      Array.isArray(choice.measureKeys),
  );

const withChosen = (proposal: any, choices: ConditionChoice[], chosen: Record<string, Value[]>) => ({
  ...proposal,
  measures: proposal.measures.map(measure => {
    const asked = choices.filter(({ measureKeys }) => measureKeys.includes(measure.key));
    if (!asked.length || !measure.definition?.where) return measure;
    return {
      ...measure,
      definition: {
        ...measure.definition,
        where: measure.definition.where.map(condition => {
          const choice = asked.find(({ column, kind }) => column === condition.column && kind in condition);
          return choice ? { column: choice.column, [choice.kind]: chosen[choice.id] } : condition;
        }),
      },
    };
  }),
});

/** Values of a file as checkboxes. */
export function ValueBoxes({
  values,
  counts,
  picked,
  disabled,
  onPick,
}: {
  values: Value[];
  counts?: number[];
  picked: Value[];
  disabled: boolean;
  onPick: (picked: Value[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <ul className="grid max-h-64 grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-x-3 overflow-y-auto">
      {values.map((value, i) => (
        <li key={`${typeof value}:${value}`}>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 px-1 text-sm sm:min-h-9">
            <Checkbox
              checked={picked.includes(value)}
              disabled={disabled}
              onCheckedChange={checked =>
                onPick(checked === true ? [...picked, value] : picked.filter(item => item !== value))
              }
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {valueText(value)}
              {counts && ' '}
              {counts && (
                <span className="text-muted-foreground">
                  {t('ai.conditionCount', { rows: counts[i].toLocaleString(), defaultValue: '({{rows}} rows)' })}
                </span>
              )}
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}

type Props = {
  proposal: any;
  choices: ConditionChoice[];
  disabled: boolean;
  onChoose: (proposal: any) => void;
};

/** What a word of the question means among the values of the file. Key it by the answer. */
export default function ConditionChoices({ proposal, choices, disabled, onChoose }: Props) {
  const { t } = useTranslation();
  const title = useRef<HTMLHeadingElement>(null);
  const [chosen, setChosen] = useState<Record<string, Value[]>>(() =>
    choices.reduce((all, { id, selected }) => ({ ...all, [id]: selected }), {}),
  );
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    title.current?.closest('section')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, []);
  return (
    <section aria-labelledby="condition-choices" className="flex flex-col gap-3 rounded-lg border border-primary p-3 sm:p-4">
      <div>
        <h3 id="condition-choices" ref={title} tabIndex={-1} className="text-sm font-semibold outline-none">
          {t('ai.choicesTitle', { defaultValue: 'Which values did you mean?' })}
        </h3>
        <p className="text-xs text-muted-foreground">
          {t('ai.choicesHelp', { defaultValue: 'Pick them from your data to see the numbers. No AI is used for this.' })}
        </p>
      </div>
      {choices.map(({ id, label, kind, word, values }) => (
        <fieldset key={id} className="min-w-0">
          <legend className="text-sm [overflow-wrap:anywhere]">
            {kind === 'only'
              ? t('ai.choicesOnly', { word, label, defaultValue: '“{{word}}” in {{label}}: count only what you pick' })
              : t('ai.choicesExcept', { word, label, defaultValue: '“{{word}}” in {{label}}: leave out what you pick' })}
          </legend>
          <ValueBoxes
            values={values}
            picked={chosen[id]}
            disabled={disabled}
            onPick={picked => setChosen(now => ({ ...now, [id]: picked }))}
          />
        </fieldset>
      ))}
      <Button
        className="self-stretch sm:self-start"
        disabled={disabled || choices.some(({ id }) => !chosen[id].length)}
        onClick={() => onChoose(withChosen(proposal, choices, chosen))}
      >
        {t('ai.choicesRun', { defaultValue: 'Preview with these values' })}
      </Button>
    </section>
  );
}
