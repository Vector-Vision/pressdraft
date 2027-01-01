import { parseArgs } from 'node:util';
import { LANGUAGES, localize, message } from '../messages/message.js';
import type { Language } from '../messages/message.js';
import { PROFILE_FILE } from '../profile/profile.js';
import { setUp } from './setup.js';
import type { Dialog, SetupAnswers, SetupOptions } from './setup.js';

export interface CommandOptions extends Pick<SetupOptions, 'env' | 'fetch' | 'timeoutMs'> {
  dialog: Dialog;
  version: string;
}

const text = { type: 'string' } as const;
const flag = { type: 'boolean' } as const;
const OPTIONS = {
  url: text,
  target: text,
  language: text,
  author: text,
  approver: text,
  folder: text,
  test: flag,
  'no-test': flag,
  draft: flag,
  'no-draft': flag,
  yes: flag,
  help: flag,
  version: flag,
} as const;

/** Runs the command line and returns the exit code: 0 = done, 1 = error, 2 = the credentials have to be set first. */
export async function runCommand(args: string[], options: CommandOptions): Promise<number> {
  const { dialog, version, ...connection } = options;
  let language = languageOf(args[args.indexOf('--language') + 1]) ?? 'en';
  const usage = (): string => localize(message('cli.usage', { profile: PROFILE_FILE }), language);
  try {
    let parsed;
    try {
      parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true });
    } catch (error) {
      dialog.tell(`${localize(message('cli.options', { reason: (error as Error).message }), language)}\n\n${usage()}`);
      return 1;
    }
    const { values, positionals } = parsed;
    if (values.version) return dialog.tell(version), 0;
    if (values.help || positionals.length === 0) return dialog.tell(usage()), values.help ? 0 : 1;
    if (positionals.join(' ') !== 'init') {
      dialog.tell(`${localize(message('cli.unknown-command', { command: positionals.join(' ') }), language)}\n\n${usage()}`);
      return 1;
    }
    const answers: SetupAnswers = {};
    for (const name of ['url', 'target', 'author', 'approver'] as const) {
      if (values[name] !== undefined) answers[name] = values[name];
    }
    // An unknown language goes on to the setup, which refuses it like any wrong answer.
    if (values.language !== undefined) answers.language = values.language as Language;
    for (const name of ['test', 'draft'] as const) {
      if (values[name] || values[`no-${name}`]) answers[name] = values[name] === true;
    }
    const result = await setUp({
      ...connection,
      folder: values.folder ?? process.cwd(),
      dialog,
      answers,
      acceptDefaults: values.yes === true,
      onLanguage: (chosen) => {
        language = chosen;
      },
    });
    if (result.status === 'done' && result.testPlan?.code) dialog.tell(localize(message('setup.test-nobody'), language));
    return result.status === 'credentials-missing' ? 2 : 0;
  } catch (error) {
    dialog.tell(localize(error, language));
    return 1;
  }
}

const languageOf = (value: string | undefined): Language | undefined => LANGUAGES.find((language) => language === value);
