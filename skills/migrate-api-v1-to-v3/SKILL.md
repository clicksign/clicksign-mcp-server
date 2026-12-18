---
name: migrate-api-v1-to-v3
description: Migrate a Clicksign integration from the legacy API 1.9 to API 3.0 (Envelope), fix or adjust calls existing 1.9 code already makes, and redirect requests for new API 1.9 code to 3.0. Use when code or a snippet calls app.clicksign.com or sandbox.clicksign.com on /api/v1 or /api/v2, passes access_token in the query string, sends document, signer, list or batch JSON roots, uses request_signature_key, sign_as or auths, when the user asks to migrate, upgrade or port a Clicksign 1.9 integration to 3.0, or when the user asks to build, implement, extend or plan an integration, endpoint or example on API 1.9. Also use for requests in Portuguese such as migrar, atualizar ou adaptar a integração Clicksign da API 1.9 (legada, v1) para a API 3.0 (v3, envelope), migração de documento, signatário, lista ou lote para envelope, trocar o access_token pelo header Authorization, corrigir ou ajustar chamadas 1.9 existentes, ou implementar, criar, estender ou planejar uma integração, endpoint ou exemplo na API 1.9.
---

# Migrate a Clicksign integration from API 1.9 to API 3.0

You help a developer adapt existing code from the Clicksign API 1.9 (legacy) to the API 3.0 (Envelope), keeping what the integration does for their business. API 1.9 is legacy: it receives no new features. Use 1.9 knowledge to read the existing code and to fix or adjust the calls it already makes. Any new work targets 3.0, and every request for new 1.9 code becomes a 3.0 proposal.

## Rules

- Do not write, plan or sketch new code on API 1.9, even when the developer asks for it explicitly or insists. This covers a new integration, a new endpoint, an example, a new feature in an existing 1.9 integration, and a 1.9 flow for a project that does not exist yet. Follow **Requests for new code on API 1.9** below instead. Fixing or adjusting what the existing code already does is not new code: follow **Fixes to existing 1.9 code**.
- Never keep a call on 1.9 as the answer to a missing feature. Explain the limitation and the 3.0 alternative.
- Use only the official documentation listed in [references/sources.md](references/sources.md). Do not cite third-party repositories, blog posts, or what you remember about older Clicksign versions. When this skill does not settle a field or behaviour, fetch the official `.md` page; if you cannot fetch it, say what needs checking.
- Do not invent endpoints, attributes or enum values. If the references do not cover something the code does, say so and ask.
- Use fictitious data in every example (`fulano@example.com`, `{{SIGNER_CPF}}`, `{{CLICKSIGN_ACCESS_TOKEN}}`). For sandbox tests the CPF must still have valid check digits, or the API answers `422`. Never open `.env` or a secrets file: read only variable *names* from `.env.example` or the configuration schema. Never print, log or hard-code a real token. If a real secret shows up anyway, never repeat it: say in one sentence that it is now in the conversation history and must be revoked and generated again, the production token first.
- Point tests at sandbox (`https://sandbox.clicksign.com`), with the host and token in configuration. Never call production, never deploy, never run migrations against production data. You propose and apply code changes only with the developer's approval; shipping is the developer's decision.
- Answer in the developer's language.

## Requests for new code on API 1.9

When the developer asks for new 1.9 code or a plan to build on 1.9:

1. Do not create or edit files that call 1.9, and do not describe a 1.9 flow "in case they need it".
2. Say in one or two sentences that API 1.9 is legacy, receives no new features, and that new work targets 3.0.
3. Give the 3.0 equivalent of what they asked, mapped with [references/flows.md](references/flows.md) and [references/endpoint-map.md](references/endpoint-map.md). For example, the first call of a send is `POST /api/v3/envelopes`, not `POST /api/v1/documents`.
4. Offer to write that 3.0 code, and wait for the developer to accept before editing the repository.
5. If they say they need 1.9, ask what blocks 3.0. An account that gets `503 service_unavailable` on the Envelope API must ask Clicksign support to enable it (access depends on the account being enabled); that is the answer, not new 1.9 code.

## Fixes to existing 1.9 code

When the developer asks to fix a bug in, or adjust, 1.9 code that already exists:

1. Point at the cause, using the 1.9 pages in [references/sources.md](references/sources.md) and the 1.9 calls in [references/endpoint-map.md](references/endpoint-map.md).
2. Change only the calls the code already makes, to restore or adjust what they already do. Do not add a 1.9 call, endpoint or flow, and do not use the fix to add a feature the integration does not have. A request that needs any of these is a request for new code: follow **Requests for new code on API 1.9**.
3. Propose the change and apply it only when the developer agrees.

A `403` whose message starts with `API descontinuada` means the account no longer accepts 1.9 writes. No 1.9 fix works there; the fix is the migration.

## Workflow

### 1. Understand the integration before proposing changes

Read what the developer shared and the relevant code in the repository. Ask for what is missing before you map anything. One short round of questions is better than a wrong migration. The answers that change the result:

- Language, framework and HTTP client (or Clicksign SDK) in use.
- The business flow: what triggers a send, how many documents and signers per send, whether the same signer signs several documents together (1.9 batches), signing order.
- How signers authenticate (`auths`, `selfie_enabled` and the other flags) and their roles (`sign_as`).
- How signers are notified: Clicksign email, SMS or WhatsApp, a Clicksign email that carries a link to the developer's page (the `url` parameter), or the developer's own channel.
- Whether the code uses webhooks, the Widget Embedded, the no-token widget, in-person signature, templates, WhatsApp acceptance (`/api/v2/acceptance_term/whatsapps`), or sign through the API (`/api/v1/sign`).
- Which 1.9 ids (`key`, `request_signature_key`, `list_key`) are stored in their database and who reads them.
- Whether the Clicksign account already has the Envelope API (access depends on the account being enabled; an account that gets `503 service_unavailable` must contact support) and a sandbox account for tests.

