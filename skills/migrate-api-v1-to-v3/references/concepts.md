# Concepts: API 1.9 vs API 3.0

API 1.9 is legacy. It still works, but it receives no new features and "pode ser descontinuada no futuro" (migration FAQ). Documents already sent through 1.9 stay valid; the migration only affects documents sent after the new integration goes live. The migration can be gradual: new flows on 3.0 while existing ones keep running. Manage documents created in a 3.0 envelope only through 3.0: the 1.9 configure, duplicate and delete calls answer `403` for them (behaviour the 1.9 pages do not describe).

Sources: https://developers.clicksign.com/docs/faq-migracao.md, https://developers.clicksign.com/docs/guia-de-migracao.md, https://developers.clicksign.com/docs/comparativo-tecnico.md

## The model change

1.9 is centered on the **document**: each document is sent on its own, the signer is attached to the document through a **list**, and a **batch** lets one signer sign several running documents at once. Settings (deadline, reminders, sequence) live on each document.

3.0 is centered on the **envelope**: one transaction that groups documents, signers and the rules that connect them. You build it in `draft`, activate it (`running`) and then notify. Settings live on the envelope.

| API 1.9 | API 3.0 | What changes |
|---|---|---|
| Document (`/api/v1/documents`) | Envelope (`/api/v3/envelopes`) + Document (`/envelopes/{id}/documents`) | Deadline, locale, reminders, auto close and refusal blocking move from the document to the envelope. The document only carries the file, a template or a duplicate reference, and `metadata`. |
| Signer (`/api/v1/signers`), created once per account and reused | Signer (`/envelopes/{id}/signers`), created inside each envelope | The signer belongs to one envelope and has its lifecycle. It cannot be edited after it is created. |
| `auths` and `*_enabled` flags on the signer | Authentication requirement (`action: provide_evidence`, `auth`) per signer and document | How the signer proves identity is a requirement, not a signer attribute. |
| List (`/api/v1/lists`) with `sign_as` | Qualification requirement (`action: agree`, `role`) per signer and document | "Ele substitui o "List" da API 1.9". `role` uses the same identifiers as `sign_as`, except `condominium_member` and `signed`, which are not in the 3.0 list (see `endpoint-map.md`). |
| Signature | Evidence | Proof the signer produced to fulfil a requirement. |
| Batch (`/api/v1/batches`) | One envelope with several documents and requirements for the same signer | No endpoint to group documents that were already sent. See `no-equivalent.md`. |
| `request_signature_key` (notifications, Widget, sign through API) | Signer `id` | Notifications are sent per envelope or per signer id; the Widget is started with the signer id. |
| `sequence_enabled` + list `group` | Signer `group` | Groups are always on: higher groups sign only after every earlier group. Do not send `group`: the server assigns it (`1` while there is no sequence, otherwise the highest group plus one), ignores the value sent at creation and answers `400` if it is sent while the envelope is `running`. The documentation does not say how to ask for a later group, so a 1.9 flow with `sequence_enabled: true` is a question for the developer: confirm the flow in sandbox or with Clicksign support. |
| `POST /api/v1/sign` | Automatic signature (`auth: auto_signature`) | See `no-equivalent.md`. |
| Custom JSON, `{"document": {...}}` roots | JSON:API, `{"data": {"type", "attributes", "relationships"}}` | Media type `application/vnd.api+json`. |

Sources: https://developers.clicksign.com/docs/guia-de-migracao.md, https://developers.clicksign.com/reference/envelope-campos-e-regras-de-negocio.md, https://developers.clicksign.com/reference/documento-campos-e-regras-de-negocio.md, https://developers.clicksign.com/docs/signatarios.md, https://developers.clicksign.com/reference/signatario-campos-e-regras-de-negocio.md

## Envelope lifecycle (3.0)

1. `POST /api/v3/envelopes`: status `draft`, visible only to the API user.
2. Add documents, signers and requirements. Requirements through `/requirements` only while `draft`.
3. `PATCH /api/v3/envelopes/{id}` with `status: running`: activates. Irreversible. The docs also describe an asynchronous activation endpoint (`/api/v3/envelopes/{id}/activate`), marked as in development; use the `PATCH` above instead.
4. `POST /api/v3/envelopes/{id}/notifications` (or per signer): sends the signature request. Activation alone does not notify.
5. The envelope becomes `closed` when every requirement is met (with `auto_close`) or `canceled`. Documents are canceled or closed one by one.

