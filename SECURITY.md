# Security guidance

Treat cart quantities, rule definitions and price overrides as separate trust boundaries. Load prices and rules from a trusted source on the server. Recalculate the quote before charging and reject stale quotes if the catalog or eligibility changed. Keep payment details outside this library.

## Reporting an issue

Use the repository's Security tab to report a vulnerability privately if available. Otherwise, ask the maintainer for a private channel without disclosing the issue publicly.

Include the commit, Node version, a minimal synthetic cart and rule set, and the expected and observed totals in minor units. For ordering or replay issues, include the sequence of calls. Remove customer identifiers, tokens, transaction references and real receipts.
