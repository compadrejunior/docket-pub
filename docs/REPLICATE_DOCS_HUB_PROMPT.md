# Replicate the docs hub

A paste-ready prompt for an agent that must give another repository the same docs hub, without copying all of Docket. Replace the text in angle brackets, then paste everything under the line.

---

Build a static docs hub for this repository, modelled on Docket's, with no dependencies and no build step.

**Inventory first.** List the top-level folders under `<docs folder>` and tell me which ones hold Markdown. Do not invent folders. Ask me before including anything that is not documentation.

**Files to create under `<docs folder>`:**

- `assets/doc-render.mjs`: an ES module exporting `mdToHtml(md, { linkFor })`, `splitFrontmatter(text)` and `escapeHtml(s)`. It renders headings, paragraphs, bullet and numbered lists, task items, fenced code, tables, blockquotes, rules, links, emphasis and inline code. Escape all text before adding markup, allow only http, https, mailto and relative link targets, and rejoin hard-wrapped paragraph lines into one paragraph. Copy it from Docket's `docs/assets/doc-render.mjs` if you can read it.
- `assets/docs.css`: custom properties for colour with an automatic `prefers-color-scheme` dark mode, a centred 960px page, cards, a tree list, and readable tables.
- `viewer.html`: reads `?f=<path>`, fetches it, shows frontmatter as a metadata table, renders the body, and rewrites relative `.md` links to stay inside the viewer. A link that climbs out of the docs folder is left as it is.
- `browse.html`: a live folder tree that calls `GET /__ls?dir=/<path>` and expands folders on click, with a file-name filter, expand all, collapse all, and `?dir=` deep links. `.md` files open in the viewer, every other file opens directly.
- `index.html`: cards for the generated views you have (dashboard, backlog, roadmap), a card for `LOCATIONS.md`, and one card per documentation folder linking to `browse.html?dir=<folder>`.
- `scripts/docs-serve.mjs`: a `node:http` server bound to `127.0.0.1` that serves the docs folder and implements `/__ls`. Resolve every request path against the root and reject anything that escapes it, including encoded `..` and null bytes. Skip dotfiles in listings. Exit with a clear message when the port is in use.

**Then write `LOCATIONS.md`:** a table of "if the task is, read first, then" rows, a table of what lives where with a column saying authored or generated, and a few short reading playbooks.

**Rules.** No hard-wrapped lines in prose. No external scripts, fonts or CDNs. Every page must say what to run when opened from `file://`, because browsers block `fetch` there.

**Verify.** Start the server, open the index, check every card resolves, search the tree for a file, open a Markdown file that contains a table and a code block, follow a relative link, and check dark mode by switching the system theme. Stop the server when you are done and tell me what you checked.
