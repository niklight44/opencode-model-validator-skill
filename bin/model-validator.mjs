#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

const DEFAULT_ENTITY_TAGS = new Set([
  'entity',
  'class',
  'aggregate',
  'aggregateroot',
  'aggregate-root',
  'domainentity',
  'domain-entity',
  'domainobject',
  'domain-object',
]);

const DEFAULT_PROPERTY_TAGS = new Set([
  'property',
  'field',
  'attribute',
  'relation',
  'relationship',
  'association',
  'reference',
  'collection',
  'navigationproperty',
  'navigation-property',
]);

const NAME_ATTRS = ['id', 'identifier', 'name', 'code', 'uid', 'key'];
const MAPPED_BY_ATTRS = ['mappedBy', 'mapped-by', 'mapped_by', 'inverse', 'inverseBy', 'inverse-by', 'inverse_by'];
const TARGET_ATTRS = ['target', 'targetEntity', 'target-entity', 'target_entity', 'refEntity', 'ref-entity', 'ref_entity'];

const PRIMITIVE_TYPES = new Set([
  'string', 'str', 'text', 'uuid', 'guid', 'number', 'integer', 'int', 'long', 'float', 'double',
  'decimal', 'boolean', 'bool', 'date', 'datetime', 'time', 'timestamp', 'json', 'object', 'any',
]);

function validateModelXml(xml, options = {}) {
  const syntaxValidation = XMLValidator.validate(xml, { allowBooleanAttributes: true });

  if (syntaxValidation !== true) {
    const err = syntaxValidation.err;
    const issue = {
      code: 'XML_SYNTAX_ERROR',
      severity: 'error',
      message: `XML syntax error: ${err.msg}`,
      path: err.line !== undefined && err.col !== undefined ? `line:${err.line}:col:${err.col}` : undefined,
      details: err,
    };

    return {
      valid: false,
      errors: [issue],
      warnings: [],
      stats: { entities: 0, properties: 0, mappedByRefs: 0 },
    };
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    trimValues: true,
    parseAttributeValue: false,
    parseTagValue: false,
    allowBooleanAttributes: true,
  });

  const parsed = parser.parse(xml);
  const index = buildModelIndex(parsed, options);

  validateMappedByRefs(index, options);

  if (options.validateTargets) {
    validateTargets(index);
  }

  const errors = index.issues.filter((issue) => issue.severity === 'error');
  const warnings = index.issues.filter((issue) => issue.severity === 'warning');

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats: {
      entities: index.entities.size,
      properties: index.properties.size,
      mappedByRefs: index.mappedByRefs.length,
    },
  };
}

function buildModelIndex(model, options = {}) {
  const entityTags = mergeTags(DEFAULT_ENTITY_TAGS, options.entityTags);
  const propertyTags = mergeTags(DEFAULT_PROPERTY_TAGS, options.propertyTags);

  const index = {
    entities: new Map(),
    properties: new Map(),
    propertiesByShortName: new Map(),
    mappedByRefs: [],
    issues: [],
  };

  visitNode({
    value: model,
    tagName: 'root',
    path: '$',
    currentEntity: undefined,
    index,
    entityTags,
    propertyTags,
  });

  return index;
}

