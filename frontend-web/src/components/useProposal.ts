import { RefObject, useEffect } from 'react';

/** Text the screen wrote for the person to read, change and send. A new object takes its place, and null takes it out. */
export type Proposal = { text: string } | null | undefined;

export function useProposal(
  proposal: Proposal,
  setText: (change: (typed: string) => string) => void,
  field: RefObject<HTMLTextAreaElement>,
) {
  useEffect(() => {
    if (!proposal) return undefined;
    // What the person has typed stays.
    setText(typed => (typed.trim() ? `${typed.trimEnd()}\n${proposal.text}` : proposal.text));
    field.current?.focus({ preventScroll: true });
    return () => setText(typed => typed.replace(proposal.text, () => '').trimEnd());
  }, [proposal]);
}
