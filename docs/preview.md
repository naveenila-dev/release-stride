# Isolated browser preview runtime

This optional runtime serves the production UI with simulated GitHub/AWS actions.
It is separate from the local Vite development server and the live AWS installation.
No shared preview has been published or load-tested. The runtime is available for
local evaluation; a public URL still requires an operator's hosting review.

## Try it locally

From a checkout with Node.js 26 and installed dependencies:

```bash
npm run build
npm run preview
```

Open **http://localhost:4173**. Stop with **Ctrl+C**. If that port is occupied, use
`PREVIEW_PORT=4174 npm run preview`, then open **http://localhost:4174**.
The launcher requires the built frontend and preview server/worker files. It does
not load `.env` and passes only `PREVIEW_PORT`, `PREVIEW_HOST`, `PREVIEW_ORIGIN`
and a fixed production-mode setting to its child. AWS/GitHub credentials, profiles,
installation configuration, `HOME`, `NODE_OPTIONS` and `NODE_PATH` are omitted.
Each simulation worker receives its own fixed demo environment and disabled AWS
credential-file/metadata discovery. OAuth and incoming webhooks are unavailable;
the simulated API never needs a GitHub App, sign-in registration or AWS resources.

The persistent **PREVIEW SIMULATION** banner explains that actions are simulated
and asks visitors to use invented data. The ordinary demo scenarios, promotion
groups, conflict handoff and simulated diagnostics are available. Some panels retain
their local-demo wording because they use the same simulation fixtures.

## Visitor state and limits

- A random, opaque HttpOnly/SameSite=Strict cookie selects one in-memory worker.
  HTTPS origins use a Secure cookie with the `__Host-` prefix. Tabs in the same
  browser cookie session share state; a separate browser profile/private session
  starts an independent visitor. This is a simulation session, not authentication.
- Each worker owns its records, scenario, locks, role effects and serialized API
  operations. Loading a scenario affects only that visitor. **Start fresh preview**
  ends the worker and clears its session, returning to the administrator role.
- State expires 30 minutes after creation, regardless of polling. Cleanup runs
  every 30 seconds and before API requests. Process restart also discards all state.
  An expired/unknown session cannot make a mutation; reload to receive fresh
  fixtures. No visitor data is written to DynamoDB or the filesystem.
- Four visitors can be active at once. A fifth receives a retryable capacity
  response; existing visitors are not evicted. Each visitor permits eight pending
  API requests and 200 mutations, including role/scenario changes. Exceeding the
  mutation limit ends that visitor. A request exceeding ten seconds ends its worker.
  Workers have bounded V8 heap settings; these are not total-process memory limits.
- Request bodies are limited to 32 KiB. Read-only asset/health requests do not
  allocate visitors. Cross-origin API requests are rejected, responses are not
  cached, and only the built UI assets needed by the application are served.
  Source maps, arbitrary files and symlinks outside the web directory are not served.

Do not enter real personal information, repository details or secrets. There is no
durable history, account recovery or multi-instance session store. Worker crashes
and process restarts lose their visitors' state. Capacity limits protect this
evaluation runtime; they do not establish a production service objective.

## Before offering a shared URL

Use a dedicated unprivileged container/host with no instance role, credentials,
operator home-directory mounts, repository secrets or live integration access.
Deny outbound network access, including metadata endpoints, at the hosting layer.
Worker threads isolate application state; they are not an OS security boundary.

Terminate HTTPS at a reverse proxy, enforce request/rate/connection limits there,
and configure its upstream to this runtime. Configure `PREVIEW_ORIGIN` to the exact
public HTTPS origin, with no trailing slash. The runtime does not trust forwarded
headers to choose its origin. Only set `PREVIEW_HOST=0.0.0.0` inside the isolated
hosting network if the proxy needs it; the default binding is loopback. For example,
after arranging the dedicated host and TLS proxy:

```bash
PREVIEW_HOST=0.0.0.0 PREVIEW_ORIGIN=https://preview.example.com npm run preview
```

Do not use the live installation's domain or publish `npm run dev`. Do not attach
a GitHub App or configure OAuth on the preview. Keep all traffic for a visitor on
one process; multiple instances do not share session state. Establish resource
limits and measure memory/CPU for four visitors before choosing host capacity.
Health monitoring can use `/api/health`, which reports `preview: true` and
`simulated: true` without allocating a visitor. Avoid logging cookies, bodies or
entered data. HTTPS, proxy controls, denied egress, restart behavior, capacity,
visitor isolation and browser accessibility need verification on the chosen host
before publication. No AWS infrastructure or live deployment is included here.
