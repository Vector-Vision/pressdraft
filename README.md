# pressdraft

Turns Markdown articles into WordPress posts made of core Gutenberg blocks. The goal is a publishing
pipeline that only ever writes **drafts**: a person always decides what goes live.

> **Status: early development.** Only the Markdown → block converter exists so far. The WordPress client,
> the check / plan / upload workflow and the Claude Code plugin are planned. Nothing is published to npm yet.

## Usage

```js
import { convert } from 'pressdraft';

const content = convert('## Hello\n\n![A chart](images/chart.webp "Fig. 1")', {
  // ID and URL as returned by WordPress when the image was uploaded
  'images/chart.webp': { id: 101, url: 'https://example.invalid/chart.webp' },
});
```

`convert(markdown, media, options)` returns the post content, or throws a `ConvertError` with a stable
`code` and the `line` of the problem.

## Supported Markdown

| Markdown | Block |
|---|---|
| `##`, `###`, `####` | heading; every H2 gets a separator in front of it |
| paragraphs, two trailing spaces = line break | paragraph |
| `-`, `*`, `1.` with one level of nesting | list |
| fenced code, language required | code with the class `language-…` |
| `![alt](path "caption")` on its own line | image, centred, linked to the original |
| tables with a header row | table |
| `> text` | quote |
| `> [!TIP]`, `> [!NOTE]`, `> [!WARNING]` | callout: a group with a CSS class |
| `---` | separator |
| `:::details Title` … `:::` | details |
| `:::tabs`, `::tab Name` … `:::` | tabs (needs a WordPress version with the core tabs block) |
| `:::accordion`, `::item Question` … `:::` | accordion (needs a WordPress version with the core accordion block) |
| `**bold**`, `*italic*`, `` `code` ``, `[text](url)` | inline formatting |

HTML comments are removed. Raw HTML, H1, images missing from the media map and anything else outside the
syntax are errors: the converter never invents media IDs or URLs.

The labels of callouts are Czech by default; pass `options.callouts` to set your own labels and classes.

## Development

Needs Node.js 22 or newer.

```sh
npm ci
npm test
npm run scan
```

`npm run scan` fails when a file or a commit contains private data (e-mail and IP addresses, real URLs, local
paths). List your own private words in `.private-denylist`, one per line; git ignores that file.

`test/fixtures/expected-blocks.html` and the `expected` values in `edge-cases.json` come from the reference
converter that this package is a port of. Do not edit them by hand or regenerate them from this package.

## License

[MIT](LICENSE)

This project is not affiliated with or endorsed by the WordPress Foundation.
