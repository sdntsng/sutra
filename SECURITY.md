# Security Policy

## Supported versions

| Version | Supported |
|---------|-------------|
| 0.2.x   | Yes |
| 0.1.x   | No |

## Reporting a vulnerability

Sutra captures screen content and stores it **locally**. Please report security or privacy issues privately:

- Email: **sid.tauras1@gmail.com** (maintainer)
- Or open a GitHub Security Advisory on this repository once available

Do **not** file public issues that include exploit details for capture bypass, DB access, or MCP data exfiltration until a fix or disclosure window is agreed.

## Threat notes (v0)

- Data defaults to `~/Library/Application Support/Sutra/` and is not encrypted at rest. Rely on FileVault.
- MCP server is **local stdio** only; do not expose it on a network without auth
- Whatever an MCP tool returns goes to the client that called it and that client's model provider
- The private-apps list, capture pause, the "Let MCP clients read memory" switch and "Forget" are trust-boundary controls. Treat bypasses as vulnerabilities
- Screenshot paths are read back from the database. The app and the server only open or delete files inside the `screenshots/` folder; a way around that is a vulnerability
- Known gap: private windows in Safari, Arc and Firefox cannot be detected
