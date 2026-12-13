// rules.ts — a hook's rules, as rules/<hook>.md holds them: the dashboard
// installs there the text the user keeps in its prompt editor (the gear on
// the Questions column). Each `## heading` is one rule: what it says, then
// `Refusal:` and the text the agent gets when it is broken, with {placeholders}.
import { readFileSync } from 'node:fs';

export interface Rule {
  /** What the rule says: what a judge reads. */
  says: string;
  /** What the agent is told when it breaks the rule. */
  refusal: string;
}

export interface Rules {
  /** The whole file, as the user wrote it. */
  text: string;
  byHeading: Map<string, Rule>;
}

export function readRules(hook: 'ask' | 'stop'): Rules {
  const text = readFileSync(new URL(`../../rules/${hook}.md`, import.meta.url), 'utf8');
  const [, ...sections] = text.split(/^## /m);
  return {
    text: text.trim(),
    byHeading: new Map(sections.map((section) => {
      const heading = section.slice(0, section.indexOf('\n')).trim();
      const [says = '', refusal = ''] = section.slice(heading.length + 1).split(/^Refusal: /m);
      return [heading, { says: says.trim(), refusal: refusal.trim() }];
    })),
  };
}

/** The rule under `heading`: a rules file without it was edited past what its hook checks. */
export function rule(rules: Rules, heading: string): Rule {
  const found = rules.byHeading.get(heading);
  if (!found) throw new Error(`The hook's rules have no "## ${heading}": the hook checks it, so it must stay. Restore it in the prompt editor.`);
  return found;
}

/** A refusal with its {placeholders} filled in. */
export function refusal(of: Rule, values: Record<string, string> = {}): string {
  return of.refusal.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
}
