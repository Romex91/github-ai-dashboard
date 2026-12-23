// Show what reaches the agents. The test keeps the transport and hook records.
export function renderTrace(events, calls, display, { title, intro, file }) {
  const children = Map.groupBy(events, event => event.parent);
  const byOperation = Map.groupBy(calls, call => call.operation);
  // The CLI gives a resumed session's cost so far: a call's own is what it added.
  const sessions = new Map();
  const costs = calls.map(call => {
    const { session_id: id, total_cost_usd: total = 0 } = JSON.parse(call.stdout);
    const own = total - (call.args.includes('--resume') ? sessions.get(id) ?? 0 : 0);
    sessions.set(id, total);
    return own;
  });
  const totals = calls.reduce((sum, call, index) => {
    const { uncached, write, read, out } = accounting(JSON.parse(call.stdout));
    return { uncached: sum.uncached + uncached, write: sum.write + write,
      read: sum.read + read, out: sum.out + out, cost: sum.cost + costs[index] };
  }, { uncached: 0, write: 0, read: 0, out: 0, cost: 0 });

  let trace = `# ${title}\n\n${intro}\n\n`
    + '| Model calls | Uncached input | Cache write | Cache read | Output | Cost |\n'
    + '| ---: | ---: | ---: | ---: | ---: | ---: |\n'
    + `| ${calls.length} | ${totals.uncached} | ${totals.write} | ${totals.read} | ${totals.out} | $${totals.cost.toFixed(4)} |\n`;
  for (const event of children.get(undefined) ?? []) {
    trace += event.kind === 'scene' ? `\n## ${event.title}\n` : render(event, 3);
  }
  return trace
    + '\n## Run the test\n\n'
    + `- Smoke: \`node --test ${file}\`\n`
    + `- Live: \`DASHBOARD_AI_RECORD=1 DASHBOARD_AI_CLAUDE="$(command -v claude)" node --test ${file}\`\n`;

  function render(event, depth) {
    const heading = title => `\n${'#'.repeat(depth)} ${title}\n`;
    const modelCalls = byOperation.get(event.id) ?? [];
    // A hook sends its checks together, and whichever process starts first is recorded first. By name: a prompt's edit moves nothing.
    if (event.kind === 'hook') modelCalls.sort((a, b) => a.check.localeCompare(b.check));
    let body;
    switch (event.kind) {
      case 'message': {
        const title = { user: 'User typed', assistant: 'Agent response', background: 'Background notification' }[event.role];
        body = heading(title) + block(event.text);
        break;
      }
      case 'tool':
        body = heading(`${event.name} call`) + block(event.input);
        break;
      case 'hook':
        body = (event.stdout || modelCalls.length) ? heading(`${event.name} → \`${event.source}\``) : '';
        break;
      case 'tool-execution':
      case 'dashboard':
      case 'helper':
        body = '';
        break;
      case 'note':
        body = heading(event.title) + block(event.text);
        break;
      case 'tool-denied':
        body = '\n**Tool did not run**\n';
        break;
      case 'tool-result':
        body = heading('Tool result') + (event.output ? block(event.output) : '\nEmpty output.\n');
        break;
      case 'coop-entry':
        body = heading(`\`${event.terminal}\` wrote to the cooperation log`) + block(event.text);
        break;
      default: throw new Error(`Unknown trace event ${event.kind}`);
    }
    for (const child of children.get(event.id) ?? []) body += render(child, depth + 1);
    for (const call of modelCalls) {
      body += renderModel(event, call, event.kind === 'hook' ? depth + 1 : depth);
    }
    if (event.kind === 'hook') {
      if (event.stdout) body += field('Hook output', jsonOrText(event.stdout));
    }
    return body;
  }

  function renderModel(event, call, depth) {
    const modelAt = call.args.indexOf('--model');
    const model = modelAt < 0 ? 'default-model' : call.args[modelAt + 1];
    const promptFlags = [
      ['--system-prompt', 'System prompt'],
      ['--append-system-prompt', 'Append system prompt'],
      ['--json-schema', 'JSON response schema'],
      ['--tools', 'Tools'],
    ];
    const reply = JSON.parse(call.stdout);
    const { uncached, write, read, out } = accounting(reply);
    const source = event.source ?? event.name ?? event.kind;
    const title = `${source}-${model}-${(uncached + write + read) / 1000}k-input-tokens-${out / 1000}k-output-tokens`;
    let text = `\n${'#'.repeat(depth)} ${title}\n`;
    const effortAt = call.args.indexOf('--effort');
    if (effortAt >= 0) text += `\nEffort \`${call.args[effortAt + 1]}\`\n`;
    if (call.args.includes('--resume')) text += '\nSent into the session of the earlier call about this checkout.\n';
    for (const [flag, label] of promptFlags) {
      const at = call.args.indexOf(flag);
      if (at >= 0 && call.args[at + 1]) text += field(label, call.args[at + 1]);
    }
    text += field('Prompt', call.input);
    if (reply.result !== undefined) text += field(call.stretched ? 'Model reply, its statusText repeated four times by the test to break the length limit' : 'Model reply', reply.result);
    if (reply.structured_output !== undefined) text += field('Structured reply', reply.structured_output);
    return text;
  }

  function field(label, value) {
    return `\n**${label}**\n` + block(value);
  }

  function block(value) {
    const text = display(typeof value === 'string' ? value : JSON.stringify(value, null, 2))
      .replace(/[ \t]+$/gm, whitespace => whitespace.replaceAll(' ', '␠').replaceAll('\t', '⇥'));
    const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(match => match[0].length + 1)));
    return `\n${fence}${typeof value === 'string' ? 'text' : 'json'}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}\n`;
  }
}

function jsonOrText(text) {
  try { return JSON.parse(text); }
  catch { return text; }
}

function accounting(reply) {
  return {
    uncached: reply.usage?.input_tokens ?? 0,
    write: reply.usage?.cache_creation_input_tokens ?? 0,
    read: reply.usage?.cache_read_input_tokens ?? 0,
    out: reply.usage?.output_tokens ?? 0,
  };
}
