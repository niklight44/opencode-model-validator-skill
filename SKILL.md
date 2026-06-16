---
name: model-validator
description: Validate DDD Model XML files before passing model-generator output to access-control, GraphQL, BPMN, or other generators. Checks XML syntax and semantic references such as mappedBy="Access.category".
license: MIT
compatibility: opencode
metadata:
  stack: nodejs
  domain: ddd-model-xml
---

# Model Validator Skill

Use this skill whenever a DDD Model XML file is created, changed, or consumed by another generator.

## What this skill does

This skill validates Model XML in two layers:

1. XML syntax validation.
2. Semantic DDD validation:
   - duplicate entity identifiers;
   - duplicate property identifiers;
   - broken `mappedBy` references;
   - optional broken target entity references with `--strict-targets`.

The most important check is:

```text
mappedBy="Access.category" must point to an existing property/relation with id Access.category.
```

If the property does not exist, the validator returns:

```json
{
  "code": "MAPPED_BY_NOT_FOUND",
  "message": "Не найдено свойство с идентификатором 'Access.category' в 'mappedBy'",
  "ref": "Access.category"
}
```

## When to use

Use this skill after:

- `model-generator` creates a Model XML file;
- a user asks to validate a Model XML file;
- an agent changes relations, fields, entities, aggregates, or inverse relations;
- before running `ac-generator`, `graphql-generator`, `bpmn-generator`, or another downstream generator that depends on the model.

## Required workflow

1. Locate the Model XML file.
2. Locate this skill folder.
3. Ensure dependencies are installed in this skill folder.
4. Run the validator with `--json`.
5. If `valid === false`, fix the Model XML.
6. Run the validator again.
7. Continue to downstream generators only when validation passes.

## Setup command

From the skill directory:

```bash
npm install
```

The skill directory is usually one of:

```text
.opencode/skills/model-validator
~/.config/opencode/skills/model-validator
.claude/skills/model-validator
.agents/skills/model-validator
```

## Validation command

From the repository root, if this skill is project-local:

```bash
node .opencode/skills/model-validator/bin/model-validator.mjs path/to/model.xml --json
```

If the skill is stored somewhere else, first locate the script:

```bash
find . -path '*/model-validator/bin/model-validator.mjs' -print
```

Then run:

```bash
node path/to/model-validator/bin/model-validator.mjs path/to/model.xml --json
```

## Useful flags

```bash
--json
```

Print machine-readable JSON. Always use this flag when another agent needs to consume the result.

```bash
--strict-targets
```

Also validate attributes like `targetEntity`, `target`, `refEntity` when they look like entity references.

```bash
--allow-unique-short-mapped-by
```

Allow `mappedBy="category"` to resolve globally if exactly one property named `category` exists.

```bash
--entity-tags=Entity,DomainEntity,AggregateRoot
--property-tags=Property,Field,Relation,Association
```

Add custom XML tag names for the current project.

## Output contract

The validator returns JSON with this shape:

```json
{
  "valid": false,
  "errors": [
    {
      "code": "MAPPED_BY_NOT_FOUND",
      "severity": "error",
      "message": "Не найдено свойство с идентификатором 'Access.category' в 'mappedBy'",
      "path": "$.Model.Entities.Entity[1].Relations.Relation",
      "ref": "Access.category",
      "ownerEntity": "Category",
      "ownerProperty": "Category.accesses"
    }
  ],
  "warnings": [],
  "stats": {
    "entities": 2,
    "properties": 2,
    "mappedByRefs": 1
  }
}
```

## Error handling rules

### MAPPED_BY_NOT_FOUND

Meaning: `mappedBy` references a missing property.

Example broken model:

```xml
<Entity name="Access">
  <Property name="id" type="uuid" />
</Entity>

<Entity name="Category">
  <Relation name="accesses" targetEntity="Access" mappedBy="Access.category" />
</Entity>
```

Possible fix:

```xml
<Entity name="Access">
  <Property name="id" type="uuid" />
  <Relation name="category" targetEntity="Category" />
</Entity>

<Entity name="Category">
  <Relation name="accesses" targetEntity="Access" mappedBy="Access.category" />
</Entity>
```

After fixing, rerun the validator.

### DUPLICATE_ENTITY

Meaning: two entities have the same identifier.

Fix by renaming or merging entities.

### DUPLICATE_PROPERTY

Meaning: two properties inside the same entity resolve to the same full id.

Fix by renaming or removing the duplicate property.

### TARGET_ENTITY_NOT_FOUND

Meaning: a relation points to an entity that does not exist.

This check runs only with `--strict-targets`.

## Recommended pipeline

```text
model-generator
  -> model-validator
  -> ac-generator
  -> graphql-generator
  -> bpmn-generator
```

Do not run downstream generators when `model-validator` returns errors.
