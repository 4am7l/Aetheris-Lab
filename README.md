# Aetheris Lab

A React + TypeScript scientific workspace for documenting two solutions and preparing chemical compatibility questions for independent expert review. The public Pages application submits requests and displays token-protected progress and expert-approved assessments. A separate admin Pages application provides the bilingual reviewer workspace. Both call the same Cloudflare Worker.

See [Autonomous assessment and reviewer verification](docs/autonomous-workflow.md) for the optional scheduled Gemini workflow, local tests and release gates. It is off by default.

## Run locally

Requirements: Node 22.12+ (Node 26 used for validation) and npm.
The Worker tests use Node's built-in SQLite module. On Node 22.12, enable it with `NODE_OPTIONS=--experimental-sqlite` or run the checks with Node 26, as CI does.

```sh
npm ci
npx wrangler d1 migrations apply DB --local
npm run worker:dev
```

Start Vite in a second terminal.

```sh
npm run dev
```

Open the URL printed by Vite (normally http://127.0.0.1:5173). Camera access requires localhost or HTTPS and browser permission. The public app runs without Cloudflare credentials. Both builds bundle the user-supplied Samsung font from `src/assets/samsung.ttf` for interface text, including Material UI dialogs and controls. A fully offline release also needs to self-host the Material Symbols icon font.

```sh
npm run build
npm run build:public
npm run build:admin
npm run lint
npm run typecheck
npm run worker:check
npm test
```

`npm run build` builds both frontends. Build them individually with `npm run build:public` for `dist/` and `npm run build:admin` for `admin/dist/`. Reviewer sign-in uses one password on the separate HTTPS admin site. Set your chosen password directly as the Worker's `ADMIN_PASSWORD` Secret in the Cloudflare Dashboard. Changing that secret and deploying the settings revokes existing sessions without code changes or migrations. See the [Cloudflare setup](docs/cloudflare.md) for the Worker and Pages service binding.

## Implemented

- Responsive Home, Chemical Analysis, Chemical Library/details, My Requests/details, About and not-found routes.
- Material UI library components and a restrained Google-inspired shell: rounded navigation, pill buttons, outlined forms, dialogs, filter chips and a neutral palette with one blue accent. User-supplied Samsung typography for English and Arabic, Motion transitions, reduced-motion support, accessible modal focus handling, keyboard focus and touch targets.
- Direct one-click light/dark toggle with a persistent preference and system detection until the first explicit selection; English default, Arabic dictionary with RTL layout and English fallback for untranslated content. Arabic localization is a starting point and needs full professional translation before public release.
- Independent solution forms with CAS checksum, concentration/unit, state, solvent, temperature, quantity, composition notes and explicit Unknown fields. Catalog selection does not assume the physical state or concentration of a solution.
- Camera preview, capture, retake, stream cleanup, denial/error handling, upload fallback, image preview/removal, JPEG/PNG/WebP and 10 MB validation. Camera images are resized to a maximum width of 2000 px. Images stay in the form unless the requester chooses to attach them for review. Attached photos are stored in private R2.
- The public Chemical Library reads the full D1 catalog with instant Arabic and English name, formula, CAS, and alias search. The assessment identity picker uses four source-linked NIOSH substance records checked 2026-11-20.
- Browser-local drafts with JSON download. Older preview records remain readable as archived local data.
- Public intake and token-protected tracking through a same-origin Pages Function, with rate limiting and D1 storage in the Worker. The browser stores a private, removable tracking token for each receipt. See [Cloudflare setup and API contract](docs/cloudflare.md).
- Scheduled PubChem and NIOSH evidence collection, deterministic chemical calculations, Gemini scientific assessments, and a protected bilingual expert review dashboard.
- Final results come from server-side reviewer approval. Local drafts remain separate from the publication workflow.

## Project map

| Path                              | Purpose                                                            |
| --------------------------------- | ------------------------------------------------------------------ |
| `src/App.tsx`, `src/pages/`       | Shell, routing and lazy-loaded structured pages                    |
| `src/components/SolutionCard.tsx` | Independent forms, library chooser, camera and uploads             |
| `src/styles.css`                  | Responsive theme tokens and components; Tailwind import            |
| `src/domain.ts`                   | Zod schemas and scientific input validation                        |
| `src/i18n.ts`                     | English/Arabic UI dictionaries                                     |
| `src/services/publicCatalog.ts`   | Public D1 catalog and detail client                                |
| `src/data/chemicals.ts`           | NIOSH index for assessment identity selection                      |
| `src/services/contracts.ts`       | Integration interfaces                                             |
| `src/services/local.ts`           | Local drafts and assessment identity lookup                        |
| `src/services/publicRequests.ts`  | Public intake and receipt client                                   |
| `functions/api/`                  | Public Pages gateway for intake, tracking, and health              |
| `admin/`                          | Independent reviewer application and admin Pages Functions        |
| `worker/index.ts`                 | Intake, token tracking, review API, and scheduled agent             |
| `worker/orchestrator.ts`          | Scheduled evidence collection and private agent runs                |
| `worker/publication.ts`           | Deny-by-default final-result publication predicate                 |
| `migrations/0001_initial.sql`     | Requests, private assessments, reviews, images, append-only events |
| `migrations/0002_public_request_tracking.sql` | Public receipts and SHA-256 tracking-token digests |
| `migrations/0003_public_assessment_workflow.sql` | Public workflow, private evidence, reviews, and audit |
| `migrations/0004_admin_auth.sql`   | Historical reviewer authentication schema                          |
| `migrations/0005_admin_password.sql` | Password sessions and login rate limiting                        |
| `docs/admin-review.md`            | Secure review protocol and publication requirements                |
| `docs/cloudflare.md`              | Cloudflare setup and deployment instructions                       |
| `docs/sustainability.md`          | Impact methods, reference provenance, workspace access and rollout  |

## Assessment and review

Submitted requests move through **Analyzing** and **Pending Review** before a qualified reviewer records a decision. The Worker retrieves evidence, applies supported chemistry models, and can use Gemini to assemble a private scientific assessment. Reviewers correct bilingual sections, select citations, and approve publication. The matching tracking token grants access to the approved result. See [scientific coverage](docs/scientific-engine.md) and the [manual staging test](docs/cloudflare.md#one-manual-gemini-test).

See [Cloudflare configuration](docs/cloudflare.md) for the two Pages projects, migrations, password sign-in, and provider setup. The [administrator guide](docs/admin-review.md) covers review actions and audit behavior.
