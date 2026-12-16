// rules.ts — the hooks' rules, as the dashboard installs them from the prompt
// editor: rules/ask.md, where each `## heading` is one rule, and
// rules/stop/ and rules/report/ (checks.ts), one rule per file. A rule is what it says, then
// `Refusal:` and the text the agent gets when it is broken, with {placeholders}.
import { checkFile, type CheckName } from './checks.ts';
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

/** One rule: everything before its `Refusal:` line is what the judge reads. */
function parse(text: string): Rule {
  const [says = '', refusal = ''] = text.split(/^Refusal: /m);
  return { says: says.trim(), refusal: refusal.trim() };
}

/** A check's rule (checkFile): the whole file is one rule. */
export function readCheck(name: CheckName): Rule {
  return parse(readFileSync(new URL(`../../${checkFile(name)}`, import.meta.url), 'utf8'));
}

export function readRules(hook: 'ask'): Rules {
  const text = readFileSync(new URL(`../../rules/${hook}.md`, import.meta.url), 'utf8');
  const [, ...sections] = text.split(/^## /m);
  return {
    text: text.trim(),
    byHeading: new Map(sections.map((section) => {
      const heading = section.slice(0, section.indexOf('\n')).trim();
      return [heading, parse(section.slice(heading.length + 1))];
    })),
  };
}

/** The rule under `heading`: a rules file without it was edited past what its hook checks. */
export function rule(rules: Rules, heading: string): Rule {
  const found = rules.byHeading.get(heading);
  if (!found) throw new Error(`The hook's rules have no "## ${heading}": the hook checks it, so it must stay. Restore it in the prompt editor.`);
  return found;
}

/**
 * A refusal with its {placeholders} filled in. A rule with no `Refusal:` line of its own (its BAD examples show each
 * refusal, indented) tells the agent its findings themselves.
 */
export function refusal(of: Rule, values: Record<string, string> = {}): string {
  if (!of.refusal) return values.found ?? '';
  return of.refusal.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
}
