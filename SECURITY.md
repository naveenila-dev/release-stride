# Security reporting

Report suspected vulnerabilities privately. ReleaseStride can access repositories and release infrastructure, so public logs, configuration files, screenshots or reproduction details may expose other installations.

## Send a private report

On the [ReleaseStride repository](https://github.com/naveenila-dev/release-stride), open **Security and quality** and look for **Report a vulnerability**. If private vulnerability reporting is enabled, use that form to contact maintainers.

This policy does not enable GitHub private vulnerability reporting. If the button is unavailable, open an issue requesting a private reporting channel with only this text:

> Please provide a private channel for a security report.

Include no description of the vulnerability, affected endpoint, reproduction, logs, screenshots, customer information or credentials in that public request. Wait for a maintainer to establish a private channel before sharing details. See [GitHub's private reporting guidance](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately).

## What to include privately

- The ReleaseStride version or commit and whether the problem affects a local demo or AWS installation.
- Expected behavior, observed behavior and the potential impact.
- Minimal reproduction steps using a repository or installation you control.
- Affected components and any relevant, redacted diagnostic information.
- A suggested fix or mitigation, if known.

Do not send live credentials or use another team's repositories or data for testing. Keep a proposed fix private while maintainers assess the report.

## Maintenance expectations

The project does not currently publish a guaranteed security response time, bug bounty or long-term support schedule. Report issues against any version and include the exact commit or release; maintainers will assess scope and communicate follow-up through the private report. Installation operators remain responsible for AWS/GitHub access, secret management, updates and recovery.
