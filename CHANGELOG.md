# Changelog

All notable changes to this package are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). The version matches `version` in `plugin.json` and every client manifest.

## [1.0.0] - Unreleased

### Added

- OpenAI plugin package for ChatGPT and Codex: root `plugin.json` (Agent Plugins 1.0.0 with `extensions.com.openai` listing, review and publication metadata) and `mcp.json` pointing at the hosted Clicksign MCP server (`https://mcp.clicksign.com/mcp/oauth2`, OAuth 2.1).
- Codex repo marketplace in `.agents/plugins/marketplace.json`.
- Claude Code and Cursor manifests (not published yet).
- Skills directory convention.
- `migrate-api-v1-to-v3` skill: guides the migration of an integration from the legacy API 1.9 to API 3.0 (Envelope), fixes or adjusts calls existing 1.9 code already makes, and answers requests for new 1.9 code with the 3.0 equivalent, with references distilled from the official documentation.
- `start-clicksign-integration` skill: builds a brand-new Clicksign integration on API 3.0 only. It reads the client's repository, decides autonomously what the official documentation already settles, asks only the open business rules in one short batch, and delivers a working integration (HTTP client, send function, webhook handler with HMAC validation, configuration, offline tests) in the client's own code, plus a sandbox script up to the signed envelope and the received webhook. When the code connects to a system with a ready-made integration in the Clicksign integrations catalog, it first gives the developer the context and asks whether to build from scratch or follow that integration (`references/native-integrations.md`, a dated snapshot of the catalog).
- `start-clickflow-integration` skill: builds a ClickFlow integration (a journey in steps: collect data, authenticate, assess risk, accept, sign) for developers who already integrate with API 3.0 and for those starting from zero. It reads the client's repository, checks that ClickFlow fits better than the Envelope API 3.0, asks only the open business rules, and delivers the flow definition, the form schema and its setup, client, dispatch function, webhook receiver, configuration and offline tests, plus a sandbox script. It reads the live ClickFlow documentation at the start of every run. `check:api-3-only` lets it use `/api/v1`, `auths` and `signer_key`, which belong to ClickFlow, and still checks it for every other legacy signal.
- Cursor rule `rules/clicksign-secrets.mdc` (always applied) with the secrets handling for Clicksign and ClickFlow work: never open `.env` or secret files, exclude them from searches, never print a secret value, and on a leak never repeat it and tell the developer to revoke it, production token first. Declared in `.cursor-plugin/plugin.json`. Claude Code and Codex have no plugin rule component, so there the rule stays in the skill text.
- Link check for the documentation URLs cited by skills (`npm run check:links`), also run in the validate workflow.
- The three skills carry the same secrets rule in imperative wording: never open `.env` or secret files, always exclude them from searches, and never repeat a secret that shows up (tell the developer to revoke it, production token first).
- Legacy-API check (`npm run check:api-3-only`) that fails if a skill other than `migrate-api-v1-to-v3` recommends or shows an example call to the legacy API 1.9, also run in the validate workflow.
- Endpoint check (`npm run check:endpoints`) that fails if a skill cites an endpoint that is not a documented operation on a page that same skill already lists in its own `references/sources.md`, also run in the validate workflow.
- Weekly `docs-drift` workflow that compares the documentation pages cited by skills with `scripts/docs-sources.lock.json` and opens or updates a `docs-drift` issue when they change (`npm run check:docs-drift`, `npm run docs:lock`, `npm run docs:lock:add` to record only a new skill's first citations).
- Skill frontmatter limits from the Agent Skills specification in `npm run validate` (`name` up to 64 characters, `description` up to 1024), and `privacyPolicyUrl` in the Claude plugin manifest.
- Claude Code hook `hooks/block-secrets.mjs` (declared in `hooks/hooks.json`, `PreToolUse` on `Read`, `Grep` and `Bash`): denies reading `.env` files and key files, including a `Grep` over a directory that holds one git does not ignore (the denial tells the agent to repeat the search with a glob that leaves them out), so the secrets rule does not depend on the model's judgment. It is a guardrail for the direct ways of opening a file, not a sandbox. `npm run validate` now accepts `hooks/` and fails if any of it reaches the OpenAI ZIP, if `hooks/hooks.json` is invalid or if a hook script is missing.
- Validation (`npm run validate`), packaging (`npm run package`), connection smoke test (`npm run smoke`) and MCP Inspector helpers (`npm run inspect`, `npm run inspect:cli`).

### Changed

- `start-clicksign-integration` and `migrate-api-v1-to-v3`: documentation drift review of December 2026 (#12, #16). `group` is sent when the signer is created and is stored as sent (default 1); `sequence_enabled: false` means the same `group` for every signer; events are read per document through `GET /api/v3/envelopes/{envelope_id}/documents/{document_id}/events`, because the envelope-wide route is not public; the documentation gaps that the portal has since closed were removed from `references/limits.md`.
- `start-clickflow-integration`: lessons from a test run (#13) and a `repeater` can fill a table in the document template (#16).
