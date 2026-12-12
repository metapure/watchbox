import type { ColorFn } from '../types.js';

const enabled = !process.env.NO_COLOR && process.stdout.isTTY !== false;

function wrap(code: string, resetCode = '0'): ColorFn {
  if (!enabled) return (s) => s;
  return (s) => `\x1b[${code}m${s}\x1b[${resetCode}m`;
}

export const dim = wrap('2');
export const bold = wrap('1');
export const red = wrap('31');
export const green = wrap('32');
export const yellow = wrap('33');
export const blue = wrap('34');
export const magenta = wrap('35');
export const cyan = wrap('36');
export const white = wrap('37');
export const gray = wrap('90');

const STATUS_COLORS: Record<string, ColorFn> = {
  backlog: gray,
  todo: blue,
  'in-progress': yellow,
  review: magenta,
  done: green,
  canceled: gray,
};

const TYPE_COLORS: Record<string, ColorFn> = {
  bug: red,
  story: cyan,
  chore: gray,
  // Wayfinding types — tickets that resolve a decision rather than build something.
  research: blue,
  prototype: magenta,
  grilling: yellow,
  errand: gray,
};

export function colorStatus(status: string): string {
  const fn = STATUS_COLORS[status];
  return fn ? fn(status) : status;
}

export function colorType(type: string): string {
  const fn = TYPE_COLORS[type];
  return fn ? fn(type) : type;
}

export function statusColor(status: string): ColorFn {
  return STATUS_COLORS[status] || ((s: string) => s);
}
