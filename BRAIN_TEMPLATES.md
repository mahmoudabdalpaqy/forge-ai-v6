# BRAIN_TEMPLATES.md

## 1. Built-in Starter Templates (`STARTER_TEMPLATES`)
Starter templates accelerate creation while maintaining least-privilege defaults and open taxonomy support (`brain/brain-factory.js`):

| Template ID | Brain Type | Default Capabilities | Default Requested Permissions |
| :--- | :--- | :--- | :--- |
| `template.language` | `language` | `code.analyze`, `code.review`, `code.generate`, `code.explain` | `project.read`, `file.read`, `model.invoke`, `memory.read`, `memory.write` |
| `template.domain` | `domain` | `architecture.design`, `code.review`, `documentation.write` | `project.read`, `file.read`, `model.invoke`, `memory.read`, `memory.write` |
| `template.engineering` | `engineering` | `code.analyze`, `code.review`, `code.generate`, `code.refactor` | Above + `file.write`, `file.create` (scoped `['src/**', 'public/**']`) |
| `template.security` | `domain` | `security.audit`, `code.review`, `code.analyze` | Read-only (`project.read`, `file.read`, `model.invoke`, `memory.*`) |
| `template.testing` | `domain` | `code.test`, `code.review`, `code.analyze` | Read + `file.create` (scoped `['tests/**', 'src/**']`, requires `test-runner`) |
| `template.general` | `custom` | `code.review`, `code.explain`, `architecture.design` | Read-only + `model.invoke`, `memory.*` |

## 2. Custom User Templates & Persistence
- `saveTemplate(templateSpec)` validates keys via `scanForbiddenKeys()`, strips any `autoGrant` / host-disallowed permissions, saves non-built-in templates under `forge.brain.factory.templates` via `Forge.storage`, and emits `brain:template-saved`.
- Built-in templates cannot be deleted or overwritten by default (`saveTemplate` preserves `builtIn` invariants; `deleteTemplate` requires explicit user confirmation for custom templates only).
- Clicking **Use Template** in `#t-factory` -> **Templates & Taxonomy** pre-selects the template in the **Create Brain** workflow so users can combine templates with natural-language descriptions or manual overrides.
