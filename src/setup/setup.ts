import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { USED_BLOCKS } from '../block-support.js';
import { LANGUAGES, localize, LocalizedError, message } from '../messages/message.js';
import type { Language, Message } from '../messages/message.js';
import { loadProfile, openTarget, PROFILE_FILE, readSite, saveProfile, siteClient } from '../profile/profile.js';
import type { LoadedProfile, OpenTargetOptions, Profile, TargetProfile } from '../profile/profile.js';
import { WpClient } from '../wp/client.js';
import { whoami } from '../wp/connection.js';
import type { Connection } from '../wp/connection.js';
import { authorVariable, credentialVariables } from '../wp/credentials.js';
import { WpError } from '../wp/errors.js';
import { DEFAULT_FOLDERS, findArticle, INBOX_NOTE } from '../workflow/articles.js';
import type { ArticleFolders } from '../workflow/articles.js';
import { describePlan, describeUpload } from '../workflow/describe.js';
import { WorkflowError } from '../workflow/errors.js';
import { missingFile } from '../workflow/files.js';
import { planUpload } from '../workflow/plan.js';
import type { UploadPlan } from '../workflow/plan.js';
import { uploadDraft } from '../workflow/upload.js';
import type { UploadResult } from '../workflow/upload.js';
import { TEMPLATES } from './templates.js';

/** How the setup talks to a person. */
export interface Dialog {
  tell(text: string): void;
  /**
   * Returns the answer, or undefined when nobody can answer. With `onlyNew` an answer given before the question does not
   * count: it is the approval of something the person has to see first.
   */
  ask(question: string, options?: { onlyNew?: boolean }): Promise<string | undefined>;
}

/** Answers known in advance; the setup asks for the others. */
export interface SetupAnswers {
  language?: Language;
  url?: string;
  target?: string;
  test?: boolean;
  /** Slug of the author of new posts; empty for the signed-in user. */
  author?: string;
  approver?: string;
  /** Whether to prepare a test draft; possible on a test site only. It is uploaded after a yes to its plan only. */
  draft?: boolean;
}

export interface SetupOptions extends OpenTargetOptions {
  /** Folder of the project; the profile is written there. */
  folder: string;
  dialog: Dialog;
  answers?: SetupAnswers;
  /** Takes the defaults instead of asking. */
  acceptDefaults?: boolean;
  /** Replaces the instructions for a terminal that are shown when the credentials are missing. */
  credentialsHelp?: (target: string) => Message;
  /** Told the language once it is known, so that an error can be shown in it. */
  onLanguage?: (language: Language) => void;
}

/** Who the author of new drafts is, and whether somebody still has to choose one. */
export interface AuthorChoice {
  /** Slug of the author; missing: nobody has chosen one, the drafts are by the signed-in account. */
  slug?: string;
  /** Where the author comes from: the settings (environment) win over the profile. */
  source: 'settings' | 'profile' | 'none';
  /** The signed-in account. */
  account: { name: string; slug: string };
  /** Whether the account may make another user the author. */
  canChoose: boolean;
  /** The authors of the site. */
  authors: { name: string; slug: string }[];
  /** Nobody has chosen, and there is a choice: ask the user. */
  open: boolean;
}

export type SetupResult =
  | {
      status: 'done';
      profile: LoadedProfile;
      target: string;
      /** The plan of the test draft, when nobody was there to approve it; `uploadDraft` with its code uploads it. */
      testPlan?: UploadPlan;
      /** The test draft, uploaded after a person approved its plan. */
      testDraft: UploadResult | undefined;
      author: AuthorChoice;
    }
  /** The instructions were shown; the setup has to run again with the environment variables. */
  | { status: 'credentials-missing'; variables: { user: string; password: string } }
  | { status: 'cancelled' };

/** Name of the article of the test draft. */
export const TEST_ARTICLE = 'pressdraft-test';
const LOCAL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/;

/**
 * Sets up a WordPress site step by step: connection, account, categories and blocks. Writes the profile and, where
 * missing, the templates of the style guide and the anonymization rules. Running it again refreshes the profile.
 * Passwords are only read from the environment.
 */
export async function setUp(options: SetupOptions): Promise<SetupResult> {
  return new Setup(options).run();
}

class Setup {
  private readonly folder: string;
  private readonly answers: SetupAnswers;
  private language: Language = 'en';

  constructor(private readonly options: SetupOptions) {
    this.folder = path.resolve(options.folder);
    this.answers = options.answers ?? {};
  }

