# Aetheris Lab

**Autonomous scientific assessment · Human-reviewed chemical safety · Laboratory sustainability**

[![Open User Portal](https://img.shields.io/badge/Open-User%20Portal-087E8B?style=for-the-badge)](https://aetheris-lab.pages.dev/)
[![Open Admin Portal](https://img.shields.io/badge/Open-Admin%20Portal-334155?style=for-the-badge)](https://aetheris-admin.pages.dev/)

Aetheris Lab helps university laboratories document chemical solutions, investigate potential interactions, reduce avoidable waste and assess financial and environmental impact. An autonomous research agent prepares an evidence-linked scientific draft; an authorized human reviewer makes the final publication decision.

**For RoboCraft judges:** the recommended demonstration is entirely browser-based. No installation, terminal, PowerShell, API key or repository clone is required. Administrative credentials are supplied privately by the team.

## دليل الاستخدام السريع

منصة Aetheris Lab تساعد المختبرات الجامعية على تقييم المحاليل الكيميائية ودراسة مخاطر خلطها والاستفادة من الموارد وتقليل النفايات. افتح [موقع المستخدم](https://aetheris-lab.pages.dev/) واختر التحليل الكيميائي، ثم أدخل بيانات المحلولين وأرسل الطلب واحتفظ برمز التتبع. يبحث الوكيل في المصادر العلمية ويجهز تقريرا أوليا. يراجع المختص التقرير من [موقع الإدارة](https://aetheris-admin.pages.dev/) ويعتمده عند استيفاء الشروط، ثم يستطيع المستخدم الاطلاع على التقرير المنشور وتحميله. لا يتطلب الاستخدام تثبيت أي برنامج. بيانات التجربة أدناه افتراضية وليست قياسات مخبرية.

## Contents

- [Live access and quick start](#live-access-and-quick-start)
- [Recommended demonstration](#recommended-demonstration)
- [Reviewer guide](#reviewer-guide)
- [Autonomous agent](#autonomous-agent)
- [Scientific sources](#scientific-sources)
- [Sustainability and financial impact](#sustainability-and-financial-impact)
- [Architecture and security](#architecture-and-security)
- [Scientific limitations and data ethics](#scientific-limitations-and-data-ethics)
- [Testing and deployment status](#testing-and-deployment-status)
- [Developer reference](#developer-reference)

## Live access and quick start

| Portal | Access | Purpose |
| --- | --- | --- |
| [User Portal](https://aetheris-lab.pages.dev/) | Public | Submit and track assessments, explore chemicals and view approved reports |
| [Admin Portal](https://aetheris-admin.pages.dev/) | Authorized reviewer | Inspect agent activity, evidence, review decisions and sustainability |
| [Health endpoint](https://aetheris-lab.pages.dev/api/health) | Public | Basic service health |

### Submit an assessment

1. Open the User Portal in a modern browser. Choose English or Arabic using the language control.
2. Open **Chemical Analysis** (Analysis) from the navigation.
3. Enter Solution A and Solution B independently. Supply the chemical name, formula, CAS, concentration, unit, solvent, physical state, temperature and quantity as available. Use Unknown rather than inventing missing measurements.
4. Add relevant conditions and optional label images if available. Do not upload personal information. The demonstration below needs no physical samples.
5. Submit the assessment and retain its receipt and private tracking token.
6. Open **My Requests** to follow the saved request. Scheduled processing may take several minutes, particularly when external providers are busy.
7. Wait for the human review decision. An interrupted assessment is not an approved result.
8. Open the approved result using the original receipt or tracking credential. Inspect the scientific conclusion, evidence, limitations and available impact estimates; use the PDF download when available.

Keep tracking credentials private. Browser-local receipts may be lost if browser storage is cleared.

## Recommended demonstration

Start with this **synthetic sodium chloride material-balance case**. Enter it in the web form; no laboratory mixing is required.

| Field | Solution A | Solution B |
| --- | --- | --- |
| Chemical name | Sodium Chloride | Sodium Chloride |
| Formula | NaCl | NaCl |
| CAS | 7647-14-5 | 7647-14-5 |
| Concentration | 0.1 | 0.2 |
| Concentration unit | mol/L | mol/L |
| Quantity | 100 | 100 |
| Quantity unit | mL | mL |
| Solvent | Water | Water |
| Physical state | Liquid | Liquid |
| Temperature | 25 °C | 25 °C |
| pH | 7 (illustrative) | 7 (illustrative) |
| Purity | Unknown | Unknown |
| Classification | Inorganic, Salt | Inorganic, Salt |
| Conditions | Synthetic aqueous example; additive volumes assumed for theoretical calculation | Same |

Expected theoretical check: (0.1 × 0.100 + 0.2 × 0.100) / 0.200 = **0.15 mol/L**, assuming additive volumes and the supported model's conditions. Total solute amount is 0.03 mol. This is a calculation benchmark, not a laboratory measurement or authorization to mix.

Reference identity: [PubChem sodium chloride](https://pubchem.ncbi.nlm.nih.gov/compound/5234). A reviewer must inspect the actual evidence and assumptions before approving any conclusion. A limited or unavailable research run may instead require an insufficient-information result.

For an additional supported calculation fixture, see [methanol dilution](tests/fixtures/methanol-dilution.json). Use software inputs only.

## Reviewer guide

1. Open the Admin Portal and sign in with the credentials provided privately by the team.
2. Open the request queue and select the submitted assessment.
3. Inspect the agent status and activity: runtime plan, completed steps, source receipts, revisions and limitations where available.
4. Review the expected mixture outcome and expand the scientific sections to inspect individual identities, mixture hazards, calculations, references, waste and sustainability.
5. Inspect automatically populated bilingual report fields and selected references. Correct or supplement them when the evidence requires it.
6. Select a decision consistent with the available evidence. Limited drafts may require an insufficient-information conclusion; failed runs cannot be treated as completed scientific drafts.
7. Complete the applicable evidence, mixture, waste and final review confirmations only after performing the review. Resolve any validation messages.
8. Approve and publish, reject, or request additional information as appropriate.
9. Return to the User Portal and open the original receipt to retrieve the approved report.

The agent cannot approve or publish its own report. Human approval is a server-enforced boundary, not merely a UI step. See [review protocol](docs/admin-review.md).

## Autonomous agent

When enabled, the scheduled Worker accepts a submitted assessment goal and uses structured model planning to decompose it at runtime. It selects bounded scientific tools, validates their receipts, evaluates observations and may revise its plan. Deterministic calculations remain separate from language-model interpretation. Persistent checkpoints and bounded recovery protect against transient provider failures. The agent prepares a private draft and stops at the human-review gate.

```mermaid
flowchart TD
    A[User submits assessment] --> B[Scheduled agent claims request]
    B --> C[Runtime research plan]
    C --> D[Resolve identities and retrieve scientific evidence]
    D --> E[Evaluate evidence and supported calculations]
    E --> F{More research needed and budget available?}
    F -->|Yes| C
    F -->|No| G[Private bilingual draft and limitations]
    G --> H[Human review]
    H -->|Approve| I[Publish durable approved report]
    H -->|Reject or request information| J[Record reviewer decision]
    I --> K[User retrieves report with original token]
```

The observable external action is the durable assessment workflow and, following explicit human approval, publication of a token-retrievable report. The system records activity and decisions rather than presenting simulated tool calls as live evidence.

## Scientific sources

| Source | Role and boundary |
| --- | --- |
| [PubChem](https://pubchem.ncbi.nlm.nih.gov/) | Chemical identity, properties, hazards and attributed safety annotations |
| [CDC NIOSH](https://www.cdc.gov/niosh/npg/) | Direct occupational safety and incompatibility records when available |
| [NOAA CAMEO Chemicals](https://cameochemicals.noaa.gov/) | Attributed reactivity records and bounded direct retrieval with identity checks |
| [ILO/WHO ICSC](https://chemicalsafety.ilo.org/) | Attributed chemical safety cards and bounded direct retrieval |
| [NIST Chemistry WebBook](https://webbook.nist.gov/chemistry/) | Reference properties, including molecular weight where applicable |
| [Europe PMC](https://europepmc.org/) | Indexed literature and abstracts; live pair-abstract retrieval remains unverified |
| [Crossref](https://www.crossref.org/) | Bibliographic discovery and DOI leads, not proof of a reaction |

The research implementation distinguishes constituent evidence, explicit pair observations and bibliographic leads. Direct source access is distinct from annotations redistributed through PubChem. Source selection is bounded; not every assessment calls every source. Conflicting observations remain visible and require review. Full-source applicability to the submitted formulation and conditions must be checked by the reviewer.

## Sustainability and financial impact

The platform provides assessment impact estimates, **Personal Impact** for saved receipts, and the administrative **Sustainability** dashboard. It also includes a chemical library, laboratory workspace and science tools.

Financial estimates use normalized quantities and applicable reference prices or disposal rates. Material value is not automatically realized savings. Potential reuse or waste-prevention scenarios are distinguished from confirmed outcomes; partial coverage is shown when only one input can be priced. Reference estimates may be illustrative or unverified, and environmental factors require applicable units and boundaries. Missing factors or quantities are not silently replaced with invented values.

Confirmed cumulative impact requires an eligible, documented action and appropriate approval; an assessment or safety warning alone is not proof of savings. See [sustainability methodology and provenance](docs/sustainability.md).

## Architecture and security

```mermaid
flowchart LR
    U[Public React Pages] --> P[Public Pages gateway]
    R[Admin React Pages] --> Q[Authenticated admin gateway]
    P --> W[Cloudflare Worker API]
    Q --> W
    S[Scheduled trigger] --> W
    W --> A[Autonomous agent and model routing]
    A --> T[Scientific retrieval tools]
    A --> C[Deterministic calculation engine]
    W --> D[(D1 database)]
    W --> B[(Private R2 images)]
    W --> H[Human review and publication gate]
    H --> D
```

React, TypeScript, Vite, Material UI and Zod power the web applications and validation. Cloudflare Pages hosts the two frontends; a Worker handles intake, scheduled processing, review and tracking. D1 stores requests, checkpoints, evidence and review records. R2 stores private attached images. Model credentials and reviewer passwords are server-side secrets. The system uses authenticated reviewer sessions, CSRF protection, rate limiting, hashed tracking credentials and restricted publication.

## Scientific limitations and data ethics

- Supported deterministic chemistry includes aqueous methanol dilution and dilute aqueous sodium chloride material balance within validated assumptions.
- The platform is not a universal reaction simulator. It cannot guarantee reaction products, final pH, kinetics, temperature, gas quantities or compatibility for arbitrary formulations.
- Missing or conflicting evidence does not establish safety. Qualitative warnings and quantitative uncertainty are distinct.
- The demonstration inputs are team-created synthetic data. Scientific reference information comes from public sources with attribution. Reference pricing and environmental factors have their own provenance and limitations.
- Do not upload identifiable personal data, confidential records or credentials. Do not perform physical experiments based on an unapproved or approved software report alone.

Aetheris Lab is a decision-support system, not a substitute for qualified laboratory safety assessment or institutional procedures.

## Testing and deployment status

The research release passed [GitHub CI](https://github.com/4am7l/Aetheris-Lab/actions/runs/49743658106); the development qualification reported 437 tests across 22 files, including 18 admin navigation tests, lint, type checks and both builds. Local synthetic tests exercised report prefill, financial estimates, approval, publication and original-token retrieval. The research branch was merged into main in [PR #28](https://github.com/4am7l/Aetheris-Lab/pull/28).

The application targets Cloudflare Free and bounded model usage. Free-tier availability depends on actual quotas and provider availability; unlimited operation is not guaranteed. Live pair-abstract retrieval, full production approval-to-tracking qualification and resource measurements for the newly merged release remain unverified. A successful CI run or deployment trigger does not establish production scientific qualification.

## Developer reference

The browser workflow above is the recommended way to evaluate the project. Local development is optional.

| Path | Purpose |
| --- | --- |
| `src/` | Public frontend, forms, validation and impact views |
| `admin/` | Reviewer frontend and admin gateway |
| `functions/api/` | Public Pages gateway |
| `worker/index.ts` | Worker entry point |
| `worker/agent/` | Autonomous planning, tools and persistence |
| `worker/sources.ts`, `worker/research.ts` | Scientific retrieval and supplemental research |
| `worker/mixture.ts` | Evidence-grounded mixture assessment |
| `worker/impact/` | Financial and environmental calculations |
| `migrations/` | D1 schema and audit history |

Further documentation: [autonomous workflow](docs/autonomous-workflow.md), [scientific engine](docs/scientific-engine.md), [Cloudflare configuration](docs/cloudflare.md), [review protocol](docs/admin-review.md), [sustainability](docs/sustainability.md).

### Optional local setup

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
