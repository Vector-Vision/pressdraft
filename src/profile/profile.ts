import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BlockSupport, TableLayout } from '../block-support.js';
import type { CalloutKind, CalloutStyle } from '../convert.js';
import { message } from '../messages/message.js';
import type { Language, Message } from '../messages/message.js';
import { detectBlocks } from '../wp/block-types.js';
import { isLocal, WpClient } from '../wp/client.js';
import type { RestPath, WpClientOptions } from '../wp/client.js';
import { assertCredentialSite, authorVariable, credentialsFromEnv, credentialVariables } from '../wp/credentials.js';
import type { Environment } from '../wp/credentials.js';
import { WpError } from '../wp/errors.js';
import { listAuthors, listCategories, listTags } from '../wp/taxonomies.js';
import { parseAnonymizationRules } from '../workflow/anonymization.js';
import type { AnonymizationRules } from '../workflow/anonymization.js';
import type { CheckOptions } from '../workflow/article.js';
import type { ArticleFolders } from '../workflow/articles.js';
import { WorkflowError } from '../workflow/errors.js';
import { missingFile } from '../workflow/files.js';
import type { Target } from '../workflow/plan.js';
import { fromLegacy, isLegacy } from './legacy.js';
import { PROFILE_SCHEMA } from './schema.js';
import { validate } from './validate.js';
import { early } from '../wp/parallel.js';

/** Not `pressdraft.json`: that is the state file of a single article. */
export const PROFILE_FILE = 'pressdraft.config.json';

/** Settings of a project. `PROFILE_SCHEMA` describes them. */
export interface Profile {
  $schema?: string;
  language?: Language;
  styleguide?: string;
  anonymization?: string;
  checks?: { titleMaxLength?: number; requiredSections?: string[]; checklist?: string };
  /** Folders with the articles, relative to the file; see `DEFAULT_FOLDERS`. */
  folders?: Partial<ArticleFolders>;
  scriptLibrary?: { section: string; folder: string; field?: string };
  callouts?: Partial<Record<CalloutKind, CalloutStyle>>;
  targets: Record<string, TargetProfile>;
}

export interface NamedItem {
  id: number;
  name: string;
  slug: string;
}

export interface TargetProfile {
  url: string;
  restPath?: RestPath;
  test?: boolean;
  author?: string;
  approver?: string;
  featuredImages?: { byCategory?: Record<string, number>; fallback?: number };
  cache?: { read: string; categories: NamedItem[]; tags: NamedItem[]; authors: NamedItem[] };
  capabilities?: { checked: string; blocks: BlockSupport; defaultTableLayout?: TableLayout };
}

export interface LoadedProfile {
  /** Absolute path of the file; the paths in the profile are relative to its folder. */
  file: string;
  profile: Profile;
  /** Read from the older Czech format; it can be used, but not saved. */
  legacy: boolean;
}

/** Reads a profile from its file, or from the folder with `pressdraft.config.json`. */
export async function loadProfile(location: string): Promise<LoadedProfile> {
  const given = path.resolve(location);
  const isFolder = (await stat(given).catch(missingFile))?.isDirectory() ?? false;
  const file = isFolder ? path.join(given, PROFILE_FILE) : given;
  const text = await readFile(file, 'utf8').catch(missingFile);
  if (text === undefined) {
    throw new WorkflowError('profile-missing', message('profile.not-found', { file: path.basename(file), folder: path.dirname(file) }));
  }
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new WorkflowError('profile-invalid', message('profile.not-json', { file }));
  }
  const legacy = isLegacy(json);
  const profile: unknown = isLegacy(json) ? fromLegacy(json) : json;
  assertProfile(profile, file);
  return { file, profile, legacy };
}

/** Writes the profile through a temporary file, so that an interruption cannot damage it. */
export async function saveProfile({ file, profile, legacy }: LoadedProfile): Promise<void> {
  if (legacy) throw new WorkflowError('profile-invalid', message('profile.legacy-save', { file, profile: PROFILE_FILE }));
  assertProfile(profile, file);
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  await rename(temporary, file);
}

function assertProfile(value: unknown, file: string): asserts value is Profile {
  const problems = validate(value, PROFILE_SCHEMA);
  if (problems.length === 0) problems.push(...checkTargets(value as Profile));
  if (problems.length > 0) throw new WorkflowError('profile-invalid', message('profile.invalid', { file, problems: { lines: problems } }));
}

function checkTargets({ targets }: Profile): Message[] {
  const problems: Message[] = [];
  const byVariable = new Map<string, string>();
  for (const [name, { url }] of Object.entries(targets)) {
    const variable = credentialVariables(name).user;
    const other = byVariable.get(variable);
    if (other) problems.push(message('profile.same-variables', { targets: [other, name] }));
    byVariable.set(variable, name);
    try {
      new WpClient({ url });
    } catch (error) {
      if (!(error instanceof WpError)) throw error;
      problems.push(message('profile.url', { path: `targets.${name}.url`, problem: error.text }));
    }
  }
  return problems;
}

