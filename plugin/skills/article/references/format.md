# Format of an article

One folder per article, with `article.md` in it. Images are files in that folder.

````markdown
---
title: "Reading the weather stations"
slug: reading-weather-stations
excerpt: "How to read the stations and what the values mean."
categories: [Weather]            # existing categories only
tags: [stations, "wind, rain"]   # existing tags only
featured_image: auto             # auto | media ID | file in the folder (then also featured_image_alt)
status: draft                    # nothing else is accepted
---

The first paragraph says what the article is about and for whom.

## A main section

![What the image shows](images/01-station.webp "Fig. 1 – The station")

> [!TIP]
> A callout: TIP, NOTE or WARNING.

```powershell
Get-Date
```

:::tabs
::tab Windows
Text of the tab. Headings inside are H3 or H4.
::tab macOS
Text of the tab.
:::

:::accordion
::item A question?
The answer.
:::

:::details A title
Text that is hidden at first.
:::
````

- The header starts on the first line. Its field names stay in English. A list may also be written as lines under
  its name (`categories:`, then `- Weather`), and a long excerpt over indented lines after `excerpt: >`.
- Headings are H2 to H4. The title of the article is the H1.
- The language of a code block is required; use `text` for plain text.
- An image is on a line of its own and always has an alternative text. The caption in quotation marks is optional.
- Lists have at most one nested level. Two spaces at the end of a line break it.
- Tables have a header row. Inline: `**bold**`, `*italic*`, `` `code` ``, `[text](url)`.
- Containers (`:::`) cannot be nested. On a site without these blocks they become details or headings; the plan says so.
- Raw HTML is refused; HTML comments are removed.
- Do not write media IDs or addresses of images yourself. The upload fills them in.

Older Czech projects may use `clanek.md` with the header fields `titulek`, `perex`, `kategorie`, `stitky`, `nahled`,
`stav`, and the state file `publikace.json`. They work as they are; do not convert them.
