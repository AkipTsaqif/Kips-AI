# Gateway conformance

Run `npm run test:conformance` with PostgreSQL 16 installed. The default suite uses only a loopback fixture server and a fresh disposable database. Never configure production credentials for fixture runs.

Real OmniRoute checks are not yet implemented; the corresponding test is skipped. Do not assume setting `KIPS_CONFORMANCE_URL`, `KIPS_CONFORMANCE_KEY`, and `KIPS_CONFORMANCE_MODEL` enables real-upstream verification.