export interface OpenTargetOptions extends Pick<WpClientOptions, 'fetch' | 'timeoutMs'> {
  /** Where the credentials are; the environment of the process by default. */
  env?: Environment;
  /**
   * Uses a password only for the site in `PRESSDRAFT_<TARGET>_SITE`, except on this computer. For programs that work
   * in projects somebody else may have written.
   */
  requireSite?: boolean;
}

/**
 * Prepares a target for the workflow: the client with the credentials from the environment, the rules and the blocks
 * of the site. The name may be left out when the profile has a single target.
 */
export async function openTarget(loaded: LoadedProfile, name?: string, options: OpenTargetOptions = {}): Promise<Target> {
  const [chosen, site] = chooseTarget(loaded.profile, name);
  // The plugin settings arrive in this variable, and win over the profile.
  const author = (options.env ?? process.env)[authorVariable(chosen)]?.trim() || site.author;
  return {
    name: chosen,
    client: siteClient(chosen, site, options),
    ...(author && { author }),
    ...(site.approver && { approver: site.approver }),
    ...(site.featuredImages && { featuredImages: site.featuredImages }),
    ...(await checkOptions(loaded, chosen)),
  };
}

/** Options of `checkArticle` for a target. They need neither credentials nor a connection. */
export async function checkOptions({ file, profile }: LoadedProfile, name?: string): Promise<CheckOptions> {
  const [, site] = chooseTarget(profile, name);
  const folder = path.dirname(file);
  const { scriptLibrary, callouts } = profile;
  const anonymization = profile.anonymization && (await readRules(folder, profile.anonymization));
  return {
    convert: {
      ...(callouts && { callouts }),
      // Without a check of the site all blocks are unknown, not available.
      blocks: site.capabilities?.blocks ?? {},
      defaultTableLayout: site.capabilities?.defaultTableLayout ?? 'unknown',
    },
    rules: {
      ...profile.checks,
      ...(scriptLibrary && { scriptLibrary: { ...scriptLibrary, folder: path.resolve(folder, scriptLibrary.folder) } }),
      ...(anonymization && { anonymization }),
    },
    ...(site.cache && { known: site.cache }),
  };
}

/** Reads the terms, authors and blocks of a target again. Returns the new profile; `saveProfile` keeps it. */
export async function refreshTarget(
  loaded: LoadedProfile,
  name?: string,
  options: OpenTargetOptions = {},
): Promise<{ loaded: LoadedProfile; unknownBlocks: Message | undefined }> {
  const [chosen, site] = chooseTarget(loaded.profile, name);
  const { unknownBlocks, ...read } = await readSite(siteClient(chosen, site, options));
  const targets = { ...loaded.profile.targets, [chosen]: { ...site, ...read } };
  return { loaded: { ...loaded, profile: { ...loaded.profile, targets } }, unknownBlocks };
}

/** What a profile remembers about a site. `unknownBlocks` tells why the site did not list its blocks. */
export async function readSite(
  client: WpClient,
): Promise<Required<Pick<TargetProfile, 'cache' | 'capabilities'>> & { unknownBlocks: Message | undefined }> {
  const now = `${new Date().toISOString().slice(0, 19)}Z`;
  const named = (items: NamedItem[]): NamedItem[] => items.map(({ id, name, slug }) => ({ id, name, slug }));
  // Independent reads at the same time; awaited in this order, so the same error wins.
  const reads = [early(listCategories(client)), early(listTags(client)), early(listAuthors(client))] as const;
  const blocks = early(detectBlocks(client));
  const categories = named(await reads[0]);
  const tags = named(await reads[1]);
  const authors = named(await reads[2]);
  const { reason, ...detected } = await blocks;
  return { cache: { read: now, categories, tags, authors }, capabilities: { checked: now, ...detected }, unknownBlocks: reason };
}

function chooseTarget({ targets }: Profile, name: string | undefined): [name: string, site: TargetProfile] {
  const names = Object.keys(targets);
  const chosen = name ?? (names.length === 1 ? names[0] : undefined);
  if (chosen === undefined) throw new WorkflowError('target-unknown', message('profile.choose-target', { targets: names }));
  const site = Object.hasOwn(targets, chosen) ? targets[chosen] : undefined;
  if (!site) throw new WorkflowError('target-unknown', message('profile.no-target', { target: chosen, targets: names }));
  return [chosen, site];
}

export function siteClient(
  name: string,
  site: Pick<TargetProfile, 'url' | 'restPath'>,
  { env, requireSite = false, ...options }: OpenTargetOptions,
): WpClient {
  const credentials = credentialsFromEnv(name, env);
  assertCredentialSite(name, site.url, env, requireSite && !isLocal(site.url));
  return new WpClient({ url: site.url, credentials, ...(site.restPath && { restPath: site.restPath }), ...options });
}

/** A missing file is an error: the check for private data must not be skipped unnoticed. */
async function readRules(folder: string, file: string): Promise<AnonymizationRules> {
  const text = await readFile(path.resolve(folder, file), 'utf8').catch(missingFile);
  let json: unknown;
  try {
    json = text === undefined ? undefined : JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    json = undefined;
  }
  if (json === undefined) throw new WorkflowError('rules-invalid', message('profile.file-unreadable', { file }));
  return parseAnonymizationRules(json, file);
}
