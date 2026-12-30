# Confluence integration

Mirrors this repository's `docs/` tree into a Confluence space as a page hierarchy.
Optional: with `confluence.enabled: false` nothing here runs.

**One-way.** The repository is the source of truth and Confluence receives the changes.
Nothing is ever read back, and nothing in the space is deleted automatically.

## The mapping

| Repository | Confluence |
|---|---|
| a folder holding selected content | a container page |
| `some-doc.md` | a child page of its folder's page |
| a folder's `README.md` | the content of that folder's own page |
| a folder with nothing selected below it | no page at all |

The README rule exists because a folder page with a single "README" child underneath reads
as a mistake to anyone browsing the space.

For the seed repository the resulting tree looks like this:

```
docs
├── project
│   ├── backlog
│   ├── DASHBOARD
│   ├── epics
│   └── ROADMAP
└── stories
    ├── 1. TODO
    │   └── US-003_add_csv_export
    ├── 2. DOING
    ├── 3. DONE
    └── 4. ARCHIVED
```

## Configuration

```json
"confluence": {
  "enabled": true,
  "routes": ["connector", "mcp-token", "api"],
  "site": "your-company.atlassian.net",
  "spaceKey": "DO",
  "rootPageId": null,
  "include": ["docs/**/*.md"],
  "exclude": ["docs/project/metrics/**", "docs/project/vendor/**"]
}
```

`site` defaults to the Jira site when blank, since both usually live on one instance.
`rootPageId` nests the whole tree under an existing page; leave it `null` to publish at the
space root.

`include` and `exclude` are glob patterns matched against repository-relative paths, where
`**` crosses directory separators and `*` does not. The defaults publish every Markdown
file under `docs/` and skip the generated metrics CSVs and vendored assets, which are
meaningless as wiki pages.

## Routes

The same three routes as Jira, configured identically. See
[jira.md](jira.md) for what each one costs and how to set up the credential, since it is
the same Atlassian account and the same token.

The API route needs, in `.env`:

```
ATLASSIAN_USER_NAME=you@example.com
ATLASSIAN_API_TOKEN=...
ATLASSIAN_CONFLUENCE_INSTANCE=your-company.atlassian.net   # optional; falls back to the Jira site
ATLASSIAN_CONFLUENCE_SPACE_KEY=DO
```

The space must already exist, and the account must be able to create pages in it. Docket
never creates a space.

## Running it

```bash
node scripts/confluence/confluence-plan.mjs           # what would change — no network
node scripts/confluence/confluence-plan.mjs --json    # the same as data
node scripts/confluence/confluence-apply.mjs --dry-run
node scripts/confluence/confluence-apply.mjs
node scripts/confluence/confluence-apply.mjs --force  # re-send every page
```

From Claude Code, `/confluence-sync`.

A second run with no documentation changes must create **no new page versions**. If it
does, change detection is broken — each page carries a content fingerprint in
`docs/project/confluence/state.json`.

## Deletion is never automatic

Pages whose source file disappeared are reported as **orphans** and left in place.

That is deliberate rather than a missing feature. Deletion cannot be undone, and a space
routinely holds pages written directly in Confluence that this repository has no business
removing — a rename in git is indistinguishable from a delete-plus-create when seen from
the other side. Docket surfaces the list; deciding is yours.

## Titles

Confluence requires page titles to be unique within a space. A docs tree does not guarantee
that: two folders can each hold a `backlog.md`.

On a collision, the title is qualified with its parent path — `backlog (docs/project)` —
and retried once, and the substitution is reported. If you would rather control the title,
rename the source file.

## Body conversion

Markdown is converted to Atlassian Document Format, covering headings, paragraphs, bold,
inline code, links, blockquotes, ordered and unordered lists, fenced code blocks with a
language, and tables.

Relative links between repository files are rewritten to absolute URLs on your hosting
provider, since a relative path means nothing once the text lives in a wiki. The segment is
provider-aware: GitHub serves files under `/blob/<ref>/` and Bitbucket under `/src/<ref>/`,
and the wrong one yields a link that 404s rather than one that visibly fails.

The source `.md` file is never modified by this conversion.

## Concurrent edits

Confluence optimistically locks updates on the version number, so Docket reads the current
version immediately before each write rather than trusting its cached value. Without that,
a page someone edited in the browser would silently reject the sync's write.

Docket will still overwrite a manual edit to a page it manages — the repository is the
source of truth. Pages you want to hand-author should live outside the synced tree.

## Edits made in Confluence

When a page's version is not the one Docket last wrote, someone edited it in Confluence, so the sync reports it and leaves it alone. Copy what you want to keep into the Markdown file, then run `node scripts/confluence/confluence-apply.mjs --force`.