  async run(): Promise<SetupResult> {
    const file = path.join(this.folder, PROFILE_FILE);
    const old = (await stat(file).catch(missingFile)) && (await loadProfile(file));
    this.language = await this.askLanguage(old?.profile.language);
    this.options.onLanguage?.(this.language);
    this.tell(message('setup.welcome', { folder: this.folder }));

    const sites = old?.profile.targets ?? {};
    const only = Object.values(sites).length === 1 ? Object.values(sites)[0] : undefined;
    const url = await this.askUrl(only?.url);
    const name = await this.askTarget(url, sites);
    const site: TargetProfile = { ...(Object.hasOwn(sites, name) ? sites[name] : undefined), url };
    if (Object.hasOwn(sites, name) && !(await this.confirm(message('setup.ask-replace', { target: name }), true))) {
      this.tell(message('setup.cancelled'));
      return { status: 'cancelled' };
    }

    const client = await this.connect(name, url);
    if (!client) return { status: 'credentials-missing', variables: credentialVariables(name) };
    const account = await whoami(client);
    this.reportAccount(account);
    site.restPath = account.restPath;

    site.test = this.answers.test ?? (await this.confirm(message('setup.ask-test'), site.test ?? LOCAL.test(url)));
    const { cache, capabilities, unknownBlocks } = await readSite(client);
    Object.assign(site, { cache, capabilities });
    const count = { categories: cache.categories.length, tags: cache.tags.length, authors: cache.authors.length };
    this.tell(message('setup.terms', count));
    this.reportBlocks(capabilities.blocks, unknownBlocks);

    setOrDelete(site, 'author', await this.askAuthor(account, site));
    this.reportAuthorSetting(name, account, cache.authors);
    const author = this.authorChoice(name, account, site);
    if (author.open) {
      const authors = author.authors.map((item) => `${item.name} (${item.slug})`);
      this.tell(message('setup.author-open', { user: account.user.slug, authors }));
    }
    const nobody = localize(message('approver.default'), this.language);
    const approver = await this.question('approver', message('setup.ask-approver'), site.approver ?? nobody);
    setOrDelete(site, 'approver', approver === nobody ? '' : approver);

    const profile = await this.writeFiles(file, old?.profile, name, site);
    const { testPlan, testDraft } = await this.testDraft(profile, name, site);
    this.tell(message('setup.done', { file }));
    return { status: 'done', profile, target: name, ...(testPlan && { testPlan }), testDraft, author };
  }

  // --- questions ---

  private tell(text: Message): void {
    this.options.dialog.tell(localize(text, this.language));
  }

  /**
   * Takes the answer given in advance, else asks until the answer is accepted. A wrong answer given in advance is an
   * error: nobody may be there to correct it.
   */
  private async question(
    name: 'language' | 'url' | 'target' | 'author' | 'approver',
    text: Message,
    preset: string | undefined,
    check: (answer: string) => Promise<Message | undefined> | Message | undefined = () => undefined,
  ): Promise<string> {
    const given = this.answers[name] ?? (this.options.acceptDefaults ? preset : undefined);
    if (given !== undefined) {
      const problem = await check(given);
      if (problem) throw new WorkflowError('setup-invalid', problem);
      return given;
    }
    for (;;) {
      const answer = (await this.ask(text, preset)) || preset;
      const problem = answer === undefined ? message('setup.answer-invalid') : await check(answer);
      if (!problem) return answer ?? '';
      this.tell(problem);
    }
  }

  private async ask(text: Message, hint: string | undefined): Promise<string> {
    const question = localize(text, this.language);
    const answer = this.options.acceptDefaults
      ? undefined
      : await this.options.dialog.ask(hint ? `${question} [${hint}]: ` : `${question}: `);
    if (answer === undefined) throw new WorkflowError('setup-invalid', message('setup.no-answer', { question: text }));
    return answer.trim();
  }

  private async confirm(text: Message, preset: boolean): Promise<boolean> {
    if (this.options.acceptDefaults) return preset;
    for (;;) {
      const answer = this.yesOrNo(await this.ask(text, this.choice(preset)), preset);
      if (answer !== undefined) return answer;
      this.tell(message('setup.answer-invalid'));
    }
  }

