import { ParamDefinition, PinValue } from './types';
import {
  canLinkData,
  convertValue,
  defaultValue,
  isPinType,
  isValidValue,
} from './values';

describe('pin values', () => {
  it('knows scalar and list types', () => {
    expect(isPinType('vec3')).toBe(true);
    expect(isPinType('list<asset>')).toBe(true);
    expect(isPinType('list<list<asset>>')).toBe(false);
    expect(isPinType('colour')).toBe(false);
  });

  it('uses the pin default, or else the empty value of the type', () => {
    expect(defaultValue({ type: 'number', default: 2 })).toBe(2);
    expect(defaultValue({ type: 'number' })).toBe(0);
    expect(defaultValue({ type: 'bool' })).toBe(false);
    expect(defaultValue({ type: 'quat' })).toEqual([0, 0, 0, 1]);
    expect(defaultValue({ type: 'enum', values: ['a', 'b'] })).toBe('a');
    expect(defaultValue({ type: 'asset' })).toBeNull();
    expect(defaultValue({ type: 'list<number>' })).toEqual([]);
  });

  it.each<[PinValue, ParamDefinition, boolean]>([
    [true, { type: 'bool' }, true],
    [1, { type: 'bool' }, false],
    [5, { type: 'number', min: 0, max: 5 }, true],
    [6, { type: 'number', min: 0, max: 5 }, false],
    [NaN, { type: 'number' }, false],
    [[1, 2, 3], { type: 'vec3' }, true],
    [[1, 2], { type: 'vec3' }, false],
    [[0, 0, 0, 1], { type: 'quat' }, true],
    ['a', { type: 'enum', values: ['a'] }, true],
    ['b', { type: 'enum', values: ['a'] }, false],
    ['door-id', { type: 'asset' }, true],
    [null, { type: 'asset' }, true],
    [3, { type: 'asset' }, false],
    [['x', 'y'], { type: 'list<asset>' }, true],
    [['x', 3], { type: 'list<asset>' }, false],
    ['x', { type: 'list<asset>' }, false],
  ])('checks %j against %j', (value, pin, valid) => {
    expect(isValidValue(value, pin)).toBe(valid);
  });

  it('links the same type, or a type with a conversion', () => {
    expect(canLinkData({ type: 'vec3' }, { type: 'vec3' })).toBe(true);
    expect(canLinkData({ type: 'number' }, { type: 'string' })).toBe(true);
    expect(canLinkData({ type: 'string' }, { type: 'number' })).toBe(false);
    expect(canLinkData({ type: 'asset' }, { type: 'level' })).toBe(false);
  });

  it('links an enum only where every choice is accepted', () => {
    const few = { type: 'enum' as const, values: ['a'] };
    const many = { type: 'enum' as const, values: ['a', 'b'] };
    expect(canLinkData(few, many)).toBe(true);
    expect(canLinkData(many, few)).toBe(false);
  });

  it('converts values', () => {
    expect(convertValue(true, 'bool', 'number')).toBe(1);
    expect(convertValue(2.5, 'number', 'string')).toBe('2.5');
    expect(convertValue('a', 'string', 'string')).toBe('a');
    expect(() => convertValue('a', 'string', 'number')).toThrow();
  });
});
