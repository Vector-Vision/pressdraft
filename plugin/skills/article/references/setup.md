# Setting up a site

Call the tool `setup`. It changes nothing on the site, unless `draft` asks for a test draft on a test site.

1. Ask the user for the address of the site and whether it is a test site. Use the target name `production` for the real
   site and `test` for a test site: the fields in the plugin settings belong to these two names.
2. Call `setup` with `target`, and with `url`, `language` (`en` or `cs`) and `approver` as far as the user gave them.
3. Status `credentials-missing`: give the user the instructions from the result. They create an **application password**
   in WordPress for an account with the role **Author**, enter it with `/plugin configure pressdraft` and restart Claude
   Code. Never ask for the password in the conversation.
4. Status `done`: the project has `pressdraft.config.json`, a style guide and anonymization rules. Offer to fill in the
   last two together with the user. Suggest that git ignores the anonymization rules once they contain real values.
5. Suggest these folders: `inbox/` for source material, `articles/` for articles in progress, `published/` for finished
   ones.

Optional settings the user can add to the profile:

| Setting | Meaning |
|---|---|
| `checks.requiredSections` | H2 sections every article must have, e.g. `["Sources"]` |
| `checks.checklist` | name of the checklist in the folder of each article, e.g. `checklist.md` |
| `checks.titleMaxLength` | longest title without a warning, 70 by default |
| `folders` | other folders than the three above |
| `scriptLibrary` | a section that must contain a script from a folder without any change |
| `targets.<name>.featuredImages` | media IDs for `featured_image: auto` |

When categories, tags or the theme of the site change, call `list_terms` with `refresh`.

An error about a password that belongs to another site means: the address in the profile is not the one in the plugin
settings. The password was not sent. Ask the user which address is right, and change neither on your own.
