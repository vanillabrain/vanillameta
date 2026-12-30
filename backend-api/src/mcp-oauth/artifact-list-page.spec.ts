import { artifactListPage } from './artifact-list-page';

const items = Array.from({ length: 120 }, (_, at) => ({
  title: at % 40 ? `Note ${at}` : `ＡＢＣ 매출 ${at}`,
}));

describe('artifactListPage', () => {
  it('leads through the whole list, and says how long it is', () => {
    const seen: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = artifactListPage(items, { offset });
      expect(page.total).toBe(120);
      seen.push(...page.items.map(item => item.title));
      offset = page.nextOffset;
    }
    expect(seen).toEqual(items.map(item => item.title));
  });

  it('finds an old one by a part of its title, however it is typed', () => {
    const page = artifactListPage(items, { query: ' abc 매출 ' });
    expect(page).toMatchObject({ total: 3, nextOffset: null });
    expect(page.items[2].title).toBe('ＡＢＣ 매출 80');
  });

  it('answers a page past the end with nothing', () => {
    expect(artifactListPage(items, { offset: 500 })).toEqual({
      items: [],
      total: 120,
      nextOffset: null,
    });
  });
});
