#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { runCommand } from './setup/command.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY === true });
// Reading through the iterator keeps lines that arrive before the question, e.g. from a pipe.
const answers = lines[Symbol.asyncIterator]();

process.exitCode = await runCommand(process.argv.slice(2), {
  version,
  dialog: {
    tell: (text) => console.log(text),
    ask: async (question) => {
      lines.setPrompt(question);
      lines.prompt();
      const { value, done } = await answers.next();
      return done ? undefined : value;
    },
  },
});
lines.close();
