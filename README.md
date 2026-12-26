# Eebra

Roster management for Australian retail and hospitality. Managers build weekly rosters, Eebra works out what they cost under the Retail, Fast Food, Restaurant and Hospitality awards, and staff see their shifts, ask for leave and clock in on a shared tablet.

Wage figures are estimates to plan a roster with, not payroll advice.

## For developers

- How it fits together: [docs/architecture.md](docs/architecture.md)
- Where each award figure comes from: [packages/core/src/awards/sources.md](packages/core/src/awards/sources.md)
- `pnpm install`, then `pnpm typecheck`
- `pnpm --filter @eebra/core test` and `pnpm --filter @eebra/backend test`: free, no AWS account needed
- `pnpm --filter @eebra/web journeys`: clicks through the whole app in Chrome, also without AWS

## Copyright

Copyright © 2026 theibruh. All rights reserved. This is a commercial product, not open source: being able to read the code here is not permission to use it. See [LICENSE](LICENSE).