function visitNode(params) {
  const { value, tagName, path, index, entityTags, propertyTags } = params;
  let currentEntity = params.currentEntity;

  if (Array.isArray(value)) {
    value.forEach((item, i) => visitNode({ ...params, value: item, path: `${path}[${i}]` }));
    return;
  }

  if (!isRecord(value)) return;

  const normalizedTag = normalizeName(tagName);
  const attrs = extractAttrs(value);

  if (entityTags.has(normalizedTag)) {
    const entityName = getFirstAttr(attrs, NAME_ATTRS);

    if (!entityName) {
      index.issues.push({
        code: 'ENTITY_NAME_MISSING',
        severity: 'error',
        message: `Entity tag '${tagName}' has no identifier attribute. Expected one of: ${NAME_ATTRS.join(', ')}`,
        path,
      });
    } else {
      const entityId = normalizeRef(entityName);
      currentEntity = entityId;

      if (index.entities.has(entityId)) {
        index.issues.push({
          code: 'DUPLICATE_ENTITY',
          severity: 'error',
          message: `Duplicate entity identifier '${entityId}'`,
          path,
          ref: entityId,
        });
      } else {
        index.entities.set(entityId, { id: entityId, name: entityName, tag: tagName, path });
      }
    }
  }

  const isPropertyTag = propertyTags.has(normalizedTag);
  let currentProperty = undefined;

  if (isPropertyTag && currentEntity) {
    const propertyName = getFirstAttr(attrs, NAME_ATTRS);

    if (!propertyName) {
      index.issues.push({
        code: 'PROPERTY_NAME_MISSING',
        severity: 'warning',
        message: `Property-like tag '${tagName}' has no identifier attribute. Expected one of: ${NAME_ATTRS.join(', ')}`,
        path,
        ownerEntity: currentEntity,
      });
    } else {
      const propertyId = toFullPropertyId(currentEntity, propertyName);
      currentProperty = propertyId;

      if (index.properties.has(propertyId)) {
        index.issues.push({
          code: 'DUPLICATE_PROPERTY',
          severity: 'error',
          message: `Duplicate property identifier '${propertyId}'`,
          path,
          ref: propertyId,
          ownerEntity: currentEntity,
          ownerProperty: propertyId,
        });
      } else {
        const property = {
          id: propertyId,
          name: propertyName.includes('.') ? propertyName.split('.').pop() || propertyName : propertyName,
          entityId: currentEntity,
          tag: tagName,
          path,
          attrs,
        };
        index.properties.set(propertyId, property);
        addShortNameIndex(index, property);
      }
    }
  }

  collectMappedByRefs({ attrs, path, currentEntity, currentProperty, index });

  for (const [childTagName, childValue] of Object.entries(value)) {
    if (isAttributeKey(childTagName) || childTagName === '#text') continue;

    visitNode({
      value: childValue,
      tagName: childTagName,
      path: `${path}.${childTagName}`,
      currentEntity,
      index,
      entityTags,
      propertyTags,
    });
  }
}

function collectMappedByRefs({ attrs, path, currentEntity, currentProperty, index }) {
  for (const attrName of MAPPED_BY_ATTRS) {
    const raw = getAttr(attrs, attrName);
    if (!raw) continue;

    splitRefs(raw).forEach((ref) => {
      index.mappedByRefs.push({
        value: ref,
        ownerEntity: currentEntity,
        ownerProperty: currentProperty,
        ownerPath: path,
      });
    });
  }
}

function validateMappedByRefs(index, options) {
  for (const mappedByRef of index.mappedByRefs) {
    const ref = normalizeRef(mappedByRef.value);
    const resolved = resolvePropertyRef(index, ref, mappedByRef, options);

    if (!resolved) {
      index.issues.push({
        code: 'MAPPED_BY_NOT_FOUND',
        severity: 'error',
        message: `Не найдено свойство с идентификатором '${mappedByRef.value}' в 'mappedBy'`,
        path: mappedByRef.ownerPath,
        ref: mappedByRef.value,
        ownerEntity: mappedByRef.ownerEntity,
        ownerProperty: mappedByRef.ownerProperty,
      });
    }
  }
}

function validateTargets(index) {
  for (const property of index.properties.values()) {
    for (const attrName of TARGET_ATTRS) {
      const rawTarget = getAttr(property.attrs, attrName);
      if (!rawTarget) continue;

      const target = normalizeRef(rawTarget);
      if (!target || PRIMITIVE_TYPES.has(target.toLowerCase())) continue;

      if (!index.entities.has(target)) {
        index.issues.push({
          code: 'TARGET_ENTITY_NOT_FOUND',
          severity: 'error',
          message: `Не найдена сущность '${rawTarget}', указанная в '${attrName}'`,
          path: property.path,
          ref: rawTarget,
          ownerEntity: property.entityId,
          ownerProperty: property.id,
        });
      }
    }
  }
}

function resolvePropertyRef(index, ref, mappedByRef, options) {
  if (index.properties.has(ref)) {
    return index.properties.get(ref);
  }

  if (ref.includes('.')) {
    return undefined;
  }

  if (mappedByRef.ownerEntity) {
    const sameEntityRef = `${mappedByRef.ownerEntity}.${ref}`;
    const sameEntityProperty = index.properties.get(sameEntityRef);
    if (sameEntityProperty) return sameEntityProperty;
  }

  if (options.allowUniqueShortMappedBy) {
    const candidates = index.propertiesByShortName.get(ref) || [];
    if (candidates.length === 1) return candidates[0];

    if (candidates.length > 1) {
      index.issues.push({
        code: 'MAPPED_BY_AMBIGUOUS',
        severity: 'error',
        message: `mappedBy='${ref}' неоднозначен. Найдено несколько свойств: ${candidates.map((p) => p.id).join(', ')}`,
        path: mappedByRef.ownerPath,
        ref,
        ownerEntity: mappedByRef.ownerEntity,
        ownerProperty: mappedByRef.ownerProperty,
      });
    }
  }

  return undefined;
}

