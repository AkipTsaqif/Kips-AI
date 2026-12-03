# Gateway conformance

Run `npm run test:conformance` with PostgreSQL 16 installed. This suite uses only a loopback fixture server and a fresh disposable database.

## Owner-configured real OmniRoute

The separate real suite creates a disposable local database, connects a tier through the owner API and makes billable requests to the specified upstream. Use a test-tier key and a cheap model; expect roughly six tiny chat calls, plus optional tool and embedding calls. Never commit keys or place them in files tracked by Git. These commands put a key in the current shell's environment: protect the shell and clear it afterwards.

Bash:

```bash
export KIPS_CONFORMANCE_URL='https://omni.example.com/v1'
read -rs -p 'OmniRoute key: ' KIPS_CONFORMANCE_KEY; echo; export KIPS_CONFORMANCE_KEY
export KIPS_CONFORMANCE_MODEL='your-cheap-chat-model'
npm run test:conformance:real
unset KIPS_CONFORMANCE_KEY
```

PowerShell (run where `sh` and PostgreSQL 16 are available):

```powershell
$env:KIPS_CONFORMANCE_URL = 'https://omni.example.com/v1'
$secure = Read-Host 'OmniRoute key' -AsSecureString
$env:KIPS_CONFORMANCE_KEY = [System.Net.NetworkCredential]::new('', $secure).Password
$env:KIPS_CONFORMANCE_MODEL = 'your-cheap-chat-model'
npm run test:conformance:real
Remove-Item Env:KIPS_CONFORMANCE_KEY
```

Optionally set `KIPS_CONFORMANCE_TIER` (default `regular`), `KIPS_CONFORMANCE_TOOLS=1`, or `KIPS_CONFORMANCE_EMBED_MODEL` to an available embeddings model. Set `KIPS_CONFORMANCE_INSECURE_HTTP=1` only for a trusted private HTTP upstream. Missing URL, key, or model skips every real test; fixture mode remains offline. The test prints latency, token counts, and usage-estimation flags, not the key.
