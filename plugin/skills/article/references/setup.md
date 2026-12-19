# Setting up a site

Call the tool `setup`. It changes nothing on the site, unless `draft` asks for a test draft on a test site.

1. Ask the user for the address of the site and whether it is a test site. A good target name is `production` for the
   real site and `test` for a test site. The plugin settings belong to a target by its address, not by its name: the
   main fields to the target at the address of the main site, the test fields to a test site. Without `url`, the setup
   takes the address of the main site from the settings (with `test`: of the test site).
2. Call `setup` with `target`, and with `url`, `language` (`en` or `cs`) and `approver` as far as the user gave them.
   Pass on what the setup says about the role of the account and about the author from the settings.
3. Status `credentials-missing`: give the user the instructions from the result, above all the link to the page where
   WordPress approves an application password, if the result has one. They create an **application password**
   in WordPress, enter it with `/plugin configure pressdraft@pressdraft` and restart Claude Code. The role of the
   account is their choice: Editor sets the author of the settings automatically but may edit the posts of others;
   Author is safer, and the author is then set in WordPress. Never ask for the password in the conversation.
4. Status `done`: the project has `pressdraft.config.json`, a style guide, anonymization rules, the folders
   `inbox/` (source material, with a short README), `articles/` (articles in progress) and `published/` (finished
   ones), and a `.gitignore` that keeps `source/` folders and the anonymization rules out of git. The setup changes no
   file that exists; to an existing `.gitignore` it only adds the missing lines and says so.
5. Offer to fill in the style guide and the anonymization rules together with the user, now: ask how the site writes
   (language, tone, form of address, length, structure, sections every article has) and what must never be published
   (names, domains, addresses, customer data). Write the answers into the two files.

Optional settings of the profile. The user does not edit the JSON file: when they want one of these, change
`pressdraft.config.json` for them, show the change and keep the rest of the file as it is.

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
