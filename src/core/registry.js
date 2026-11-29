import { z } from 'zod';
import { ToolError } from './errors.js';

/** The one place where a tool call is checked, logged and run. */
export function createRegistry(toolDefs, { log, isOpen = () => true }) {
  const tools = new Map(toolDefs.map((def) => [def.name, { def, schema: z.strictObject(def.input) }]));

  const failure = (code, message) => ({ ok: false, error: { code, message } });
  const note = (entry) => log.record(entry).catch(() => {});

  async function reject(source, tool, args, code, message) {
    await note({ source, tool, args, outcome: 'rejected', detail: message });
    return failure(code, message);
  }

  return {
    list: () => toolDefs,

    async call(name, args, source) {
      const tool = tools.get(name);
      if (!tool) return reject(source, String(name), args, 'unknown_tool', `There is no tool called "${name}".`);
      const parsed = tool.schema.safeParse(args);
      if (!parsed.success) {
        const message = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`)
          .join('; ');
        return reject(source, name, args, 'bad_args', message);
      }

      try {
        await log.record({ source, tool: name, args: parsed.data, outcome: 'started' });
      } catch (error) {
        return failure('log_unavailable', `Nothing was done: the activity log cannot be written (${error.message}).`);
      }

      // Access may have been turned off while this request was on its way.
      if (!isOpen()) return reject(source, name, parsed.data, 'refused', 'Access to the PC is off.');

      try {
        const data = await tool.def.run(parsed.data, { source });
        const { image, ...rest } = data ?? {};
        await note({ source, tool: name, outcome: 'ok', detail: JSON.stringify(rest) });
        return { ok: true, data };
      } catch (error) {
        await note({ source, tool: name, outcome: 'error', detail: error.message });
        return failure(error instanceof ToolError ? error.code : 'failed', error.message);
      }
    },
  };
}
