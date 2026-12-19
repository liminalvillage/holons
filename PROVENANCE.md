# Provenance record

Projects that have studied or built on Holons, recorded by the people — and
the AI systems — that did the work. Adding a row is requested, not required;
see [`AI-PROVENANCE.md`](./AI-PROVENANCE.md), part 3, for the steps.

Relation is one of `studied` (ideas only, no code taken), `adapted` or
`copied`. Leave "AI system" empty if none was used.

| Project | Repository | Relation | Parts of Holons | AI system | Date |
| --- | --- | --- | --- | --- | --- |
| KronOS and KairOS (Rigenerativa SRL) | rigenerativa/kronOS (private) | copied, adapted | `holosphere` and `@holons/core`, packed unmodified (`vendor/holons`); `@holons/ai-ui` copied (`packages/ai-ui`); shims adapted from core (`packages/shared/src/compat`); KronOS is under the Holons commercial licence | Claude (Anthropic) | 2026-12-19 |