  /** The approval of a plan that was just shown. Undefined when nobody is there to give it. */
  private async approve(text: Message): Promise<boolean | undefined> {
    if (this.options.acceptDefaults) return undefined;
    for (;;) {
      const answer = await this.options.dialog.ask(`${localize(text, this.language)} [${this.choice(false)}]: `, { onlyNew: true });
      if (answer === undefined) return undefined;
      const approved = this.yesOrNo(answer, false);
      if (approved !== undefined) return approved;
      this.tell(message('setup.answer-invalid'));
    }
  }

  /** The choice as it is shown, e.g. y/N; the capital letter is taken when the answer is empty. */
  private choice(preset: boolean): string {
    const [yes = 'y', no = 'n'] = localize(message('setup.yes-no'), this.language).split('/');
    return preset ? `${yes.toUpperCase()}/${no}` : `${yes}/${no.toUpperCase()}`;
  }

  /** Takes the letter or the whole word only: "asi ne" is no yes. */
  private yesOrNo(text: string, preset: boolean): boolean | undefined {
    const answer = text.trim().toLowerCase();
    if (answer === '') return preset;
    const says = (at: 0 | 1): boolean =>
      [message('setup.yes-no'), message('setup.yes-no-words')].some((choice) => localize(choice, this.language).split('/')[at] === answer);
    return says(0) ? true : says(1) ? false : undefined;
  }

  private async askLanguage(old: Language | undefined): Promise<Language> {
    const isLanguage = (answer: string): answer is Language => (LANGUAGES as readonly string[]).includes(answer);
    const check = (answer: string): Message | undefined => (isLanguage(answer) ? undefined : message('setup.answer-invalid'));
    const answer = await this.question('language', message('setup.ask-language'), old ?? 'en', check);
    return isLanguage(answer) ? answer : 'en';
  }

  private async askUrl(old: string | undefined): Promise<string> {
    let url = '';
    await this.question('url', message('setup.ask-url'), old, (answer) =>
      this.problemOf(async () => {
        const client = new WpClient({ url: answer, ...this.connection() });
        this.tell(message('setup.rest-found', { path: await client.restPath() }));
        url = client.url;
      }),
    );
    return url;
  }

  private askTarget(url: string, sites: Profile['targets']): Promise<string> {
    const known = Object.keys(sites).find((name) => sites[name]?.url === url);
    return this.question('target', message('setup.ask-target'), known ?? (LOCAL.test(url) ? 'test' : 'blog'), (answer) =>
      this.problemOf(() => {
        credentialVariables(answer);
      }),
    );
  }

  private async askAuthor({ user, can }: Connection, { author = '', cache }: TargetProfile): Promise<string> {
    if (!can.editOthersPosts && !this.answers.author) return author; // WordPress would not allow a change
    // The signed-in account is a valid answer too: then nobody asks again.
    const slugs = [...new Set([...(cache?.authors ?? []).map(({ slug }) => slug), user.slug])];
    return this.question('author', message('setup.ask-author', { user: user.slug }), author, (answer) =>
      answer === '' || slugs.includes(answer) ? undefined : message('setup.author-unknown', { slug: answer, authors: slugs }),
    );
  }

  private authorChoice(name: string, { user, can }: Connection, site: TargetProfile): AuthorChoice {
    const setting = (this.options.env ?? process.env)[authorVariable(name)]?.trim();
    const slug = setting || site.author;
    const authors = (site.cache?.authors ?? []).map(({ name: who, slug: id }) => ({ name: who, slug: id }));
    const open = !slug && can.editOthersPosts && authors.some((item) => item.slug !== user.slug);
    return {
      ...(slug && { slug }),
      source: setting ? 'settings' : site.author ? 'profile' : 'none',
      account: { name: user.name, slug: user.slug },
      canChoose: can.editOthersPosts,
      authors,
      open,
    };
  }

  /** The text of an expected error, so that a person can correct the answer. */
  private async problemOf(action: () => Promise<void> | void): Promise<Message | undefined> {
    try {
      await action();
      return undefined;
    } catch (error) {
      if (!(error instanceof WpError)) throw error;
      return error.text;
    }
  }

  // --- steps ---

  private connection(): Pick<OpenTargetOptions, 'fetch' | 'timeoutMs'> {
    const { fetch, timeoutMs } = this.options;
    return { ...(fetch && { fetch }), ...(timeoutMs !== undefined && { timeoutMs }) };
  }

  /** The same options for every client that gets the password. */
  private trusted(): OpenTargetOptions {
    const { env, requireSite = false } = this.options;
    return { ...this.connection(), ...(env && { env }), requireSite };
  }

