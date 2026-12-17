# Documentation gaps, and what is out of scope

## Gaps in the official documentation

- **Envelope-level events endpoint.** A guide links to an envelope-wide path (`/envelopes/{envelope_id}/events?filter[name]=signature_started`). That path exists in the contract, but its reference page is hidden, so it is not a public endpoint. The public one is per document, `GET /envelopes/{envelope_id}/documents/{document_id}/events`, which accepts `filter[name]`. Read `signature_started` and other events from webhook deliveries, and test the per-document endpoint in sandbox before relying on any REST poll. See [webhooks.md](webhooks.md).
- **Notification email customization gating.** `email_customization` requires the account to have the feature enabled; the API refuses the call otherwise, and the notification itself answers `422` outside a `running` envelope. Neither the exact refusal shape nor how an account requests the feature is documented. Treat it as off by default and confirm the account's status before using it; see [decisions.md](decisions.md).
- **What a ready-made integration covers.** The catalog describes each integration in a few marketing sentences. Whether one covers a developer's own trigger, fields, templates or rules is not documented there, and some entries say very little about the signing flow. Say what the page states and what it leaves out, never promise equivalence with what the developer would build, and send the question about coverage to Clicksign support. The catalog is also a snapshot in [native-integrations.md](native-integrations.md): a system listed after that date is missed until the file is refreshed.

## Out of scope for this skill

- **The legacy API 1.9.** Never read, call, or recommend it. If the repository already integrates with it, point to the `migrate-api-v1-to-v3` skill instead.
- **ClickFlow, ClickForm, the Módulo de Aceite e de Notificação, and the Clicksign MCP server.** Different products, different hosts, and (for Aceite/Notificação) a different authentication scheme. Say so and stop if asked for one of these.
- **Signature watchers, rubric beyond a yes/no decision, positioned signature coordinates, the Widget Embedded, in-person signature, automatic signature (API-driven signing), and WhatsApp acceptance.** All exist in the API 3.0 and have their own documentation, but none is part of the minimal "first envelope, then webhook" flow this skill builds by default. Add one only when the developer explicitly asks for it, after reading its specific documentation page (not covered by [sources.md](sources.md) beyond rubric's existence) and following this skill's same rules: official docs only, fictitious data, sandbox first.
- **Template, folder, and account management (creating or editing templates, folders, webhooks beyond registering one, members, users).** This skill consumes an existing template by id if the developer has one; it does not build template or account administration.
- **Anything the documentation does not state.** Say so, point at what to check (a specific page, or Clicksign support), and ask instead of assuming a field, an enum value, or a behaviour.

