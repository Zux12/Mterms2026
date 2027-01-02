# Talk Series production foundation (not mounted or deployed)

Pure policy and access-boundary helpers for the one intended production system. The branch is source review only, not a second deployment. No existing server route is changed. No public endpoints, jobs, DB writes, mail or payment handlers exist yet.

Run `node --test server/birt/talkseries/foundation.test.js`. Tests use synthetic inputs and an injected fake client, not a test database or network.

Before mounting an API on the production backend:
1. Verify actual MTERMS MongoDB cluster against the deployed Heroku configuration without copying its secret URI. Confirm backup/recovery and least-privilege credentials scoped to the dedicated database.
2. Confirm workload/capacity; reuse approved connection/client without changing existing pool configuration. Review exact schema/index migration and get approval before DB writes. Use bounded embedded sponsor slots, reference unbounded participant registrations and attendance, and enforce uniqueness by event/participant and certificate identifiers. Media stored separately.
3. Implement admin password hash in server-managed secret storage, durable rate limits, secure scoped sessions/logout/expiry, request validation, CSRF protections and audit trail. Do not use a browser-side password. Retain public registration, mail, payments and automation gates off until authorised. Never enable existing MTERMS routes or change their configuration as a side effect.
4. Implement and test API routes, admin controls and data validations. Only then mount approved routes under the separate BIRT Talk Series prefix. Public output must use explicit allowlists; no public registration numbers.
5. Verify Resend domain/account and approved Teams organiser; manual CSV attendance baseline, Graph integration only after access confirmed. No live sending, certificate issuance or payment activation before approval.

No secrets, login credentials, real participants or connection strings are committed.
