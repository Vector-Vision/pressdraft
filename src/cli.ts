#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { runCommand } from './setup/command.js';
import { terminalDialog } from './setup/terminal.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const dialog = terminalDialog(process.stdin, process.stdout, process.stdin.isTTY === true);
process.exitCode = await runCommand(process.argv.slice(2), { version, dialog });
dialog.close();
