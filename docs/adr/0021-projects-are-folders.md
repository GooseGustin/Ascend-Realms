# Projects are folders containing an `index.md`

## Status

Accepted by Session 2. This ADR supersedes the earlier “project is a note tagged `#project`” model.

## Decision

A project is a direct child folder of `<Realm>/Projects/`. The folder name is the project name, and `<Realm>/Projects/<Project Name>/index.md` is the project's main note.

```text
<Realm>/Projects/<Project Name>/
├── index.md
└── <free-form supporting files>
```

The folder path is authoritative. `index.md` has no special meaning below the project root: a nested folder is a normal subfolder even if it contains its own `index.md`. `project: true` is a portability marker, not the lookup rule.

The `#project` tag remains useful for manually tagging project-related notes, but the Projects widget does not discover projects through it.

## Creation flow

A **+ Project** action in the left sidebar opens an overlay for project name and Realm. The Realm defaults to the current Realm. If the target folder does not exist, the Service creates it and writes the project template. If it already exists, the user is offered the existing project instead of receiving an overwrite prompt.

The Stage 1 template is:

```markdown
---
project: true
realm: <Realm>
created: YYYY-MM-DD
deadline:
status: active
---

# <Project Name>

## Description

## Deadline

## Tasks

- [ ] 

## Notes
```

`## Tasks` is a convention for readers and the Projects widget; it is not a parser requirement. `status:` is deliberately inert at Stage 1. Status, progress bars and project analytics belong to Stage 5.

## Tasks and projects

A task's project is the direct project folder containing the note that holds the task line. The Projects widget counts open tasks across the entire project folder, not just the `index.md` note. Supporting notes under the same project folder therefore contribute to the same project totals.

## Considered options

**A project note tagged `#project`** was rejected because it keeps research, mockups and meeting material inside one note and makes the widget depend on tag hygiene. **A dedicated `projects` database table** was rejected because the path already encodes the project and would create a second source of truth. **Nested projects** were rejected explicitly because accidental nested `index.md` files would otherwise become projects.

## Consequences

- Realm bootstrap creates an empty `Projects/` folder.
- Project enumeration is a direct-child folder walk, not a tag query.
- Project creation is a vault write through the same atomic-write path as hand-edited notes.
- Task project attribution is derived from `note_path` at query time.
- Existing `#project` tags continue to work as a portability aid but do not control the widget.
- The project template's status field is reserved for a future Stage 5 implementation.
