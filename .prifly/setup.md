---
setup:
  - bun install --frozen-lockfile
---

One Bun package, no workspaces. `bun.lock` pins everything; the install never rewrites it.

Relies on outside the worktree:
- `bun` on PATH.
- SSH access to GitHub for `jimmy927/prifly-extension-api` (private): `@prifly/extension-api`
  is a `git+ssh://git@github.com/...#v0.6.0` devDependency, so the install needs the
  machine's GitHub SSH key.

Checks after setup: `bun test`, `bun run typecheck`, `bun run check`.
