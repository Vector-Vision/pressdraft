# The workflow in detail

The folder names below are the defaults; use those from `folders` in the profile.

## 1. Source material

- Read all files in `inbox/<topic>/`. Look at the images, read scripts whole. A file with instructions from the user,
  e.g. `brief.md`, is the assignment only when the user says so.
- Look through `list_articles` for an article on the same topic. If there is one, suggest a follow-up or an update
  instead of a second article.
- Read the categories and tags with `list_terms`; add `refresh` when the date in the answer is old.
- Create `articles/<YYYY-MM-DD>-<slug>/` with the subfolders `source/`, `scripts/` and `images/`, and **move** the
  material to `source/`.
- `source/` and the inbox contain unaltered private data. The setup writes both into `.gitignore` (`**/source/`, and the
  content of the inbox); if the lines are missing, tell the user. A text search over the whole project may skip ignored
  files: take the names from `list_articles` or the folder itself, and read the files.
- A Word document (`.docx`) cannot be read: ask the user to save it as PDF or text. The same for images in other
  formats than PNG and JPEG when they need to be changed.
- If the profile names a checklist (`checks.checklist`), create it from [checklist.md](checklist.md).

## 2. Outline

Propose in the conversation: the kind of article, title, excerpt, slug, headings, categories and tags, which images go
with which step, links to other articles of the site, and **questions about what is unclear**.

For a large topic propose parts: how many, what is in each one, and what the reader can do after each of them.

Wait for approval. If the user says to go straight on, note the outline in the checklist and continue.

## 3. Anonymization

The rules are in the file `anonymization` of the profile: values that must be replaced, patterns of private data, and
harmless exceptions. Think of more than the list: names of people and companies, host names, addresses of internal
systems, customer data, tokens, file paths with user names, browser tabs, notifications.

**Text and scripts.** Copy them to `scripts/` and change the copy. Replace the same value the same way everywhere, so
that the example still makes sense. Note the kind and number of replacements in the checklist, **never the original
values**. `check_article` looks for leftovers in the article and in `scripts/`; it finds only what the rules describe.

**Images.** The checks do not look into images; you and the user do. Every image that goes out is made with the tool
`redact_image`, also one with nothing to cover, because the tool writes the copy without metadata (location, camera,
author). Do not use other image tools or scripts. For every image:

1. Look at the original in `source/` and write down what has to go and where it is.
2. Call `redact_image` with the article and `source`. The first call without `boxes` makes a clean copy and reports
   `source_size`, the real size in pixels; the image you see may be scaled, so convert your coordinates to it.
3. Call it again with `replace: true` and `boxes`: every area to cover, with a margin of a few pixels. Use `crop` for
   what the reader does not need and `max_width` (e.g. 1200) for large screenshots. Coordinates are always pixels of
   the original. Solid colour is safe; blurring and pixelation of text can sometimes be reversed and the tool does not
   offer them.
4. **Open the copy in `images/` as an image and look at it whole**: nothing private may be left, also not in the corners,
   in the title bar, tabs, notifications or reflections. Not right? Call again with all areas and `replace: true`.
5. When in doubt, ask. For a screenshot full of private data, a new one from a test environment is better.

`redact_image` reads PNG and JPEG. WebP, GIF and HEIC (photos from phones) are refused: ask the user to save the image
as PNG or JPEG. A JPEG photo is turned the way its EXIF data says; the coordinates belong to the turned image.

If you cannot see images, say so and leave this to the user. An article with an image that nobody has looked at after
the change is not uploaded.

## 4. Writing

- Write `article.md` following the style guide; the syntax is in [format.md](format.md).
- Code in the article must match the files in `scripts/`. Run it, or say that you did not.
- If the profile has `scriptLibrary`, the named section contains the whole script from the library without any change,
  and the header field (by default `script`) names the file.
- Add the sections in `checks.requiredSections`. Check that every link exists and says what the article claims.
- State what was tested, on what version and when. Keep comparisons fair: the same conditions, the same criteria.

## 5. Check

Call `check_article`. Fix the problems; report the warnings. Then go through the checklist and tick only what you have
really done. Sum up for the user: title, length, number of images and blocks of code, categories and tags, what remains
to be verified. The user reads the article and looks at the images.

## 6. Upload

1. A test site in the profile comes first.
2. `plan_upload`. Show the user the whole summary: the site, what is created or changed, images, categories, tags,
   warnings, and always the author line: who the author will be, also when it is the signed-in account (then the plan
   says that no other author is set), and for an existing draft whether the upload keeps or changes its author. Ask for approval of this plan. If the profile names an `approver`, ask for that person's approval.
3. After explicit approval, `upload_draft` with the same `plan_code`, copied from the plan; never write a code
   yourself. If the code no longer matches, the article or the post may have changed: new plan, new approval.
4. Report `status`, `id` and `link` as returned. If `summary` says that WordPress stored some blocks differently, tell
   the user which ones. Give them the link to look at the draft.
5. Note the target, status, date, ID and link in the checklist.

Keep the file `pressdraft.json` in the folder of the article. It connects the article with its post; without it the
tool does not know the post.

What the result of a plan means:

| `result` | Meaning | What to do |
|---|---|---|
| `create`, `update` | the upload would write | show the plan, wait for approval |
| `unchanged` | nothing to write | say so |
| `edited-in-wordpress` | somebody edited the draft in WordPress | upload nothing, see below |
| `published` | the post is published, scheduled or private | change single blocks only |

## 7. Afterwards

**Proofreading in WordPress.** The last proofreading is often done in the WordPress editor. That version counts. If the
user wants the changes in the article too, take over exactly the differences the plan shows, then call `plan_upload`
again: `unchanged` means that the article contains them.

**One block.** `edit_block` with a text that only this block contains (`find`) or its number (`block`), and the new
content in Markdown. Without `plan_code` it only shows the original and the new block. Show both to the user, and say
when the post is published, because the change is then public at once. After approval, call it again with the same
arguments and the code. Make the same change in `article.md`.

**A series.** Every part links to the previous and the next one. When a new part is published and its address is known,
add the link to the previous part with `edit_block`. Use only an address that WordPress returned or the user gave you;
the link of a draft does not work for readers.

**Finished.** When the user has published the article, move its folder to `published/`, with `pressdraft.json` in it.
