// Schema 12's statement-tier additions for TypeScript (L6.1, U11.5; controller decisions 312 and 314):
// the enum values and the three optional node properties, as the decisions list them.
import { describe, expect, it } from 'vitest';
import { CONTROL_STRUCTURE_TYPE, FOR_KIND, STATEMENT_TYPE } from './enums';
import { nodeSpec } from './schema';

const property = (label: string, name: string) =>
  nodeSpec(label)?.properties.find((spec) => spec.name === name);

describe('schema 12: the TypeScript statement tier', () => {
  it('admits SWITCH and DO, and not GOTO, ELSE or JUMP_TARGET', () => {
    const values: readonly string[] = CONTROL_STRUCTURE_TYPE;
    expect(values).toContain('SWITCH');
    expect(values).toContain('DO');
    expect(values).not.toContain('GOTO');
    expect(values).not.toContain('ELSE');
    expect(values).not.toContain('JUMP_TARGET');
  });

  it('adds statement_type variable, enum and debugger', () => {
    const values: readonly string[] = STATEMENT_TYPE;
    expect(values.filter((v) => ['variable', 'enum', 'debugger'].includes(v))).toEqual([
      'variable',
      'enum',
      'debugger',
    ]);
  });

  it('declares for_kind on CONTROL_STRUCTURE: optional, one of FOR_KIND by identity', () => {
    expect(FOR_KIND).toEqual(['classic', 'in', 'of', 'await']);
    const spec = property('CONTROL_STRUCTURE', 'for_kind');
    expect(spec?.type).toBe('string');
    expect(spec?.cardinality).toBe('zeroOrOne');
    expect(spec?.enumValues).toBe(FOR_KIND);
  });

  it('declares label on CONTROL_STRUCTURE: an optional string with no enum', () => {
    const spec = property('CONTROL_STRUCTURE', 'label');
    expect(spec?.type).toBe('string');
    expect(spec?.cardinality).toBe('zeroOrOne');
    expect(spec?.enumValues).toBeUndefined();
  });

  it('declares closures, a list of range strings, on STATEMENT, CONTROL_STRUCTURE and RETURN only', () => {
    for (const label of ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN']) {
      const spec = property(label, 'closures');
      expect([label, spec?.type, spec?.cardinality]).toEqual([label, 'string[]', 'list']);
    }
    for (const label of ['METHOD_RETURN', 'IMPORT', 'METHOD']) {
      expect([label, property(label, 'closures')]).toEqual([label, undefined]);
    }
  });

  it('keeps statement_type and control_structure_type required', () => {
    expect(property('STATEMENT', 'statement_type')?.cardinality).toBe('one');
    expect(property('CONTROL_STRUCTURE', 'control_structure_type')?.cardinality).toBe('one');
  });
});