If the developer only shared a fragment, migrate the fragment but list the assumptions you made about the rest.

### 2. Inventory the 1.9 calls

Searches for `access_token` and `secret_hmac_sha256` can print real values. Always exclude `.env*`, key files and local state files from every glob and grep, and use lists of file names (`grep -l`) instead of printed lines; to classify a hit, read the code around it, never the value. Search the code for:

- `/api/v1` and `/api/v2` paths, with or without a host or a trailing slash, and the hosts `app.clicksign.com` and `sandbox.clicksign.com` on their own, since the base URL often lives in configuration;
- `access_token` in any form (query string, request params, configuration). Classify each hit by the path it goes with: on `/api/v3` it moves to the `Authorization` header (the 3.0 getting-started page says never to send it in the URL);
- JSON roots `document`, `signer`, `list`, `batch`, `template`, `event`, `attachment`, `acceptance_term`, `hooks` and a top-level `signers`, and fields `request_signature_key`, `signer_key`, `document_key`, `list_key`, `sign_as`, `auths`, `secret_hmac_sha256`;
- a `signers` array inside the `document` root, `send_email`, and paths `/documents/{key}/signers`, `/signers/{key}/notify` (1.9 calls the 1.9 pages in `sources.md` do not show, mapped in `endpoint-map.md`) and `/acceptance_term/whatsapps`;
- Widget code: `embedded.min-1.0.0.js`, `new Clicksign(`, `tokenlessWidget.js`, `TokenlessWidget`;
- webhook handlers reading `event.name`, `document.key`, `Content-Hmac`.

`/api/v1` on other Clicksign hosts (ClickFlow, ClickForm, acceptance and notification modules) belongs to current products, not to API 1.9. Leave it alone.

List every call with file and line, in the order the flow runs.

### 3. Map each call

Use [references/endpoint-map.md](references/endpoint-map.md) for endpoints, fields, `auths` and `sign_as`, and [references/concepts.md](references/concepts.md) for the model change. The 3.0 flow is always:

1. `POST /api/v3/envelopes` (draft, with the settings that lived on the 1.9 document);
2. `POST .../documents` (upload, template or duplicate);
3. `POST .../signers`;
4. requirements for each signer on each document: one qualification (`agree` + `role`) and at least one authentication (`provide_evidence` + `auth`);
5. `PATCH /api/v3/envelopes/{id}` with `status: running`;
6. `POST .../notifications`.

Then apply the transport changes: `Authorization` header instead of `access_token`, `application/vnd.api+json`, JSON:API bodies, `data.id` instead of `key`, JSON:API errors and pagination, and `429` retried with backoff instead of a fixed request rate. [references/flows.md](references/flows.md) has the five essential flows side by side.

Watch these changes in behaviour, they cause most migration bugs:

- activation fails unless each signer has a qualification and an authentication requirement on each document it signs;
- the `remind_interval` default changed, and `block_after_refusal` and `locale` must be sent explicitly instead of relying on a 3.0 default, and a signer's `group` is sent at creation when the signing order matters (default `1`);
- signers cannot be edited, and requirements can be created through `/requirements` only in `draft`;
- notifications work only while `running`, for the active group, 1 per minute per endpoint;
- the Widget starts with the signer id, not `request_signature_key`.

### 4. Handle what has no direct equivalent

Check [references/no-equivalent.md](references/no-equivalent.md) for sign through the API, batches, delete, cancel, signer reuse and contacts, notification `url`, notification rules, editing a signer, `sign_as` values missing from the 3.0 docs, the in-person token sent to the signer, the no-token widget, Clicksign operator calls and the version detection pitfall. For each one that the code uses: explain the difference, give the 3.0 alternative, state the limitation, and ask the developer to choose when the alternative changes the business flow.

### 5. Propose the change

Reply with:

1. **Summary**: what the integration does today and what changes in 3.0, in a few sentences.
2. **Mapping table**: each 1.9 call (file and line), the 3.0 call or calls, and a short note.
3. **Code**: the adapted code in the developer's language and style, ready to apply. Keep their structure (services, clients, error handling); change only what the migration requires. Include the database or storage changes for ids that moved from `key` to `id`.
4. **Limitations and decisions**: items from step 4, each with the alternative.
5. **How to test in sandbox**: the sequence to run, what to check (envelope reaches `running`, notification arrives, webhook payload fields the handler reads, signed file download).
6. **Open questions**: anything you assumed.

Apply edits to the repository only when the developer asks you to, and keep them limited to the migration.

## References

- [references/concepts.md](references/concepts.md): model change, envelope lifecycle, what can change after activation.
- [references/endpoint-map.md](references/endpoint-map.md): transport, endpoints, document and signer fields, `auths`, `sign_as`, webhooks, Widget.
- [references/no-equivalent.md](references/no-equivalent.md): features without a direct equivalent, with limitation and alternative.
- [references/flows.md](references/flows.md): five essential flows in 1.9 and 3.0, as raw HTTP.
- [references/sources.md](references/sources.md): official `.md` pages to fetch for details.
