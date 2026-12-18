import { authorVariable, credentialVariables, isLocal, sameSite, siteVariable } from '../index.js';
import type { Environment, TargetProfile } from '../index.js';

/** The fields of one site in the plugin settings. Empty fields are left out. */
export interface SiteSettings {
  site?: string;
  user?: string;
  password?: string;
  author?: string;
}

/** The plugin settings: the main site (required by the plugin) and an optional test site. */
export interface PluginSettings {
  main: SiteSettings;
  test: SiteSettings;
}

const FIELDS = { site: 'SITE', user: 'USER', password: 'PASSWORD', author: 'AUTHOR' } as const;

/**
 * Reads the settings that `.mcp.json` passes as `PRESSDRAFT_OPTION_MAIN_…` and `PRESSDRAFT_OPTION_TEST_…`. An empty
 * field, or one Claude Code did not fill in, does not count.
 */
export function readPluginSettings(env: Environment): PluginSettings {
  const read = (kind: 'MAIN' | 'TEST'): SiteSettings => {
    const result: SiteSettings = {};
    for (const [field, suffix] of Object.entries(FIELDS) as [keyof SiteSettings, string][]) {
      const value = env[`PRESSDRAFT_OPTION_${kind}_${suffix}`]?.trim();
      if (value && !value.startsWith('${')) result[field] = value;
    }
    return result;
  };
  return { main: read('MAIN'), test: read('TEST') };
}

/**
 * Which fields belong to a target. The address decides, not the name: the main fields belong to every target whose
 * address is the main site; the test fields to the one at the test address or, when that is empty, to a test site on
 * this computer. Any other target takes its credentials from the environment.
 */
export function settingsFor(settings: PluginSettings, site: Pick<TargetProfile, 'url' | 'test'> | undefined): SiteSettings | undefined {
  if (!site) return undefined;
  const { main, test } = settings;
  if (main.site && sameSite(main.site, site.url)) return main;
  if (test.site ? sameSite(test.site, site.url) : site.test === true && isLocal(site.url)) return test;
  return undefined;
}

/** The environment of a target with its plugin settings, which win over variables of the same name. */
export function withSettings(env: Environment, target: string, fields: SiteSettings | undefined): Environment {
  if (!fields || !/^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$/.test(target)) return env;
  const { user, password } = credentialVariables(target);
  const names = { site: siteVariable(target), user, password, author: authorVariable(target) };
  const result: Record<string, string | undefined> = { ...env };
  for (const [field, name] of Object.entries(names) as [keyof SiteSettings, string][]) {
    const value = fields[field];
    if (value) result[name] = value;
  }
  return result;
}
