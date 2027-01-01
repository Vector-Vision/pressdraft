import type { CalloutKind, CalloutStyle } from '../convert.js';
import type { Language } from '../messages/message.js';
import { DEFAULT_EXCEPTIONS, DEFAULT_PATTERNS } from '../workflow/anonymization.js';

/** Files a new project starts with. They are neutral: every site has its own style and its own private data. */
interface Templates {
  styleguide: string;
  anonymization: string;
  callouts: Record<CalloutKind, CalloutStyle>;
  testArticle: (category: string) => string;
  /** README.md in the inbox. */
  inbox: string;
  /** Comment above the lines PressDraft adds to .gitignore. */
  gitignore: string;
}

const callouts = (tip: string, note: string, warning: string): Templates['callouts'] => ({
  TIP: { className: 'pressdraft-callout pressdraft-callout-tip', label: tip },
  NOTE: { className: 'pressdraft-callout pressdraft-callout-note', label: note },
  WARNING: { className: 'pressdraft-callout pressdraft-callout-warning', label: warning },
});

function anonymization(help: string, patternNames: readonly string[]): string {
  const patterns = Object.entries(DEFAULT_PATTERNS).map(([name, pattern], index) => [patternNames[index] ?? name, pattern]);
  const rules = { _help: help, replacements: [], patterns: Object.fromEntries(patterns), exceptions: DEFAULT_EXCEPTIONS };
  return `${JSON.stringify(rules, null, 2)}\n`;
}

const quoted = (text: string): string => `"${text.replaceAll('"', '\\"')}"`;

const en: Templates = {
  inbox: `# Inbox

Put the source material for an article here, one folder for each article, for example \`inbox/weather-station/\`.

- Notes and links in text or Markdown files, scripts, screenshots and photos (PNG, JPEG), PDF files.
- Word documents: save them as PDF or text first.
- Say in a sentence what the article should be about, e.g. in a file \`brief.md\`, or tell your assistant (Claude, Codex).
- The AI model reads everything here, originals too. Black out what it must not see before you put a file here.

Then ask the assistant, for example: "Write an article from inbox/weather-station". It moves the material to the folder
\`source/\` of the new article in \`articles/\`. Git ignores
\`source/\`, and an article must use only the anonymized copies in \`images/\`, never an original.
`,
  gitignore: '# PressDraft: originals of the source material and the anonymization rules stay out of git',
  styleguide: `# Style guide

Fill in or delete every point. Whoever writes an article for this site follows this file.

## Readers and tone

- Who reads the site, and what do they already know?
- How are readers addressed? How formal is the language?
- Language of the articles:

## Structure

- Title: what the reader gets, up to 70 characters.
- First paragraph: what the article is about and for whom.
- H2 for main sections, H3 and H4 below them. No H1; the title is the H1.
- Which sections must every article have? Put them also into \`checks.requiredSections\` of the profile.

## Text

- One idea per paragraph, short sentences.
- Terms: list the preferred names here, and the names not to use.
- Facts: every claim needs a source or a test. Mark what could not be verified.

## Code, images and links

- Every code block has a language and was run before publishing.
- Every image has an alternative text that says what it shows, and no private data.
- Link text says where the link leads.
`,
  anonymization: anonymization(
    'Add the real values that must not be published, e.g. {"find": "name of the company", "replace": "Example Ltd"}. ' +
      'A listed value in an article stops the upload; a pattern only gives a warning. Keep this file private.',
    ['e-mail address', 'GUID', 'IP address', 'certificate thumbprint', 'private key'],
  ),
  callouts: callouts('Tip', 'Note', 'Warning'),
  testArticle: (category) => `---
title: "Test of PressDraft"
slug: pressdraft-test
excerpt: "A draft that shows every block. It can be deleted."
categories: [${quoted(category)}]
status: draft
---

This draft shows what the tool can write. Open it in the editor and check that no block reports a problem.

> [!TIP]
> A callout is a group with a CSS class. The style sheet of the site gives it its look.

## Text

- A list with **bold**, *italic* and \`code\`
- A [link](https://example.invalid/)
  - with a nested item

1. First step
2. Second step

> A quote.

| Column | Value |
|---|---|
| Row | 1 |

\`\`\`text
A block of code with [brackets] and <tags>.
\`\`\`

## Newer blocks

On a site without these blocks they become details or headings.

:::tabs
::tab First tab
Text of the first tab.

### Heading in the tab

More text.
::tab Second tab
Text of the second tab.
:::

:::accordion
::item Is this a question?
Yes, and this is the answer.
::item And another one?
Also with an answer.
:::

:::details More information
Text that is hidden at first.
:::
`,
};

