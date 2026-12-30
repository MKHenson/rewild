import {
  DataPinDefinition,
  ParamDefinition,
  PinType,
  PinValue,
  ScalarType,
} from './types';

const SCALAR_TYPES: readonly string[] = [
  'bool',
  'number',
  'vec3',
  'quat',
  'string',
  'enum',
  'asset',
  'level',
  'container',
  'sound',
];

const CONVERSIONS: Record<string, (value: PinValue) => PinValue> = {
  'bool>number': (value) => (value ? 1 : 0),
  'bool>string': (value) => String(value),
  'number>string': (value) => String(value),
  'enum>string': (value) => value,
};

/** The type of a list's items, or null when `type` is not a list. */
export function listItemType(type: PinType): ScalarType | null {
  return type.startsWith('list<') && type.endsWith('>')
    ? (type.slice(5, -1) as ScalarType)
    : null;
}

export function isPinType(type: string): type is PinType {
  return SCALAR_TYPES.includes(listItemType(type as PinType) ?? type);
}

/** The value a pin has when nothing sets it. */
export function defaultValue(pin: DataPinDefinition): PinValue {
  if (pin.default !== undefined) return pin.default;
  if (listItemType(pin.type)) return [];
  switch (pin.type) {
    case 'bool':
      return false;
    case 'number':
      return 0;
    case 'vec3':
      return [0, 0, 0];
    case 'quat':
      return [0, 0, 0, 1];
    case 'string':
      return '';
    case 'enum':
      return pin.values?.[0] ?? null;
    default:
      return null;
  }
}

/** True when `value` has the pin's type and is within its limits. */
export function isValidValue(value: PinValue, pin: ParamDefinition): boolean {
  const itemType = listItemType(pin.type);
  if (!itemType) return isValidScalar(value, pin.type as ScalarType, pin);
  return (
    Array.isArray(value) &&
    value.every((item) => isValidScalar(item, itemType, pin))
  );
}

/** True when a result can be linked to a param. */
export function canLinkData(
  from: DataPinDefinition,
  to: DataPinDefinition
): boolean {
  if (from.type !== to.type) return `${from.type}>${to.type}` in CONVERSIONS;
  if ((listItemType(from.type) ?? from.type) !== 'enum') return true;
  return (from.values ?? []).every((value) => to.values?.includes(value));
}

/** Converts a value between two types that `canLinkData` accepts. */
export function convertValue(
  value: PinValue,
  from: PinType,
  to: PinType
): PinValue {
  if (from === to) return value;
  const convert = CONVERSIONS[`${from}>${to}`];
  if (!convert) throw new Error(`No conversion from ${from} to ${to}`);
  return convert(value);
}

/** Brings a number, or a list of them, within the pin's limits. */
export function clampValue(value: PinValue, pin: ParamDefinition): PinValue {
  if (pin.min === undefined && pin.max === undefined) return value;
  if (typeof value === 'number')
    return Math.min(Math.max(value, pin.min ?? -Infinity), pin.max ?? Infinity);
  if (pin.type === 'list<number>' && Array.isArray(value))
    return value.map((item) => clampValue(item, pin));
  return value;
}

function isValidScalar(
  value: PinValue,
  type: ScalarType,
  pin: ParamDefinition
): boolean {
  switch (type) {
    case 'bool':
      return typeof value === 'boolean';
    case 'number':
      return (
        Number.isFinite(value) &&
        (value as number) >= (pin.min ?? -Infinity) &&
        (value as number) <= (pin.max ?? Infinity)
      );
    case 'vec3':
      return isTuple(value, 3);
    case 'quat':
      return isTuple(value, 4);
    case 'string':
      return typeof value === 'string';
    case 'enum':
      return typeof value === 'string' && !!pin.values?.includes(value);
    default:
      return value === null || typeof value === 'string';
  }
}

function isTuple(value: PinValue, length: number): boolean {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((item) => Number.isFinite(item))
  );
}
