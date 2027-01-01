import { createInterface } from 'node:readline';
import type { Dialog } from './setup.js';

/**
 * Talks to a person in a terminal. Lines that come before their question, e.g. from a pipe, are kept for it, except for
 * a question that takes only an answer given after it was asked.
 */
export function terminalDialog(input: NodeJS.ReadStream | NodeJS.ReadableStream, output: NodeJS.WritableStream): Dialog & { close(): void } {
  const lines = createInterface({ input, output, terminal: 'isTTY' in input && input.isTTY === true });
  const early: string[] = [];
  let closed = false;
  let answer: ((line: string | undefined) => void) | undefined;
  lines.on('line', (line) => {
    if (answer) answer(line);
    else early.push(line);
  });
  lines.on('close', () => {
    closed = true;
    answer?.(undefined);
  });
  return {
    tell: (text) => void output.write(`${text}\n`),
    ask: async (question, { onlyNew = false } = {}) => {
      if (onlyNew) {
        // What is on its way already was typed before the question too.
        await new Promise((done) => setImmediate(done));
        early.length = 0;
      }
      if (!closed) {
        lines.setPrompt(question);
        lines.prompt();
      }
      const next = early.shift();
      if (next !== undefined || closed) return next;
      return new Promise((resolve) => {
        answer = (line) => {
          answer = undefined;
          resolve(line);
        };
      });
    },
    close: () => lines.close(),
  };
}
