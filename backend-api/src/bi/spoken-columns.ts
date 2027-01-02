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
 * sum another column, so it only reads and writes the header of the file. A header that two columns share, or that is
 * the name of a column, says too little: that column keeps its own name.
 */
export function spokenColumns(columns: { name: string }[], headers: ReadonlyMap<string, string>) {
  const taken = new Map<string, number>();
  const count = (name: string) =>
    taken.set(name.toLowerCase(), (taken.get(name.toLowerCase()) ?? 0) + 1);
  for (const { name } of columns) {
    count(name);
    if (headers.has(name)) count(headers.get(name));
  }
  const spoken = new Map(
    columns.flatMap(({ name }): [string, string][] => {
      const header = headers.get(name);
      const isLost = !!header && /[^\x00-\x7f]/.test(header);
      return isLost && taken.get(header.toLowerCase()) === 1 ? [[name, header]] : [];
    }),
  );
  const stored = new Map([...spoken].map(([name, header]) => [header, name]));
  return {
    /** What the model reads for a column, and for the columns inside a saved definition. */
    nameOf: (name: string) => spoken.get(name) ?? name,
    toModel: (value: any) => renamed(value, spoken),
    /** The model's answer, with the names that the data has. */
    fromModel: (value: any) => renamed(value, stored),
  };
}
