import { Node, parse } from 'acorn';

/** `up` is the node around it. */
type Tree = Node & Record<string, any>;

const ATTRIBUTES = String.raw`((?:=\s*"[^"]*"|=\s*'[^']*'|=(?!\s*["'])|[^=>])*)`;
/**
 * A comment as browsers end it, a script with its attributes and text, the attributes of a tag whose text holds no
 * tags and comments, or those of another tag. In a drawing <title/> has no text.
 */
const MARKUP = new RegExp(
  [
    String.raw`<!--(?:-?>|[\s\S]*?(?:--!?>|$))`,
    String.raw`<script\b${ATTRIBUTES}>([\s\S]*?)(?:<\/script|$)`,
    String.raw`<(style|title|textarea)(?=[\s/>])${ATTRIBUTES}(?<!\/)>[\s\S]*?(?:<\/\3(?=[\s/>])|$)`,
    `<[a-z]${ATTRIBUTES}`,
  ].join('|'),
  'gi',
);
const HANDLER =
  /[\s"'/](?:on\w+\s*=\s*|(?:href|action|formaction|src)\s*=\s*(?=["']?\s*javascript:))(?:"([^"]*)"|'([^']*)'|([^\s"']+))/gi;
const ENTITIES: Record<string, string> = { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' };
/** What the browser runs of an attribute: it reads &quot; as a quote. */
const decoded = (attribute: string) =>
  attribute
    .replace(
      /&(?:#x([\da-f]{1,6})|#(\d{1,7})|(quot|apos|amp|lt|gt));?/gi,
      (all, hex, number, name) => {
        if (name) return ENTITIES[name.toLowerCase()];
        const code = hex ? parseInt(hex, 16) : Number(number);
        return code <= 0x10ffff ? String.fromCodePoint(code) : all;
      },
    )
    .replace(/^\s*javascript:/i, '');
/** Code that a script writes as text, such as a button with onclick. */
const CALL_IN_TEXT = /vanillameta\s*(?:\?\.|\.)\s*metric\s*\(/;

type Script = { text: string; module?: boolean; handler?: boolean };
function scriptsOf(html: string): Script[] {
  return [...html.matchAll(MARKUP)].flatMap<Script>(([, attributes, text, , ofText, others]) => {
    if (text !== undefined)
      return /\btype\s*=\s*["']?[^"'\s=]*json/i.test(attributes)
        ? []
        : [{ text, module: /\btype\s*=\s*["']?module/i.test(attributes) }];
    return [...(ofText ?? others ?? '').matchAll(HANDLER)].map(([, double, single, bare]) => ({
      text: decoded(double ?? single ?? bare),
      handler: true,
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
const FUNCTIONS = ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'];
const isFunction = ({ type }: Tree) => FUNCTIONS.includes(type);
const VAR_SCOPES = [...FUNCTIONS, 'StaticBlock', 'Program'];
const THIS_SCOPES = [...VAR_SCOPES, 'PropertyDefinition'];
/** What holds a let, a const or a class. */
const SCOPES = /^(Program|StaticBlock|BlockStatement|For\w*Statement|SwitchStatement)$/;
const WINDOWS = ['window', 'globalThis', 'self', 'top', 'parent', 'frames'];

/** What takes the value of a node: a?.b stands in a wrapper of its own. */
const outer = (node: Tree): Tree => (node.up.type === 'ChainExpression' ? node.up : node);
/** Whether the value is only tested, as in if (window.vanillameta). */
const isTested = (node: Tree): boolean => {
  const parent = node.up;
  if (parent.type === 'LogicalExpression')
    return (parent.operator === '&&' && parent.left === node) || isTested(parent);
  return ['UnaryExpression', 'BinaryExpression'].includes(parent.type) || parent.test === node;
};
/** A name after a dot or before a colon. */
const isKey = (node: Tree) => {
  const { type, property, key, computed } = node.up;
  return !computed && (type === 'MemberExpression' ? property : key) === node;
};
/** Whether a pattern hands what it takes apart on to this part of it, as {a: [b = 1, ...c]} does to b and c. */
const isPart = (node: Tree, pattern: Tree) =>
  /^(Object|Array)Pattern$|^RestElement$/.test(pattern.type) ||
  (pattern.type === 'AssignmentPattern' && pattern.left === node) ||
  (pattern.type === 'Property' && pattern.value === node && pattern.up.type === 'ObjectPattern');

const isWithin = (node: Tree, whole: Tree): boolean => {
  let at = node;
  while (at && at !== whole) at = at.up;
  return !!at;
};

/** A name of one scope: where it is declared, and what else stands for it. */
type Binding = {
  places: Tree[];
  uses: Tree[];
  /** Something else than one plain declaration gives it a value. */
  isChanged: boolean;
  /** Some uses of the name may stand for this one or for another. */
  isUnclear: boolean;
  /** All scripts of the page see it. */
  isShared: boolean;
  isConst: boolean;
  /** It is a property of window too. */
  onWindow: boolean;
};

/** Finds what a name stands for by the scopes of JavaScript. */
function bindingsOf(nodes: Tree[], page: Tree) {
  const named = new Map<string, Tree[]>();
  for (const node of nodes)
    if (node.type === 'Identifier' && !isKey(node)) {
      const same = named.get(node.name);
      if (same) same.push(node);
      else named.set(node.name, [node]);
    }
  const scopeOf = (node: Tree, isScope: (type: string) => boolean): Tree => {
    let scope = node.up;
    while (!isScope(scope.type)) scope = scope.up;
    return scope.type === 'Program' && scope.isShared ? page : scope;
  };
  const found = new Map<string, Map<Tree, Binding>>();
  /** What each identifier of this name stands for. One that no script declares is not in it. */
  const resolve = (name: string): Map<Tree, Binding> => {
    const known = found.get(name);
    if (known) return known;
    const resolved = new Map<Tree, Binding>();
    found.set(name, resolved);
    const scopes = new Map<Tree, Binding>();
    const uses: Tree[] = [];
    let isUnclear = false;
    for (const node of named.get(name) ?? []) {
      let part = node;
      while (isPart(part, part.up)) part = part.up;
      const parent: Tree = part.up;
      const { type } = parent;
      const isNamed = parent.id === part;
      const kind: string = parent.up?.kind;
      const isVar = type === 'VariableDeclarator' && kind === 'var';
      let scope: Tree;
      if (parent.params?.includes(part) || (type === 'FunctionExpression' && isNamed))
        scope = parent;
      else if (type === 'CatchClause' && parent.param === part) scope = parent;
      else if (isNamed && (isVar || type === 'FunctionDeclaration'))
        scope = scopeOf(parent, one => VAR_SCOPES.includes(one));
      else if (isNamed || (type.startsWith('Import') && parent.local === part))
        scope = scopeOf(parent, one => SCOPES.test(one));
      if (!scope) {
        uses.push(node);
        continue;
      }
      const isShared = scope === page;
      const binding = scopes.get(scope) ?? {
        places: [],
        uses: [],
        isChanged: false,
        isUnclear: false,
        isShared,
        isConst: kind === 'const',
        onWindow: isShared && (isVar || type === 'FunctionDeclaration'),
      };
      scopes.set(scope, binding);
      // Its own block sees a function too, before the function around it does.
      if (type === 'FunctionDeclaration' && isNamed) {
        const block = scopeOf(parent, one => SCOPES.test(one));
        scopes.set(block, binding);
        // In strict code only its own block does.
        if (block !== scope && !(isFunction(block.up) && block.up.body === block)) isUnclear = true;
      }
      binding.places.push(node);
      if (part !== node || /^(Class|Catch|Import)/.test(type)) binding.isChanged = true;
      resolved.set(node, binding);
    }
    for (const node of uses) {
      let isInHandler = false;
      let from = node;
      let scope: Tree = node.up;
      while (scope && !scopes.has(scope)) {
        isInHandler ||= !!scope.isHandler;
        from = scope;
        scope = scope.up;
      }
      // A default value of a parameter does not see what the body declares.
      if (
        scope?.params?.includes(from) &&
        scopes.get(scope).places.some(place => isWithin(place, scope.body))
      )
        isUnclear = true;
      if (!scope) continue;
      const binding = scopes.get(scope);
      binding.uses.push(node);
      const { type, left } = node.up;
      if (
        isPart(node, node.up) ||
        type === 'UpdateExpression' ||
        (left === node && /^(Assignment|ForIn|ForOf)/.test(type))
      )
        binding.isChanged = true;
      // In onclick="show(id)" id can be the one of the button.
      if (!isInHandler) resolved.set(node, binding);
    }
    if (isUnclear)
      for (const binding of scopes.values()) binding.isChanged = binding.isUnclear = true;
    return resolved;
  };
  return (node: Tree): Binding | undefined => resolve(node.name).get(node);
}

/** What the scripts of a page can do to names without writing them as names. */
function hiddenChanges(
  nodes: Tree[],
  bindingOf: (node: Tree) => Binding | undefined,
  markup: string[],
) {
  const properties = new Set<string>();
  const texts = [...markup];
  let anyName = false;
  let anyOfWindow = false;
  /** Whether window is used for anything but one of its properties by name. */
  const isPassedOn = (node: Tree): boolean => {
    const value = outer(node);
    const parent = value.up;
    if (isTested(value)) return false;
    if (parent.type !== 'MemberExpression' || parent.object !== value) return true;
    const name = nameOf(parent.property, parent.computed);
    return name === undefined || (WINDOWS.includes(name) && isPassedOn(parent));
  };
  /** Whether this can be window: not in a class, nor in the onclick of an element. */
  const isWindow = (node: Tree) => {
    let owner = node.up;
    while (owner.type === 'ArrowFunctionExpression' || !THIS_SCOPES.includes(owner.type))
      owner = owner.up;
    return owner.type === 'Program'
      ? !owner.isHandler
      : isFunction(owner) && owner.up.type !== 'MethodDefinition';
  };
  for (const node of nodes) {
    const text = node.value?.cooked ?? node.value;
    if (typeof text === 'string') texts.push(text);
    if (node.type === 'WithStatement') anyName = true;
    else if (node.type === 'MemberExpression') properties.add(nameOf(node.property, node.computed));
    else if (node.type === 'ThisExpression') anyOfWindow ||= isWindow(node) && isPassedOn(node);
    else if (node.type === 'Identifier' && !isKey(node)) {
      if (['eval', 'Function', 'arguments'].includes(node.name)) anyName = true;
      else if (WINDOWS.includes(node.name) && !bindingOf(node)) anyOfWindow ||= isPassedOn(node);
    }
  }
  if (properties.has('eval') || properties.has('Function')) anyName = true;
  if (properties.has('defaultView')) anyOfWindow = true;
  const allText = texts.join('\n');
  const withCode = texts.filter(text => /\bon\w+\s*=|javascript:/i.test(text)).join('\n');
  /** Whether the page reaches it from code that it writes as text, such as onclick="load(1)", or through window. */
  const isReached = ({ isShared, isConst, onWindow, places: [{ name }] }: Binding): boolean => {
    if (onWindow && properties.has(name)) return true;
    const word = String.raw`(?<![\w$.])${name.replace(/\$/g, '\\$&')}`;
    const written = String.raw`${word}(\(|\[|\.\w${
      isConst ? '' : String.raw`|\s*([-+*/%&|^?]*=|\+\+|--)`
    })`;
    return (
      isShared &&
      (new RegExp(written).test(allText) || new RegExp(String.raw`${word}(?![\w$])`).test(withCode))
    );
  };
  return {
    isReached,
    isHidden: (binding: Binding) =>
      anyName || (binding.onWindow && anyOfWindow) || isReached(binding),
  };
}

/**
 * The numbers that an id can be: a constant, each of a list that is gone through, or what the calls of a helper give
 * it. null for anything else, and where the name is declared twice in its scope or could be changed: that is not
 * followed.
 */
function numbersOf(
  bindingOf: (node: Tree) => Binding | undefined,
  isHidden: (binding: Binding) => boolean,
) {
  const followed = new Map<Binding, boolean>();
  /** The one place that declares a name, and its uses. null when anything else could give it a value. */
  const known = (node: Tree): { place: Tree; uses: Tree[] } | null => {
    const binding = bindingOf(node);
    if (!binding) return null;
    if (!followed.has(binding)) {
      followed.set(
        binding,
        binding.places.length === 1 && !binding.isChanged && !isHidden(binding),
      );
    }
    return followed.get(binding) ? { place: binding.places[0], uses: binding.uses } : null;
  };
  const joined = (parts: (number[] | null)[]) =>
    parts.length && parts.every(Boolean) ? [...new Set(parts.flat())] : null;

  /** The list that a function goes through. */
  const listOf = (callback: Tree): Tree | null => {
    const call = callback.up;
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
    const declared = callback.type === 'Identifier' && known(callback)?.place.up;
    const called = declared ? declared.init ?? declared : callback;
    return (
      isFunction(called) &&
      called.params.length < 3 &&
      called.params.every(({ type }) => type !== 'RestElement')
    );
  };
  const itemsOf = (list: Tree): number[] | null => {
    if (list.type === 'ArrayExpression')
      return joined(list.elements.map((item: Tree | null) => item && numbers(item)));
    if (list.type !== 'Identifier') return null;
    const { place, uses } = known(list) ?? {};
    const isOnlyRead = uses?.every(use => {
      const parent = use.up;
      if (parent.type === 'ForOfStatement') return parent.right === use;
      const call = parent.up;
      return parent.type === 'MemberExpression' && call.type === 'CallExpression'
        ? call.callee === parent &&
            isHarmless(call.arguments[0]) &&
            listOf(call.arguments[0]) === use
        : false;
    });
    return isOnlyRead && place.up.init?.type === 'ArrayExpression' ? itemsOf(place.up.init) : null;
  };
  /** What the calls of a function give its parameter. */
  const givenTo = (called: Tree, index: number): number[] | null => {
    const fromList = (callback: Tree) => {
      const list = index === 0 && listOf(callback);
      return list ? itemsOf(list) : null;
    };
    const isDeclared = called.type === 'FunctionDeclaration';
    // By the name of its own, which only it sees, such a function calls itself.
    if (!isDeclared && called.id && bindingOf(called.id).uses.length) return null;
    const parent = called.up;
    if (!isDeclared && parent.type !== 'VariableDeclarator') return fromList(called);
    const id = isDeclared ? called.id : parent.id;
    const uses = id?.type === 'Identifier' ? known(id)?.uses : undefined;
    if (!uses) return null;
    return joined(
      uses.map(use => {
        const call = use.up;
        if (call.type !== 'CallExpression' || call.callee !== use) return fromList(use);
        const before: Tree[] = call.arguments.slice(0, index + 1);
        return before.length > index && before.every(({ type }) => type !== 'SpreadElement')
          ? numbers(before[index])
          : null;
      }),
    );
  };
  const values = new Map<Tree, number[] | null>();
  const numbers = (node: Tree): number[] | null => {
    if (typeof node.value === 'number') return [node.value];
    if (node.type !== 'Identifier') return null;
    const { place } = known(node) ?? {};
    if (!place) return null;
    if (!values.has(place)) {
      // What a helper that calls itself finds here.
      values.set(place, null);
      values.set(place, valuesAt(place));
    }
    return values.get(place);
  };
  const valuesAt = (place: Tree): number[] | null => {
    const parent = place.up;
    if (isFunction(parent))
      return parent.id === place ? null : givenTo(parent, parent.params.indexOf(place));
    if (parent.type !== 'VariableDeclarator') return null;
    if (parent.init) return numbers(parent.init);
    const loop = parent.up.up;
    return loop.type === 'ForOfStatement' && loop.left === parent.up ? itemsOf(loop.right) : null;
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
  try {
    return readsOf(html);
  } catch (error) {
    // Too deep to follow, such as a chain of thousands of constants. A RegExp says so with a SyntaxError.
    if (error instanceof RangeError || error instanceof SyntaxError) return [null];
    throw error;
  }
}

function readsOf(html: string): (number | null)[] {
  const reads: (number | null)[] = [];
  const nodes: Tree[] = [];
  const markup: string[] = [];
  const page = { type: 'Page' } as Tree;
  for (const { text, module, handler } of scriptsOf(html))
    try {
      const program: Tree = parse(text, {
        ecmaVersion: 'latest',
        sourceType: module ? 'module' : 'script',
        allowReturnOutsideFunction: true,
      });
      nodes.push(
        Object.assign(program, { up: page, isShared: !module && !handler, isHandler: handler }),
      );
    } catch {
      if (handler || text.includes('vanillameta')) reads.push(null);
      // Such as a template, which a script puts in the page later.
      else markup.push(text);
    }
  const add = (child: any, up: Tree) => {
    if (typeof child?.type !== 'string') return;
    child.up = up;
    nodes.push(child);
  };
  for (const node of nodes)
    for (const key in node)
      if (key !== 'up') {
        const child = node[key];
        if (Array.isArray(child)) for (const one of child) add(one, node);
        else if (typeof child === 'object') add(child, node);
      }

  const bindingOf = bindingsOf(nodes, page);
  let hidden: ReturnType<typeof hiddenChanges>;
  const changes = () => (hidden ??= hiddenChanges(nodes, bindingOf, markup));
  const numbers = numbersOf(bindingOf, binding => changes().isHidden(binding));

  // The other names of vanillameta. A name found on the way is looked up in turn.
  const names = new Set<Binding>();
  const give = (target: Tree) => {
    const binding = target.type === 'Identifier' && bindingOf(target);
    if (binding) names.add(binding);
    else if (
      target.type !== 'ObjectPattern' ||
      target.properties.some(
        ({ key, computed }) => !key || [undefined, 'metric'].includes(nameOf(key, computed)),
      )
    )
      reads.push(null);
  };
  /** Whether a name stands for its value here, and is not a key or the place that declares it. */
  const isValue = (node: Tree) =>
    !isKey(node) &&
    node.up.id !== node &&
    !node.up.params?.includes(node) &&
    node.up.up?.type !== 'ObjectPattern';
  const use = (object: Tree) => {
    const value = outer(object);
    const parent = value.up;
    if (isTested(value)) return;
    if (parent.type === 'VariableDeclarator') {
      give(parent.id);
      return;
    }
    const ofMember = parent.type === 'MemberExpression' && parent.object === value;
    const name = ofMember ? nameOf(parent.property, parent.computed) : undefined;
    const member = outer(parent);
    if (name !== undefined && (name !== 'metric' || isTested(member))) return;
    const call = member.up;
    const id =
      name && call.type === 'CallExpression' && call.callee === member && call.arguments[0];
    reads.push(...((id && numbers(id)) || [null]));
  };
  /** Such as const key = 'vanillameta', for window[key]. */
  const isNameAsText = (node: Tree) =>
    /^vanilla(meta)?$/.test(node.value?.cooked ?? node.value) &&
    !isKeyText(node.type === 'TemplateElement' ? node.up : node);
  const isKeyText = (node: Tree) => {
    const { type, property, key, operator } = node.up;
    return (
      (type === 'MemberExpression' ? property : key) === node ||
      (type === 'BinaryExpression' && operator !== '+')
    );
  };
  for (const node of nodes) {
    if (node.type === 'MemberExpression') {
      if (nameOf(node.property, node.computed) === 'vanillameta') use(node);
    } else if (node.type === 'ObjectPattern') {
      for (const { key, computed, value } of node.properties)
        if (key && nameOf(key, computed) === 'vanillameta') give(value);
    } else if (node.type === 'Identifier') {
      if (node.name === 'vanillameta' && isValue(node)) use(node);
    } else if (CALL_IN_TEXT.test(node.value?.cooked ?? node.value) || isNameAsText(node))
      reads.push(null);
  }
  for (const binding of names) {
    if (binding.isUnclear || changes().isReached(binding)) reads.push(null);
    binding.uses.forEach(use);
  }
  return reads;
}
