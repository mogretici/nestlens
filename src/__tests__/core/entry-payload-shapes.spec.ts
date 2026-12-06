/**
 * Every payload key an entry type declares is classified, and nothing else is.
 *
 * The collector compares masking terms only with keys the application chose,
 * and it knows which keys NestLens chose from `ENTRY_PAYLOAD_SHAPES`. A field
 * added to an entry type and left out of it would be masked by name again —
 * the defect that stored `statusCode` as `***REDACTED***` under a `code` term —
 * and one left in after the type dropped it would describe nothing.
 *
 * The shapes' own type already refuses both at compile time. This reads the
 * entry types through the checker as well, so the suite fails even if that
 * annotation is ever loosened, and so the nested shapes (an exception's
 * `request`, a GraphQL error) are held to the types they describe.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import * as ts from 'typescript';
import {
  ENTRY_PAYLOAD_SHAPES,
  FieldRule,
  PayloadShape,
  headerOriginOf,
} from '../../core/entry-payload-shapes';
import { ENTRY_TYPES } from '../../types';

const ENTRY_TYPES_FILE = path.join(__dirname, '..', '..', 'types', 'entry.types.ts');

const program = ts.createProgram([ENTRY_TYPES_FILE], {
  target: ts.ScriptTarget.ES2021,
  module: ts.ModuleKind.CommonJS,
  strict: true,
  skipLibCheck: true,
  noEmit: true,
});
const checker = program.getTypeChecker();

/** The `Entry` union's members, by their `type` literal, as the checker resolves them. */
const payloadTypes = (): Map<string, ts.Type> => {
  const file = program.getSourceFile(ENTRY_TYPES_FILE);
  if (!file) throw new Error(`Could not load ${ENTRY_TYPES_FILE}`);

  let entry: ts.Type | undefined;
  ts.forEachChild(file, (node) => {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === 'Entry') {
      entry = checker.getTypeAtLocation(node.name);
    }
  });
  if (!entry?.isUnion()) throw new Error('Entry is no longer a union of entry interfaces');

  const byType = new Map<string, ts.Type>();
  for (const member of entry.types) {
    const typeSymbol = member.getProperty('type');
    const payloadSymbol = member.getProperty('payload');
    if (!typeSymbol || !payloadSymbol) throw new Error('An entry lost `type` or `payload`');

    const literal = checker.getTypeOfSymbol(typeSymbol);
    if (!literal.isStringLiteral()) throw new Error('An entry `type` is not a string literal');
    byType.set(literal.value, checker.getTypeOfSymbol(payloadSymbol));
  }

  return byType;
};

/** The object a property holds, with `undefined` and an array wrapper taken off. */
const objectOf = (type: ts.Type): ts.Type => {
  const defined = checker.getNonNullableType(type);
  return checker.isArrayType(defined)
    ? (checker.getTypeArguments(defined as ts.TypeReference)[0] ?? defined)
    : defined;
};

/** Where `shape` and `type` disagree, as `path: what is wrong`. */
const disagreements = (type: ts.Type, shape: PayloadShape, at: string): string[] => {
  const declared = checker.getPropertiesOfType(type).map((property) => property.name);
  const classified = Object.keys(shape);

  const problems = [
    ...declared
      .filter((name) => !classified.includes(name))
      .map((name) => `${at}.${name}: declared, not classified`),
    ...classified
      .filter((name) => !declared.includes(name))
      .map((name) => `${at}.${name}: classified, not declared`),
  ];

  for (const property of checker.getPropertiesOfType(type)) {
    const rule: FieldRule | undefined = shape[property.name];
    if (rule === undefined || typeof rule === 'string') continue;
    problems.push(
      ...disagreements(objectOf(checker.getTypeOfSymbol(property)), rule, `${at}.${property.name}`),
    );
  }

  return problems;
};

describe('ENTRY_PAYLOAD_SHAPES', () => {
  const declared = payloadTypes();

  it('has a shape for every entry type, read from the types themselves', () => {
    expect([...declared.keys()].sort()).toEqual([...ENTRY_TYPES].sort());
    expect(Object.keys(ENTRY_PAYLOAD_SHAPES).sort()).toEqual([...ENTRY_TYPES].sort());
  });

  it.each([...ENTRY_TYPES])('classifies exactly the keys a %s payload declares', (type) => {
    const payload = declared.get(type);
    if (!payload) throw new Error(`No payload type for ${type}`);

    // A shape that read no properties would agree with an empty one.
    expect(checker.getPropertiesOfType(payload).length).toBeGreaterThan(0);
    expect(disagreements(payload, ENTRY_PAYLOAD_SHAPES[type], type)).toEqual([]);
  });

  it('writes every header rule so the masker can read its header', () => {
    // `HeaderCopy` is a template type, and `${string}` takes a space: a rule
    // written `content from user agent header` compiles, is not read as a
    // header copy, and leaves the field masked by its name alone.
    const BASE = new Set(['owned', 'content', 'user', 'headers']);
    const unreadable = (shape: PayloadShape, at: string): string[] =>
      Object.entries(shape).flatMap(([key, rule]) =>
        typeof rule === 'object'
          ? unreadable(rule, `${at}.${key}`)
          : BASE.has(rule) || headerOriginOf(rule)
            ? []
            : [`${at}.${key}: ${rule}`],
      );
    const copies = Object.values(ENTRY_PAYLOAD_SHAPES).flatMap((shape: PayloadShape) =>
      Object.values(shape).filter((rule) => headerOriginOf(rule) !== undefined),
    );

    expect(copies.length).toBeGreaterThan(0);
    expect(
      Object.entries(ENTRY_PAYLOAD_SHAPES).flatMap(([type, shape]) => unreadable(shape, type)),
    ).toEqual([]);
  });
});
