import { message } from '../messages/message.js';
import { WorkflowError } from '../workflow/errors.js';
import type { Profile, TargetProfile } from './profile.js';
import { isObject } from './validate.js';

type Json = Record<string, unknown>;

/** The older Czech configuration has the sites at the top level, next to other settings. */
export function isLegacy(json: unknown): json is Json {
  return isObject(json) && !Object.hasOwn(json, 'targets') && sites(json).length > 0;
}

const sites = (json: Json): [string, Json][] =>
  Object.entries(json).filter((entry): entry is [string, Json] => isObject(entry[1]) && typeof entry[1]['url'] === 'string');

/**
 * Reads the older configuration. Comments (`_…`), the name of the stored password and the settings of images are
 * dropped: the tool reads passwords from the environment and does not change images.
 */
export function fromLegacy(json: Json): Profile {
  const featured = isObject(json['nahled_podle_kategorie']) ? json['nahled_podle_kategorie'] : {};
  const { _vychozi: fallback, ...byCategory } = featured;
  const featuredImages = {
    byCategory: Object.fromEntries(Object.entries(byCategory).filter(([name]) => !name.startsWith('_'))) as Record<string, number>,
    ...(fallback !== undefined && { fallback: fallback as number }),
  };
  const targets: Record<string, TargetProfile> = {};
  for (const [name, site] of sites(json)) {
    const status = site['vychozi_stav'];
    if (status !== undefined && status !== 'draft') {
      throw new WorkflowError('status-not-draft', message('profile.legacy-status', { target: name, status: String(status) }));
    }
    targets[name] = {
      url: String(site['url']),
      ...(site['rest'] ? { restPath: site['rest'] as NonNullable<TargetProfile['restPath']> } : {}),
      ...(site['autor'] ? { author: String(site['autor']) } : {}),
      ...(name === 'test' && { test: true }),
      ...(Object.keys(featured).length > 0 && { featuredImages }),
    };
  }
  return { language: 'cs', targets };
}
