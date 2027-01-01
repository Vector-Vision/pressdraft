# Setting up a site

Call the tool `setup`. It writes no post. With `draft` on a test site it prepares a test article and returns
its plan; see step 7.

1. Ask the user for the address of the site and whether it is a test site. A good target name is `production` for the
   real site and `test` for a test site. The plugin settings belong to a target by its address, not by its name: the
   main fields to the target at the address of the main site, the test fields to a test site. Without `url`, the setup
   takes the address of the main site from the settings (with `test`: of the test site).
2. Call `setup` with `target`, and with `url`, `language` (`en` or `cs`) and `approver` as far as the user gave them.
   Pass on what the setup says about the role of the account and about the author from the settings.
3. Status `awaiting-approval`: the browser shows the approval of an application password in WordPress (or, for an
   older WordPress, a page of PressDraft with a form). Tell the user to sign in there as the account for the tool, not
   as an administrator (in a private window if the browser is signed in as somebody else), and to approve. If
   `browser_opened` is false, give them `approval_link`, or `form_link` for an older WordPress. When they say it is
   done, call `setup` again with the same arguments; it waits for the approval and goes on, and stores the password in
   the password store of the system. Status `account-refused`: an administrator was signed in; the password was
   revoked; repeat with the right account. `approval-rejected`, `approval-expired`: ask whether to try again.
   `password-kept`, `password-stored`, `password-checked`: the password arrived, but the site was slow; tell the user not
   to approve again and call `setup` again with the same arguments. `password-invalid`: WordPress did not accept it;
   ask whether to try again. Pass on a warning about an unused password "PressDraft" left in WordPress.
   The role of the account is the user's choice: Editor can make another user the author but may edit the posts of
   others; Author is safer, and the author is then set in WordPress. Never ask for the password in the conversation.
   Status `credentials-missing` (the site offers no approval): give the user the instructions from the result.
   `forget_password` deletes a stored password, e.g. before an uninstall or when it was revoked in WordPress.
4. **The author of new drafts.** The account that uploads is often a service account, and the drafts should be by a
   real person. When the result of `setup` has `authors` (nobody has chosen an author yet, the account may set
   another one, and the site has more than one author), ask the user who should be the author of new drafts: one of
   the authors (name and slug), or the signed-in account (`author.signed_in`). Do not choose for them. Then call
   `setup` again with the same `target` and `author` set to the chosen slug and nothing else: it writes the author to
   the profile without reading the site again. The signed-in account is a valid answer and is then not asked for
   again. An author in the plugin settings wins over the profile (`author.source` is `settings`); then do not ask.
   When the account may not set another author, tell the user that the author is changed in WordPress.
5. Status `done`: the project has `pressdraft.config.json`, a style guide, anonymization rules, the folders
   `inbox/` (source material, with a short README), `articles/` (articles in progress) and `published/` (finished
   ones), and a `.gitignore` that keeps the source material in `inbox/`, the `source/` folders and the
   anonymization rules out of git. The setup changes no file that exists; to an existing `.gitignore` it only adds the missing lines and says so.
6. Offer to fill in the style guide and the anonymization rules together with the user, now: ask how the site writes
   (language, tone, form of address, length, structure, sections every article has) and what must never be published
   (names, domains, addresses, customer data). Write the answers into the two files.
7. A test draft with every kind of block, when the user wants one on a test site: call `setup` with `draft`. The result
   has `test_plan`, and the summary ends with the plan. Show it, wait for explicit approval and call `upload_draft` with
   article `pressdraft-test` and that `plan_code`, as for any article; `test` is a label and makes no approval
   unnecessary. When the author is not chosen yet, choose them first, then call `plan_upload`. When the setup says that
   the test article was changed, it is not planned: ask the user whether to delete its folder or to plan it as it is.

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
