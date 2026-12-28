# Freehand Code Mode · verified lessons

- Read the current worktree, not HEAD. A revision is a baseline, not a live file.
- Filter first. For known fields, project before returning; folding is for unpredictable output.
- For independent reads, inspect gather.errors even when exit status is zero. Retry only unresolved reads.
- Missing folded fields are not empty. Use unfold(id) to query a snapshot, never to assert current state.
- A command's exit status is the verdict. A check keyword match is only a diagnostic hint.
- Compare tasks solved as well as bytes, including failed attempts and every follow-up. Never convert bytes to a billing claim.
