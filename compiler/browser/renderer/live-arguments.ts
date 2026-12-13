import type { AtlasLiveOperation } from "./atlas.ts";

/** A scalar live argument a baked look draws: a value, or a channel of a baked live texture. */
export type BakedScalarArgument = { value: number } | { texture: string; channel: number; scale: number; offset: number };
/** A live argument a baked look draws: a scalar, or a vector argument's three lanes. */
export type BakedLiveArgument = BakedScalarArgument | { components: [BakedScalarArgument, BakedScalarArgument, BakedScalarArgument] };
export interface BakedLiveOperation { id: string; arguments: Record<string, BakedLiveArgument> }

/**
 * The live operations of a baked look with each argument computed from parameters (`{ glsl }`, see
 * `AtlasLiveOperation`) evaluated to its value from the parameters' current uniforms, as the bake reads them. A parameter
 * edit bakes again, so the values follow it. Null when an argument cannot be evaluated here (an expression outside the
 * scalar forms the material compiler writes for these arguments, or a parameter without a number): the mesh then keeps
 * the look that evaluates it per pixel.
 */
export function bakedLiveOperations(operations: readonly AtlasLiveOperation[],
  uniforms: Readonly<Record<string, { value: unknown }>>): BakedLiveOperation[] | null {
  const baked: BakedLiveOperation[] = [];
  for (const operation of operations) {
    const scalars: Record<string, BakedScalarArgument> = {};
    for (const [name, argument] of Object.entries(operation.arguments)) {
      if (!("glsl" in argument)) { scalars[name] = argument; continue; }
      const value = evaluateScalarGlsl(argument.glsl, uniform => uniforms[uniform]?.value);
      if (value === undefined) return null;
      scalars[name] = { value };
    }
    // The bake lays a vector argument out as its lanes (`lift.x`, `lift.y`, `lift.z`); a material record holds it whole.
    const args: Record<string, BakedLiveArgument> = {};
    for (const [name, argument] of Object.entries(scalars)) {
      const lane = /^(.+)\.([xyz])$/.exec(name);
      if (!lane) { args[name] = argument; continue; }
      const [x, y, z] = ["x", "y", "z"].map(axis => scalars[`${lane[1]}.${axis}`]);
      if (!x || !y || !z) return null;
      args[lane[1]] = { components: [x, y, z] };
    }
    baked.push({ id: operation.id, arguments: args });
  }
  return baked;
}

type Token = { kind: "number"; value: number } | { kind: "name"; name: string } | { kind: "symbol"; symbol: string };

const FUNCTIONS: Record<string, { arity: number; apply: (...a: number[]) => number }> = {
  mix: { arity: 3, apply: (a, b, t) => a * (1 - t) + b * t },
  clamp: { arity: 3, apply: (x, low, high) => Math.min(Math.max(x, low), high) },
  smoothstep: { arity: 3, apply: (e0, e1, x) => { const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1); return t * t * (3 - 2 * t); } },
  step: { arity: 2, apply: (edge, x) => x < edge ? 0 : 1 },
  abs: { arity: 1, apply: Math.abs },
  floor: { arity: 1, apply: Math.floor },
  fract: { arity: 1, apply: x => x - Math.floor(x) },
  sin: { arity: 1, apply: Math.sin },
  cos: { arity: 1, apply: Math.cos },
  sqrt: { arity: 1, apply: Math.sqrt },
  exp: { arity: 1, apply: Math.exp },
  min: { arity: 2, apply: Math.min },
  max: { arity: 2, apply: Math.max },
  pow: { arity: 2, apply: Math.pow },
};

/**
 * Evaluates a scalar GLSL expression of the forms the material compiler writes for an argument computed from
 * parameters: number literals, uniform names, `+ - * /`, negation, parentheses and the scalar built-ins above. Undefined
 * for anything else, for a uniform that holds no finite number, or for a result that is not finite.
 */
export function evaluateScalarGlsl(text: string, uniform: (name: string) => unknown): number | undefined {
  const tokens = tokenize(text);
  if (!tokens) return undefined;
  let at = 0;
  const peek = (): Token | undefined => tokens[at];
  const isSymbol = (symbol: string) => { const token = peek(); return token?.kind === "symbol" && token.symbol === symbol; };
  const expect = (symbol: string) => { if (!isSymbol(symbol)) throw new SyntaxError(symbol); at++; };
  const primary = (): number => {
    const token = tokens[at++];
    if (!token) throw new SyntaxError("end");
    if (token.kind === "number") return token.value;
    if (token.kind === "symbol") {
      if (token.symbol === "(") { const value = sum(); expect(")"); return value; }
      if (token.symbol === "-") return -primary();
      if (token.symbol === "+") return primary();
      throw new SyntaxError(token.symbol);
    }
    if (isSymbol("(")) {
      at++;
      const builtin = Object.hasOwn(FUNCTIONS, token.name) ? FUNCTIONS[token.name] : undefined;
      if (!builtin) throw new SyntaxError(token.name);
      const args: number[] = [];
      if (!isSymbol(")")) for (;;) { args.push(sum()); if (!isSymbol(",")) break; at++; }
      expect(")");
      if (args.length !== builtin.arity) throw new SyntaxError(token.name);
      return builtin.apply(...args);
    }
    const value = uniform(token.name);
    if (typeof value !== "number" || !Number.isFinite(value)) throw new SyntaxError(token.name);
    return value;
  };
  const product = (): number => {
    let value = primary();
    while (isSymbol("*") || isSymbol("/")) {
      const symbol = (tokens[at++] as { symbol: string }).symbol, right = primary();
      value = symbol === "*" ? value * right : value / right;
    }
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (isSymbol("+") || isSymbol("-")) {
      const symbol = (tokens[at++] as { symbol: string }).symbol, right = product();
      value = symbol === "+" ? value + right : value - right;
    }
    return value;
  };
  try {
    const value = sum();
    return at === tokens.length && Number.isFinite(value) ? value : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function tokenize(text: string): Token[] | null {
  const tokens: Token[] = [];
  const pattern = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*)|([-+*/(),]))/y;
  let at = 0;
  while (at < text.length) {
    if (/^\s*$/.test(text.slice(at))) break;
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) return null;
    at = pattern.lastIndex;
    if (match[1] !== undefined) tokens.push({ kind: "number", value: Number(match[1]) });
    else if (match[2] !== undefined) tokens.push({ kind: "name", name: match[2] });
    else tokens.push({ kind: "symbol", symbol: match[3] });
  }
  return tokens;
}
