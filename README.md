# model-validator OpenCode skill

Self-contained OpenCode skill for validating DDD Model XML files.

## Install into project

From your repo root:

```bash
mkdir -p .opencode/skills
cp -r model-validator .opencode/skills/model-validator
cd .opencode/skills/model-validator
npm install
```

OpenCode discovers project skills at:

```text
.opencode/skills/<name>/SKILL.md
```

## Test

```bash
npm run test:invalid
npm run test:valid
```

## Validate a model from repo root

```bash
node .opencode/skills/model-validator/bin/model-validator.mjs path/to/model.xml --json
```

## Typical pipeline

```text
model-generator -> model-validator -> ac-generator -> graphql-generator
```

Do not run downstream generators while `valid` is `false`.
