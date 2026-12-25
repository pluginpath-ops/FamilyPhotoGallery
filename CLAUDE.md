# Notes for coding agents

How to run and check the app: `README.md`, "Development". How it looks and behaves: `docs/design.md`; words and shared pieces: `docs/consistency.md`. Before a live site: `docs/PRE-DEPLOY-CHECKLIST.md`.

## Hand-test checklists

Every pull request lists, under **To try by hand** (`.github/pull_request_template.md`), what a person should try: one observable behaviour per task-list box, leaving out what `npm run check` and `npm run test-site:check` already cover. "Nothing to try", with the reason, is fine. A description written without the template (`gh pr create --body`) has the section too.

- **For each test-site build**, the session coordinating the work gathers the lines of the pull requests in that build into one checklist, each line marked with its pull request.
- **After the owner tests**, copy the ticks back onto each pull request's description, with the date and the build (commit).
- **Unticked lines stay unticked.** Carry them into the next build's checklist, once.
- **Ticks never gate a merge.** The owner's approval does.
- **Never tick a "To try by hand" box the owner did not.**