const cs: Templates = {
  inbox: `# Podklady

Sem patří podklady k článku, pro každý článek jedna složka, například \`inbox/meteostanice/\`.

- Poznámky a odkazy v textových nebo Markdown souborech, skripty, screenshoty a fotky (PNG, JPEG), soubory PDF.
- Dokumenty Wordu nejdřív uložte jako PDF nebo text.
- Jednou větou napište, o čem má článek být, třeba do souboru \`zadani.md\`, nebo to řekněte svému asistentovi (Claude, Codex).
- Model AI tu čte všechno, i originály. Co vidět nesmí, začerněte dřív, než sem soubor dáte.

Pak asistenta požádejte, například: „Napiš článek z inbox/meteostanice“. Podklady přesune do složky \`source/\`
nového článku v \`articles/\`. Složku \`source/\` git ignoruje a článek smí používat jen anonymizované kopie z \`images/\`, nikdy originál.
`,
  gitignore: '# PressDraft: originály podkladů a pravidla anonymizace nepatří do gitu',
  styleguide: `# Pravidla stylu

Každý bod vyplňte, nebo smažte. Kdo píše článek pro tento web, řídí se tímto souborem.

## Čtenáři a tón

- Kdo web čte a co už ví?
- Jak se čtenářům říká (tykání, vykání)? Jak formální je jazyk?
- Jazyk článků:

## Stavba článku

- Titulek: co čtenář získá, do 70 znaků.
- První odstavec: o čem článek je a pro koho.
- H2 pro hlavní části, pod nimi H3 a H4. Žádné H1; tím je titulek.
- Které sekce musí mít každý článek? Zapište je i do \`checks.requiredSections\` v profilu.

## Text

- Jeden odstavec = jedna myšlenka, krátké věty.
- Pojmy: sem napište, které názvy používat a které ne.
- Fakta: každé tvrzení potřebuje zdroj nebo vyzkoušení. Co nejde ověřit, označte.

## Kód, obrázky a odkazy

- Každý blok kódu má uvedený jazyk a před vydáním byl spuštěn.
- Každý obrázek má alternativní text, který říká, co na něm je, a žádné soukromé údaje.
- Text odkazu říká, kam odkaz vede.
`,
  anonymization: anonymization(
    'Doplňte skutečné hodnoty, které se nesmí zveřejnit, např. {"find": "název firmy", "replace": "Vzorová firma"}. ' +
      'Uvedená hodnota v článku zastaví nahrání; vzor (pattern) jen upozorní. Soubor nezveřejňujte.',
    ['e-mailová adresa', 'GUID', 'IP adresa', 'otisk certifikátu', 'soukromý klíč'],
  ),
  callouts: callouts('Tip', 'Poznámka', 'Upozornění'),
  testArticle: (category) => `---
title: "Zkouška nástroje PressDraft"
slug: pressdraft-test
excerpt: "Koncept, který ukazuje všechny bloky. Lze ho smazat."
categories: [${quoted(category)}]
status: draft
---

Koncept ukazuje, co nástroj umí zapsat. Otevřete ho v editoru a zkontrolujte, že žádný blok nehlásí chybu.

> [!TIP]
> Vsuvka je skupina s třídou CSS. Vzhled jí dává styl webu.

## Text

- Seznam s **tučným písmem**, *kurzívou* a \`kódem\`
- [Odkaz](https://example.invalid/)
  - s vnořenou položkou

1. První krok
2. Druhý krok

> Citace.

| Sloupec | Hodnota |
|---|---|
| Řádek | 1 |

\`\`\`text
Blok kódu s [hranatými závorkami] a <značkami>.
\`\`\`

## Novější bloky

Na webu bez těchto bloků z nich budou podrobnosti nebo nadpisy.

:::tabs
::tab První záložka
Text první záložky.

### Nadpis v záložce

Další text.
::tab Druhá záložka
Text druhé záložky.
:::

:::accordion
::item Je tohle otázka?
Ano, a tohle je odpověď.
::item A ještě jedna?
Také s odpovědí.
:::

:::details Další informace
Text, který je zpočátku skrytý.
:::
`,
};

export const TEMPLATES: Readonly<Record<Language, Templates>> = { en, cs };
