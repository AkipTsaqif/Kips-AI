# Customer portal checks

Run `npm run test:portal:client` for the mocked API client suite and
`npm run test:portal:browser` for the mocked mobile Chromium suite. Install
Playwright Chromium separately if needed. These tests use synthetic data and
intercepted API responses; they do not verify a real server or payment provider.
Do not put real credentials, API keys, or payment payloads in fixtures or logs.

Run `npm run test:portal:integrated` to test the built portal with Chromium, the real local HTTP handlers and a fresh PostgreSQL container. Unlike the mocked suite, it does not intercept browser requests. The model, verification email and QRIS provider are test fixtures; no live credentials are needed. Install Chromium first. Run `npm run test:reconciliation` to check concurrent exception retries on a separate fresh database. Both npm commands require local Docker.
