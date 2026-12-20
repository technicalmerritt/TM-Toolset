# Scam watch

A regular, scheduled check of what UK police, government, council and bank
sources are warning about, so the scam library under `src/main/scam/library/`
stays up to date. Dev tooling only: nothing in this folder ships in a release
zip, and nothing here runs inside the app.

- `SOURCES.json`: the only addresses a run may read, each with how to read it,
  how much weight it carries and its blind spots. Sources whose terms forbid
  automated reading are listed under `not_read` with the reason. Only the owner
  adds or removes a source.
- `PROMPT.txt`: the standing instructions for a scheduled run.
- `owner-notes.md` (optional): dated notes from the owner, for example items
  from email bulletins he subscribes to himself.

What a run may do: read the listed sources, note what is new, and, when two
independent full sources agree, draft a library change on a branch named
`claude/scam-watch-YYYY-MM-DD` for the owner to approve. Its state and one-page
reports live on the branch `claude/scam-watch-log`.

What a run never does: change `main`, publish or release anything, send an
alert, touch Syncro or the members' tray app, copy wording from a source, take
a phone number or web address from a fetched page, or work round a site that
refuses automated reading.

No public source ranks "the most reported scams this week". The honest product
is "what several independent UK bodies are warning about this month, and what
was reported to the police last month by broad category".