  private async connect(name: string, url: string): Promise<WpClient | undefined> {
    try {
      return siteClient(name, { url }, this.trusted());
    } catch (error) {
      if (!(error instanceof WpError && error.code === 'credentials-missing')) throw error;
      if (error.text.key !== 'credentials.missing') this.tell(error.text); // half a login: say what is there
    }
    const link = await this.passwordLink(url);
    if (this.options.credentialsHelp) {
      this.tell(this.options.credentialsHelp(name));
      if (link) this.tell(link);
      return undefined;
    }
    const command = ['npx pressdraft init', `--language ${this.language}`, `--target ${name}`, `--url "${url}"`];
    if (this.folder !== process.cwd()) command.push(`--folder "${this.folder}"`);
    this.tell(message('setup.password-how'));
    if (link) this.tell(link);
    this.tell(message('setup.password-variables', credentialVariables(name)));
    this.tell(message('setup.password-again', { command: command.join(' ') }));
    return undefined;
  }

  /**
   * The shortest way to an application password: the page of the site where the signed-in user approves one, with the
   * name of the tool filled in. Says so when the site does not offer them; says nothing when the site cannot tell.
   */
  private async passwordLink(url: string): Promise<Message | undefined> {
    try {
      const approval = await new WpClient({ url, ...this.connection() }).passwordApprovalUrl();
      if (approval === null) return message('setup.passwords-off', { url });
      if (approval === undefined) return undefined;
      const link = new URL(approval);
      link.searchParams.set('app_name', 'PressDraft');
      return message('setup.password-link', { link: link.href });
    } catch {
      return undefined;
    }
  }

  /** The author from the environment (in the plugin: its settings) wins over the profile; say what will happen. */
  private reportAuthorSetting(name: string, { user, can }: Connection, authors: readonly { slug: string }[]): void {
    const slug = (this.options.env ?? process.env)[authorVariable(name)]?.trim();
    if (!slug) return;
    const slugs = authors.map((author) => author.slug);
    if (!slugs.includes(slug)) this.tell(message('setup.author-setting-unknown', { slug, authors: slugs }));
    else if (slug !== user.slug && !can.editOthersPosts) this.tell(message('setup.author-setting-skipped', { slug }));
    else this.tell(message('setup.author-setting', { slug }));
  }

  private reportAccount({ user, can }: Connection): void {
    this.tell(message('setup.signed-in', { user: user.name, roles: user.roles }));
    if (!can.createPosts || !can.uploadMedia) {
      throw new WorkflowError('role-insufficient', message('setup.role-insufficient', { user: user.slug }));
    }
    this.tell(message(can.editOthersPosts || can.manageCategories ? 'setup.role-strong' : 'setup.role-author'));
    if (!can.unfilteredHtml) this.tell(message('setup.role-filtered'));
  }

  private reportBlocks(blocks: NonNullable<TargetProfile['capabilities']>['blocks'], reason: Message | undefined): void {
    const missing = USED_BLOCKS.filter((name) => blocks[name] === 'missing');
    if (reason) this.tell(message('setup.blocks-unknown', { reason }));
    else this.tell(missing.length > 0 ? message('setup.blocks-missing', { blocks: missing }) : message('setup.blocks-all'));
  }

  private async writeFiles(file: string, old: Profile | undefined, name: string, site: TargetProfile): Promise<LoadedProfile> {
    const templates = TEMPLATES[this.language];
    const { targets = {}, ...settings }: Partial<Profile> = old ?? { callouts: templates.callouts };
    const styleguide = settings.styleguide ?? 'styleguide.md';
    const anonymization = settings.anonymization ?? 'anonymization.json';
    await this.writeNew(path.resolve(this.folder, styleguide), templates.styleguide);
    await this.writeNew(path.resolve(this.folder, anonymization), templates.anonymization);
    await this.writeFolders(settings.folders ?? {});
    const shared = [styleguide, ...(settings.scriptLibrary ? [settings.scriptLibrary.folder] : [])];
    await this.writeGitignore(anonymization, settings.folders ?? {}, shared);
    const loaded: LoadedProfile = {
      file,
      legacy: false,
      profile: { ...settings, language: this.language, styleguide, anonymization, targets: { ...targets, [name]: site } },
    };
    await saveProfile(loaded);
    this.tell(message('setup.file-written', { file }));
    return loaded;
  }

