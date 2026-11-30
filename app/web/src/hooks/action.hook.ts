// An action that says how it went (D373). A write the person starts says so when it is done
// (`said`), unless what it changed is already in front of them; and where there is nowhere in
// the page to show its failure (an icon button in a list, a menu item, a tile's control), its
// failure is said as a message (`failures: 'toast'`), in the person's terms, never a silent
// nothing. Built on useMutation; the outcome is still returned for the caller to act on.

import { useCallback, useMemo } from 'react';
import { explain } from '../components/states.component.tsx';
import { useToast } from '../components/toast.component.tsx';
import { useMutation, type Mutation, type MutationOptions } from '../data/query.data.ts';
import type { Input, Output, RouteName } from '../api/client.api.ts';

export interface ActionOptions<N extends RouteName> extends MutationOptions<N> {
  /** What was done, said once it is. */
  said?: string | ((data: Output<N>, input: Input<N>) => string);
  /** 'toast': its failure is said as a message, for an action with nowhere in the page to show it. */
  failures?: 'toast';
}

export function useAction<N extends RouteName>(name: N, options: ActionOptions<N> = {}): Mutation<N> {
  const say = useToast();
  const { said, failures, ...mutation } = options;
  const m = useMutation(name, mutation);
  const run = useCallback<Mutation<N>['run']>(async (input, callOptions) => {
    const outcome = await m.run(input, callOptions);
    if (outcome.ok && said !== undefined) say(typeof said === 'string' ? said : said(outcome.data, input));
    if (!outcome.ok && failures === 'toast') {
      const why = explain(outcome.error);
      say(why.title === 'It could not be done' || why.title === 'Refused' ? why.detail : `${why.title}. ${why.detail}`, { tone: 'danger' });
    }
    return outcome;
  }, [m, said, failures, say]);
  return useMemo(() => ({ ...m, run }), [m, run]);
}
