import { Node, parse } from 'acorn';

type Tree = Node & Record<string, any>;

const ATTRIBUTES = String.raw`((?:=\s*"[^"]*"|=\s*'[^']*'|=(?!\s*["'])|[^=>])*)`;
/** A comment, a script with its attributes and text, or the attributes of another tag. */
const MARKUP = new RegExp(
  String.raw`<!--[\s\S]*?(?:-->|$)|<script\b${ATTRIBUTES}>([\s\S]*?)(?:<\/script|$)|<[a-z]${ATTRIBUTES}`,
  'gi',
);
const HANDLER = /[\s"'/]on\w+\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/gi;
/** Code that a script writes as text, such as a button with onclick. */
const CALL_IN_TEXT = /vanillameta\s*(?:\?\.|\.)\s*metric\s*\(/;

function scriptsOf(html: string): { text: string; module?: boolean }[] {
  return [...html.matchAll(MARKUP)].flatMap(([, attributes, text, others]) => {
    if (text !== undefined)
      return /\btype\s*=\s*["']?[^"'\s=]*json/i.test(attributes)
        ? []
        : [{ text, module: /\btype\s*=\s*["']?module/i.test(attributes) }];
    return [...(others ?? '').matchAll(HANDLER)].map(([, double, single, bare]) => ({
      text: double ?? single ?? bare,
    }));
  });
}

/** The name in a.name, a['name'] or { name: … }; undefined when it is computed. */
function nameOf(key: Tree, computed: boolean): string | undefined {
  if (key.type === 'Identifier') return computed ? undefined : key.name;
  if (key.type === 'TemplateLiteral' && !key.expressions.length) return key.quasis[0].value.cooked;
  return key.type === 'Literal' ? String(key.value) : undefined;
}

/** What reads an array of numbers and leaves it as it is. */
const EACH = ['map', 'forEach', 'flatMap'];
const DECLARES = ['VariableDeclarator', 'FunctionDeclaration', 'ClassDeclaration'];
const isFunction = ({ type }: Tree) =>
  ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(type);

/**
 * The numbers that an id can be: a constant, each of a list that is gone through, or what the calls of a helper give
 * it. null for anything else, and where a name is declared twice or changed somewhere: that is not followed.
 */
function numbersOf(nodes: Tree[], parents: Map<Tree, Tree>) {
  const named = new Map<string, Tree[]>();
  const properties = new Set<string>();
  const texts: string[] = [];
  for (const node of nodes) {
    if (node.type === 'Identifier') {
      if (!named.has(node.name)) named.set(node.name, []);
      named.get(node.name).push(node);
    }
    if (node.type === 'MemberExpression') properties.add(nameOf(node.property, node.computed));
    const text = node.value?.cooked ?? node.value;
    if (typeof text === 'string') texts.push(text);
  }
  const isKey = (node: Tree) => {
    const { type, property, key, computed } = parents.get(node);
    return !computed && (type === 'MemberExpression' ? property : key) === node;
  };
  /** The one place that declares a name, and its uses. null when anything else could give it a value. */
  const known = (name: string): { place: Tree; uses: Tree[] } | null => {
    // Only what is written as a name is followed: neither window.load nor onclick="load(1)" in a text.
    if (properties.has(name) || named.has('arguments')) return null;
    if (texts.some(text => text.includes(name + '('))) return null;
    const all = named.get(name).filter(node => !isKey(node));
    const isPlace = (node: Tree) => {
      const parent = parents.get(node);
      return (
        (DECLARES.includes(parent.type) && parent.id === node) || !!parent.params?.includes(node)
      );
    };
    const places = all.filter(isPlace);
    const uses = all.filter(node => !isPlace(node));
    const isChanged = uses.some(node => {
      const parent = parents.get(node);
      return (
        (parent.left === node &&
          parent.type !== 'BinaryExpression' &&
          parent.type !== 'LogicalExpression') ||
        parent.id === node ||
        parent.param === node ||
        parent.local === node ||
        /^(Update|Rest|Assignment)|Pattern$/.test(parent.type) ||
        parents.get(parent)?.type === 'ObjectPattern'
      );
    });
    return places.length === 1 && !isChanged ? { place: places[0], uses } : null;
  };
  const joined = (parts: (number[] | null)[]) =>
    parts.length && parts.every(Boolean) ? parts.flat() : null;

  /** The list that a function goes through. */
  const listOf = (callback: Tree): Tree | null => {
    const call = parents.get(callback);
    const { type, callee } = call;
    return type === 'CallExpression' &&
      call.arguments[0] === callback &&
      callee.type === 'MemberExpression' &&
      EACH.includes(nameOf(callee.property, callee.computed))
      ? callee.object
      : null;
  };
  /** A list also hands itself to the function, as the third argument, and could be changed through it. */
  const isHarmless = (callback?: Tree) => {
    if (!callback || callback.type === 'SpreadElement') return false;
    const place = callback.type === 'Identifier' && known(callback.name)?.place;
    const declared = place && parents.get(place);
    const called = declared ? declared.init ?? declared : callback;
    return isFunction(called) && called.params.length < 3;
  };
  const itemsOf = (list: Tree, seen: Tree[]): number[] | null => {
    if (list.type === 'ArrayExpression')
      return joined(list.elements.map((item: Tree | null) => item && numbers(item, seen)));
    if (list.type !== 'Identifier' || !named.has(list.name)) return null;
    const { place, uses } = known(list.name) ?? {};
    const declared = place && parents.get(place);
    const isOnlyRead = uses?.every(use => {
      const parent = parents.get(use);
      if (parent.type === 'ForOfStatement') return parent.right === use;
      const call = parents.get(parent);
      return parent.type === 'MemberExpression' && call.type === 'CallExpression'
        ? call.callee === parent &&
            isHarmless(call.arguments[0]) &&
            listOf(call.arguments[0]) === use
        : false;
    });
    return isOnlyRead && declared.init?.type === 'ArrayExpression'
      ? itemsOf(declared.init, seen)
      : null;
  };
  /** What the calls of a function give its parameter. */
  const givenTo = (called: Tree, index: number, seen: Tree[]): number[] | null => {
    const fromList = (callback: Tree) => {
      const list = index === 0 && listOf(callback);
      return list ? itemsOf(list, seen) : null;
    };
    const isDeclared = called.type === 'FunctionDeclaration';
    const parent = parents.get(called);
    if (!isDeclared && parent.type !== 'VariableDeclarator') return fromList(called);
    const id = isDeclared ? called.id : parent.id;
    const uses = id?.type === 'Identifier' ? known(id.name)?.uses : undefined;
    if (!uses) return null;
    return joined(
      uses.map(use => {
        const call = parents.get(use);
        if (call.type !== 'CallExpression' || call.callee !== use) return fromList(use);
        const before: Tree[] = call.arguments.slice(0, index + 1);
        return before.length > index && before.every(({ type }) => type !== 'SpreadElement')
          ? numbers(before[index], seen)
          : null;
      }),
    );
  };
  const numbers = (node: Tree, seen: Tree[] = []): number[] | null => {
    if (typeof node.value === 'number') return [node.value];
    if (node.type !== 'Identifier' || !named.has(node.name)) return null;
    const { place } = known(node.name) ?? {};
    // A helper that calls itself.
    if (!place || seen.includes(place)) return null;
    const next = [...seen, place];
    const parent = parents.get(place);
    if (isFunction(parent))
      return parent.id === place ? null : givenTo(parent, parent.params.indexOf(place), next);
    if (parent.type !== 'VariableDeclarator') return null;
    const loop = parents.get(parents.get(parent));
    if (parent.init) return numbers(parent.init, next);
    return loop?.type === 'ForOfStatement' && loop.left === parents.get(parent)
      ? itemsOf(loop.right, next)
      : null;
  };
  return numbers;
}

/**
 * The id of each vanillameta.metric call in the scripts of a page, and null for a read whose id the scripts do not
 * show: an id that numbersOf cannot follow, or vanillameta or its metric given to other code. Markup, style and
 * comments are not read.
 */
export function metricReads(html: string): (number | null)[] {
  if (!html.includes('vanillameta')) return [];
  const reads: (number | null)[] = [];
  const nodes: Tree[] = [];
  for (const { text, module } of scriptsOf(html))
    try {
      nodes.push(
        parse(text, {
          ecmaVersion: 'latest',
          sourceType: module ? 'module' : 'script',
          allowReturnOutsideFunction: true,
        }),
      );
    } catch {
      if (text.includes('vanillameta')) reads.push(null);
    }
  const parents = new Map<Tree, Tree>();
  for (const node of nodes)
    for (const child of Object.values(node).flat())
      if (typeof child?.type === 'string') {
        parents.set(child, node);
        nodes.push(child);
      }

  const numbers = numbersOf(nodes, parents);

  /** What takes the value of a node: a?.b stands in a wrapper of its own. */
  const outer = (node: Tree): Tree =>
    parents.get(node).type === 'ChainExpression' ? parents.get(node) : node;
  /** Whether the value is only tested, as in if (window.vanillameta). */
  const isTested = (node: Tree): boolean => {
    const parent = parents.get(node);
    if (parent.type === 'LogicalExpression')
      return (parent.operator === '&&' && parent.left === node) || isTested(parent);
    return ['UnaryExpression', 'BinaryExpression'].includes(parent.type) || parent.test === node;
  };
  // The names that hold vanillameta. A name found on the way is looked up in turn.
  const names = new Set(['vanillameta']);
  const give = (target: Tree) => {
    if (target.type === 'Identifier') names.add(target.name);
    else if (
      target.type !== 'ObjectPattern' ||
      target.properties.some(
        ({ key, computed }) => !key || [undefined, 'metric'].includes(nameOf(key, computed)),
      )
    )
      reads.push(null);
  };
  /** Whether a name stands for its value here, and is not a key or the place that declares it. */
  const isValue = (node: Tree) => {
    const parent = parents.get(node);
    return !(
      (!parent.computed && (parent.property === node || parent.key === node)) ||
      parent.id === node ||
      parent.params?.includes(node) ||
      (parent.type === 'Property' && parents.get(parent).type === 'ObjectPattern')
    );
  };
  const use = (object: Tree) => {
    const value = outer(object);
    const parent = parents.get(value);
    if (isTested(value)) return;
    if (parent.type === 'VariableDeclarator') {
      give(parent.id);
      return;
    }
    const ofMember = parent.type === 'MemberExpression' && parent.object === value;
    const name = ofMember ? nameOf(parent.property, parent.computed) : undefined;
    const member = outer(parent);
    if (name !== undefined && (name !== 'metric' || isTested(member))) return;
    const call = parents.get(member);
    const id =
      name && call.type === 'CallExpression' && call.callee === member && call.arguments[0];
    reads.push(...((id && numbers(id)) || [null]));
  };
  for (const node of nodes) {
    if (node.type === 'MemberExpression') {
      if (nameOf(node.property, node.computed) === 'vanillameta') use(node);
    } else if (node.type === 'ObjectPattern') {
      for (const { key, computed, value } of node.properties)
        if (key && nameOf(key, computed) === 'vanillameta') give(value);
    } else if (CALL_IN_TEXT.test(node.value?.cooked ?? node.value)) reads.push(null);
  }
  const values = nodes.filter(node => node.type === 'Identifier' && isValue(node));
  const named = new Map<string, Tree[]>(values.map(node => [node.name, []]));
  for (const node of values) named.get(node.name).push(node);
  for (const name of names) named.get(name)?.forEach(use);
  return reads;
}