  /** The folders of the articles, with a note in the inbox. A folder outside the project is not created. */
  private async writeFolders(folders: Partial<ArticleFolders>): Promise<void> {
    for (const stage of ['inbox', 'drafts', 'published'] as const) {
      const folder = path.resolve(this.folder, folders[stage] ?? DEFAULT_FOLDERS[stage]);
      if (outside(this.folder, folder)) {
        this.tell(message('setup.folder-outside', { folder }));
        continue;
      }
      if (!existsSync(folder)) {
        await mkdir(folder, { recursive: true });
        this.tell(message('setup.folder-created', { folder }));
      }
      if (stage === 'inbox') await this.writeNew(path.join(folder, INBOX_NOTE), TEMPLATES[this.language].inbox);
    }
  }

  /**
   * Source material, originals and the anonymization rules stay out of git. An existing .gitignore only gets the lines
   * it lacks.
   */
  private async writeGitignore(anonymization: string, folders: Partial<ArticleFolders>, shared: string[]): Promise<void> {
    const file = path.join(this.folder, '.gitignore');
    const old = await readFile(file, 'utf8').catch(missingFile);
    const present = new Set((old ?? '').split(/\r?\n/).map((line) => line.trim()));
    const inbox = this.inboxRules(folders, shared, present);
    const missing = ['**/source/'].filter((rule) => !present.has(rule));
    // The exception for the note works only behind the rule, so both are written together.
    missing.push(...(inbox[0] && present.has(inbox[0]) ? inbox.filter((rule) => !present.has(rule)) : inbox));
    const rulesFile = path.resolve(this.folder, anonymization);
    if (!outside(this.folder, rulesFile) && !present.has(this.gitPath(rulesFile))) missing.push(this.gitPath(rulesFile));
    if (missing.length === 0) return;
    const comment = TEMPLATES[this.language].gitignore;
    const eol = old?.includes('\r\n') ? '\r\n' : '\n';
    const lines = [...(present.has(comment) ? [] : [comment]), ...missing];
    if (old === undefined) {
      await writeFile(file, lines.join(eol) + eol, { encoding: 'utf8', flag: 'wx' });
      this.tell(message('setup.file-written', { file }));
      return;
    }
    const gap = old === '' ? '' : old.endsWith('\n') ? eol : eol + eol;
    await appendFile(file, gap + lines.join(eol) + eol, 'utf8');
    this.tell(message('setup.gitignore-added', { file, lines: missing }));
  }

  /**
   * The rules for the content of the inbox, without its note. None for a folder outside the project, and none when
   * they would hide what belongs in git too: the project, the articles, or one of the files in `shared`.
   */
  private inboxRules(folders: Partial<ArticleFolders>, shared: string[], present: ReadonlySet<string>): string[] {
    const inbox = path.resolve(this.folder, folders.inbox ?? DEFAULT_FOLDERS.inbox);
    if (outside(this.folder, inbox)) return [];
    const others = [folders.drafts ?? DEFAULT_FOLDERS.drafts, folders.published ?? DEFAULT_FOLDERS.published, ...shared, '.'];
    if (others.some((other) => !outside(inbox, path.resolve(this.folder, other)))) {
      const rule = `${this.gitPath(inbox)}/*`;
      this.tell(present.has(rule) ? message('setup.gitignore-inbox-old', { folder: inbox, rule }) : message('setup.gitignore-inbox', { folder: inbox }));
      return [];
    }
    const at = this.gitPath(inbox);
    return [`${at}/*`, `!${at}/${INBOX_NOTE}`];
  }

  /** A path of the project as a pattern of .gitignore that means only this path. */
  private gitPath(file: string): string {
    const relative = path.relative(this.folder, file).split(path.sep).join('/');
    return `/${relative.replace(/[\\*?[\]]/g, '\\$&')}`;
  }

