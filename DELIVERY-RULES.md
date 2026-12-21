# Delivery rules (IT Portfolio dashboard)

Copy this file into each repository as `DELIVERY-RULES.md`, and point to it from `CLAUDE.md` (Claude Code),
`AGENTS.md` (Codex and other agents) or your own notes. Every **merged merge request** on the default branch
becomes one line on the company "Delivered" page, read by all staff at https://it-portfolio.pebsteel.com.

## Must
1. **Ship through a merge request.** A direct push to `main`/`master` still shows, but only as its commit title,
   with no Summary, Affects or Idea.
2. **Merge when users get it.** The merge date is shown as the date the change went live. If deploy happens
   later, merge at deploy time.
3. **Fill the MR description** from `.gitlab/merge_request_templates/Default.md`:

   ```markdown
   ## Summary
   Purchase requests can now be approved on mobile.

   ## Affects
   Purchasing, Finance & Accounting

   ## Idea
   Idea #123

   ## Type
   /label ~"type::feature"
   ```

   | Section | Rule |
   |---|---|
   | Summary | One sentence for users, plain business English: what people can now do or what got better. No file names, code, libraries, ticket numbers. |
   | Affects | Departments that notice it: Management, HR, Finance & Accounting, Purchasing, Sales, Marketing, Engineering, Production, QA/QC, Warehouse, Logistics, CSD, Legal, Contract Management, IT, Others, or All staff. |
   | Idea | `Idea #<n>` only when the work comes from the Ideas page (it/requests). Leave it out otherwise. Opening the MR marks the idea "Being built"; merging it closes the idea as Delivered, automatically. |
   | Type | `type::feature` (new), `type::improvement`, `type::fix`, or `type::internal` (refactor, CI, docs, deps: hidden from the dashboard). |

4. **One change, several repos** (for example API + frontend): write the **same Summary, word for word**, in each
   MR and merge them the same day. The dashboard then shows one line. If one MR only supports the other, label it
   `type::internal` instead.
5. **Link the repo to its app:** add the app key from `data/projects.csv` (for example `P05`) as a GitLab
   topic of the repository. Otherwise deliveries show without an app and without departments.
6. **New repository:** the dashboard adds `it-portfolio-bot` (Reporter) to new GitLab repositories by itself within
   a minute. Still add the app key as a topic (rule 5) so the work is filed under the right app.

## Repositories still on GitHub
Same rules, with a **pull request** instead of a merge request:
- Copy `templates/github/pull_request_template.md` to `.github/pull_request_template.md` in the repo.
- Create the labels `type::feature`, `type::improvement`, `type::fix`, `type::internal` (GitHub allows `::`)
  and pick one on every pull request; GitHub has no `/label` command.
- Link the repo to its app with the GitHub topic in lower case (for example `p36`), or ask IT to add
  `github:owner/name` to the `repos` column of `data/projects.csv`.
- The dashboard reads the repo with a read-only token that IT keeps on the server; it must include the repo.
- Without `## Summary` the dashboard shows the **PR title**, never the body, so write titles for users too.

## Never
- Secrets, passwords, customer or salary data in the title or Summary: every employee reads them.
- A Summary that is only "Update", "Fix bug", "Closes #4" or a commit list. Lines that only reference issues
  (`Closes #4`) and commit trailers (`Co-Authored-By:`) are ignored, so the Summary must stand on its own.

Good: `Job Production report opens in the standard report viewer.`
Bad: `feat(report): refactor JobProdInfo to ReportViewerV2`
