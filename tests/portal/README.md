# Customer portal checks

Run `npm run test:portal:client` for the mocked API client suite and
`npm run test:portal:browser` for the mocked mobile Chromium suite. Install
Playwright Chromium separately if needed. These tests use synthetic data and
intercepted API responses; they do not verify a real server or payment provider.
Do not put real credentials, API keys, or payment payloads in fixtures or logs.