  /** Never changes a file that exists: somebody may have filled it in. */
  private async writeNew(file: string, content: string): Promise<void> {
    // The paths come from the profile, which may be from somebody else. A file that exists outside is only used.
    if (outside(this.folder, file) && !existsSync(file)) {
      throw new WorkflowError('profile-invalid', message('setup.file-outside', { file }));
    }
    await mkdir(path.dirname(file), { recursive: true });
    try {
      await writeFile(file, content, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      this.tell(message('setup.file-kept', { file }));
      return;
    }
    this.tell(message('setup.file-written', { file }));
  }

  /**
   * Prepares the test article and plans its upload. The setup never approves a plan itself: it uploads the draft only
   * after a person said yes to the plan they see. Without a person the plan is returned, to be approved like any other.
   */
  private async testDraft(profile: LoadedProfile, name: string, site: TargetProfile): Promise<{ testPlan?: UploadPlan; testDraft?: UploadResult }> {
    if (!site.test) {
      if (this.answers.draft) this.tell(message('setup.test-not-written', { reason: message('setup.not-test-site') }));
      return {};
    }
    // Without a person to ask, nothing is prepared unless it was requested.
    const ask = (): boolean | Promise<boolean> => !this.options.acceptDefaults && this.confirm(message('setup.ask-draft'), true);
    if (!(this.answers.draft ?? (await ask()))) return {};
    try {
      const folder = await this.testArticle(profile, site);
      const target = await openTarget(profile, name, this.trusted());
      const plan = await planUpload(target, folder);
      this.options.dialog.tell(describePlan(plan, this.language));
      if (!plan.takenOver && plan.result !== 'create' && plan.result !== 'update') return this.options.acceptDefaults ? { testPlan: plan } : {};
      const approved = await this.approve(message('setup.ask-upload'));
      if (approved === undefined) return { testPlan: plan };
      if (!approved) {
        this.tell(message('setup.test-declined'));
        return {};
      }
      const result = await uploadDraft(target, folder, plan.code);
      this.options.dialog.tell(describeUpload(result, this.language));
      this.tell(message('setup.test-look'));
      return { testDraft: result };
    } catch (error) {
      // The profile is written already; a failed test must not hide that.
      if (!(error instanceof LocalizedError)) throw error;
      this.tell(message('setup.test-not-written', { reason: error.text }));
      return {};
    }
  }

  /** The folder of the test article, written from the template. One that somebody changed is left alone and refused. */
  private async testArticle({ profile }: LoadedProfile, site: TargetProfile): Promise<string> {
    const categories = site.cache?.categories.map((category) => category.name) ?? [];
    const [first] = categories;
    if (first === undefined) throw new WorkflowError('category-missing', message('setup.no-category'));
    const folder = path.resolve(this.folder, profile.folders?.drafts ?? DEFAULT_FOLDERS.drafts, TEST_ARTICLE);
    if (outside(this.folder, folder)) throw new WorkflowError('profile-invalid', message('setup.folder-outside', { folder }));
    const file = path.join(folder, 'article.md');
    await this.writeNew(file, TEMPLATES[this.language].testArticle(first));
    await findArticle(this.folder, TEST_ARTICLE, profile.folders); // as upload_draft finds it, or says why it does not
    const text = (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
    const isTemplate = LANGUAGES.some((language) => categories.some((category) => text === TEMPLATES[language].testArticle(category)));
    if (!isTemplate) throw new WorkflowError('article-invalid', message('setup.test-changed', { file, name: TEST_ARTICLE }));
    return folder;
  }
}

/**
 * Sets the author of new drafts of a target that is set up, from the authors the profile has read; asks the site
 * nothing, so it is quick also on a slow site. Undefined when the profile does not know the target or the author: then
 * the setup has to read the site.
 */
export async function setAuthor(
  folder: string,
  target: string,
  slug: string,
): Promise<{ profile: LoadedProfile; author: { name: string; slug: string }; read: string } | undefined> {
  const file = path.join(path.resolve(folder), PROFILE_FILE);
  if (!(await stat(file).catch(missingFile))) return undefined;
  const loaded = await loadProfile(file);
  const site = Object.hasOwn(loaded.profile.targets, target) ? loaded.profile.targets[target] : undefined;
  const author = site?.cache?.authors.find((item) => item.slug === slug);
  if (loaded.legacy || !site?.cache || !author) return undefined;
  const profile: LoadedProfile = {
    ...loaded,
    profile: { ...loaded.profile, targets: { ...loaded.profile.targets, [target]: { ...site, author: slug } } },
  };
  await saveProfile(profile);
  return { profile, author: { name: author.name, slug: author.slug }, read: site.cache.read };
}

function setOrDelete(site: TargetProfile, name: 'author' | 'approver', value: string): void {
  if (value) site[name] = value;
  else delete site[name];
}

function outside(folder: string, file: string): boolean {
  const relative = path.relative(folder, file);
  return relative.split(path.sep)[0] === '..' || path.isAbsolute(relative);
}
