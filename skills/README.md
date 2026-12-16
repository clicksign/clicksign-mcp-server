# Skills

This directory holds [Agent Skills](https://agentskills.io) bundled with the Clicksign plugin.

| Skill | What it does |
|---|---|
| [`migrate-api-v1-to-v3`](migrate-api-v1-to-v3/SKILL.md) | Guides the migration of an integration from the legacy API 1.9 to API 3.0 (Envelope): asks for the missing context, maps each call, explains what has no direct equivalent and proposes the adapted code. It can fix or adjust the calls existing 1.9 code already makes; a request for new 1.9 code gets the 3.0 equivalent instead. It does not need the MCP connection. |
| [`start-clicksign-integration`](start-clicksign-integration/SKILL.md) | Builds a new Clicksign integration from zero, on API 3.0 only. It reads the client's repository, decides autonomously what the official documentation already settles, asks only the open business rules, and delivers a working integration (client, send function, webhook handler, config, offline tests) in the client's own code, plus a sandbox script up to the signed envelope and the received webhook. When the code connects to a system with a ready-made integration in the Clicksign integrations catalog, it first asks whether to build from scratch or follow that integration. It does not need the MCP connection, and it never mentions or recommends the legacy API 1.9. |
| [`start-clickflow-integration`](start-clickflow-integration/SKILL.md) | Builds a ClickFlow integration (a journey in steps: collect data, authenticate, assess risk, accept, sign), for developers who already integrate with API 3.0 and for those starting from zero. It reads the client's repository, checks that ClickFlow fits better than the Envelope API 3.0, starts from the closest published example, asks only the open business rules, and delivers the flow definition, the form schema and its setup when the journey collects data, client, dispatch function, webhook receiver, configuration and offline tests, plus a sandbox script. It works from the documentation it carries and fetches a live ClickFlow page only for what that does not settle. It does not need the MCP connection and does not cover the legacy API 1.9. |

Skills cite the official documentation at `developers.clicksign.com`. `start-clicksign-integration` also carries a dated snapshot of the Clicksign integrations catalog (`references/native-integrations.md`); no check covers it, so refresh it by hand when the catalog at https://www.clicksign.com/integracao changes. `npm run check:links` checks that every cited URL still answers, `npm run check:api-3-only` checks that a skill (other than the migration one) does not recommend or show an example call to the legacy API, and `npm run check:endpoints` checks that every endpoint a skill cites is a real, documented operation on a page that same skill already lists in its own `references/sources.md`. `start-clickflow-integration` does not use the integrations catalog. It is the one skill that works with the ClickFlow API, so `check:api-3-only` lets it use `/api/v1`, `auths` and `signer_key`, which belong to ClickFlow and its signature step, and still checks it for every other legacy signal.

The documentation is published straight from ReadMe, so a cited page can change without any pull request here. `scripts/docs-sources.lock.json` records the reviewed version of every cited Markdown page, and the weekly `docs-drift` workflow compares it with the live pages. When a page changes, the workflow opens or updates a single issue labelled `docs-drift`. To resolve it:

1. Read each listed page and update the skill files that cite it, if the change affects them.
2. Run `npm run docs:lock` to record the reviewed versions.
3. Open a pull request with the skill changes and the updated lock.

Citing a new page or dropping one also requires `npm run docs:lock`; `npm test` fails while the lock and the citations disagree. When a brand-new skill starts citing pages no other skill cited yet, `npm run docs:lock:add` records only those new URLs and leaves every existing entry untouched, including any page still pending review from an open `docs-drift` issue.

## Convention

Each skill lives in its own kebab-case directory:

```
skills/
└── <skill-name>/
    ├── SKILL.md          # required
    └── references/       # optional supporting files
```

`SKILL.md` starts with a YAML frontmatter block:

```markdown
---
name: <skill-name>        # must match the directory name, kebab-case
description: <what the skill does and when to use it>
---
```

`npm run validate` checks every `skills/*/SKILL.md` against these rules, and `npm run package` adds each skill directory to the plugin ZIP. This README is not packaged.
