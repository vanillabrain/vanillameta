const COLUMN_KEYS = new Set(['column', 'denominatorColumn', 'weightColumn']);

const renamed = (value: any, names: Map<string, string>): any => {
  if (Array.isArray(value)) return value.map(item => renamed(item, names));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      COLUMN_KEYS.has(key) && typeof item === 'string'
        ? names.get(item) ?? item
        : renamed(item, names),
    ]),
  );
};

/**
 * An upload turns 금액 into __ and 지점 into ___. A model that is told both can still miscount the underscores and
 * sum another column, so it only reads and writes the header of the file. Where that could mean another column as
 * well, the name in the data follows it, and a miscount there names no column at all.
 */
export function spokenColumns(columns: { name: string }[], headers: ReadonlyMap<string, string>) {
  const uses = new Map<string, number>();
  const use = (name: string) =>
    uses.set(name.toLowerCase(), (uses.get(name.toLowerCase()) ?? 0) + 1);
  for (const { name } of columns) {
    use(name);
    if (headers.has(name)) use(headers.get(name));
  }
  const spoken = new Map<string, string>();
  for (const { name } of columns) {
    const header = headers.get(name);
    if (!header || !(/[^\x00-\x7f]/.test(header) || /^_+$/.test(name))) continue;
    const shown = uses.get(header.toLowerCase()) === 1 ? header : `${header} (${name})`;
    if (shown === header || !uses.has(shown.toLowerCase())) spoken.set(name, shown);
  }
  const stored = new Map([...spoken].map(([name, shown]) => [shown, name]));
  return {
    /** By the name in the data, what the model and people read for a column whose name says nothing. */
    labels: spoken as ReadonlyMap<string, string>,
    /** The same for the columns inside a saved definition. */
    toModel: (value: any) => renamed(value, spoken),
    /** The model's answer, with the names that the data has. */
    fromModel: (value: any) => renamed(value, stored),
  };
}
