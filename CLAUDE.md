# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev          # Start Express + Vite dev server (tsx server.ts) on http://localhost:3000
npm run build        # Production build: Vite client bundle + esbuild server bundle (outputs to dist/)
npm run build:server # Bundle server.ts into dist/server.js via esbuild
npm run start        # Run built production server (node dist/server.js)
npm run preview      # Preview the Vite production build
npm run lint         # Type-check with TypeScript (tsc --noEmit)
npm test             # Run unit tests via Node's built-in test runner (tsx --test tests/*.test.ts)
npm run clean        # Remove dist/
```

## Architecture

This is a single-page React 19 app ("AI Skill Creator") that turns a natural-language use case into a complete, portable [Agent Skill](https://agentskills.io) bundle (`<skillName>/SKILL.md` plus optional `scripts/`, `references/`, and `assets/`), along with trigger tests and a compliance evaluation checklist, backed by Vertex AI and Firebase.

**Server & runtime split (`server.ts`, `server/gemini.ts`):**
- `server.ts` validates requests with Zod (`model` allowlisted to `ALLOWED_MODELS = ["gemini-helium"]`, `message`, `history`) and exposes `POST /api/generate`.
- `server/gemini.ts` calls Gemini via `@google/genai` configured for Vertex AI (`vertexai: true`) using Application Default Credentials (`GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION` defaulting to `"global"`). No Gemini API key is used or exposed to the client.
- Every model turn uses a strict JSON `responseSchema` returning `skillName`, `folderStructure`, `skillMdContent`, `optionalArtifacts`, `samplePromptText`, `triggerTests`, `evalChecklist`, and `messageToUser`.
- In development (`NODE_ENV !== "production"`), Express mounts Vite in `middlewareMode: true`. In production, `npm run build` bundles the client with Vite and `server.ts` with `esbuild` into `dist/server.js`, serving static files from `dist/`.

**Thin client (`src/services/geminiService.ts`, `src/App.tsx`):**
- `src/services/geminiService.ts` only posts to `/api/generate` — no Gemini SDK or credentials live on the client.
- `src/App.tsx` owns conversation state, `currentArtifacts`, Firebase Auth/Firestore sync, and chat `historyRef` (reset on model change, logout, or reset).

**Validation (`src/lib/validator.ts`, `tests/validator.test.ts`):**
- After each generation, `validateSkillMd(skillMdContent, skillName, optionalArtifacts)` re-parses the YAML frontmatter and checks portable `agentskills.io` rules, description quality, body length/token budgets, link integrity to `optionalArtifacts`, reference TOCs, and security hygiene (unscoped `Bash`, hardcoded secrets, runtime-specific syntax).
- Warnings are attached to the chat message in `ChatPanel` so the user can refine conversationally.

**Export & Evals (`src/lib/exportUtils.ts`, `src/components/ArtifactsPanel.tsx`):**
- `ArtifactsPanel` displays Structure (plus copyable install commands and scope precedence), `SKILL.md` (with line/token stats), Optional Artifacts, Evals (trigger test table + compliance checklist), and Python Test.
- `Download Skill ZIP` exports a clean portable bundle containing ONLY `<skillName>/SKILL.md` and `<skillName>/{scripts,references,assets}/...` (sanitized against zip-slip) so it can be uploaded directly to Claude App or unzipped into `.claude/skills/` or `.gemini/skills/`.
- `test_<skill>.py` is downloaded separately from the Python Test tab and runs both Layer 1 trigger tests and a with-vs-without compliance comparison (with optional `--judge` grading).

**Persistence (`src/firebase.ts`, `firestore.rules`, `firebase-blueprint.json`):**
- Firebase config is loaded from `firebase-applet-config.json` (checked in).
- Skills are stored in the `skills` Firestore collection keyed by `uid`. Structured arrays (`folderStructure`, `optionalArtifacts`, `triggerTests`, `evalChecklist`) are stored as JSON strings.
- `firestore.rules` enforces per-user ownership, field allowlisting (`hasOnlyAllowedFields`), size caps, and immutability of `uid`/`createdAt`. When adding fields to `SkillArtifacts`, update `isValidSkill()` in `firestore.rules` and `firebase-blueprint.json` in lockstep (keeping new fields optional for backward compatibility with existing saved skills).

## Key constraints baked into the Gemini system prompt (`server/gemini.ts`)

Preserve these portable Agent Skill authoring rules (also enforced by `src/lib/validator.ts`):
- Skill folder name and frontmatter `name` must be identical kebab-case and ≤ 64 characters; avoid built-in collisions like `code-review`.
- Main file must be exact uppercase `<skillName>/SKILL.md`.
- Frontmatter must use only the 6 portable `agentskills.io` fields (`name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`) and quote YAML values containing colons.
- `description` must be under 1024 characters, free of `<`/`>`, written in third person, and state what the skill does, when to trigger it, casual user phrases, and negative boundaries.
- `SKILL.md` body should stay under 500 lines / ~5,000 tokens, link every `scripts/`/`references/`/`assets/` file directly from `SKILL.md`, include explicit stop conditions and verification steps, and avoid unscoped `Bash` or secrets.