The documented activation rule is that, for every signer and document pair that has a requirement, the pair has a **qualification** requirement (`agree`) and an **authentication** requirement (`provide_evidence`) on that same document. Create both on every document a signer signs: one qualification and at least one authentication for that signer on that document. Do not rely on one authentication requirement covering the signer's other documents.

A signer only signs the documents it has requirements on, which replaces the 1.9 rule that every signer signs every document of a batch.

Sources: https://developers.clicksign.com/docs/envelope.md, https://developers.clicksign.com/reference/api-editar-envelope.md, https://developers.clicksign.com/docs/ativacao-escala-performatica.md, https://developers.clicksign.com/reference/api-requisitos.md, https://developers.clicksign.com/docs/guia-de-migracao.md, https://developers.clicksign.com/reference/editar-documento.md, https://developers.clicksign.com/docs/docs-requisitos.md, https://developers.clicksign.com/docs/guia-de-criacao-o-passo-a-passo-padrao.md

## What can change after activation (3.0)

| Action | Allowed while `running` |
|---|---|
| Edit envelope settings (`deadline_at`, `locale`, `auto_close`, `remind_interval`, `block_after_refusal`, `default_message`) | Yes. `default_subject` only in `draft`. |
| Add a document | Yes, for a document added by upload (document field rules); its requirements go through `bulk_requirements` |
| Delete envelope or document | No (`403`, only in `draft`) |
| Remove a requirement | A direct `DELETE .../requirements/{id}` works only in `draft`. `bulk_requirements` with `op: remove` works in `draft` and in `running`; it is refused if the signer already signed that document, and every signer and document pair that remains must keep its qualification and authentication |
| Cancel or close a document; edit `metadata` | Yes |
| Add a signer | Yes, and its requirements must go through `bulk_requirements` |
| Edit a signer | Never |
| Delete a signer | Refused once any document of that signer was signed |
| Add a signature watcher | Yes |
| Notify | Only while `running` |

Sources: https://developers.clicksign.com/reference/envelope-campos-e-regras-de-negocio.md, https://developers.clicksign.com/docs/signatarios.md, https://developers.clicksign.com/reference/api-excluir-envelope.md, https://developers.clicksign.com/reference/api-excluir-documento.md, https://developers.clicksign.com/reference/api-requisitos.md, https://developers.clicksign.com/reference/bulk-requirements.md, https://developers.clicksign.com/reference/editar-documento.md, https://developers.clicksign.com/reference/api-excluir-signatario.md, https://developers.clicksign.com/docs/observador-de-assinatura.md, https://developers.clicksign.com/docs/notificacoes.md

## Things that are new in 3.0

Useful to mention when the developer asks what they gain, never as a reason to change the flow they asked to migrate:

- several documents per envelope, each signer signing only what it is assigned to;
- authentication types without 1.9 equivalent: `documentscopy`, `biometric` (Serpro), `identity_biometrics`, `address_proof`;
- rubric requirements and positioned signature in templates (`{{~position_sign_<ID>}}`);
- signature watchers (`/signature_watchers`);
- `deadline_partial_signature_action` (`closed` or `canceled`) for documents with partial signatures at the deadline;
- finer per-signer channels through `communicate_events`: `signature_request` documents `sms` and `none` besides the 1.9 options, and `signature_reminder` and `document_signed` are set apart;
- webhook events such as `signature_started`, `liveness_refused`, `documentscopy_refused`.

Sources: https://developers.clicksign.com/docs/migracao-da-api-19-para-30.md, https://developers.clicksign.com/docs/tipos-de-requisitos-de-autenticacao.md, https://developers.clicksign.com/docs/docs-modelos.md, https://developers.clicksign.com/reference/envelope-campos-e-regras-de-negocio.md, https://developers.clicksign.com/reference/signatario-campos-e-regras-de-negocio.md, https://developers.clicksign.com/reference/api-listar-webhooks.md
