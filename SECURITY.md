# Security Policy

## Supported versions

| Version | Supported |
|---------|-------------|
| 0.1.x   | Yes |

## Reporting a vulnerability

Sutrana captures screen content and stores it **locally**. Please report security or privacy issues privately:

- Email: **sid.tauras1@gmail.com** (maintainer)
- Or open a GitHub Security Advisory on this repository once available

Do **not** file public issues that include exploit details for capture bypass, DB access, or MCP data exfiltration until a fix or disclosure window is agreed.

## Threat notes (v0)

- Data defaults to `~/Library/Application Support/Sutrana/`
- MCP server is **local stdio** only; do not expose it on a network without auth
- Private-apps denylist and capture pause are trust-boundary controls — treat bypasses as vulnerabilities