function addShortNameIndex(index, property) {
  const shortName = normalizeRef(property.name);
  const current = index.propertiesByShortName.get(shortName) || [];
  current.push(property);
  index.propertiesByShortName.set(shortName, current);
}

function mergeTags(defaultTags, customTags) {
  const result = new Set(defaultTags);
  for (const tag of customTags || []) {
    result.add(normalizeName(tag));
  }
  return result;
}

function extractAttrs(value) {
  const attrs = {};

  for (const [key, rawValue] of Object.entries(value)) {
    if (!isAttributeKey(key)) continue;
    attrs[key.slice(2)] = String(rawValue);
  }

  return attrs;
}

function getFirstAttr(attrs, names) {
  for (const name of names) {
    const value = getAttr(attrs, name);
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

function getAttr(attrs, name) {
  const normalizedName = normalizeName(name);
  const entry = Object.entries(attrs).find(([key]) => normalizeName(key) === normalizedName);
  return entry?.[1]?.trim();
}

function splitRefs(raw) {
  return raw.split(/[;,]/).map((item) => item.trim()).filter(Boolean);
}

function toFullPropertyId(currentEntity, propertyName) {
  const normalized = normalizeRef(propertyName);
  return normalized.includes('.') ? normalized : `${currentEntity}.${normalized}`;
}

function normalizeRef(value) {
  return value.trim().replace(/^#/, '');
}

function normalizeName(value) {
  const withoutNs = value.includes(':') ? value.split(':').pop() || value : value;
  return withoutNs.trim().toLowerCase();
}

function isAttributeKey(key) {
  return key.startsWith('@_');
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCsvArg(args, prefix) {
  const raw = args.find((arg) => arg.startsWith(prefix));
  if (!raw) return undefined;
  return raw.slice(prefix.length).split(',').map((item) => item.trim()).filter(Boolean);
}

function printHelp() {
  console.log(`Usage:
  node bin/model-validator.mjs <model.xml> [options]

Options:
  --json                         Print machine-readable JSON
  --allow-unique-short-mapped-by  Resolve mappedBy="field" globally if unique
  --strict-targets               Validate relation target entity attributes
  --entity-tags=A,B,C             Add custom entity XML tag names
  --property-tags=A,B,C           Add custom property/relation XML tag names
  -h, --help                      Show help

Examples:
  node bin/model-validator.mjs model.xml
  node bin/model-validator.mjs model.xml --json
  node bin/model-validator.mjs model.xml --entity-tags=Entity,DomainEntity --property-tags=Property,Relation --json
`);
}

function printHumanResult(result) {
  console.log(`Entities: ${result.stats.entities}`);
  console.log(`Properties: ${result.stats.properties}`);
  console.log(`mappedBy refs: ${result.stats.mappedByRefs}`);

  if (result.valid) {
    console.log('\nModel XML semantic validation passed');
    return;
  }

  if (result.errors.length) {
    console.log('\nErrors:');
    for (const issue of result.errors) {
      console.log(`- [${issue.code}] ${issue.message}`);
      if (issue.path) console.log(`  path: ${issue.path}`);
      if (issue.ownerProperty) console.log(`  ownerProperty: ${issue.ownerProperty}`);
    }
  }

  if (result.warnings.length) {
    console.log('\nWarnings:');
    for (const issue of result.warnings) {
      console.log(`- [${issue.code}] ${issue.message}`);
      if (issue.path) console.log(`  path: ${issue.path}`);
    }
  }
}

function main() {
  const args = process.argv.slice(2);

  if (args.includes('-h') || args.includes('--help') || args.length === 0) {
    printHelp();
    process.exit(args.length === 0 ? 1 : 0);
  }

  const fileArg = args.find((arg) => !arg.startsWith('-'));
  if (!fileArg) {
    printHelp();
    process.exit(1);
  }

  const json = args.includes('--json');
  const allowUniqueShortMappedBy = args.includes('--allow-unique-short-mapped-by');
  const validateTargets = args.includes('--strict-targets');
  const entityTags = readCsvArg(args, '--entity-tags=');
  const propertyTags = readCsvArg(args, '--property-tags=');

  const filePath = resolve(process.cwd(), fileArg);
  const xml = readFileSync(filePath, 'utf-8');

  const result = validateModelXml(xml, {
    allowUniqueShortMappedBy,
    validateTargets,
    entityTags,
    propertyTags,
  });

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHumanResult(result);
  }

  process.exit(result.valid ? 0 : 2);
}

main();
