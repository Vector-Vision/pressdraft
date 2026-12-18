import { USED_BLOCKS } from '../block-support.js';
import { LANGUAGES } from '../messages/message.js';

/** The part of JSON Schema that `validate` understands. */
export interface Schema {
  type: 'object' | 'array' | 'string' | 'integer' | 'boolean';
  description?: string;
  enum?: readonly string[];
  pattern?: string;
  minimum?: number;
  minProperties?: number;
  items?: Schema;
  properties?: Readonly<Record<string, Schema>>;
  patternProperties?: Readonly<Record<string, Schema>>;
  additionalProperties?: Schema | false;
  required?: readonly string[];
}

const text = (description: string): Schema => ({ type: 'string', description, pattern: '\\S' });
const id: Schema = { type: 'integer', minimum: 1 };
const object = (description: string, properties: Record<string, Schema>, required: string[] = []): Schema => ({
  type: 'object',
  ...(description && { description }),
  properties,
  additionalProperties: false,
  ...(required.length > 0 && { required }),
});
const namedList = (description: string): Schema => ({
  type: 'array',
  ...(description && { description }),
  items: object('', { id, name: { type: 'string' }, slug: { type: 'string' } }, ['id', 'name', 'slug']),
});
const callout = object('', { className: text('CSS classes of the group block.'), label: text('Bold label in front of the text.') }, [
  'className',
  'label',
]);

/**
 * The single source of what a profile may contain; `schema/pressdraft.config.schema.json` is its copy for editors.
 * There is no setting for the status of posts, the approval of plans or the overwriting of edits, on purpose.
 */
export const PROFILE_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'pressdraft profile',
  ...object(
    'Settings of a project that writes drafts for one or more WordPress sites. Passwords never belong here.',
    {
      $schema: { type: 'string', description: 'Path of this schema, for editors.' },
      language: { type: 'string', enum: LANGUAGES, description: 'Language of messages; en by default.' },
      styleguide: text('Path of the style guide, relative to this file.'),
      anonymization: text('Path of the JSON file with the anonymization rules, relative to this file.'),
      checks: object('Checks of the articles.', {
        titleMaxLength: { type: 'integer', minimum: 0, description: 'Longest title without a warning; 70 by default, 0 = no check.' },
        requiredSections: { type: 'array', items: { type: 'string', pattern: '\\S' }, description: 'H2 sections every article must have.' },
        checklist: text('Markdown file in the folder of the article whose open tasks are reported.'),
      }),
      folders: object('Folders with the articles, relative to this file. Every article has a folder of its own in them.', {
        inbox: text('Source material; inbox by default.'),
        drafts: text('Articles in progress; articles by default.'),
        published: text('Finished articles; published by default.'),
      }),
      scriptLibrary: object(
        'Optional rule: a section of the article must contain a script from the library without any change.',
        {
          section: text('Title of the H2 section.'),
          folder: text('Path of the library, relative to this file.'),
          field: text('Header field with the file in the library; script by default.'),
        },
        ['section', 'folder'],
      ),
      callouts: object('Look of the callouts.', { TIP: callout, NOTE: callout, WARNING: callout }),
      targets: {
        type: 'object',
        description: 'The sites by their short names. The credentials are in environment variables named after them.',
        minProperties: 1,
        patternProperties: {
          '^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$': object(
            '',
            {
              url: text('Address of the site, without /wp-json.'),
              restPath: { type: 'string', enum: ['/wp-json/', '?rest_route='], description: 'Way to the REST API; detected when missing.' },
              test: { type: 'boolean', description: 'Whether this is a test site. It changes no protection.' },
              author: text('Slug of the author of new posts; the signed-in user when missing.'),
              approver: text('Who approves the plans, as messages should call them; "the user" when missing.'),
              featuredImages: object('Media IDs used when the article says featured_image: auto.', {
                byCategory: { type: 'object', additionalProperties: id, description: 'By the name of the first category.' },
                fallback: id,
              }),
              cache: object(
                'What the site had when it was last read; only for checks without a connection.',
                { read: text('Time of the reading.'), categories: namedList(''), tags: namedList(''), authors: namedList('') },
                ['read', 'categories', 'tags', 'authors'],
              ),
              capabilities: object(
                'Blocks of the site. The converter replaces containers whose blocks are missing or unknown.',
                {
                  checked: text('Time of the check.'),
                  blocks: {
                    type: 'object',
                    properties: Object.fromEntries(
                      USED_BLOCKS.map((name): [string, Schema] => [name, { type: 'string', enum: ['available', 'missing', 'unknown'] }]),
                    ),
                    additionalProperties: false,
                  },
                  defaultTableLayout: { type: 'string', enum: ['fixed', 'auto', 'unknown'], description: 'What a table without settings means on the site.' },
                },
                ['checked', 'blocks'],
              ),
            },
            ['url'],
          ),
        },
        additionalProperties: false,
      },
    },
    ['targets'],
  ),
} as const satisfies Schema & { $schema: string; title: string };
