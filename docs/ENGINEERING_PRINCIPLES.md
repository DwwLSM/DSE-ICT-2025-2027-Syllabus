# Personal Software Engineering Principles

This document codifies the five-layer engineering philosophy governing the **HKDSE ICT (2025–2027) Learning & SQL Platform** (`remake/v2`). It serves as an architectural compass for module boundaries, trade-offs, and review criteria—never as rigid dogma.

---

## Layer 1 — Philosophy

1. **Humans write intent and guarantees; compilers optimize mechanics.**
   Express domain truths, state transitions, and invariants explicitly through types and narrow contracts. Delegate mechanical verification to strict TypeScript, JSON Schema, and automated contract tests.
2. **Elegance & Emotion.**
   Rationality sets the floor (correctness, isolation, security); craft and empathy for learners raise the ceiling. A calm, legible interface respects a student's cognitive load during exam preparation.
3. **Heisenberg Uncertainty & Openness.**
   Observing and measuring a system changes how we understand its boundaries. Leave seams open for future curriculum revisions, bilingual question banks, and alternative storage or content adapters without speculative over-engineering.
4. **Overarching Meta-Rule: No hard constraints.**
   Every principle below is a default bias, not an unbreakable law. When local reality contradicts a rule, document the trade-off and choose the clearer, safer engineering path.

---

## Layer 2 — Five Core Principles

1. **Complexity Sinking**
   Push irreducible complexity (WASM SQLite sandboxing, timeout termination, atomic tarball swaps, cryptographic cookie signing, WAL transactions) down into small, deeply tested modules behind narrow interfaces so callers stay boring and linear.
2. **Intent & Guarantees Over Mechanics**
   APIs should speak in domain terms (`ContentSource.load()`, `SqlSandboxRunner.grade()`, `AppStore.recordAttempt()`) and guarantee post-conditions (atomic swap, untouched `app.db`, bounded execution time) rather than leaking transport or SQLite mechanics.
3. **Structural Elevation**
   Eliminate entire classes of bugs structurally rather than patching symptoms. Examples in this codebase:
   - Running untrusted student SQL in an ephemeral WASM `:memory:` database inside `worker_threads` makes host filesystem or `app.db` access structurally impossible.
   - Staging and validating downloaded GitHub content before an atomic directory swap prevents partial or malformed question banks from ever taking down live classes.
4. **Zero-Cost Aesthetics**
   Readable naming, consistent formatting, clear visual hierarchy, and crisp error messages cost almost nothing at runtime yet compound dramatically in maintainability and learner trust.
5. **Minimalism & Transparency**
   Single-process Node.js + SQLite deployment with zero external database servers, zero hidden background daemons, and explicit diagnostic payloads whenever content sync or query execution fails.

---

## Layer 3 — Five Risks (Failure Modes to Watch)

1. **Over-abstraction hurting readability** — Adding layers of indirection or factories where a single cohesive module is clearer.
2. **Over-sinking creating opaque black boxes** — Hiding important failure modes (auth errors, schema mismatches, timeout causes) instead of surfacing actionable diagnostics.
3. **Premature perfection** — Building generic plugin frameworks or speculative features before real school usage validates the need.
4. **Intuition drifting from engineering reality** — Assuming how runtimes behave (e.g., assuming C-level synchronous SQLite calls yield to `worker.terminate()`) instead of empirically verifying.
5. **Contract–implementation drift** — Letting `question.schema.json`, `syllabus.yaml`, `validate.py`, backend TypeScript types, and frontend components diverge over time.

---

## Layer 4 — Defenses & Circuit Breakers

1. **Rule of Three retired**
   Extract a shared contract immediately when two layers must agree on truth (e.g., `shared/types.ts` and `schemas/question.schema.json`), but avoid premature helpers for merely incidental duplication.
2. **Inner Core / Outer Shell separation**
   - *Inner Core*: Pure domain logic (`shared/types.ts`, `server/sandbox/comparator.ts`, `server/grading/graders.ts`, `server/content/validator.ts`). Deterministic, side-effect-free, fast to unit test.
   - *Outer Shell*: I/O adapters (`server/db/appStore.ts`, `server/content/githubSource.ts`, `server/routes/*`, `client/*`). Translates HTTP, SQLite, and filesystem realities into core types.
3. **Core Isolation & Escape Hatch**
   The core engine always reads content from a validated local directory via `ContentSource`. `CONTENT_SOURCE=local` acts as a zero-network escape hatch for offline classrooms, demos, and CI.
4. **Hot/Cold Path Separation & Error-Readability Circuit Breaker**
   Keep the hot learning path (serving validated questions from memory, grading queries in isolated workers) free of external network calls; isolate GitHub sync on the explicit cold path. If an error message cannot be understood by a teacher or student in five seconds, rewrite it.
5. **Time-Boxing Brute-Force Attempts (`π` and `π(t)`)**
   Treat `π` as a non-dogmatic exploration margin and `π(t)` as a diminishing-returns signal: when a brute-force fix stalls past its time-box, step back and change the structural approach (for example, switching sandbox execution to WASM inside `worker_threads` rather than fighting native thread interruption).

---

## Layer 5 — Invariant Documentation & Enforcement

Every core module carries a concise **four-item header contract**:

1. **State Invariants** — What must always hold before and after every operation.
2. **Ownership & Boundaries** — Which data/resources this module exclusively owns and what it must never touch.
3. **Concurrency & Performance** — Threading, locking, timeout, and resource-bound guarantees.
4. **Non-Goals / Anti-Patterns** — Responsibilities explicitly excluded to prevent scope creep.

Enforcement follows a strict hierarchy:

1. **Compile-Time Locks** *(preferred)* — TypeScript `strict: true`, discriminated unions for the four question types, shared DTOs.
2. **Runtime Locks** — JSON Schema / structural validation at content-load boundaries, `PRAGMA foreign_keys = ON`, SQLite `CHECK` constraints, worker execution timeouts, and automated contract tests.
3. **Comment Locks** — Four-item module header contracts explaining *why* invariants exist where types alone cannot express them.
