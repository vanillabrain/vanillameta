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

/**
 * The id of each vanillameta.metric call in the scripts of a page, and null for a read whose id the scripts do not
 * show: a computed id, or vanillameta or its metric given to other code. Markup, style and comments are not read.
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
    reads.push(typeof id?.value === 'number' ? id.value : null);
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
